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
/** Who the page is talking to: the Sprite that served it, or the private copy of an open job. */
const front = { base: '', key: localStorage.getItem(slot) ?? '' };
let here = front;

async function api(path, body, type, to = here) {
  const raw = body instanceof Blob;
  const r = await fetch(`${to.base}api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-easyfix-key': to.key, ...(body === undefined ? {} : { 'content-type': raw ? type : 'application/json' }) },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  }).catch(() => { throw new Error("Can't reach Easyfix. Check your connection."); });
  const j = await r.json().catch(() => ({ error: `Easyfix answered ${r.status}.` }));
  if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
  return j;
}

// ---------- version ----------
const VERSION = '__VERSION__', [commit, built] = VERSION.split(',');
const versionText = `Version ${built ? `${new Date(built).toLocaleString('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} (${commit})` : commit}`;
$('#version').textContent = versionText;
const notice = (...kids) => { $('#old').replaceChildren(...kids); $('#old').hidden = !kids.length; };
/** Says so when this page, or the open job, is older than the app. */
async function checkVersion() {
  const open = here === front ? null : S;
  const live = await api('state', undefined, undefined, front).catch(() => null);
  if (live?.version && live.version !== VERSION) notice('A newer version is ready. ', h('button', { type: 'button', onclick: () => location.reload() }, 'Reload'));
  else if (open && open.version !== VERSION) notice('This job started on an older version. Start a new job to get the latest.');
  else notice();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && front.key) checkVersion(); });

// ---------- sound: everything Easyfix says is spoken ----------
let audio = null, speaker = null, playing = null;
/** Phones only allow sound after a tap, so every tap tries to switch it on. */
function wakeAudio() {
  if (!audio) { audio = new AudioContext(); speaker = audio.createAnalyser(); speaker.fftSize = 512; speaker.connect(audio.destination); }
  if (audio.state !== 'running') audio.resume().catch(() => {});
  return audio;
}
for (const type of ['click', 'touchend', 'keydown']) addEventListener(type, wakeAudio, { capture: true, passive: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden && audio) wakeAudio(); });
const soundOn = () => audio?.state === 'running';

/** Each page that opens gets a new number. Whatever an older one was still saying or doing then stops. */
let visit = 0;
const still = (at) => { if (at !== visit) throw null; };
const hush = () => playing?.stop();

/** Plays speech to its end. If the phone is holding the sound back, it waits for the next tap, so no words are lost. */
async function sound(b64, orb) {
  const at = visit, ctx = wakeAudio();
  const buf = await ctx.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
  await new Promise((r) => setTimeout(r, soundOn() ? 0 : 250));
  if (!soundOn()) {
    still(at); orb?.set('speaking', 'Tap anywhere to hear me', 'Turn the sound on');
    await new Promise((r) => { const on = () => { if (soundOn() || at !== visit) { ctx.removeEventListener('statechange', on); clearInterval(t); r(); } }; const t = setInterval(on, 300); ctx.addEventListener('statechange', on); });
  }
  still(at); hush();
  orb?.set('speaking', 'Speaking. Tap to skip', 'Skip');
  await new Promise((done) => { const me = playing = ctx.createBufferSource(); me.buffer = buf; me.connect(speaker); me.onended = () => { if (playing === me) playing = null; done(); }; me.start(); });
  still(at);
  await new Promise((r) => setTimeout(r, 250)); // Let the room go quiet, so it doesn't hear itself.
  still(at);
}
const lines = new Map();
/** Gets a fixed line ready early, so it starts the moment it is needed. */
function prepare(text) {
  if (!lines.has(text)) { const got = api('speak', { text }); got.catch(() => lines.delete(text)); lines.set(text, got); }
  return lines.get(text);
}
/** Says something that isn't an answer from the job. The words are on the screen too, so a failure here stops nothing. */
async function speak(text, orb) {
  const at = visit;
  const r = await prepare(text).catch((e) => { console.warn(e.message); return null; });
  still(at);
  if (r) await sound(r.audio, orb);
}

// ---------- microphone and camera: asked for once ----------
// Firefox asks again each time a page opens one of them. There they are kept, switched off, until the next use.
const FIREFOX = /firefox/i.test(navigator.userAgent);
const devices = {};
async function open(name, wants) {
  const kept = await devices[name];
  if (kept?.getTracks().every((t) => t.readyState === 'live')) { kept.getTracks().forEach((t) => { t.enabled = true; }); return kept; }
  devices[name] = navigator.mediaDevices.getUserMedia(wants);
  devices[name].catch(() => { devices[name] = null; });
  return devices[name];
}
const release = (stream) => stream?.getTracks().forEach((t) => { if (FIREFOX) t.enabled = false; else t.stop(); });

class Ears {
  constructor({ onClip, onLevel, onStart }) { Object.assign(this, { onClip, onLevel, onStart }); this.muted = false; this.reset(); this.floor = 0.004; }
  reset() { this.pre = []; this.clip = null; this.loud = 0; this.quiet = 0; this.voiced = 0; }
  async open() {
    const ctx = wakeAudio();
    this.stream = await open('mic', { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const code = `registerProcessor('ears',class extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(1024);this.n=0;this.on=true;this.port.onmessage=()=>{this.on=false}}process(i){for(const s of i[0][0]??new Float32Array(128)){this.b[this.n++]=s;if(this.n===1024){this.port.postMessage(this.b.slice());this.n=0}}return this.on}})`; // No input counts as silence.
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(url); URL.revokeObjectURL(url);
    this.node = new AudioWorkletNode(ctx, 'ears', { numberOfOutputs: 1 });
    this.node.port.onmessage = (e) => this.hear(e.data, ctx.sampleRate);
    this.source = ctx.createMediaStreamSource(this.stream);
    this.source.connect(this.node).connect(ctx.destination); // Silent output; it keeps the node running on iPhone.
  }
  close() { release(this.stream); this.source?.disconnect(); this.node?.port.postMessage('stop'); this.node?.disconnect(); }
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
  filter: 'M4 6h16M7 12h10M10 18h4', check: 'M4 12.5 10 18 20 6', list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', close: 'M5 5l14 14M19 5 5 19', search: 'M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15ZM16 16l5 5', picture: 'M3 5h18v14H3ZM3 16l5-5 4 4 3-3 6 6',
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
async function takePhoto(hint = '', byItself = false) {
  let stream;
  try { stream = await open('camera', { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } } }); } catch { return byItself ? null : pickFile(); } // The phone's own camera only opens after a tap.
  const video = h('video', { muted: true, autoplay: true, playsInline: true });
  video.srcObject = stream;
  const box = h('dialog', { className: 'camera', 'aria-label': 'Camera' });
  return new Promise((resolve) => {
    const end = (photo) => { shutter = null; release(stream); box.close(); box.remove(); resolve(photo); };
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
/** Spoken words while the camera is open. */
function cameraWords(text) {
  const heard = (text ?? '').replaceAll('’', "'");
  if (/\b(wait|not yet|hold on|one (second|moment|minute))\b/i.test(heard)) return;
  if (/\b(can't|cannot|can not|sorry|no|skip|don't|without|close|cancel|stop|never ?mind|continue|move on)\b/i.test(heard)) shutter?.close();
  else if (/\b(take|now|photo|picture|ready|shoot|go|okay|ok|this|here|look|see|check|done|yes)\b/i.test(heard)) shutter?.shoot();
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
let homeUrl = '';
function band(mode, item) {
  document.body.dataset.mode = mode ?? '';
  $('#brand').href = homeUrl || '#';
  $('#mode').textContent = LABEL[mode] ?? ''; $('#mode').hidden = !LABEL[mode];
  $('#item').textContent = item ?? '';
  $('#to-library').href = `${homeUrl}#library`;
}
/** Every page starts here: the last one goes quiet and its microphone closes. */
function page(...about) {
  visit++; hush(); once?.stop(); shutter?.close(); ears?.close(); ears = null;
  mood = 'off'; photoView = last = shareView = null; sent.clear();
  dock.hidden = true; dock.replaceChildren(); $('#all')?.remove(); document.body.classList.remove('roomy');
  band(...about); scrollTo(0, 0);
  return visit;
}

