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
async function wakeAudio() { audio ??= new AudioContext(); if (audio.state !== 'running') await audio.resume(); return audio; }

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
    if (this.quiet > 900 || this.clip.length * ms > 25_000) {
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

// ---------- photos ----------
function takePhoto() {
  return new Promise((resolve) => {
    const c = $('#camera'); c.value = '';
    c.onchange = () => resolve(c.files[0] ?? null); c.oncancel = () => resolve(null);
    c.click();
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

function band(mode, item) {
  document.body.dataset.mode = mode ?? '';
  $('#mode').textContent = mode === 'repair' ? 'Repairing' : mode === 'setup' ? 'Setting up' : 'Easyfix';
  $('#item').textContent = item ?? '';
}

// ---------- front page ----------
function askCode(wrong) {
  band();
  const input = h('input', { type: 'password', id: 'code', autocomplete: 'current-password' });
  show(h('h1', {}, 'Enter the access code'), wrong && fail('That code didn’t work.'),
    h('form', { className: 'stack', onsubmit: (e) => { e.preventDefault(); key = input.value.trim(); localStorage.setItem(slot, key); boot(); } }, h('label', { htmlFor: 'code' }, 'Access code'), input, h('button', { className: 'go' }, 'Continue')));
}
const jobs = () => JSON.parse(localStorage.getItem('easyfix:jobs') ?? '[]');
const remember = (job) => localStorage.setItem('easyfix:jobs', JSON.stringify([job, ...jobs()].slice(0, 5)));
function front(state) {
  band();
  show(h('h1', {}, 'What are we doing today?'), h('p', {}, 'I’ll talk you through it, one step at a time, while your hands are busy.'),
    h('div', { className: 'pair' }, h('button', { className: 'choice setup', onclick: () => intake('setup') }, 'Set up'), h('button', { className: 'choice repair', onclick: () => intake('repair') }, 'Repair')),
    jobs().length > 0 && [h('h2', {}, 'Your jobs'), h('div', { className: 'stack' }, jobs().map((j) => h('a', { className: 'btn', href: j.url }, `${j.mode === 'repair' ? 'Repair' : 'Set up'}: ${j.item}`)))],
    state.guides.length > 0 && h('h2', {}, 'Experts others have made'),
    state.guides.length > 0 && h('ul', {}, state.guides.map((g) => h('li', {}, `${g.item}: ${g.title}`))));
}
function intake(mode) {
  band(mode);
  const item = h('input', { type: 'text', id: 'what', placeholder: 'Brand, product and model', autocomplete: 'off' });
  const problem = h('textarea', { id: 'problem', rows: 2 });
  const manual = h('input', { type: 'file', id: 'manual', accept: 'application/pdf' });
  const note = h('div', { 'aria-live': 'polite' });
  const busy = async (button, words, fn) => {
    const old = button.textContent; button.disabled = true; button.textContent = words; note.replaceChildren();
    try { await fn(); } catch (e) { note.replaceChildren(fail(e)); } finally { button.disabled = false; button.textContent = old; }
  };
  const talk = h('button', { type: 'button', onclick: () => busy(talk, 'Listening…', async () => {
    let ears;
    try {
      const clip = await new Promise((ok, no) => { ears = new Ears({ onClip: (c) => c && ok(c) }); ears.open().catch(() => no(new Error('Allow the microphone, or type it instead.'))); setTimeout(() => no(new Error('I didn’t hear anything. Try again.')), 15_000); });
      const r = await api('listen', clip, 'audio/wav');
      if (!r.text) throw new Error('I didn’t catch that. Try again.');
      item.value = r.text;
    } finally { ears?.close(); }
  }) }, 'Say it');
  const snap = h('button', { type: 'button', onclick: async () => {
    const file = await takePhoto(); if (!file) return;
    busy(snap, 'Reading…', async () => {
      const r = await api('label', { photo: (await shrink(file)).base64 });
      if (r.item) item.value = r.item;
      note.replaceChildren(h('p', { className: 'lesson' }, r.readable ? `I read the model as ${r.model}. Check that it’s right.` : 'I couldn’t read the model number. Try a closer photo, or type it.'));
    });
  } }, 'Photo of label');
  const go = h('button', { type: 'submit', className: 'go wide' }, 'Find help');
  const about = () => ({ mode, item: item.value.trim(), problem: problem.value.trim() });
  const begin = async (guideId) => {
    const file = manual.files[0];
    const { jobId } = await api('start', { ...about(), guideId, manual: file && !guideId ? await base64(file) : undefined });
    waiting(jobId, Boolean(guideId), about());
  };
  show(h('form', { onsubmit: (e) => { e.preventDefault(); busy(go, 'Looking for an expert…', async () => {
    if (!item.value.trim()) throw new Error('Say or type what you have first.');
    let guides = [], problemFinding = null;
    try { ({ guides } = await api('find', about())); } catch (e) { if (e.status === 401) throw e; problemFinding = e; }
    if (!guides.length && !problemFinding) return begin(null);
    note.replaceChildren(
      problemFinding ? fail(`I couldn’t search the library. ${problemFinding.message}`) : h('h2', {}, 'Is yours one of these?'),
      h('div', { className: 'stack' }, guides.map((g) => { const b = h('button', { type: 'button', className: 'wide', onclick: () => busy(b, 'Starting…', () => begin(g.guideId)) }, `${g.item}${g.lessons ? `, with ${g.lessons} lesson${g.lessons > 1 ? 's' : ''} learned` : ''}`); return b; }),
        (() => { const b = h('button', { type: 'button', className: 'wide', onclick: () => busy(b, 'Starting…', () => begin(null)) }, guides.length ? 'No, start from the manual' : 'Start from the manual'); return b; })()));
    note.scrollIntoView({ block: 'nearest' });
  }); } },
    h('h1', {}, mode === 'repair' ? 'What needs fixing?' : 'What are you setting up?'),
    h('label', { htmlFor: 'what' }, 'What you have'), item,
    h('div', { className: 'pair', style: 'margin-top:12px' }, talk, snap),
    mode === 'repair' && [h('label', { htmlFor: 'problem' }, 'What’s wrong with it'), problem],
    h('label', { htmlFor: 'manual' }, 'Manual as a PDF, if you have it'), manual,
    h('p', { className: 'dim', style: 'margin-top:6px' }, 'Without one, I look for it online.'),
    go, note));
}
async function waiting(jobId, expert, { item, mode }) {
  show(h('h1', {}, 'Getting your own copy ready'), h('p', { role: 'status' }, expert ? 'I’m copying an expert that has done this before.' : 'I’m starting a private Sprite for this job.'));
  for (;;) {
    await new Promise((r) => setTimeout(r, 1200));
    let j; try { j = await api(`job?id=${jobId}`); } catch (e) { show(fail(e)); return; }
    if (j.status === 'ready') { remember({ item, mode, url: j.url }); return location.assign(j.url); }
    if (j.status === 'failed') return show(h('h1', {}, 'That didn’t start'), fail(j.error), h('button', { onclick: () => boot() }, 'Back'));
  }
}

// ---------- the job ----------
let S, ears, mood = 'off', photoView = null, last = null, playing = null, shareView = null;
const MOODS = { off: 'Microphone is off', listening: 'Listening', hearing: 'I hear you', thinking: 'Thinking', looking: 'Looking at your photo', speaking: 'Speaking', paused: 'Paused' };
function setMood(m) {
  mood = m; const s = $('#words'); if (s) s.textContent = MOODS[m];
  $('#shoot')?.toggleAttribute('disabled', m === 'thinking' || m === 'looking');
  $('#skip')?.toggleAttribute('hidden', m !== 'speaking');
  ears?.mute(!['listening', 'hearing'].includes(m));
  if (m !== 'listening' && m !== 'hearing') level(0);
}
function level(v) { document.querySelectorAll('#meter i').forEach((b, i) => b.style.setProperty('--v', v * [0.6, 1, 0.8, 0.5][i])); }

function dockView() {
  if (dock.childElementCount) return;
  const pause = h('button', { type: 'button', id: 'pause', onclick: () => { if (mood === 'off') return; if (mood === 'paused') { setMood('listening'); pause.textContent = 'Pause'; } else { playing?.stop(); setMood('paused'); pause.textContent = 'Resume'; } } }, 'Pause');
  dock.append(h('div', {},
    h('div', { id: 'status' }, h('span', { id: 'meter' }, h('i'), h('i'), h('i'), h('i')), h('span', { id: 'words' }, MOODS[mood]), h('button', { id: 'skip', type: 'button', hidden: true, style: 'margin-left:auto;min-height:44px;padding:6px 14px', onclick: () => playing?.stop() }, 'Skip')),
    h('div', { className: 'pair' }, h('button', { type: 'button', className: 'go', id: 'shoot', onclick: photo }, 'Show a photo'), pause)));
  dock.hidden = false;
}

function jobView() {
  band(S.mode, S.item);
  if (S.phase === 'planning') return show(h('h1', {}, S.error ? 'I couldn’t write the guide' : 'Reading up on it'),
    S.error ? [fail(S.error), h('button', { className: 'go', onclick: async () => { S = await api('retry', {}); S.error = null; jobView(); poll(); } }, 'Try again')] : h('p', { role: 'status' }, 'I’m going through the manual and the safety steps. This can take a minute.'));
  if (mood === 'off' && S.phase !== 'done') return show(
    h('h1', {}, S.plan.title), S.fromExpert && h('p', { className: 'lesson' }, 'This guide comes from someone who already did it.'),
    S.plan.basis === 'general' && h('p', { className: 'warn' }, 'I didn’t find a manual for this. The steps are general, so compare them with yours.'),
    h('p', {}, `${S.plan.steps.length} steps. The microphone stays on while we work, so you can just talk. Say “done” when a step is finished.`),
    h('button', { className: 'go wide', onclick: startTalking }, S.step ? 'Continue talking' : 'Start talking'), sources());
  if (S.phase === 'done') return doneView();
  const st = S.plan.steps[S.step];
  dockView();
  show(
    h('div', { className: 'bar', role: 'img', 'aria-label': `Step ${S.step + 1} of ${S.plan.steps.length}` }, S.plan.steps.map((_, i) => h('i', { className: i <= S.step ? 'on' : '' }))),
    S.phase === 'halted' && h('p', { className: 'warn halt', role: 'alert' }, 'Stopped for safety. Say “it is safe” when you want to go on.'),
    h('h1', {}, st.title),
    photoView,
    h('p', { className: 'say' }, st.say),
    S.phase === 'confirm' && h('div', { className: 'warn' }, h('p', {}, st.check), h('div', { className: 'pair' }, h('button', { onclick: () => say('yes') }, 'Yes'), h('button', { onclick: () => say('no') }, 'No'))),
    !photoView && (st.photos ?? []).slice(-1).map(earlier),
    (st.lessons ?? []).map((l) => h('p', { className: 'lesson' }, h('b', {}, l.kind === 'mistake' ? 'Someone got stuck here. ' : 'Tip. '), l.text)),
    last && h('div', { className: 'talk' }, last.heard && h('p', { className: 'me' }, `You: ${last.heard}`), last.say && h('p', {}, last.say), last.error && fail(last.error)),
    h('details', {}, h('summary', {}, 'All steps, or type instead'),
      h('form', { className: 'stack', onsubmit: (e) => { e.preventDefault(); const t = e.target.elements.typed.value.trim(); if (t) say(t); } }, h('label', { htmlFor: 'typed' }, 'Type to Easyfix'), h('input', { type: 'text', id: 'typed', name: 'typed', autocomplete: 'off' }), h('button', {}, 'Send')),
      h('ol', {}, S.plan.steps.map((s) => h('li', {}, s.title))), sources()));
}
/** A photo somebody marked on an earlier job. Kept after the first load, because the page redraws on every turn. */
const loaded = new Map();
function earlier({ file, label }) {
  if (!loaded.has(file)) {
    const img = h('img', { className: 'shot', alt: `${label}, circled in a photo from someone who did this before` });
    loaded.set(file, h('figure', {}, img, h('figcaption', {}, `${label}, from someone who did this before`)));
    api(`shared-photo?id=${file}`).then((r) => { img.src = `data:image/jpeg;base64,${r.photo}`; }, () => loaded.get(file).remove());
  }
  return loaded.get(file);
}
const sources = () => S.plan.sources?.length ? h('p', { className: 'dim' }, 'Based on: ', S.plan.sources.map((s, i) => [i ? ', ' : '', /^https?:/.test(s.url) ? h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title) : s.title]).flat()) : null;

async function play(b64) {
  if (!b64 || mood === 'paused') return;
  const ctx = await wakeAudio();
  const buf = await ctx.decodeAudioData(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer);
  setMood('speaking');
  await new Promise((done) => { playing = ctx.createBufferSource(); playing.buffer = buf; playing.connect(ctx.destination); playing.onended = done; playing.start(); });
  playing = null;
  await new Promise((r) => setTimeout(r, 250)); // Let the room go quiet, so it doesn't hear itself.
}
/** Send something, show the answer, speak it, then listen again. */
async function exchange(kind, fn) {
  if (['thinking', 'looking', 'speaking'].includes(mood)) return;
  const wasStep = S.step;
  setMood(kind);
  try {
    const r = await fn();
    S = r.state; if (S.step !== wasStep) photoView = null;
    if (r.say || r.heard) last = { heard: r.heard, say: r.say, error: r.voiceError && `I can’t speak right now. ${r.voiceError}` };
    r.after?.();
    jobView(); $('#live').textContent = r.audio ? '' : r.say ?? '';
    if (r.audio) await play(r.audio);
  } catch (e) { last = { error: e.message }; jobView(); }
  if (mood !== 'paused') setMood(S.phase === 'done' ? 'paused' : 'listening');
}
const say = (text) => exchange('thinking', () => api('turn', { text }));

async function startTalking() {
  try {
    ears = new Ears({ onLevel: level, onStart: () => mood === 'listening' && setMood('hearing'), onClip: (c) => (c ? (setMood('listening'), exchange('thinking', () => api('turn', c, 'audio/wav'))) : setMood('listening')) });
    ears.mute(true);
    await ears.open();
  } catch (e) { ears?.close(); ears = null; last = { error: `I can’t use the microphone (${e.message}). You can still type and send photos.` }; }
  navigator.wakeLock?.request('screen').catch(() => {});
  mood = 'listening';
  exchange('thinking', () => api('hello', {}));
}
async function photo() {
  if (mood === 'off') return;
  const file = await takePhoto();
  await wakeAudio();
  if (!file) return;
  if (mood === 'speaking') { playing?.stop(); await new Promise((r) => setTimeout(r, 400)); }
  if (mood === 'paused') $('#pause').click();
  exchange('looking', async () => {
    const { canvas, base64: b } = await shrink(file);
    const r = await api('photo', { photo: b });
    r.after = () => {
      if (r.box) circle(canvas, r.box);
      canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', r.box ? `Your photo with the ${r.label} circled` : 'Your photo');
      photoView = h('figure', {}, canvas, h('figcaption', {}, r.box ? r.label : 'I couldn’t mark the part in this photo'));
    };
    return r;
  });
}

async function doneView() {
  dock.hidden = true; ears?.close(); ears = null;
  if (S.shared) return show(h('h1', {}, 'Shared. Thank you.'), h('p', {}, 'The next person with this item starts from what you learned.'), h('p', {}, h('a', { href: S.shared.folder, target: '_blank', rel: 'noopener noreferrer' }, 'See the guide in Box')));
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
async function poll() { while (S.phase === 'planning' && !S.error) { await new Promise((r) => setTimeout(r, 2000)); try { S = await api('state'); } catch { continue; } } jobView(); }

async function boot() {
  try {
    S = await api('state');
    if (S.role === 'main') return front(S);
    if (S.role === 'expert') { band(S.guide.mode, S.guide.item); return show(h('h1', {}, S.guide.title), h('ol', {}, S.guide.steps.map((s) => h('li', {}, h('b', {}, `${s.title}. `), s.say, (s.lessons ?? []).map((l) => h('p', { className: 'lesson' }, l.text)))))); }
    jobView(); if (S.phase === 'planning') poll();
  } catch (e) { if (e.status === 401) askCode(Boolean(key)); else show(h('h1', {}, 'Easyfix isn’t answering'), fail(e), h('button', { onclick: boot }, 'Try again')); }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && audio && audio.state !== 'running') audio.resume().catch(() => {}); });
boot();
