import { ForbiddenException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { PrismaService } from '../../common/prisma.service.js';
import { StorageService } from '../../common/storage.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { QUEUES, QueueService } from '../../queue/queue.service.js';
import { PERMISSIONS } from '../../common/permissions.js';
import type { Actor } from '../../common/actor.js';
import type { Prisma } from '../../generated/prisma/client.js';

export interface ExportColumn {
  key: string;
  header: string;
  width?: number;
}
export interface ExportSheet {
  name: string;
  columns: ExportColumn[];
  rows: Record<string, unknown>[];
}
export type ExportSource = (params: Record<string, unknown>) => Promise<ExportSheet[]>;

export interface ExportRequest {
  kind: string;
  format: 'CSV' | 'XLSX';
  params: Record<string, unknown>;
  description: string;
}

/**
 * Export centre (M9, M10 restricted exports). Every export runs as a background job, is written to
 * the audit log and is downloadable through a signed link that expires (24 h by default).
 */
const PHONE_LIKE = /^\+?\d[\d ]{5,}$/;

@Injectable()
export class ExportsService implements OnModuleInit {
  private readonly logger = new Logger('Exports');
  private sources = new Map<string, ExportSource>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit() {
    this.queue.register(QUEUES.EXPORTS, 'build', (d: { exportId: string }) => this.build(d.exportId));
    this.queue.register(QUEUES.MAINTENANCE, 'expire-exports', () => this.expireOld());
    this.queue.schedule('expire-exports', QUEUES.MAINTENANCE, 'expire-exports', '15 * * * *');
  }

  registerSource(kind: string, source: ExportSource) {
    this.sources.set(kind, source);
  }

  async request(actor: Actor, req: ExportRequest) {
    if (!actor.permissions.includes(PERMISSIONS.DATA_EXPORT)) {
      throw new ForbiddenException({ message: 'Your role cannot export data. Ask a Manager.', code: 'NO_EXPORT_PERMISSION' });
    }
    const security = await this.settings.get('security');
    const allow = security.exportIpAllowlist.split(',').map((s) => s.trim()).filter(Boolean);
    if (allow.length && !allow.some((prefix) => (actor.ip ?? '').startsWith(prefix.replace(/\*$/, '')))) {
      throw new ForbiddenException({ message: 'Exports are only allowed from the office network.', code: 'EXPORT_IP_BLOCKED' });
    }
    if (!this.sources.has(req.kind)) throw new ForbiddenException(`Unknown export type ${req.kind}`);
    const job = await this.prisma.exportJob.create({
      data: {
        kind: req.kind,
        description: req.description,
        params: req.params as Prisma.InputJsonValue,
        format: req.format,
        requestedById: actor.id,
        requestedBy: actor.name,
      },
    });
    await this.audit.log(actor, {
      action: 'Export',
      module: 'Import / Export',
      recordType: 'Export',
      recordId: job.id,
      recordLabel: req.description,
      details: `${req.format} · ${describeFilters(req.params)}`,
      after: req.params,
    });
    await this.queue.add(QUEUES.EXPORTS, 'build', { exportId: job.id }, { attempts: 2 });
    return { id: job.id, status: job.status, message: "Export started. You'll find it in Import / Export › Exports." };
  }

  async build(exportId: string) {
    const job = await this.prisma.exportJob.findUnique({ where: { id: exportId } });
    if (!job || job.status === 'READY') return;
    await this.prisma.exportJob.update({ where: { id: exportId }, data: { status: 'RUNNING' } });
    try {
      const source = this.sources.get(job.kind);
      if (!source) throw new Error(`No export source for ${job.kind}`);
      const sheets = await source(job.params as Record<string, unknown>);
      const base = job.description.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'export';
      const stamp = new Date().toISOString().slice(0, 10);
      let buffer: Buffer;
      let fileName: string;
      if (job.format === 'CSV') {
        buffer = Buffer.from('﻿' + toCsv(sheets[0] ?? { name: 'Sheet1', columns: [], rows: [] }), 'utf8');
        fileName = `${base}_${stamp}.csv`;
      } else {
        buffer = await toXlsx(sheets);
        fileName = `${base}_${stamp}.xlsx`;
      }
      const key = this.storage.newKey('exports', fileName);
      await this.storage.put(key, buffer);
      const retention = await this.settings.get('retention');
      const rowCount = sheets.reduce((n, s) => n + s.rows.length, 0);
      await this.prisma.exportJob.update({
        where: { id: exportId },
        data: { status: 'READY', filePath: key, fileName, rowCount, completedAt: new Date(), expiresAt: new Date(Date.now() + retention.exportFileHours * 3600000) },
      });
    } catch (e) {
      this.logger.error(`Export ${exportId} failed: ${(e as Error).message}`);
      await this.prisma.exportJob.update({ where: { id: exportId }, data: { status: 'FAILED', error: (e as Error).message.slice(0, 500) } });
      throw e;
    }
  }

  async expireOld() {
    const old = await this.prisma.exportJob.findMany({ where: { status: 'READY', expiresAt: { lt: new Date() } } });
    for (const e of old) {
      if (e.filePath) await this.storage.remove(e.filePath);
      await this.prisma.exportJob.update({ where: { id: e.id }, data: { status: 'EXPIRED', filePath: null } });
    }
    return { expired: old.length };
  }
}

export function describeFilters(params: Record<string, unknown>): string {
  const f = (params.filters ?? params) as Record<string, unknown>;
  const parts = Object.entries(f)
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length))
    .slice(0, 6)
    .map(([k, v]) => `${k} = ${Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
  return parts.length ? `Filters: ${parts.join('; ')}` : 'No filters';
}

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = v instanceof Date ? v.toISOString() : Array.isArray(v) ? v.join(', ') : String(v);
  // Neutralise spreadsheet formula injection
  // (a plain phone number like +91 98140 22111 cannot run as a formula, so it is left as is)
  if (/^[=+\-@\t\r]/.test(s) && !PHONE_LIKE.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(sheet: ExportSheet): string {
  const lines = [sheet.columns.map((c) => csvCell(c.header)).join(',')];
  for (const r of sheet.rows) lines.push(sheet.columns.map((c) => csvCell(r[c.key])).join(','));
  return lines.join('\r\n');
}

export async function toXlsx(sheets: ExportSheet[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Shramik CRM';
  wb.created = new Date();
  for (const s of sheets.length ? sheets : [{ name: 'Sheet1', columns: [], rows: [] }]) {
    const ws = wb.addWorksheet(s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet');
    ws.columns = s.columns.map((c) => ({ header: c.header, key: c.key, width: c.width ?? Math.max(12, Math.min(40, c.header.length + 4)) }));
    ws.getRow(1).font = { bold: true };
    for (const r of s.rows) {
      const row: Record<string, unknown> = {};
      for (const c of s.columns) {
        const v = r[c.key];
        row[c.key] = Array.isArray(v) ? v.join(', ') : typeof v === 'string' && /^[=+\-@]/.test(v) && !PHONE_LIKE.test(v) ? `'${v}` : v;
      }
      ws.addRow(row);
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
