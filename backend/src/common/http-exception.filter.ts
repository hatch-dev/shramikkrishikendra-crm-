import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Prisma } from '../generated/prisma/client.js';

/** Consistent JSON error shape: { statusCode, message, errors?, code? }. Never leaks stack traces. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const req = ctx.getRequest<FastifyRequest>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: Record<string, unknown> = { message: 'Something went wrong. Nothing was changed. Try again in a moment.' };

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      body = typeof res === 'string' ? { message: res } : { ...(res as Record<string, unknown>) };
      if (Array.isArray(body.message)) body.message = (body.message as string[]).join('; ');
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        status = HttpStatus.CONFLICT;
        body = { message: 'A record with these details already exists.', code: 'UNIQUE_VIOLATION' };
      } else if (exception.code === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        body = { message: 'Record not found.' };
      } else {
        this.logger.error(`${req.method} ${req.url} prisma ${exception.code}: ${exception.message}`);
      }
    } else {
      const err = exception as Error;
      this.logger.error(`${req.method} ${req.url} failed: ${err?.message}`, err?.stack);
    }
    delete body.statusCode;
    delete body.error;
    void reply.status(status).send({ statusCode: status, ...body });
  }
}
