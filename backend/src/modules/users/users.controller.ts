import { Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../../common/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { PERMISSIONS, PROPOSED_ROLE_MATRIX, RequirePermissions } from '../../common/permissions.js';
import { CurrentUser, type Actor } from '../../common/actor.js';

/**
 * Users (M10). This release has a single Super administrator; the role model is permission-based
 * so Manager, Marketing executive and Sales executive can be added later without schema changes.
 */
@ApiTags('Users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.USERS_MANAGE)
  @ApiOperation({ summary: 'All users with role, 2FA status and last sign-in.' })
  async list() {
    const users = await this.prisma.user.findMany({ include: { role: true, _count: { select: { assignedCustomers: true } } }, orderBy: { createdAt: 'asc' } });
    return users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: { key: u.role.key, name: u.role.name },
      twoFactorEnabled: u.twoFactorEnabled,
      status: u.status,
      assignedCustomers: u._count.assignedCustomers,
      lastLoginAt: u.lastLoginAt,
      lockedUntil: u.lockedUntil && u.lockedUntil > new Date() ? u.lockedUntil : null,
    }));
  }

  @Get('roles')
  @RequirePermissions(PERMISSIONS.USERS_MANAGE)
  @ApiOperation({ summary: 'Active roles and the proposed matrix for future roles (needs client sign-off).' })
  async roles() {
    const roles = await this.prisma.role.findMany({ include: { _count: { select: { users: true } } } });
    return {
      active: roles.map((r) => ({ key: r.key, name: r.name, permissions: r.permissions, editable: r.editable, users: r._count.users })),
      proposedMatrix: PROPOSED_ROLE_MATRIX,
      note: 'Only the Super administrator role is enabled in this release. Other roles follow after client sign-off (open questions Q1–Q4).',
    };
  }

  @Get('sessions')
  @ApiOperation({ summary: 'Active sessions. Own sessions by default; Super administrators can pass userId.' })
  async sessions(@CurrentUser() actor: Actor, @Query('userId') userId?: string) {
    const target = userId ?? actor.id;
    if (target !== actor.id && !actor.permissions.includes(PERMISSIONS.USERS_MANAGE)) throw new ForbiddenException();
    const sessions = await this.prisma.session.findMany({
      where: { userId: target, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      include: { user: { select: { name: true, email: true } } },
    });
    return sessions.map((s) => ({
      id: s.id,
      userName: s.user.name,
      device: describeAgent(s.userAgent),
      userAgent: s.userAgent,
      ip: maskIp(s.ip),
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
      expiresAt: s.expiresAt,
      current: s.id === actor.sessionId,
    }));
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Sign out a session. Takes effect immediately.' })
  async revoke(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: Actor) {
    const s = await this.prisma.session.findUnique({ where: { id }, include: { user: true } });
    if (!s) throw new NotFoundException('Session not found');
    if (s.userId !== actor.id && !actor.permissions.includes(PERMISSIONS.USERS_MANAGE)) throw new ForbiddenException();
    if (!s.revokedAt) {
      await this.prisma.session.update({ where: { id }, data: { revokedAt: new Date(), revokedReason: 'revoked_by_user' } });
      await this.audit.log(actor, { action: 'Session revoked', module: 'Users', recordType: 'Session', recordId: id, recordLabel: s.user.email, details: describeAgent(s.userAgent) });
    }
  }
}

export function describeAgent(ua: string | null | undefined) {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : /PostmanRuntime|curl|node|undici/i.test(ua) ? 'API client' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

export function maskIp(ip: string | null | undefined) {
  if (!ip) return null;
  const p = ip.split('.');
  return p.length === 4 ? `${p[0]}.x.x.x` : ip.replace(/:[^:]*:[^:]*$/, ':x:x');
}
