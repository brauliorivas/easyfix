// The rules of a job. Plain code owns the step order and the safety gates, whatever the model says.
const DANGER = /\b(smok(e|ing)|sparks|sparking|electric shock|(got|was|been) (a )?shock(ed)?|on fire|flames?|burning|smells? (of |like )?(gas|burn\w*)|gas leak|bleeding|electrocut\w*)\b/i;
const DENIED = /\b(no|not|without|isn'?t|aren'?t|wasn'?t|never|any)\b[^.!?]{0,18}$/i;
const YES = /^\W*(yes|yeah|yep|yup|correct|confirmed|it is|it does|i did|i have|all good|sure|affirmative)\b/i;
const NO = /^\W*(no|nope|not yet|wait|hold on|it isn'?t|it doesn'?t|i didn'?t|i haven'?t)\b/i;
const DONE = /^\W*(okay|ok|alright)?\W*(i'?m |it'?s |that'?s |all )?(done|next( step| one)?|finished|ready|got it done)( now)?\W*$/i;
const REPEAT = /^\W*(please )?(repeat( that)?|say (that|it) again|again|what\??|pardon|sorry\?)\W*$/i;
const SAFE = /\b((it'?s|it is|i'?m|i am|we'?re|everything'?s|everything is|all) (now )?safe|safe now)\b/i;

export const isDanger = (t) => { const m = DANGER.exec(t); return Boolean(m) && !DENIED.test(t.slice(0, m.index)); };

export function newJob({ mode, item, problem = '', guideId = null, plan = null }) {
  const job = { mode, item, problem, guideId, plan: null, phase: 'planning', step: 0, log: [], lessons: [], photos: [], shared: null, startedAt: new Date().toISOString() };
  if (plan) begin(job, plan);
  return job;
}

const POWER = { title: 'Make it safe', say: "First, make sure it is switched off and disconnected from power. We'll connect power later, only when a step needs it.", check: 'Is it switched off and disconnected from power?', part: 'power switch and plug', hazard: 'electric', gate: true };

export function begin(job, plan) {
  const steps = plan.steps.map((s) => ({ lessons: [], ...s }));
  if (plan.powered && !steps[0]?.gate) steps.unshift({ ...POWER, lessons: [] });
  job.plan = { ...plan, steps };
  job.phase = 'guiding'; job.step = 0;
}

export function stepSpeech(job, { again = false } = {}) {
  const s = job.plan.steps[job.step];
  const warn = !again ? (s.lessons ?? []).slice(0, 2).map((l) => (l.kind === 'mistake' ? `Watch out, someone before you had trouble here. ${l.text}` : `A tip from someone who did this. ${l.text}`)) : [];
  return [`Step ${job.step + 1} of ${job.plan.steps.length}. ${s.say}`, ...warn].join(' ');
}

function advance(job, confirmed) {
  const s = job.plan.steps[job.step];
  if (s.hazard !== 'none' && !confirmed) { job.phase = 'confirm'; return `Quick safety check. ${s.check} Say yes or no.`; }
  if (job.step + 1 >= job.plan.steps.length) {
    job.phase = 'done';
    return `That was the last step. Your ${job.mode === 'repair' ? 'repair' : 'setup'} is finished. On the screen, you can choose whether to share what we learned with the next person.`;
  }
  job.step++; job.phase = 'guiding';
  return `Good. ${stepSpeech(job)}`;
}

function halt(job) {
  job.phase = 'halted';
  return "Stop and move back. If you can do it safely, cut the power at the outlet or the breaker, and don't touch it if it's wet. If anyone is hurt or there's a fire, call emergency services now. Tell me it is safe when you want to go on.";
}

function learn(job, lesson) {
  if (lesson?.text) job.lessons.push({ step: job.step, kind: lesson.kind, text: lesson.text.slice(0, 300) });
}

/** One spoken turn. `think` asks the model and is only called when plain code can't settle it. Returns what to say, or null for silence. */
export async function hear(job, text, think) {
  text = text.trim();
  if (!text) return { say: null };
  if (job.phase === 'planning') return { say: "I'm still reading up on it. One moment." };
  const reply = (say, extra = {}) => { job.log.push({ who: 'person', text }); if (say) job.log.push({ who: 'easyfix', text: say }); job.log = job.log.slice(-60); return { say, ...extra }; };

  if (isDanger(text)) return reply(halt(job));
  if (job.phase === 'halted') {
    if (!SAFE.test(text)) return reply("We're stopped. Tell me it is safe when you want to go on.");
    job.phase = 'guiding';
    return reply(`Okay. Only go on if the cause is fixed. If you aren't sure, stop here and contact the maker. ${stepSpeech(job, { again: true })}`);
  }
  if (job.phase === 'done') return reply(null);
  if (job.phase === 'confirm') {
    if (NO.test(text)) { job.phase = 'guiding'; return reply(`No problem, take your time. ${stepSpeech(job, { again: true })}`); }
    if (YES.test(text)) return reply(advance(job, true));
  } else if (DONE.test(text)) return reply(advance(job, false));
  if (REPEAT.test(text)) return reply(job.phase === 'confirm' ? job.plan.steps[job.step].check : stepSpeech(job));

  const t = await think(text);
  switch (t.intent) {
    case 'not_for_me': return { say: null };
    case 'danger': return reply(halt(job));
    case 'done': learn(job, t.lesson); return reply(advance(job, false));
    case 'repeat': return reply(stepSpeech(job));
    case 'back': job.phase = 'guiding'; job.step = Math.max(0, job.step - 1); return reply(`Going back. ${stepSpeech(job, { again: true })}`);
    default:
      learn(job, t.lesson);
      return reply([t.say, t.ask_photo ? 'Tap the camera button and show me.' : ''].filter(Boolean).join(' ') || stepSpeech(job, { again: true }), { askPhoto: t.ask_photo });
  }
}

export function seen(job, r) {
  learn(job, r.lesson);
  let say = r.say;
  if (r.part_visible && !r.box) say += " I couldn't mark it exactly, so go by my description.";
  if (r.step_status === 'looks_done') say += " When you're happy with it, say done.";
  job.log.push({ who: 'person', text: '[sent a photo]' }, { who: 'easyfix', text: say });
  return say;
}

/** Exactly what is shared: steps and lessons. No conversation, no problem text, and photos only if they were picked. */
export function shareable(job, photos = []) {
  const steps = job.plan.steps.map((s, i) => ({
    ...s, lessons: [...(s.lessons ?? []), ...job.lessons.filter((l) => l.step === i).map(({ kind, text }) => ({ kind, text }))]
      .slice(-6),
    photos: [...(s.photos ?? []), ...photos.filter((p) => p.step === i).map(({ file, label }) => ({ file, label }))].slice(-3),
  }));
  const { item, title, powered, basis, sources } = job.plan;
  return { mode: job.mode, item, title, powered, basis, sources, steps };
}
