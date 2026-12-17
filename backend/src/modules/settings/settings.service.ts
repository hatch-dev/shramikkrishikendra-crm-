import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { KvService } from '../../common/kv.service.js';
import type { Actor } from '../../common/actor.js';
import { decryptSecret, encryptSecret, maskSecret } from '../../common/crypto.js';
import type { Prisma } from '../../generated/prisma/client.js';

/** Section schemas. Secret fields are stored encrypted and returned masked. */
export const settingsSchemas = {
  woocommerce: z.object({
    storeUrl: z.string().url().or(z.literal('')).default(''),
    apiVersion: z.string().default('wc/v3'),
    consumerKey: z.string().default(''),
    consumerSecret: z.string().default(''),
    webhookSecret: z.string().default(''),
    migrationFrom: z.string().default(''),
    reconciliationSchedule: z.enum(['nightly', 'six_hourly', 'off']).default('nightly'),
  }),
  whatsapp: z.object({
    provider: z.enum(['meta_cloud']).default('meta_cloud'),
    businessAccountId: z.string().default(''),
    phoneNumberId: z.string().default(''),
    accessToken: z.string().default(''),
    appSecret: z.string().default(''),
    verifyToken: z.string().default(''),
    graphVersion: z.string().default('v23.0'),
    maxRetries: z.coerce.number().int().min(0).max(5).default(3),
    ratePerSecond: z.coerce.number().int().min(1).max(80).default(20),
    optOutKeywords: z.array(z.string()).default(['STOP', 'Stop promotions', 'BAND']),
  }),
  matching: z.object({
    rules: z
      .array(
        z.object({
          priority: z.number().int().min(1),
          match: z.enum(['mobile', 'email', 'name_pin']),
          action: z.enum(['LINK', 'REVIEW']),
          enabled: z.boolean().default(true),
        }),
      )
      .default([
        { priority: 1, match: 'mobile', action: 'LINK', enabled: true },
        { priority: 2, match: 'email', action: 'LINK', enabled: true },
        { priority: 3, match: 'name_pin', action: 'REVIEW', enabled: true },
      ]),
    importDefaultAction: z.enum(['SKIP', 'FILL_EMPTY', 'UPDATE_SELECTED', 'REVIEW']).default('FILL_EMPTY'),
    importOverwriteFields: z.array(z.string()).default([]),
  }),
  reports: z.object({
    salesStatuses: z.array(z.string()).default(['completed', 'processing']),
    refundMode: z.enum(['REFUND_MONTH', 'ORIGINAL_MONTH']).default('REFUND_MONTH'),
    inactiveDays: z.coerce.number().int().min(30).max(1095).default(180),
    highValueThreshold: z.coerce.number().min(0).default(50000),
    newCustomerDays: z.coerce.number().int().min(1).max(365).default(30),
  }),
  security: z.object({
    require2fa: z
      .object({
        super_admin: z.boolean().default(true),
        manager: z.boolean().default(true),
        marketing_executive: z.boolean().default(false),
        sales_executive: z.boolean().default(false),
      })
      .default({ super_admin: true, manager: true, marketing_executive: false, sales_executive: false }),
    inactivityMinutes: z.coerce.number().int().min(5).max(480).default(30),
    lockAfterAttempts: z.coerce.number().int().min(3).max(20).default(5),
    lockMinutes: z.coerce.number().int().min(1).max(1440).default(15),
    minPasswordLength: z.coerce.number().int().min(12).max(128).default(12),
    exportIpAllowlist: z.string().default(''),
  }),
  retention: z.object({
    archivedCustomerDeleteMonths: z.coerce.number().int().min(0).max(240).default(0),
    auditKeepMonths: z.coerce.number().int().min(12).max(240).default(36),
    exportFileHours: z.coerce.number().int().min(1).max(168).default(24),
    backupNote: z.string().default(''),
  }),
} as const;

export type SettingsSection = keyof typeof settingsSchemas;
export type SettingsOf<K extends SettingsSection> = z.infer<(typeof settingsSchemas)[K]>;

