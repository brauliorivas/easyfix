// Every outside service is called through Fly.io's connector gateway, so no provider key is on the Sprite.
import Anthropic from '@anthropic-ai/sdk';
import { GATEWAY_LISTS, VOICE, KEYTERMS } from './config.mjs';
import { HttpError, sleep } from './util.mjs';

const ALIASES = { claude: ['anthropic', 'claude'], deepgram: ['deepgram'], box: ['box'], pinecone: ['pinecone'] };

export class Gateway {
  #found = null; #at = 0;

  async connectors(force = false) {
    if (!force && this.#found && Date.now() - this.#at < 60_000) return this.#found;
    let last;
    for (const url of GATEWAY_LISTS) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) throw new Error(`${url} answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
        const all = (await r.json()).connections ?? [];
        const found = {};
        for (const [kind, names] of Object.entries(ALIASES)) {
          const c = all.find((x) => names.some((n) => String(x.provider ?? '').toLowerCase().includes(n)));
          if (c?.gateway_base_url) found[kind] = c.gateway_base_url.replace(/\/+$/, '');
        }
        this.#found = found; this.#at = Date.now();
        return found;
      } catch (e) { last = e; }
    }
    throw new HttpError(503, `The connector gateway can't be reached: ${last?.message}`);
  }

  async base(kind) {
    const url = (await this.connectors())[kind] ?? (await this.connectors(true))[kind];
    if (!url) throw new HttpError(503, `The ${kind} connector isn't available to this Sprite.`);
    return url;
  }

  async request(kind, method, path, { body, headers = {}, ok = [], timeout = 60_000, tries = kind === 'box' ? 1 : 3 } = {}) {
    const isJson = body && !(body instanceof Uint8Array) && !(body instanceof FormData) && typeof body !== 'string';
    const again = async () => { await sleep(600); return this.request(kind, method, path, { body, headers, ok, timeout, tries: tries - 1 }); };
    let r;
    try {
      r = await fetch((await this.base(kind)) + path, {
        method, body: isJson ? JSON.stringify(body) : body,
        headers: { ...(isJson ? { 'content-type': 'application/json' } : {}), ...headers },
        signal: AbortSignal.timeout(timeout),
      });
    } catch (e) { if (tries > 1 && e.name === 'TimeoutError') return again(); throw e; }
    // The gateway sometimes can't reach a service for a moment. Box is left out, because an upload could happen twice.
    if (tries > 1 && [502, 503, 504].includes(r.status)) return again();
    if (!r.ok && !ok.includes(r.status)) throw new HttpError(502, `${kind} answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return r;
  }

  async claude() {
    // The gateway replaces this placeholder with the real credential.
    return new Anthropic({ baseURL: await this.base('claude'), apiKey: null, authToken: 'set-by-the-gateway', maxRetries: 2, timeout: 120_000 });
  }

  /** The connector is HTTP only, so the page sends one clip per pause instead of a live stream. */
  async listen(audio, type) {
    const r = await this.request('deepgram', 'POST', `/v1/listen?model=nova-3&language=en&smart_format=true${KEYTERMS.map((t) => `&keyterm=${encodeURIComponent(t)}`).join('')}`, { body: audio, headers: { 'content-type': type } });
    const alt = (await r.json()).results?.channels?.[0]?.alternatives?.[0] ?? {};
    return { text: (alt.transcript ?? '').trim(), confidence: alt.confidence ?? 0 };
  }

  async speak(text) {
    const r = await this.request('deepgram', 'POST', `/v1/speak?model=${VOICE}&encoding=mp3`, { body: { text: text.slice(0, 1900) } });
    return Buffer.from(await r.arrayBuffer());
  }
}
