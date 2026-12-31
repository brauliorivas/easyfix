import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { standin } from './standin.mjs';
export async function startApp() {
  const fake = await standin();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'easyfix-')), port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../dist/easyfix.mjs', import.meta.url)), dir], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', EASYFIX_CODE: 'test-code', EASYFIX_GATEWAY_LIST: fake.list, EASYFIX_SPRITES_TOKEN: '', NO_PROXY: '127.0.0.1' }, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; child.stderr.on('data', (d) => { err += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const call = async (root, key, p, body, type = 'application/json') => { const r = await fetch(`${root}/api/${p}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-easyfix-key': key, 'content-type': type }, body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const job = async (body) => {
    const { jobId } = await call(base, 'test-code', 'start', body);
    for (let i = 0; i < 100; i++) { const j = await call(base, 'test-code', `job?id=${jobId}`); if (j.status === 'ready') { const [p, key] = j.url.split('/#key='); const root = base + p; return { root, key, url: base + j.url, api: (...a) => call(root, key, ...a) }; } if (j.status === 'failed') throw new Error(j.error); await new Promise((r) => setTimeout(r, 100)); }
  };
  const ready = async (m) => { for (let i = 0; i < 100; i++) { const s = await m.api('state'); if (s.phase !== 'planning' || s.error) return s; await new Promise((r) => setTimeout(r, 50)); } };
  return { ...fake, base, dir, job, ready, main: (...a) => call(base, 'test-code', ...a), call, stop: () => { child.kill(); fake.close(); }, errors: () => err };
}
export const photo = () => fs.readFileSync(new URL('./fixtures/photo.jpg', import.meta.url)).toString('base64');