// ---------- home ----------
function askCode(wrong) {
  page(); $('#to-library').hidden = true;
  const input = h('input', { type: 'password', id: 'code', autocomplete: 'current-password' });
  show(h('h1', {}, 'Enter the access code'), wrong && fail('That code didn’t work.'),
    h('form', { className: 'stack', onsubmit: (e) => { e.preventDefault(); front.key = input.value.trim(); localStorage.setItem(slot, front.key); boot(); } }, h('label', { htmlFor: 'code' }, 'Access code'), input, h('button', { className: 'go' }, 'Continue')));
}
const jobs = () => JSON.parse(localStorage.getItem('easyfix:jobs') ?? '[]');
const remember = (job) => localStorage.setItem('easyfix:jobs', JSON.stringify([job, ...jobs()].slice(0, 5)));
/** Forgets the jobs whose Sprite was deleted. Resolves to true if there were any. */
async function forgetGone() {
  const gone = await Promise.all(jobs().map((j) => api(`job?id=${/easyfix-m-(\w+)/.exec(j.url)?.[1]}`).then(() => null, (e) => (e.status === 404 ? j.url : null))));
  localStorage.setItem('easyfix:jobs', JSON.stringify(jobs().filter((j) => !gone.includes(j.url))));
  return gone.some(Boolean);
}
const jobHash = (j) => `job=${encodeURIComponent(j.url.split('#')[0])}`;

