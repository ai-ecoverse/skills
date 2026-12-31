export const BASE_DIR = globalThis.__IM_BASE_DIR__ || '/interviews';

export const FALLBACK_VOICES = [
  'eve',
  'altair',
  'ara',
  'atlas',
  'aurora',
  'carina',
  'castor',
  'celeste',
  'cosmo',
  'helios',
];

export const DEFAULT_VOICE_PREVIEW_LINE =
  'Hey there. Quick one to start — what first drew you to building something like SLICC?';

export function firstSentenceOf(text) {
  if (typeof text !== 'string') return '';
  const trimmed = text.trim();
  if (!trimmed) return '';
  const match = trimmed.match(/^.*?[.!?](?=\s|$)/);
  return (match ? match[0] : trimmed).trim();
}

export const DEFAULT_SESSION_MINUTES = 5;
export const MIN_SESSION_MINUTES = 1;
export const MAX_SESSION_MINUTES = 10;

export function clampSessionMinutes(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(MAX_SESSION_MINUTES, Math.max(MIN_SESSION_MINUTES, n));
}

export function wrapupOffsetMs(lengthMs) {
  return Math.min(45000, lengthMs * 0.25);
}

export const WRAP_UP_MESSAGE = "We're almost out of time -- let's wrap up with one last thought.";

export const WRAP_UP_TIME_CHECK_CALL_ID = 'call-timecheck-1';
export const WRAP_UP_TIME_CHECK_PAYLOAD = {
  time_check:
    'Interview time is up. Thank the guest and close warmly now. Ask no further questions.',
};
export const WRAP_UP_DIRECTIVE =
  "You are almost out of time. After the user's next answer, thank them and close warmly. Ask no new questions.";

export const SILENCE_SUSTAIN_MS = 5000;

export const HARD_BACKSTOP_GRACE_MS = 60000;

export const WRAP_UP_FALLBACK_DELAY_MS = 20000;

export function appendWrapupDirective(currentInstructions, directive) {
  const current = currentInstructions || '';
  return `${current}\n\n${directive}`;
}

export const MODEL = 'grok-voice-latest';

export const CONFIG_PATH = `${BASE_DIR}/config.json`;

export const PARTS_ROOT = `${BASE_DIR}/parts`;

export const SESSIONS_ROOT = `${BASE_DIR}/sessions`;

export const $ = (id) => document.getElementById(id);

export function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}
