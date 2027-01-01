const $ = (s) => document.querySelector(s);
const main = $('#main'), dock = $('#dock');
/** Build elements. Text is always set as text, so nothing from a model or a guide can become markup. */
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (v != null && v !== false) (k in e && k !== 'list' ? (e[k] = v) : e.setAttribute(k, v));
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
}
const show = (...kids) => main.replaceChildren(...kids.flat().filter(Boolean));
const fail = (e) => h('p', { className: 'error', role: 'alert' }, e.message ?? String(e));

// ---------- key and requests ----------
const slot = `easyfix:${location.pathname}`;
const given = new URLSearchParams(location.hash.slice(1)).get('key');
if (given) { localStorage.setItem(slot, given); history.replaceState(null, '', location.pathname); }
let key = localStorage.getItem(slot) ?? '';

async function api(path, body, type) {
  const raw = body instanceof Blob;
  const r = await fetch(`api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-easyfix-key': key, ...(body === undefined ? {} : { 'content-type': raw ? type : 'application/json' }) },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  }).catch(() => { throw new Error("Can't reach Easyfix. Check your connection."); });
  const j = await r.json().catch(() => ({ error: `Easyfix answered ${r.status}.` }));
  if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
  return j;
}

// ---------- microphone: always on, one clip per pause ----------
let audio = null;
let speaker = null;
async function wakeAudio() {
  if (!audio) { audio = new AudioContext(); speaker = audio.createAnalyser(); speaker.fftSize = 512; speaker.connect(audio.destination); }
  if (audio.state !== 'running') await audio.resume();
  return audio;
}

class Ears {
  constructor({ onClip, onLevel, onStart }) { Object.assign(this, { onClip, onLevel, onStart }); this.muted = false; this.reset(); this.floor = 0.004; }
  reset() { this.pre = []; this.clip = null; this.loud = 0; this.quiet = 0; this.voiced = 0; }
  async open() {
    const ctx = await wakeAudio();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const code = `registerProcessor('ears',class extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(1024);this.n=0}process(i){const c=i[0][0];if(c)for(const s of c){this.b[this.n++]=s;if(this.n===1024){this.port.postMessage(this.b.slice());this.n=0}}return true}})`;
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(url); URL.revokeObjectURL(url);
    this.node = new AudioWorkletNode(ctx, 'ears', { numberOfOutputs: 1 });
    this.node.port.onmessage = (e) => this.hear(e.data, ctx.sampleRate);
    this.source = ctx.createMediaStreamSource(this.stream);
    this.source.connect(this.node).connect(ctx.destination); // Silent output; it keeps the node running on iPhone.
  }
  close() { this.stream?.getTracks().forEach((t) => t.stop()); this.source?.disconnect(); this.node?.disconnect(); }
  mute(on) { this.muted = on; if (on) this.reset(); }
  hear(frame, rate) {
    if (this.muted) return;
    const ms = frame.length / rate * 1000;
    const level = Math.sqrt(frame.reduce((a, s) => a + s * s, 0) / frame.length);
    const speech = level > Math.max(0.01, this.floor * (this.clip ? 2 : 3));
    if (!speech) this.floor += (level - this.floor) * 0.05;
    else if (!this.clip) this.floor += (level - this.floor) * 0.002; // A steady new noise slowly becomes the background.
    this.onLevel?.(Math.min(1, level * 9));
    if (!this.clip) {
      this.pre.push(frame); if (this.pre.length * ms > 450) this.pre.shift();
      this.loud = speech ? this.loud + ms : Math.max(0, this.loud - ms);
      if (this.loud > 90) { this.clip = this.pre; this.pre = []; this.quiet = 0; this.voiced = this.loud; this.onStart?.(); }
      return;
    }
    this.clip.push(frame);
    if (speech) { this.quiet = 0; this.voiced += ms; } else this.quiet += ms;
    if (this.quiet > 1200 || this.clip.length * ms > 25_000) {
      const { clip, voiced } = this; this.reset();
      if (voiced > 200) this.onClip(wav(clip, rate)); else this.onClip(null);
    }
  }
}
function wav(frames, rate) {
  const all = new Float32Array(frames.reduce((n, f) => n + f.length, 0)); let o = 0;
  for (const f of frames) { all.set(f, o); o += f.length; }
  const step = Math.max(1, rate / 16000), n = Math.floor(all.length / step), v = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (p, s) => [...s].forEach((c, i) => v.setUint8(p + i, c.charCodeAt(0)));
  const out = Math.round(rate / step);
  text(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, out, true); v.setUint32(28, out * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * step), b = Math.max(a + 1, Math.floor((i + 1) * step)); let s = 0;
    for (let j = a; j < b; j++) s += all[j];
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s / (b - a))) * 32767, true);
  }
  return new Blob([v], { type: 'audio/wav' });
}

// ---------- the microphone button and its sound waves ----------
const ICON = {
  mic: 'M12 15a4 4 0 0 0 4-4V6a4 4 0 0 0-8 0v5a4 4 0 0 0 4 4Zm7-4a7 7 0 0 1-14 0M12 18v4M8 22h8',
  camera: 'M3 8h4l2-3h6l2 3h4v12H3ZM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  check: 'M4 12.5 10 18 20 6', list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', close: 'M5 5l14 14M19 5 5 19', search: 'M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15ZM16 16l5 5', picture: 'M3 5h18v14H3ZM3 16l5-5 4 4 3-3 6 6',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICON[name]); svg.append(p);
  return svg;
}
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const HUES = { setup: ['#22e6ff', '#3d7bff', '#9a5cff', '#2bffc6'], repair: ['#ffb02e', '#ff5f6d', '#ff3dbb', '#ffe45c'], '': ['#22e6ff', '#9a5cff', '#ff4fc3', '#3d7bff'] };
/** A big round microphone with waves that follow the real sound: yours while it listens, its own while it speaks. */
class Orb {
  constructor(onTap) {
    this.level = 0; this.seen = 0; this.t = 0;
    this.canvas = h('canvas', { 'aria-hidden': 'true' });
    this.words = h('span', { id: 'words', role: 'status' });
    this.button = h('button', { type: 'button', className: 'orb', onclick: onTap }, icon('mic'));
    this.view = h('div', { className: 'orb-box' }, this.canvas, this.button, this.words);
    this.set('off', '');
    requestAnimationFrame(() => this.draw());
  }
  set(mood, words, tap) { this.mood = mood; this.view.dataset.mood = mood; this.words.textContent = words; this.button.setAttribute('aria-label', tap ?? words); if (mood !== 'listening' && mood !== 'hearing') this.level = 0; }
  draw() {
    if (!this.view.isConnected) { if (this.shown) return; } else this.shown = true;
    requestAnimationFrame(() => this.draw());
    let level = this.level;
    if (this.mood === 'speaking' && speaker) {
      const b = new Uint8Array(speaker.fftSize); speaker.getByteTimeDomainData(b);
      level = Math.min(1, Math.sqrt(b.reduce((a, x) => a + (x - 128) ** 2, 0) / b.length) / 26);
    }
    const idle = { off: 0.1, paused: 0.03, listening: 0.13, hearing: 0.2, thinking: 0.24, looking: 0.24, speaking: 0.16 }[this.mood] ?? 0.1;
    this.seen += (Math.max(idle, level) - this.seen) * (level > this.seen ? 0.35 : 0.1);
    this.t += calm.matches ? 0.004 : this.mood === 'thinking' || this.mood === 'looking' ? 0.075 : 0.028 + this.seen * 0.04;
    this.button.style.setProperty('--v', this.seen.toFixed(3));
    const c = this.canvas, d = Math.min(2, devicePixelRatio), w = c.clientWidth * d, hh = c.clientHeight * d;
    if (!w) return;
    if (c.width !== Math.round(w) || c.height !== Math.round(hh)) { c.width = Math.round(w); c.height = Math.round(hh); }
    const g = c.getContext('2d'), mid = hh / 2;
    g.clearRect(0, 0, w, hh); g.globalCompositeOperation = 'lighter';
    (HUES[document.body.dataset.mode ?? ''] ?? HUES['']).forEach((color, i) => {
      const size = Math.sqrt(this.seen) * mid * (1.05 - i * 0.16), speed = this.t * (1 + i * 0.23) * (i % 2 ? -1 : 1);
      const y = (x, flip) => { const u = x / w * 2 - 1, edge = (1 - u * u) ** 1.3; return mid + flip * edge * size * (0.55 + 0.45 * Math.sin(u * (5 + i * 1.7) + speed * 2)) * Math.cos(u * (3.2 + i) - speed); };
      g.beginPath();
      for (let x = 0; x <= w; x += 4 * d) g.lineTo(x, y(x, 1));
      for (let x = w; x >= 0; x -= 4 * d) g.lineTo(x, y(x, -1));
      g.closePath();
      const fade = g.createLinearGradient(0, 0, w, 0); fade.addColorStop(0, `${color}00`); fade.addColorStop(0.5, color); fade.addColorStop(1, `${color}00`);
      g.globalAlpha = 0.34; g.fillStyle = fade; g.fill();
      g.globalAlpha = 0.9; g.strokeStyle = fade; g.lineWidth = 1.5 * d; g.stroke();
    });
  }
}

// ---------- camera ----------
function pickFile() {
  return new Promise((resolve) => {
    const c = $('#camera'); c.value = '';
    c.onchange = () => resolve(c.files[0] ?? null); c.oncancel = () => resolve(null);
    c.click();
  });
}
/** A camera inside the page, because phones don't let a page open the camera app by itself. Resolves to a photo, or null. */
let shutter = null;
async function takePhoto(hint = '') {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } }); } catch { return pickFile(); }
  const video = h('video', { muted: true, autoplay: true, playsInline: true });
  video.srcObject = stream;
  const box = h('dialog', { className: 'camera', 'aria-label': 'Camera' });
  return new Promise((resolve) => {
    const end = (photo) => { shutter = null; stream.getTracks().forEach((t) => t.stop()); box.close(); box.remove(); resolve(photo); };
    shutter = { shoot: () => {
      if (!video.videoWidth) return;
      const c = h('canvas', { width: video.videoWidth, height: video.videoHeight });
      c.getContext('2d').drawImage(video, 0, 0); c.toBlob(end, 'image/jpeg', 0.92);
    }, close: () => end(null) };
    box.oncancel = (e) => { e.preventDefault(); end(null); };
    box.append(video, h('p', {}, hint || 'Point at the part'),
      h('div', { className: 'keys' },
        h('button', { type: 'button', className: 'key', onclick: () => end(null), 'aria-label': 'Close the camera' }, icon('close')),
        h('button', { type: 'button', className: 'snap', onclick: () => shutter?.shoot(), 'aria-label': 'Take the photo' }),
        h('button', { type: 'button', className: 'key', onclick: async () => { const f = await pickFile(); if (f) end(f); }, 'aria-label': 'Choose a photo from your phone' }, icon('picture'))));
    document.body.append(box); box.showModal(); video.play().catch(() => {});
  });
}
/** Shrink to a size Claude doesn't resize again, so its pixel positions fit this exact image. */
async function shrink(file) {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => { throw new Error("That photo can't be read. Try taking it again."); });
  const k = Math.min(1, 1568 / Math.max(img.width, img.height));
  const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return { canvas: c, base64: c.toDataURL('image/jpeg', 0.88).split(',')[1] };
}
function circle(canvas, box) {
  const g = canvas.getContext('2d'), w = canvas.width / 110;
  const cx = (box.x1 + box.x2) / 2, cy = (box.y1 + box.y2) / 2;
  const rx = Math.max((box.x2 - box.x1) * 0.62, w * 4), ry = Math.max((box.y2 - box.y1) * 0.62, w * 4);
  for (const [color, width] of [['#14181c', w * 2.2], ['#ffe100', w * 1.2]]) {
    g.beginPath(); g.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); g.strokeStyle = color; g.lineWidth = width; g.stroke();
  }
}
const base64 = (file) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = () => no(new Error("That file can't be read.")); r.readAsDataURL(file); });

const LABEL = { setup: 'Set up', repair: 'Repair' };
let homeUrl = './';
function band(mode, item) {
  document.body.dataset.mode = mode ?? '';
  $('#brand').href = homeUrl;
  $('#mode').textContent = LABEL[mode] ?? ''; $('#mode').hidden = !LABEL[mode];
  $('#item').textContent = item ?? '';
  $('#to-library').href = `${homeUrl}#library`;
}

