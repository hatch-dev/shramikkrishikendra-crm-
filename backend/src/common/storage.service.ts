import { Injectable } from '@nestjs/common';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { env } from '../config/env.js';
import { hmacSha256Hex, randomToken, safeEqual } from './crypto.js';

/**
 * File storage for imports, error files and exports. Local disk in this release; the interface is
 * small so an S3-compatible bucket can replace it. Downloads use signed, expiring links.
 */
@Injectable()
export class StorageService {
  private root = resolve(env().STORAGE_DIR);

  private full(key: string) {
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new Error('Invalid storage key');
    return p;
  }

  newKey(folder: string, fileName: string) {
    const safe = fileName.replace(/[^\w.\-]+/g, '_').slice(-120);
    return join(folder, `${Date.now()}-${randomToken(6)}-${safe}`).replace(/\\/g, '/');
  }

  async put(key: string, data: Buffer | string) {
    const p = this.full(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
    return key;
  }

  async read(key: string) {
    return readFile(this.full(key));
  }

  stream(key: string) {
    return createReadStream(this.full(key));
  }

  async exists(key: string) {
    try {
      await stat(this.full(key));
      return true;
    } catch {
      return false;
    }
  }

  async remove(key: string) {
    await rm(this.full(key), { force: true });
  }

  /** Signed URL path valid until `expiresAt`. */
  signedPath(kind: 'export' | 'import-errors', id: string, expiresAt: Date) {
    const exp = Math.floor(expiresAt.getTime() / 1000);
    const sig = hmacSha256Hex(env().FILE_SIGNING_SECRET, `${kind}:${id}:${exp}`);
    return `/api/v1/files/${kind}/${id}?exp=${exp}&sig=${sig}`;
  }

  verifySignature(kind: string, id: string, exp: string, sig: string) {
    const e = Number(exp);
    if (!Number.isFinite(e) || e * 1000 < Date.now()) return false;
    const expected = hmacSha256Hex(env().FILE_SIGNING_SECRET, `${kind}:${id}:${e}`);
    return safeEqual(expected, sig ?? '');
  }
}