/** Listens for one sentence. Resolves to its text, or to an empty string if it wasn't clear. */
let once = null;
async function hearOnce(orb) {
  const at = visit;
  let timer; const mic = new Ears({ onLevel: (v) => { orb.level = v; }, onStart: () => orb.set('hearing', 'I hear you') });
  try {
    const clip = await new Promise((ok, no) => {
      once = { stop: () => no(null) };
      mic.onClip = (c) => { if (c) ok(c); else orb.set('listening', 'Listening', 'Stop listening'); };
      orb.set('thinking', 'Opening the microphone');
      mic.open().then(() => orb.set('listening', 'Listening', 'Stop listening'), () => no(new Error('I can’t use the microphone. Allow it in the browser, or type instead.')));
      timer = setTimeout(() => no(null), 25_000);
    });
    mic.close(); orb.set('thinking', 'Thinking');
    const { text } = await api('listen', clip, 'audio/wav');
    still(at);
    return text;
  } finally { clearTimeout(timer); mic.close(); once = null; }
}
/** Says a line and waits for the spoken answer. */
async function converse(orb, line) {
  for (let i = 0; ; i++) {
    await speak(line, orb);
    const text = await hearOnce(orb);
    if (text) return text;
    line = 'Sorry, I didn’t catch that. Could you say it again?';
    if (i === 2) throw new Error('I still can’t hear you well. You can type it instead.');
  }
}
/** An orb for the pages before a job. Tapping it skips the speech, stops the listening, or starts over with `begin`. */
function talker(begin, rest = 'Tap and tell me') {
  const note = h('div', { 'aria-live': 'polite' });
  const off = () => orb.set('off', rest, 'Talk to Easyfix');
  const quiet = () => { visit++; hush(); once?.stop(); off(); };
  /** Runs one part of the conversation and drops the part before it. Errors are shown and spoken. */
  const run = async (fn) => {
    quiet(); const at = visit;
    try { await fn(); } catch (e) {
      if (!e || at !== visit) return at === visit && off();
      note.replaceChildren(fail(e)); await speak(e.message, orb).catch(() => {});
    }
    if (at === visit) off();
  };
  const orb = new Orb(() => { if (playing) hush(); else if (once) once.stop(); else if (orb.mood === 'off') run(begin); });
  off();
  return { orb, note, run, quiet };
}

const HELLO = 'Hi. What are we fixing today?';
function home() {
  page();
  const understand = async (text) => {
    const at = visit;
    orb.set('thinking', 'Thinking'); note.replaceChildren(h('p', { className: 'heard' }, `“${text}”`));
    const r = await api('ask', { text }); still(at);
    intake(r);
  };
  const { orb, note, run } = talker(async () => { note.replaceChildren(); await understand(await converse(orb, HELLO)); }, 'Tap to start talking');
  const mine = h('div');
  show(h('div', { className: 'home' },
    h('h1', {}, 'What are we fixing?'),
    h('p', { className: 'dim' }, 'Tap once and we’ll talk from there. Turn your sound up.'),
    orb.view, note,
    h('form', { className: 'ask', onsubmit: (e) => { e.preventDefault(); const t = e.target.elements.q.value.trim(); if (t) run(() => understand(t)); } },
      h('input', { type: 'text', name: 'q', 'aria-label': 'Type what you want to do', placeholder: 'Or type it here', autocomplete: 'off' }), h('button', { className: 'go' }, 'Go')),
    h('div', { className: 'pair' }, h('button', { className: 'choice setup', onclick: () => intake({ mode: 'setup' }) }, 'Set up'), h('button', { className: 'choice repair', onclick: () => intake({ mode: 'repair' }) }, 'Repair')),
    mine));
  const list = () => mine.replaceChildren(...(jobs().length ? [h('h2', {}, 'Your jobs'), h('div', { className: 'stack' }, jobs().map((j) => h('a', { className: `row ${j.mode}`, href: `#${jobHash(j)}` }, h('b', {}, j.item), h('span', {}, j.problem || LABEL[j.mode]))))] : []));
  list(); forgetGone().then((some) => some && list(), () => {});
  prepare(HELLO).catch(() => {});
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
  h('span', { className: 'about' }, h('em', {}, [LABEL[g.mode], g.category].filter(Boolean).join(' · ')), h('b', {}, g.item), h('span', {}, g.title),
    h('small', {}, [g.steps && count(g.steps, 'step'), g.lessons > 0 && count(g.lessons, 'tip'), g.jobs && `done ${count(g.jobs, 'time')}`].filter(Boolean).join(' · '))));

const big = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
/** Each filter says which of its options a guide belongs to. */
const FILTERS = [
  ['Type', (g) => [LABEL[g.mode]]],
  ['Category', (g) => [g.category]],
  ['Device', (g) => [big(g.device)]],
  ['Brand', (g) => [g.brand]],
  ['Length', (g) => [g.steps <= 4 ? '4 steps or fewer' : g.steps <= 8 ? '5 to 8 steps' : '9 steps or more']],
  ['Includes', (g) => [g.cover && 'Photos', g.lessons > 0 && 'Tips from others']],
];
const SORTS = { best: 'Best match', used: 'Most used', new: 'Newest', short: 'Fewest steps' };
const ORDER = { best: () => 0, used: (a, b) => b.jobs - a.jobs, new: (a, b) => (b.at ?? '').localeCompare(a.at ?? ''), short: (a, b) => a.steps - b.steps };
// Kept while the page is open, so coming back from a guide shows the same results.
const shelf = { q: '', sort: 'best', picked: new Map() };
const fits = (g, except) => FILTERS.every(([name, of]) => name === except || !shelf.picked.get(name)?.size || of(g).some((v) => shelf.picked.get(name).has(v)));