// ---------- home ----------
function askCode(wrong) {
  band(); $('#to-library').hidden = true;
  const input = h('input', { type: 'password', id: 'code', autocomplete: 'current-password' });
  show(h('h1', {}, 'Enter the access code'), wrong && fail('That code didn’t work.'),
    h('form', { className: 'stack', onsubmit: (e) => { e.preventDefault(); key = input.value.trim(); localStorage.setItem(slot, key); boot(); } }, h('label', { htmlFor: 'code' }, 'Access code'), input, h('button', { className: 'go' }, 'Continue')));
}
const jobs = () => JSON.parse(localStorage.getItem('easyfix:jobs') ?? '[]');
const remember = (job) => localStorage.setItem('easyfix:jobs', JSON.stringify([job, ...jobs()].slice(0, 5)));

/** Listens for one sentence. Resolves to its text. */
let once = null;
async function hearOnce(orb) {
  let timer; const mic = new Ears({ onLevel: (v) => { orb.level = v; }, onStart: () => orb.set('hearing', 'I hear you') });
  try {
    const clip = await new Promise((ok, no) => {
      once = { stop: () => no(null) };
      mic.onClip = (c) => { if (c) ok(c); else orb.set('listening', 'Listening'); };
      orb.set('listening', 'Listening', 'Stop listening');
      mic.open().catch(() => no(new Error('Allow the microphone, or type it instead.')));
      timer = setTimeout(() => no(new Error('I didn’t hear anything. Tap and try again.')), 20_000);
    });
    mic.close(); orb.set('thinking', 'Thinking');
    const { text } = await api('listen', clip, 'audio/wav');
    if (!text) throw new Error('I didn’t catch that. Tap and try again.');
    return text;
  } finally { clearTimeout(timer); mic.close(); once = null; }
}

