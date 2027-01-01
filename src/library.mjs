// The shared library: Box keeps the files, Pinecone finds them. Both use the same guide ID.
import { INDEX, MIN_SCORE } from './config.mjs';
import { HttpError, sleep } from './util.mjs';

// Everything Easyfix saves in Box is inside this one folder. In Pinecone it has its own index.
const BOX_FOLDER = 'easyfix';
const PINE = { 'x-pinecone-api-version': '2025-04' };

export class Library {
  constructor(gateway, namespace = 'library') { this.gw = gateway; this.ns = namespace; }

  async ensureIndex() {
    const r = await this.gw.request('pinecone', 'GET', `/indexes/${INDEX}`, { headers: PINE, ok: [404] });
    if (r.status !== 404) return;
    await this.gw.request('pinecone', 'POST', '/indexes/create-for-model', {
      headers: PINE, ok: [409],
      body: { name: INDEX, cloud: 'aws', region: 'us-east-1', embed: { model: 'llama-text-embed-v2', field_map: { text: 'text' } } },
    });
    for (let i = 0; i < 30; i++) {
      const d = await (await this.gw.request('pinecone', 'GET', `/indexes/${INDEX}`, { headers: PINE })).json();
      if (d.status?.ready !== false) return;
      await sleep(1000);
    }
    throw new HttpError(503, 'The Pinecone index was created but is not ready yet.');
  }

  async #search(text, filter, top_k, fields) {
    const r = await this.gw.request('pinecone', 'POST', `/indexes/${INDEX}/records/namespaces/${this.ns}/search`, {
      headers: PINE, ok: [404], timeout: 4000, body: { query: { inputs: { text }, top_k, filter }, fields },
    });
    if (r.status === 404) return []; // Nothing has been shared yet.
    return ((await r.json()).result?.hits ?? [])
      // Only hides clearly unrelated guides. The person still confirms the match.
      .filter((h) => h._score >= MIN_SCORE).map((h) => ({ score: h._score, ...h.fields }));
  }

  /** Experts that may fit what the person described, in one mode or in both. */
  find(text, mode, top = 3) {
    return this.#search(text, { kind: { $eq: 'guide' }, ...(mode ? { mode: { $eq: mode } } : {}) }, top, ['guide_id', 'mode', 'item', 'title', 'lessons', 'jobs']);
  }
  /** Steps and lessons from any guide on the same item that fit what was just said. */
  async related(text, guideId) {
    if (!guideId) return [];
    return (await this.#search(text, { guide_id: { $eq: guideId }, kind: { $eq: 'lesson' } }, 3, ['text'])).map((h) => h.text);
  }

  async index(guideId, guide, jobs) {
    await this.ensureIndex();
    const lessons = guide.steps.flatMap((s, i) => s.lessons.map((l) => ({ ...l, step: i + 1, title: s.title })));
    const base = { guide_id: guideId, item: guide.item, mode: guide.mode, brand: guide.brand ?? '', device: guide.device ?? '', category: guide.category ?? '' };
    const records = [
      { _id: guideId, ...base, kind: 'guide', title: guide.title, lessons: lessons.length, jobs, text: `${guide.mode === 'repair' ? 'Repair' : 'Set up'} ${guide.item}: ${guide.title}. ${base.brand} ${base.device}, ${base.category}` },
      ...guide.steps.map((s, i) => ({ _id: `${guideId}-step-${i + 1}`, ...base, kind: 'step', step: i + 1, text: `${s.title}. ${s.say}` })),
      ...lessons.map((l, i) => ({ _id: `${guideId}-lesson-${i + 1}`, ...base, kind: 'lesson', step: l.step, text: `${l.kind} at "${l.title}": ${l.text}` })),
    ];
    for (let i = 0; i < records.length; i += 90) {
      await this.gw.request('pinecone', 'POST', `/indexes/${INDEX}/records/namespaces/${this.ns}/upsert`, {
        headers: { ...PINE, 'content-type': 'application/x-ndjson' }, body: records.slice(i, i + 90).map((r) => JSON.stringify(r)).join('\n'),
      });
    }
  }

  async #folder(parent, name) {
    const r = await this.gw.request('box', 'POST', '/2.0/folders', { body: { name, parent: { id: parent } }, ok: [409] });
    const j = await r.json();
    if (r.status !== 409) return j.id;
    const c = j.context_info?.conflicts;
    const found = (Array.isArray(c) ? c[0] : c)?.id;
    if (!found) throw new HttpError(502, `Box says the folder "${name}" exists but didn't say where.`);
    return found;
  }

  async #upload(folder, name, data) {
    const send = (path, attributes) => {
      const f = new FormData();
      f.append('attributes', JSON.stringify(attributes)); // Box needs this part first.
      f.append('file', new Blob([data]), name);
      return this.gw.request('box', 'POST', path, { body: f, ok: [409] });
    };
    let r = await send('/upload/files/content', { name, parent: { id: folder } });
    let j = await r.json();
    if (r.status === 409) {
      const c = j.context_info?.conflicts;
      r = await send(`/upload/files/${(Array.isArray(c) ? c[0] : c)?.id}/content`, { name });
      j = await r.json();
      if (r.status === 409) throw new HttpError(502, `Box refused a new version of ${name}.`);
    }
    return j.entries?.[0]?.id;
  }

  async store(guideId, guide, photos = [], manual = null) {
    const folder = await this.#folder(await this.#folder('0', BOX_FOLDER), guideId);
    await this.#upload(folder, 'guide.json', JSON.stringify(guide, null, 2));
    await this.#upload(folder, 'guide.md', asMarkdown(guide));
    for (const p of photos) await this.#upload(folder, `step-${p.step + 1}-${p.file}.jpg`, p.data);
    if (manual) await this.#upload(folder, 'manual.pdf', manual);
    return folder;
  }
}

export function asMarkdown(g) {
  return [`# ${g.title}`, '', `**Item:** ${g.item}  `, `**Type:** ${g.mode === 'repair' ? 'Repair' : 'Set up'}`, '',
    ...g.steps.flatMap((s, i) => [`## ${i + 1}. ${s.title}`, '', s.say, '', `Check: ${s.check}`, ...s.lessons.map((l) => `\n> **${l.kind === 'mistake' ? 'Watch out' : 'Tip'}:** ${l.text}`), '']),
    ...(g.sources?.length ? ['## Sources', '', ...g.sources.map((s) => `- ${s.title}${s.url ? `: ${s.url}` : ''}`)] : []), ''].join('\n');
}
