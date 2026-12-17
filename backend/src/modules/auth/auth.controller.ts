import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AuthService, REFRESH_COOKIE, type IssuedTokens } from './auth.service.js';
import { Public } from '../../common/permissions.js';
import { ApiZodBody, ZodPipe } from '../../common/zod.js';
import { clientIp, CurrentUser, type Actor } from '../../common/actor.js';
import { env } from '../../config/env.js';
import { PrismaService } from '../../common/prisma.service.js';

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password').max(256),
  remember: z.boolean().optional().default(false),
});
const forgotSchema = z.object({ email: z.string().trim().email('Enter a valid email address') });
const resetSchema = z.object({ token: z.string().min(10), password: z.string().min(1).max(256) });
const changeSchema = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(1).max(256) });

const COOKIE_PATH = '/api/v1/auth';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  private client(req: FastifyRequest) {
    return { ip: clientIp(req), userAgent: String(req.headers['user-agent'] ?? '') };
  }

  private setCookie(reply: FastifyReply, t: IssuedTokens) {
    void reply.setCookie(REFRESH_COOKIE, t.refreshToken, {
      httpOnly: true,
      secure: env().COOKIE_SECURE,
      sameSite: 'strict',
      path: COOKIE_PATH,
      ...(t.persistent ? { expires: t.refreshExpiresAt } : {}),
    });
  }

  private clearCookie(reply: FastifyReply) {
    void reply.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH, httpOnly: true, secure: env().COOKIE_SECURE, sameSite: 'strict' });
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with email and password. Sets the refresh-token cookie and returns a short-lived access token.' })
  @ApiZodBody(loginSchema)
  async login(@Body(new ZodPipe(loginSchema)) body: z.infer<typeof loginSchema>, @Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const { tokens, user } = await this.auth.login(body.email, body.password, body.remember, this.client(req));
    this.setCookie(reply, tokens);
    return { accessToken: tokens.accessToken, expiresIn: tokens.expiresIn, user };
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rotate the refresh-token cookie and get a new access token.' })
  async refresh(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    try {
      const { tokens, user } = await this.auth.refresh(req.cookies[REFRESH_COOKIE], this.client(req));
      this.setCookie(reply, tokens);
      return { accessToken: tokens.accessToken, expiresIn: tokens.expiresIn, user };
    } catch (e) {
      this.clearCookie(reply);
      throw e;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  @ApiOperation({ summary: 'Sign out: revokes the current session and clears the cookie.' })
  async logout(@Req() req: FastifyRequest & { user?: Actor }, @Res({ passthrough: true }) reply: FastifyReply) {
    await this.auth.logout(req.cookies[REFRESH_COOKIE], req.user, this.client(req));
    this.clearCookie(reply);
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(202)
  @ApiOperation({ summary: 'Request a single-use, 30-minute password reset link. Always returns the same response.' })
  @ApiZodBody(forgotSchema)
  async forgot(@Body(new ZodPipe(forgotSchema)) body: z.infer<typeof forgotSchema>, @Req() req: FastifyRequest) {
    await this.auth.forgotPassword(body.email, this.client(req));
    return { message: 'If an account exists for that email, a reset link is on its way.' };
  }

  @Public()
  @Post('reset-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set a new password with a reset token. Signs out every session.' })
  @ApiZodBody(resetSchema)
  async reset(@Body(new ZodPipe(resetSchema)) body: z.infer<typeof resetSchema>, @Req() req: FastifyRequest) {
    await this.auth.resetPassword(body.token, body.password, this.client(req));
    return { message: 'Password updated. Sign in with your new password.' };
  }

  @ApiBearerAuth()
  @Get('me')
  @ApiOperation({ summary: 'The signed-in user, role and permissions.' })
  async me(@CurrentUser() actor: Actor) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: actor.id }, include: { role: true } });
    return { ...this.auth.publicUser(user), passwordChangedAt: user.passwordChangedAt, createdAt: user.createdAt };
  }

  @ApiBearerAuth()
  @Post('change-password')
  @HttpCode(200)
  @ApiZodBody(changeSchema)
  async change(@Body(new ZodPipe(changeSchema)) body: z.infer<typeof changeSchema>, @CurrentUser() actor: Actor) {
    await this.auth.changePassword(actor, body.currentPassword, body.newPassword);
    return { message: 'Password changed. Other sessions were signed out.' };
  }
}
