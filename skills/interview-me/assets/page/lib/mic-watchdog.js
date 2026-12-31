const DEFAULTS = {
  stallThresholdMs: 3000,
  pollIntervalMs: 500,
  fatalAfterMs: 15000,
  maxResumeFailures: 3,
};

class MicWatchdog {
  constructor(options = {}) {
    this._stallThresholdMs = options.stallThresholdMs ?? DEFAULTS.stallThresholdMs;
    this._pollIntervalMs = options.pollIntervalMs ?? DEFAULTS.pollIntervalMs;
    this._fatalAfterMs = options.fatalAfterMs ?? DEFAULTS.fatalAfterMs;
    this._maxResumeFailures = options.maxResumeFailures ?? DEFAULTS.maxResumeFailures;

    this._now = options.now || (() => Date.now());
    this._setIntervalFn = options.setIntervalFn || ((fn, ms) => setInterval(fn, ms));
    this._clearIntervalFn = options.clearIntervalFn || ((h) => clearInterval(h));

    this.onStall = options.onStall || null;
    this.onRecovered = options.onRecovered || null;
    this.onFatal = options.onFatal || null;
    this.onDiagnostic = options.onDiagnostic || null;

    this._events = [];
    this._active = false;
    this._disposed = false;
    this._fatal = false;

    this._frameCount = 0;
    this._lastFrameAt = null;
    this._stalled = false;
    this._stallStartedAt = null;
    this._resumeFailureCount = 0;

    this._ctx = null;
    this._ctxStateChangeHandler = null;
    this._trackHandlers = [];

    this._timerHandle = null;

    this._onVisibilityChange = this._onVisibilityChange.bind(this);
    this._onWindowBlur = this._onWindowBlur.bind(this);
    this._onWindowFocus = this._onWindowFocus.bind(this);
    this._lifecycleAttached = false;
  }

  _log(type, detail = {}) {
    const entry = { t: this._now(), type, detail };
    this._events.push(entry);
    if (this.onDiagnostic) this.onDiagnostic(entry);
    return entry;
  }

  getEvents() {
    return this._events.slice();
  }

  getStatus() {
    return {
      active: this._active,
      fatal: this._fatal,
      stalled: this._stalled,
      frameCount: this._frameCount,
      lastFrameAgeMs: this._lastFrameAt == null ? null : this._now() - this._lastFrameAt,
      ctxState: this._ctx ? this._ctx.state : null,
    };
  }

  shouldAbortSession() {
    return this._fatal;
  }

  start() {
    if (this._disposed) throw new Error('MicWatchdog: cannot start() after dispose()');
    this._active = true;
    this._lastFrameAt = this._now();
    this._stalled = false;
    this._stallStartedAt = null;
    this._log('watchdog-start', {});
    this._attachLifecycleListeners();
    if (!this._timerHandle) {
      this._timerHandle = this._setIntervalFn(() => this.poll(), this._pollIntervalMs);
    }
  }

  stop() {
    if (this._disposed) return;
    this._active = false;
    if (this._timerHandle != null) {
      this._clearIntervalFn(this._timerHandle);
      this._timerHandle = null;
    }
    this._detachLifecycleListeners();
    this._detachAudioContext();
    this._detachStream();
    this._log('watchdog-stop', {});
    this._disposed = true;
  }

  dispose() {
    this.stop();
  }

  noteFrameAppended() {
    this._frameCount += 1;
    this._lastFrameAt = this._now();
    if (this._stalled) {
      const stalledForMs = this._now() - this._stallStartedAt;
      this._stalled = false;
      this._resumeFailureCount = 0;
      this._log('recovered', { stalledForMs, frameCount: this._frameCount });
      if (this.onRecovered) this.onRecovered({ stalledForMs, frameCount: this._frameCount });
    }
  }

  poll() {
    if (!this._active) return;

    if (this._lastFrameAt != null) {
      const age = this._now() - this._lastFrameAt;
      if (age >= this._stallThresholdMs && !this._stalled) {
        this._stalled = true;
        this._stallStartedAt = this._now() - age;
        this._log('stall', { sinceLastFrameMs: age, frameCount: this._frameCount });
        if (this.onStall) this.onStall({ sinceLastFrameMs: age, frameCount: this._frameCount });
      }
      if (this._stalled) {
        const stalledForMs = this._now() - this._stallStartedAt;
        if (stalledForMs >= this._fatalAfterMs) {
          this._escalateFatal('stall-exceeded-fatal-threshold', { stalledForMs });
        }
      }
    }

    if (this._ctx && this._ctx.state === 'suspended' && this._active) {
      this._attemptResume('poll');
    }
  }

