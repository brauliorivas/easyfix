// Tries each connector for real, voice first. Run it inside a Sprite whose name starts with easyfix:
//   node dist/easyfix.mjs --doctor
// It writes one small file to Box and one record to Pinecone, and makes a few very small paid calls.
import { Gateway } from './gateway.mjs';
import { Brain } from './brain.mjs';
import { Library } from './library.mjs';
import { sleep } from './util.mjs';

export async function doctor() {
  const gw = new Gateway(), lib = new Library(gw, 'check');
  let failed = 0;
  const check = async (name, fn) => {
    const t = Date.now();
    try { console.log(`PASS  ${name}: ${await fn()} (${((Date.now() - t) / 1000).toFixed(1)} s)`); } catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message}`); }
  };
  await check('connectors', async () => { const k = Object.keys(await gw.connectors(true)); if (k.length < 4) throw new Error(`only found ${k.join(', ') || 'none'}`); return k.join(', '); });
  let voice;
  await check('Deepgram speaks', async () => { voice = await gw.speak('The garden hose is connected.'); return `${voice.length} bytes of audio`; });
  await check('Deepgram listens', async () => { const r = await gw.listen(voice, 'audio/mpeg'); if (!/garden hose/i.test(r.text)) throw new Error(`heard "${r.text}"`); return `heard "${r.text}"`; });
  const step = { title: 'Connect the hose', say: 'Screw the garden hose onto the inlet.', check: 'Is it tight?', part: 'inlet', hazard: 'none', lessons: [{ kind: 'tip', text: 'Hand-tight is enough.' }] };
  const guide = { mode: 'setup', item: 'connector check, not a real item', title: 'Connector check', unplug_first: false, basis: 'general', sources: [], steps: [step] };
  await check('Claude answers', async () => { const r = await new Brain(gw).turn({ mode: 'setup', plan: guide, step: 0, log: [] }, 'where does the hose go?'); if (!r.say) throw new Error('empty answer'); return `"${r.say}"`; });
  await check('Box stores', async () => `folder ${await lib.store('connector-check', guide)}`);
  await check('Pinecone finds', async () => {
    await lib.index('connector-check', guide, 0);
    for (let i = 0; i < 20; i++) { const hits = await lib.related('how tight should the hose be', 'connector-check'); if (hits.length) return `"${hits[0]}"`; await sleep(1500); }
    throw new Error('the record never showed up in search');
  });
  console.log(failed ? `${failed} check(s) failed.` : 'Everything works.');
  return failed ? 1 : 0;
}
