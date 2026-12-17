import 'dotenv/config';
import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  APP_URL: z.string().url().default('http://localhost:5173'),
  API_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().optional().default(''),
  QUEUE_DRIVER: z.enum(['auto', 'bullmq', 'inline']).default('auto'),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
  REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
  REFRESH_TTL_DAYS_PERSISTENT: z.coerce.number().int().min(1).max(90).default(30),
  APP_ENCRYPTION_KEY: z.string().min(32, 'APP_ENCRYPTION_KEY must be at least 32 characters'),
  FILE_SIGNING_SECRET: z.string().min(32, 'FILE_SIGNING_SECRET must be at least 32 characters'),
  STORAGE_DIR: z.string().default('./storage'),
  COOKIE_SECURE: bool,
  CORS_ORIGINS: z.string().default(''),
  BOOTSTRAP_ADMIN_EMAIL: z.string().optional(),
  BOOTSTRAP_ADMIN_NAME: z.string().optional(),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().optional(),
  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASSWORD: z.string().optional().default(''),
  SMTP_FROM: z.string().default('Shramik CRM <no-reply@example.com>'),
  LOG_LEVEL: z.string().optional().default('info'),
  /** Serve Swagger UI at /api/docs. Always on outside production; opt-in in production. */
  ENABLE_API_DOCS: bool,
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function env(): Env {
  if (!cached) {
    const parsed = schema.safeParse(process.env);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
      throw new Error(`Invalid environment configuration:\n${issues}`);
    }
    if (parsed.data.NODE_ENV === 'production' && !parsed.data.COOKIE_SECURE) {
      throw new Error('COOKIE_SECURE must be true in production (HTTPS only).');
    }
    cached = parsed.data;
  }
  return cached;
}

/** Used by tests to re-read process.env after overriding values. */
export function resetEnvCache() {
  cached = undefined;
}
