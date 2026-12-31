export function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    Promise.resolve(promise).then(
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

const KNOWN_BENIGN_STAGES = new Set(['slicc-screenshot-probe-failed']);

export function buildDiagnosticsDocument(entries, options) {
  const opts = typeof options === 'function' ? { isWarning: options } : options || {};
  const warnPredicate = typeof opts.isWarning === 'function' ? opts.isWarning : defaultIsWarning;
  const sessionStartMs = typeof opts.sessionStartMs === 'number' ? opts.sessionStartMs : null;
  const sessionEndMs = typeof opts.sessionEndMs === 'number' ? opts.sessionEndMs : null;

  const rawList = Array.isArray(entries) ? entries : [];
  const list = rawList.map((entry) => {
    if (!entry || typeof entry.t !== 'number' || sessionStartMs === null) return entry;
    if (entry.t < sessionStartMs) return { ...entry, phase: 'pre-session' };
    if (sessionEndMs !== null && entry.t > sessionEndMs) return { ...entry, phase: 'post-session' };
    return entry;
  });

  let firstT = null;
  let lastT = null;
  let warningCount = 0;
  const warningStages = new Set();

  for (const entry of list) {
    const t = entry && typeof entry.t === 'number' ? entry.t : null;
    if (t !== null) {
      if (firstT === null || t < firstT) firstT = t;
      if (lastT === null || t > lastT) lastT = t;
    }
    const inWindow = !entry || (entry.phase !== 'pre-session' && entry.phase !== 'post-session');
    if (entry && inWindow && warnPredicate(entry)) {
      warningCount++;
      if (entry.stage) warningStages.add(String(entry.stage));
    }
  }

  const summary = {
    entryCount: list.length,
    firstTimestamp: firstT,
    lastTimestamp: lastT,
    hasWarnings: warningCount > 0,
    warningCount,
    warningStages: Array.from(warningStages),
    generatedAt: new Date().toISOString(),
  };

  return { summary, entries: list };
}

function defaultIsWarning(entry) {
  if (entry && entry.detail && entry.detail.simulated === true) return false;
  const stage = entry && entry.stage ? String(entry.stage) : '';
  if (KNOWN_BENIGN_STAGES.has(stage)) return false;
  return /warn|stall|fail|error/i.test(stage);
}

export async function writeDiagnostics(slicc, sessionDir, entries, opts) {
  const { timeoutMs = 4000, isWarning, sessionStartMs, sessionEndMs } = opts || {};
  if (!slicc || typeof slicc.writeFile !== 'function') {
    throw new Error('writeDiagnostics: slicc.writeFile is not available');
  }
  if (!sessionDir) {
    throw new Error('writeDiagnostics: sessionDir is required');
  }

  const doc = buildDiagnosticsDocument(entries, { isWarning, sessionStartMs, sessionEndMs });
  const path = `${sessionDir}/diagnostics.json`;
  const payload = JSON.stringify(doc, null, 2);

  await withTimeout(slicc.writeFile(path, payload), timeoutMs, 'writeDiagnostics:writeFile');

  return { path, summary: doc.summary };
}

export function countTurns(transcriptEntries) {
  const list = Array.isArray(transcriptEntries) ? transcriptEntries : [];
  let userTurns = 0;
  let assistantTurns = 0;
  let toolCalls = 0;
  for (const e of list) {
    if (!e || typeof e.role !== 'string') continue;
    if (e.role === 'user') userTurns++;
    else if (e.role === 'assistant') assistantTurns++;
    else if (e.role === 'tool') toolCalls++;
  }
  return { userTurns, assistantTurns, toolCalls };
}

export async function emitRecordingCompleteLick(slicc, params, opts) {
  const { timeoutMs = 4000 } = opts || {};
  if (!slicc || typeof slicc.lick !== 'function') {
    throw new Error('emitRecordingCompleteLick: slicc.lick is not available');
  }

  const { sessionDir, endReason, durationMs, transcriptEntries, humanBytes, agentBytes, warnings } =
    params || {};

  const { userTurns, assistantTurns } = countTurns(transcriptEntries);

  const payload = {
    action: 'recording-complete',
    data: {
      sessionDir: sessionDir || null,
      endReason: endReason || 'unknown',
      durationMs: typeof durationMs === 'number' ? durationMs : null,
      transcriptEntries: Array.isArray(transcriptEntries) ? transcriptEntries.length : 0,
      userTurns,
      assistantTurns,
      humanBytes: typeof humanBytes === 'number' ? humanBytes : null,
      agentBytes: typeof agentBytes === 'number' ? agentBytes : null,
      warnings: typeof warnings === 'number' ? warnings : 0,
    },
  };

  await withTimeout(
    Promise.resolve(slicc.lick(payload)),
    timeoutMs,
    'emitRecordingCompleteLick:lick'
  );

  return payload;
}

export async function finalizeSession(slicc, params, opts) {
  const { diagnosticsTimeoutMs = 4000, lickTimeoutMs = 4000, isWarning } = opts || {};
  const {
    sessionDir,
    endReason,
    durationMs,
    transcriptEntries,
    diagnosticsEntries,
    humanBytes,
    agentBytes,
    sessionStartMs,
    sessionEndMs,
  } = params || {};

  const result = {
    diagnostics: { ok: false },
    lick: { ok: false },
  };

  let warningCount = 0;
  try {
    const { path, summary } = await writeDiagnostics(slicc, sessionDir, diagnosticsEntries, {
      timeoutMs: diagnosticsTimeoutMs,
      isWarning,
      sessionStartMs,
      sessionEndMs,
    });
    warningCount = summary.warningCount;
    result.diagnostics = { ok: true, path, summary };
  } catch (err) {
    result.diagnostics = { ok: false, error: err && err.message ? err.message : String(err) };
  }

  try {
    const payload = await emitRecordingCompleteLick(
      slicc,
      {
        sessionDir,
        endReason,
        durationMs,
        transcriptEntries,
        humanBytes,
        agentBytes,
        warnings: warningCount,
      },
      { timeoutMs: lickTimeoutMs }
    );
    result.lick = { ok: true, payload };
  } catch (err) {
    result.lick = { ok: false, error: err && err.message ? err.message : String(err) };
  }

  return result;
}
