import { Logger } from '@nestjs/common';
import { Redis } from 'ioredis';
import { env } from '../config/env.js';

let client: Redis | null | undefined;
let probe: Promise<Redis | null> | undefined;

/**
 * Returns a connected Redis client when REDIS_URL is set and reachable, otherwise null.
 * The result is decided once per process so every component agrees on the mode.
 */
export function getRedis(): Promise<Redis | null> {
  if (client !== undefined) return Promise.resolve(client);
  if (!probe) {
    probe = (async () => {
      const url = env().REDIS_URL;
      const driver = env().QUEUE_DRIVER;
      if (!url || driver === 'inline') {
        client = null;
        return null;
      }
      const r = new Redis(url, { maxRetriesPerRequest: null, lazyConnect: true, connectTimeout: 3000 });
      try {
        await r.connect();
        await r.ping();
        client = r;
      } catch (e) {
        r.disconnect();
        if (driver === 'bullmq') throw new Error(`QUEUE_DRIVER=bullmq but Redis at REDIS_URL is unreachable: ${(e as Error).message}`);
        new Logger('Redis').warn(`Redis unreachable (${(e as Error).message}); using in-process queues and memory store.`);
        client = null;
      }
      return client;
    })();
  }
  return probe;
}

export function redisConnectionOptions() {
  const u = new URL(env().REDIS_URL);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username || undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname && u.pathname !== '/' ? Number(u.pathname.slice(1)) : 0,
    tls: u.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}
