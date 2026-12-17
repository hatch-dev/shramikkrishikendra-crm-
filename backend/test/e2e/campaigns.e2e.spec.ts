import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, login, startApp, type TestCtx } from './helpers.js';

let ctx: TestCtx;
let token: string;
let templateId: string;
let optedInId: string;

const customer = (over: Record<string, unknown>) => ({
  state: 'Punjab',
  district: 'Ludhiana',
  pincode: '141001',
  consentStatus: 'OPTED_IN',
  consentSource: 'Shop counter form',
  consentAt: '2026-12-01',
  ...over,
});

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 10000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 150));
  }
}

beforeAll(async () => {
  ctx = await startApp();
  token = (await login(ctx.app)).token;
  // Templates normally come from Meta (sync). The test inserts an approved fixture directly.
  const t = await ctx.prisma.waTemplate.create({
    data: { name: 'e2e_rabi_offer', language: 'en', category: 'MARKETING', status: 'APPROVED', bodyText: 'Namaste {{1}}, rabi seed stock is in. Reply STOP to opt out.', variableCount: 1 },
  });
  templateId = t.id;
  const a = await call(ctx.app, 'POST', '/customers', { token, body: customer({ fullName: 'Gurpreet Singh', mobile: '9815012345' }) });
  const b = await call(ctx.app, 'POST', '/customers', { token, body: customer({ fullName: 'Balwinder Kaur', mobile: '9815012346', consentStatus: 'OPTED_OUT', consentSource: '', consentAt: '' }) });
  expect(a.status).toBe(201);
  expect(b.status).toBe(201);
  optedInId = a.body.id;
});
afterAll(async () => {
  await ctx?.app.close();
});

describe('segments', () => {
  it('previews an AND rule with an eligibility breakdown that adds up', async () => {
    const rules = { combinator: 'and', groups: [{ combinator: 'and', conditions: [{ field: 'geo.state', op: 'in', value: ['Punjab'] }, { field: 'geo.district', op: 'in', value: ['Ludhiana'] }] }] };
    const r = await call(ctx.app, 'POST', '/segments/preview', { token, body: { rules } });
    expect(r.status).toBe(200);
    const b = r.body.breakdown;
    expect(b.total).toBeGreaterThanOrEqual(2);
    expect(b.eligible + b.optedOut + b.unverified + b.notGiven + b.invalidMobile + b.suppressed + b.duplicateMobiles).toBe(b.total);
    expect(b.optedOut).toBeGreaterThanOrEqual(1);
  });

  it('rejects an incomplete condition', async () => {
    const r = await call(ctx.app, 'POST', '/segments/preview', { token, body: { rules: { combinator: 'and', groups: [{ combinator: 'and', conditions: [{ field: 'geo.state', op: 'in', value: [] }] }] } } });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('INCOMPLETE_CONDITION');
  });
});

