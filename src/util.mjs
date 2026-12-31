import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const id = (n = 8) => crypto.randomBytes(n).toString('hex').slice(0, n);
export const secret = () => crypto.randomBytes(24).toString('base64url');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28).replace(/-+$/, '') || 'item';

export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}
/** Write then rename, so a Sprite that stops mid-write never leaves half a file. */
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${id()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
export function sameSecret(a, b) {
  const h = (x) => crypto.createHash('sha256').update(String(x ?? '')).digest();
  return Boolean(a && b) && crypto.timingSafeEqual(h(a), h(b));
}
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
