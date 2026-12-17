import { Controller, HttpCode, HttpException, HttpStatus, Logger, Post, Req, type RawBodyRequest } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { Public } from '../../common/permissions.js';
import { PrismaService } from '../../common/prisma.service.js';
import { KvService } from '../../common/kv.service.js';
import { clientIp } from '../../common/actor.js';
import { WooClient } from './woo-client.js';
import { REJECTED_NOTE, WooSyncService } from './woo-sync.service.js';
import { verifyWooSignature } from './woo-mapping.js';
import type { Prisma } from '../../generated/prisma/client.js';

/**
 * Receives WooCommerce webhooks. Verifies the HMAC-SHA256 signature over the raw body, stores the event
 * (deduplicated by delivery ID) and queues it; the heavy work happens in the woo-webhooks queue.
 */
@ApiTags('Webhooks')
@Controller('webhooks/woocommerce')
export class WooWebhookController {
  private readonly logger = new Logger('WooWebhook');

  constructor(
    private readonly prisma: PrismaService,
    private readonly kv: KvService,
    private readonly client: WooClient,
    private readonly sync: WooSyncService,
  ) {}

  @Public()
  @Post()
  @HttpCode(200)
  @ApiOperation({ summary: 'WooCommerce webhook receiver (signature-verified, idempotent by delivery ID).' })
  async receive(@Req() req: RawBodyRequest<FastifyRequest>) {
    const h = req.headers;
    const topic = String(h['x-wc-webhook-topic'] ?? '').slice(0, 80);
    const body = (req.body ?? {}) as Record<string, unknown>;

    // WooCommerce pings the URL once when a webhook is created (form body webhook_id=…, no topic).
    if (!topic && body.webhook_id !== undefined) return { ok: true, ping: true };

    const hits = await this.kv.incr(`rl:woo-webhook:${clientIp(req)}`, 60);
    if (hits > 600) throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);

    const { webhookSecret } = await this.client.config();
    const signature = h['x-wc-webhook-signature'] as string | undefined;
    if (!webhookSecret || !verifyWooSignature(req.rawBody, webhookSecret, signature)) {
      const reason = !webhookSecret ? 'Webhook secret not configured in Settings › WooCommerce' : 'Signature mismatch';
      await this.prisma.syncEvent.create({ data: { topic: topic || 'unknown', payload: {}, status: 'FAILED', attempts: 0, error: reason, note: REJECTED_NOTE } });
      this.logger.warn(`Rejected WooCommerce webhook (${topic || 'no topic'}): ${reason}`);
      throw new HttpException({ message: 'Invalid webhook signature.' }, HttpStatus.UNAUTHORIZED);
    }
    if (!topic) throw new HttpException({ message: 'Missing X-WC-Webhook-Topic header.' }, HttpStatus.BAD_REQUEST);

    const deliveryId = (h['x-wc-webhook-delivery-id'] as string | undefined)?.slice(0, 100) || null;
    const wooId = Number.isInteger(Number(body.id)) && Number(body.id) > 0 ? Number(body.id) : null;
    if (deliveryId) {
      const dup = await this.prisma.syncEvent.findUnique({ where: { deliveryId }, select: { id: true } });
      if (dup) {
        await this.prisma.syncEvent.create({ data: { topic, wooId, payload: {}, status: 'DUPLICATE_IGNORED', attempts: 1, note: `Delivery ${deliveryId} already received`, processedAt: new Date() } });
        return { ok: true, duplicate: true };
      }
    }
    let event;
    try {
      event = await this.prisma.syncEvent.create({ data: { topic, wooId, deliveryId, payload: body as Prisma.InputJsonValue, status: 'QUEUED' } });
    } catch {
      // Concurrent duplicate delivery hit the unique delivery ID
      await this.prisma.syncEvent.create({ data: { topic, wooId, payload: {}, status: 'DUPLICATE_IGNORED', attempts: 1, note: `Delivery ${deliveryId} already received`, processedAt: new Date() } });
      return { ok: true, duplicate: true };
    }
    await this.sync.enqueue(event.id);
    return { ok: true, eventId: event.id };
  }
}

