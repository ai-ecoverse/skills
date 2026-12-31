class WrapupController {
  constructor(options = {}) {
    this._wrapAtMs = options.wrapAtMs;
    if (typeof this._wrapAtMs !== 'number')
      throw new Error('WrapupController requires a numeric wrapAtMs');
    this._fallbackDelayMs =
      typeof options.fallbackDelayMs === 'number' ? options.fallbackDelayMs : 20000;
    this._silenceSustainMs =
      typeof options.silenceSustainMs === 'number' ? options.silenceSustainMs : 5000;

    this._sendTimeCheck = options.sendTimeCheck || null;
    this._sendDirective = options.sendDirective || null;
    this._sendFallbackMessage = options.sendFallbackMessage || null;
    this._onClosingTurnComplete = options.onClosingTurnComplete || null;
    this._onSustainedSilence = options.onSustainedSilence || null;
    this._onDiagnostic = options.onDiagnostic || null;

    this._events = [];

    this._userSpeaking = false;
    this._directiveSent = false;
    this._directiveSentAtElapsedMs = null;
    this._responseInFlight = false;
    this._closingResponseInFlight = false;
    this._closingTurnSeen = false;
    this._fallbackSent = false;
    this._silenceStartedAtElapsedMs = null;
    this._silenceStopSent = false;
    this._fallbackDeferralsLogged = {};
  }

  _log(type, detail = {}) {
    const entry = { t: Date.now(), type, detail };
    this._events.push(entry);
    if (this._onDiagnostic) this._onDiagnostic(entry);
    return entry;
  }

  getEvents() {
    return this._events.slice();
  }

  getStatus() {
    return {
      userSpeaking: this._userSpeaking,
      directiveSent: this._directiveSent,
      responseInFlight: this._responseInFlight,
      closingResponseInFlight: this._closingResponseInFlight,
      closingTurnSeen: this._closingTurnSeen,
      fallbackSent: this._fallbackSent,
      silenceStopSent: this._silenceStopSent,
    };
  }

  noteUserSpeechStarted() {
    this._userSpeaking = true;
    this._log('user-speech-started', {});
  }

  noteUserSpeechStopped() {
    this._userSpeaking = false;
    this._log('user-speech-stopped', {});
  }

  noteResponseCreated() {
    this._responseInFlight = true;
    if (this._directiveSent && !this._closingResponseInFlight && !this._closingTurnSeen) {
      this._closingResponseInFlight = true;
      this._log('closing-response-created', {});
    }
  }

  noteResponseDone() {
    this._responseInFlight = false;
    if (this._closingResponseInFlight) {
      this._closingResponseInFlight = false;
      this._closingTurnSeen = true;
      this._log('closing-turn-complete', {});
      if (this._onClosingTurnComplete) this._onClosingTurnComplete();
    }
  }

  poll(elapsedMs, playbackDrained = true) {
    if (!this._directiveSent) {
      if (elapsedMs < this._wrapAtMs) return;
      this._directiveSent = true;
      this._directiveSentAtElapsedMs = elapsedMs;
      this._log('time-check-sent', { elapsedMs });
      if (this._sendTimeCheck) this._sendTimeCheck();
      this._log('directive-sent', { elapsedMs });
      if (this._sendDirective) this._sendDirective();
      return;
    }

    if (!this._silenceStopSent) {
      const closeDelivered = this._closingTurnSeen || this._fallbackSent;
      const silentNow =
        closeDelivered && !this._userSpeaking && !this._responseInFlight && playbackDrained;
      if (silentNow) {
        if (this._silenceStartedAtElapsedMs === null) this._silenceStartedAtElapsedMs = elapsedMs;
        const silentForMs = elapsedMs - this._silenceStartedAtElapsedMs;
        if (silentForMs >= this._silenceSustainMs) {
          this._silenceStopSent = true;
          this._log('silence-stop', { elapsedMs, silentForMs });
          if (this._onSustainedSilence) this._onSustainedSilence();
          return;
        }
      } else {
        this._silenceStartedAtElapsedMs = null;
      }
    }

    if (this._closingTurnSeen || this._fallbackSent) return;
    if (this._userSpeaking) return this._deferFallback('user-speaking');

    if (this._responseInFlight) return this._deferFallback('response-in-flight');

    if (!playbackDrained) return this._deferFallback('playback-draining');
    const sinceDirectiveMs = elapsedMs - this._directiveSentAtElapsedMs;
    if (sinceDirectiveMs >= this._fallbackDelayMs) {
      this._fallbackSent = true;
      this._log('fallback-sent', { elapsedMs, sinceDirectiveMs });
      if (this._sendFallbackMessage) this._sendFallbackMessage();
    }
  }

  _deferFallback(reason) {
    if (this._fallbackDeferralsLogged[reason]) return;
    this._fallbackDeferralsLogged[reason] = true;
    this._log('fallback-deferred', { reason });
  }
}

export function createWrapupController(options = {}) {
  return new WrapupController(options);
}

export { WrapupController };
