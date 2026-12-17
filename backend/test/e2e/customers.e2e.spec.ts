import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, login, startApp, type TestCtx } from './helpers.js';

let ctx: TestCtx;
let token: string;

const base = {
  fullName: 'Harjit Kaur',
  mobile: '98140 22111',
  email: 'harjit@example.com',
  city: 'Ludhiana',
  district: 'Ludhiana',
  state: 'Panjab',
  pincode: '141001',
  consentStatus: 'OPTED_IN',
  consentSource: 'Shop counter form',
  consentAt: '2026-12-01',
  tags: ['Wheat grower'],
  cropTypes: ['Wheat'],
};

beforeAll(async () => {
  ctx = await startApp();
  token = (await login(ctx.app)).token;
});
afterAll(async () => {
  await ctx?.app.close();
});

describe('customers', () => {
  let id: string;

  it('validates required fields and consent evidence', async () => {
    const r = await call(ctx.app, 'POST', '/customers', { token, body: { ...base, consentSource: '', consentAt: '' } });
    expect(r.status).toBe(400);
    const paths = (r.body.errors as { path: string }[]).map((e) => e.path);
    expect(paths).toContain('consentSource');
    expect(paths).toContain('consentAt');

    const bad = await call(ctx.app, 'POST', '/customers', { token, body: { ...base, mobile: '98140 22', pincode: '14140' } });
    expect(bad.status).toBe(400);
    const msgs = (bad.body.errors as { message: string }[]).map((e) => e.message).join(' ');
    // Form wording from the approved wireframe.
    expect(msgs).toContain('Enter a 10-digit Indian mobile number');
    expect(msgs).toContain('PIN code must have 6 digits');
  });

  it('creates a customer with normalised data, a consent record and an audit entry', async () => {
    const r = await call(ctx.app, 'POST', '/customers', { token, body: base });
    expect(r.status).toBe(201);
    id = r.body.id;
    const c = await ctx.prisma.customer.findUniqueOrThrow({ where: { id }, include: { consents: true, tags: { include: { tag: true } } } });
    expect(c.mobile).toBe('+919814022111');
    expect(c.state).toBe('Punjab');
    expect(c.code).toMatch(/^CUST-\d{5}$/);
    expect(c.consents.length).toBe(1);
    expect(c.tags.map((t) => t.tag.name)).toContain('Wheat grower');
    const audit = await ctx.prisma.auditLog.findFirst({ where: { recordId: id, action: 'Customer created' } });
    expect(audit).not.toBeNull();
  });

  it('blocks a duplicate mobile with 409 and names the existing profile', async () => {
    const r = await call(ctx.app, 'POST', '/customers', { token, body: { ...base, fullName: 'H. Kaur', email: '' } });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('POSSIBLE_DUPLICATE');
  });

  it('lists, searches and filters', async () => {
    const all = await call(ctx.app, 'GET', '/customers?q=harjit', { token });
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(1);
    expect(all.body.items[0].id).toBe(id);
    const byState = await call(ctx.app, 'GET', '/customers?state=Kerala', { token });
    expect(byState.body.total).toBe(0);
    const byMobile = await call(ctx.app, 'GET', '/customers?q=9814022111', { token });
    expect(byMobile.body.total).toBe(1);
    const counts = await call(ctx.app, 'GET', '/customers/counts', { token });
    expect(counts.body.all).toBeGreaterThanOrEqual(1);
  });

  it('updates locally and audits the changed fields', async () => {
    const r = await call(ctx.app, 'PUT', `/customers/${id}`, { token, body: { ...base, city: 'Khanna' } });
    expect(r.status).toBe(200);
    const audit = await ctx.prisma.auditLog.findFirst({ where: { recordId: id, action: 'Customer edited' }, orderBy: { at: 'desc' } });
    expect(JSON.stringify(audit?.after)).toContain('Khanna');
  });

  it('adds notes and records an opt-out', async () => {
    const n = await call(ctx.app, 'POST', `/customers/${id}/notes`, { token, body: { body: 'Asked about HD-3086 seed.' } });
    expect([200, 201]).toContain(n.status);
    const notes = await call(ctx.app, 'GET', `/customers/${id}/notes`, { token });
    expect(JSON.stringify(notes.body)).toContain('HD-3086');
    const opt = await call(ctx.app, 'POST', `/customers/${id}/consent`, { token, body: { status: 'OPTED_OUT', source: 'Phone call', reason: 'Asked to stop' } });
    expect([200, 201]).toContain(opt.status);
    const c = await ctx.prisma.customer.findUniqueOrThrow({ where: { id } });
    expect(c.consentStatus).toBe('OPTED_OUT');
  });

  it('archives and restores', async () => {
    expect((await call(ctx.app, 'POST', `/customers/${id}/archive`, { token, body: { reason: 'test' } })).status).toBeLessThan(300);
    expect((await ctx.prisma.customer.findUniqueOrThrow({ where: { id } })).status).toBe('ARCHIVED');
    expect((await call(ctx.app, 'POST', `/customers/${id}/restore`, { token, body: {} })).status).toBeLessThan(300);
    expect((await ctx.prisma.customer.findUniqueOrThrow({ where: { id } })).status).toBe('ACTIVE');
  });

  it('flags a possible duplicate for review and merges it', async () => {
    const second = await call(ctx.app, 'POST', '/customers', {
      token,
      body: { ...base, fullName: 'Harjeet Kaur', mobile: '9876543210', email: '', consentStatus: 'NOT_GIVEN', duplicateAction: 'review' },
    });
    expect(second.status).toBe(201);
    const pair = await ctx.prisma.duplicatePair.findFirst({ where: { status: 'OPEN' } });
    expect(pair).not.toBeNull();

    const cmp = await call(ctx.app, 'GET', `/customers/duplicates/${pair!.id}`, { token });
    expect(cmp.status).toBe(200);

    const merged = await call(ctx.app, 'POST', `/customers/duplicates/${pair!.id}/merge`, { token, body: { survivorId: id, choices: {} } });
    expect(merged.status).toBeLessThan(300);
    const loser = await ctx.prisma.customer.findUniqueOrThrow({ where: { id: second.body.id } });
    expect(loser.status).toBe('MERGED');
    expect(loser.mergedIntoId).toBe(id);
    // The stricter consent (opted-out) is kept on the surviving profile.
    expect((await ctx.prisma.customer.findUniqueOrThrow({ where: { id } })).consentStatus).toBe('OPTED_OUT');
    expect(await ctx.prisma.mergeRecord.count()).toBe(1);
  });

  it('exports through a signed, expiring link', async () => {
    const r = await call(ctx.app, 'POST', '/customers/export', { token, body: { format: 'CSV', filters: {} } });
    expect(r.status).toBeLessThan(300);
    const jobId = r.body.id ?? r.body.jobId;
    let job;
    for (let i = 0; i < 50; i++) {
      job = await ctx.prisma.exportJob.findUnique({ where: { id: jobId } });
      if (job?.status === 'READY' || job?.status === 'FAILED') break;
      await new Promise((res) => setTimeout(res, 100));
    }
    expect(job?.status).toBe('READY');
    const link = await call(ctx.app, 'GET', `/exports/${jobId}/link`, { token });
    expect(link.status).toBe(200);
    const url: string = link.body.url;
    const file = await ctx.app.getHttpAdapter().getInstance().inject({ method: 'GET', url });
    expect(file.statusCode).toBe(200);
    expect(file.body).toContain('Harjit Kaur');
    const tampered = await ctx.app.getHttpAdapter().getInstance().inject({ method: 'GET', url: url.replace(/sig=[^&]+/, 'sig=bad') });
    expect(tampered.statusCode).toBe(403);
  });
});

