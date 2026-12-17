import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MatchingService } from './matching.service.js';
import { CustomerStatsService } from './customer-stats.service.js';
import { QUEUES, QueueService } from '../../queue/queue.service.js';
import { paged, skipTake } from '../../common/pagination.js';
import { formatMobile, namesSimilar } from '../../common/normalise.js';
import { SOURCE_LABELS } from './customers.service.js';
import type { Actor } from '../../common/actor.js';
import type { Prisma } from '../../generated/prisma/client.js';

/** Fields a reviewer can pick per side when merging. */
export const MERGE_FIELDS = ['fullName', 'mobile', 'email', 'address', 'city', 'district', 'state', 'pincode', 'consent'] as const;

export const mergeInput = z.object({
  survivorId: z.string().uuid(),
  /** field -> customer id whose value is kept */
  choices: z.partialRecord(z.enum(MERGE_FIELDS), z.string().uuid()).default({}),
});

const CONSENT_STRICTNESS: Record<string, number> = { OPTED_OUT: 4, NOT_GIVEN: 3, UNVERIFIED: 2, OPTED_IN: 1 };

/**
 * Duplicate review and merge (journey 3). Nothing is merged without a person confirming it.
 * Merge is not reversible (Q13 proposed default) and is fully audited with a snapshot.
 */
