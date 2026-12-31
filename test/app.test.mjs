import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path';
import { startApp, photo } from './run.mjs';

test('one person finishes and shares, the next one forks what they learned', async (t) => {
  const a = await startApp(); t.after(a.stop);
  assert.equal((await a.call(a.base, 'wrong', 'state')).status, 401);
  assert.deepEqual((await a.main('find', { item: 'pressure washer', mode: 'setup' })).guides, []);
  const m = await a.job({ mode: 'setup', item: 'pressure washer' });
  assert.equal((await a.call(m.root, 'wrong', 'state')).status, 401);
  const s = await a.ready(m); assert.equal(s.phase, 'guiding', s.error); assert.equal(s.plan.basis, 'web');
  assert.match((await m.api('hello', {})).say, /Step 1 of 3/);
  a.s.heard = ['done'];
  const wav = Buffer.alloc(4000);
  const r = await m.api('turn', wav, 'audio/wav'); assert.equal(r.heard, 'done'); assert.ok(r.audio); assert.equal(r.state.phase, 'confirm');
  await m.api('turn', { text: 'yes' });
  const stuck = await m.api('turn', { text: "I can't find where the hose goes" }); assert.ok(stuck.askPhoto); assert.match(stuck.say, /camera/);
  const p = await m.api('photo', { photo: photo() }); assert.deepEqual([p.width, p.height, p.box.x1], [1200, 900, 500]);
  assert.equal((await m.api('share', {})).status, 409);
  await m.api('turn', { text: 'done' }); await m.api('turn', { text: 'done' });
  const end = await m.api('turn', { text: 'yes' }); assert.equal(end.state.phase, 'done');
  assert.match((await m.api('preview')).markdown, /cap that must come off/);

  a.s.failBox = true; assert.equal((await m.api('share', {})).status, 502); a.s.failBox = false;
  const shared = (await m.api('share', { photos: [p.state.photos[0].id] })).shared; assert.ok(shared.guideId);
  assert.ok([...a.s.files.keys()].some((k) => k.endsWith('.jpg')));
  assert.ok(a.s.records.get(shared.guideId)); assert.ok([...a.s.records.values()].some((x) => x.kind === 'lesson'));
  const expert = path.join(a.dir, 'local', `easyfix-x-${shared.guideId}`);
  assert.deepEqual(fs.readdirSync(expert).sort(), ['config.json', 'guide.json']);

  const [found] = (await a.main('find', { item: 'black and decker washer', mode: 'setup' })).guides; assert.equal(found.guideId, shared.guideId);
  const asked = a.s.claude.length;
  const second = await a.job({ mode: 'setup', item: 'washer', guideId: found.guideId });
  const s2 = await second.api('state'); assert.equal(s2.phase, 'guiding'); assert.ok(s2.fromExpert); assert.equal(s2.photos.length, 0);
  assert.equal(a.s.claude.length, asked, 'a fork should not need a new plan');
  assert.equal(s2.plan.steps.filter((x) => x.title === 'Make it safe').length, 1);
  await second.api('turn', { text: 'done' });
  assert.match((await second.api('turn', { text: 'yes' })).say, /someone before you had trouble here.*cap/i);
  assert.equal((await second.api('state')).plan.steps[1].lessons.length, 1);
  await second.api('turn', { text: 'done' }); await second.api('turn', { text: 'done' }); await second.api('turn', { text: 'yes' });
  assert.equal((await second.api('share', {})).shared.guideId, shared.guideId);
  assert.equal((await a.main('state')).guides[0].jobs, 2);
});