describe('settings', () => {
  it('stores integration secrets encrypted and returns them masked', async () => {
    const put = await call(ctx.app, 'PUT', '/settings/woocommerce', { token, body: { storeUrl: 'https://shop.example.com', consumerKey: 'ck_test_1234567890', consumerSecret: 'cs_test_abcdefghij' } });
    expect(put.status).toBe(200);
    const row = await ctx.prisma.setting.findUniqueOrThrow({ where: { key: 'woocommerce' } });
    expect(JSON.stringify(row.value)).not.toContain('cs_test_abcdefghij');
    const get = await call(ctx.app, 'GET', '/settings/woocommerce', { token });
    expect(JSON.stringify(get.body)).not.toContain('cs_test_abcdefghij');
    expect(get.body.secretsSet.consumerSecret).toBe(true);
    const clear = await call(ctx.app, 'PUT', '/settings/woocommerce', { token, body: { consumerSecret: null } });
    expect(clear.status).toBe(200);
    expect((await call(ctx.app, 'GET', '/settings/woocommerce', { token })).body.secretsSet.consumerSecret).toBe(false);
  });
});

describe('tags and custom fields', () => {
  it('creates, renames and deletes tags and custom fields with usage counts', async () => {
    const t = await call(ctx.app, 'POST', '/taxonomy/tags', { token, body: { name: 'Drip interest' } });
    expect(t.status).toBe(201);
    expect((await call(ctx.app, 'POST', '/taxonomy/tags', { token, body: { name: 'drip INTEREST' } })).status).toBe(409);
    expect((await call(ctx.app, 'PUT', `/taxonomy/tags/${t.body.id}`, { token, body: { name: 'Drip irrigation' } })).status).toBe(200);

    const bad = await call(ctx.app, 'POST', '/taxonomy/custom-fields', { token, body: { label: 'Preferred language', type: 'SELECT', options: [] } });
    expect(bad.status).toBe(400);
    const f = await call(ctx.app, 'POST', '/taxonomy/custom-fields', { token, body: { label: 'Land holding (acres)', type: 'NUMBER' } });
    expect(f.status).toBe(201);
    expect(f.body.key).toBe('land_holding_acres');

    const all = await call(ctx.app, 'GET', '/taxonomy', { token });
    expect(all.body.tags.map((x: { name: string }) => x.name)).toContain('Drip irrigation');
    expect(all.body.customFields[0].key).toBe('land_holding_acres');
    expect(all.body.crops.map((x: { name: string }) => x.name)).toContain('Wheat');

    expect((await call(ctx.app, 'DELETE', `/taxonomy/tags/${t.body.id}`, { token })).status).toBe(200);
    expect((await call(ctx.app, 'DELETE', `/taxonomy/custom-fields/${f.body.id}`, { token })).status).toBe(200);
  });
});