export const SECRET_FIELDS: Partial<Record<SettingsSection, string[]>> = {
  woocommerce: ['consumerKey', 'consumerSecret', 'webhookSecret'],
  whatsapp: ['accessToken', 'appSecret', 'verifyToken'],
};

export const SETTINGS_SECTIONS = Object.keys(settingsSchemas) as SettingsSection[];

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly kv: KvService,
  ) {}

  /** Returns the section with secrets decrypted (server-side use only). */
  async get<K extends SettingsSection>(section: K): Promise<SettingsOf<K>> {
    const row = await this.prisma.setting.findUnique({ where: { key: section } });
    const stored = (row?.value ?? {}) as Record<string, unknown>;
    const secrets = SECRET_FIELDS[section] ?? [];
    const plain: Record<string, unknown> = { ...stored };
    for (const f of secrets) plain[f] = stored[f] ? (decryptSecret(String(stored[f])) ?? '') : '';
    return settingsSchemas[section].parse(plain) as SettingsOf<K>;
  }

  /** Section for the admin UI: secrets masked, plus "isSet" flags. */
  async getForDisplay(section: SettingsSection) {
    const value = (await this.get(section)) as Record<string, unknown>;
    const secrets = SECRET_FIELDS[section] ?? [];
    const out: Record<string, unknown> = { ...value };
    const secretState: Record<string, boolean> = {};
    for (const f of secrets) {
      secretState[f] = Boolean(value[f]);
      out[f] = maskSecret(value[f] as string);
    }
    const row = await this.prisma.setting.findUnique({ where: { key: section }, select: { updatedAt: true } });
    return { section, value: out, secretsSet: secretState, updatedAt: row?.updatedAt ?? null };
  }

  /**
   * Partial update. Secret fields: empty/omitted keeps the stored value; a masked value
   * (contains •) is ignored; any other value replaces it.
   */
  async update(section: SettingsSection, patch: Record<string, unknown>, actor: Actor) {
    const current = (await this.get(section)) as Record<string, unknown>;
    const secrets = SECRET_FIELDS[section] ?? [];
    const next: Record<string, unknown> = { ...current };
    for (const [k, v] of Object.entries(patch)) {
      if (secrets.includes(k)) {
        if (typeof v === 'string' && v.length > 0 && !v.includes('•')) next[k] = v.trim();
        if (v === null) next[k] = '';
      } else {
        next[k] = v;
      }
    }
    const parsed = settingsSchemas[section].parse(next) as Record<string, unknown>;
    const stored: Record<string, unknown> = { ...parsed };
    for (const f of secrets) stored[f] = parsed[f] ? encryptSecret(String(parsed[f])) : '';

    await this.prisma.setting.upsert({
      where: { key: section },
      create: { key: section, value: stored as Prisma.InputJsonValue, updatedById: actor.id },
      update: { value: stored as Prisma.InputJsonValue, updatedById: actor.id },
    });
    // Cached integration status must reflect new credentials immediately.
    if (section === 'whatsapp') await this.kv.del('wa:status');

    const mask = (o: Record<string, unknown>) => {
      const m = { ...o };
      for (const f of secrets) if (f in m) m[f] = m[f] ? '(secret replaced)' : '(empty)';
      return m;
    };
    const changedKeys = Object.keys(parsed).filter((k) => JSON.stringify(parsed[k]) !== JSON.stringify(current[k]));
    await this.audit.log(actor, {
      action: 'Settings changed',
      module: 'Settings',
      recordType: 'Settings',
      recordId: section,
      recordLabel: section,
      details: changedKeys.length ? `Changed: ${changedKeys.join(', ')}` : 'No changes',
      before: mask(Object.fromEntries(changedKeys.map((k) => [k, current[k]]))),
      after: mask(Object.fromEntries(changedKeys.map((k) => [k, parsed[k]]))),
    });
    return this.getForDisplay(section);
  }
}
