import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import { KvService } from '../../common/kv.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { QUEUES, QueueService } from '../../queue/queue.service.js';
import { WooApiError, WooClient } from './woo-client.js';
import { REJECTED_NOTE, WooSyncService } from './woo-sync.service.js';
import { WEBHOOK_TOPICS, wooDate, type WooCustomerPayload, type WooOrderPayload, type WooProductPayload } from './woo-mapping.js';
import { env } from '../../config/env.js';
import { randomToken } from '../../common/crypto.js';
import { paged, skipTake } from '../../common/pagination.js';
import type { Actor } from '../../common/actor.js';
import type { Prisma } from '../../generated/prisma/client.js';

const BULK_LOCK = 'woo-bulk-sync';
const STATUS_KEY = 'woocommerce_status';

type RunKind = 'MIGRATION' | 'RECONCILIATION' | 'ORDER' | 'RANGE';

interface ConnectionStatus {
  status: 'healthy' | 'error';
  message: string;
  checkedAt: string;
}

/**
 * Manual sync controls, historical migration, nightly reconciliation, connection status and webhook
 * registration. Bulk runs hold a distributed lock so two never overlap.
 */
@Injectable()
export class WooRunsService implements OnModuleInit {
  private readonly logger = new Logger('WooRuns');

  constructor(
    private readonly prisma: PrismaService,
    private readonly kv: KvService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly queue: QueueService,
    private readonly client: WooClient,
    private readonly sync: WooSyncService,
  ) {}

  onModuleInit() {
    this.queue.register(QUEUES.WOO_RECONCILE, 'run', (d: { runId: string }) => this.executeRun(d.runId));
    this.queue.register(QUEUES.WOO_RECONCILE, 'scheduled-reconcile', (d: { schedule: string }) => this.scheduledReconcile(d.schedule));
    this.queue.schedule('woo-reconcile-nightly', QUEUES.WOO_RECONCILE, 'scheduled-reconcile', '0 3 * * *', { schedule: 'nightly' });
    this.queue.schedule('woo-reconcile-six-hourly', QUEUES.WOO_RECONCILE, 'scheduled-reconcile', '0 */6 * * *', { schedule: 'six_hourly' });
  }

  // ───────────── Connection ─────────────

  private async recordConnection(ok: boolean, message: string) {
    const value: ConnectionStatus = { status: ok ? 'healthy' : 'error', message, checkedAt: new Date().toISOString() };
    await this.prisma.setting.upsert({ where: { key: STATUS_KEY }, create: { key: STATUS_KEY, value: value as never }, update: { value: value as never } });
  }

  private async connection(): Promise<ConnectionStatus | null> {
    const row = await this.prisma.setting.findUnique({ where: { key: STATUS_KEY } });
    return (row?.value as ConnectionStatus | undefined) ?? null;
  }

  async testConnection(actor: Actor) {
    await this.client.requireConfig();
    try {
      const orders = await this.client.get<unknown[]>('orders', { per_page: 1 });
      const products = await this.client.get<unknown[]>('products', { per_page: 1 });
      const msg = `Store reachable, keys valid. ${orders.total.toLocaleString('en-IN')} orders and ${products.total.toLocaleString('en-IN')} products visible.`;
      await this.recordConnection(true, msg);
      await this.audit.log(actor, { action: 'Connection test', module: 'Settings', recordType: 'Integration', recordId: 'woocommerce', recordLabel: 'WooCommerce', details: 'Succeeded' });
      return { ok: true, message: msg, orders: orders.total, products: products.total };
    } catch (e) {
      const msg = (e as Error).message;
      await this.recordConnection(false, msg);
      await this.audit.log(actor, { action: 'Connection test', module: 'Settings', recordType: 'Integration', recordId: 'woocommerce', recordLabel: 'WooCommerce', details: `Failed: ${msg}` });
      throw new BadRequestException({ message: `Could not connect: ${msg}`, code: 'CONNECTION_FAILED' });
    }
  }

  webhookDeliveryUrl() {
    return `${env().API_PUBLIC_URL.replace(/\/+$/, '')}/api/v1/webhooks/woocommerce`;
  }

