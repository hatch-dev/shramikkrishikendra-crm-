import { BadRequestException, Body, Controller, HttpCode, Injectable, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { PERMISSIONS, RequirePermissions } from '../../common/permissions.js';
import { ApiZodBody, ZodPipe } from '../../common/zod.js';
import { CurrentUser, type Actor } from '../../common/actor.js';
import type { Prisma } from '../../generated/prisma/client.js';

export const eraseInput = z.object({
  /** The customer code typed by the admin, as a deliberate confirmation. */
  confirmCode: z.string().trim().min(1, 'Type the customer code to confirm'),
  reason: z.string().trim().max(500).optional().nullable(),
});

/**
 * Right to erasure (DPDP Act): removes personal data from a customer profile and from the
 * orders, campaign recipients, notes, consent records and import rows that hold it.
 * Kept: order amounts, dates, products and the state (for sales reports); the opt-out
 * suppression entry (so the number is never messaged again); audit entries (append-only,
 * removed by the audit retention period).
 */
@Injectable()
export class ErasureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async erase(id: string, input: z.infer<typeof eraseInput>, actor: Actor) {
    const c = await this.prisma.customer.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Customer not found');
    if (c.status === 'MERGED') throw new BadRequestException('This profile was merged. Erase the main profile instead.');
    if (input.confirmCode.toUpperCase() !== c.code.toUpperCase()) {
      throw new BadRequestException({ message: 'Validation failed', errors: [{ path: 'confirmCode', message: `Type ${c.code} to confirm` }] });
    }
    return this.anonymise(id, c.code, actor, input.reason ?? null);
  }

  /** Performs the erasure. `actor` is null for the scheduled retention job (recorded as System). */
  async anonymise(id: string, code: string, actor: Actor | null, reason: string | null) {
    const label = `Erased customer ${code}`;
    const ids = [id, ...(await this.prisma.customer.findMany({ where: { mergedIntoId: id }, select: { id: true } })).map((m) => m.id)];

    const counts = await this.prisma.$transaction(async (tx) => {
      const orders = await tx.order.findMany({ where: { customerId: { in: ids } }, select: { id: true, billingState: true } });
      for (const o of orders) {
        const keep = { state: o.billingState ?? undefined } as Prisma.InputJsonValue;
        await tx.order.update({ where: { id: o.id }, data: { billing: keep, shipping: {}, billingName: null, billingPhone: null, billingEmail: null } });
      }
      const recipients = await tx.campaignRecipient.findMany({ where: { customerId: { in: ids } }, select: { id: true } });
      for (const r of recipients) {
        await tx.campaignRecipient.update({ where: { id: r.id }, data: { mobile: `erased:${r.id.slice(0, 8)}`, name: null, variables: [] } });
      }
      const notes = await tx.customerNote.deleteMany({ where: { customerId: { in: ids } } });
      await tx.consentRecord.updateMany({ where: { customerId: { in: ids } }, data: { evidence: null, source: null, reason: null } });
      await tx.customerTag.deleteMany({ where: { customerId: { in: ids } } });
      await tx.listMember.deleteMany({ where: { customerId: { in: ids } } });
      const rows = await tx.importRow.updateMany({ where: { matchedCustomerId: { in: ids } }, data: { raw: {}, normalized: {} } });
      await tx.duplicatePair.updateMany({ where: { status: 'OPEN', OR: [{ customerAId: { in: ids } }, { customerBId: { in: ids } }] }, data: { status: 'DISMISSED' } });
      for (const cid of ids) {
        const cur = await tx.customer.findUniqueOrThrow({ where: { id: cid }, select: { code: true, status: true } });
        await tx.customer.update({
          where: { id: cid },
          data: {
            fullName: `Erased customer ${cur.code}`,
            mobile: null,
            mobileValid: false,
            email: null,
            address: null,
            city: null,
            district: null,
            pincode: null,
            wooCustomerId: null,
            cropTypes: [],
            customFields: {},
            consentSource: null,
            consentEvidence: null,
            optOutReason: null,
            assignedToId: null,
            status: cur.status === 'MERGED' ? 'MERGED' : 'ARCHIVED',
            archivedAt: new Date(),
            archivedById: actor?.id ?? null,
            archiveReason: 'Personal data erased',
          },
        });
      }
      await this.audit.log(
        actor,
        {
          action: 'Personal data erased',
          module: 'Customers',
          recordType: 'Customer',
          recordId: id,
          recordLabel: label,
          details: `${orders.length} order(s) anonymised, ${recipients.length} campaign recipient(s), ${notes.count} note(s), ${rows.count} import row(s)${reason ? `. Reason: ${reason}` : ''}`,
        },
        tx,
      );
      return { orders: orders.length, recipients: recipients.length, notes: notes.count, importRows: rows.count };
    });
    return { message: 'Personal data erased. Orders are kept with personal fields removed.', ...counts };
  }
}

@ApiTags('Customers')
@ApiBearerAuth()
@Controller('customers')
export class ErasureController {
  constructor(private readonly erasure: ErasureService) {}

  @Post(':id/erase')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.CUSTOMERS_ARCHIVE, PERMISSIONS.COMPLIANCE_MANAGE)
  @ApiZodBody(eraseInput)
  @ApiOperation({ summary: 'Erase a customer’s personal data (DPDP right to erasure). Irreversible; audited.' })
  erase(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(eraseInput)) body: z.infer<typeof eraseInput>, @CurrentUser() actor: Actor) {
    return this.erasure.erase(id, body, actor);
  }
}
