import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, call, login, startApp, type TestCtx } from './helpers.js';

let ctx: TestCtx;

beforeAll(async () => {
  ctx = await startApp();
});
afterAll(async () => {
  await ctx?.app.close();
});

describe('auth', () => {
  it('health is public', async () => {
    const r = await call(ctx.app, 'GET', '/health');
    expect(r.status).toBe(200);
    expect(r.body.database).toBe('ok');
  });

  it('rejects requests without a token', async () => {
    const r = await call(ctx.app, 'GET', '/customers');
    expect(r.status).toBe(401);
  });

  it('rejects a wrong password with a generic message', async () => {
    const r = await call(ctx.app, 'POST', '/auth/login', { body: { email: ADMIN.email, password: 'wrong-password-123' } });
    expect(r.status).toBe(401);
    expect(r.body.message).toBe('Email or password is incorrect.');
    const unknown = await call(ctx.app, 'POST', '/auth/login', { body: { email: 'nobody@example.com', password: 'wrong-password-123' } });
    expect(unknown.status).toBe(401);
    expect(unknown.body.message).toBe(r.body.message);
  });

  it('validates the login body', async () => {
    const r = await call(ctx.app, 'POST', '/auth/login', { body: { email: 'not-an-email' } });
    expect(r.status).toBe(400);
    expect(Array.isArray(r.body.errors)).toBe(true);
  });

  it('signs in, sets an httpOnly refresh cookie and returns the user', async () => {
    const r = await call(ctx.app, 'POST', '/auth/login', { body: { email: ADMIN.email.toUpperCase(), password: ADMIN.password } });
    expect(r.status).toBe(200);
    expect(typeof r.body.accessToken).toBe('string');
    expect(r.body.user.email).toBe(ADMIN.email);
    expect(r.body.user.permissions.length).toBeGreaterThan(20);
    const rt = r.cookies.find((c) => c.name === 'skk_rt');
    expect(rt?.httpOnly).toBe(true);
    expect(rt?.path).toBe('/api/v1/auth');
    expect(String(rt?.sameSite).toLowerCase()).toBe('strict');
    const me = await call(ctx.app, 'GET', '/auth/me', { token: r.body.accessToken });
    expect(me.status).toBe(200);
    expect(me.body.email).toBe(ADMIN.email);
    expect(me.body).not.toHaveProperty('passwordHash');
  });

  it('rotates the refresh token and revokes the session when an old token is reused', async () => {
    const s = await login(ctx.app);
    const first = await call(ctx.app, 'POST', '/auth/refresh', { cookie: s.cookie });
    expect(first.status).toBe(200);
    const rotated = first.cookies.find((c) => c.name === 'skk_rt')!;
    expect(`skk_rt=${rotated.value}`).not.toBe(s.cookie);

    const reuse = await call(ctx.app, 'POST', '/auth/refresh', { cookie: s.cookie });
    expect(reuse.status).toBe(401);
    expect(reuse.body.code).toBe('SESSION_REVOKED');

    // The whole session is gone: the rotated token and the access token stop working.
    const after = await call(ctx.app, 'POST', '/auth/refresh', { cookie: `skk_rt=${rotated.value}` });
    expect(after.status).toBe(401);
    const me = await call(ctx.app, 'GET', '/auth/me', { token: first.body.accessToken });
    expect(me.status).toBe(401);

    const audit = await ctx.prisma.auditLog.findFirst({ where: { action: { contains: 'reuse', mode: 'insensitive' } } });
    expect(audit).not.toBeNull();
  });

  it('logout revokes the session immediately', async () => {
    const s = await login(ctx.app);
    const out = await call(ctx.app, 'POST', '/auth/logout', { token: s.token, cookie: s.cookie });
    expect(out.status).toBe(204);
    expect((await call(ctx.app, 'GET', '/auth/me', { token: s.token })).status).toBe(401);
    expect((await call(ctx.app, 'POST', '/auth/refresh', { cookie: s.cookie })).status).toBe(401);
  });

  it('forgot-password answers the same for known and unknown emails and stores only a hash', async () => {
    const a = await call(ctx.app, 'POST', '/auth/forgot-password', { body: { email: ADMIN.email } });
    const b = await call(ctx.app, 'POST', '/auth/forgot-password', { body: { email: 'nobody@example.com' } });
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(a.body).toEqual(b.body);
    const tokens = await ctx.prisma.passwordResetToken.findMany();
    expect(tokens.length).toBe(1);
    expect(tokens[0]!.tokenHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects an invalid reset token', async () => {
    const r = await call(ctx.app, 'POST', '/auth/reset-password', { body: { token: 'x'.repeat(43), password: 'Another-Password-123' } });
    expect(r.status).toBe(400);
  });

  it('audit log is append-only at the database level', async () => {
    const row = await ctx.prisma.auditLog.findFirstOrThrow();
    await expect(ctx.prisma.auditLog.update({ where: { id: row.id }, data: { details: 'tampered' } })).rejects.toThrow();
    await expect(ctx.prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow();
  });
});