  async webhookTopics() {
    const out = [];
    for (const topic of WEBHOOK_TOPICS) {
      const last = await this.prisma.syncEvent.findFirst({ where: { topic }, orderBy: { receivedAt: 'desc' } });
      const lastOk = await this.prisma.syncEvent.findFirst({ where: { topic, status: { in: ['PROCESSED', 'DUPLICATE_IGNORED'] } }, orderBy: { receivedAt: 'desc' } });
      out.push({
        topic,
        status: !last ? 'NO_DELIVERIES' : last.status === 'FAILED' ? 'FAILED' : 'HEALTHY',
        lastDeliveryAt: last?.receivedAt ?? null,
        lastSuccessAt: lastOk?.receivedAt ?? null,
        lastError: last?.status === 'FAILED' ? last.error : null,
      });
    }
    return { deliveryUrl: this.webhookDeliveryUrl(), topics: out };
  }

  /**
   * Explicit admin action: creates the CRM's webhooks in WooCommerce (needs a key with write access to
   * webhooks). This only adds webhook entries under WooCommerce › Settings › Advanced › Webhooks.
   */
  async registerWebhooks(actor: Actor) {
    const cfg = await this.client.requireConfig();
    // Check the delivery URL before anything is saved, so a refused attempt leaves no new secret behind.
    const url = this.webhookDeliveryUrl();
    if (/localhost|127\.0\.0\.1/.test(url)) {
      throw new BadRequestException({ message: `The webhook URL ${url} is not reachable from the internet. Set API_PUBLIC_URL to the public HTTPS address first.`, code: 'WEBHOOK_URL_NOT_PUBLIC' });
    }
    let secret = cfg.webhookSecret;
    let generated = false;
    if (!secret) {
      secret = randomToken(32);
      await this.settings.update('woocommerce', { webhookSecret: secret }, actor);
      generated = true;
    }
    const existing: { id: number; topic: string; delivery_url: string; status: string }[] = [];
    try {
      await this.client.paginate<{ id: number; topic: string; delivery_url: string; status: string }>('webhooks', {}, async (items) => {
        existing.push(...items);
      });
      const created: string[] = [];
      const skipped: string[] = [];
      for (const topic of WEBHOOK_TOPICS) {
        if (existing.some((w) => w.topic === topic && w.delivery_url === url && w.status === 'active')) {
          skipped.push(topic);
          continue;
        }
        await this.client.post('webhooks', { name: `Shramik CRM ${topic}`, topic, delivery_url: url, secret, status: 'active' });
        created.push(topic);
      }
      await this.audit.log(actor, { action: 'Webhooks registered', module: 'Settings', recordType: 'Integration', recordId: 'woocommerce', recordLabel: 'WooCommerce', details: `Created: ${created.join(', ') || 'none'}; already present: ${skipped.join(', ') || 'none'}${generated ? '; new webhook secret generated' : ''}` });
      return { created, skipped, deliveryUrl: url, secretGenerated: generated };
    } catch (e) {
      if (e instanceof WooApiError) throw new BadRequestException({ message: e.message, code: 'WOO_ERROR' });
      throw e;
    }
  }

  // ───────────── Status for the top bar and sync page ─────────────