function home() {
  band();
  const note = h('div', { 'aria-live': 'polite' });
  const understand = async (text) => {
    orb.set('thinking', 'Thinking'); note.replaceChildren(h('p', { className: 'heard' }, `“${text}”`));
    intake(await api('ask', { text }));
  };
  const guard = async (fn) => { try { await fn(); } catch (e) { if (e) note.replaceChildren(fail(e)); orb.set('off', 'Tap and tell me', 'Talk to Easyfix'); } };
  const orb = new Orb(() => (once ? once.stop() : guard(async () => { note.replaceChildren(); await understand(await hearOnce(orb)); })));
  orb.set('off', 'Tap and tell me', 'Talk to Easyfix');
  show(h('div', { className: 'home' },
    h('h1', {}, 'What are we fixing?'),
    h('p', { className: 'dim' }, 'Say it your way, like “change the batteries in my remote”.'),
    orb.view, note,
    h('form', { className: 'ask', onsubmit: (e) => { e.preventDefault(); const t = e.target.elements.q.value.trim(); if (t) guard(() => understand(t)); } },
      h('input', { type: 'text', name: 'q', 'aria-label': 'Type what you want to do', placeholder: 'Or type it here', autocomplete: 'off' }), h('button', { className: 'go' }, 'Go')),
    h('div', { className: 'pair' }, h('button', { className: 'choice setup', onclick: () => intake({ mode: 'setup' }) }, 'Set up'), h('button', { className: 'choice repair', onclick: () => intake({ mode: 'repair' }) }, 'Repair')),
    jobs().length > 0 && [h('h2', {}, 'Your jobs'), h('div', { className: 'stack' }, jobs().map((j) => h('a', { className: `row ${j.mode}`, href: j.url }, h('b', {}, j.item), h('span', {}, j.problem || LABEL[j.mode]))))]));
}

