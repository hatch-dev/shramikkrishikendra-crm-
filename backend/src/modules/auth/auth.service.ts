import { HttpException, HttpStatus, Injectable, Logger, UnauthorizedException, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import argon2 from 'argon2';
import { PrismaService } from '../../common/prisma.service.js';
import { KvService } from '../../common/kv.service.js';
import { MailService } from '../../common/mail.service.js';
import { AuditService } from '../audit/audit.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { env } from '../../config/env.js';
import { randomToken, sha256 } from '../../common/crypto.js';
import type { Actor } from '../../common/actor.js';

export const ARGON2_OPTIONS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
export const REFRESH_COOKIE = 'skk_rt';

export interface ClientInfo {
  ip?: string;
  userAgent?: string;
}

export interface IssuedTokens {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
  persistent: boolean;
}

const GENERIC_LOGIN_ERROR = 'Email or password is incorrect.';

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');
  private dummyHash: Promise<string> = argon2.hash(randomToken(), ARGON2_OPTIONS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly kv: KvService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  hashPassword(plain: string) {
    return argon2.hash(plain, ARGON2_OPTIONS);
  }

  async login(emailRaw: string, password: string, remember: boolean, client: ClientInfo) {
    const email = emailRaw.trim().toLowerCase();
    const security = await this.settings.get('security');

    // Rate limit per IP, independent of account lockout (blocks password spraying).
    const ipHits = await this.kv.incr(`rl:login:ip:${client.ip ?? 'unknown'}`, 15 * 60);
    if (ipHits > 50) {
      throw new HttpException({ message: 'Too many sign-in attempts from this network. Try again in 15 minutes.', code: 'RATE_LIMITED' }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const user = await this.prisma.user.findUnique({ where: { email }, include: { role: true } });
    if (!user) {
      await argon2.verify(await this.dummyHash, password).catch(() => false);
      await this.audit.log({ ...client, name: 'Unknown' }, { action: 'Sign-in failed', module: 'Account', recordType: 'Account', recordLabel: maskEmail(email), details: 'Unknown email or wrong password' });
      throw new UnauthorizedException({ message: GENERIC_LOGIN_ERROR, code: 'INVALID_CREDENTIALS' });
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const mins = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      throw new HttpException(
        { message: `Too many attempts. Your account is locked for ${mins} more minute${mins === 1 ? '' : 's'}.`, code: 'ACCOUNT_LOCKED', lockedUntil: user.lockedUntil },
        HttpStatus.LOCKED,
      );
    }

    const ok = await argon2.verify(user.passwordHash, password).catch(() => false);
    if (!ok || user.status !== 'ACTIVE') {
      if (!ok) {
        const failed = user.failedLoginCount + 1;
        const lock = failed >= security.lockAfterAttempts;
        await this.prisma.user.update({
          where: { id: user.id },
          data: { failedLoginCount: lock ? 0 : failed, lockedUntil: lock ? new Date(Date.now() + security.lockMinutes * 60000) : undefined },
        });
        await this.audit.log(
          { ...client, id: user.id, name: user.name, roleName: user.role.name },
          { action: lock ? 'Account locked' : 'Sign-in failed', module: 'Account', recordType: 'Account', recordId: user.id, recordLabel: user.email, details: lock ? `${security.lockAfterAttempts} wrong passwords, locked ${security.lockMinutes} min` : 'Wrong password' },
        );
        if (lock) {
          throw new HttpException(
            { message: `Too many attempts. Your account is locked for ${security.lockMinutes} minutes.`, code: 'ACCOUNT_LOCKED' },
            HttpStatus.LOCKED,
          );
        }
      }
      throw new UnauthorizedException({ message: GENERIC_LOGIN_ERROR, code: 'INVALID_CREDENTIALS' });
    }

    // Extension point: when two-factor authentication is switched on for this user or role, return a
    // short-lived challenge here instead of tokens and finish sign-in at POST /auth/2fa/verify.

    await this.prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() } });
    const tokens = await this.startSession(user.id, user.role.key, remember, client);
    await this.audit.log(
      { ...client, id: user.id, name: user.name, roleName: user.role.name },
      { action: 'Sign-in', module: 'Account', recordType: 'Account', recordId: user.id, recordLabel: user.email, details: 'Password' },
    );
    return { tokens, user: this.publicUser(user) };
  }

  private async startSession(userId: string, roleKey: string, persistent: boolean, client: ClientInfo): Promise<IssuedTokens> {
    const days = persistent ? env().REFRESH_TTL_DAYS_PERSISTENT : env().REFRESH_TTL_DAYS;
    const expiresAt = new Date(Date.now() + days * 86400000);
    const session = await this.prisma.session.create({
      data: { userId, userAgent: client.userAgent?.slice(0, 300), ip: client.ip, persistent, expiresAt },
    });
    return this.issue(session.id, userId, roleKey, persistent, expiresAt);
  }

  private async issue(sessionId: string, userId: string, roleKey: string, persistent: boolean, sessionExpiresAt: Date): Promise<IssuedTokens> {
    const refreshToken = randomToken(48);
    await this.prisma.refreshToken.create({
      data: { sessionId, tokenHash: sha256(refreshToken), expiresAt: sessionExpiresAt },
    });
    const expiresIn = env().JWT_ACCESS_TTL_SECONDS;
    const accessToken = await this.jwt.signAsync({ sub: userId, sid: sessionId, role: roleKey }, { expiresIn });
    return { accessToken, expiresIn, refreshToken, refreshExpiresAt: sessionExpiresAt, persistent };
  }

  /** Rotates the refresh token. Re-use of an already-rotated token revokes the whole session. */
  async refresh(rawToken: string | undefined, client: ClientInfo) {
    if (!rawToken) throw new UnauthorizedException({ message: 'Not signed in.', code: 'NO_SESSION' });
    const token = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: sha256(rawToken) },
      include: { session: { include: { user: { include: { role: true } } } } },
    });
    if (!token) throw new UnauthorizedException({ message: 'Not signed in.', code: 'NO_SESSION' });
    const { session } = token;
    const user = session.user;

    if (token.usedAt) {
      // Reuse detected: someone replayed an old token. Revoke the entire family.
      if (!session.revokedAt) {
        await this.prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date(), revokedReason: 'refresh_token_reuse' } });
        await this.audit.log(
          { ...client, id: user.id, name: user.name, roleName: user.role.name },
          { action: 'Refresh token reuse detected', module: 'Account', recordType: 'Session', recordId: session.id, recordLabel: user.email, details: 'Session revoked; all tokens in the family are invalid' },
        );
      }
      throw new UnauthorizedException({ message: 'Your session ended. Sign in again.', code: 'SESSION_REVOKED' });
    }
    if (session.revokedAt || session.expiresAt < new Date() || token.expiresAt < new Date()) {
      throw new UnauthorizedException({ message: 'Your session ended. Sign in again.', code: 'SESSION_ENDED' });
    }
    if (user.status !== 'ACTIVE') {
      throw new UnauthorizedException({ message: 'Your account is not active.', code: 'USER_INACTIVE' });
    }
    const security = await this.settings.get('security');
    if (session.lastUsedAt.getTime() < Date.now() - security.inactivityMinutes * 60000) {
      await this.prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date(), revokedReason: 'inactivity' } });
      throw new UnauthorizedException({
        message: `Your session ended after ${security.inactivityMinutes} minutes of inactivity. Sign in again.`,
        code: 'SESSION_TIMEOUT',
      });
    }

    // Mark used atomically so two concurrent refreshes cannot both succeed.
    const marked = await this.prisma.refreshToken.updateMany({ where: { id: token.id, usedAt: null }, data: { usedAt: new Date() } });
    if (marked.count !== 1) throw new UnauthorizedException({ message: 'Your session ended. Sign in again.', code: 'SESSION_REVOKED' });

    await this.prisma.session.update({ where: { id: session.id }, data: { lastUsedAt: new Date(), ip: client.ip ?? session.ip } });
    const tokens = await this.issue(session.id, user.id, user.role.key, session.persistent, session.expiresAt);
    return { tokens, user: this.publicUser(user) };
  }

  async logout(rawToken: string | undefined, actor: Actor | undefined, client: ClientInfo) {
    let sessionId = actor?.sessionId;
    if (!sessionId && rawToken) {
      const t = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha256(rawToken) } });
      sessionId = t?.sessionId;
    }
    if (!sessionId) return;
    const s = await this.prisma.session.findUnique({ where: { id: sessionId }, include: { user: { include: { role: true } } } });
    if (!s || s.revokedAt) return;
    await this.prisma.session.update({ where: { id: sessionId }, data: { revokedAt: new Date(), revokedReason: 'signed_out' } });
    await this.audit.log(
      { ...client, id: s.user.id, name: s.user.name, roleName: s.user.role.name },
      { action: 'Sign-out', module: 'Account', recordType: 'Session', recordId: s.id, recordLabel: s.user.email },
    );
  }

  async forgotPassword(emailRaw: string, client: ClientInfo) {
    const email = emailRaw.trim().toLowerCase();
    const hits = await this.kv.incr(`rl:forgot:${email}`, 60 * 60);
    const ipHits = await this.kv.incr(`rl:forgot:ip:${client.ip}`, 60 * 60);
    if (hits > 5 || ipHits > 20) return; // silently drop; response never reveals anything

    const user = await this.prisma.user.findUnique({ where: { email }, include: { role: true } });
    if (!user || user.status !== 'ACTIVE') return;

    const token = randomToken(32);
    await this.prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 30 * 60000), ip: client.ip },
    });
    const link = `${env().APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
    const sent = await this.mail.send(
      user.email,
      'Reset your Shramik CRM password',
      `A password reset was requested for your Shramik CRM account.\n\nOpen this link to choose a new password. It works once and expires in 30 minutes:\n${link}\n\nIf you did not ask for this, ignore this email.`,
    );
    await this.audit.log(
      { ...client, id: user.id, name: user.name, roleName: user.role.name },
      { action: 'Password reset requested', module: 'Account', recordType: 'Account', recordId: user.id, recordLabel: user.email, details: sent ? 'Reset email sent' : 'SMTP not configured: email not sent' },
    );
  }

  async resetPassword(rawToken: string, newPassword: string, client: ClientInfo) {
    const security = await this.settings.get('security');
    if (newPassword.length < security.minPasswordLength) {
      throw new BadRequestException({ message: `Password must be at least ${security.minPasswordLength} characters`, code: 'WEAK_PASSWORD' });
    }
    const t = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash: sha256(rawToken) }, include: { user: { include: { role: true } } } });
    if (!t || t.usedAt || t.expiresAt < new Date()) {
      throw new BadRequestException({ message: 'This reset link is invalid or has expired. Request a new one.', code: 'RESET_TOKEN_INVALID' });
    }
    const hash = await this.hashPassword(newPassword);
    await this.prisma.$transaction([
      this.prisma.passwordResetToken.update({ where: { id: t.id }, data: { usedAt: new Date() } }),
      this.prisma.user.update({ where: { id: t.userId }, data: { passwordHash: hash, passwordChangedAt: new Date(), failedLoginCount: 0, lockedUntil: null } }),
      this.prisma.session.updateMany({ where: { userId: t.userId, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'password_reset' } }),
    ]);
    await this.audit.log(
      { ...client, id: t.user.id, name: t.user.name, roleName: t.user.role.name },
      { action: 'Password reset', module: 'Account', recordType: 'Account', recordId: t.user.id, recordLabel: t.user.email, details: 'All sessions signed out' },
    );
  }

  async changePassword(actor: Actor, current: string, next: string) {
    const security = await this.settings.get('security');
    if (next.length < security.minPasswordLength) {
      throw new BadRequestException({ message: `Password must be at least ${security.minPasswordLength} characters`, code: 'WEAK_PASSWORD' });
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: actor.id } });
    if (!(await argon2.verify(user.passwordHash, current).catch(() => false))) {
      throw new BadRequestException({ message: 'Current password is incorrect.', code: 'INVALID_CREDENTIALS' });
    }
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: actor.id }, data: { passwordHash: await this.hashPassword(next), passwordChangedAt: new Date() } }),
      this.prisma.session.updateMany({ where: { userId: actor.id, revokedAt: null, id: { not: actor.sessionId } }, data: { revokedAt: new Date(), revokedReason: 'password_changed' } }),
    ]);
    await this.audit.log(actor, { action: 'Password changed', module: 'Account', recordType: 'Account', recordId: actor.id, recordLabel: actor.email, details: 'Other sessions signed out' });
  }

  publicUser(user: { id: string; email: string; name: string; twoFactorEnabled: boolean; lastLoginAt: Date | null; role: { key: string; name: string; permissions: string[] } }) {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: { key: user.role.key, name: user.role.name },
      permissions: user.role.permissions,
      twoFactorEnabled: user.twoFactorEnabled,
      lastLoginAt: user.lastLoginAt,
    };
  }
}

function maskEmail(email: string) {
  const [u, d] = email.split('@');
  return `${(u ?? '').slice(0, 2)}…@${d ?? ''}`;
}
