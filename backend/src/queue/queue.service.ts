import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Queue, Worker, type JobsOptions } from 'bullmq';
import { getRedis, redisConnectionOptions } from '../common/redis.js';

/** Queue names from the architecture: long jobs never block the API. */
export const QUEUES = {
  IMPORTS: 'imports',
  WOO_WEBHOOKS: 'woo-webhooks',
  WOO_RECONCILE: 'woo-reconcile',
  CAMPAIGN_DISPATCH: 'campaign-dispatch',
  WA_STATUS: 'wa-status',
  EXPORTS: 'exports',
  LIST_REFRESH: 'dynamic-list-refresh',
  MAINTENANCE: 'maintenance',
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface JobContext {
  attempt: number;
  progress(value: number): Promise<void>;
}
export type JobHandler = (data: any, ctx: JobContext) => Promise<unknown>;

export interface AddOptions {
  delayMs?: number;
  attempts?: number;
  backoffMs?: number;
  jobId?: string;
}

interface Schedule {
  id: string;
  queue: QueueName;
  name: string;
  pattern: string; // cron: minute hour day-of-month month day-of-week
  data?: unknown;
}

/** Concurrency per queue. campaign-dispatch runs one campaign at a time to respect provider limits. */
const CONCURRENCY: Record<QueueName, number> = {
  imports: 1,
  'woo-webhooks': 4,
  'woo-reconcile': 1,
  'campaign-dispatch': 1,
  'wa-status': 8,
  exports: 2,
  'dynamic-list-refresh': 1,
  maintenance: 1,
};

/**
 * Job queue facade. With Redis reachable it uses BullMQ (jobs processed by the separate worker
 * process). Without Redis it runs jobs in-process with the same retry, backoff and schedules,
 * which is meant for single-instance development only.
 */
@Injectable()
export class QueueService implements OnApplicationShutdown {
  private readonly logger = new Logger('Queue');
  private handlers = new Map<string, JobHandler>();
  private schedules: Schedule[] = [];
  private mode: 'bullmq' | 'inline' | undefined;
  private queues = new Map<QueueName, Queue>();
  private workers: Worker[] = [];
  private inlineRunning = new Map<QueueName, number>();
  private inlineWaiting = new Map<QueueName, (() => void)[]>();
  private inlineTimers = new Set<NodeJS.Timeout>();
  private cronTimer?: NodeJS.Timeout;
  private processing = false;
  private inflight = new Set<Promise<unknown>>();

  register(queue: QueueName, name: string, handler: JobHandler) {
    this.handlers.set(`${queue}:${name}`, handler);
  }

  /** Declares a recurring job. Activated by startProcessing() in whichever process runs jobs. */
  schedule(id: string, queue: QueueName, name: string, pattern: string, data?: unknown) {
    this.schedules = this.schedules.filter((s) => s.id !== id).concat({ id, queue, name, pattern, data });
  }

  async getMode(): Promise<'bullmq' | 'inline'> {
    if (!this.mode) this.mode = (await getRedis()) ? 'bullmq' : 'inline';
    return this.mode;
  }

  private queue(name: QueueName) {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, { connection: redisConnectionOptions() });
      this.queues.set(name, q);
    }
    return q;
  }

  async add(queue: QueueName, name: string, data: unknown, opts: AddOptions = {}) {
    const mode = await this.getMode();
    const attempts = opts.attempts ?? 3;
    const backoffMs = opts.backoffMs ?? 5000;
    if (mode === 'bullmq') {
      const o: JobsOptions = {
        attempts,
        backoff: { type: 'exponential', delay: backoffMs },
        delay: opts.delayMs,
        jobId: opts.jobId,
        removeOnComplete: { age: 7 * 86400, count: 5000 },
        removeOnFail: { age: 30 * 86400 },
      };
      await this.queue(queue).add(name, data, o);
      return;
    }
    const run = () => this.runInline(queue, name, data, 1, attempts, backoffMs);
    if (opts.delayMs && opts.delayMs > 0) {
      const t = setTimeout(() => {
        this.inlineTimers.delete(t);
        run();
      }, Math.min(opts.delayMs, 2 ** 31 - 1));
      this.inlineTimers.add(t);
    } else {
      setImmediate(run);
    }
  }

  private async acquire(queue: QueueName) {
    const running = this.inlineRunning.get(queue) ?? 0;
    if (running < CONCURRENCY[queue]) {
      this.inlineRunning.set(queue, running + 1);
      return;
    }
    await new Promise<void>((resolve) => {
      const list = this.inlineWaiting.get(queue) ?? [];
      list.push(resolve);
      this.inlineWaiting.set(queue, list);
    });
    this.inlineRunning.set(queue, (this.inlineRunning.get(queue) ?? 0) + 1);
  }

  private release(queue: QueueName) {
    this.inlineRunning.set(queue, Math.max(0, (this.inlineRunning.get(queue) ?? 1) - 1));
    const next = this.inlineWaiting.get(queue)?.shift();
    if (next) next();
  }

  private runInline(queue: QueueName, name: string, data: unknown, attempt: number, attempts: number, backoffMs: number) {
    const p = (async () => {
      const handler = this.handlers.get(`${queue}:${name}`);
      if (!handler) {
        this.logger.error(`No handler for ${queue}:${name}`);
        return;
      }
      await this.acquire(queue);
      try {
        await handler(data, { attempt, progress: async () => undefined });
      } catch (e) {
        const err = e as Error;
        if (attempt < attempts && !(err as { permanent?: boolean }).permanent) {
          const delay = backoffMs * 2 ** (attempt - 1);
          this.logger.warn(`${queue}:${name} attempt ${attempt} failed (${err.message}); retrying in ${delay} ms`);
          const t = setTimeout(() => {
            this.inlineTimers.delete(t);
            this.runInline(queue, name, data, attempt + 1, attempts, backoffMs);
          }, delay);
          this.inlineTimers.add(t);
        } else {
          this.logger.error(`${queue}:${name} failed after ${attempt} attempt(s): ${err.message}`);
        }
      } finally {
        this.release(queue);
      }
    })();
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }

  /** Waits for in-process jobs to finish (used by tests). */
  async drain(timeoutMs = 30000) {
    const start = Date.now();
    while ((this.inflight.size || this.inlineTimers.size) && Date.now() - start < timeoutMs) {
      await Promise.race([...this.inflight, new Promise((r) => setTimeout(r, 50))]);
    }
  }

  /**
   * Starts processing in this process: BullMQ workers (worker process) or the inline cron loop
   * (API process when Redis is not available).
   */
  async startProcessing(role: 'api' | 'worker') {
    if (this.processing) return;
    const mode = await this.getMode();
    if (mode === 'bullmq' && role === 'api') {
      this.logger.log('Queues: BullMQ on Redis. Jobs are processed by the worker process (npm run start:worker).');
      return;
    }
    if (mode === 'inline' && role === 'worker') {
      this.logger.warn('No Redis available: the worker process has nothing to do (jobs run inside the API process).');
      return;
    }
    this.processing = true;
    if (mode === 'bullmq') {
      const byQueue = new Set([...this.handlers.keys()].map((k) => k.split(':')[0] as QueueName));
      for (const q of byQueue) {
        const w = new Worker(
          q,
          async (job) => {
            const handler = this.handlers.get(`${q}:${job.name}`);
            if (!handler) throw new Error(`No handler for ${q}:${job.name}`);
            return handler(job.data, { attempt: job.attemptsMade + 1, progress: (v) => job.updateProgress(v) });
          },
          { connection: redisConnectionOptions(), concurrency: CONCURRENCY[q] },
        );
        w.on('failed', (job, err) => this.logger.warn(`${q}:${job?.name} failed (attempt ${job?.attemptsMade}): ${err.message}`));
        this.workers.push(w);
      }
      for (const s of this.schedules) {
        await this.queue(s.queue).upsertJobScheduler(s.id, { pattern: s.pattern, tz: 'Asia/Kolkata' }, { name: s.name, data: s.data ?? {} });
      }
      this.logger.log(`BullMQ workers started for ${byQueue.size} queues; ${this.schedules.length} schedules registered.`);
      return;
    }
    this.logger.warn('Queues: no Redis configured, running jobs in-process (development mode).');
    const tick = () => {
      const now = istNow();
      for (const s of this.schedules) if (cronMatches(s.pattern, now)) void this.add(s.queue, s.name, s.data ?? {}, { attempts: 1 });
    };
    const msToNextMinute = 60000 - (Date.now() % 60000);
    const t = setTimeout(() => {
      tick();
      this.cronTimer = setInterval(tick, 60000);
    }, msToNextMinute);
    this.inlineTimers.add(t);
  }

  async stats() {
    const mode = await this.getMode();
    if (mode === 'inline') {
      return { mode, queues: Object.values(QUEUES).map((q) => ({ name: q, waiting: this.inlineWaiting.get(q)?.length ?? 0, active: this.inlineRunning.get(q) ?? 0 })) };
    }
    const out = [];
    for (const q of Object.values(QUEUES)) {
      const c = await this.queue(q).getJobCounts('waiting', 'active', 'delayed', 'failed');
      out.push({ name: q, ...c });
    }
    return { mode, queues: out };
  }

  async onApplicationShutdown() {
    if (this.cronTimer) clearInterval(this.cronTimer);
    for (const t of this.inlineTimers) clearTimeout(t);
    await Promise.all(this.workers.map((w) => w.close()));
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}

/** Error that should not be retried. */
export class PermanentJobError extends Error {
  permanent = true;
}

function istNow() {
  // Asia/Kolkata has no DST: UTC+5:30
  const d = new Date(Date.now() + 330 * 60000);
  return { minute: d.getUTCMinutes(), hour: d.getUTCHours(), dom: d.getUTCDate(), month: d.getUTCMonth() + 1, dow: d.getUTCDay() };
}

export function cronMatches(pattern: string, t: { minute: number; hour: number; dom: number; month: number; dow: number }) {
  const parts = pattern.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const vals = [t.minute, t.hour, t.dom, t.month, t.dow];
  return parts.every((p, i) => fieldMatches(p, vals[i]!));
}

function fieldMatches(field: string, v: number): boolean {
  return field.split(',').some((part) => {
    const [range, stepStr] = part.split('/');
    const step = stepStr ? Number(stepStr) : 1;
    if (range === '*') return v % step === 0;
    const [a, b] = range!.split('-').map(Number);
    if (b === undefined) return v === a;
    return v >= a! && v <= b && (v - a!) % step === 0;
  });
}
