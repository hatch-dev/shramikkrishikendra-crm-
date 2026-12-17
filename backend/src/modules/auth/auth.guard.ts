import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { FastifyRequest } from 'fastify';
import { PrismaService } from '../../common/prisma.service.js';
import { IS_PUBLIC_KEY, PERMISSIONS_KEY } from '../../common/permissions.js';
import { clientIp, type Actor } from '../../common/actor.js';

interface AccessPayload {
  sub: string;
  sid: string;
  role: string;
}

/**
 * Global guard: verifies the Bearer access token, confirms the session is still live (so sign-out
 * and revocation take effect immediately) and enforces @RequirePermissions.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private lastTouch = new Map<string, number>();

  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const handlers = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, handlers)) return true;

    const req = ctx.switchToHttp().getRequest<FastifyRequest & { user?: Actor }>();
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new UnauthorizedException({ message: 'Sign in to continue.', code: 'NO_TOKEN' });

    let payload: AccessPayload;
    try {
      payload = await this.jwt.verifyAsync<AccessPayload>(token);
    } catch {
      throw new UnauthorizedException({ message: 'Your session expired.', code: 'TOKEN_EXPIRED' });
    }

    const session = await this.prisma.session.findUnique({
      where: { id: payload.sid },
      include: { user: { include: { role: true } } },
    });
    if (!session || session.revokedAt || session.expiresAt < new Date() || session.userId !== payload.sub) {
      throw new UnauthorizedException({ message: 'Your session ended. Sign in again.', code: 'SESSION_REVOKED' });
    }
    if (session.user.status !== 'ACTIVE') {
      throw new UnauthorizedException({ message: 'Your account is not active.', code: 'USER_INACTIVE' });
    }

    // Record activity at most once a minute per session (drives the inactivity timeout).
    const now = Date.now();
    if ((this.lastTouch.get(session.id) ?? 0) < now - 60000) {
      this.lastTouch.set(session.id, now);
      await this.prisma.session.update({ where: { id: session.id }, data: { lastUsedAt: new Date() } });
    }

    const user = session.user;
    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      roleKey: user.role.key,
      roleName: user.role.name,
      permissions: user.role.permissions,
      sessionId: session.id,
      ip: clientIp(req),
      userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300),
    };

    const required = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, handlers) ?? [];
    const missing = required.filter((p) => !user.role.permissions.includes(p));
    if (missing.length) {
      throw new ForbiddenException({ message: 'Your role does not allow this action.', code: 'FORBIDDEN', missing });
    }
    return true;
  }
}
