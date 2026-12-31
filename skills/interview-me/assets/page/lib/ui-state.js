export const SCHEMA_VERSION = 1;

export const DEFAULT_UI_STATE = Object.freeze({
  tab: 'interview',
  screen: 'setup',
  brief: '',
});

function cloneDefaultUiState() {
  return { ...DEFAULT_UI_STATE };
}

function sanitizeUiState(raw) {
  const out = cloneDefaultUiState();
  if (!raw || typeof raw !== 'object') return out;
  if (raw.tab === 'interview' || raw.tab === 'advanced') out.tab = raw.tab;
  if (raw.screen === 'setup' || raw.screen === 'live' || raw.screen === 'review')
    out.screen = raw.screen;
  if (typeof raw.brief === 'string') out.brief = raw.brief;
  return out;
}

function sanitizeSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.active !== true) return null;
  if (typeof raw.sessionDir !== 'string' || !raw.sessionDir) return null;
  if (typeof raw.startedAt !== 'number' || !Number.isFinite(raw.startedAt)) return null;
  return { active: true, sessionDir: raw.sessionDir, startedAt: raw.startedAt };
}

function withTimeoutOrFallback(promise, ms, fallback) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      }
    );
  });
}

export class UiState {
  constructor(bridge, options = {}) {
    if (!bridge || typeof bridge.setState !== 'function' || typeof bridge.getState !== 'function') {
      throw new Error('UiState requires a bridge with setState(v) and getState() functions');
    }
    this._bridge = bridge;
    this._debounceMs = typeof options.debounceMs === 'number' ? options.debounceMs : 400;
    this._timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 2000;
    this._onError = typeof options.onError === 'function' ? options.onError : () => {};

    this._uiState = cloneDefaultUiState();
    this._session = null;
    this._timer = null;
    this._pendingSave = null;
  }

  getSnapshot() {
    return {
      v: SCHEMA_VERSION,
      uiState: { ...this._uiState },
      session: this._session ? { ...this._session } : null,
    };
  }

  update(partial) {
    if (partial && typeof partial === 'object') {
      if (partial.tab === 'interview' || partial.tab === 'advanced')
        this._uiState.tab = partial.tab;
      if (partial.screen === 'setup' || partial.screen === 'live' || partial.screen === 'review')
        this._uiState.screen = partial.screen;
      if (typeof partial.brief === 'string') this._uiState.brief = partial.brief;
    }
    this._scheduleSave();
  }

  markSessionStarted({ sessionDir, startedAt }) {
    if (typeof sessionDir !== 'string' || !sessionDir)
      throw new Error('markSessionStarted requires a sessionDir string');
    const ts = typeof startedAt === 'number' && Number.isFinite(startedAt) ? startedAt : Date.now();
    this._session = { active: true, sessionDir, startedAt: ts };
    return this.flush();
  }

  clearSession() {
    this._session = null;
    return this.flush();
  }

  _scheduleSave() {
    if (this._timer) clearTimeout(this._timer);
    this._pendingSave = new Promise((resolve) => {
      this._timer = setTimeout(() => {
        this._timer = null;
        this._save().then(resolve, resolve);
      }, this._debounceMs);
    });
  }

  flush() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this._pendingSave = this._save();
    return this._pendingSave;
  }

  async _save() {
    const payload = this.getSnapshot();
    const result = await withTimeoutOrFallback(
      (async () => {
        await this._bridge.setState(payload);
        return { ok: true };
      })(),
      this._timeoutMs,
      { ok: false, timedOut: true }
    );
    if (!result.ok) {
      this._onError('save', new Error(result.timedOut ? 'setState timed out' : 'setState failed'));
    }
    return result.ok;
  }

  async restore() {
    const raw = await withTimeoutOrFallback(
      Promise.resolve(this._bridge.getState()),
      this._timeoutMs,
      undefined
    );

    let parsed = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        this._onError('restore-parse', err);
        parsed = null;
      }
    }

    if (parsed == null || typeof parsed !== 'object' || parsed.v !== SCHEMA_VERSION) {
      this._uiState = cloneDefaultUiState();
      this._session = null;
      return { uiState: { ...this._uiState }, interruptedSession: null };
    }

    this._uiState = sanitizeUiState(parsed.uiState);
    this._session = sanitizeSession(parsed.session);

    return {
      uiState: { ...this._uiState },
      interruptedSession: this._session
        ? { sessionDir: this._session.sessionDir, startedAt: this._session.startedAt }
        : null,
    };
  }
}
