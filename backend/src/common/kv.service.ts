import { Injectable } from '@nestjs/common';
import { getRedis } from './redis.js';

/**
 * Small key-value store for rate limits, locks and cached aggregates.
 * Uses Redis when available, otherwise process memory (single-instance development).
 */
@Injectable()
export class KvService {
  private mem = new Map<string, { v: string; exp: number }>();

  private memGet(key: string) {
    const e = this.mem.get(key);
    if (!e) return null;
    if (e.exp && e.exp < Date.now()) {
      this.mem.delete(key);
      return null;
    }
    return e;
  }

  async get(key: string): Promise<string | null> {
    const r = await getRedis();
    if (r) return r.get(key);
    return this.memGet(key)?.v ?? null;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    const r = await getRedis();
    if (r) {
      await r.set(key, value, 'EX', ttlSeconds);
      return;
    }
    this.mem.set(key, { v: value, exp: Date.now() + ttlSeconds * 1000 });
  }

  async del(key: string): Promise<void> {
    const r = await getRedis();
    if (r) {
      await r.del(key);
      return;
    }
    this.mem.delete(key);
  }

  /** Increments a counter that expires ttlSeconds after it was first created. */
  async incr(key: string, ttlSeconds: number): Promise<number> {
    const r = await getRedis();
    if (r) {
      const n = await r.incr(key);
      if (n === 1) await r.expire(key, ttlSeconds);
      return n;
    }
    const e = this.memGet(key);
    const n = (e ? Number(e.v) : 0) + 1;
    this.mem.set(key, { v: String(n), exp: e?.exp ?? Date.now() + ttlSeconds * 1000 });
    return n;
  }

  /** Acquires a lock; returns false when someone else holds it. */
  async lock(key: string, ttlSeconds: number): Promise<boolean> {
    const r = await getRedis();
    if (r) return (await r.set(`lock:${key}`, '1', 'EX', ttlSeconds, 'NX')) === 'OK';
    if (this.memGet(`lock:${key}`)) return false;
    this.mem.set(`lock:${key}`, { v: '1', exp: Date.now() + ttlSeconds * 1000 });
    return true;
  }

  async unlock(key: string): Promise<void> {
    await this.del(`lock:${key}`);
  }

  async cached<T>(key: string, ttlSeconds: number, fn: () => Promise<T>): Promise<T> {
    const hit = await this.get(`cache:${key}`);
    if (hit) return JSON.parse(hit) as T;
    const value = await fn();
    await this.set(`cache:${key}`, JSON.stringify(value), ttlSeconds);
    return value;
  }
}