// ---------- library ----------
const photos = new Map();
function sharedPhoto(file, alt) {
  if (!photos.has(file)) photos.set(file, api(`shared-photo?id=${file}`).then((r) => `data:image/jpeg;base64,${r.photo}`));
  const img = h('img', { alt }); photos.get(file).then((src) => { img.src = src; }, () => img.remove());
  return img;
}
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const card = (g, onclick) => h('button', { type: 'button', className: `card ${g.mode}`, onclick },
  h('span', { className: 'cover' }, g.cover ? sharedPhoto(g.cover, '') : h('i', {}, g.item.slice(0, 1))),
  h('span', { className: 'about' }, h('em', {}, LABEL[g.mode]), h('b', {}, g.item), h('span', {}, g.title),
    h('small', {}, [g.steps && count(g.steps, 'step'), count(g.lessons ?? 0, 'lesson'), g.jobs && `done ${count(g.jobs, 'time')}`].filter(Boolean).join(' · '))));

function libraryPage() {
  band();
  const list = h('div', { className: 'cards', 'aria-live': 'polite' }), q = h('input', { type: 'search', id: 'q', placeholder: 'A device, a brand or a problem', autocomplete: 'off', 'aria-label': 'Search the library' });
  let only = '', found = [], asked = 0;
  const draw = () => {
    const some = found.filter((g) => !only || g.mode === only);
    list.replaceChildren(...(some.length ? some.map((g) => card(g, () => { location.hash = `guide=${g.guideId}`; })) : [h('p', { className: 'empty' }, q.value.trim() || only ? 'Nothing like that yet. Fix it with me and yours will be the first.' : 'Nothing here yet. Finish a job and share it, and it appears here.')]));
  };
  const load = async () => {
    const mine = ++asked;
    try { const r = await api('library', { q: q.value }); if (mine === asked) { found = r.guides; draw(); } } catch (e) { if (mine === asked) list.replaceChildren(fail(e)); }
  };
  let wait; q.oninput = () => { clearTimeout(wait); wait = setTimeout(load, 450); };
  const tabs = [['', 'All'], ['setup', 'Set up'], ['repair', 'Repair']].map(([mode, name]) => h('button', { type: 'button', 'aria-pressed': String(mode === only), onclick: () => { only = mode; tabs.forEach((t) => t.setAttribute('aria-pressed', String(t.textContent === name))); draw(); } }, name));
  show(h('h1', {}, 'Library'), h('p', { className: 'dim' }, 'Everything people have set up or fixed, with what they learned.'),
    h('form', { className: 'search', role: 'search', onsubmit: (e) => { e.preventDefault(); clearTimeout(wait); load(); } }, icon('search'), q), h('div', { className: 'tabs' }, tabs), list);
  list.append(h('p', { className: 'dim' }, 'Loading…')); load();
}
const stepList = (steps) => h('ol', { className: 'steps' }, steps.map((s) => h('li', {}, h('b', {}, s.title), h('p', {}, s.say),
  (s.photos ?? []).slice(-1).map((p) => h('figure', {}, sharedPhoto(p.file, `${p.label}, circled`), h('figcaption', {}, p.label))), (s.lessons ?? []).map(lesson))));