describe('erasure', () => {
  it('requires the customer code and removes personal data, keeping the suppression', async () => {
    const c = await call(ctx.app, 'POST', '/customers', { token, body: { ...base, fullName: 'Sukhdev Singh', mobile: '9988776655', email: 'sukhdev@example.com', consentStatus: 'NOT_GIVEN', consentSource: '', consentAt: '' } });
    expect(c.status).toBe(201);
    await call(ctx.app, 'POST', `/customers/${c.body.id}/notes`, { token, body: { body: 'Lives near the canal.' } });
    const wrong = await call(ctx.app, 'POST', `/customers/${c.body.id}/erase`, { token, body: { confirmCode: 'CUST-99999' } });
    expect(wrong.status).toBe(400);
    const code = (await ctx.prisma.customer.findUniqueOrThrow({ where: { id: c.body.id } })).code;
    const ok = await call(ctx.app, 'POST', `/customers/${c.body.id}/erase`, { token, body: { confirmCode: code, reason: 'Customer request' } });
    expect(ok.status).toBe(200);
    const after = await ctx.prisma.customer.findUniqueOrThrow({ where: { id: c.body.id } });
    expect(after.mobile).toBeNull();
    expect(after.email).toBeNull();
    expect(after.fullName).toBe(`Erased customer ${code}`);
    expect(after.status).toBe('ARCHIVED');
    expect(await ctx.prisma.customerNote.count({ where: { customerId: c.body.id } })).toBe(0);
    expect(await ctx.prisma.auditLog.count({ where: { action: 'Personal data erased', recordId: c.body.id } })).toBe(1);
    expect((await call(ctx.app, 'POST', `/customers/${c.body.id}/restore`, { token, body: {} })).status).toBe(400);
  });
});

describe('data retention job', () => {
  it('anonymises customers archived beyond the period and purges old audit entries only', async () => {
    const { RetentionService } = await import('../../src/modules/customers/retention.service.js');
    const c = await call(ctx.app, 'POST', '/customers', { token, body: { ...base, fullName: 'Old Archived Farmer', mobile: '9811122233', email: 'old.archived@example.com', consentStatus: 'NOT_GIVEN', consentSource: '', consentAt: '' } });
    expect(c.status).toBe(201);
    await call(ctx.app, 'POST', `/customers/${c.body.id}/archive`, { token, body: { reason: 'Moved away' } });
    const threeYearsAgo = new Date(Date.now() - 3 * 365 * 86400000);
    await ctx.prisma.customer.update({ where: { id: c.body.id }, data: { archivedAt: threeYearsAgo } });
    const old = await ctx.prisma.auditLog.create({ data: { action: 'E2E old entry', module: 'Test', userName: 'System', at: new Date(Date.now() - 40 * 30 * 86400000) } });
    const recentCount = await ctx.prisma.auditLog.count({ where: { at: { gte: new Date(Date.now() - 86400000) } } });

    // Off by default: nothing is erased.
    const svc = ctx.app.get(RetentionService);
    const first = await svc.run();
    expect(first.erased).toBe(0);
    expect(first.auditPurged).toBe(1);
    expect(await ctx.prisma.auditLog.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await ctx.prisma.auditLog.count({ where: { at: { gte: new Date(Date.now() - 86400000) } } })).toBeGreaterThanOrEqual(recentCount);
    expect((await ctx.prisma.customer.findUniqueOrThrow({ where: { id: c.body.id } })).mobile).toBe('+919811122233');

    expect((await call(ctx.app, 'PUT', '/settings/retention', { token, body: { archivedCustomerDeleteMonths: 24 } })).status).toBe(200);
    const second = await svc.run();
    expect(second.erased).toBe(1);
    const after = await ctx.prisma.customer.findUniqueOrThrow({ where: { id: c.body.id } });
    expect(after.mobile).toBeNull();
    expect(after.archiveReason).toBe('Personal data erased');
    // Running again does not touch it a second time.
    expect((await svc.run()).erased).toBe(0);
    await call(ctx.app, 'PUT', '/settings/retention', { token, body: { archivedCustomerDeleteMonths: 0 } });
  });
});
