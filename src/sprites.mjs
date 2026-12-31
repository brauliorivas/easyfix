// Creates the other computers. SpritesDriver uses real Fly.io Sprites. LocalDriver runs the same app as separate
// processes on this computer, for tests and for trying the app before a Sprites token is set.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import serviceScript from '../scripts/service.sh';
import { HttpError, id, sleep } from './util.mjs';

const q = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;
const DIR = '/home/sprite/easyfix';

export class SpritesDriver {
  kind = 'sprites';
  constructor({ token, bundle, api = 'https://api.sprites.dev/v1', version = '2026-12-01' }) { Object.assign(this, { token, bundle, api, version }); }

  async #call(method, p, body, { raw = false, timeout = 180_000, ok = [] } = {}) {
    for (let i = 0; ; i++) {
      const r = await fetch(this.api + p, {
        method, body: body === undefined ? undefined : raw ? body : JSON.stringify(body), signal: AbortSignal.timeout(timeout),
        headers: { authorization: `Bearer ${this.token}`, 'sprites-api-version': this.version, 'content-type': raw ? 'application/octet-stream' : 'application/json' },
      });
      if (r.ok || ok.includes(r.status)) return r;
      const text = (await r.text()).slice(0, 400);
      // These answers mean nothing was started, so trying again is safe.
      if (i < 5 && ([429, 503].includes(r.status) || /fork_source_busy/.test(text))) { await sleep(Math.min(Number(r.headers.get('retry-after')) * 1000 || 1500 * (i + 1), 15_000)); continue; }
      throw new HttpError(502, `Sprites answered ${r.status} to ${method} ${p.split('?')[0]}: ${text}`);
    }
  }

  /** Exec, checkpoint and fork answer with one JSON event per line, and can fail after HTTP 200. */
  async #events(p, body) {
    const text = await (await this.#call('POST', p, body, { timeout: 300_000 })).text();
    const events = text.split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return { type: 'info', data: l }; } });
    const err = events.find((e) => e.type === 'error');
    if (err) throw new HttpError(502, `Sprites failed on ${p}: ${JSON.stringify(err).slice(0, 300)}`);
    return events;
  }

  async #run(name, cmd) {
    const events = await this.#events(`/sprites/${name}/exec`, { argv: ['bash', '-lc', cmd], timeout_ms: 120_000, stream: false, max_output_bytes: 64_000 });
    const done = events.findLast((e) => e.type === 'exec');
    if (!done || Number(done.exit_status ?? 1) !== 0) throw new HttpError(502, `A setup command failed on ${name}: ${String(done?.stderr || done?.stdout || 'no result').slice(-300)}`);
    return String(done.stdout ?? '');
  }

  async #write(name, file, data) {
    const tmp = `/tmp/easyfix-${id()}`;
    await this.#call('PUT', `/sprites/${name}/fs/write?path=${encodeURIComponent(tmp)}&mode=0644`, data, { raw: true });
    await this.#run(name, `umask 077; mkdir -p ${q(path.posix.dirname(file))} && cat ${tmp} > ${q(file)}; c=$?; rm -f ${tmp} 2>/dev/null || sudo -n rm -f ${tmp}; exit $c`);
  }

  async #install(name, files) {
    await this.#write(name, `${DIR}/easyfix.mjs`, fs.readFileSync(this.bundle));
    for (const [file, data] of Object.entries(files)) await this.#write(name, `${DIR}/data/${file}`, data);
    await this.#write(name, `${DIR}/service.sh`, serviceScript);
    await this.#run(name, `bash ${DIR}/service.sh`);
    const info = await (await this.#call('PUT', `/sprites/${name}`, { url_settings: { auth: 'public' } })).json();
    const url = info.url ?? (await (await this.#call('GET', `/sprites/${name}`)).json()).url;
    if (!url) throw new HttpError(502, `Sprites didn't give ${name} an address.`);
    await healthy(url);
    return url;
  }

  async create(name, files) {
    await this.#call('POST', '/sprites', { name, wait_for_capacity: true, url_settings: { auth: 'public' } }, { ok: [409] }); // 409: a retry after the Sprite was already made.
    return this.#install(name, files);
  }
  async fork(source, checkpoint, name, files) {
    await this.#events(`/sprites/${source}/fork`, { id: checkpoint, new_sprite_name: name });
    return this.#install(name, files);
  }
  async update(name, files) { return this.#install(name, files); }
  async checkpoint(name, comment) {
    const events = await this.#events(`/sprites/${name}/checkpoint`, { comment });
    const done = events.find((e) => e.type === 'complete');
    const cp = done?.id ?? done?.checkpoint_id ?? /\b(v\d+)\b/.exec(String(done?.data ?? ''))?.[1];
    if (cp) return cp;
    const all = await (await this.#call('GET', `/sprites/${name}/checkpoints`)).json();
    const newest = all.filter((c) => /^v\d+$/.test(c.id)).sort((a, b) => b.id.slice(1) - a.id.slice(1))[0];
    if (!newest) throw new HttpError(502, `No checkpoint of ${name} is listed.`);
    return newest.id;
  }
}

export class LocalDriver {
  kind = 'local'; ports = new Map(); #children = [];
  constructor({ root, bundle }) { this.root = root; this.bundle = bundle; process.on('exit', () => this.stop()); }
  stop() { for (const c of this.#children) c.kill(); }

  async #start(name, files) {
    const dir = path.join(this.root, name);
    for (const [file, data] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), data, { mode: 0o600 });
    }
    if (!this.ports.has(name)) {
      const port = await freePort();
      this.#children.push(spawn(process.execPath, [this.bundle, dir], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: ['ignore', 'inherit', 'inherit'] }));
      this.ports.set(name, port);
    }
    await healthy(`http://127.0.0.1:${this.ports.get(name)}`);
    return `/on/${name}`; // The main app passes these paths on to the right process.
  }
  /** Copies stop when the main app stops, so one is started again when somebody opens it. */
  async port(name) {
    if (!this.ports.has(name) && fs.existsSync(path.join(this.root, name, 'config.json'))) await this.#start(name, {});
    return this.ports.get(name);
  }
  create(name, files) { return this.#start(name, files); }
  update(name, files) { return this.#start(name, files); }
  async fork(source, checkpoint, name, files) {
    fs.cpSync(path.join(this.root, '.checkpoints', source, checkpoint), path.join(this.root, name), { recursive: true });
    return this.#start(name, files);
  }
  async checkpoint(name) {
    const cp = `v${Date.now()}`;
    fs.cpSync(path.join(this.root, name), path.join(this.root, '.checkpoints', name, cp), { recursive: true });
    return cp;
  }
}

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function healthy(url) {
  let last;
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) }); if (r.ok) return; last = r.status; } catch (e) { last = e.message; }
    await sleep(500);
  }
  throw new HttpError(504, `${url} didn't start: ${last}`);
}

export const files = (config, extra = {}) => ({ 'config.json': JSON.stringify(config, null, 2), ...extra });
