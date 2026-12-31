export const REALTIME_URL = 'wss://api.x.ai/v1/realtime';
export const DEFAULT_MODEL = 'grok-voice-latest';

export class RealtimeSession {
  constructor({ model = DEFAULT_MODEL, localFunctionNames = [] } = {}) {
    this.model = model;
    this.ws = null;
    this.conversationId = null;

    this.onOpen = null;
    this.onClose = null;
    this.onError = null;
    this.onSessionUpdated = null;
    this.onSpeechStarted = null;
    this.onSpeechStopped = null;
    this.onUserTranscriptUpdated = null;
    this.onAssistantTranscriptDelta = null;
    this.onAssistantTranscriptDone = null;
    this.onAudioDelta = null;
    this.onFunctionCall = null;
    this.onServerToolCall = null;
    this.onResponseCreated = null;
    this.onResponseDone = null;
    this.onRawEvent = null;

    this.onToolCallsSettled = null;
    this._inFlightCalls = 0;

    this.setLocalFunctionNames(localFunctionNames);
  }

  setLocalFunctionNames(names) {
    this._localFunctionNames = new Set(Array.isArray(names) ? names : []);
  }

  isLocalFunction(name) {
    return this._localFunctionNames.has(name);
  }

  connect(ephemeralToken) {
    return new Promise((resolve, reject) => {
      const url = `${REALTIME_URL}?model=${encodeURIComponent(this.model)}`;
      let ws;
      try {
        ws = new WebSocket(url, [`xai-client-secret.${ephemeralToken}`]);
      } catch (err) {
        reject(err);
        return;
      }
      this.ws = ws;

      const onOpen = () => {
        if (this.onOpen) this.onOpen();
        resolve();
      };
      const onError = (err) => {
        if (this.onError) this.onError(err);
        reject(err);
      };

      ws.addEventListener('open', onOpen, { once: true });
      ws.addEventListener('error', onError, { once: true });
      ws.addEventListener('close', (event) => {
        if (this.onClose) this.onClose(event);
      });
      ws.addEventListener('message', (event) => this._handleMessage(event));
    });
  }

  isOpen() {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  _send(obj) {
    if (!this.isOpen()) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  updateSession(sessionPatch) {
    return this._send({ type: 'session.update', session: sessionPatch });
  }

  appendAudio(base64Pcm16) {
    return this._send({ type: 'input_audio_buffer.append', audio: base64Pcm16 });
  }

  sendFunctionCallOutput(callId, output) {
    const text = typeof output === 'string' ? output : JSON.stringify(output);
    return this._send({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: callId, output: text },
    });
  }

  requestResponse(instructionsOverride) {
    const response = instructionsOverride ? { instructions: instructionsOverride } : {};
    return this._send({ type: 'response.create', response });
  }

  sendForceMessage(text, interruptible = true) {
    return this._send({
      type: 'conversation.item.create',
      item: {
        type: 'force_message',
        role: 'assistant',
        interruptible,
        content: [{ type: 'output_text', text }],
      },
    });
  }

  close() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch (_err) {}
    }
  }

  async _handleMessage(event) {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch (_err) {
      return;
    }
    if (this.onRawEvent) this.onRawEvent(data);

    switch (data.type) {
      case 'conversation.created':
        this.conversationId = data.conversation && data.conversation.id;
        break;

      case 'session.updated':
        if (this.onSessionUpdated) this.onSessionUpdated(data);
        break;

      case 'input_audio_buffer.speech_started':
        if (this.onSpeechStarted) this.onSpeechStarted(data);
        break;

      case 'input_audio_buffer.speech_stopped':
        if (this.onSpeechStopped) this.onSpeechStopped(data);
        break;

      case 'conversation.item.input_audio_transcription.updated':
        if (this.onUserTranscriptUpdated) {
          this.onUserTranscriptUpdated(data.item_id, data.transcript || '');
        }
        break;

      case 'response.output_audio_transcript.delta':
        if (this.onAssistantTranscriptDelta) {
          this.onAssistantTranscriptDelta(data.item_id, data.delta || '', data.response_id);
        }
        break;

      case 'response.output_audio_transcript.done':
        if (this.onAssistantTranscriptDone) {
          this.onAssistantTranscriptDone(data.item_id, data.transcript || '');
        }
        break;

      case 'response.audio.delta':
      case 'response.output_audio.delta':
        if (this.onAudioDelta) {
          this.onAudioDelta(data.delta, data.item_id, data.response_id);
        }
        break;

      case 'response.function_call_arguments.done': {
        let args = {};
        try {
          args = JSON.parse(data.arguments || '{}');
        } catch (_err) {
          args = {};
        }

        if (!this.isLocalFunction(data.name)) {
          if (this.onServerToolCall)
            this.onServerToolCall({ name: data.name, callId: data.call_id, arguments: args });
          break;
        }

        if (!this.onFunctionCall) break;
        this._inFlightCalls += 1;
        try {
          const output = await this.onFunctionCall({
            name: data.name,
            callId: data.call_id,
            arguments: args,
          });
          this.sendFunctionCallOutput(data.call_id, output);
        } finally {
          this._inFlightCalls -= 1;
          if (this._inFlightCalls === 0 && this.onToolCallsSettled) this.onToolCallsSettled();
        }
        break;
      }

      case 'response.created':
        if (this.onResponseCreated) this.onResponseCreated(data);
        break;

      case 'response.done':
        if (this.onResponseDone) this.onResponseDone(data);
        break;

      case 'error':
        if (this.onError) this.onError(data.error || data);
        break;

      default:
        break;
    }
  }
}