function libraryPage() {
  page(); document.body.classList.add('roomy');
  let found = [], all = null, asked = 0;
  const q = h('input', { type: 'search', id: 'q', value: shelf.q, placeholder: 'Search the library', autocomplete: 'off', 'aria-label': 'Search the library', enterKeyHint: 'search' });
  const hints = h('div', { className: 'hints', hidden: true }), chips = h('div', { className: 'chips' }), total = h('p', { className: 'total', role: 'status' });
  const cards = h('div', { className: 'cards' }, h('p', { className: 'dim' }, 'Loading…')), side = h('div', { className: 'filters' });
  const seeAll = h('button', { type: 'button', className: 'go wide', onclick: () => sheet.close() });
  const sheet = h('dialog', { className: 'sheet', 'aria-label': 'Filters', onclick: (e) => { if (e.target === sheet) sheet.close(); }, onclose: () => wide.append(side) });
  const wide = h('aside', { 'aria-label': 'Filters' }, side);
  sheet.append(h('div', {}, h('button', { type: 'button', className: 'key close', 'aria-label': 'Close the filters', onclick: () => sheet.close() }, icon('close')), h('h2', {}, 'Filters'), h('div', { className: 'slot' }), seeAll));
  const filterButton = h('button', { type: 'button', className: 'narrow', onclick: () => { sheet.querySelector('.slot').append(side); sheet.showModal(); } });
  const sort = h('select', { 'aria-label': 'Sort', onchange: () => { shelf.sort = sort.value; draw(); } }, Object.entries(SORTS).map(([value, name]) => h('option', { value, selected: value === shelf.sort }, name)));
  const pick = (name, value) => {
    const set = shelf.picked.get(name) ?? new Set();
    if (!set.delete(value)) set.add(value);
    shelf.picked.set(name, set); draw();
  };
  const clear = () => { shelf.picked.clear(); draw(); };

  const draw = () => {
    const some = found.filter((g) => fits(g)).sort(ORDER[shelf.sort]);
    const on = [...shelf.picked].flatMap(([name, set]) => [...set].map((v) => [name, v]));
    const focused = document.activeElement?.dataset?.option;
    side.replaceChildren(...FILTERS.map(([name, of]) => {
      const pool = found.filter((g) => fits(g, name)), sizes = new Map([...shelf.picked.get(name) ?? []].map((v) => [v, 0]));
      for (const g of pool) for (const v of of(g)) if (v) sizes.set(v, (sizes.get(v) ?? 0) + 1);
      return sizes.size > 0 && h('fieldset', {}, h('legend', {}, name), [...sizes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v, n]) =>
        h('label', {}, h('input', { type: 'checkbox', checked: Boolean(shelf.picked.get(name)?.has(v)), 'data-option': `${name}:${v}`, onchange: () => pick(name, v) }), h('span', {}, v), h('small', {}, n))));
    }).filter(Boolean));
    if (focused) side.querySelector(`[data-option="${CSS.escape(focused)}"]`)?.focus();
    filterButton.replaceChildren(icon('filter'), on.length ? `Filters (${on.length})` : 'Filters');
    chips.replaceChildren(...on.map(([name, v]) => h('button', { type: 'button', onclick: () => pick(name, v), 'aria-label': `Remove ${v}` }, v, icon('close'))), ...(on.length > 1 ? [h('button', { type: 'button', className: 'plain', onclick: clear }, 'Clear all')] : []));
    total.textContent = `${count(some.length, 'guide')}${shelf.q ? ` for “${shelf.q}”` : ''}`;
    seeAll.textContent = `Show ${count(some.length, 'guide')}`;
    cards.replaceChildren(...(some.length ? some.map((g) => card(g, () => { location.hash = `guide=${g.guideId}`; }))
      : [h('div', { className: 'empty' }, h('p', {}, on.length ? 'No guide fits these filters.' : shelf.q ? 'Nobody has shared this one yet.' : 'Nothing here yet. Finish a job and share it, and it appears here.'),
        on.length ? h('button', { type: 'button', onclick: clear }, 'Clear the filters') : shelf.q && h('button', { type: 'button', className: 'go', onclick: () => { location.hash = ''; } }, 'Be the first to do it'))]));
  };
  const load = async () => {
    const mine = ++asked; shelf.q = q.value.trim(); hints.hidden = true;
    try { const r = await api('library', { q: shelf.q }); if (mine !== asked) return; found = r.guides; if (!shelf.q) all = found; draw(); } catch (e) { if (mine === asked) cards.replaceChildren(fail(e)); }
  };
  /** Suggestions while typing come from the shelves that exist, so each one leads somewhere. */
  const suggest = () => {
    const t = q.value.trim().toLowerCase();
    const names = new Map();
    for (const g of t ? all ?? [] : []) for (const [kind, v] of [['Device', big(g.device)], ['Brand', g.brand], ['Category', g.category], ['Guide', g.item]]) if (v?.toLowerCase().includes(t)) names.set(v.toLowerCase(), [v, kind]);
    hints.replaceChildren(...[...names.values()].slice(0, 6).map(([v, kind]) => h('button', { type: 'button', onclick: () => { q.value = v; clearTimeout(wait); load(); } }, icon('search'), h('span', {}, v), h('small', {}, kind))));
    hints.hidden = !names.size;
  };
  let wait; q.oninput = () => { suggest(); clearTimeout(wait); wait = setTimeout(() => { const open = !hints.hidden; load(); hints.hidden = !open; }, 500); };
  q.onkeydown = (e) => { if (e.key === 'Escape') hints.hidden = true; };
  const ask = h('button', { type: 'button', className: 'key', 'aria-label': 'Search by voice', onclick: async () => {
    if (once) return once.stop();
    const at = visit, ear = { level: 0, set: (m, words) => { ask.dataset.mood = m; q.placeholder = m === 'speaking' ? '' : words; } };
    try { q.value = (await hearOnce(ear)).replace(/[.?!]+$/, ''); await load(); const n = found.filter((g) => fits(g)).length; await speak(n ? `I found ${count(n, 'guide')}.` : 'Nobody has shared this one yet.'); } catch (e) { if (e && at === visit) { cards.replaceChildren(fail(e)); await speak(e.message).catch(() => {}); } }
    ask.dataset.mood = 'off'; q.placeholder = 'Search the library';
  } }, icon('mic'));
  show(h('div', { className: 'finder' }, h('form', { className: 'search', role: 'search', onsubmit: (e) => { e.preventDefault(); clearTimeout(wait); q.blur(); load(); } }, q, ask, h('button', { className: 'go', 'aria-label': 'Search' }, icon('search'))), hints),
    h('h1', { className: 'sr' }, 'Library'),
    h('div', { className: 'library' }, wide, h('section', { 'aria-label': 'Guides' }, h('div', { className: 'tools' }, filterButton, total, sort), chips, cards)), sheet);
  load(); if (shelf.q) api('library', { q: '' }).then((r) => { all = r.guides; }, () => {});
}
const stepList = (steps) => h('ol', { className: 'steps' }, steps.map((s) => h('li', {}, h('b', {}, s.title), h('p', {}, s.say),
  (s.photos ?? []).slice(-1).map((p) => h('figure', {}, sharedPhoto(p.file, `${p.label}, circled`), h('figcaption', {}, p.label))), (s.lessons ?? []).map(lesson))));
