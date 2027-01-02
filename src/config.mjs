// Every setting comes from an environment variable. They can also be put in <data folder>/.env; see .env.example.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
export const VERSION = BUILD_VERSION || 'dev'; // The commit and its time, filled in by the build.
export const DATA = path.resolve(args[0] ?? process.env.EASYFIX_DATA ?? '.data');
const envFile = path.join(DATA, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile); // Variables that are already set win.

const env = process.env;
export const PORT = Number(env.PORT ?? 8080);
export const HOST = env.HOST ?? '0.0.0.0';
export const ACCESS_CODE = env.EASYFIX_CODE ?? '';
export const SPRITES_TOKEN = env.EASYFIX_SPRITES_TOKEN ?? '';
export const MODEL = env.EASYFIX_MODEL ?? 'claude-haiku-5-5';
export const VISION_MODEL = env.EASYFIX_VISION_MODEL ?? MODEL;
// Aura 1 answers in about half a second. The Aura 2 voices took 3 to 4 seconds per step through the connector.
export const VOICE = env.EASYFIX_VOICE ?? 'aura-asteria-en';
// Product names that speech recognition should expect, separated by commas.
export const KEYTERMS = (env.EASYFIX_KEYTERMS ?? '').split(',').map((t) => t.trim()).filter(Boolean);
export const INDEX = env.EASYFIX_INDEX ?? 'easyfix';
export const MIN_SCORE = Number(env.EASYFIX_MIN_SCORE ?? 0.3);
export const GATEWAY_LISTS = env.EASYFIX_GATEWAY_LIST
  ? [env.EASYFIX_GATEWAY_LIST]
  : ['http://sprite.internal/v1/gateway/list', 'https://api.sprites.dev/v1/gateway/list'];
