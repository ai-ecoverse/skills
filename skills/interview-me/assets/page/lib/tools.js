import { LOOKUP_DOCUMENTS_TOOL } from './kb.js';

export function buildTools(options = {}) {
  const tools = [];

  if (options.kbMode !== 'local') {
    if (!options.collectionId) {
      throw new Error(
        "No collection configured for file_search mode. Run the CLI's " +
          '`collections create <name>` then `set collection=<id>`, or ' +
          'switch Knowledge Base mode to Local.'
      );
    }
    tools.push({
      type: 'file_search',
      vector_store_ids: [options.collectionId],
      max_num_results: 10,
    });
  } else {
    tools.push(LOOKUP_DOCUMENTS_TOOL);
  }

  if (options.webSearch) {
    const tool = { type: 'web_search' };
    if (options.webAllowedDomains && options.webAllowedDomains.length) {
      tool.allowed_domains = options.webAllowedDomains.slice(0, 5);
    }
    tools.push(tool);
  }

  if (options.xSearch) {
    const tool = { type: 'x_search' };
    if (options.xAllowedHandles && options.xAllowedHandles.length) {
      tool.allowed_x_handles = options.xAllowedHandles.slice(0, 20);
    }
    tools.push(tool);
  }

  return tools;
}

const DEFAULT_SESSION_MINUTES = 5;

function minutesLabel(minutes) {
  return Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1);
}

function questionBudget(minutes) {
  return Math.max(2, Math.round(minutes));
}

export function buildInstructions({ topic, sourceMaterial, sessionMinutes } = {}) {
  const t = topic && topic.trim() ? topic.trim() : 'their work and interests';
  const rawMinutes = Number(sessionMinutes);
  const minutes =
    Number.isFinite(rawMinutes) && rawMinutes > 0 ? rawMinutes : DEFAULT_SESSION_MINUTES;
  const duration = `${minutesLabel(minutes)} minute${minutes === 1 ? '' : 's'}`;
  let prompt = `You are an interviewer.
## Goal
Interview the user about ${t} in under ${duration}. Ask up to ${questionBudget(minutes)} questions, one at a time. Never ask two questions in one turn.
## Style
Warm, curious, concise. One or two sentences per turn. Follow up on what is actually interesting in their answer rather than marching through a list.
## Grounding
Use the source material below and your search tools to ask INFORMED, specific questions. Reference concrete details. Never invent a fact about the user.
## Wrap-up
When told time is nearly up, thank them and stop asking questions.`;

  if (sourceMaterial && sourceMaterial.trim()) {
    prompt += `\n## Source material\n${sourceMaterial.trim()}`;
  }
  return prompt;
}

export function buildSessionConfig({ voice, instructions, tools, replace } = {}) {
  const session = {
    voice: voice || 'eve',
    instructions,
    turn_detection: {
      type: 'server_vad',
      threshold: 0.85,
      silence_duration_ms: 900,
      prefix_padding_ms: 333,
      idle_timeout_ms: 8000,
    },
    audio: {
      input: {
        format: { type: 'audio/pcm', rate: 24000 },
        transcription: { model: 'grok-transcribe' },
      },
      output: {
        format: { type: 'audio/pcm', rate: 24000 },
      },
    },
    tools: tools || [],
  };
  if (replace) session.replace = replace;
  return session;
}
