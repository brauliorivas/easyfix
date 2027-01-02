// One app, three roles, chosen by data/config.json:
//   main     the front page, the library and the maker of other Sprites
//   machine  one person's private copy, which guides the job
//   expert   a finished guide with nothing private in it, kept to be forked
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import page from '../public/index.html';
import css from '../public/style.css';
import client from '../public/app.client.js';
import { ACCESS_CODE, DATA, HOST, PORT, SPRITES_TOKEN, VERSION } from './config.mjs';
import { Gateway } from './gateway.mjs';
import { Brain } from './brain.mjs';
import { Library, asMarkdown } from './library.mjs';
import { SpritesDriver, LocalDriver, files } from './sprites.mjs';
import { doctor } from './doctor.mjs';
import * as flow from './flow.mjs';
import { HttpError, id, readJson, sameSecret, secret, slug, writeJson } from './util.mjs';

if (process.argv.includes('--doctor')) process.exit(await doctor());

const SELF = fileURLToPath(import.meta.url);
const at = (f) => path.join(DATA, f);

let config = readJson(at('config.json'));
if (!config) {
  config = { role: 'main', key: secret() };
  writeJson(at('config.json'), config);
  console.log(`Your access code is in ${at('config.json')}`);
}
if (config.role === 'main' && ACCESS_CODE) config.key = ACCESS_CODE;
const gateway = new Gateway(), brain = new Brain(gateway), library = new Library(gateway);

