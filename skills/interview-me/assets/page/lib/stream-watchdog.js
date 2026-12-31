const DEFAULTS = {
  silenceThresholdMs: 20000,
  pollIntervalMs: 1000,
  fatalAfterMs: 45000,
};

class StreamWatchdog {
  constructor(options = {}) {
    this._silenceThresholdMs = options.silenceThresholdMs ?? DEFAULTS.silenceThresholdMs;
    this._pollIntervalMs = options.pollIntervalMs ?? DEFAULTS.pollIntervalMs;
    this._fatalAfterMs = options.fatalAfterMs ?? DEFAULTS.fatalAfterMs;

    this._now = options.now || (() => Date.now());
    this._setIntervalFn = options.setIntervalFn || ((fn, ms) => setInterval(fn, ms));
    this._clearIntervalFn = options.clearIntervalFn || ((h) => clearInterval(h));

    this.onStall = options.onStall || null;
    this.onRecovered = options.onRecovered || null;
    this.onFatal = options.onFatal || null;
    this.onDiagnostic = options.onDiagnostic || null;
    this.onEmptyResponse = options.onEmptyResponse || null;

    this._events = [];
    this._active = false;
    this._disposed = false;
    this._fatal = false;

    this._eventCount = 0;
    this._lastEventAt = null;
    this._stalled = false;
    this._stallStartedAt = null;
    this._nudgeAttempted = false;

    this._session = null;
    this._prevOnRawEvent = null;
    this._ownOnRawEvent = null;

    this._itemsWithDelta = new Set();

    this._timerHandle = null;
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
      eventCount: this._eventCount,
      lastEventAgeMs: this._lastEventAt == null ? null : this._now() - this._lastEventAt,
    };
  }

  shouldAbortSession() {
    return this._fatal;
  }

  start() {
    if (this._disposed) throw new Error('StreamWatchdog: cannot start() after dispose()');
    this._active = true;
    this._lastEventAt = this._now();
    this._stalled = false;
    this._stallStartedAt = null;
    this._nudgeAttempted = false;
    this._log('watchdog-start', {});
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
    this._detachSession();
    this._log('watchdog-stop', {});
    this._disposed = true;
  }

  dispose() {
    this.stop();
  }

  noteServerEvent(type) {
    this._eventCount += 1;
    this._lastEventAt = this._now();
    if (this._stalled) {
      const stalledForMs = this._now() - this._stallStartedAt;
      this._stalled = false;
      this._nudgeAttempted = false;
      this._log('recovered', {
        stalledForMs,
        eventCount: this._eventCount,
        lastEventType: type || null,
      });
      if (this.onRecovered) this.onRecovered({ stalledForMs, eventCount: this._eventCount });
    }
  }

  poll() {
    if (!this._active) return;
    if (this._lastEventAt == null) return;

    const age = this._now() - this._lastEventAt;
    if (age >= this._silenceThresholdMs && !this._stalled) {
      this._stalled = true;
      this._stallStartedAt = this._now() - age;
      this._log('stall', { sinceLastEventMs: age, eventCount: this._eventCount });
      if (this.onStall) this.onStall({ sinceLastEventMs: age, eventCount: this._eventCount });
      this._attemptNudge();
    }

    if (this._stalled) {
      const stalledForMs = this._now() - this._stallStartedAt;
      if (stalledForMs >= this._fatalAfterMs) {
        this._escalateFatal('silence-exceeded-fatal-threshold', { stalledForMs });
      }
    }
  }

  _attemptNudge() {
    if (this._nudgeAttempted || !this._session) return;
    this._nudgeAttempted = true;
    this._log('nudge-attempt', {});
    try {
      const sent = this._session.isOpen() && this._session.updateSession({});
      this._log(sent ? 'nudge-sent' : 'nudge-not-sent', { sent: !!sent });
      if (!sent) this._escalateFatal('socket-not-open-at-nudge', {});
    } catch (err) {
      this._log('nudge-error', { message: err && err.message });
      this._escalateFatal('nudge-threw', { message: err && err.message });
    }
  }

  _escalateFatal(reason, detail = {}) {
    if (this._fatal) return;
    this._fatal = true;
    const entry = this._log('fatal', { reason, ...detail });
    if (this.onFatal)
      this.onFatal({ reason, detail, events: this.getEvents(), triggeredAt: entry.t });
  }

  attachSession(session) {
    this._detachSession();
    this._session = session;
    this._prevOnRawEvent = session.onRawEvent || null;
    const prev = this._prevOnRawEvent;

    this._ownOnRawEvent = (event) => {
      this.noteServerEvent(event && event.type);
      if (prev) prev(event);
    };
    session.onRawEvent = this._ownOnRawEvent;
  }

  _detachSession() {
    if (this._session && this._ownOnRawEvent) {
      if (this._session.onRawEvent === this._ownOnRawEvent) {
        this._session.onRawEvent = this._prevOnRawEvent;
      } else {
        this._log('detach-left-foreign-hook', {});
      }
    }
    this._session = null;
    this._prevOnRawEvent = null;
    this._ownOnRawEvent = null;
  }

  noteAssistantDelta(itemId) {
    if (itemId) this._itemsWithDelta.add(itemId);
  }

  noteAssistantResponseDone(itemId, finalText) {
    const hadDelta = itemId ? this._itemsWithDelta.has(itemId) : false;
    if (itemId) this._itemsWithDelta.delete(itemId);
    const isEmpty = !hadDelta && (!finalText || !String(finalText).trim());
    if (isEmpty) {
      const entry = this._log('empty-response-warning', { itemId: itemId || null });
      if (this.onEmptyResponse) this.onEmptyResponse({ itemId: itemId || null, entry });
    }
    return { hadDelta, isEmpty };
  }
}

export function createStreamWatchdog(options = {}) {
  return new StreamWatchdog(options);
}

export { StreamWatchdog };
