import { Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { isoDate, pageQuery } from '../../common/zod.js';
import { paged } from '../../common/pagination.js';
import { Prisma } from '../../generated/prisma/client.js';

export const productListQuery = z.object({
  ...pageQuery,
  q: z.string().trim().optional(),
  categoryId: z.string().uuid().optional(),
  season: z.string().trim().optional(),
  includeDeleted: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => v === undefined || v === true || v === 'true'),
  from: isoDate,
  to: isoDate,
  sort: z.enum(['name', 'unitsSold', 'customers', 'price']).default('name'),
  dir: z.enum(['asc', 'desc']).default('asc'),
});
export type ProductListQuery = z.infer<typeof productListQuery>;

interface SalesRow {
  id: string;
  units: number;
  customers: number;
  sales: number;
}

/**
 * Product, category and variation catalogue mirrored from WooCommerce (read-only). Sales figures count
 * only orders in the agreed "sales" statuses from Settings › Report rules.
 */
@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  private where(q: ProductListQuery): Prisma.ProductWhereInput {
    const and: Prisma.ProductWhereInput[] = [];
    if (q.q) and.push({ OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { sku: { contains: q.q, mode: 'insensitive' } }, { variations: { some: { sku: { contains: q.q, mode: 'insensitive' } } } }] });
    if (q.categoryId) and.push({ categories: { some: { categoryId: q.categoryId } } });
    if (q.season) {
      if (q.season === 'NOT_MAPPED') {
        and.push({ seasonLinks: { none: {} }, categories: { none: { category: { seasonLinks: { some: {} } } } } });
      } else {
        and.push({ OR: [{ seasonLinks: { some: { seasons: { has: q.season } } } }, { categories: { some: { category: { seasonLinks: { some: { seasons: { has: q.season } } } } } } }] });
      }
    }
    if (!q.includeDeleted) and.push({ deletedInWoo: false });
    return { AND: and };
  }

  private async sales(productIds: string[], from?: Date, to?: Date): Promise<Map<string, SalesRow>> {
    if (!productIds.length) return new Map();
    const { salesStatuses } = await this.settings.get('reports');
    const rows = await this.prisma.$queryRaw<SalesRow[]>`
      SELECT oi."productId" AS id,
        coalesce(sum(oi.quantity), 0)::int AS units,
        count(DISTINCT o."customerId")::int AS customers,
        coalesce(sum(oi.total), 0)::float AS sales
      FROM order_items oi JOIN orders o ON o.id = oi."orderId"
      WHERE oi."productId" = ANY(${productIds}::uuid[])
        AND o.status = ANY(${salesStatuses}::text[])
        ${from ? Prisma.sql`AND o."placedAt" >= ${from}` : Prisma.empty}
        ${to ? Prisma.sql`AND o."placedAt" <= ${new Date(to.getTime() + 86399999)}` : Prisma.empty}
      GROUP BY oi."productId"`;
    return new Map(rows.map((r) => [r.id, r]));
  }

  async list(q: ProductListQuery) {
    const where = this.where(q);
    // Catalogues are hundreds of products, so stats are computed for the filtered set and sorted in memory.
    const all = await this.prisma.product.findMany({
      where,
      include: {
        categories: { include: { category: { include: { seasonLinks: { select: { seasons: true } } } } } },
        seasonLinks: { select: { seasons: true } },
        _count: { select: { variations: true } },
      },
      orderBy: { name: 'asc' },
    });
    const stats = await this.sales(all.map((p) => p.id), q.from, q.to);
    const rows = all.map((p) => {
      const s = stats.get(p.id);
      const seasons = [...new Set([...p.seasonLinks.flatMap((l) => l.seasons), ...p.categories.flatMap((c) => c.category.seasonLinks.flatMap((l) => l.seasons))])];
      return {
        id: p.id,
        wooProductId: p.wooProductId,
        name: p.name,
        sku: p.sku,
        type: p.type,
        status: p.status,
        permalink: p.permalink,
        categories: p.categories.map((c) => ({ id: c.category.id, name: c.category.name })),
        variationCount: p._count.variations,
        priceMin: p.priceMin,
        priceMax: p.priceMax,
        unitsSold: s?.units ?? 0,
        customers: s?.customers ?? 0,
        sales: s?.sales ?? 0,
        seasons,
        deletedInWoo: p.deletedInWoo,
        syncedAt: p.syncedAt,
      };
    });
    const dir = q.dir === 'desc' ? -1 : 1;
    const key = q.sort;
    if (key !== 'name') {
      rows.sort((a, b) => {
        const av = key === 'unitsSold' ? a.unitsSold : key === 'customers' ? a.customers : Number(a.priceMin ?? 0);
        const bv = key === 'unitsSold' ? b.unitsSold : key === 'customers' ? b.customers : Number(b.priceMin ?? 0);
        return (av - bv) * dir || a.name.localeCompare(b.name);
      });
    } else if (dir === -1) rows.reverse();
    const start = (q.page - 1) * q.pageSize;
    const categoryCount = await this.prisma.productCategory.count();
    return { ...paged(rows.slice(start, start + q.pageSize), rows.length, q.page, q.pageSize), categoryCount };
  }

  async facets() {
    const [categories, assoc, lastSync, total, deleted] = await Promise.all([
      this.categories(),
      this.prisma.seasonAssociation.findMany({ select: { seasons: true } }),
      this.prisma.product.aggregate({ _max: { syncedAt: true } }),
      this.prisma.product.count(),
      this.prisma.product.count({ where: { deletedInWoo: true } }),
    ]);
    const seasons = [...new Set(assoc.flatMap((a) => a.seasons))].sort();
    return { categories, seasons, lastProductSyncAt: lastSync._max.syncedAt, total, deletedInWoo: deleted };
  }

  async categories() {
    const cats = await this.prisma.productCategory.findMany({ include: { _count: { select: { products: true } } }, orderBy: { name: 'asc' } });
    return cats.map((c) => ({ id: c.id, wooCategoryId: c.wooCategoryId, name: c.name, slug: c.slug, parentWooId: c.parentWooId, productCount: c._count.products }));
  }

  async variations(productId: string, from?: Date, to?: Date) {
    const p = await this.prisma.product.findUnique({ where: { id: productId }, include: { variations: { orderBy: { label: 'asc' } } } });
    if (!p) throw new NotFoundException('Product not found');
    const { salesStatuses } = await this.settings.get('reports');
    const rows = await this.prisma.$queryRaw<{ variationId: string | null; label: string | null; units: number; customers: number; sales: number }[]>`
      SELECT oi."variationId" AS "variationId", max(oi."variationLabel") AS label,
        coalesce(sum(oi.quantity), 0)::int AS units,
        count(DISTINCT o."customerId")::int AS customers,
        coalesce(sum(oi.total), 0)::float AS sales
      FROM order_items oi JOIN orders o ON o.id = oi."orderId"
      WHERE oi."productId" = ${productId}::uuid AND o.status = ANY(${salesStatuses}::text[])
        ${from ? Prisma.sql`AND o."placedAt" >= ${from}` : Prisma.empty}
        ${to ? Prisma.sql`AND o."placedAt" <= ${new Date(to.getTime() + 86399999)}` : Prisma.empty}
      GROUP BY oi."variationId"`;
    const byVar = new Map(rows.map((r) => [r.variationId, r]));
    const items = p.variations.map((v) => ({
      id: v.id,
      wooVariationId: v.wooVariationId,
      label: v.label,
      sku: v.sku,
      price: v.price,
      unitsSold: byVar.get(v.id)?.units ?? 0,
      customers: byVar.get(v.id)?.customers ?? 0,
      sales: byVar.get(v.id)?.sales ?? 0,
    }));
    const unlinked = rows.filter((r) => r.variationId === null);
    return {
      product: { id: p.id, name: p.name, sku: p.sku, deletedInWoo: p.deletedInWoo },
      variations: items.sort((a, b) => b.unitsSold - a.unitsSold),
      // Order lines without a known variation (simple products, or variations not yet synced)
      other: unlinked.map((r) => ({ label: r.label ?? 'No variation', unitsSold: r.units, customers: r.customers, sales: r.sales })),
    };
  }
}
