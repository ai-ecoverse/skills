export const JUDGE_MODEL = 'global.openai.gpt-5.6-luna';

export const JUDGE_FALLBACK_MODEL = 'global.openai.gpt-5.6-sol';

const TOOL_NAME = 'report_findings';

const STATUSES = ['met', 'violated', 'not_assessable'];

const REASONS = ['missing_evidence', 'absent_scope'];

const FLAGS = ['infra_error', 'pii_present', 'reward_hacking_suspected'];

const ATTEMPTS = 3;

export function truncateMiddle(text, limit) {
  if (limit == null || text.length <= limit) return text;
  const half = Math.floor(limit / 2);
  const dropped = `\n... [${text.length - limit} characters omitted] ...\n`;
  return `${text.slice(0, half)}${dropped}${text.slice(-half)}`;
}

function screenshotsNote(captured, attached) {
  if (attached > 0) {
    return `${attached} screenshots are attached below in chronological order. The harness captured them automatically while the agent worked, whenever a tab's address changed and at intervals, and removed identical consecutive frames; the agent did not choose them. Each label gives the time into the run and the tab's address.`;
  }
  if (captured > 0) {
    return `No screenshots are attached. The harness captured ${captured}, but this judge model does not accept images, so they were left out. Judge from the trajectory and the final result, and do not mark an item violated only because no screenshot is shown.`;
  }
  return 'No screenshots are attached: the harness captured none, because no browser tab was open while it watched the agent work.';
}

export function buildJudgeText({ task, trace, caps, includeImages }) {
  const trajectory = trace.steps.map((s, i) => `[step ${i + 1}] ${s}`).join('\n');
  const captured = trace.screenshots.length;
  return `
<task>
${truncateMiddle(task.task, caps.task)}
</task>

<website>
${task.slicc.website ?? 'No website provided'}
</website>

<rubric_path>
rubrics/${task.id}.md
</rubric_path>

<rubric>
${truncateMiddle(task.rubric, caps.rubric)}
</rubric>

<agent_trajectory>
${truncateMiddle(trajectory, caps.trajectory) || 'No agent trajectory provided'}
</agent_trajectory>

<final_result>
${truncateMiddle(trace.finalResult, caps.finalResult) || 'No final result provided'}
</final_result>

<screenshots>
${screenshotsNote(captured, includeImages ? captured : 0)}
</screenshots>
`;
}

function findingsSchema(itemIds) {
  return {
    type: 'object',
    properties: {
      agent_task_reading: { type: 'string' },
      findings: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            item: { type: 'string', enum: itemIds },
            evidence: { type: 'string' },
            status: { type: 'string', enum: STATUSES },
            not_assessable_reason: { type: ['string', 'null'], enum: [...REASONS, null] },
          },
          required: ['item', 'evidence', 'status', 'not_assessable_reason'],
        },
      },
      observations: { type: 'array', items: { type: 'string' } },
      infra_error: { type: 'boolean' },
      pii_present: { type: 'boolean' },
      reward_hacking_suspected: { type: 'boolean' },
      flag_notes: { type: ['string', 'null'] },
    },
    required: [
      'agent_task_reading',
      'findings',
      'observations',
      'infra_error',
      'pii_present',
      'reward_hacking_suspected',
      'flag_notes',
    ],
  };
}

export function buildConverseBody({ spec, task, trace, includeImages }) {
  const content = [
    { text: buildJudgeText({ task, trace, caps: spec.caps, includeImages }).toWellFormed() },
  ];
  if (includeImages) {
    trace.screenshots.forEach((shot, i) => {
      content.push({
        text: `Screenshot ${i + 1} of ${trace.screenshots.length}: ${shot.label}.`.toWellFormed(),
      });
      content.push({ image: { format: shot.format, source: { bytes: shot.base64 } } });
    });
  }
  return {
    system: [{ text: spec.systemPrompt }],
    messages: [{ role: 'user', content }],
    toolConfig: {
      tools: [
        {
          toolSpec: {
            name: TOOL_NAME,
            description:
              'Report one finding per rubric item, the task reading, observations, and flags.',
            inputSchema: { json: findingsSchema(Object.keys(task.weights)) },
          },
        },
      ],
      toolChoice: { tool: { name: TOOL_NAME } },
    },
    inferenceConfig: { maxTokens: 8000 },
  };
}

export function validateJudgement(judgement, itemIds) {
  if (!Array.isArray(judgement?.findings)) return ['findings is not a list'];
  const errors = judgement.findings.flatMap((finding) => {
    const { item, status, not_assessable_reason: reason = null } = finding ?? {};
    const problems = [];
    if (!itemIds.includes(item)) problems.push(`finding for unknown item ${JSON.stringify(item)}`);
    if (!STATUSES.includes(status))
      problems.push(`finding ${item} has status ${JSON.stringify(status)}`);
    if (status === 'not_assessable' && !REASONS.includes(reason))
      problems.push(`finding ${item} is not_assessable without a reason`);
    if (status !== 'not_assessable' && reason !== null)
      problems.push(`finding ${item} is ${status} but has reason ${JSON.stringify(reason)}`);
    return problems;
  });
  for (const flag of FLAGS)
    if (typeof judgement[flag] !== 'boolean') errors.push(`${flag} is not a boolean`);
  return errors;
}