const lesson = (l) => h('p', { className: 'lesson' }, h('b', {}, l.kind === 'mistake' ? 'Someone got stuck here. ' : 'Tip. '), l.text);
async function guidePage(guideId) {
  const at = page(); show(h('p', { className: 'dim', role: 'status' }, 'Opening the guide…'));
  try {
    const { guide, jobs: done } = await api(`guide?id=${encodeURIComponent(guideId)}`);
    if (at !== visit) return;
    band(guide.mode);
    const note = h('div', { 'aria-live': 'polite' });
    const use = h('button', { className: 'go wide', onclick: async () => {
      use.disabled = true; note.replaceChildren();
      try { const what = { mode: guide.mode, item: guide.item }; const { jobId } = await api('start', { ...what, guideId }); waiting(jobId, true, what); } catch (e) { use.disabled = false; note.replaceChildren(fail(e)); speak(e.message).catch(() => {}); }
    } }, 'Guide me through this');
    show(h('a', { className: 'back', href: '#library' }, 'Library'), h('h1', {}, guide.item), h('p', { className: 'dim' }, [guide.title, done && `done ${count(done, 'time')}`].filter(Boolean).join(' · ')), use, note, stepList(guide.steps));
  } catch (e) { if (at === visit) show(h('a', { className: 'back', href: '#library' }, 'Library'), fail(e)); }
}