const lesson = (l) => h('p', { className: 'lesson' }, h('b', {}, l.kind === 'mistake' ? 'Someone got stuck here. ' : 'Tip. '), l.text);
async function guidePage(guideId) {
  band(); show(h('p', { className: 'dim', role: 'status' }, 'Opening the guide…'));
  try {
    const { guide, jobs: done } = await api(`guide?id=${encodeURIComponent(guideId)}`);
    band(guide.mode);
    const note = h('div', { 'aria-live': 'polite' });
    const use = h('button', { className: 'go wide', onclick: async () => {
      use.disabled = true; note.replaceChildren();
      try { const what = { mode: guide.mode, item: guide.item }; const { jobId } = await api('start', { ...what, guideId }); waiting(jobId, true, what); } catch (e) { use.disabled = false; note.replaceChildren(fail(e)); }
    } }, 'Guide me through this');
    show(h('a', { className: 'back', href: '#library' }, 'Library'), h('h1', {}, guide.item), h('p', { className: 'dim' }, [guide.title, done && `done ${count(done, 'time')}`].filter(Boolean).join(' · ')), use, note, stepList(guide.steps));
  } catch (e) { show(h('a', { className: 'back', href: '#library' }, 'Library'), fail(e)); }
}

// ---------- starting a job ----------
function intake({ mode, item: known = '', goal = '' }) {
  band(mode);
  const item = h('input', { type: 'text', id: 'what', value: known, placeholder: 'Brand, product and model', autocomplete: 'off' });
  const problem = h('input', { type: 'text', id: 'problem', value: goal, placeholder: mode === 'repair' ? 'It won’t turn on' : 'Use it for the first time', autocomplete: 'off' });
  const manual = h('input', { type: 'file', id: 'manual', accept: 'application/pdf' });
  const note = h('div', { 'aria-live': 'polite' });
  const busy = async (button, words, fn) => {
    const old = button.textContent; button.disabled = true; button.textContent = words; note.replaceChildren();
    try { await fn(); } catch (e) { note.replaceChildren(fail(e)); } finally { button.disabled = false; button.textContent = old; }
  };
  const snap = h('button', { type: 'button', onclick: async () => {
    const file = await takePhoto('Point at the label with the model number'); if (!file) return;
    busy(snap, 'Reading…', async () => {
      const r = await api('label', { photo: (await shrink(file)).base64 });
      if (r.item) item.value = r.item;
      note.replaceChildren(h('p', { className: 'lesson' }, r.readable ? `I read the model as ${r.model}. Check that it’s right.` : 'I couldn’t read the model number. Try a closer photo, or type it.'));
    });
  } }, 'Read the label with the camera');
  const go = h('button', { type: 'submit', className: 'go wide' }, 'Start');
  const about = () => ({ mode, item: item.value.trim(), problem: problem.value.trim() });
  const begin = async (guideId) => {
    const file = manual.files[0];
    const { jobId } = await api('start', { ...about(), guideId, manual: file && !guideId ? await base64(file) : undefined });
    waiting(jobId, Boolean(guideId), about());
  };
  show(h('form', { onsubmit: (e) => { e.preventDefault(); busy(go, 'Looking in the library…', async () => {
    if (!item.value.trim()) throw new Error('Tell me what you have first.');
    let guides = [], lost = null;
    try { ({ guides } = await api('find', about())); } catch (err) { if (err.status === 401) throw err; lost = err; }
    if (!guides.length && !lost) return begin(null);
    const fresh = h('button', { type: 'button', className: 'wide', onclick: () => busy(fresh, 'Starting…', () => begin(null)) }, guides.length ? 'No, make me a new guide' : 'Start without the library');
    note.replaceChildren(lost ? fail(`I couldn’t search the library. ${lost.message}`) : h('h2', {}, 'Is yours one of these?'),
      h('div', { className: 'cards' }, guides.map((g) => card({ ...g, mode }, async (ev) => { const b = ev.currentTarget; b.disabled = true; try { await begin(g.guideId); } catch (err) { b.disabled = false; note.append(fail(err)); } }))), fresh);
    note.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }); } },
    h('h1', {}, mode === 'repair' ? 'Let’s fix it' : 'Let’s set it up'),
    h('label', { htmlFor: 'what' }, 'What you have'), item, snap,
    h('label', { htmlFor: 'problem' }, mode === 'repair' ? 'What’s wrong, or what you want to do' : 'What you want to do'), problem,
    h('details', {}, h('summary', {}, 'I have the manual as a PDF'), manual),
    go, note));
}
async function waiting(jobId, expert, about) {
  band(about.mode, about.item);
  const orb = new Orb(() => {}); orb.set('thinking', expert ? 'Copying an expert that has done this before' : 'Starting a private Sprite for this job');
  show(h('div', { className: 'home' }, h('h1', {}, 'Getting your copy ready'), orb.view));
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    let j; try { j = await api(`job?id=${jobId}`); } catch (e) { show(fail(e)); return; }
    if (j.status === 'ready') { remember({ ...about, url: j.url }); return location.assign(j.url); }
    if (j.status === 'failed') return show(h('h1', {}, 'That didn’t start'), fail(j.error), h('button', { onclick: () => home() }, 'Back'));
  }
}

