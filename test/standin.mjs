// Stands in for Fly.io's gateway, Deepgram, Claude, Box and Pinecone. It checks request shapes and gives scripted answers.
import http from 'node:http';
import fs from 'node:fs';
const mp3 = fs.readFileSync(new URL('./fixtures/voice.mp3', import.meta.url));
export const PLAN = { item: 'BLACK+DECKER BEPW1850 pressure washer', title: 'First-time setup', powered: true, steps: [
  { title: 'Connect the garden hose', say: 'Screw the garden hose onto the water inlet.', check: 'Is the hose tight?', part: 'water inlet', hazard: 'none' },
  { title: 'Plug it in', say: 'Plug the cord into a grounded outlet.', check: 'Are your hands and the plug dry?', part: 'plug', hazard: 'electric' }] };

export async function standin() {
  const s = { heard: ['done'], turn: null, calls: [], records: new Map(), files: new Map(), folders: new Map(), failBox: false, claude: [] };
  const server = http.createServer(async (req, res) => {
    const parts = []; for await (const c of req) parts.push(c);
    const body = Buffer.concat(parts), url = new URL(req.url, 'http://x'), send = (c, j, t = 'application/json') => { res.writeHead(c, { 'content-type': t }); res.end(Buffer.isBuffer(j) ? j : JSON.stringify(j)); };
    const p = url.pathname; s.calls.push(`${req.method} ${p}`);
    const base = `http://127.0.0.1:${server.address().port}`;
    if (p === '/list') return send(200, { connections: ['anthropic', 'deepgram', 'box', 'pinecone'].map((k) => ({ provider: k, gateway_base_url: `${base}/${k}` })) });
    if (p === '/deepgram/v1/listen') { s.audio = body; return send(200, { results: { channels: [{ alternatives: [{ transcript: s.heard.length > 1 ? s.heard.shift() : s.heard[0], confidence: 0.98 }] }] } }); }
    if (p === '/deepgram/v1/speak') { (s.spoken ??= []).push(JSON.parse(body).text); return send(200, mp3, 'audio/mpeg'); }
    if (p === '/anthropic/v1/messages') {
      const r = JSON.parse(body); s.claude.push(r);
      const msg = (content) => send(200, { id: 'msg_1', type: 'message', role: 'assistant', model: r.model, content, stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
      if (r.tools) return msg([{ type: 'text', text: 'Manual notes.', citations: [{ type: 'web_search_result_location', url: 'https://example.com/manual', title: 'Owner’s manual', cited_text: 'x', encrypted_index: 'x' }] }]);
      const props = Object.keys(r.output_config.format.schema.properties);
      const out = props.includes('steps') ? PLAN
        : props.includes('intent') ? s.turn ?? { intent: 'stuck', say: 'It is on the back.', ask_photo: true, lesson: { kind: 'mistake', text: 'The inlet has a cap that must come off first.' } }
        : props.includes('part_visible') ? s.photo ?? { part_visible: true, label: 'Water inlet', box: { x1: 500, y1: 300, x2: 700, y2: 450 }, step_status: 'not_done', say: 'The inlet is in the middle.', lesson: null }
        : { readable: true, item: 'BLACK+DECKER BEPW1850 pressure washer', model: 'BEPW1850' };
      return msg([{ type: 'text', text: JSON.stringify(out) }]);
    }
    if (p.startsWith('/box/')) {
      if (s.failBox) return send(500, { message: 'down' });
      if (p === '/box/2.0/folders') { const { name, parent } = JSON.parse(body), k = `${parent.id}/${name}`; if (s.folders.has(k)) return send(409, { context_info: { conflicts: [{ id: s.folders.get(k) }] } }); s.folders.set(k, String(s.folders.size + 1)); return send(201, { id: s.folders.get(k) }); }
      const f = await new Response(body, { headers: { 'content-type': req.headers['content-type'] } }).formData();
      const a = JSON.parse(f.get('attributes')), k = `${a.parent?.id}/${a.name}`;
      if (a.parent && s.files.has(k)) return send(409, { context_info: { conflicts: { id: k.replace('/', '~') } } });
      s.files.set(a.parent ? k : decodeURIComponent(p.split('/')[4]).replace('~', '/'), Buffer.from(await f.get('file').arrayBuffer()).toString('latin1'));
      return send(201, { entries: [{ id: 'f' }] });
    }
    if (p === '/pinecone/indexes/easyfix') return s.index ? send(200, { status: { ready: true } }) : send(404, {});
    if (p === '/pinecone/indexes/create-for-model') { s.index = true; return send(201, {}); }
    if (p.endsWith('/upsert')) { for (const l of body.toString().split('\n')) { const r = JSON.parse(l); s.records.set(r._id, r); } return send(201, {}); }
    if (p.endsWith('/search')) {
      if (!s.index) return send(404, {});
      const { query } = JSON.parse(body); s.query = query;
      return send(200, { result: { hits: [...s.records.values()].filter((r) => Object.entries(query.filter).every(([k, v]) => r[k] === v.$eq)).slice(0, query.top_k).map((r) => ({ _id: r._id, _score: 0.7, fields: r })) } });
    }
    send(404, {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { s, list: `http://127.0.0.1:${server.address().port}/list`, close: () => { server.closeAllConnections(); server.close(); } };
}
