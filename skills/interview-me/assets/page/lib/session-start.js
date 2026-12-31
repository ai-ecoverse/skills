import { BASE_DIR } from './constants.js';

export function createSessionStart(ctx) {
  const {
    workletUrl,
    AudioPlayer,
    RealtimeSession,
    buildTools,
    buildInstructions,
    buildSessionConfig,
    TranscriptStore,
    createHumanRecorder,
    createAgentRecorder,
    createChunkFlusher,
    prepareMultiCamRecording,
    PARTS_ROOT,
    getSessionsRoot,
    safeDiag,
    mintEphemeralToken,
    int16ToBase64,
    createMicWatchdog,
    createStreamWatchdog,
    createWrapupController,
    wrapupOffsetMs,
    WRAP_UP_MESSAGE,
    WRAP_UP_TIME_CHECK_CALL_ID,
    WRAP_UP_TIME_CHECK_PAYLOAD,
    WRAP_UP_DIRECTIVE,
    SILENCE_SUSTAIN_MS,
    WRAP_UP_FALLBACK_DELAY_MS,
    appendWrapupDirective,
    MODEL,
    withTimeout,
    el,
    state,
    uiState,
    setSpeaking,
    setMicWarning,
    setStreamWarning,
    addChip,
    renderTranscript,
    safeAttachCameraPreview,
    describePreviewFailure,
    stopLevelMeterTest,
    stopPreviewCameras,
    startCountdown,
    startWaveforms,
    stopInterview,
    showScreen,
    getSessionLengthMs,
  } = ctx;

  function gatherConfig() {
    const parseList = (value, max) =>
      value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, max);

    const kbMode = el.kbMode.value === 'local' ? 'local' : 'collection';
    return {
      topic: el.brief.value,
      kbMode,
      kbPath: el.kbPath.value.trim() || `${BASE_DIR}/kb/`,
      collectionId: kbMode === 'collection' ? el.collectionSelect.value || null : null,
      webSearch: el.webSearch.checked,
      xSearch: el.xSearch.checked,
      webAllowedDomains: parseList(el.webDomains.value, 5),
      xAllowedHandles: parseList(el.xHandles.value, 20),
      voice: el.voice.value || 'eve',
      micDeviceId: el.micSelect.value || undefined,
      camDeviceId: el.camSelect.value || undefined,
    };
  }

  async function onStartInterview() {
    el.startBtn.disabled = true;
    el.setupStatus.textContent = 'Preparing session…';
    const config = gatherConfig();
    state.config = config;
    stopLevelMeterTest();

    if (typeof stopPreviewCameras === 'function') stopPreviewCameras();

    try {
      const audioConstraint = config.micDeviceId
        ? { deviceId: { exact: config.micDeviceId } }
        : true;
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
      } catch (_err) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      if (state.rawStream) state.rawStream.getTracks().forEach((t) => void t.stop());
      state.rawStream = stream;

      if (config.kbMode === 'local') {
        el.setupStatus.textContent = 'Loading knowledge base…';
        await state.kb.loadFromDir(
          config.kbPath,
          (p) => slicc.readDir(p),
          (p) => slicc.readFile(p)
        );
        el.kbStatus.textContent = state.kb.isEmpty()
          ? 'No documents found at that path — continuing with search tools only.'
          : `Loaded ${state.kb.files.length} document(s): ${state.kb.files.map((f) => f.filename).join(', ')}`;
      }

      el.setupStatus.textContent = 'Minting ephemeral token…';
      const token = await withTimeout(
        mintEphemeralToken(slicc.xai, 280),
        15000,
        'mintEphemeralToken'
      );

      el.setupStatus.textContent = 'Connecting…';
      await beginSession(config, token.value);
    } catch (err) {
      el.setupStatus.textContent = `Failed to start: ${err.message}`;
      el.startBtn.disabled = false;

      if (state.session) {
        state.session.onClose = null;
        state.session.close();
        state.session = null;
      }

      uiState.clearSession();
    }
  }

  async function beginSession(config, ephemeralToken) {
    state.t0 = Date.now();

    const sessionDirForMarker = `${getSessionsRoot()}/${new Date(state.t0).toISOString().replace(/[:.]/g, '-')}`;
    await uiState.markSessionStarted({ sessionDir: sessionDirForMarker, startedAt: state.t0 });
    state.transcript = new TranscriptStore(state.t0);
    state.ended = false;
    state.pendingForceMessageText = null;
    state.forceMessageItemIds = new Set();

    state.sessionLengthMs = getSessionLengthMs();

    const audioCtx = new AudioContext({ sampleRate: 24000 });
    state.audioCtx = audioCtx;

    const micWatchdog = createMicWatchdog({
      onStall: (info) => {
        addChip('mic stalled', `${Math.round(info.sinceLastFrameMs / 1000)}s no audio`, true);
        setMicWarning(true);
      },
      onRecovered: (info) => {
        addChip('mic recovered', `after ${Math.round(info.stalledForMs / 1000)}s`);
        setMicWarning(false);
      },
      onFatal: (info) => {
        addChip('mic failed', info.reason, true);
        setMicWarning(true);
        stopInterview('mic-watchdog-fatal');
      },
      onDiagnostic: () => {
        state.micWatchdogEvents = micWatchdog.getEvents();
      },
    });
    state.micWatchdog = micWatchdog;
    micWatchdog.attachAudioContext(audioCtx);
    micWatchdog.attachStream(state.rawStream);

    const streamWatchdog = createStreamWatchdog({
      onStall: (info) => {
        addChip(
          'stream stalled',
          `${Math.round(info.sinceLastEventMs / 1000)}s no server events`,
          true
        );
        setStreamWarning(true);
      },
      onRecovered: (info) => {
        addChip('stream recovered', `after ${Math.round(info.stalledForMs / 1000)}s`);
        setStreamWarning(false);
      },
      onFatal: (info) => {
        addChip('stream failed', info.reason, true);
        setStreamWarning(true);
        stopInterview('stream-stalled');
      },
      onEmptyResponse: (info) => {
        addChip('empty response', info.itemId ? `item ${info.itemId}` : 'no transcript text', true);
      },
      onDiagnostic: () => {
        state.streamWatchdogEvents = streamWatchdog.getEvents();
      },
    });
    state.streamWatchdog = streamWatchdog;

    const wrapupController = createWrapupController({
      wrapAtMs: state.sessionLengthMs - wrapupOffsetMs(state.sessionLengthMs),
      fallbackDelayMs: WRAP_UP_FALLBACK_DELAY_MS,
      silenceSustainMs: SILENCE_SUSTAIN_MS,
      sendTimeCheck: () => {
        if (state.session && state.session.isOpen()) {
          state.session.sendFunctionCallOutput(
            WRAP_UP_TIME_CHECK_CALL_ID,
            WRAP_UP_TIME_CHECK_PAYLOAD
          );
        }
      },
      sendDirective: () => {
        const current = (state.lastSessionConfig && state.lastSessionConfig.instructions) || '';
        const updated = appendWrapupDirective(current, WRAP_UP_DIRECTIVE);
        if (state.lastSessionConfig) state.lastSessionConfig.instructions = updated;
        if (state.session && state.session.isOpen()) {
          state.session.updateSession({ instructions: updated });
        }
        addChip('wrap-up', 'asked the model to close after your next answer');
      },
      sendFallbackMessage: () => {
        if (state.session && state.session.isOpen()) {
          state.session.sendForceMessage(WRAP_UP_MESSAGE, true);

          state.pendingForceMessageText = WRAP_UP_MESSAGE;
        }
        addChip('wrap-up fallback', 'closing line sent (no natural close yet)', true);
      },
      onClosingTurnComplete: () => {
        addChip('wrap-up', 'closing turn complete');
        (state.player ? state.player.waitForDrain() : Promise.resolve()).then(() => {
          if (!state.ended && !wrapupController.getStatus().userSpeaking) {
            stopInterview('wrapped-up');
          }
        });
      },
      onSustainedSilence: () => {
        addChip('wrap-up', 'ended on sustained silence');
        if (!state.ended) {
          stopInterview('wrapped-up');
        }
      },
      onDiagnostic: () => {
        state.wrapupControllerEvents = wrapupController.getEvents();
      },
    });
    state.wrapupController = wrapupController;

    await audioCtx.audioWorklet.addModule(workletUrl);

    const micSource = audioCtx.createMediaStreamSource(state.rawStream);
    const micAnalyser = audioCtx.createAnalyser();
    micAnalyser.fftSize = 1024;
    micSource.connect(micAnalyser);
    state.micAnalyser = micAnalyser;

    const workletNode = new AudioWorkletNode(audioCtx, 'mic-capture-processor', {
      processorOptions: { sampleRate: audioCtx.sampleRate },
    });
    micSource.connect(workletNode);
    state.micWorkletNode = workletNode;
    state.micSourceNode = micSource;

    const player = new AudioPlayer(audioCtx, 24000);
    state.player = player;

    const partsRoot = `${PARTS_ROOT}/${new Date(state.t0).toISOString().replace(/[:.]/g, '-')}`;
    state.partsRoot = partsRoot;
    const sharedAudioTrack = state.rawStream ? state.rawStream.getAudioTracks()[0] || null : null;
    state.sharedAudioTrack = sharedAudioTrack;

    let videoDevices = [];
    try {
      const devices = await withTimeout(
        navigator.mediaDevices.enumerateDevices(),
        8000,
        'enumerateDevices'
      );
      videoDevices = devices.filter((d) => d.kind === 'videoinput');
    } catch (err) {
      safeDiag('multicam:enumerate-failed', { message: err && err.message });
    }

    let multicam = null;
    try {
      multicam = await prepareMultiCamRecording({
        videoDevices,
        sharedAudioTrack,
        heroDeviceId: config.camDeviceId,
        partsRoot,
        slicc,
      });
    } catch (err) {
      safeDiag('multicam:setup-failed-audio-only', { message: err && err.message });
      multicam = null;
    }

    if (multicam) {
      state.multicam = multicam;
      state.humanRecorder = multicam.heroRecorder;
      state.cameras = multicam.cameras;
      state.flushers = multicam.flushers;
      state.hasVideo = multicam.opened.length > 0;
      safeDiag('multicam:prepared', {
        opened: multicam.opened.length,
        angles: multicam.cameras.length,
        failures: multicam.failures.length,
      });
    } else {
      state.multicam = null;
      state.humanRecorder = createHumanRecorder(
        new MediaStream(sharedAudioTrack ? [sharedAudioTrack] : [])
      );
      state.cameras = [];
      state.flushers = {};
      state.hasVideo = false;
      try {
        state.flushers.human = createChunkFlusher({
          slicc,
          withTimeout,
          partsDir: `${partsRoot}/human`,
          name: 'human',
          onDiagnostic: safeDiag,
        });
        state.humanRecorder.attachFlusher(state.flushers.human);
      } catch (err) {
        safeDiag('chunk-flush:setup-failed', { message: err && err.message });
      }
    }

    state.agentRecorder = createAgentRecorder(player.stream);
    try {
      state.flushers.agent = createChunkFlusher({
        slicc,
        withTimeout,
        partsDir: `${partsRoot}/agent`,
        name: 'agent',
        onDiagnostic: safeDiag,
      });
      state.agentRecorder.attachFlusher(state.flushers.agent);
    } catch (err) {
      safeDiag('chunk-flush:setup-failed', { message: err && err.message, which: 'agent' });
    }

    const sourceMaterial =
      config.kbMode === 'local'
        ? state.kb.sourceMaterial(config.topic || 'the interview topic')
        : '';

    const instructions = buildInstructions({
      topic: config.topic,
      sourceMaterial,
      sessionMinutes: state.sessionLengthMs / 60000,
    });
    const tools = buildTools(config);
    const sessionConfig = buildSessionConfig({ voice: config.voice, instructions, tools });
    state.lastSessionConfig = sessionConfig;

    const localFunctionNames = tools.filter((t) => t.type === 'function').map((t) => t.name);
    const session = new RealtimeSession({ model: MODEL, localFunctionNames });
    state.session = session;
    wireSessionHooks(session);
    streamWatchdog.attachSession(session);

    await withTimeout(session.connect(ephemeralToken), 15000, 'session.connect');
    session.updateSession(sessionConfig);

    workletNode.port.onmessage = (event) => {
      if (event.data && event.data.type === 'chunk') {
        const int16 = new Int16Array(event.data.buffer);
        session.appendAudio(int16ToBase64(int16));
        micWatchdog.noteFrameAppended();
      }
    };
    micWatchdog.start();
    streamWatchdog.start();

    if (state.multicam) {
      const startInfo = state.multicam.startAll([state.agentRecorder]);
      state.recorderStartWall = startInfo.startWall;
      state.recorderStartSpreadMs = startInfo.startSpreadMs;
    } else {
      state.humanRecorder.start();
      state.agentRecorder.start();
    }

    showScreen('live');

    startCountdown();
    startWaveforms();

    const heroTrack =
      state.multicam && state.multicam.heroOpened ? state.multicam.heroOpened.track : null;
    const liveStream = heroTrack ? new MediaStream([heroTrack]) : state.rawStream;
    const previewResult = await safeAttachCameraPreview(el.liveVideo, liveStream, 'live-screen');
    if (!previewResult.ok) {
      addChip('preview', describePreviewFailure(previewResult), true);
    }
  }

  function wireSessionHooks(session) {
    const responseCreatedAt = new Map();
    const summarizeResponse = (data) => {
      const response = data && data.response;
      const outputItemIds = Array.isArray(response && response.output)
        ? response.output.map((item) => item && item.id).filter(Boolean)
        : [];
      return { responseId: (response && response.id) || null, outputItemIds };
    };
    session.onResponseCreated = (data) => {
      const { responseId, outputItemIds } = summarizeResponse(data);
      if (responseId) responseCreatedAt.set(responseId, Date.now());
      window.__imDiag && window.__imDiag('response-created', { responseId, outputItemIds });
      if (state.wrapupController) state.wrapupController.noteResponseCreated();
    };

    session.onError = (err) => {
      addChip('error', (err && err.message) || 'error', true);
    };

    session.onClose = (event) => {
      window.__imDiag &&
        window.__imDiag('session-closed', {
          code: event && event.code,
          reason: event && event.reason,
          wasClean: event && event.wasClean,
          alreadyEnded: state.ended,
        });
      if (state.ended) return;
      addChip('connection closed', event && event.reason ? event.reason : 'unexpected', true);
      setSpeaking('idle');
      stopInterview('connection-closed');
    };

    session.onSpeechStarted = () => {
      setSpeaking('user');
      if (state.player) state.player.flush();
      if (state.wrapupController) state.wrapupController.noteUserSpeechStarted();
    };
    session.onSpeechStopped = (data) => {
      setSpeaking('idle');
      if (state.wrapupController) state.wrapupController.noteUserSpeechStopped();

      if (data && data.item_id) {
        state.transcript.markUserFinal(data.item_id);
        renderTranscript();
      }
    };

    session.onUserTranscriptUpdated = (itemId, text) => {
      state.transcript.setUserTranscript(itemId, text);
      renderTranscript();
    };

    session.onAssistantTranscriptDelta = (itemId, delta) => {
      if (claimForceMessageItem(itemId)) return;
      state.transcript.appendAssistantDelta(itemId, delta);
      setSpeaking('agent');
      renderTranscript();
      if (state.streamWatchdog) state.streamWatchdog.noteAssistantDelta(itemId);
    };
    session.onAssistantTranscriptDone = (itemId, text) => {
      if (claimForceMessageItem(itemId)) return;
      state.transcript.markAssistantFinal(itemId, text);
      renderTranscript();

      if (state.streamWatchdog) state.streamWatchdog.noteAssistantResponseDone(itemId, text);
    };

    session.onAudioDelta = (base64) => {
      if (state.player) state.player.enqueueBase64(base64);
    };

    session.onFunctionCall = async ({ name, arguments: args }) => {
      const query = args && args.query ? args.query : '';
      state.transcript.logTool(name, query);
      addChip(name, query);
      renderTranscript();
      if (name === 'lookup_documents') {
        return state.kb.lookupDocuments(query);
      }
      return { error: `Unknown function: ${name}` };
    };

    session.onServerToolCall = ({ name, arguments: args }) => {
      const query = args && args.query ? args.query : '';
      state.transcript.logTool(name, query);
      addChip(name, query);
      renderTranscript();
    };

    session.onToolCallsSettled = () => {
      state.awaitingContinuation = true;
      (state.player ? state.player.waitForDrain() : Promise.resolve()).then(() => {
        if (state.awaitingContinuation && session.isOpen()) {
          session.requestResponse();
          state.awaitingContinuation = false;
        }
      });
    };

    session.onResponseDone = (data) => {
      const { responseId, outputItemIds } = summarizeResponse(data);
      const createdAt = responseId ? responseCreatedAt.get(responseId) : null;
      const elapsedMs = createdAt != null ? Date.now() - createdAt : null;
      if (responseId) responseCreatedAt.delete(responseId);
      window.__imDiag && window.__imDiag('response-done', { responseId, outputItemIds, elapsedMs });
      if (state.wrapupController) state.wrapupController.noteResponseDone();

      const output = data && data.response && data.response.output;
      if (Array.isArray(output)) {
        for (const item of output) {
          if (item && typeof item.type === 'string' && /search/i.test(item.type)) {
            addChip(item.type, item.query || '');
          }
        }
      }
      setSpeaking('idle');
    };
  }

  function claimForceMessageItem(itemId) {
    if (state.forceMessageItemIds.has(itemId)) return true;
    if (!state.pendingForceMessageText) return false;
    if (state.transcript.hasItem(itemId)) return false;

    state.forceMessageItemIds.add(itemId);
    state.transcript.recordForcedMessage(itemId, state.pendingForceMessageText);
    state.pendingForceMessageText = null;
    renderTranscript();
    return true;
  }

  return { gatherConfig, onStartInterview, beginSession, wireSessionHooks, claimForceMessageItem };
}
