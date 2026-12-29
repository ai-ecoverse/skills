export const PROMPT_SOURCE = {
  repo: 'browser-use/benchmark',
  tag: 'v2.1.1',
  commit: 'af6c7f7f6772b6985b7644f660cac87fd4b03583',
};

function pythonString(source, name) {
  const match = new RegExp(`^${name}\\s*=\\s*"""([\\s\\S]*?)"""`, 'm').exec(source);
  if (!match) throw new Error(`${name} not found in the judge's source`);
  return match[1].trim();
}

function pythonNumber(source, name) {
  const match = new RegExp(`^${name}\\s*=\\s*([0-9_]+)`, 'm').exec(source);
  return match ? Number(match[1].replaceAll('_', '')) : null;
}

export async function loadFindingsSpec({ fetchImpl = fetch } = {}) {
  const { repo, commit } = PROMPT_SOURCE;
  const url = `https://raw.githubusercontent.com/${repo}/${commit}/findings_judge.py`;
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`GET ${url}: HTTP ${response.status}`);
  const source = await response.text();
  return {
    systemPrompt: pythonString(source, 'FINDINGS_SYSTEM_PROMPT'),
    caps: {
      task: pythonNumber(source, 'TASK_MAX_CHARS'),
      rubric: pythonNumber(source, 'RUBRIC_MAX_CHARS'),
      trajectory: pythonNumber(source, 'TRAJECTORY_MAX_CHARS'),
      finalResult: pythonNumber(source, 'FINAL_RESULT_MAX_CHARS'),
    },
  };
}