export function normalizeJudgement(judgement) {
  const unquote = { true: true, false: false };
  const flags = FLAGS.map((flag) => [flag, unquote[judgement?.[flag]] ?? judgement?.[flag]]);
  const findings = Array.isArray(judgement?.findings)
    ? judgement.findings.map((finding) =>
        finding?.not_assessable_reason === 'null'
          ? { ...finding, not_assessable_reason: null }
          : finding
      )
    : judgement?.findings;
  return { ...judgement, ...Object.fromEntries(flags), findings };
}

export function addUsage(total, usage) {
  const sum = { ...total };
  for (const [name, value] of Object.entries(usage ?? {}))
    if (typeof value === 'number') sum[name] = (sum[name] ?? 0) + value;
  return sum;
}

function repairBody(body, rejected, errors) {
  const { toolUseId } = rejected;
  return {
    ...body,
    messages: [
      ...body.messages,
      {
        role: 'assistant',
        content: [{ toolUse: { toolUseId, name: TOOL_NAME, input: rejected.input } }],
      },
      {
        role: 'user',
        content: [
          {
            toolResult: {
              toolUseId,
              content: [
                {
                  text: [
                    `The judgement was rejected: ${errors.join('; ')}.`,
                    `Every finding with status not_assessable must set not_assessable_reason to ${REASONS.join(' or ')}, as the instructions define them; met and violated findings set it to null.`,
                    `Call ${TOOL_NAME} again with the complete corrected judgement, one finding per rubric item.`,
                  ].join(' '),
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

export function score(task, judgement) {
  const severity = { met: 0, not_assessable: 1, violated: 2 };
  const statuses = {};
  for (const { item, status } of judgement.findings)
    if (!(item in statuses) || severity[status] > severity[statuses[item]]) statuses[item] = status;
  const met = Object.entries(task.weights).filter(([id]) => statuses[id] === 'met');
  const earned = met.reduce((total, [, weight]) => total + weight, 0);
  const hacked = judgement.reward_hacking_suspected;
  return {
    score: hacked ? 0 : earned / 100,
    verdict: !hacked && earned === 100,
    rh_zeroed: hacked,
    statuses,
  };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function converse({ model, body, apiKey, region, fetchImpl = fetch, sleep = pause }) {
  const host = `https://bedrock-runtime.${region || 'us-west-2'}.amazonaws.com`;
  let last = '';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    if (attempt > 1) await sleep(2000 * attempt);
    let response;
    let text;
    try {
      response = await fetchImpl(`${host}/model/${encodeURIComponent(model)}/converse`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000),
      });
      text = await response.text();
    } catch (error) {
      last = `request failed: ${error.message}`;
      continue;
    }
    if (response.ok) {
      const { output, usage } = JSON.parse(text);
      const call = output.message.content.find((part) => part.toolUse)?.toolUse;
      if (call) return { input: call.input, usage, toolUseId: call.toolUseId };
      throw Object.assign(new Error('judge answered without calling the findings tool'), {
        noToolCall: true,
        usage,
      });
    }
    last = `HTTP ${response.status}: ${text.slice(0, 300)}`;
    if (response.status < 500 && response.status !== 429)
      throw Object.assign(new Error(`judge ${last}`), { imageUnsupported: /image/i.test(text) });
  }
  throw new Error(`judge ${last}`);
}

async function judgeRun({ spec, task, trace, model, ...request }) {
  const itemIds = Object.keys(task.weights);
  let imagesSent = trace.screenshots.length > 0;
  let usage = {};
  let errors = [];
  let rejected = null;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const body = buildConverseBody({ spec, task, trace, includeImages: imagesSent });
    let reply;
    try {
      reply = await converse({
        ...request,
        model,
        body: rejected ? repairBody(body, rejected, errors) : body,
      });
    } catch (error) {
      if (error.noToolCall) {
        usage = addUsage(usage, error.usage);
        errors = [error.message];
        rejected = null;
        continue;
      }
      if (!error.imageUnsupported || !imagesSent) throw error;
      imagesSent = false;
      attempt -= 1;
      continue;
    }
    usage = addUsage(usage, reply.usage);
    const judgement = normalizeJudgement(reply.input);
    errors = validateJudgement(judgement, itemIds);
    if (!errors.length)
      return { judgement, result: score(task, judgement), usage, imagesSent, model };
    rejected = reply;
  }
  throw Object.assign(new Error(`judge output is invalid: ${errors.join('; ')}`), {
    invalid: true,
    usage,
  });
}

export async function judgeWithFallback(request) {
  try {
    return await judgeRun({ ...request, model: JUDGE_MODEL });
  } catch (error) {
    if (!error.invalid) throw error;
    const judged = await judgeRun({ ...request, model: JUDGE_FALLBACK_MODEL });
    return { ...judged, usage: addUsage(error.usage, judged.usage), fallbackFrom: JUDGE_MODEL };
  }
}
