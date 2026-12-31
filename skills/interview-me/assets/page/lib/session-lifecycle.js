export function createSessionLifecycle(ctx) {
  const {
    blobToUint8Array,
    finalizeSession,
    HARD_BACKSTOP_GRACE_MS,
    MODEL,
    withTimeout,
    el,
    state,
    uiState,
    renderTranscriptInto,
    fmtMs,
    safeDiag,
    writeTimeoutForBytes,
    getSessionsRoot,
    buildCameraSyncInfo,
    getSessionLengthMs,
    getWaveStrokeColor,
  } = ctx;

  function startCountdown() {
    const tick = () => {
      if (state.ended) {
        clearInterval(state.countdownHandle);
        return;
      }
      const lengthMs = state.sessionLengthMs || getSessionLengthMs();
      const elapsed = Date.now() - state.t0;
      const remaining = Math.max(0, lengthMs - elapsed);
      el.countdown.textContent = fmtMs(remaining);
      el.countdown.classList.toggle('im-countdown--warn', remaining <= 60000 && remaining > 20000);
      el.countdown.classList.toggle('im-countdown--danger', remaining <= 20000);

      if (state.wrapupController) {
        state.wrapupController.poll(elapsed, state.player ? !state.player.isDraining() : true);
      }

      if (elapsed >= lengthMs + HARD_BACKSTOP_GRACE_MS) {
        clearInterval(state.countdownHandle);
        stopInterview('timeout');
        return;
      }
    };
    state.countdownHandle = setInterval(tick, 250);
    tick();
  }

  function startWaveforms() {
    const userCtx = el.waveUser.getContext('2d');
    const agentCtx = el.waveAgent.getContext('2d');
    const userData = new Uint8Array(state.micAnalyser ? state.micAnalyser.fftSize : 1024);
    const agentData = new Uint8Array(state.player ? state.player.analyser.fftSize : 1024);

    const draw = (ctx, canvas, analyser, data) => {
      if (!analyser) return;
      analyser.getByteTimeDomainData(data);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.beginPath();
      const sliceWidth = canvas.width / data.length;
      let x = 0;
      for (let i = 0; i < data.length; i++) {
        const v = data[i] / 128.0;
        const y = (v * canvas.height) / 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        x += sliceWidth;
      }
      ctx.lineWidth = 2;
      ctx.strokeStyle = getWaveStrokeColor();
      ctx.stroke();
    };

    const tick = () => {
      if (state.ended) return;
      draw(userCtx, el.waveUser, state.micAnalyser, userData);
      draw(agentCtx, el.waveAgent, state.player && state.player.analyser, agentData);
      state.waveHandle = requestAnimationFrame(tick);
    };
    tick();
  }

  async function stopInterview(reason) {
    if (state.ended) return;
    state.ended = true;

    showSavingScreen();

    if (state.micWatchdog) {
      state.micWatchdog.stop();
    }
    if (state.streamWatchdog) {
      state.streamWatchdog.stop();
    }

    if (state.countdownHandle) clearInterval(state.countdownHandle);
    if (state.waveHandle) cancelAnimationFrame(state.waveHandle);

    if (state.session) {
      state.session.close();
    }
    if (state.micWorkletNode) {
      try {
        state.micWorkletNode.port.postMessage({ type: 'stop' });
      } catch (_err) {}
    }

    const endedAt = Date.now();
    const durationMs = state.t0 ? endedAt - state.t0 : 0;

    const stopWithFallback = (recorder) => {
      if (!recorder) return Promise.resolve(null);
      return withTimeout(recorder.stop(), 8000, 'recorder.stop').catch((err) => {
        window.__imDiag && window.__imDiag('recorder-stop-timeout', { message: err.message });
        return recorder.blob();
      });
    };
    const [humanBlob, agentBlob] = await Promise.all([
      stopWithFallback(state.humanRecorder),
      stopWithFallback(state.agentRecorder),
    ]);
    state.humanBlob = humanBlob;
    state.agentBlob = agentBlob;

    const cameras = Array.isArray(state.cameras) ? state.cameras : [];
    if (cameras.length) {
      await Promise.all(
        cameras.map(async (cam) => {
          cam.blob = await stopWithFallback(cam.recorder);
        })
      );
    }

    if (state.multicam && Array.isArray(state.multicam.opened)) {
      for (const o of state.multicam.opened) {
        try {
          if (o.meter) o.meter.stopped = true;
          if (o.stream) o.stream.getTracks().forEach((t) => void t.stop());
        } catch (_err) {}
      }
    }

    if (cameras.length && state.multicam && typeof buildCameraSyncInfo === 'function') {
      try {
        const { syncInfo } = buildCameraSyncInfo({
          opened: state.multicam.opened,
          cameras,
          humanBlob: state.humanBlob,
          startWall: state.recorderStartWall,
          startSpreadMs: state.recorderStartSpreadMs,
          sharedAudioTrack: state.sharedAudioTrack,
          endedAt,
        });
        state.syncInfo = syncInfo;
      } catch (err) {
        window.__imDiag &&
          window.__imDiag('multicam:syncinfo-failed', { message: err && err.message });
      }
    }

    if (state.rawStream) state.rawStream.getTracks().forEach((t) => void t.stop());
    if (state.audioCtx) {
      try {
        await state.audioCtx.close();
      } catch (_err) {}
    }

    await writeSessionArtifacts(endedAt, durationMs, reason);

    await uiState.clearSession();

    const finalizeResult = await finalizeSession(slicc, {
      sessionDir: state.sessionDir,
      endReason: reason,
      durationMs,
      transcriptEntries: state.transcript.toJSON(),
      diagnosticsEntries: collectDiagnosticsEntries(),
      humanBytes: state.humanBlob ? state.humanBlob.size : null,
      agentBytes: state.agentBlob ? state.agentBlob.size : null,

      sessionStartMs: state.t0,
      sessionEndMs: endedAt,
    });
    window.__imDiag && window.__imDiag('session-finalize-result', finalizeResult);

    showReview(endedAt, durationMs, reason);
  }

  function collectDiagnosticsEntries() {
    const base = window.__IM_DIAG__ || [];
    const micEvents = state.micWatchdog
      ? state.micWatchdog
          .getEvents()
          .map((e) => ({ t: e.t, stage: `mic-watchdog:${e.type}`, detail: e.detail }))
      : [];
    const streamEvents = state.streamWatchdog
      ? state.streamWatchdog
          .getEvents()
          .map((e) => ({ t: e.t, stage: `stream-watchdog:${e.type}`, detail: e.detail }))
      : [];
    const wrapupEvents = state.wrapupController
      ? state.wrapupController
          .getEvents()
          .map((e) => ({ t: e.t, stage: `wrapup-controller:${e.type}`, detail: e.detail }))
      : [];
    return [...base, ...micEvents, ...streamEvents, ...wrapupEvents].sort(
      (a, b) => (a.t || 0) - (b.t || 0)
    );
  }

  async function writeSessionArtifacts(endedAt, durationMs, reason) {
    const iso = new Date(state.t0).toISOString().replace(/[:.]/g, '-');
    const dir = `${getSessionsRoot()}/${iso}`;
    state.sessionDir = dir;

    try {
      await slicc.mkdir(dir);

      state.mediaWrites = [];
      const saveMedia = async (label, blob, filename) => {
        const flusher = state.flushers && state.flushers[label];
        const destPath = `${dir}/${filename}`;
        const record = (detail) => {
          state.mediaWrites.push({ label, file: filename, ...detail });
          safeDiag(`media-write:${label}`, { file: filename, ...detail });
        };

        if (flusher && flusher.isUsable()) {
          const t = performance.now();
          const asm = await flusher.assemble(destPath);
          const stats = flusher.getStats();
          if (asm && asm.ok) {
            record({
              path: 'assembled-from-parts',
              method: asm.method,
              bytes: asm.actualBytes,
              parts: asm.parts,
              ms: Math.round(performance.now() - t),
              retries: stats.retries,
              degraded: !!asm.degraded,
            });
            await flusher.cleanup();
            return true;
          }

          record({
            path: 'assembly-failed-falling-back',
            reason: asm && asm.reason,
            retries: stats.retries,
          });
        } else if (flusher) {
          const stats = flusher.getStats();
          record({
            path: 'parts-unusable-falling-back',
            failedParts: stats.failedParts,
            droppedForBackpressure: stats.droppedForBackpressure,
            retries: stats.retries,
          });
        }

        if (!blob) {
          record({ path: 'skipped-no-blob' });
          return false;
        }
        try {
          const bytes = await blobToUint8Array(blob);
          const t = performance.now();
          await withTimeout(
            slicc.writeFileBinary(destPath, bytes),
            writeTimeoutForBytes(bytes.length),
            `writeFileBinary:${filename}`
          );
          record({
            path: 'whole-blob',
            bytes: bytes.length,
            ms: Math.round(performance.now() - t),
          });
          return true;
        } catch (err) {
          record({ path: 'failed', error: err.message });
          return false;
        }
      };

      const humanExt = state.humanRecorder ? state.humanRecorder.extension() : 'webm';
      const agentExt = state.agentRecorder ? state.agentRecorder.extension() : 'webm';

      await saveMedia('human', state.humanBlob, `human.${humanExt}`);
      await saveMedia('agent', state.agentBlob, `agent.${agentExt}`);

      const cameras = Array.isArray(state.cameras) ? state.cameras : [];
      if (cameras.length) {
        await slicc.mkdir(`${dir}/video`).catch(() => {});
        for (const cam of cameras) {
          await saveMedia(cam.name, cam.blob, `video/${cam.name}.webm`);
        }
      }

      if (
        state.syncInfo &&
        Array.isArray(state.syncInfo.cameras) &&
        state.syncInfo.cameras.length
      ) {
        await slicc.writeFile(`${dir}/sync.json`, JSON.stringify(state.syncInfo, null, 2));
      }

      const transcriptJson = JSON.stringify(state.transcript.toJSON(), null, 2);
      await slicc.writeFile(`${dir}/transcript.json`, transcriptJson);
      await slicc.writeFile(`${dir}/transcript.md`, state.transcript.toMarkdown());

      const sessionMeta = {
        model: MODEL,
        voice: state.config.voice,
        topic: state.config.topic,
        kbMode: state.config.kbMode,
        kbPath: state.config.kbMode === 'local' ? state.config.kbPath : null,
        kbFiles: state.kb.files.map((f) => f.filename),
        collectionId: state.config.collectionId || null,
        webSearch: state.config.webSearch,
        xSearch: state.config.xSearch,
        sessionConfig: state.lastSessionConfig,
        startedAt: new Date(state.t0).toISOString(),
        endedAt: new Date(endedAt).toISOString(),
        durationMs,
        endReason: reason,
      };
      await slicc.writeFile(`${dir}/session.json`, JSON.stringify(sessionMeta, null, 2));

      el.filesNote.textContent = `Written to ${dir}/ (human.${state.humanRecorder ? state.humanRecorder.extension() : 'webm'}, agent.${state.agentRecorder ? state.agentRecorder.extension() : 'webm'}, transcript.json, transcript.md, session.json)`;
    } catch (err) {
      el.filesNote.textContent = `Could not write session files: ${err.message}`;
    }
  }

  function showReview(_endedAt, durationMs, reason) {
    showScreen('review');
    el.reviewSub.textContent = `${fmtMs(durationMs)} interview about "${state.config.topic || '(no topic set)'}" — ended (${reason}).`;

    if (state.humanBlob) el.reviewHuman.src = URL.createObjectURL(state.humanBlob);
    if (state.agentBlob) el.reviewAgent.src = URL.createObjectURL(state.agentBlob);

    renderTranscriptInto(el.reviewTranscript);

    el.reviewKv.innerHTML = '';
    const kv = [
      ['Voice', state.config.voice],
      ['Model', MODEL],
      ['Web search', state.config.webSearch ? 'on' : 'off'],
      ['X search', state.config.xSearch ? 'on' : 'off'],
      [
        'Knowledge base',
        state.config.collectionId
          ? `file_search (${state.config.collectionId})`
          : `local (${state.kb.files.length} doc(s))`,
      ],
      ['Duration', fmtMs(durationMs)],
      ['Session folder', state.sessionDir || '(not written)'],
    ];
    for (const [k, v] of kv) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      el.reviewKv.appendChild(dt);
      el.reviewKv.appendChild(dd);
    }
  }

  function showScreen(name) {
    uiState.update({ screen: name });
    uiState.flush();

    el.screenSetup.classList.toggle('im-hidden', name !== 'setup');
    el.screenSetup.style.display = name === 'setup' ? '' : 'none';
    el.screenLive.classList.toggle('im-hidden', name !== 'live');
    el.screenLive.style.display = name === 'live' ? '' : 'none';
    el.screenSaving.classList.toggle('im-hidden', name !== 'saving');
    el.screenSaving.style.display = name === 'saving' ? '' : 'none';
    el.screenReview.classList.toggle('im-hidden', name !== 'review');
    el.screenReview.style.display = name === 'review' ? '' : 'none';
  }

  function showSavingScreen() {
    showScreen('saving');
    el.stopBtn.disabled = true;
    el.stopBtn.textContent = 'Stopping…';
  }

  function downloadBlob(blob, filename) {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function downloadTranscript() {
    if (!state.transcript) return;
    const blob = new Blob([JSON.stringify(state.transcript.toJSON(), null, 2)], {
      type: 'application/json',
    });
    downloadBlob(blob, 'transcript.json');
  }

  return {
    startCountdown,
    startWaveforms,
    stopInterview,
    collectDiagnosticsEntries,
    writeSessionArtifacts,
    showReview,
    showScreen,
    showSavingScreen,
    downloadBlob,
    downloadTranscript,
  };
}