// ---------- the job ----------
let S, ears, orb, mood = 'off', photoView = null, last = null, playing = null, shareView = null;
const MOODS = { off: 'Tap to start talking', listening: 'Listening', hearing: 'I hear you', thinking: 'Thinking', looking: 'Looking at your photo', speaking: 'Speaking. Tap to skip', paused: 'Paused. Tap to talk', camera: 'Camera is open' };
function setMood(m) {
  mood = m;
  orb?.set(m, MOODS[m]);
  for (const b of dock.querySelectorAll('.keys button')) b.disabled = m === 'thinking' || m === 'looking';
  ears?.mute(!['listening', 'hearing', 'camera'].includes(m));
}
function tapOrb() {
  if (mood === 'off') return startTalking();
  if (mood === 'speaking') return playing?.stop();
  if (mood === 'paused') return setMood('listening');
  if (mood === 'listening' || mood === 'hearing') setMood('paused');
}
function dockView() {
  if (dock.childElementCount) return;
  orb = new Orb(tapOrb);
  dock.append(orb.view, h('div', { className: 'keys' },
    h('button', { type: 'button', className: 'key', onclick: () => $('#all').showModal() }, icon('list'), 'Steps'),
    h('button', { type: 'button', className: 'key shoot', id: 'shoot', onclick: () => photo() }, icon('camera'), 'Photo'),
    h('button', { type: 'button', className: 'key', onclick: () => { playing?.stop(); setTimeout(() => say(S.phase === 'confirm' ? 'yes' : 'done'), playing ? 400 : 0); } }, icon('check'), 'Done')));
  dock.hidden = false; setMood(mood);
}
/** Everything that isn't needed hands-free: the whole guide, typing and the sources. */
function sheet() {
  const open = $('#all')?.open; if (open) return;
  $('#all')?.remove();
  const box = h('dialog', { id: 'all', className: 'sheet', 'aria-label': 'All steps' });
  box.onclick = (e) => { if (e.target === box) box.close(); };
  box.append(h('div', {}, h('button', { type: 'button', className: 'key close', onclick: () => box.close(), 'aria-label': 'Close' }, icon('close')), h('h2', {}, S.plan.title),
    h('form', { className: 'ask', onsubmit: (e) => { e.preventDefault(); const t = e.target.elements.typed.value.trim(); if (t) { box.close(); say(t); } } }, h('input', { type: 'text', id: 'typed', name: 'typed', 'aria-label': 'Type to Easyfix', placeholder: 'Type to Easyfix', autocomplete: 'off' }), h('button', { className: 'go' }, 'Send')),
    h('ol', { className: 'toc' }, S.plan.steps.map((s, i) => h('li', { className: i === S.step ? 'now' : i < S.step ? 'past' : '' }, h('button', { type: 'button', onclick: () => { box.close(); say(`go to step ${i + 1}`); } }, s.title)))), sources()));
  document.body.append(box);
}

function jobView() {
  band(S.mode, S.item);
  if (S.phase === 'planning') {
    if (S.error) return show(h('h1', {}, 'I couldn’t write the guide'), fail(S.error), h('button', { className: 'go', onclick: async () => { S = await api('retry', {}); S.error = null; jobView(); poll(); } }, 'Try again'));
    if (!$('#reading')) { const o = new Orb(() => {}); o.set('thinking', 'This can take up to a minute'); show(h('div', { className: 'home', id: 'reading' }, h('h1', {}, 'Working out the steps'), o.view)); }
    return;
  }
  if (S.phase === 'done') return doneView();
  dockView(); sheet();
  const st = S.plan.steps[S.step];
  // The step's own words are already on the screen, so they aren't repeated as an answer.
  const answer = last?.say && !last.say.includes(st.say) ? last.say : null;
  const talk = (answer || last?.error) && h('div', { className: 'talk' }, last.heard && h('p', { className: 'me' }, last.heard), answer && h('p', {}, answer), last.error && fail(last.error));
  show(
    h('div', { className: 'bar', role: 'img', 'aria-label': `Step ${S.step + 1} of ${S.plan.steps.length}` }, S.plan.steps.map((_, i) => h('i', { className: i <= S.step ? 'on' : '' }))),
    S.phase === 'halted' && h('p', { className: 'error', role: 'alert' }, 'Stopped for safety. Say “it is safe” when you want to go on.'),
    h('p', { className: 'count' }, `Step ${S.step + 1} of ${S.plan.steps.length}`), h('h1', {}, st.title),
    photoView, talk, h('p', { className: answer ? 'say less' : 'say' }, st.say),
    S.phase === 'confirm' && h('div', { className: 'warn' }, h('p', {}, st.check), h('div', { className: 'pair' }, h('button', { onclick: () => say('yes') }, 'Yes'), h('button', { onclick: () => say('no') }, 'No'))),
    !photoView && (st.photos ?? []).slice(-1).map((p) => h('figure', {}, sharedPhoto(p.file, `${p.label}, circled in a photo from someone who did this before`), h('figcaption', {}, `${p.label}, from someone who did this before`))),
    (st.lessons ?? []).map(lesson),
    mood === 'off' && S.plan.basis === 'general' && h('p', { className: 'dim' }, 'I didn’t find a manual for this, so compare the steps with yours.'));
}
const sources = () => S.plan.sources?.length ? h('p', { className: 'dim' }, 'Based on: ', S.plan.sources.map((s, i) => [i ? ', ' : '', /^https?:/.test(s.url) ? h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title) : s.title]).flat()) : null;

