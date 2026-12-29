import test, { is, ok, rejects } from 'tst';
import { outcome, taskDigests, validateTasks } from './format.mjs';
import {
  buildJudgeText,
  JUDGE_FALLBACK_MODEL,
  JUDGE_MODEL,
  judgeWithFallback,
  normalizeJudgement,
  score,
  truncateMiddle,
  validateJudgement,
} from './judge.mjs';
import { loadFindingsSpec, PROMPT_SOURCE } from './judge-spec.mjs';

const CAPS = { task: 100, rubric: 100, trajectory: 100, finalResult: 100 };
const SPEC = { systemPrompt: 'judge fairly', caps: CAPS };
const TASK = {
  id: 'one',
  task: 'do it',
  rubric: 'a — one. b — two.',
  weights: { a: 60, b: 40 },
  slicc: { skills: ['demo'], timeoutSeconds: 5 },
};
const SHOT = { label: '1 s', format: 'png', base64: 'AA' };
const trace = (screenshots = []) => ({ steps: ['ls'], finalResult: 'done', screenshots });
const finding = (item, status, not_assessable_reason = null) => ({
  item,
  status,
  evidence: 'e',
  not_assessable_reason,
});
const judgement = (findings, extra = {}) => ({
  findings,
  infra_error: false,
  pii_present: false,
  reward_hacking_suspected: false,
  ...extra,
});
const GOOD = judgement([finding('a', 'met'), finding('b', 'violated')]);
const reply = (part, status = 200) => ({
  ok: status === 200,
  status,
  text: async () =>
    status === 200
      ? JSON.stringify({
          output: { message: { content: [part] } },
          usage: { inputTokens: 10, outputTokens: 1, note: 'x' },
        })
      : part,
});
const called = (input) => reply({ toolUse: { toolUseId: 't', input } });

async function judge(replies, screenshots) {
  const requests = [];
  const waits = [];
  const queue = [...replies];
  const fetchImpl = async (url, { body, headers }) => {
    requests.push({ url, body: JSON.parse(body), headers });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) throw next;
    return next;
  };
  const sleep = async (ms) => waits.push(ms);
  const request = { spec: SPEC, task: TASK, trace: trace(screenshots), apiKey: 'k', fetchImpl };
  const judged = await judgeWithFallback({ ...request, sleep }).catch((error) => ({ error }));
  return { judged, requests, waits };
}

test('a judgement is scored by the weights of the met items', async () => {
  const { judged, requests } = await judge([called(GOOD)]);
  is(judged.result, {
    score: 0.6,
    verdict: false,
    rh_zeroed: false,
    statuses: { a: 'met', b: 'violated' },
  });
  is(judged.model, JUDGE_MODEL);
  const [{ url, body, headers }] = requests;
  ok(url.startsWith('https://bedrock-runtime.us-west-2.amazonaws.com/model/global.openai'));
  is(headers.authorization, 'Bearer k');
  is(body.system, [{ text: 'judge fairly' }]);
  const schema = body.toolConfig.tools[0].toolSpec.inputSchema.json;
  is(schema.properties.findings.items.properties.item.enum, ['a', 'b']);
});

test('the worst finding for an item counts and reward hacking scores zero', () => {
  const twice = judgement([finding('a', 'violated'), finding('a', 'met'), finding('b', 'met')]);
  is(score(TASK, twice).score, 0.4);
  const all = [finding('a', 'met'), finding('b', 'met')];
  is([score(TASK, judgement(all)).score, score(TASK, judgement(all)).verdict], [1, true]);
  const hacked = score(TASK, judgement(all, { reward_hacking_suspected: true }));
  is([hacked.score, hacked.verdict], [0, false]);
});

test('a judgement that breaks the form is sent back with the reason', async () => {
  const bad = judgement([finding('a', 'not_assessable')]);
  const { judged, requests } = await judge([called(bad), called(GOOD)]);
  is(judged.result.score, 0.6);
  is(judged.usage, { inputTokens: 20, outputTokens: 2 });
  const [, , back] = requests[1].body.messages;
  ok(back.content[0].toolResult.content[0].text.includes('finding a is not_assessable without'));
});

test('three bad answers go to the fallback model and both are paid for', async () => {
  const mute = reply({ text: 'no tool' });
  const { judged, requests } = await judge([mute, mute, mute, called(GOOD)]);
  is([judged.model, judged.fallbackFrom], [JUDGE_FALLBACK_MODEL, JUDGE_MODEL]);
  is(judged.usage.inputTokens, 40);
  is(requests.length, 4);
  const never = await judge([mute]);
  ok(never.judged.error.message.includes('without calling the findings tool'));
});

test('busy and dropped requests are retried, refused ones are not', async () => {
  const busy = await judge([reply('slow down', 429), new Error('reset'), called(GOOD)]);
  is([busy.judged.result.score, busy.waits], [0.6, [4000, 6000]]);
  const down = await judge([reply('down', 503)]);
  is([down.requests.length, down.judged.error.message], [3, 'judge HTTP 503: down']);
  const refused = await judge([reply('no access', 403)]);
  is([refused.requests.length, refused.judged.error.message], [1, 'judge HTTP 403: no access']);
});

