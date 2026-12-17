import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { StorageService } from '../../common/storage.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { QUEUES, QueueService } from '../../queue/queue.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { MatchingService } from '../customers/matching.service.js';
import { paged, skipTake } from '../../common/pagination.js';
import { formatMobile, namesSimilar } from '../../common/normalise.js';
import { toCsv } from '../exports/exports.service.js';
import type { Actor } from '../../common/actor.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  IMPORT_FIELDS,
  UPDATABLE_FIELDS,
  checkRow,
  headerKey,
  mappingProblems,
  parseCsv,
  rowsToObjects,
  suggestMapping,
  type CustomFieldDef,
  type NormalisedRow,
} from './import-fields.js';

export const MAX_IMPORT_ROWS = 100_000;

export const mappingInput = z.object({
  mapping: z.record(z.string(), z.string()),
  saveMapping: z.boolean().default(false),
});

export const optionsInput = z
  .object({
    duplicateAction: z.enum(['SKIP', 'FILL_EMPTY', 'UPDATE_SELECTED', 'REVIEW']).optional(),
    updateFields: z.array(z.string()).default([]),
    consentStatus: z.enum(['UNVERIFIED', 'OPTED_IN']).default('UNVERIFIED'),
    consentEvidence: z
      .string()
      .trim()
      .max(500)
      .optional()
      .nullable()
      .transform((v) => v || null),
    tagNames: z.array(z.string().trim().min(1).max(60)).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.consentStatus === 'OPTED_IN' && !v.consentEvidence) {
      ctx.addIssue({ code: 'custom', path: ['consentEvidence'], message: 'Reference the consent evidence (forms, registers) to import as opted in' });
    }
  });

export const verifyConsentInput = z.object({
  evidenceType: z.string().trim().min(1, 'Choose the evidence type').max(100),
  evidenceReference: z.string().trim().min(1, 'Evidence reference is required').max(500),
});

const JOB_LIST_SELECT = {
  id: true,
  batchNo: true,
  fileName: true,
  status: true,
  uploadedByName: true,
  createdAt: true,
  totalRows: true,
  createdCount: true,
  updatedCount: true,
  reviewCount: true,
  skippedCount: true,
  failedCount: true,
  processedRows: true,
  errorRows: true,
  finishedAt: true,
} as const;