@Injectable()
export class DuplicatesService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly matching: MatchingService,
    private readonly stats: CustomerStatsService,
    private readonly queue: QueueService,
  ) {}

  onModuleInit() {
    this.queue.register(QUEUES.MAINTENANCE, 'duplicate-scan', () => this.scan());
    this.queue.schedule('weekly-duplicate-scan', QUEUES.MAINTENANCE, 'duplicate-scan', '0 2 * * 0');
  }

  async queueList(page: number, pageSize: number) {
    const where: Prisma.DuplicatePairWhereInput = { status: 'OPEN' };
    const [pairs, total] = await Promise.all([
      this.prisma.duplicatePair.findMany({ where, orderBy: [{ skippedAt: { sort: 'asc', nulls: 'first' } }, { createdAt: 'asc' }], ...skipTake(page, pageSize) }),
      this.prisma.duplicatePair.count({ where }),
    ]);
    const ids = pairs.flatMap((p) => [p.customerAId, p.customerBId]);
    const customers = await this.prisma.customer.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, fullName: true } });
    const byId = new Map(customers.map((c) => [c.id, c]));
    return paged(
      pairs.map((p) => ({ id: p.id, a: byId.get(p.customerAId), b: byId.get(p.customerBId), matchedOn: p.matchedOn, foundBy: p.foundBy, createdAt: p.createdAt, skippedAt: p.skippedAt })),
      total,
      page,
      pageSize,
    );
  }

  async compare(pairId: string) {
    const pair = await this.prisma.duplicatePair.findUnique({ where: { id: pairId } });
    if (!pair) throw new NotFoundException('Pair not found');
    const load = (id: string) =>
      this.prisma.customer.findUniqueOrThrow({
        where: { id },
        include: { tags: { include: { tag: true } }, _count: { select: { orders: true, notes: true, recipients: true } } },
      });
    let [a, b] = await Promise.all([load(pair.customerAId), load(pair.customerBId)]);
    // Main profile defaults to the one with more orders, then the older one.
    if (b._count.orders > a._count.orders || (b._count.orders === a._count.orders && b.seq < a.seq)) [a, b] = [b, a];
    const view = (c: typeof a) => ({
      id: c.id,
      code: c.code,
      status: c.status,
      fullName: c.fullName,
      mobile: c.mobile,
      mobileDisplay: formatMobile(c.mobile),
      email: c.email,
      address: c.address,
      city: c.city,
      district: c.district,
      state: c.state,
      pincode: c.pincode,
      source: SOURCE_LABELS[c.source],
      consentStatus: c.consentStatus,
      consentAt: c.consentAt,
      tags: c.tags.map((t) => t.tag.name),
      orders: c._count.orders,
      notes: c._count.notes,
      campaigns: c._count.recipients,
    });
    const strictConsent = (CONSENT_STRICTNESS[b.consentStatus] ?? 0) > (CONSENT_STRICTNESS[a.consentStatus] ?? 0) ? b.id : a.id;
    return {
      pair: { id: pair.id, matchedOn: pair.matchedOn, foundBy: pair.foundBy, status: pair.status },
      main: view(a),
      other: view(b),
      defaults: Object.fromEntries(MERGE_FIELDS.map((f) => [f, f === 'consent' ? strictConsent : chooseDefault(a, b, f)])),
      consentConflict: a.consentStatus !== b.consentStatus,
    };
  }

  async merge(pairId: string, input: z.infer<typeof mergeInput>, actor: Actor) {
    const pair = await this.prisma.duplicatePair.findUnique({ where: { id: pairId } });
    if (!pair || pair.status !== 'OPEN') throw new BadRequestException('This pair is no longer open for review.');
    if (![pair.customerAId, pair.customerBId].includes(input.survivorId)) throw new BadRequestException('Main profile must be one of the pair.');
    const mergedId = input.survivorId === pair.customerAId ? pair.customerBId : pair.customerAId;

    const [survivor, merged] = await Promise.all([
      this.prisma.customer.findUniqueOrThrow({ where: { id: input.survivorId }, include: { tags: true } }),
      this.prisma.customer.findUniqueOrThrow({ where: { id: mergedId }, include: { tags: true } }),
    ]);
    if (survivor.status === 'MERGED' || merged.status === 'MERGED') throw new BadRequestException('One of these profiles was already merged.');

    const pickFrom = (f: (typeof MERGE_FIELDS)[number]) => (input.choices[f] === merged.id ? merged : survivor);
    const consentSrc = pickFrom('consent');
    const update: Prisma.CustomerUpdateInput = {
      fullName: pickFrom('fullName').fullName,
      mobile: pickFrom('mobile').mobile,
      mobileValid: pickFrom('mobile').mobileValid,
      email: pickFrom('email').email,
      address: pickFrom('address').address,
      city: pickFrom('city').city,
      district: pickFrom('district').district,
      state: pickFrom('state').state,
      pincode: pickFrom('pincode').pincode,
      consentStatus: consentSrc.consentStatus,
      consentSource: consentSrc.consentSource,
      consentAt: consentSrc.consentAt,
      consentEvidence: consentSrc.consentEvidence,
      optedOutAt: consentSrc.optedOutAt,
      optOutReason: consentSrc.optOutReason,
      cropTypes: [...new Set([...survivor.cropTypes, ...merged.cropTypes])],
      customFields: { ...((merged.customFields as object) ?? {}), ...((survivor.customFields as object) ?? {}) } as Prisma.InputJsonValue,
      wooCustomerId: survivor.wooCustomerId ?? merged.wooCustomerId,
      assignedTo: survivor.assignedToId || merged.assignedToId ? { connect: { id: (survivor.assignedToId ?? merged.assignedToId)! } } : undefined,
    };

    const snapshot = JSON.parse(JSON.stringify(merged)) as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      // Free unique-ish identifiers on the merged profile first.
      await tx.customer.update({ where: { id: merged.id }, data: { status: 'MERGED', mergedIntoId: survivor.id, wooCustomerId: null } });
      await tx.customer.update({ where: { id: survivor.id }, data: update });
      await tx.order.updateMany({ where: { customerId: merged.id }, data: { customerId: survivor.id } });
      await tx.customerNote.updateMany({ where: { customerId: merged.id }, data: { customerId: survivor.id } });
      await tx.consentRecord.updateMany({ where: { customerId: merged.id }, data: { customerId: survivor.id } });
      await tx.campaignRecipient.updateMany({ where: { customerId: merged.id }, data: { customerId: survivor.id } });
      await tx.customerTag.createMany({ data: merged.tags.map((t) => ({ customerId: survivor.id, tagId: t.tagId })), skipDuplicates: true });
      await tx.customerTag.deleteMany({ where: { customerId: merged.id } });
      const lists = await tx.listMember.findMany({ where: { customerId: merged.id } });
      await tx.listMember.createMany({ data: lists.map((l) => ({ listId: l.listId, customerId: survivor.id })), skipDuplicates: true });
      await tx.listMember.deleteMany({ where: { customerId: merged.id } });
      await tx.duplicatePair.update({ where: { id: pair.id }, data: { status: 'MERGED', resolvedById: actor.id, resolvedAt: new Date() } });
      // Other open pairs that involved the merged profile now point at the survivor (or close if they collapse).
      const others = await tx.duplicatePair.findMany({ where: { status: 'OPEN', OR: [{ customerAId: merged.id }, { customerBId: merged.id }] } });
      for (const o of others) {
        const otherId = o.customerAId === merged.id ? o.customerBId : o.customerAId;
        await tx.duplicatePair.delete({ where: { id: o.id } });
        if (otherId !== survivor.id) await this.matching.flagPair(survivor.id, otherId, o.matchedOn, o.foundBy, tx);
      }
      await tx.mergeRecord.create({ data: { survivorId: survivor.id, mergedId: merged.id, fieldChoices: input.choices as Prisma.InputJsonValue, mergedSnapshot: snapshot, mergedById: actor.id } });
      await this.audit.log(
        actor,
        {
          action: 'Merge',
          module: 'Customers',
          recordType: 'Customer',
          recordId: survivor.id,
          recordLabel: `${survivor.code} ${survivor.fullName}`,
          details: `Merged ${merged.code} into ${survivor.code}`,
          before: { main: survivor.code, merged: merged.code, consent: [survivor.consentStatus, merged.consentStatus] },
          after: { choices: input.choices, consent: consentSrc.consentStatus },
        },
        tx,
      );
    });
    await this.stats.recompute([survivor.id, merged.id]);
    const left = await this.prisma.duplicatePair.count({ where: { status: 'OPEN' } });
    return { survivorId: survivor.id, mergedCode: merged.code, pairsLeft: left };
  }

  async dismiss(pairId: string, actor: Actor) {
    const pair = await this.prisma.duplicatePair.update({ where: { id: pairId }, data: { status: 'DISMISSED', resolvedById: actor.id, resolvedAt: new Date() } });
    await this.audit.log(actor, { action: 'Not a duplicate', module: 'Customers', recordType: 'DuplicatePair', recordId: pair.id, details: pair.matchedOn });
    return { ok: true };
  }

  async skip(pairId: string) {
    await this.prisma.duplicatePair.update({ where: { id: pairId }, data: { skippedAt: new Date() } });
    return { ok: true };
  }

  /** Weekly scan using the matching rules: exact mobile, exact email, similar name + same PIN. */
  async scan() {
    let found = 0;
    const byMobile = await this.prisma.$queryRaw<{ ids: string[] }[]>`
      SELECT array_agg(id::text ORDER BY seq) AS ids FROM customers WHERE status <> 'MERGED' AND mobile IS NOT NULL GROUP BY mobile HAVING count(*) > 1`;
    for (const g of byMobile) for (let i = 1; i < g.ids.length; i++) if (await this.flagIfNew(g.ids[0]!, g.ids[i]!, 'Mobile (exact)')) found++;
    const byEmail = await this.prisma.$queryRaw<{ ids: string[] }[]>`
      SELECT array_agg(id::text ORDER BY seq) AS ids FROM customers WHERE status <> 'MERGED' AND email IS NOT NULL GROUP BY lower(email) HAVING count(*) > 1`;
    for (const g of byEmail) for (let i = 1; i < g.ids.length; i++) if (await this.flagIfNew(g.ids[0]!, g.ids[i]!, 'Email (exact)')) found++;
    const byPin = await this.prisma.$queryRaw<{ pincode: string; rows: { id: string; n: string; m: string | null }[] }[]>`
      SELECT pincode, json_agg(json_build_object('id', id, 'n', "fullName", 'm', mobile)) AS rows
      FROM customers WHERE status <> 'MERGED' AND pincode IS NOT NULL GROUP BY pincode HAVING count(*) > 1 AND count(*) < 400`;
    for (const g of byPin) {
      for (let i = 0; i < g.rows.length; i++)
        for (let j = i + 1; j < g.rows.length; j++) {
          const x = g.rows[i]!;
          const y = g.rows[j]!;
          if (x.m && y.m && x.m === y.m) continue; // already covered by mobile
          if (namesSimilar(x.n, y.n) && (await this.flagIfNew(x.id, y.id, 'Name + PIN'))) found++;
        }
    }
    return { found };
  }

  private async flagIfNew(a: string, b: string, matchedOn: string) {
    const [x, y] = a < b ? [a, b] : [b, a];
    const exists = await this.prisma.duplicatePair.findUnique({ where: { customerAId_customerBId: { customerAId: x, customerBId: y } } });
    if (exists) return false;
    await this.matching.flagPair(x, y, matchedOn, 'SCAN');
    return true;
  }
}

function chooseDefault(a: Record<string, unknown>, b: Record<string, unknown>, f: string) {
  const av = a[f];
  const bv = b[f];
  if ((av === null || av === undefined || av === '') && bv) return b.id as string;
  if (typeof av === 'string' && typeof bv === 'string' && f === 'address' && bv.length > av.length + 8) return b.id as string;
  return a.id as string;
}