// ---------- starting a job ----------
const YES = /^\W*(yes|yeah|yep|yup|correct|right|that'?s right|sure|ok|okay|please|go ahead|perfect|exactly|start)\b/i, NO = /^\W*(no|nope|new|make)\b/i;
const agrees = (t) => YES.test(t) && t.split(/\s+/).length < 6; // “Yes, but it’s the bigger one” is more than a yes.
const UNSURE = /\b(don['’]?t|do not) (know|remember|see|have)|no (idea|clue)|not sure|dunno|photo|picture|camera|show you|you (see|look)|look at|^\W*no\W*$/i;
const WHICH_BRAND = 'What brand and model is it? If you don’t know, I can look at a photo.', WHICH_MODEL = 'Which model is it? If you don’t know, I can look at a photo.';
const SHOW_IT = 'No problem. Show me the product, its label or its box.';
/** What is it and what do you want? By voice, or with the form. */
function intake({ mode, item: named = '', goal = '', known = 'nothing', say = '' }) {
  page(mode);
  const item = h('input', { type: 'text', id: 'what', value: named, placeholder: 'Brand, product and model', autocomplete: 'off' });
  const problem = h('input', { type: 'text', id: 'problem', value: goal, placeholder: mode === 'repair' ? 'It won’t turn on' : 'Use it for the first time', autocomplete: 'off' });
  const manual = h('input', { type: 'file', id: 'manual', accept: 'application/pdf' });
  const about = () => ({ mode, item: item.value.trim(), problem: problem.value.trim() });
  const begin = async (guideId) => {
    const at = visit, file = manual.files[0];
    orb.set('thinking', 'Starting');
    const { jobId } = await api('start', { ...about(), guideId, manual: file && !guideId ? await base64(file) : undefined });
    still(at); waiting(jobId, Boolean(guideId), about());
  };
  const choose = (guideId) => run(() => begin(guideId));
  /** Looks for an expert first, then offers it aloud. */
  const search = async () => {
    if (!item.value.trim()) throw new Error('Tell me what you have first.');
    orb.set('thinking', 'Looking in the library'); note.replaceChildren();
    const at = visit; let guides = [], lost = null;
    try { ({ guides } = await api('find', about())); } catch (e) { if (e.status === 401) throw e; lost = e; }
    still(at);
    if (!guides.length) { if (lost) console.warn(lost.message); return begin(null); }
    note.replaceChildren(h('h2', {}, 'Is yours one of these?'), h('div', { className: 'cards' }, guides.map((g) => card(g, () => choose(g.guideId)))),
      h('button', { type: 'button', className: 'wide', onclick: () => choose(null) }, 'No, make me a new guide'));
    note.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    const answer = await converse(orb, `Someone has already shared a guide for ${guides[0].item}: ${guides[0].title}. Shall I use what they learned? Say yes, or say no for a new guide.`);
    if (agrees(answer)) return begin(guides[0].guideId);
    if (NO.test(answer)) return begin(null);
    await understand(answer);
  };
  const understand = async (text) => {
    const at = visit;
    orb.set('thinking', 'Thinking'); note.replaceChildren(h('p', { className: 'heard' }, `“${text}”`));
    const r = await api('ask', { text, before: { mode, item: item.value, goal: problem.value } }); still(at);
    mode = r.mode; item.value = r.item; problem.value = r.goal; band(mode);
    return settle(r);
  };
  const talk = async (line) => {
    const answer = await converse(orb, line);
    if (item.value.trim() && agrees(answer)) return search();
    if (!seen && /\b(photo|picture|camera|show you)\b/i.test(answer)) return identify(answer);
    // Names are easy to mishear, so after two wrong tries it asks to see it.
    if (++wrong === 2 && !seen) return identify(answer);
    return understand(answer);
  };
  let asked = false, seen = false, wrong = 0;
  /** Makes sure the brand and model are known, or that it asked once. Then it says back what it understood. */
  const settle = async (r) => {
    if (r.known === 'model' || asked) return talk(r.say);
    asked = true;
    const answer = await converse(orb, r.known === 'brand' ? WHICH_MODEL : WHICH_BRAND);
    return UNSURE.test(answer) ? identify(answer) : understand(answer);
  };
  /** Works out the item from a photo of it, its label or its box. Without one, it goes on with what it was told. */
  const identify = async (heard = '') => {
    asked = seen = true;
    const at = visit; let open = true;
    const listening = speak(SHOW_IT, orb).then(async () => {
      while (open) { const text = await hearOnce(orb).catch((e) => { if (e) throw e; return ''; }); still(at); if (open) cameraWords(text); }
    }).catch(() => {});
    const file = await takePhoto('The product, its label or its box. Say “take it”, or “I can’t”', true);
    open = false; hush(); once?.stop(); await listening; still(at);
    if (!file) return understand(`${heard} I can’t send a photo, so go on with what you know.`.trim());
    return read(file);
  };
  const read = async (file) => {
    const at = visit;
    orb.set('looking', 'Looking at your photo');
    const r = await api('label', { photo: (await shrink(file)).base64, item: item.value, goal: problem.value }); still(at);
    if (r.found && r.item) { item.value = r.item; return talk(`It looks like this is ${r.item}. Is that right?`); }
    return item.value.trim() ? talk(`I can’t tell from that photo, but that’s fine. We’ll go on with ${item.value.trim()}. Is that right?`) : talk('I can’t tell from that photo. What is it?');
  };
  const first = say || (mode === 'repair' ? 'What is broken, and what’s wrong with it?' : 'What do you want to set up?');
  const { orb, note, run, quiet } = talker(() => talk(item.value.trim() ? `${item.value.trim()}. ${problem.value.trim()}. Is that right?` : first));
  const snap = h('button', { type: 'button', onclick: async () => {
    quiet();
    const at = visit, file = await takePhoto('The product, its label or its box'); if (!file || at !== visit) return;
    seen = asked = true; run(() => read(file));
  } }, 'Find it with a photo');
  show(h('form', { className: 'intake', onsubmit: (e) => { e.preventDefault(); run(search); } },
    h('h1', {}, mode === 'repair' ? 'Let’s fix it' : 'Let’s set it up'), orb.view, note,
    h('label', { htmlFor: 'what' }, 'What you have'), item, snap,
    h('label', { htmlFor: 'problem' }, mode === 'repair' ? 'What’s wrong, or what you want to do' : 'What you want to do'), problem,
    h('details', {}, h('summary', {}, 'I have the manual as a PDF'), manual),
    h('button', { type: 'submit', className: 'go wide' }, 'Start')));
  for (const box of [item, problem]) box.onfocus = quiet; // Typing takes over from talking.
  run(() => (say ? settle({ known, say }) : talk(first)));
}
async function waiting(jobId, expert, about) {
  const at = page(about.mode, about.item);
  const orb = new Orb(hush); orb.set('thinking', expert ? 'Copying an expert that has done this before' : 'Starting a private Sprite for this job');
  show(h('div', { className: 'home' }, h('h1', {}, 'Getting your copy ready'), orb.view));
  const said = soundOn() && speak(expert ? 'Great. I’m getting your own copy of that expert.' : 'Great. I’m getting your own copy ready.').catch(() => {});
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    if (at !== visit) return;
    let j; try { j = await api(`job?id=${jobId}`); } catch (e) { j = { status: 'failed', error: e.message }; }
    if (at !== visit) return;
    if (j.status === 'ready') { const job = { ...about, url: j.url }; remember(job); await said; if (at !== visit) return; location.hash = jobHash(job); return; }
    if (j.status === 'failed') { show(h('h1', {}, 'That didn’t start'), fail(j.error), h('button', { onclick: () => home() }, 'Back')); return speak(`That didn’t start. ${j.error}`).catch(() => {}); }
  }
}
/** The job runs on its own Sprite, but the person stays on this page, so the sound and the microphone stay allowed. */
async function openJob(url) {
  const j = jobs().find((x) => x.url.split('#')[0] === url); if (!j) return home();
  const at = page(j.mode, j.item);
  show(h('p', { className: 'dim', role: 'status' }, 'Opening your job…'));
  here = { base: new URL(url, location.href).href, key: new URLSearchParams(new URL(j.url, location.href).hash.slice(1)).get('key') };
  try { const s = await api('state'); if (at === visit) { S = s; checkVersion(); startJob(); } } catch (e) {
    if (at !== visit) return;
    if (!e.status) return location.assign(j.url); // Made before jobs could open here, so it opens on its own page.
    show(h('h1', {}, 'I can’t open this job'), fail(e), h('button', { onclick: route }, 'Try again'));
  }
}

// ---------- the job ----------
let turns = 0;
let S, ears = null, orb, mood = 'off', photoView = null, last = null, shareView = null;
const MOODS = { off: 'Tap to talk', listening: 'Listening', hearing: 'I hear you', thinking: 'Thinking', looking: 'Looking at your photo', speaking: 'Speaking. Tap to skip', paused: 'Paused. Tap to talk', camera: 'Camera is open' };
function setMood(m) {
  mood = m;
  orb?.set(m, MOODS[m]);
  for (const b of dock.querySelectorAll('.keys button')) b.disabled = m === 'thinking' || m === 'looking';
  ears?.mute(!['listening', 'hearing', 'camera'].includes(m));
}
function tapOrb() {
  if (mood === 'off') return startTalking();
  if (mood === 'speaking') return hush();
  if (mood === 'paused') return setMood('listening');
  if (mood === 'listening' || mood === 'hearing') setMood('paused');
}
function dockView() {
  if (dock.childElementCount) return;
  orb = new Orb(tapOrb);
  dock.append(orb.view, h('div', { className: 'keys' },
    h('button', { type: 'button', className: 'key', onclick: () => $('#all').showModal() }, icon('list'), 'Steps'),
    h('button', { type: 'button', className: 'key shoot', id: 'shoot', onclick: () => photo() }, icon('camera'), 'Photo'),
    h('button', { type: 'button', className: 'key', onclick: () => say(S.phase === 'confirm' ? 'yes' : 'done') }, icon('check'), 'Done')));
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
    h('ol', { className: 'toc' }, S.plan.steps.map((s, i) => h('li', { className: i === S.step ? 'now' : i < S.step ? 'past' : '' }, h('button', { type: 'button', onclick: () => { box.close(); say(`go to step ${i + 1}`); } }, s.title)))), sources(), h('p', { className: 'dim' }, versionText)));
  document.body.append(box);
}