  async status() {
    const cfg = await this.client.config();
    const dayAgo = new Date(Date.now() - 86400000);
    const [conn, lastEvent, waiting, failed24h, lastRecon, migration, lastProductSync, lastOrderSync] = await Promise.all([
      this.connection(),
      this.prisma.syncEvent.findFirst({ where: { deliveryId: { not: null } }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true, topic: true, wooId: true } }),
      this.prisma.syncEvent.count({ where: { status: { in: ['QUEUED', 'RETRYING'] } } }),
      this.prisma.syncEvent.count({ where: { status: 'FAILED', receivedAt: { gte: dayAgo } } }),
      this.prisma.syncRun.findFirst({ where: { kind: 'RECONCILIATION', status: { in: ['COMPLETED', 'FAILED'] } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.syncRun.findFirst({ where: { kind: 'MIGRATION' }, orderBy: { createdAt: 'desc' } }),
      this.prisma.product.aggregate({ _max: { syncedAt: true } }),
      this.prisma.order.aggregate({ _max: { syncedAt: true } }),
    ]);
    const lastSyncAt = [lastEvent?.receivedAt, lastOrderSync._max.syncedAt].filter(Boolean).sort((a, b) => b!.getTime() - a!.getTime())[0] ?? null;
    return {
      configured: cfg.configured,
      connection: !cfg.configured ? { status: 'not_configured', message: 'WooCommerce is not connected.', checkedAt: null } : (conn ?? { status: 'untested', message: 'Connection not tested yet.', checkedAt: null }),
      lastSyncAt,
      lastWebhook: lastEvent ? { at: lastEvent.receivedAt, topic: lastEvent.topic, wooId: lastEvent.wooId } : null,
      queueWaiting: waiting,
      failed24h,
      lastReconciliation: lastRecon ? { at: lastRecon.finishedAt ?? lastRecon.createdAt, status: lastRecon.status, stats: lastRecon.stats, error: lastRecon.error } : null,
      migration: migration ? { id: migration.id, status: migration.status, stats: migration.stats, params: migration.params, startedAt: migration.startedAt, finishedAt: migration.finishedAt, error: migration.error } : null,
      lastProductSyncAt: lastProductSync._max.syncedAt,
      reconciliationSchedule: cfg.reconciliationSchedule,
      migrationFrom: cfg.migrationFrom || null,
    };
  }

  // ───────────── Events ─────────────

  async events(q: { page: number; pageSize: number; q?: string; status?: string[]; topic?: string[]; from?: Date; to?: Date }) {
    const where: Prisma.SyncEventWhereInput = {};
    if (q.q) {
      const n = Number(q.q.replace(/^#/, '').trim());
      where.OR = Number.isInteger(n) && n > 0 ? [{ wooId: n }] : [{ topic: { contains: q.q, mode: 'insensitive' } }, { note: { contains: q.q, mode: 'insensitive' } }];
    }
    if (q.status?.length) where.status = { in: q.status as never };
    if (q.topic?.length) where.topic = { in: q.topic };
    if (q.from || q.to) where.receivedAt = { gte: q.from, lte: q.to };
    const [items, total] = await Promise.all([
      this.prisma.syncEvent.findMany({ where, orderBy: { receivedAt: 'desc' }, ...skipTake(q.page, q.pageSize), omit: { payload: true } }),
      this.prisma.syncEvent.count({ where }),
    ]);
    const custIds = [...new Set(items.map((i) => i.matchedCustomerId).filter((x): x is string => Boolean(x)))];
    const customers = custIds.length ? await this.prisma.customer.findMany({ where: { id: { in: custIds } }, select: { id: true, fullName: true, code: true } }) : [];
    const byId = new Map(customers.map((c) => [c.id, c]));
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const today = await this.prisma.syncEvent.count({ where: { receivedAt: { gte: todayStart } } });
    return {
      ...paged(items.map((i) => ({ ...i, matchedCustomer: i.matchedCustomerId ? (byId.get(i.matchedCustomerId) ?? null) : null })), total, q.page, q.pageSize),
      today,
      failedCount: await this.prisma.syncEvent.count({ where: { status: 'FAILED' } }),
    };
  }

  async event(id: string) {
    const e = await this.prisma.syncEvent.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Sync event not found');
    const customer = e.matchedCustomerId ? await this.prisma.customer.findUnique({ where: { id: e.matchedCustomerId }, select: { id: true, fullName: true, code: true } }) : null;
    return { ...e, matchedCustomer: customer, maxAttempts: 3 };
  }

  async retryEvent(id: string, actor: Actor) {
    const e = await this.prisma.syncEvent.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('Sync event not found');
    if (e.status !== 'FAILED' && e.status !== 'RETRYING') throw new BadRequestException('Only failed events can be retried.');
    if (e.note === REJECTED_NOTE) throw new BadRequestException('This delivery was rejected (invalid signature) and has no payload to retry. Fix the webhook secret, then resend it from WooCommerce or run a reconciliation.');
    if (!e.deliveryId && !['order', 'customer', 'product'].includes(e.topic.split('.')[0] ?? '')) throw new BadRequestException('This event cannot be retried.');
    await this.prisma.syncEvent.update({ where: { id }, data: { status: 'RETRYING' } });
    await this.sync.processEvent(id, { manual: true });
    await this.audit.log(actor, { action: 'Sync event retried', module: 'Import / Export', recordType: 'SyncEvent', recordId: id, recordLabel: `${e.topic} #${e.wooId ?? ''}` });
    return this.event(id);
  }

  async retryFailed(actor: Actor) {
    const failed = await this.prisma.syncEvent.findMany({ where: { status: 'FAILED', topic: { not: 'reconciliation' }, OR: [{ note: null }, { note: { not: REJECTED_NOTE } }] }, select: { id: true } });
    for (const f of failed) {
      await this.prisma.syncEvent.update({ where: { id: f.id }, data: { status: 'RETRYING' } });
      await this.queue.add(QUEUES.WOO_WEBHOOKS, 'process', { eventId: f.id, manual: true }, { attempts: 1 });
    }
    await this.audit.log(actor, { action: 'Sync events retried', module: 'Import / Export', recordType: 'SyncEvent', details: `${failed.length} failed event(s) queued for retry` });
    return { queued: failed.length, message: `${failed.length} failed event${failed.length === 1 ? '' : 's'} queued for retry` };
  }

  // ───────────── Manual runs ─────────────

  /** Syncs one order by WooCommerce ID right away. */
  async syncOrder(wooOrderId: number, actor: Actor | null) {
    await this.client.requireConfig();
    let payload: WooOrderPayload;
    try {
      payload = (await this.client.get<WooOrderPayload>(`orders/${wooOrderId}`)).data;
    } catch (e) {
      if (e instanceof WooApiError) {
        if (e.status === 404) throw new NotFoundException(`Order #${wooOrderId} was not found in WooCommerce.`);
        throw new BadRequestException({ message: e.message, code: 'WOO_ERROR' });
      }
      throw e;
    }
    const ev = await this.prisma.syncEvent.create({ data: { topic: 'order.manual_sync', wooId: wooOrderId, payload: payload as never, status: 'QUEUED' } });
    await this.sync.processEvent(ev.id, { manual: true });
    if (actor) await this.audit.log(actor, { action: 'Order re-synced', module: 'Orders', recordType: 'Order', recordLabel: `#${wooOrderId}` });
    const done = await this.prisma.syncEvent.findUniqueOrThrow({ where: { id: ev.id }, omit: { payload: true } });
    if (done.status === 'FAILED') throw new BadRequestException({ message: `Sync failed: ${done.error}`, code: 'SYNC_FAILED' });
    return { message: 'Sync started for 1 order', event: done };
  }

  async startRun(kind: Exclude<RunKind, 'ORDER'>, params: Record<string, unknown>, actor: Actor) {
    await this.client.requireConfig();
    const running = await this.prisma.syncRun.findFirst({ where: { status: { in: ['QUEUED', 'RUNNING'] }, kind: { in: ['MIGRATION', 'RECONCILIATION', 'RANGE'] } } });
    if (running) throw new ConflictException({ message: `A ${running.kind.toLowerCase()} run is already in progress.`, code: 'SYNC_RUNNING' });
    const run = await this.prisma.syncRun.create({ data: { kind, params: params as Prisma.InputJsonValue, triggeredById: actor.id } });
    await this.audit.log(actor, { action: kind === 'MIGRATION' ? 'Historical migration started' : kind === 'RECONCILIATION' ? 'Reconciliation started' : 'Range sync started', module: 'Import / Export', recordType: 'SyncRun', recordId: run.id, details: JSON.stringify(params) });
    await this.queue.add(QUEUES.WOO_RECONCILE, 'run', { runId: run.id }, { attempts: 1 });
    return run;
  }

  async runs(page: number, pageSize: number, kind?: string) {
    const where: Prisma.SyncRunWhereInput = kind ? { kind } : {};
    const [items, total] = await Promise.all([this.prisma.syncRun.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(page, pageSize) }), this.prisma.syncRun.count({ where })]);
    return paged(items, total, page, pageSize);
  }

  private async scheduledReconcile(schedule: string) {
    const cfg = await this.client.config();
    if (!cfg.configured || cfg.reconciliationSchedule !== schedule) return { skipped: true };
    const running = await this.prisma.syncRun.findFirst({ where: { status: { in: ['QUEUED', 'RUNNING'] } } });
    if (running) return { skipped: true };
    const run = await this.prisma.syncRun.create({ data: { kind: 'RECONCILIATION', params: { trigger: 'schedule' } } });
    return this.executeRun(run.id);
  }

  async executeRun(runId: string) {
    const run = await this.prisma.syncRun.findUnique({ where: { id: runId } });
    if (!run || run.status !== 'QUEUED') return;
    if (!(await this.kv.lock(BULK_LOCK, 6 * 3600))) {
      await this.prisma.syncRun.update({ where: { id: runId }, data: { status: 'FAILED', error: 'Another sync run was in progress.', finishedAt: new Date() } });
      return;
    }
    await this.prisma.syncRun.update({ where: { id: runId }, data: { status: 'RUNNING', startedAt: new Date() } });
    const params = run.params as Record<string, string | undefined>;
    try {
      let stats: Record<string, unknown>;
      if (run.kind === 'MIGRATION') stats = await this.migration(runId, params.from);
      else if (run.kind === 'RECONCILIATION') stats = await this.reconcile(runId);
      else stats = await this.range(runId, params.from, params.to);
      await this.prisma.syncRun.update({ where: { id: runId }, data: { status: 'COMPLETED', stats: stats as Prisma.InputJsonValue, finishedAt: new Date() } });
      await this.recordConnection(true, 'Store reachable, keys valid');
      if (run.kind === 'RECONCILIATION') {
        const backfilled = Number(stats.backfilled ?? 0);
        await this.prisma.syncEvent.create({ data: { topic: 'reconciliation', payload: stats as Prisma.InputJsonValue, status: 'PROCESSED', attempts: 1, note: `${backfilled} order${backfilled === 1 ? '' : 's'} backfilled`, processedAt: new Date() } });
      }
    } catch (e) {
      const msg = (e as Error).message.slice(0, 500);
      this.logger.error(`Sync run ${run.kind} failed: ${msg}`);
      if (e instanceof WooApiError) await this.recordConnection(false, msg);
      const current = await this.prisma.syncRun.findUnique({ where: { id: runId } });
      await this.prisma.syncRun.update({ where: { id: runId }, data: { status: 'FAILED', error: msg, finishedAt: new Date(), stats: (current?.stats ?? {}) as Prisma.InputJsonValue } });
      if (run.kind === 'RECONCILIATION') {
        await this.prisma.syncEvent.create({ data: { topic: 'reconciliation', payload: {}, status: 'FAILED', attempts: 1, error: msg, processedAt: new Date() } });
      }
    } finally {
      await this.kv.unlock(BULK_LOCK);
    }
  }

  private async progress(runId: string, stats: Record<string, unknown>) {
    await this.prisma.syncRun.update({ where: { id: runId }, data: { stats: stats as Prisma.InputJsonValue } });
  }

  /** Historical migration: customers (registered), then products, then orders (which also bring guests). */
  private async migration(runId: string, from?: string) {
    const after = from ? new Date(from).toISOString() : undefined;
    const stats = {
      step: 'customers',
      customers: { done: 0, total: 0, failed: 0 },
      products: { done: 0, total: 0, failed: 0 },
      orders: { done: 0, total: 0, failed: 0 },
      from: from ?? null,
      errors: [] as string[],
    };
    const note = (msg: string) => {
      if (stats.errors.length < 50) stats.errors.push(msg);
    };
    await this.client.paginate<WooCustomerPayload>('customers', { role: 'all', orderby: 'id', order: 'asc' }, async (items, _p, _tp, total) => {
      stats.customers.total = total;
      for (const c of items) {
        try {
          await this.sync.processCustomer(c);
          stats.customers.done++;
        } catch (e) {
          stats.customers.failed++;
          note(`Customer #${c.id}: ${(e as Error).message}`);
        }
      }
      await this.progress(runId, stats);
    });
    stats.step = 'products';
    await this.client.paginate<WooProductPayload>('products', { orderby: 'id', order: 'asc', status: 'any' }, async (items, _p, _tp, total) => {
      stats.products.total = total;
      for (const p of items) {
        try {
          await this.sync.processProduct(p, { fetchVariations: true });
          stats.products.done++;
        } catch (e) {
          stats.products.failed++;
          note(`Product #${p.id}: ${(e as Error).message}`);
        }
      }
      await this.progress(runId, stats);
    });
    stats.step = 'orders';
    await this.client.paginate<WooOrderPayload>('orders', { after, orderby: 'id', order: 'asc' }, async (items, _p, _tp, total) => {
      stats.orders.total = total;
      for (const o of items) {
        try {
          await this.sync.processOrder(o, { foundBy: 'SYNC' });
          stats.orders.done++;
        } catch (e) {
          stats.orders.failed++;
          note(`Order #${o.id}: ${(e as Error).message}`);
        }
      }
      await this.progress(runId, stats);
    });
    stats.step = 'done';
    return stats;
  }

  /** Compares orders modified since the last reconciliation with the CRM and backfills misses. */
  private async reconcile(runId: string) {
    const last = await this.prisma.syncRun.findFirst({ where: { kind: 'RECONCILIATION', status: 'COMPLETED' }, orderBy: { createdAt: 'desc' } });
    const since = last?.startedAt ?? new Date(Date.now() - 2 * 86400000);
    const stats = { since: since.toISOString(), checked: 0, backfilled: 0, updated: 0, unchanged: 0, failed: 0, errors: [] as string[] };
    await this.client.paginate<WooOrderPayload>('orders', { modified_after: since.toISOString(), orderby: 'modified', order: 'asc' }, async (items) => {
      const ids = items.map((o) => o.id);
      const existing = await this.prisma.order.findMany({ where: { wooOrderId: { in: ids } }, select: { wooOrderId: true, wooModifiedAt: true, status: true } });
      const byId = new Map(existing.map((e) => [e.wooOrderId, e]));
      for (const o of items) {
        stats.checked++;
        const have = byId.get(o.id);
        const modified = wooDate(o.date_modified_gmt, o.date_modified);
        if (have && have.status === o.status && have.wooModifiedAt && modified && have.wooModifiedAt >= modified) {
          stats.unchanged++;
          continue;
        }
        try {
          await this.sync.processOrder(o, { foundBy: 'SYNC' });
          if (have) stats.updated++;
          else stats.backfilled++;
        } catch (e) {
          stats.failed++;
          if (stats.errors.length < 50) stats.errors.push(`Order #${o.id}: ${(e as Error).message}`);
        }
      }
      await this.progress(runId, stats);
    });
    return stats;
  }

  private async range(runId: string, from?: string, to?: string) {
    const stats = { from: from ?? null, to: to ?? null, done: 0, total: 0, failed: 0, errors: [] as string[] };
    const after = from ? new Date(from).toISOString() : undefined;
    const before = to ? new Date(new Date(to).getTime() + 86399999).toISOString() : undefined;
    await this.client.paginate<WooOrderPayload>('orders', { after, before, orderby: 'id', order: 'asc' }, async (items, _p, _tp, total) => {
      stats.total = total;
      for (const o of items) {
        try {
          await this.sync.processOrder(o, { foundBy: 'SYNC' });
          stats.done++;
        } catch (e) {
          stats.failed++;
          if (stats.errors.length < 50) stats.errors.push(`Order #${o.id}: ${(e as Error).message}`);
        }
      }
      await this.progress(runId, stats);
    });
    return stats;
  }
}