  attachAudioContext(ctx) {
    this._detachAudioContext();
    this._ctx = ctx;
    this._log('ctx-attached', { state: ctx.state });
    this._ctxStateChangeHandler = () => {
      const state = ctx.state;
      this._log('ctx-statechange', { state });
      if (state === 'suspended' && this._active) this._attemptResume('statechange');
    };

    ctx.onstatechange = this._ctxStateChangeHandler;
  }

  _detachAudioContext() {
    if (this._ctx && this._ctx.onstatechange === this._ctxStateChangeHandler) {
      this._ctx.onstatechange = null;
    }
    this._ctx = null;
    this._ctxStateChangeHandler = null;
  }

  async _attemptResume(trigger) {
    if (!this._ctx || this._disposed) return;
    const before = this._ctx.state;
    this._log('resume-attempt', { trigger, before });
    try {
      await this._ctx.resume();
      const after = this._ctx.state;
      if (after === 'running') {
        this._resumeFailureCount = 0;
        this._log('resume-success', { trigger, before, after });
      } else {
        this._resumeFailureCount += 1;
        this._log('resume-ineffective', {
          trigger,
          before,
          after,
          resumeFailureCount: this._resumeFailureCount,
        });
        this._maybeEscalateFatalFromResume('resume-ineffective');
      }
    } catch (err) {
      this._resumeFailureCount += 1;
      this._log('resume-error', {
        trigger,
        before,
        message: err && err.message,
        resumeFailureCount: this._resumeFailureCount,
      });
      this._maybeEscalateFatalFromResume('resume-rejected');
    }
  }

  _maybeEscalateFatalFromResume(reason) {
    if (this._resumeFailureCount >= this._maxResumeFailures) {
      this._escalateFatal(reason, { resumeFailureCount: this._resumeFailureCount });
    }
  }

  _escalateFatal(reason, detail = {}) {
    if (this._fatal) return;
    this._fatal = true;
    const entry = this._log('fatal', { reason, ...detail });
    if (this.onFatal)
      this.onFatal({ reason, detail, events: this.getEvents(), triggeredAt: entry.t });
  }

  _attachLifecycleListeners() {
    if (this._lifecycleAttached) return;

    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', this._onVisibilityChange);
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('blur', this._onWindowBlur);
      window.addEventListener('focus', this._onWindowFocus);
    }
    this._lifecycleAttached = true;
  }

  _detachLifecycleListeners() {
    if (!this._lifecycleAttached) return;
    if (typeof document !== 'undefined' && document.removeEventListener) {
      document.removeEventListener('visibilitychange', this._onVisibilityChange);
    }
    if (typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('blur', this._onWindowBlur);
      window.removeEventListener('focus', this._onWindowFocus);
    }
    this._lifecycleAttached = false;
  }

  _onVisibilityChange() {
    const hidden = typeof document !== 'undefined' && document.hidden;
    this._log('visibilitychange', { hidden: !!hidden });
    if (!hidden) this._recheckAndResume('visibilitychange');
  }

  _onWindowBlur() {
    this._log('blur', {});
  }

  _onWindowFocus() {
    this._log('focus', {});
    this._recheckAndResume('focus');
  }

  _recheckAndResume(trigger) {
    if (this._ctx && this._ctx.state === 'suspended' && this._active) {
      this._attemptResume(trigger);
    }
  }

  attachStream(stream) {
    this._detachStream();
    if (!stream || typeof stream.getAudioTracks !== 'function') return;
    for (const track of stream.getAudioTracks()) {
      const makeHandler = (type) => () => {
        this._log(`track-${type}`, {
          trackId: track.id,
          label: track.label,
          readyState: track.readyState,
        });

        if (type === 'ended' && this._active) {
          this._escalateFatal('audio-track-ended', { trackId: track.id });
        }
      };
      for (const type of ['ended', 'mute', 'unmute']) {
        const fn = makeHandler(type);
        track.addEventListener(type, fn);
        this._trackHandlers.push({ track, type, fn });
      }
    }
  }

  _detachStream() {
    for (const { track, type, fn } of this._trackHandlers) {
      try {
        track.removeEventListener(type, fn);
      } catch (_err) {}
    }
    this._trackHandlers = [];
  }
}

export function createMicWatchdog(options = {}) {
  return new MicWatchdog(options);
}

export { MicWatchdog };