// ---------- shared by main and machine ----------
const clip = (body, type) => {
  if (body.length < 1000) throw new HttpError(400, 'That recording is empty.');
  return gateway.listen(body, /^audio\/[\w.+-]+/.exec(type ?? '')?.[0] ?? 'audio/wav');
};
function jpeg(b64) {
  const data = Buffer.from(String(b64 ?? ''), 'base64');
  if (data[0] !== 0xff || data[1] !== 0xd8) throw new HttpError(400, 'Send the photo as a JPEG.');
  for (let i = 2; i + 9 < data.length;) { // Read the size from the file itself, since the circle depends on it.
    if (data[i] !== 0xff) break;
    const m = data[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { data, height: data.readUInt16BE(i + 5), width: data.readUInt16BE(i + 7) };
    i += 2 + data.readUInt16BE(i + 2);
  }
  throw new HttpError(400, "That photo can't be read.");
}
const PHOTO_ID = /^[a-f0-9]{10}$/;
const json = (b) => { try { return JSON.parse(b.toString() || '{}'); } catch { throw new HttpError(400, 'Not valid JSON.'); } };

/** A marked photo somebody shared, kept as a file. */
const sharedPhoto = (folder) => async (_b, req) => {
  const f = new URL(req.url, 'http://x').searchParams.get('id');
  if (!PHOTO_ID.test(f) || !fs.existsSync(at(`${folder}/${f}.jpg`))) throw new HttpError(404, 'No such photo.');
  return { photo: fs.readFileSync(at(`${folder}/${f}.jpg`)).toString('base64') };
};

const common = {
  'POST /api/listen': async (b, req) => clip(b, req.headers['content-type']),
  'POST /api/speak': async (b) => {
    const text = String(json(b).text ?? '').trim().slice(0, 600);
    if (!text) throw new HttpError(400, 'There is nothing to say.');
    return { audio: (await gateway.speak(text)).toString('base64') };
  },
};

// ---------- main ----------
function mainRoutes() {
  const driver = SPRITES_TOKEN ? new SpritesDriver({ token: SPRITES_TOKEN, bundle: SELF }) : new LocalDriver({ root: at('local'), bundle: SELF });
  // Experts kept inside this Sprite can't be forked as Sprites, so each way of running has its own list.
  const lists = { guides: `guides-${driver.kind}.json`, jobs: `jobs-${driver.kind}.json` };
  const guides = readJson(at(lists.guides), {}), jobs = readJson(at(lists.jobs), {});
  const save = () => { writeJson(at(lists.guides), guides); writeJson(at(lists.jobs), jobs); };
  for (const j of Object.values(jobs)) if (j.status === 'starting') Object.assign(j, { status: 'failed', error: 'The app restarted while this was starting. Please try again.' });
  let publishing = Promise.resolve();

  async function start(jobId, { mode, item, problem, guideId, manual }, host) {
    const j = jobs[jobId], expert = guideId && guides[guideId];
    const name = `easyfix-m-${jobId}`;
    const cfg = { role: 'machine', name, jobId, key: j.key, main: host, start: { mode, item, problem, guideId: expert ? guideId : null } };
    const extra = manual ? { 'manual.pdf': manual } : {};
    try {
      j.url = expert ? await driver.fork(expert.sprite, expert.checkpoint, name, files(cfg)) : await driver.create(name, files(cfg, extra));
      j.status = 'ready';
    } catch (e) { console.error(e); j.status = 'failed'; j.error = e.message; }
    save();
  }

  const shelfOf = ({ brand, device, category }) => ({ brand, device, category });
  // Guides shared before the library had shelves get theirs once.
  (async () => {
    for (const g of Object.values(guides)) if (!g.category) { Object.assign(g, await brain.shelf(g)); save(); }
  })().catch((e) => console.error(e));

  async function publish(j, guide, photos, manual) {
    const known = guides[j.guideId ?? j.newGuideId];
    if (!guide.category) Object.assign(guide, known?.category ? shelfOf(known) : await brain.shelf(guide));
    // Kept on the job, so sharing again after a failure continues the same guide.
    const guideId = known ? (j.guideId ?? j.newGuideId) : (j.newGuideId ??= `${slug(guide.item)}-${id(5)}`);
    save();
    const g = known ?? { sprite: `easyfix-x-${guideId}`, jobs: 0 };
    const folder = await library.store(guideId, guide, photos, manual);
    const f = files({ role: 'expert', name: g.sprite, guideId }, {
      'guide.json': JSON.stringify(guide, null, 2), ...Object.fromEntries(photos.map((p) => [`shared/${p.file}.jpg`, p.data])),
    });
    // Built from the shared guide alone, never from the person's copy, so nothing private can come along.
    const url = g.url ? await driver.update(g.sprite, f) : await driver.create(g.sprite, f);
    const checkpoint = await driver.checkpoint(g.sprite, `${guide.title} after ${g.jobs + 1} job(s)`);
    writeJson(at(`library/${guideId}.json`), guide); // A copy here, so the library page doesn't have to wake the expert.
    for (const p of photos) fs.writeFileSync(at(`library/${p.file}.jpg`), p.data, { mode: 0o600 });
    guides[guideId] = { ...g, url, checkpoint, jobs: g.jobs + 1, item: guide.item, title: guide.title, mode: guide.mode, ...shelfOf(guide), folder, at: new Date().toISOString() };
    save();
    await library.index(guideId, guide, g.jobs + 1);
    return { guideId, url, folder: `https://app.box.com/folder/${folder}` };
  }

  async function guideOf(guideId) {
    const g = guides[guideId], file = at(`library/${guideId}.json`);
    if (!g) throw new HttpError(404, "That guide isn't here any more.");
    if (!fs.existsSync(file)) { // Shared before the library page existed, so it is only on its own Sprite.
      const r = await fetch(`${driver.kind === 'local' ? `http://127.0.0.1:${PORT}` : ''}${g.url}/api/state`, { signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new HttpError(502, "That expert isn't answering.");
      writeJson(file, (await r.json()).guide);
    }
    return readJson(file);
  }
  const card = async ([guideId, g]) => {
    const steps = (await guideOf(guideId).catch((e) => { console.error(e); return null; }))?.steps ?? [];
    return { guideId, item: g.item, title: g.title, mode: g.mode, ...shelfOf(g), jobs: g.jobs, at: g.at, steps: steps.length,
      lessons: steps.reduce((n, x) => n + (x.lessons?.length ?? 0), 0), cover: steps.flatMap((x) => x.photos ?? []).at(-1)?.file ?? null };
  };

  return {
    driver,
    routes: {
      ...common,
      'GET /api/state': async () => ({ role: 'main', version: VERSION, driver: driver.kind, guides: Object.keys(guides).length }),
      'POST /api/ask': async (b) => { const { text, before } = json(b); return brain.ask(String(text ?? '').slice(0, 1000), before); },
      'POST /api/library': async (b) => {
        const q = String(json(b).q ?? '').trim().slice(0, 300), all = Object.entries(guides).sort(([, x], [, y]) => String(y.at ?? '').localeCompare(String(x.at ?? '')));
        if (!q || !all.length) return { guides: await Promise.all(all.slice(0, 200).map(card)) };
        const words = q.toLowerCase().split(/\s+/);
        const named = all.filter(([, g]) => words.every((w) => `${g.item} ${g.title} ${g.brand} ${g.device} ${g.category}`.toLowerCase().includes(w))).map(([k]) => k);
        // Pinecone also finds guides that mean the same in other words.
        let meant = [], searchError;
        try { meant = (await library.find(q, null, 40)).map((h) => h.guide_id).filter((k) => guides[k]); } catch (e) { console.error(e); searchError = e.message; }
        return { guides: await Promise.all([...new Set([...named, ...meant])].map((k) => card([k, guides[k]]))), searchError };
      },
      'GET /api/guide': async (_b, req) => { const k = new URL(req.url, 'http://x').searchParams.get('id'); return { guideId: k, jobs: guides[k]?.jobs, guide: await guideOf(k) }; },
      'GET /api/shared-photo': sharedPhoto('library'),
      'GET /api/check': async () => ({ driver: driver.kind, connectors: Object.keys(await gateway.connectors(true)) }),
      'POST /api/label': async (b) => { const { photo, item, goal } = json(b); return brain.label(jpeg(photo), { item, goal }); },
      'POST /api/find': async (b) => {
        const { item, problem = '', mode } = json(b);
        if (!Object.keys(guides).length) return { guides: [] };
        const hits = await library.find(`${mode === 'repair' ? 'Repair' : 'Set up'} ${item} ${problem}`, null);
        return { guides: hits.filter((h) => guides[h.guide_id]).map((h) => ({ guideId: h.guide_id, mode: h.mode, item: h.item, title: h.title, lessons: h.lessons, jobs: h.jobs })) };
      },
      'POST /api/start': async (b, req) => {
        const r = json(b);
        const item = String(r.item ?? '').trim().slice(0, 200);
        if (!item) throw new HttpError(400, 'Say or type what you have first.');
        if (r.guideId && !guides[r.guideId]) throw new HttpError(404, "That expert isn't here any more.");
        const manual = r.manual ? Buffer.from(r.manual, 'base64') : null;
        if (manual && manual.subarray(0, 5).toString() !== '%PDF-') throw new HttpError(400, 'The manual has to be a PDF.');
        const jobId = id(10);
        jobs[jobId] = { status: 'starting', key: secret(), guideId: r.guideId ?? null, at: new Date().toISOString() };
        save();
        const host = `${driver.kind === 'local' ? 'http' : 'https'}://${driver.kind === 'local' ? `127.0.0.1:${PORT}` : req.headers.host}`;
        start(jobId, { mode: r.mode === 'repair' ? 'repair' : 'setup', item, problem: String(r.problem ?? '').slice(0, 500), guideId: r.guideId, manual }, host);
        return { jobId };
      },
      'GET /api/job': async (_b, req) => {
        const j = jobs[new URL(req.url, 'http://x').searchParams.get('id')];
        if (!j) throw new HttpError(404, 'No such job.');
        return j.status === 'ready' ? { status: 'ready', url: `${j.url}/#key=${j.key}` } : { status: j.status, error: j.error };
      },
    },
    // Called by a machine Sprite with its own key, after the person tapped Share.
    open: {
      'POST /api/publish': async (b, req) => {
        const r = json(b), j = jobs[r.jobId];
        if (!j || !sameSecret(req.headers['x-easyfix-key'], j.key)) throw new HttpError(403, 'Unknown job.');
        const photos = (r.photos ?? []).map((p) => {
          if (!PHOTO_ID.test(p.file)) throw new HttpError(400, 'Bad photo name.');
          return { file: p.file, step: Number(p.step) || 0, data: jpeg(p.data).data };
        });
        const done = publishing.then(() => publish(j, r.guide, photos, r.manual ? Buffer.from(r.manual, 'base64') : null));
        publishing = done.catch(() => {});
        return done;
      },
    },
  };
}

// ---------- machine ----------
function machineRoutes() {
  let job = readJson(at('job.json'));
  if (!job || job.jobId !== config.jobId) {
    // guide.json is only here when this Sprite was forked from an expert.
    const known = config.start.guideId ? readJson(at('guide.json')) : null;
    job = { jobId: config.jobId, ...flow.newJob({ ...config.start, plan: known }) };
  }
  const save = () => writeJson(at('job.json'), job);
  save();
  let queue = Promise.resolve();
  const oneAtATime = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };

  let planning = null;
  const plan = () => planning ??= (async () => {
    job.error = null;
    try {
      flow.begin(job, await brain.plan(job, fs.existsSync(at('manual.pdf')) ? fs.readFileSync(at('manual.pdf')) : null));
    } catch (e) { console.error(e); job.error = e.message; }
    save(); planning = null;
  })();
  if (job.phase === 'planning') plan();

  const view = () => ({
    role: 'machine', version: VERSION, home: /^http:/.test(config.main) ? '/' : config.main, mode: job.mode, item: job.plan?.item ?? job.item, phase: job.phase, error: job.error, step: job.step, fromExpert: Boolean(job.guideId),
    plan: job.plan && { title: job.plan.title, basis: job.plan.basis, sources: job.plan.sources, steps: job.plan.steps.map(({ title, say, check, hazard, lessons, photos }) => ({ title, say, check, hazard, lessons, photos })) },
    photos: job.photos, hasManual: fs.existsSync(at('manual.pdf')), shared: job.shared,
  });
  const voiced = async (say, extra = {}) => {
    let audio = null, voiceError;
    if (say) try { audio = (await gateway.speak(say)).toString('base64'); } catch (e) { console.error(e); voiceError = e.message; }
    return { ...extra, say, audio, voiceError, state: view() };
  };
  /** Looks at a photo for the part this is about, and remembers what it found. */
  const look = async (photo, lookFor) => {
    const image = jpeg(fs.readFileSync(at(`photos/${photo.id}.jpg`)).toString('base64'));
    const r = await brain.photo(job, image, lookFor);
    if (lookFor && !r.found) return { say: flow.askToSee(job), extra: { askPhoto: true } };
    const say = flow.seen(job, r, Boolean(lookFor));
    Object.assign(photo, { box: r.box, label: r.box ? r.label : '', step: job.step });
    return { say, extra: { photoId: photo.id, box: r.box, label: r.label } };
  };
  const turn = (text, extra = {}) => oneAtATime(async () => {
    const r = await flow.hear(job, text, async (t) => brain.turn(job, t, await library.related(t, job.guideId).catch((e) => { console.error(e); return []; })));
    let { say } = r;
    if (r.lookFor) { const seen = await look(job.photos.at(-1), r.lookFor); say = seen.say; Object.assign(extra, seen.extra); }
    if (r.goal) { say = flow.restart(job, r.goal, await brain.plan({ ...job, problem: r.goal }, null, { quick: true })); extra.newGuide = true; }
    save();
    return voiced(say, { askPhoto: r.askPhoto, ...extra, heard: text, unfinished: r.unfinished });
  });

  return {
    // The front page talks to this copy directly, so the person stays on one page with the sound and microphone on.
    friend: new URL(config.main).origin,
    routes: {
      ...common,
      'GET /api/state': async () => view(),
      'POST /api/retry': async () => { if (job.phase === 'planning') plan(); return view(); },
      'POST /api/hello': async () => voiced(flow.greeting(job)),
      'POST /api/turn': async (b, req) => {
        if (/json/.test(req.headers['content-type'] ?? '')) return turn(String(json(b).text ?? '').slice(0, 1000));
        const h = await clip(b, req.headers['content-type']);
        // Quiet noise often comes back as a stray word with low confidence.
        if (!h.text || h.confidence < 0.45) return { heard: '', say: null, state: view() };
        return turn(h.text, { confidence: h.confidence });
      },
      'POST /api/photo': async (b) => {
        const image = jpeg(json(b).photo);
        return oneAtATime(async () => {
          if (!['guiding', 'confirm'].includes(job.phase)) throw new HttpError(409, "I can't look at a photo right now.");
          const photo = { id: id(10) };
          fs.mkdirSync(at('photos'), { recursive: true });
          fs.writeFileSync(at(`photos/${photo.id}.jpg`), image.data, { mode: 0o600 });
          if (job.awaiting && job.phase === 'guiding') {
            // A check that fails to run never holds anyone up.
            const r = await brain.check(job, image).catch((e) => { console.error(e); return { result: 'unclear' }; });
            job.photos.push(Object.assign(photo, { box: r.box ?? null, label: r.box ? r.label : '', step: job.step }));
            const say = flow.checked(job, r);
            save();
            return voiced(say, r.result === 'fix' ? { photoId: photo.id, box: r.box, label: r.label } : {});
          }
          const { say, extra } = await look(photo);
          job.photos.push(photo);
          save();
          return voiced(say, extra);
        });
      },
      'GET /api/photo': async (_b, req) => {
        const p = job.photos.find((x) => x.id === new URL(req.url, 'http://x').searchParams.get('id'));
        if (!p) throw new HttpError(404, 'No such photo.');
        return { photo: fs.readFileSync(at(`photos/${p.id}.jpg`)).toString('base64') };
      },
      'GET /api/shared-photo': sharedPhoto('shared'), // It came with the expert this copy was forked from.
      'GET /api/preview': async () => { if (job.phase !== 'done') throw new HttpError(409, 'Finish the job first.'); return { markdown: asMarkdown(flow.shareable(job)) }; },
      'POST /api/share': async (b) => oneAtATime(async () => {
        if (job.phase !== 'done') throw new HttpError(409, 'Finish the job first.');
        if (job.shared) return { shared: job.shared };
        const asked = json(b);
        // The page draws the circle, so the picked photos come back from it already marked.
        const photos = (asked.photos ?? []).slice(0, 10).flatMap(({ id: pid, marked }) => {
          const p = job.photos.find((x) => x.id === pid);
          return p ? [{ file: p.id, step: p.step, label: p.label, data: jpeg(marked).data.toString('base64') }] : [];
        });
        const manual = asked.manual && fs.existsSync(at('manual.pdf')) ? fs.readFileSync(at('manual.pdf')).toString('base64') : undefined;
        const r = await fetch(`${config.main}/api/publish`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-easyfix-key': config.key },
          body: JSON.stringify({ jobId: job.jobId, guide: flow.shareable(job, photos), photos, manual }), signal: AbortSignal.timeout(280_000),
        });
        const out = await r.json();
        if (!r.ok) throw new HttpError(502, `Sharing failed: ${out.error}`);
        job.shared = out; save();
        return { shared: out };
      }),
    },
    open: {},
  };
}