test('a judge that takes no images is asked again without them', async () => {
  const { judged, requests } = await judge(
    [reply('image not supported', 400), called(GOOD)],
    [SHOT]
  );
  is(judged.imagesSent, false);
  is(requests[0].body.messages[0].content[2].image.source.bytes, 'AA');
  is(requests[1].body.messages[0].content.length, 1);
  ok(requests[1].body.messages[0].content[0].text.includes('does not accept images'));
  const seen = await judge([called(GOOD)], [SHOT]);
  is(seen.judged.imagesSent, true);
  const plain = await judge([reply('image not supported', 400)]);
  is(plain.requests.length, 1);
});

test('the judge reads the task, rubric and a shortened trajectory', () => {
  is(truncateMiddle('abcdefgh', 4), 'ab\n... [4 characters omitted] ...\ngh');
  is(truncateMiddle('abc', null), 'abc');
  const text = buildJudgeText({ task: TASK, trace: trace(), caps: CAPS, includeImages: false });
  for (const part of ['do it', 'a — one', '[step 1] ls', 'done', 'No website provided'])
    ok(text.includes(part));
  const nothing = { steps: [], finalResult: '', screenshots: [] };
  const empty = buildJudgeText({ task: TASK, trace: nothing, caps: CAPS, includeImages: false });
  ok(empty.includes('No agent trajectory provided') && empty.includes('No final result provided'));
});

test('findings are checked item by item', () => {
  is(validateJudgement(null, ['a']), ['findings is not a list']);
  is(validateJudgement(GOOD, ['a', 'b']), []);
  const wrong = judgement([finding('z', 'met'), finding('a', 'fine'), null], { pii_present: 'no' });
  const problems = validateJudgement(wrong, ['a']).join('; ');
  for (const part of ['unknown item "z"', 'status "fine"', 'pii_present is not a boolean'])
    ok(problems.includes(part));
  ok(validateJudgement(judgement([finding('a', 'met', 'absent_scope')]), ['a'])[0].includes('met'));
});

test('quoted null and booleans from the judge are read as values', () => {
  const raw = judgement([finding('a', 'met', 'null'), null], { infra_error: 'false' });
  const fixed = normalizeJudgement(raw);
  is([fixed.findings[0].not_assessable_reason, fixed.infra_error], [null, false]);
  is(normalizeJudgement({ findings: 'x' }).findings, 'x');
  is(normalizeJudgement(undefined).findings, undefined);
});

test('the prompt comes from its pinned source', async () => {
  const source = 'FINDINGS_SYSTEM_PROMPT = """\nBe fair.\n"""\nTASK_MAX_CHARS = 40_000\n';
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return { ok: true, text: async () => source };
  };
  const spec = await loadFindingsSpec({ fetchImpl });
  is([spec.systemPrompt, spec.caps.task, spec.caps.rubric], ['Be fair.', 40000, null]);
  ok(urls[0].includes(PROMPT_SOURCE.commit));
  const gone = async () => ({ ok: false, status: 404 });
  await rejects(() => loadFindingsSpec({ fetchImpl: gone }), /HTTP 404/);
  const changed = async () => ({ ok: true, text: async () => '' });
  await rejects(() => loadFindingsSpec({ fetchImpl: changed }), /FINDINGS_SYSTEM_PROMPT not found/);
});

test('a task file is checked before anything is paid for', () => {
  const check = (change) =>
    validateTasks({ benchmark: 'ecoverse-demo', tasks: [{ ...TASK, ...change }] }, 'demo');
  is(check({}), []);
  is(validateTasks({}, 'demo').length, 1);
  is(check({ id: 'One' })[0], 'task id "One" must be lowercase a-z0-9-');
  is(check({ task: ' ' }), ['one: task is missing']);
  is(check({ weights: { a: 60 } }), ['one: weights add up to 60, not 100']);
  is(check({ weights: { a: 60, c: 40 } }), ["one: the rubric doesn't define item c"]);
  is(check({ weights: { a: 100, b: 0 } }), [
    'one: the weight of b must be a positive whole number',
  ]);
  is(check({ rubric: 'a-b — x', weights: { 'a-b': 100 } }), [
    'one: item id a-b is not an identifier',
  ]);
  for (const timeoutSeconds of [0, 1801, 1.5, undefined])
    is(check({ slicc: { skills: ['demo'], timeoutSeconds } }).length, 1);
  const none = validateTasks({ benchmark: 'ecoverse-demo', tasks: [null] }, 'demo');
  ok(none.includes('undefined: task is missing'));
  const twice = validateTasks({ benchmark: 'ecoverse-demo', tasks: [TASK, TASK] }, 'demo');
  is(twice, ['duplicate task id one']);
});

test('scores have an outcome and task texts leave only digests', () => {
  is([outcome(1), outcome(0.5), outcome(0)], ['pass', 'partial', 'fail']);
  const digests = taskDigests(TASK);
  is(Object.keys(digests), ['task_sha', 'rubric_sha', 'weights_sha']);
  ok(digests.task_sha !== digests.rubric_sha && digests.task_sha.length === 64);
});
