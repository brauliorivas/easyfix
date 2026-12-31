import test from 'node:test'; import assert from 'node:assert/strict';
import { newJob, hear, isDanger, shareable } from '../src/flow.mjs';
import { cleanBox } from '../src/brain.mjs';
import { PLAN } from './standin.mjs';
const none = () => { throw new Error('the model was asked'); };
const start = () => newJob({ mode: 'setup', item: 'x', plan: structuredClone(PLAN) });

test('a powered item starts with a power check, and a risky step needs a yes', async () => {
  const j = start();
  assert.equal(j.plan.steps[0].title, 'Make it safe');
  await hear(j, 'Done.', none); assert.equal(j.phase, 'confirm'); assert.equal(j.step, 0);
  await hear(j, 'no, wait', none); assert.equal(j.phase, 'guiding'); assert.equal(j.step, 0);
  await hear(j, "I'm done", none); await hear(j, 'Yes, it is.', none); assert.equal(j.step, 1);
  await hear(j, 'next step', none); assert.equal(j.step, 2);
});
test('the model saying "done" cannot skip a safety check', async () => {
  const j = start();
  const model = async () => ({ intent: 'done', say: '', ask_photo: false, lesson: null });
  await hear(j, 'I think that is sorted', model); await hear(j, 'mm I think so', model);
  assert.equal(j.step, 0); assert.equal(j.phase, 'confirm');
});
test('danger stops the job until the person says it is safe', async () => {
  const j = start();
  assert.match((await hear(j, "there's smoke coming out", none)).say, /cut the power/);
  await hear(j, 'done', none); assert.equal(j.phase, 'halted');
  await hear(j, "it's not safe", none); assert.equal(j.phase, 'halted');
  await hear(j, 'okay, it is safe now', none); assert.equal(j.phase, 'guiding'); assert.equal(j.step, 0);
  for (const t of ['I got a shock', 'it smells like burning', 'I see sparks']) assert.ok(isDanger(t), t);
  for (const t of ['there is no smoke', 'the spark plug cap', 'the red button']) assert.ok(!isDanger(t), t);
});
test('talk meant for someone else gets silence', async () => {
  const j = start(); const n = j.log.length;
  assert.equal((await hear(j, 'honey, pass the towel', async () => ({ intent: 'not_for_me' }))).say, null); assert.equal(j.log.length, n);
});
test('only steps and lessons are shareable', async () => {
  const j = start(); j.problem = 'PRIVATE';
  await hear(j, 'where is it, my name is PRIVATE', async () => ({ intent: 'stuck', say: 'Look behind.', ask_photo: true, lesson: { kind: 'tip', text: 'Look behind.' } }));
  const s = JSON.stringify(shareable(j)); assert.doesNotMatch(s, /PRIVATE/); assert.match(s, /Look behind/);
});
test('circles that cannot be right are not drawn', () => {
  const p = { width: 1000, height: 800 };
  assert.deepEqual(cleanBox({ x1: 10, y1: 10, x2: 60, y2: 60 }, p), { x1: 10, y1: 10, x2: 60, y2: 60 });
  for (const b of [null, { x1: 900, y1: 10, x2: 1300, y2: 60 }, { x1: 60, y1: 10, x2: 10, y2: 60 }, { x1: 0, y1: 0, x2: 1000, y2: 800 }]) assert.equal(cleanBox(b, p), null);
});
