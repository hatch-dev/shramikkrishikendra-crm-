import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

/** The signed-in user performing a request, attached by the JWT guard. */
export interface Actor {
  id: string;
  email: string;
  name: string;
  roleKey: string;
  roleName: string;
  permissions: string[];
  sessionId: string;
  ip?: string;
  userAgent?: string;
}

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): Actor => {
  const req = ctx.switchToHttp().getRequest<FastifyRequest & { user?: Actor }>();
  return req.user as Actor;
});

export function clientIp(req: FastifyRequest): string {
  return (req.ip ?? '').replace(/^::ffff:/, '');
}