async function play(b64) {
  if (!b64 || mood === 'paused') return;
  const ctx = await wakeAudio();
  const buf = await ctx.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
  setMood('speaking');
  await new Promise((done) => { playing = ctx.createBufferSource(); playing.buffer = buf; playing.connect(speaker); playing.onended = done; playing.start(); });
  playing = null;
  await new Promise((r) => setTimeout(r, 250)); // Let the room go quiet, so it doesn't hear itself.
}
/** Photos sent in this visit, without marks, so another part can be circled on the same one later. */
const sent = new Map();
async function markPhoto({ photoId, box, label }) {
  if (!sent.has(photoId)) { const raw = Uint8Array.from(atob((await api(`photo?id=${photoId}`)).photo), (c) => c.charCodeAt(0)); sent.set(photoId, (await shrink(new Blob([raw], { type: 'image/jpeg' }))).canvas); }
  const from = sent.get(photoId), c = h('canvas', { width: from.width, height: from.height });
  c.getContext('2d').drawImage(from, 0, 0);
  if (box) circle(c, box);
  c.setAttribute('role', 'img'); c.setAttribute('aria-label', box ? `Your photo with the ${label} circled` : 'Your photo');
  photoView = h('figure', {}, c, box && h('figcaption', {}, label));
}
/** Send something, show the answer, speak it, then listen again. */
async function exchange(kind, fn) {
  if (['thinking', 'looking', 'speaking'].includes(mood)) return;
  const wasStep = S.step, wasOff = mood === 'off'; let wantsPhoto = false;
  setMood(kind);
  try {
    const r = await fn();
    S = r.state; if (S.step !== wasStep || r.newGuide) photoView = null;
    if (r.photoId) await markPhoto(r);
    if (r.say) last = { heard: r.heard, say: r.say, error: r.voiceError && `I can’t speak right now. ${r.voiceError}` };
    jobView(); if (r.photoId) main.querySelector('figure')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    $('#live').textContent = r.audio ? '' : r.say ?? '';
    if (r.audio && !wasOff) await play(r.audio);
    wantsPhoto = r.askPhoto;
  } catch (e) { last = { error: e.message }; jobView(); }
  if (mood !== 'paused') setMood(wasOff ? 'off' : S.phase === 'done' ? 'paused' : 'listening');
  if (wantsPhoto && mood === 'listening') photo();
}
const say = (text) => exchange('thinking', () => api('turn', { text }));

async function clip(c) {
  if (mood === 'camera') { // Hands-free shutter. These words are only for the camera, so they don't go to the guide.
    const { text } = await api('listen', c, 'audio/wav').catch(() => ({}));
    if (/\b(take|now|photo|picture|ready|shoot|go|okay|ok)\b/i.test(text ?? '')) shutter?.shoot(); else if (/\b(close|cancel|stop|never mind)\b/i.test(text ?? '')) shutter?.close();
    return;
  }
  setMood('listening'); exchange('thinking', () => api('turn', c, 'audio/wav'));
}
async function startTalking() {
  setMood('thinking');
  // Asking for both at once means the camera can open later without another question.
  await navigator.mediaDevices?.getUserMedia({ audio: true, video: { facingMode: { ideal: 'environment' } } }).then((s) => s.getTracks().forEach((t) => t.stop()), () => {});
  try {
    ears = new Ears({ onLevel: (v) => { orb.level = v; }, onStart: () => mood === 'listening' && setMood('hearing'), onClip: (c) => (c ? clip(c) : mood === 'hearing' && setMood('listening')) });
    ears.mute(true);
    await ears.open();
  } catch (e) { ears?.close(); ears = null; last = { error: `I can’t use the microphone (${e.message}). You can still type and send photos.` }; }
  navigator.wakeLock?.request('screen').catch(() => {});
  mood = 'listening';
  exchange('thinking', () => api('hello', {}));
}
async function photo() {
  if (shutter || ['thinking', 'looking'].includes(mood)) return;
  if (mood === 'speaking') { playing?.stop(); await new Promise((r) => setTimeout(r, 400)); }
  const before = mood === 'off' ? 'off' : 'listening';
  if (before !== 'off') setMood('camera');
  const file = await takePhoto(ears ? 'Tap the button, or say “take it”' : '');
  if (before !== 'off') await wakeAudio();
  setMood(before);
  if (!file) return;
  exchange('looking', async () => {
    const { canvas, base64: b } = await shrink(file);
    const r = await api('photo', { photo: b });
    sent.set(r.photoId, canvas);
    return r;
  });
}

