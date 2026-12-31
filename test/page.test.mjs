// The real page in Chrome, with a recording as the microphone.
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startApp } from './run.mjs';
const file = (f) => fileURLToPath(new URL(`./fixtures/${f}`, import.meta.url));
const exe = process.env.CHROME ?? '/usr/bin/google-chrome';

test('hands-free on a phone screen', { skip: !fs.existsSync(exe) && 'Chrome is not installed', timeout: 90_000 }, async (t) => {
  const a = await startApp();
  const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${file('mic.wav')}`] });
  t.after(async () => { await browser.close(); a.stop(); });
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['microphone'], bypassCSP: false })).newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const shot = (n) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${n}.png` });
  await page.goto(`${a.base}/#key=test-code`);
  await shot('1-front');
  await page.getByRole('button', { name: 'Set up' }).click();
  await page.getByLabel('What you have').fill('BLACK+DECKER pressure washer'); await shot('2-intake');
  await page.getByRole('button', { name: 'Find help' }).click();
  a.s.heard = ['done', 'yes', "I can't find the inlet", ''];
  await page.getByRole('button', { name: 'Start talking' }).click();
  await page.getByText('Is it switched off and disconnected from power?', { exact: true }).waitFor({ timeout: 30_000 }); await shot('3-confirm');
  await page.getByRole('heading', { name: 'Connect the garden hose' }).waitFor({ timeout: 30_000 });
  await page.getByText("You: I can't find the inlet").waitFor({ timeout: 30_000 });
  assert.equal(a.s.audio.subarray(0, 4).toString(), 'RIFF'); assert.equal(a.s.audio.readUInt32LE(24), 16000);
  await page.locator('#words', { hasText: 'Listening' }).waitFor();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Show a photo' }).click()]);
  await chooser.setFiles(file('photo.jpg'));
  await page.locator('figure figcaption', { hasText: 'Water inlet' }).waitFor({ timeout: 15_000 }); await shot('4-photo');
  // Yellow ring at the right edge of the circled part, and the part itself is untouched.
  const px = await page.evaluate(() => { const c = document.querySelector('canvas').getContext('2d'); return [c.getImageData(724, 375, 1, 1).data, c.getImageData(600, 375, 1, 1).data].map((d) => [...d]); });
  assert.ok(px[0][0] > 200 && px[0][1] > 180 && px[0][2] < 80, `ring: ${px[0]}`); assert.ok(px[1][0] > 200 && px[1][1] < 80, `part: ${px[1]}`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.getByText('All steps, or type instead').click();
  const type = async (s) => { await page.locator('#words', { hasText: 'Listening' }).waitFor(); if (!await page.locator('#typed').isVisible()) await page.getByText('All steps, or type instead').click(); await page.locator('#typed').fill(s); await page.getByRole('button', { name: 'Send' }).click(); };
  await type('done'); await page.getByRole('heading', { name: 'Plug it in' }).waitFor();
  await type('done'); await page.getByRole('button', { name: 'Yes' }).waitFor(); await page.locator('#words', { hasText: 'Listening' }).waitFor(); await page.getByRole('button', { name: 'Yes' }).click();
  await page.getByRole('button', { name: 'Share this guide' }).waitFor(); await shot('5-share');
  await page.getByRole('button', { name: 'Share this guide' }).click();
  await page.getByRole('heading', { name: 'Shared. Thank you.' }).waitFor({ timeout: 15_000 });
  assert.deepEqual(errors, []);
});
