/**
 * Creates the Super administrator role (all permissions) and the first Super administrator from
 * BOOTSTRAP_ADMIN_* environment variables. Safe to run repeatedly: an existing user is never
 * overwritten (pass --reset-password to deliberately set the password from the environment).
 */
import 'reflect-metadata';
import argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { env } from '../config/env.js';
import { ALL_PERMISSIONS, SUPER_ADMIN_ROLE } from '../common/permissions.js';
import { ARGON2_OPTIONS } from '../modules/auth/auth.service.js';

async function main() {
  const e = env();
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: e.DATABASE_URL }) });
  try {
    const role = await prisma.role.upsert({
      where: { key: SUPER_ADMIN_ROLE.key },
      create: { key: SUPER_ADMIN_ROLE.key, name: SUPER_ADMIN_ROLE.name, permissions: ALL_PERMISSIONS, editable: false },
      update: { name: SUPER_ADMIN_ROLE.name, permissions: ALL_PERMISSIONS, editable: false },
    });
    console.log(`Role ready: ${role.name} (${role.permissions.length} permissions)`);

    const email = e.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
    const password = e.BOOTSTRAP_ADMIN_PASSWORD;
    if (!email || !password) {
      console.log('BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD not set: no admin user created.');
      return;
    }
    if (password.length < 12) throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters.');
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      if (process.argv.includes('--reset-password')) {
        await prisma.user.update({ where: { id: existing.id }, data: { passwordHash: await argon2.hash(password, ARGON2_OPTIONS), failedLoginCount: 0, lockedUntil: null, passwordChangedAt: new Date() } });
        await prisma.session.updateMany({ where: { userId: existing.id, revokedAt: null }, data: { revokedAt: new Date(), revokedReason: 'password_reset_by_seed' } });
        console.log(`Password reset for ${email}; all sessions signed out.`);
      } else {
        console.log(`Super administrator ${email} already exists; left unchanged.`);
      }
      return;
    }
    await prisma.user.create({
      data: { email, name: e.BOOTSTRAP_ADMIN_NAME || 'Super Administrator', passwordHash: await argon2.hash(password, ARGON2_OPTIONS), roleId: role.id, status: 'ACTIVE' },
    });
    await prisma.auditLog.create({ data: { action: 'User created', module: 'Users', recordType: 'User', recordLabel: email, userName: 'System (bootstrap seed)', details: 'Initial Super administrator' } });
    console.log(`Super administrator created: ${email}. Change the password after first sign-in.`);
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
