import { Injectable, Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { env } from '../config/env.js';

@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');

  get configured() {
    return Boolean(env().SMTP_HOST);
  }

  /** Sends an email through SMTP. Returns false (and logs) when SMTP is not configured. */
  async send(to: string, subject: string, text: string): Promise<boolean> {
    if (!this.configured) {
      if (env().NODE_ENV !== 'production') {
        this.logger.warn(`SMTP not configured. Development copy of email to ${to} — ${subject}\n${text}`);
      } else {
        this.logger.error(`SMTP not configured; email "${subject}" to ${to} was not sent.`);
      }
      return false;
    }
    const transport = nodemailer.createTransport({
      host: env().SMTP_HOST,
      port: env().SMTP_PORT,
      secure: env().SMTP_PORT === 465,
      auth: env().SMTP_USER ? { user: env().SMTP_USER, pass: env().SMTP_PASSWORD } : undefined,
    });
    await transport.sendMail({ from: env().SMTP_FROM, to, subject, text });
    return true;
  }
}
