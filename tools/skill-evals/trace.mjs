import { skillCalls } from './calls.mjs';

const BROWSER = ['playwright-cli', 'curlwright'];

const sum = (values) => values.reduce((total, value) => total + (value ?? 0), 0);

function partStep(part) {
  if (part.type === 'text') return part.text;
  if (part.type !== 'tool') return null;
  const { name, input, output, exit } = part.tool;
  const args = typeof input === 'string' ? input : JSON.stringify(input ?? null);
  const code = exit?.code ? ` (exit ${exit.code})` : '';
  const text = typeof output === 'string' ? output : JSON.stringify(output ?? null);
  return `${name}: ${args}\n→${code} ${text}`;
}

export function traceFrom(agents, screenshots = []) {
  const steps = agents.flatMap(({ id, messages }) =>
    messages
      .filter((message) => message.role === 'assistant')
      .flatMap((message) => (message.parts ?? []).map(partStep))
      .filter(Boolean)
      .map((step) => (id === 'cone' ? step : `[${id}] ${step}`))
  );
  const texts = (agents.find(({ id }) => id === 'cone')?.messages ?? [])
    .filter((message) => message.role === 'assistant')
    .map((message) => (message.parts ?? []).filter((part) => part.type === 'text'))
    .filter((parts) => parts.length);
  const finalResult = (texts.at(-1) ?? []).map((part) => part.text).join('\n');
  return { steps, finalResult, screenshots };
}

export function metricsFrom(agents, { duration, skill, commands = [] }) {
  const messages = agents.flatMap((agent) => agent.messages);
  const answers = messages.filter((message) => message.usage);
  const tools = messages
    .flatMap((message) => message.parts ?? [])
    .filter((part) => part.type === 'tool')
    .map((part) => part.tool);
  const opens = (tool) => JSON.stringify(tool.input ?? '').includes(`skills/${skill}/`);
  const calls = commands.length ? skillCalls(tools, commands) : null;
  return {
    steps: answers.length,
    duration,
    cost: sum(answers.map((message) => message.usage.cost)),
    tokens: {
      input: sum(answers.map((message) => message.usage.input)),
      output: sum(answers.map((message) => message.usage.output)),
      cache_read: sum(answers.map((message) => message.usage.cacheRead)),
      cache_write: sum(answers.map((message) => message.usage.cacheWrite)),
    },
    tool_calls: tools.length,
    answered_without_tools: tools.length === 0,
    skill_opened: tools.some(opens),
    skill_used: calls === null ? tools.some(opens) : calls > 0,
    skill_calls: calls,
    browser_calls: skillCalls(tools, BROWSER),
    agents: agents.length,
  };
}

export const modelsUsed = (agents) =>
  [...new Set(agents.flatMap((agent) => agent.messages.map((message) => message.model)))].filter(
    Boolean
  );