function jobView() {
  band(S.mode, S.item);
  if (S.phase === 'planning') {
    if (S.error) return show(h('h1', {}, 'I couldn’t write the guide'), fail(S.error), h('button', { className: 'go', onclick: async () => { S = await api('retry', {}); S.error = null; startJob(); } }, 'Try again'));
    if (!$('#reading')) { const o = new Orb(hush); o.set('thinking', 'This can take up to a minute'); show(h('div', { className: 'home', id: 'reading' }, h('h1', {}, 'Working out the steps'), o.view)); }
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

/** What the job said, aloud. Pausing keeps it quiet. */
async function play(b64) {
  if (!b64 || mood === 'paused') return;
  setMood('speaking');
  await sound(b64, orb);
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
  const turn = ++turns;
  if (mood === 'speaking') { hush(); await new Promise((r) => setTimeout(r, 400)); }
  if (['thinking', 'looking', 'speaking'].includes(mood)) return;
  const at = visit, wasStep = S.step;
  setMood(kind);
  try {
    const r = await fn(); still(at);
    S = r.state; if (S.step !== wasStep || r.newGuide) photoView = null;
    if (r.photoId) await markPhoto(r);
    if (r.say) last = { heard: r.heard, say: r.say, error: r.voiceError && `I can’t speak right now. ${r.voiceError}` };
    still(at); jobView(); if (r.photoId) main.querySelector('figure')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    $('#live').textContent = r.audio ? '' : r.say ?? '';
    if (r.askPhoto && mood !== 'paused' && turn === turns) return photo(play(r.audio), r.askPhoto); // The camera opens while it is still talking.
    await play(r.audio);
  } catch (e) {
    if (at !== visit) return;
    last = { error: e.message }; jobView();
    try { setMood('speaking'); await speak(e.message, orb); } catch { return; }
  }
  if (mood !== 'paused') setMood(S.phase === 'done' ? 'paused' : ears?.node ? 'listening' : 'off');
}
const say = (text) => exchange('thinking', () => api('turn', { text }));

async function clip(c) {
  if (mood === 'camera') { // Hands-free shutter. These words are only for the camera, so they don't go to the guide.
    const { text } = await api('listen', c, 'audio/wav').catch(() => ({}));
    cameraWords(text);
    return;
  }
  setMood('listening'); exchange('thinking', () => api('turn', c, 'audio/wav'));
}
/** Speaks first. The microphone question can wait on the screen meanwhile. */
function startTalking() {
  const at = visit;
  const mine = ears = new Ears({ onLevel: (v) => { orb.level = v; }, onStart: () => mood === 'listening' && setMood('hearing'), onClip: (c) => (c ? clip(c) : mood === 'hearing' && setMood('listening')) });
  ears.mute(true);
  ears.open().then(() => { if (at !== visit) mine.close(); else if (mood === 'off') setMood('listening'); }, () => {
    mine.close(); if (at !== visit) return;
    ears = null; last = { ...last, error: 'I can’t use the microphone, so I can’t hear you. You can still type, send photos and use the buttons.' }; jobView();
  });
  navigator.wakeLock?.request('screen').catch(() => {});
  exchange('thinking', () => api('hello', {}));
}
/** Opens the camera. `talking` is what Easyfix is still saying, and it only listens for “take it” after that. */
async function photo(talking, asked) {
  if (shutter || ['thinking', 'looking'].includes(mood)) return;
  if (mood === 'speaking' && !talking) { hush(); await new Promise((r) => setTimeout(r, 400)); }
  const at = visit, hears = Boolean(ears?.node); let open = true;
  Promise.resolve(talking).catch(() => {}).then(() => { if (open && at === visit) setMood('camera'); });
  const file = await takePhoto(hears ? `Say “take it”${asked ? ', or “I can’t”' : ' or tap the button'}` : '', Boolean(asked));
  open = false;
  if (at !== visit) return;
  hush(); setMood(hears ? 'listening' : 'off');
  if (!file) return asked && say(asked === 'check' ? 'Sorry, I can’t' : 'I can’t send a photo. Tell me in words, without repeating the step.');
  exchange('looking', async () => {
    const { canvas, base64: b } = await shrink(file);
    const r = await api('photo', { photo: b });
    if (r.photoId) sent.set(r.photoId, canvas);
    return r;
  });
}

async function doneView() {
  const at = visit;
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
      button.disabled = true; button.textContent = 'Sharing…'; note.replaceChildren(); speak('Sharing it now.').catch(() => {});
      try { const r = await api('share', { manual: Boolean(manual?.checked), photos: picks.filter((p) => p.tick.checked).map((p) => ({ id: p.id, marked: p.canvas.toDataURL('image/jpeg', 0.88).split(',')[1] })) }); if (at !== visit) return; S.shared = r.shared; doneView(); speak('Shared. Thank you. The next person with this starts from what you learned.').catch(() => {}); } catch (e) { if (at !== visit) return; note.replaceChildren(fail(e)); speak(e.message).catch(() => {}); button.disabled = false; button.textContent = 'Share this guide'; }
    } }, 'Share this guide');
    if (at !== visit) return;
    shareView = h('div', {}, start, h('p', {}, 'Share it so the next person starts with what you learned? This text is shared, plus anything you tick. Our conversation never is.'), h('pre', { tabIndex: 0 }, markdown),
      picks.length > 0 && [h('h2', {}, 'Photos to include'), h('div', { className: 'pick' }, picks.map((p) => p.view))],
      manual && h('p', { className: 'pick-one' }, h('label', {}, manual, ' Save the manual to Box too')), h('div', { style: 'height:18px' }), button, note, h('p', { className: 'dim', style: 'margin-top:14px' }, 'Not now? Just close this page. Your copy stays private.'));
    show(shareView);
  } catch (e) { if (at === visit) show(start, fail(e)); }
}
const READING = 'I’m working out the steps. This can take up to a minute.', STILL_READING = 'Still reading. I’m checking the details so we get it right.';
/** Opens a job, or comes back to it. With the sound on it starts talking by itself. Otherwise the first tap starts it. */
async function startJob() {
  const at = visit;
  jobView();
  if (S.phase === 'done') return;
  if (S.phase === 'planning' && !S.error) {
    if (soundOn()) speak(READING).catch(() => {});
    for (let i = 1; S.phase === 'planning' && !S.error; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      if (at !== visit) return;
      if (i === 16 && soundOn()) speak(STILL_READING).catch(() => {});
      const s = await api('state').catch(() => null); if (at !== visit) return; if (s) S = s;
    }
    jobView();
  }
  if (S.error) return soundOn() && speak(`I couldn’t write the guide. ${S.error}`).catch(() => {});
  while (playing) { await new Promise((r) => setTimeout(r, 100)); if (at !== visit) return; }
  if (soundOn()) startTalking(); else orb.set('off', 'Tap to start. I’ll talk you through it', 'Start');
}

function route() {
  here = front;
  const at = new URLSearchParams(location.hash.slice(1));
  if (at.has('job')) openJob(at.get('job')); else if (at.has('guide')) guidePage(at.get('guide')); else if (at.has('library')) libraryPage(); else home();
  if (!at.has('job')) checkVersion();
}
async function boot() {
  try {
    S = await api('state');
    $('#to-library').hidden = S.role === 'expert';
    if (S.role === 'main') {
      addEventListener('hashchange', route);
      $('#brand').onclick = () => { if (!location.hash) home(); };
      return route();
    }
    if (S.role === 'expert') { band(S.guide.mode); $('#brand').removeAttribute('href'); return show(h('h1', {}, S.guide.item), h('p', { className: 'dim' }, S.guide.title), stepList(S.guide.steps)); }
    homeUrl = S.home; startJob();
  } catch (e) { if (e.status === 401) askCode(Boolean(front.key)); else show(h('h1', {}, 'Easyfix isn’t answering'), fail(e), h('button', { onclick: boot }, 'Try again')); }
}
boot();