describe('campaign approval workflow', () => {
  let id: string;

  it('estimates the audience and excludes opted-out customers', async () => {
    const audience = { listIds: [], segmentIds: [], customerIds: [], mobiles: [], rules: { combinator: 'and', groups: [{ combinator: 'and', conditions: [{ field: 'geo.district', op: 'in', value: ['Ludhiana'] }] }] } };
    const r = await call(ctx.app, 'POST', '/campaigns/estimate', { token, body: { audience, templateId } });
    expect(r.status).toBe(200);
    expect(r.body.optedOut).toBeGreaterThanOrEqual(1);
    expect(r.body.eligible).toBeGreaterThanOrEqual(1);
  });

  it('creates a draft, previews it, and will not submit without the confirmations', async () => {
    const r = await call(ctx.app, 'POST', '/campaigns', {
      token,
      body: {
        name: 'E2E rabi offer',
        templateId,
        variables: [{ index: 1, target: 'body', source: 'customer.first_name', fallback: 'Kisan ji' }],
        audience: { listIds: [], segmentIds: [], customerIds: [optedInId], mobiles: [] },
        sendMode: 'NOW',
      },
    });
    expect(r.status).toBe(201);
    id = r.body.id;
    expect(r.body.status).toBe('DRAFT');

    const p = await call(ctx.app, 'POST', '/campaigns/preview', { token, body: { templateId, variables: [{ index: 1, target: 'body', source: 'customer.first_name', fallback: 'Kisan ji' }], customerId: optedInId } });
    expect(p.status).toBe(200);
    expect(p.body.body).toContain('Namaste Gurpreet');

    const bad = await call(ctx.app, 'POST', `/campaigns/${id}/submit`, { token, body: {} });
    expect(bad.status).toBe(400);
  });

  it('send test fails honestly when WhatsApp is not connected', async () => {
    const r = await call(ctx.app, 'POST', `/campaigns/${id}/test`, { token, body: { customerId: optedInId } });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('PROVIDER_NOT_CONNECTED');
  });

  it('submit → reject → edit → resubmit → approve, all audited', async () => {
    expect((await call(ctx.app, 'POST', `/campaigns/${id}/submit`, { token, body: { consentConfirmed: true, contentReviewed: true } })).status).toBeLessThan(300);
    expect((await ctx.prisma.campaign.findUniqueOrThrow({ where: { id } })).status).toBe('PENDING_APPROVAL');
    const count = await call(ctx.app, 'GET', '/campaigns/approvals/count', { token });
    expect(JSON.stringify(count.body)).toMatch(/1/);

    expect((await call(ctx.app, 'POST', `/campaigns/${id}/reject`, { token, body: { reason: '' } })).status).toBe(400);
    expect((await call(ctx.app, 'POST', `/campaigns/${id}/reject`, { token, body: { reason: 'Add the shop address' } })).status).toBeLessThan(300);
    expect((await ctx.prisma.campaign.findUniqueOrThrow({ where: { id } })).status).toBe('REJECTED');

    expect((await call(ctx.app, 'PUT', `/campaigns/${id}`, { token, body: { name: 'E2E rabi offer v2' } })).status).toBe(200);
    const edited = await ctx.prisma.campaign.findUniqueOrThrow({ where: { id } });
    expect(edited.status).toBe('DRAFT');
    expect(edited.templateId).toBe(templateId); // a partial update keeps the other fields

    expect((await call(ctx.app, 'POST', `/campaigns/${id}/submit`, { token, body: { consentConfirmed: true, contentReviewed: true } })).status).toBeLessThan(300);
    const approved = await call(ctx.app, 'POST', `/campaigns/${id}/approve`, { token, body: { note: 'OK' } });
    expect(approved.status).toBeLessThan(300);
    const actions = (await ctx.prisma.auditLog.findMany({ where: { recordId: id } })).map((a) => a.action.toLowerCase()).join(' | ');
    expect(actions).toMatch(/sent for approval/);
    expect(actions).toMatch(/reject/);
    expect(actions).toMatch(/approv/);
  });

  it('dispatch without a WhatsApp provider fails honestly and sends nothing', async () => {
    const c = await waitFor(async () => {
      const x = await ctx.prisma.campaign.findUniqueOrThrow({ where: { id } });
      return ['FAILED', 'PAUSED'].includes(x.status) ? x : null;
    });
    expect(['FAILED', 'PAUSED']).toContain(c.status);
    const sent = await ctx.prisma.campaignRecipient.count({ where: { campaignId: id, status: { in: ['SUBMITTED', 'SENT', 'DELIVERED', 'READ'] } } });
    expect(sent).toBe(0);
    const ev = await ctx.prisma.campaignEvent.findMany({ where: { campaignId: id } });
    expect(JSON.stringify(ev)).toMatch(/not connected/i);
  });
});

describe('WhatsApp webhook', () => {
  const appSecret = 'e2e-app-secret-not-real-123456';
  const verifyToken = 'e2e-verify-token';

  beforeAll(async () => {
    const r = await call(ctx.app, 'PUT', '/settings/whatsapp', { token, body: { appSecret, verifyToken } });
    expect(r.status).toBe(200);
  });

  it('answers the Meta verification challenge only with the right token', async () => {
    const ok = await ctx.app.getHttpAdapter().getInstance().inject({ method: 'GET', url: `/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=12345` });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe('12345');
    const bad = await ctx.app.getHttpAdapter().getInstance().inject({ method: 'GET', url: '/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345' });
    expect(bad.statusCode).toBe(401);
  });

  it('rejects unsigned status callbacks and accepts signed ones', async () => {
    const payload = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { statuses: [{ id: 'wamid.e2e', status: 'delivered', timestamp: '1765900000', recipient_id: '919815012345' }] } }] }] });
    const unsigned = await call(ctx.app, 'POST', '/webhooks/whatsapp', { rawBody: payload });
    expect(unsigned.status).toBe(401);
    const sig = 'sha256=' + createHmac('sha256', appSecret).update(payload).digest('hex');
    const signed = await call(ctx.app, 'POST', '/webhooks/whatsapp', { rawBody: payload, headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig } });
    expect(signed.status).toBe(200);
    expect(await ctx.prisma.messageEvent.count({ where: { providerMessageId: 'wamid.e2e' } })).toBe(1);
  });
});
