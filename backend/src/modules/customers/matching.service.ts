import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { namesSimilar } from '../../common/normalise.js';
import type { Prisma } from '../../generated/prisma/client.js';

export interface MatchInput {
  mobile?: string | null; // normalised
  email?: string | null; // normalised
  fullName?: string | null;
  pincode?: string | null;
  wooCustomerId?: number | null;
}

export interface MatchCandidate {
  id: string;
  code: string;
  fullName: string;
  mobile: string | null;
  email: string | null;
  district: string | null;
  state: string | null;
  pincode: string | null;
}

export interface MatchResult {
  /** LINK = safe to treat as the same customer; REVIEW = a person must decide; AMBIGUOUS = several profiles match a LINK rule */
  action: 'LINK' | 'REVIEW' | 'AMBIGUOUS';
  matchedOn: string;
  customer: MatchCandidate;
  others?: MatchCandidate[];
}

const SELECT = { id: true, code: true, fullName: true, mobile: true, email: true, district: true, state: true, pincode: true } as const;
const LABELS = { mobile: 'Mobile (exact)', email: 'Email (exact)', name_pin: 'Name + PIN' } as const;

/**
 * Duplicate matching using the configurable rules in Settings › Duplicate matching rules
 * (default: mobile then email link automatically; similar name + same PIN goes to review).
 */
@Injectable()
export class MatchingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  async find(input: MatchInput, opts: { excludeIds?: string[]; db?: Prisma.TransactionClient } = {}): Promise<MatchResult | null> {
    const db = opts.db ?? this.prisma;
    const base: Prisma.CustomerWhereInput = { status: { not: 'MERGED' }, id: opts.excludeIds?.length ? { notIn: opts.excludeIds } : undefined };

    if (input.wooCustomerId) {
      const byWoo = await db.customer.findMany({ where: { ...base, wooCustomerId: input.wooCustomerId }, select: SELECT, take: 2 });
      if (byWoo.length === 1) return { action: 'LINK', matchedOn: 'WooCommerce customer ID', customer: byWoo[0]! };
    }

    const { rules } = await this.settings.get('matching');
    for (const rule of [...rules].filter((r) => r.enabled).sort((a, b) => a.priority - b.priority)) {
      let found: MatchCandidate[] = [];
      if (rule.match === 'mobile' && input.mobile) {
        found = await db.customer.findMany({ where: { ...base, mobile: input.mobile }, select: SELECT, take: 5, orderBy: { seq: 'asc' } });
      } else if (rule.match === 'email' && input.email) {
        found = await db.customer.findMany({ where: { ...base, email: { equals: input.email, mode: 'insensitive' } }, select: SELECT, take: 5, orderBy: { seq: 'asc' } });
      } else if (rule.match === 'name_pin' && input.pincode && input.fullName) {
        const samePin = await db.customer.findMany({ where: { ...base, pincode: input.pincode }, select: SELECT, take: 500 });
        found = samePin.filter((c) => namesSimilar(c.fullName, input.fullName!));
      }
      if (!found.length) continue;
      if (rule.action === 'LINK' && found.length > 1) {
        return { action: 'AMBIGUOUS', matchedOn: LABELS[rule.match], customer: found[0]!, others: found.slice(1) };
      }
      return { action: rule.action, matchedOn: LABELS[rule.match], customer: found[0]!, others: found.slice(1) };
    }
    return null;
  }

  /** Records a pair for Customers › Possible duplicates (idempotent, order-independent). */
  async flagPair(aId: string, bId: string, matchedOn: string, foundBy: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    if (aId === bId) return null;
    const [a, b] = aId < bId ? [aId, bId] : [bId, aId];
    return db.duplicatePair.upsert({
      where: { customerAId_customerBId: { customerAId: a, customerBId: b } },
      create: { customerAId: a, customerBId: b, matchedOn, foundBy },
      update: {},
    });
  }
}