/** Excel / CSV import (M3, journey 1). Existing records are never overwritten unless the rules allow it. */
@Injectable()
export class ImportsService implements OnModuleInit {
  private readonly logger = new Logger('Imports');

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly queue: QueueService,
    private readonly customers: CustomersService,
    private readonly matching: MatchingService,
  ) {}

  onModuleInit() {
    this.queue.register(QUEUES.IMPORTS, 'process', (d: { jobId: string }) => this.process(d.jobId));
  }

  private async customFieldDefs(): Promise<CustomFieldDef[]> {
    const defs = await this.prisma.customFieldDefinition.findMany({ orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] });
    return defs.map((d) => ({ key: d.key, label: d.label, type: d.type, options: d.options }));
  }

  async fields() {
    const custom = await this.customFieldDefs();
    return {
      fields: IMPORT_FIELDS,
      customFields: custom.filter((c) => c.key !== 'crop_type').map((c) => ({ key: `custom:${c.key}`, label: c.label, type: c.type })),
      updatableFields: UPDATABLE_FIELDS,
    };
  }

  // ── Step 1: upload ──
  async upload(file: { filename: string; buffer: Buffer }, actor: Actor) {
    const ext = (file.filename.split('.').pop() ?? '').toLowerCase();
    if (!['xlsx', 'csv'].includes(ext)) {
      throw new BadRequestException({ message: `This file is a .${ext || 'unknown'} file. Upload XLSX or CSV.`, code: 'WRONG_FILE_TYPE' });
    }
    if (!file.buffer.length) throw new BadRequestException({ message: 'The file is empty.', code: 'EMPTY_FILE' });

    let table: unknown[][];
    let sheetName: string | null = null;
    try {
      if (ext === 'csv') {
        table = parseCsv(file.buffer.toString('utf8'));
      } else {
        if (file.buffer.subarray(0, 2).toString() !== 'PK') throw new Error('not a zip');
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(file.buffer as never);
        const ws = wb.worksheets.find((w) => w.actualRowCount > 0) ?? wb.worksheets[0];
        if (!ws) throw new Error('no sheets');
        sheetName = ws.name;
        table = [];
        const colCount = ws.columnCount;
        ws.eachRow({ includeEmpty: false }, (row) => {
          const vals: unknown[] = [];
          for (let c = 1; c <= colCount; c++) vals.push(cellValue(row.getCell(c).value));
          table.push(vals);
        });
      }
    } catch {
      throw new BadRequestException({ message: `We could not read this ${ext.toUpperCase()} file. Check that it is not password-protected or damaged.`, code: 'UNREADABLE_FILE' });
    }
    const { headers, rows } = rowsToObjects(table);
    if (!headers.length || !rows.length) {
      throw new BadRequestException({ message: 'The file has no data rows under the header row.', code: 'NO_ROWS' });
    }
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new BadRequestException({ message: `The file has ${rows.length.toLocaleString('en-IN')} rows. Split it into files of at most ${MAX_IMPORT_ROWS.toLocaleString('en-IN')} rows.`, code: 'TOO_MANY_ROWS' });
    }

    const key = this.storage.newKey('imports', file.filename);
    await this.storage.put(key, file.buffer);
    const custom = await this.customFieldDefs();
    const saved = await this.savedMapping(headers);
    const mapping = saved ?? suggestMapping(headers, custom);

    const job = await this.prisma.importJob.create({
      data: {
        fileName: file.filename.slice(0, 200),
        storedPath: key,
        sheetName,
        headers,
        totalRows: rows.length,
        mapping,
        uploadedById: actor.id,
        uploadedByName: actor.name,
        duplicateAction: (await this.settings.get('matching')).importDefaultAction,
      },
    });
    for (let i = 0; i < rows.length; i += 1000) {
      await this.prisma.importRow.createMany({
        data: rows.slice(i, i + 1000).map((r, j) => ({ jobId: job.id, rowNumber: i + j + 2, raw: jsonSafe(r), result: 'PENDING' })),
      });
    }
    await this.audit.log(actor, { action: 'Import uploaded', module: 'Import / Export', recordType: 'Import', recordId: job.id, recordLabel: `${job.fileName} · Batch #${job.batchNo}`, details: `${rows.length} rows` });
    return this.get(job.id, { mappingSource: saved ? 'saved' : 'suggested' });
  }

  private async savedMapping(headers: string[]): Promise<Record<string, string> | null> {
    const row = await this.prisma.setting.findUnique({ where: { key: 'import_mappings' } });
    const all = (row?.value ?? {}) as Record<string, Record<string, string>>;
    const m = all[signature(headers)];
    return m && Object.keys(m).every((h) => headers.includes(h)) ? m : null;
  }

  async get(id: string, extra: Record<string, unknown> = {}) {
    const job = await this.prisma.importJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException('Import not found');
    const sampleRows = await this.prisma.importRow.findMany({ where: { jobId: id }, orderBy: { rowNumber: 'asc' }, take: 5, select: { raw: true } });
    const samples: Record<string, string | null> = {};
    for (const h of job.headers) {
      const v = sampleRows.map((r) => (r.raw as Record<string, unknown>)[h]).find((x) => x !== null && x !== undefined && String(x).trim() !== '');
      samples[h] = v === undefined ? null : String(v).slice(0, 80);
    }
    const validTotal = job.totalRows - job.errorRows;
    const totalBatches = Math.max(1, Math.ceil(validTotal / job.batchSize));
    const doneValid = Math.max(0, job.processedRows - job.errorRows);
    return {
      ...job,
      storedPath: undefined,
      samples,
      progress: {
        totalBatches,
        currentBatch: job.status === 'COMPLETED' ? totalBatches : Math.min(totalBatches, Math.floor(doneValid / job.batchSize) + 1),
        percent: job.totalRows ? Math.round((job.processedRows / job.totalRows) * 100) : 0,
      },
      ...extra,
    };
  }

  async list(page: number, pageSize: number) {
    const [items, total] = await Promise.all([
      this.prisma.importJob.findMany({ orderBy: { createdAt: 'desc' }, select: JOB_LIST_SELECT, ...skipTake(page, pageSize) }),
      this.prisma.importJob.count(),
    ]);
    return paged(items, total, page, pageSize);
  }

  // ── Step 2: map columns ──
  async setMapping(id: string, input: z.infer<typeof mappingInput>, actor: Actor) {
    const job = await this.editable(id);
    const custom = await this.customFieldDefs();
    const mapping = Object.fromEntries(job.headers.map((h) => [h, input.mapping[h] ?? 'ignore']));
    const problems = mappingProblems(mapping, job.headers, custom.map((c) => c.key));
    if (problems.length) throw new BadRequestException({ message: problems[0], errors: problems.map((p) => ({ path: 'mapping', message: p })), code: 'MAPPING_INCOMPLETE' });
    await this.prisma.importJob.update({ where: { id }, data: { mapping, status: 'UPLOADED', validRows: 0, errorRows: 0, duplicateRows: 0 } });
    if (input.saveMapping) {
      const row = await this.prisma.setting.findUnique({ where: { key: 'import_mappings' } });
      const all = { ...((row?.value ?? {}) as Record<string, unknown>), [signature(job.headers)]: mapping };
      await this.prisma.setting.upsert({ where: { key: 'import_mappings' }, create: { key: 'import_mappings', value: all as Prisma.InputJsonValue, updatedById: actor.id }, update: { value: all as Prisma.InputJsonValue, updatedById: actor.id } });
    }
    return this.get(id);
  }

  private async editable(id: string) {
    const job = await this.prisma.importJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException('Import not found');
    if (!['UPLOADED', 'VALIDATED'].includes(job.status)) throw new BadRequestException({ message: 'This import has already started and cannot be changed.', code: 'IMPORT_STARTED' });
    return job;
  }

  // ── Step 3: validate and preview ──
  async validate(id: string) {
    const job = await this.editable(id);
    const mapping = job.mapping as Record<string, string>;
    const custom = await this.customFieldDefs();
    const problems = mappingProblems(mapping, job.headers, custom.map((c) => c.key));
    if (problems.length) throw new BadRequestException({ message: problems[0], code: 'MAPPING_INCOMPLETE' });
    const matching = await this.settings.get('matching');
    const rules = matching.rules.filter((r) => r.enabled).sort((a, b) => a.priority - b.priority);

    const seenMobiles = new Map<string, number>();
    let valid = 0;
    let errors = 0;
    let dups = 0;
    let cursor = 0;
    for (;;) {
      const rows = await this.prisma.importRow.findMany({ where: { jobId: id, rowNumber: { gt: cursor } }, orderBy: { rowNumber: 'asc' }, take: 500 });
      if (!rows.length) break;
      cursor = rows[rows.length - 1]!.rowNumber;
      const checks = rows.map((r) => ({ row: r, check: checkRow(r.raw as Record<string, unknown>, mapping, custom) }));

      // Bulk lookups for the matching rules (preview only; processing re-checks each row).
      const mobiles = [...new Set(checks.map((c) => c.check.normalized.mobile).filter((x): x is string => Boolean(x)))];
      const emails = [...new Set(checks.map((c) => c.check.normalized.email).filter((x): x is string => Boolean(x)))];
      const pins = [...new Set(checks.map((c) => c.check.normalized.pincode).filter((x): x is string => Boolean(x)))];
      const sel = { id: true, code: true, fullName: true, mobile: true, email: true, pincode: true } as const;
      const [byMobile, byEmail, byPin] = await Promise.all([
        mobiles.length ? this.prisma.customer.findMany({ where: { status: { not: 'MERGED' }, mobile: { in: mobiles } }, select: sel }) : [],
        emails.length ? this.prisma.customer.findMany({ where: { status: { not: 'MERGED' }, email: { in: emails, mode: 'insensitive' } }, select: sel }) : [],
        pins.length && rules.some((r) => r.match === 'name_pin') ? this.prisma.customer.findMany({ where: { status: { not: 'MERGED' }, pincode: { in: pins } }, select: sel }) : [],
      ]);

      const updates: { id: string; result: string; errors: string[]; notes: string[]; normalized: NormalisedRow; matchedCustomerId: string | null }[] = [];
      for (const { row, check } of checks) {
        const n = check.normalized;
        const notes = [...check.changes];
        let result = 'VALID';
        let matched: string | null = null;
        if (check.errors.length) {
          result = 'ERROR';
        } else {
          for (const rule of rules) {
            let hit: { id: string; code: string; fullName: string } | undefined;
            if (rule.match === 'mobile' && n.mobile) hit = byMobile.find((c) => c.mobile === n.mobile);
            else if (rule.match === 'email' && n.email) hit = byEmail.find((c) => c.email?.toLowerCase() === n.email);
            else if (rule.match === 'name_pin' && n.pincode && n.fullName) hit = byPin.find((c) => c.pincode === n.pincode && namesSimilar(c.fullName, n.fullName!));
            if (hit) {
              result = 'DUPLICATE';
              matched = hit.id;
              notes.push(`Matches ${hit.fullName} (${hit.code}) on ${rule.match === 'name_pin' ? 'name + PIN' : rule.match}`);
              break;
            }
          }
          if (result === 'VALID' && n.mobile) {
            const prev = seenMobiles.get(n.mobile);
            if (prev) {
              result = 'DUPLICATE';
              notes.push(`Same mobile as row ${prev} in this file`);
            }
          }
          if (n.mobile && !seenMobiles.has(n.mobile)) seenMobiles.set(n.mobile, row.rowNumber);
        }
        if (result === 'VALID') valid++;
        else if (result === 'ERROR') errors++;
        else dups++;
        updates.push({ id: row.id, result, errors: check.errors, notes, normalized: n, matchedCustomerId: matched });
      }
      await this.prisma.$transaction(
        updates.map((u) =>
          this.prisma.importRow.update({
            where: { id: u.id },
            data: { result: u.result, errors: u.errors, notes: u.notes, normalized: u.normalized as unknown as Prisma.InputJsonValue, matchedCustomerId: u.matchedCustomerId, processed: false },
          }),
        ),
      );
    }
    await this.prisma.importJob.update({ where: { id }, data: { status: 'VALIDATED', validRows: valid, errorRows: errors, duplicateRows: dups } });
    return this.get(id);
  }

  async rows(id: string, result: string | undefined, page: number, pageSize: number) {
    const where: Prisma.ImportRowWhereInput = { jobId: id, ...(result ? { result: { in: result.split(',') } } : {}) };
    const [items, total] = await Promise.all([
      this.prisma.importRow.findMany({ where, orderBy: { rowNumber: 'asc' }, ...skipTake(page, pageSize) }),
      this.prisma.importRow.count({ where }),
    ]);
    return paged(
      items.map((r) => {
        const n = r.normalized as Partial<NormalisedRow>;
        return {
          rowNumber: r.rowNumber,
          result: r.result,
          errors: r.errors,
          notes: r.notes,
          raw: r.raw,
          fullName: n.fullName ?? null,
          mobile: n.mobile ?? null,
          mobileDisplay: formatMobile(n.mobile ?? null),
          state: n.state ?? null,
          pincode: n.pincode ?? null,
          matchedCustomerId: r.matchedCustomerId,
        };
      }),
      total,
      page,
      pageSize,
    );
  }

  async errorFile(id: string) {
    const job = await this.prisma.importJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException('Import not found');
    const rows = await this.prisma.importRow.findMany({ where: { jobId: id, result: { in: ['ERROR', 'FAILED'] } }, orderBy: { rowNumber: 'asc' } });
    const columns = [{ key: '__row', header: 'Row' }, ...job.headers.map((h) => ({ key: h, header: h })), { key: '__errors', header: 'Errors' }];
    const csvText = toCsv({
      name: 'Errors',
      columns,
      rows: rows.map((r) => ({ ...(r.raw as Record<string, unknown>), __row: r.rowNumber, __errors: r.errors.join(' · ') })),
    });
    const base = job.fileName.replace(/\.[^.]+$/, '').replace(/[^\w\-]+/g, '_');
    return { fileName: `${base}_errors.csv`, buffer: Buffer.from('﻿' + csvText, 'utf8'), count: rows.length };
  }

  // ── Step 4: duplicates and consent ──
  async setOptions(id: string, input: z.infer<typeof optionsInput>) {
    await this.editable(id);
    const matching = await this.settings.get('matching');
    const action = input.duplicateAction ?? matching.importDefaultAction;
    if (action === 'UPDATE_SELECTED') {
      if (!input.updateFields.length) throw new BadRequestException({ message: 'Choose which fields the file may overwrite.', code: 'NO_UPDATE_FIELDS' });
      const notAllowed = input.updateFields.filter((f) => !matching.importOverwriteFields.includes(f));
      if (notAllowed.length) {
        throw new BadRequestException({
          message: `${notAllowed.join(', ')} may not be overwritten under the agreed update rules (Settings › Duplicate matching rules).`,
          code: 'FIELD_NOT_ALLOWED',
        });
      }
    }
    await this.prisma.importJob.update({
      where: { id },
      data: {
        duplicateAction: action,
        updateFields: action === 'UPDATE_SELECTED' ? input.updateFields : [],
        consentStatus: input.consentStatus,
        consentEvidence: input.consentEvidence,
        tagNames: [...new Set(input.tagNames)],
      },
    });
    return this.get(id);
  }

  // ── Step 5: run ──
  async start(id: string, actor: Actor) {
    const job = await this.prisma.importJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException('Import not found');
    if (job.status !== 'VALIDATED') throw new BadRequestException({ message: job.status === 'UPLOADED' ? 'Validate the file before importing.' : job.status === 'CANCELLED' ? 'This import was cancelled. Upload the file again to import it.' : 'This import has already started.', code: 'NOT_READY' });
    if (job.duplicateAction === 'UPDATE_SELECTED' && !job.updateFields.length) throw new BadRequestException('Choose which fields the file may overwrite.');
    if (job.consentStatus === 'OPTED_IN' && !job.consentEvidence) throw new BadRequestException('Consent evidence is required to import contacts as opted in.');
    // Error rows are skipped up front and counted as failed.
    await this.prisma.importRow.updateMany({ where: { jobId: id, result: 'ERROR' }, data: { processed: true } });
    await this.prisma.importJob.update({
      where: { id },
      data: { status: 'QUEUED', failedCount: job.errorRows, processedRows: job.errorRows, createdCount: 0, updatedCount: 0, reviewCount: 0, skippedCount: 0, error: null },
    });
    await this.audit.log(actor, {
      action: 'Import started',
      module: 'Import / Export',
      recordType: 'Import',
      recordId: id,
      recordLabel: `${job.fileName} · Batch #${job.batchNo}`,
      details: `${job.totalRows} rows · duplicates: ${job.duplicateAction} · consent: ${job.consentStatus}`,
      after: { duplicateAction: job.duplicateAction, updateFields: job.updateFields, consentStatus: job.consentStatus, consentEvidence: job.consentEvidence, tags: job.tagNames },
    });
    await this.queue.add(QUEUES.IMPORTS, 'process', { jobId: id }, { attempts: 1 });
    return this.get(id);
  }

  /** Spreadsheet row number of the first row not yet processed (rows start at 2, under the header). */
  private async nextRow(jobId: string): Promise<number | null> {
    const r = await this.prisma.importRow.findFirst({ where: { jobId, processed: false }, orderBy: { rowNumber: 'asc' }, select: { rowNumber: true } });
    return r?.rowNumber ?? null;
  }

  async resume(id: string, actor: Actor) {
    const job = await this.prisma.importJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException('Import not found');
    if (job.status !== 'FAILED') throw new BadRequestException('Only an interrupted import can be resumed.');
    await this.prisma.importJob.update({ where: { id }, data: { status: 'QUEUED', error: null } });
    const next = await this.nextRow(id);
    await this.audit.log(actor, { action: 'Import resumed', module: 'Import / Export', recordType: 'Import', recordId: id, recordLabel: `${job.fileName} · Batch #${job.batchNo}`, details: next ? `From spreadsheet row ${next}` : 'No rows left to process' });
    await this.queue.add(QUEUES.IMPORTS, 'process', { jobId: id }, { attempts: 1 });
    return this.get(id);
  }

  async cancel(id: string, actor: Actor) {
    const job = await this.prisma.importJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException('Import not found');
    if (['COMPLETED', 'CANCELLED'].includes(job.status)) throw new BadRequestException('This import has already finished.');
    await this.prisma.importJob.update({ where: { id }, data: { status: 'CANCELLED', finishedAt: new Date() } });
    await this.audit.log(actor, { action: 'Import cancelled', module: 'Import / Export', recordType: 'Import', recordId: id, recordLabel: `${job.fileName} · Batch #${job.batchNo}`, details: `${job.processedRows} of ${job.totalRows} rows processed` });
    return this.get(id);
  }

  /** Background job: processes remaining rows in batches, each batch in a transaction. */
  async process(jobId: string) {
    const job = await this.prisma.importJob.findUnique({ where: { id: jobId } });
    if (!job || !['QUEUED', 'RUNNING'].includes(job.status)) return;
    await this.prisma.importJob.update({ where: { id: jobId }, data: { status: 'RUNNING', startedAt: job.startedAt ?? new Date() } });
    const matching = await this.settings.get('matching');
    const allowedUpdate = new Set(job.updateFields.filter((f) => matching.importOverwriteFields.includes(f)));
    const tagNames = job.tagNames;
    let batchNo = 0;

    for (;;) {
      const fresh = await this.prisma.importJob.findUnique({ where: { id: jobId }, select: { status: true } });
      if (fresh?.status !== 'RUNNING') return; // cancelled
      const rows = await this.prisma.importRow.findMany({ where: { jobId, processed: false }, orderBy: { rowNumber: 'asc' }, take: job.batchSize });
      if (!rows.length) break;
      batchNo++;
      const counts = { created: 0, updated: 0, review: 0, skipped: 0, failed: 0 };
      try {
        await this.prisma.$transaction(
          async (tx) => {
            for (const r of rows) {
              const outcome = await this.processRow(tx, job, r, allowedUpdate, tagNames);
              counts[outcome.count]++;
            }
          },
          { timeout: 120000 },
        );
      } catch (batchErr) {
        // Retry the batch row by row so one bad row does not fail the others.
        Object.assign(counts, { created: 0, updated: 0, review: 0, skipped: 0, failed: 0 });
        try {
          for (const r of rows) {
            try {
              const outcome = await this.prisma.$transaction((tx) => this.processRow(tx, job, r, allowedUpdate, tagNames));
              counts[outcome.count]++;
            } catch (rowErr) {
              if (isConnectionError(rowErr)) throw rowErr;
              counts.failed++;
              await this.prisma.importRow.update({ where: { id: r.id }, data: { processed: true, result: 'FAILED', errors: [`Could not save: ${(rowErr as Error).message.split('\n').pop()?.slice(0, 200)}`] } });
            }
          }
        } catch (fatal) {
          const saved = await this.prisma.importJob.findUnique({ where: { id: jobId } }).catch(() => null);
          const next = await this.nextRow(jobId).catch(() => null);
          const msg = `Import stopped at batch ${batchNo} because the database was unavailable (${(fatal as Error).message.slice(0, 120)}). ${saved ? `${saved.processedRows.toLocaleString('en-IN')} rows were saved; resume to continue${next ? ` from spreadsheet row ${next}` : ''}.` : 'Resume to continue.'}`;
          this.logger.error(msg);
          await this.prisma.importJob.update({ where: { id: jobId }, data: { status: 'FAILED', error: msg } }).catch(() => undefined);
          void batchErr;
          return;
        }
      }
      await this.prisma.importJob.update({
        where: { id: jobId },
        data: {
          processedRows: { increment: rows.length },
          createdCount: { increment: counts.created },
          updatedCount: { increment: counts.updated },
          reviewCount: { increment: counts.review },
          skippedCount: { increment: counts.skipped },
          failedCount: { increment: counts.failed },
        },
      });
    }

    const done = await this.prisma.importJob.update({ where: { id: jobId }, data: { status: 'COMPLETED', finishedAt: new Date() } });
    await this.audit.log(
      { id: job.uploadedById ?? undefined, name: job.uploadedByName ?? 'System' },
      {
        action: 'Import',
        module: 'Import / Export',
        recordType: 'Import',
        recordId: jobId,
        recordLabel: `${job.fileName} · Batch #${job.batchNo}`,
        details: `Import finished: ${done.createdCount} created, ${done.updatedCount} updated, ${done.reviewCount} sent to review, ${done.skippedCount} skipped, ${done.failedCount} failed`,
        after: { created: done.createdCount, updated: done.updatedCount, review: done.reviewCount, skipped: done.skippedCount, failed: done.failedCount },
      },
    );
  }

  private async processRow(
    tx: Prisma.TransactionClient,
    job: { id: string; batchNo: number; duplicateAction: string; consentStatus: 'UNVERIFIED' | 'OPTED_IN' | 'OPTED_OUT' | 'NOT_GIVEN'; consentEvidence: string | null; uploadedById: string | null },
    row: { id: string; normalized: unknown; result: string },
    allowedUpdate: Set<string>,
    jobTags: string[],
  ): Promise<{ count: 'created' | 'updated' | 'review' | 'skipped' | 'failed' }> {
    const n = row.normalized as NormalisedRow;
    const finish = async (result: string, notes: string[] = [], matchedCustomerId?: string | null) => {
      await tx.importRow.update({ where: { id: row.id }, data: { processed: true, result, ...(notes.length ? { notes: { push: notes } } : {}), ...(matchedCustomerId !== undefined ? { matchedCustomerId } : {}) } });
    };
    if (!n?.mobile || !n.fullName) {
      await finish('FAILED', ['Row was not validated']);
      return { count: 'failed' };
    }

    const match = await this.matching.find({ mobile: n.mobile, email: n.email, fullName: n.fullName, pincode: n.pincode }, { db: tx });
    const action = job.duplicateAction;

    if (match) {
      if (action === 'SKIP') {
        await finish('SKIPPED', [`Existing customer ${match.customer.code} kept as it is`], match.customer.id);
        return { count: 'skipped' };
      }
      if (action === 'REVIEW' || match.action === 'REVIEW' || match.action === 'AMBIGUOUS') {
        const created = await this.createCustomer(tx, job, n, jobTags);
        await this.matching.flagPair(match.customer.id, created.id, match.matchedOn, 'IMPORT', tx);
        await finish('REVIEW', [`Created ${created.code}; sent to duplicate review with ${match.customer.code}`], match.customer.id);
        return { count: 'review' };
      }
      // FILL_EMPTY or UPDATE_SELECTED on a LINK match
      const existing = await tx.customer.findUniqueOrThrow({ where: { id: match.customer.id }, include: { tags: { include: { tag: true } } } });
      const data: Prisma.CustomerUpdateInput = {};
      const changed: string[] = [];
      const scalar = ['fullName', 'email', 'address', 'city', 'district', 'state', 'pincode', 'country'] as const;
      for (const f of scalar) {
        const incoming = n[f];
        if (!incoming) continue;
        const current = existing[f];
        const overwrite = action === 'UPDATE_SELECTED' && allowedUpdate.has(f);
        const empty = current === null || current === undefined || current === '';
        if ((empty && f !== 'fullName') || (overwrite && current !== incoming)) {
          (data as Record<string, unknown>)[f] = incoming;
          changed.push(f);
        }
      }
      if (n.cropTypes.length) {
        const merged = action === 'UPDATE_SELECTED' && allowedUpdate.has('cropTypes') ? n.cropTypes : [...new Set([...existing.cropTypes, ...n.cropTypes])];
        if (merged.join('|') !== existing.cropTypes.join('|') && (existing.cropTypes.length === 0 || allowedUpdate.has('cropTypes'))) {
          data.cropTypes = merged;
          changed.push('cropTypes');
        }
      }
      const cf = (existing.customFields ?? {}) as Record<string, unknown>;
      const newCf = { ...cf };
      for (const [k, v] of Object.entries(n.customFields ?? {})) if (cf[k] === undefined || cf[k] === null || cf[k] === '') newCf[k] = v;
      if (JSON.stringify(newCf) !== JSON.stringify(cf)) {
        data.customFields = newCf as Prisma.InputJsonValue;
        changed.push('customFields');
      }
      const tagList = [...n.tags, ...jobTags];
      const existingTagNames = new Set(existing.tags.map((t) => t.tag.name.toLowerCase()));
      const newTags = tagList.filter((t) => !existingTagNames.has(t.toLowerCase()));
      if (Object.keys(data).length) await tx.customer.update({ where: { id: existing.id }, data });
      if (newTags.length) {
        const tags = await this.customers.ensureTags(newTags, tx);
        await tx.customerTag.createMany({ data: tags.map((t) => ({ customerId: existing.id, tagId: t.id })), skipDuplicates: true });
        changed.push('tags');
      }
      for (const note of n.notes) await tx.customerNote.create({ data: { customerId: existing.id, authorId: job.uploadedById, body: `${note} (Excel import batch #${job.batchNo})` } });
      if (!changed.length) {
        await finish('SKIPPED', [`Matched ${existing.code}; nothing to fill`], existing.id);
        return { count: 'skipped' };
      }
      await finish('UPDATED', [`Updated ${existing.code}: ${changed.join(', ')}`], existing.id);
      return { count: 'updated' };
    }

    const created = await this.createCustomer(tx, job, n, jobTags);
    await finish('CREATED', [`Created ${created.code}`], created.id);
    return { count: 'created' };
  }

  private async createCustomer(
    tx: Prisma.TransactionClient,
    job: { id: string; batchNo: number; consentStatus: 'UNVERIFIED' | 'OPTED_IN' | 'OPTED_OUT' | 'NOT_GIVEN'; consentEvidence: string | null; uploadedById: string | null },
    n: NormalisedRow,
    jobTags: string[],
  ) {
    const [seq] = await this.customers.allocateSeqs(1, tx);
    const tags = await this.customers.ensureTags([...n.tags, ...jobTags], tx);
    const consentSource = `Excel import batch #${job.batchNo}`;
    const c = await tx.customer.create({
      data: {
        seq: seq!,
        code: CustomersService.codeFor(seq!),
        fullName: n.fullName!,
        mobile: n.mobile,
        mobileValid: n.mobileValid,
        email: n.email,
        address: n.address,
        city: n.city,
        district: n.district,
        state: n.state,
        pincode: n.pincode,
        country: n.country || 'India',
        cropTypes: n.cropTypes,
        customFields: (n.customFields ?? {}) as Prisma.InputJsonValue,
        source: 'EXCEL_IMPORT',
        importJobId: job.id,
        consentStatus: job.consentStatus,
        consentSource,
        consentAt: job.consentStatus === 'OPTED_IN' ? new Date() : null,
        consentEvidence: job.consentStatus === 'OPTED_IN' ? job.consentEvidence : null,
        tags: { create: tags.map((t) => ({ tagId: t.id })) },
      },
    });
    await tx.consentRecord.create({ data: { customerId: c.id, status: job.consentStatus, source: consentSource, evidence: job.consentEvidence, recordedById: job.uploadedById } });
    for (const note of n.notes) await tx.customerNote.create({ data: { customerId: c.id, authorId: job.uploadedById, body: note } });
    return c;
  }

  // ── Consent verification by import batch ──
  async consentPending() {
    const where: Prisma.CustomerWhereInput = { source: 'EXCEL_IMPORT', consentStatus: 'UNVERIFIED', status: 'ACTIVE' };
    const [total, groups] = await Promise.all([
      this.prisma.customer.count({ where }),
      this.prisma.customer.groupBy({ by: ['importJobId'], where, _count: true }),
    ]);
    const jobs = await this.prisma.importJob.findMany({ where: { id: { in: groups.map((g) => g.importJobId).filter((x): x is string => Boolean(x)) } }, select: { id: true, batchNo: true, fileName: true, createdAt: true } });
    const byId = new Map(jobs.map((j) => [j.id, j]));
    return {
      total,
      batches: groups
        .map((g) => ({ importId: g.importJobId, batchNo: g.importJobId ? (byId.get(g.importJobId)?.batchNo ?? null) : null, fileName: g.importJobId ? (byId.get(g.importJobId)?.fileName ?? 'Unknown file') : 'No batch recorded', importedAt: g.importJobId ? (byId.get(g.importJobId)?.createdAt ?? null) : null, unverified: g._count }))
        .sort((a, b) => (b.batchNo ?? 0) - (a.batchNo ?? 0)),
    };
  }

  async verifyConsent(id: string, input: z.infer<typeof verifyConsentInput>, actor: Actor) {
    const job = await this.prisma.importJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException('Import not found');
    const targets = await this.prisma.customer.findMany({ where: { importJobId: id, consentStatus: 'UNVERIFIED', status: 'ACTIVE' }, select: { id: true } });
    if (!targets.length) throw new BadRequestException('No contacts in this batch are waiting for consent verification.');
    const source = `Verified: ${input.evidenceType} (Excel import batch #${job.batchNo})`;
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.customer.updateMany({ where: { id: { in: targets.map((t) => t.id) } }, data: { consentStatus: 'OPTED_IN', consentSource: source, consentEvidence: input.evidenceReference, consentAt: now, optedOutAt: null } });
      await tx.consentRecord.createMany({ data: targets.map((t) => ({ customerId: t.id, status: 'OPTED_IN' as const, source, evidence: input.evidenceReference, recordedById: actor.id, recordedAt: now })) });
      await this.audit.log(
        actor,
        { action: 'Consent verified', module: 'Customers', recordType: 'Import', recordId: id, recordLabel: `${job.fileName} · Batch #${job.batchNo}`, details: `Marked ${targets.length} as verified · ${input.evidenceType}: ${input.evidenceReference}` },
        tx,
      );
    });
    return { verified: targets.length };
  }

  async template() {
    const custom = (await this.customFieldDefs()).filter((c) => c.key !== 'crop_type');
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Shramik CRM';
    const ws = wb.addWorksheet('Customers');
    const cols = ['Full name', 'Mobile', 'Email', 'Address', 'City / village', 'District', 'State', 'PIN code', 'Crop type', 'Tags', 'Notes', ...custom.map((c) => c.label)];
    ws.columns = cols.map((h) => ({ header: h, key: h, width: Math.max(14, h.length + 4) }));
    ws.getRow(1).font = { bold: true };
    ws.getColumn(2).numFmt = '@';
    ws.getColumn(8).numFmt = '@';
    const info = wb.addWorksheet('Instructions');
    info.columns = [{ header: 'Column', key: 'c', width: 22 }, { header: 'How to fill it', key: 'h', width: 90 }];
    info.getRow(1).font = { bold: true };
    [
      ['Full name', 'Required.'],
      ['Mobile', 'Required. 10-digit Indian mobile; spaces, 0 or +91 prefixes are fine. Saved as +91.'],
      ['Email', 'Optional. Used to match WooCommerce accounts.'],
      ['State', 'Full name or short code (PB, HR, UP). Spellings such as Panjab are corrected.'],
      ['PIN code', '6 digits.'],
      ['Crop type', 'Comma-separated, e.g. Wheat, Paddy. Gehu and Dhan are understood.'],
      ['Tags', 'Comma-separated.'],
      ['Consent', 'Imported contacts are Unverified until consent is verified with evidence. They are excluded from campaigns until then.'],
      ['First row', 'Keep the column names in the first row. Do not merge cells.'],
    ].forEach(([c, h]) => info.addRow({ c, h }));
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}

function signature(headers: string[]) {
  return headers.map(headerKey).sort().join('|');
}

function jsonSafe(row: Record<string, unknown>): Prisma.InputJsonValue {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = v instanceof Date ? v.toISOString().slice(0, 10) : v === undefined ? null : v;
  return out as Prisma.InputJsonValue;
}

/** Turns an exceljs cell value into a plain value (text, number, date, formula result, rich text, hyperlink). */
export function cellValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('result' in o) return cellValue(o.result);
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join('');
    if ('text' in o) return cellValue(o.text);
    if ('error' in o) return null;
    return String(v);
  }
  if (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) >= 1e9) return String(v); // phone numbers stored as numbers
  return v;
}

function isConnectionError(e: unknown) {
  const msg = String((e as Error)?.message ?? '');
  const code = (e as { code?: string })?.code ?? '';
  return /ECONNREFUSED|ECONNRESET|Connection terminated|Can't reach database|connect ETIMEDOUT/i.test(msg) || ['P1001', 'P1002', 'P1017', 'P2024'].includes(code);
}
