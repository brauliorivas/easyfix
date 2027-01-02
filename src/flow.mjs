// The rules of a job. Plain code owns the step order and the safety gates, whatever the model says.
const DANGER = /\b(smok(e|ing)|sparks|sparking|electric shock|(got|was|been) (a )?shock(ed)?|on fire|flames?|burning|smells? (of |like )?(gas|burn\w*)|gas leak|bleeding|electrocut\w*)\b/i;
const DENIED = /\b(no|not|without|isn'?t|aren'?t|wasn'?t|never|any)\b[^.!?]{0,18}$/i;
const YES = /^\W*(yes|yeah|yep|yup|correct|confirmed|it is|it does|i did|i have|all good|sure|affirmative)\b/i;
const NO = /^\W*(no|nope|not yet|wait|hold on|it isn'?t|it doesn'?t|i didn'?t|i haven'?t)\b/i;
const DONE = /^\W*(okay|ok|alright)?\W*(i'?m |it'?s |that'?s |all )?(done|next( step| one)?|finished|ready|got it done)( now)?\W*$/i;
const REPEAT = /^\W*(please )?(repeat( that)?|say (that|it) again|again|what\??|pardon|sorry\?)\W*$/i;
const SAFE = /\b((it'?s|it is|i'?m|i am|we'?re|everything'?s|everything is|all) (now )?safe|safe now)\b/i;
const STUCK = /\b(where (is|are|do|does|did|to|it|its|the|in|on|at|exactly|should|would|can i)|(but|just|exactly|so) where|(can'?t|cannot|can not|couldn'?t) (find|see|locate)|(not sure|don'?t know|no idea) (where|which|what it looks)|point (me|it|that|them|to)\b|help me( out| find| here| with (this|that|it))?( please)?\W*$|help me (out|find)|i'?m (stuck|lost))/i;
const CANT = /\b(can['’]?t|cannot|can not|couldn['’]?t|unable|no (photo|picture|camera)|skip|rather not|don['’]?t (want|have)|without|not now|sorry|continue|go on|move on)\b/i;
const CHECK = ['Nice. Show me how it looks.', 'Great. Let me see it.', "Good. Show me, and I'll check it."];
const TRUST = "I can't tell from this photo, so I'll trust you.";
const SHOW_ME = "Show me, and I'll point it out.";

export const isDanger = (t) => { const m = DANGER.exec(t); return Boolean(m) && !DENIED.test(t.slice(0, m.index)); };

export function newJob({ mode, item, problem = '', guideId = null, plan = null }) {
  const job = { mode, item, problem, guideId, plan: null, phase: 'planning', step: 0, log: [], lessons: [], photos: [], shared: null, startedAt: new Date().toISOString() };
  if (plan) begin(job, plan);
  return job;
}

const POWER = { title: 'Make it safe', say: "First, make sure it is switched off and disconnected from power. We'll connect power later, only when a step needs it.", check: 'Is it switched off and disconnected from power?', part: 'power switch and plug', hazard: 'electric', must_confirm: true, gate: true };

export function begin(job, plan) {
  const steps = plan.steps.map((s) => ({ lessons: [], ...s }));
  if ((plan.unplug_first ?? plan.powered) && !steps[0]?.gate) steps.unshift({ ...POWER, lessons: [] });
  job.plan = { ...plan, steps };
  job.phase = 'guiding'; job.step = 0; job.checked = null; job.awaiting = false;
}

const warnings = (s) => (s.lessons ?? []).slice(0, 2).map((l) => (l.kind === 'mistake' ? `Watch out, someone before you had trouble here. ${l.text}` : `A tip from someone who did this. ${l.text}`));

export function stepSpeech(job, { again = false } = {}) {
  const s = job.plan.steps[job.step];
  const warn = again ? [] : warnings(s);
  return [`Step ${job.step + 1} of ${job.plan.steps.length}. ${s.say}`, ...warn].join(' ');
}

// Guides shared before must_confirm existed only say which steps have a hazard.
const mustConfirm = (s) => s.must_confirm ?? s.hazard !== 'none';

/** They say the step is done. The first time, it asks to see it. `checked` is the step it has already asked about. */
function finish(job) {
  if (job.checked === job.step) return { say: advance(job, false) };
  job.checked = job.step; job.awaiting = true;
  return { say: CHECK[job.step % CHECK.length], askPhoto: 'check' };
}

function advance(job, confirmed, praise = 'Good.') {
  const s = job.plan.steps[job.step];
  if (mustConfirm(s) && !confirmed) { job.phase = 'confirm'; return `${praise === 'Good.' ? '' : `${praise} `}Quick safety check. ${s.check} Say yes or no.`; }
  if (job.step + 1 >= job.plan.steps.length) {
    job.phase = 'done';
    return `${praise === 'Good.' ? '' : `${praise} `}That was the last step. Your ${job.mode === 'repair' ? 'repair' : 'setup'} is finished. On the screen, you can choose whether to share what we learned with the next person.`;
  }
  job.step++; job.phase = 'guiding'; job.checked = null;
  return `${praise} ${stepSpeech(job)}`;
}

/** Goes where the person wants, but never skips a step that needs a clear yes. */
function jump(job, to) {
  const target = Math.max(0, Math.min(job.plan.steps.length - 1, to)), here = job.step;
  const gate = job.plan.steps.findIndex((s, i) => i >= here && i < target && mustConfirm(s));
  job.phase = 'guiding'; job.step = gate < 0 ? target : gate; job.checked = null;
  return `${gate < 0 ? 'Sure.' : 'Sure, but this comes first, to keep you safe.'} ${stepSpeech(job)}`;
}

/** The person changed their mind, so the job continues with new steps. */
export function restart(job, goal, plan) {
  Object.assign(job, { problem: goal, guideId: null, lessons: [], photos: job.photos.slice(-1).map((p) => ({ ...p, step: 0 })) });
  begin(job, plan);
  const say = `Okay, let's do that. ${stepSpeech(job)}`;
  job.log.push({ who: 'easyfix', text: say });
  return say;
}

function halt(job) {
  job.phase = 'halted';
  return "Stop and move back. If you can do it safely, cut the power at the outlet or the breaker, and don't touch it if it's wet. If anyone is hurt or there's a fire, call emergency services now. Tell me it is safe when you want to go on.";
}

/** They said this step is already done while asking something else, or they ask about a later one, so the guide goes on. Never past a step that needs a clear yes. Returns the lessons saved for the new step. */
function catchUp(job, { already_done, about_step }, asked) {
  const to = Math.min(Math.max(STUCK.test(asked) ? about_step - 1 || 0 : 0, already_done ? job.step + 1 : 0), job.plan.steps.length - 1);
  if (job.phase !== 'guiding' || to <= job.step || job.plan.steps.slice(job.step, to).some(mustConfirm)) return null;
  job.step = to; job.checked = null;
  return warnings(job.plan.steps[job.step]);
}

/** Asks for a new photo, when the last one can't answer them. */
export function askToSee(job) {
  job.asked = true;
  job.log.push({ who: 'easyfix', text: SHOW_ME });
  return SHOW_ME;
}

function learn(job, lesson) {
  if (lesson?.text) job.lessons.push({ step: job.step, kind: lesson.kind, text: lesson.text.slice(0, 300) });
}

/** One spoken turn. `think` asks the model and is only called when plain code can't settle it. Returns what to say, or null for silence. */
export async function hear(job, text, think) {
  text = [job.partial, text.trim()].filter(Boolean).join(' ');
  job.partial = '';
  if (!text) return { say: null };
  if (job.phase === 'planning') return { say: "I'm still reading up on it. One moment." };
  const reply = (say, extra = {}) => { job.log.push({ who: 'person', text }); if (say) job.log.push({ who: 'easyfix', text: say }); job.log = job.log.slice(-60); job.asked = extra.askPhoto === true; return { say, ...extra }; };

  const awaiting = job.awaiting; job.awaiting = false;
  const done = () => { const { say, ...extra } = finish(job); return reply(say, extra); };

  if (isDanger(text)) return reply(halt(job));
  if (job.phase === 'halted') {
    if (!SAFE.test(text)) return reply("We're stopped. Tell me it is safe when you want to go on.");
    job.phase = 'guiding';
    return reply(`Okay. Only go on if the cause is fixed. If you aren't sure, stop here and contact the maker. ${stepSpeech(job, { again: true })}`);
  }
  if (job.phase === 'done') return reply(null);
  // No photo is fine: go on with what is known, and don't ask again for this step.
  if (awaiting && job.phase === 'guiding' && CANT.test(text) && !STUCK.test(text)) return reply(advance(job, false, 'No problem.'));
  if (job.phase === 'confirm') {
    if (NO.test(text)) { job.phase = 'guiding'; return reply(`No problem, take your time. ${stepSpeech(job, { again: true })}`); }
    if (YES.test(text)) return reply(advance(job, true));
  } else if (DONE.test(text)) return done();
  if (REPEAT.test(text)) return reply(job.phase === 'confirm' ? job.plan.steps[job.step].check : stepSpeech(job));

  const to = /^\W*(go|skip|jump) to step (\d+)\W*$/i.exec(text);
  if (to) return reply(jump(job, to[2] - 1));

  // They already heard the step, so a photo helps more than hearing it again. This needs no model, so it is instant.
  const before = (who) => job.log.findLast((l) => l.who === who)?.text ?? '';
  const stuck = job.phase === 'guiding' && STUCK.test(text);
  if (job.asked && CANT.test(text)) job.noPhoto = job.step;
  const canAsk = !job.asked && job.noPhoto !== job.step;
  const showMe = () => reply(SHOW_ME, { askPhoto: true });
  if (stuck && canAsk && job.photos.at(-1)?.step !== job.step) return showMe();

  const t = await think(text);
  const caughtUp = ['answer', 'look'].includes(t.intent) ? catchUp(job, t, text) : null;
  // Words alone are a guess, and the last photo may not show what they have in their hands now, so it asks for a new one.
  if (stuck && canAsk && ['answer', 'look'].includes(t.intent)) return reply([...caughtUp ?? [], t.ask_photo && t.say ? t.say : t.show_me ? `Show me ${t.show_me}, and I'll point it out.` : SHOW_ME].join(' '), { askPhoto: true });
  switch (t.intent) {
    case 'not_for_me': job.awaiting = awaiting; return { say: null };
    case 'unfinished': job.awaiting = awaiting; job.partial = text.slice(-400); return { say: null, unfinished: true };
    case 'danger': return reply(halt(job));
    case 'done': learn(job, t.lesson); return job.phase === 'confirm' ? reply(advance(job, false)) : done();
    case 'repeat': return reply(stepSpeech(job));
    case 'jump': if (t.jump_to) return reply(jump(job, t.jump_to - 1)); break;
    case 'new_goal': if (t.goal) { reply(null); return { say: null, goal: t.goal }; } break;
    case 'look': if (t.look_for && job.photos.length) { reply(null); return { say: null, lookFor: t.look_for }; } break;
    case 'back': job.phase = 'guiding'; job.step = Math.max(0, job.step - 1); job.checked = null; return reply(`Going back. ${stepSpeech(job, { again: true })}`);
  }
  learn(job, t.lesson);
  const empty = !t.say || t.say.includes(job.plan.steps[job.step].say) || t.say === before('easyfix');
  if (empty && canAsk) return showMe();
  return reply(empty ? stepSpeech(job, { again: true }) : [t.say, ...caughtUp ?? []].join(' '), { askPhoto: t.ask_photo });
}

/** What the photo of a finished step showed. Only a clear mistake keeps them on the step, and only once. */
export function checked(job, r) {
  job.awaiting = false;
  learn(job, r.lesson);
  const say = r.result === 'fix' ? `${r.say} Say done when it's fixed.` : advance(job, false, r.result === 'ok' && r.say ? r.say : TRUST);
  job.log.push({ who: 'person', text: '[sent a photo of the finished step]' }, { who: 'easyfix', text: say });
  return say;
}

/** The first words when somebody opens the job, or comes back to it. */
export function greeting(job) {
  if (job.phase === 'halted') return "We're stopped for safety. Tell me it is safe when you want to go on.";
  if (job.phase === 'confirm') return `Welcome back. ${job.plan.steps[job.step].check} Say yes or no.`;
  if (job.phase !== 'guiding') return null;
  if (job.log.length) return `Welcome back. ${stepSpeech(job, { again: true })}`;
  return `${job.guideId ? "Someone has done this before, so I'll share what they learned." : `Let's do it: ${job.plan.title}.${job.plan.based_on ? ` I'm going by the guide for the ${job.plan.based_on}, which is very similar, so yours may look a little different.` : ''}`} ${stepSpeech(job)}`;
}

export function seen(job, r, again = false) {
  const tips = catchUp(job, r, job.log.findLast((l) => l.who === 'person')?.text ?? '') ?? [];
  learn(job, r.lesson);
  job.asked = false;
  let say = [r.say, ...tips].join(' ');
  if (r.step_done && !again) job.checked = job.step; // Already seen finished, so it won't ask for another photo.
  if (r.step_done && !again) say += " When you're happy with it, say done.";
  if (!again) job.log.push({ who: 'person', text: '[sent a photo]' });
  job.log.push({ who: 'easyfix', text: say });
  return say;
}

/** Exactly what is shared: steps and lessons. No conversation, no problem text, and photos only if they were picked. */
export function shareable(job, photos = []) {
  const steps = job.plan.steps.map((s, i) => ({
    ...s, lessons: [...(s.lessons ?? []), ...job.lessons.filter((l) => l.step === i).map(({ kind, text }) => ({ kind, text }))]
      .slice(-6),
    photos: [...(s.photos ?? []), ...photos.filter((p) => p.step === i).map(({ file, label }) => ({ file, label }))].slice(-3),
  }));
  const { item, title, brand, device, category, unplug_first, basis, sources } = job.plan;
  return { mode: job.mode, item, title, brand, device, category, unplug_first, basis, sources, steps };
}