async function doneView() {
  dock.hidden = true; ears?.close(); ears = null; $('#all')?.remove();
  if (S.shared) return show(h('h1', {}, 'Shared. Thank you.'), h('p', {}, 'The next person with this item starts from what you learned.'), h('div', { className: 'stack' }, h('a', { className: 'btn go', href: `${homeUrl}#library` }, 'See it in the library'), h('a', { className: 'btn', href: S.shared.folder, target: '_blank', rel: 'noopener noreferrer' }, 'See the files in Box')));
  if (shareView) return show(shareView);
  const start = h('h1', {}, S.mode === 'repair' ? 'It’s repaired' : 'It’s set up');
  show(start);
  try {
    const { markdown } = await api('preview');
    const picks = await Promise.all(S.photos.map(async (p) => {
      const raw = Uint8Array.from(atob((await api(`photo?id=${p.id}`)).photo), (c) => c.charCodeAt(0));
      const { canvas } = await shrink(new Blob([raw], { type: 'image/jpeg' }));
      if (p.box) circle(canvas, p.box);
      canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', `Your photo from step ${p.step + 1}`);
      const tick = h('input', { type: 'checkbox' });
      return { view: h('label', {}, canvas, tick, ' Share'), tick, id: p.id, canvas };
    }));
    const manual = S.hasManual && h('input', { type: 'checkbox', id: 'share-manual' });
    const note = h('div', { 'aria-live': 'polite' });
    const button = h('button', { className: 'go wide', onclick: async () => {
      button.disabled = true; button.textContent = 'Sharing…'; note.replaceChildren();
      try { const r = await api('share', { manual: Boolean(manual?.checked), photos: picks.filter((p) => p.tick.checked).map((p) => ({ id: p.id, marked: p.canvas.toDataURL('image/jpeg', 0.88).split(',')[1] })) }); S.shared = r.shared; doneView(); } catch (e) { note.replaceChildren(fail(e)); button.disabled = false; button.textContent = 'Share this guide'; }
    } }, 'Share this guide');
    shareView = h('div', {}, start, h('p', {}, 'Share it so the next person starts with what you learned? This text is shared, plus anything you tick. Our conversation never is.'), h('pre', { tabIndex: 0 }, markdown),
      picks.length > 0 && [h('h2', {}, 'Photos to include'), h('div', { className: 'pick' }, picks.map((p) => p.view))],
      manual && h('p', { className: 'pick-one' }, h('label', {}, manual, ' Save the manual to Box too')), h('div', { style: 'height:18px' }), button, note, h('p', { className: 'dim', style: 'margin-top:14px' }, 'Not now? Just close this page. Your copy stays private.'));
    show(shareView);
  } catch (e) { show(start, fail(e)); }
}
async function poll() { while (S.phase === 'planning' && !S.error) { await new Promise((r) => setTimeout(r, 1500)); try { S = await api('state'); } catch { continue; } } jobView(); }

function route() {
  once?.stop(); shutter?.close(); scrollTo(0, 0);
  const at = new URLSearchParams(location.hash.slice(1));
  if (at.has('guide')) guidePage(at.get('guide')); else if (at.has('library')) libraryPage(); else home();
}
async function boot() {
  try {
    S = await api('state');
    $('#to-library').hidden = S.role === 'expert';
    if (S.role === 'main') { addEventListener('hashchange', route); return route(); }
    if (S.role === 'expert') { band(S.guide.mode); $('#brand').removeAttribute('href'); return show(h('h1', {}, S.guide.item), h('p', { className: 'dim' }, S.guide.title), stepList(S.guide.steps)); }
    homeUrl = S.home; jobView(); if (S.phase === 'planning') poll();
  } catch (e) { if (e.status === 401) askCode(Boolean(key)); else show(h('h1', {}, 'Easyfix isn’t answering'), fail(e), h('button', { onclick: boot }, 'Try again')); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && audio && audio.state !== 'running') audio.resume().catch(() => {}); });
boot();