// ---------- expert ----------
const expertRoutes = () => {
  return { routes: {}, open: { 'GET /api/state': async () => ({ role: 'expert', version: VERSION, guide: readJson(at('guide.json')) }), 'GET /api/shared-photo': sharedPhoto('shared') } };
};

const app = { main: mainRoutes, machine: machineRoutes, expert: expertRoutes }[config.role]();

const STATIC = { '/': ['text/html', page], '/style.css': ['text/css', css], '/app.js': ['text/javascript', client.replace('__VERSION__', VERSION)] };
const MAX = 34 * 1024 * 1024;

async function readBody(req) {
  const parts = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX) throw new HttpError(413, 'That file is too large.'); parts.push(c); }
  return Buffer.concat(parts);
}

const server = http.createServer(async (req, res) => {
  const cors = app.friend && req.headers.origin === app.friend ? { 'access-control-allow-origin': app.friend, 'access-control-allow-headers': 'content-type, x-easyfix-key', 'access-control-max-age': '600', vary: 'origin' } : {};
  const send = (status, type, body) => {
    res.writeHead(status, { ...cors, 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; connect-src 'self' https://*.sprites.app; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; script-src 'self' blob:; frame-ancestors 'none'" });
    res.end(body);
  };
  try {
    const { pathname } = new URL(req.url, 'http://x');
    const on = app.driver?.kind === 'local' && /^\/on\/([\w-]+)(\/.*)?$/.exec(req.url);
    if (on) {
      const port = await app.driver.port(on[1]);
      if (!port) return send(404, 'text/plain', 'This copy is no longer running.');
      if (!on[2]) { res.writeHead(302, { location: `${req.url}/` }); return res.end(); }
      const up = http.request({ host: '127.0.0.1', port, path: on[2], method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      up.on('error', () => (res.headersSent ? res.destroy() : send(502, 'text/plain', 'This copy is not answering.')));
      return req.pipe(up);
    }
    if (req.method === 'OPTIONS') return send(204, 'text/plain');
    if (pathname === '/health') return send(200, 'application/json', JSON.stringify({ ok: true, role: config.role }));
    if (req.method === 'GET' && STATIC[pathname]) return send(200, ...STATIC[pathname]);
    const route = `${req.method} ${pathname}`;
    const open = app.open[route];
    const handler = open ?? app.routes[route];
    if (!handler) throw new HttpError(404, 'Not found.');
    if (!open && !sameSecret(req.headers['x-easyfix-key'], config.key)) throw new HttpError(401, 'Enter the access code.');
    send(200, 'application/json', JSON.stringify(await handler(await readBody(req), req)));
  } catch (e) {
    if (!(e instanceof HttpError) || e.status >= 500) console.error(e);
    if (!res.headersSent) send(e.status ?? 500, 'application/json', JSON.stringify({ error: e instanceof HttpError ? e.message : 'Something went wrong here.' }));
  }
});
server.requestTimeout = 0;
server.listen(PORT, HOST, () => console.log(`Easyfix (${config.role}) on ${PORT}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { app.driver?.stop?.(); process.exit(0); });
