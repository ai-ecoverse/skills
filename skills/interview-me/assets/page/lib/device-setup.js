export function createDeviceSetup(ctx) {
  const { withTimeout, el, state, openCameraWithWatchdog } = ctx;

  function safeDiag(stage, detail) {
    try {
      window.__imDiag && window.__imDiag(stage, detail);
    } catch (_err) {}
  }

  async function attachStreamToVideo(videoEl, stream, label) {
    videoEl.muted = true;
    videoEl.autoplay = true;
    videoEl.playsInline = true;
    videoEl.srcObject = stream;

    videoEl.addEventListener(
      'loadedmetadata',
      () => {
        safeDiag(`video-loadedmetadata:${label}`, {
          videoWidth: videoEl.videoWidth,
          videoHeight: videoEl.videoHeight,
          zeroDimensions: videoEl.videoWidth === 0 || videoEl.videoHeight === 0,
        });
      },
      { once: true }
    );

    try {
      await videoEl.play();
      safeDiag(`video-play-ok:${label}`, {});
    } catch (err) {
      safeDiag(`video-play-failed:${label}`, { name: err.name, message: err.message });
    }
  }

  function logStreamDiagnostics(stream, label) {
    const videoTracks = stream.getVideoTracks();
    const detail = { videoTrackCount: videoTracks.length };
    if (videoTracks.length) {
      const track = videoTracks[0];
      const settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
      detail.track = {
        label: track.label,
        readyState: track.readyState,
        muted: track.muted,
        enabled: track.enabled,
        settings: {
          width: settings.width,
          height: settings.height,
          frameRate: settings.frameRate,
          deviceId: settings.deviceId,
        },
      };
      track.onended = () => safeDiag(`video-track-ended:${label}`, { trackLabel: track.label });
      track.onmute = () => safeDiag(`video-track-muted:${label}`, { trackLabel: track.label });
      track.onunmute = () => safeDiag(`video-track-unmuted:${label}`, { trackLabel: track.label });
    }
    safeDiag(`stream-diagnostics:${label}`, detail);
    return detail;
  }

  function describeCameraDiagnostics(diag) {
    if (!diag.track) return '';
    const { label, readyState, settings } = diag.track;
    const dims =
      settings.width && settings.height ? `${settings.width}x${settings.height}` : 'unknown size';
    return ` — ${label || 'camera'} ${dims} (track ${readyState})`;
  }

  async function safeAttachCameraPreview(videoEl, stream, label, timeoutMs = 2500, diagExtra) {
    const result = { ok: true, diag: null, description: '', errors: [] };

    try {
      await withTimeout(
        attachStreamToVideo(videoEl, stream, label),
        timeoutMs,
        `attachStreamToVideo:${label}`
      );
    } catch (err) {
      result.ok = false;
      result.errors.push({ stage: 'attach', name: err && err.name, message: err && err.message });
      safeDiag(`camera-preview-attach-failed:${label}`, {
        name: err && err.name,
        message: err && err.message,
        ...diagExtra,
      });
    }

    try {
      result.diag = logStreamDiagnostics(stream, label);
    } catch (err) {
      result.ok = false;
      result.errors.push({
        stage: 'diagnostics',
        name: err && err.name,
        message: err && err.message,
      });
      safeDiag(`camera-preview-diagnostics-failed:${label}`, {
        name: err && err.name,
        message: err && err.message,
        ...diagExtra,
      });
    }

    try {
      result.description = result.diag ? describeCameraDiagnostics(result.diag) : '';
    } catch (err) {
      result.errors.push({ stage: 'describe', name: err && err.name, message: err && err.message });
      safeDiag(`camera-preview-describe-failed:${label}`, {
        name: err && err.name,
        message: err && err.message,
        ...diagExtra,
      });
      result.description = '';
    }

    return result;
  }

  function describePreviewFailure(result) {
    const first = result.errors[0];
    if (!first) return 'unknown error';
    return `${first.stage}: ${first.name || 'Error'} — ${first.message || 'no message'}`;
  }

  function renderPreviewGrid(cameras) {
    const grid = el.previewGrid;
    if (!grid) return { tileCount: 0, failedCount: 0 };
    grid.querySelectorAll('.im-preview-extra').forEach((n) => void n.remove());
    const heroTile = document.getElementById('im-hero-tile');
    const list = Array.isArray(cameras) ? cameras : [];

    if (heroTile) {
      heroTile.classList.remove('im-video-wrap--failed');
      heroTile.querySelectorAll('.im-video-wrap__fail').forEach((n) => void n.remove());
      if (el.previewVideo) el.previewVideo.style.display = '';
      const hero = list[0];
      if (hero && !hero.failed) {
        if (hero.stream && el.previewVideo) {
          el.previewVideo.muted = true;
          el.previewVideo.autoplay = true;
          el.previewVideo.playsInline = true;
          el.previewVideo.srcObject = hero.stream;

          el.previewVideo.play().catch(() => {});
        }
      } else if (hero && hero.failed) {
        heroTile.classList.add('im-video-wrap--failed');
        if (el.previewVideo) el.previewVideo.style.display = 'none';
        const span = document.createElement('span');
        span.className = 'im-video-wrap__fail';
        span.textContent = 'Angle unavailable';
        heroTile.appendChild(span);
      }
    }

    for (let i = 1; i < list.length; i++) {
      const cam = list[i];
      const tile = document.createElement('div');
      tile.className = 'im-video-wrap im-preview-extra';
      if (cam && cam.failed) {
        tile.classList.add('im-video-wrap--failed');
        const span = document.createElement('span');
        span.className = 'im-video-wrap__fail';
        span.textContent = 'Angle unavailable';
        tile.appendChild(span);
      } else {
        const v = document.createElement('video');
        v.autoplay = true;
        v.playsInline = true;
        v.muted = true;
        if (cam && cam.stream) {
          v.srcObject = cam.stream;
          v.play().catch(() => {});
        }
        tile.appendChild(v);
      }
      grid.appendChild(tile);
    }

    const tileCount = grid.querySelectorAll('.im-video-wrap').length;
    const failedCount = list.filter((c) => c && c.failed).length;
    return { tileCount, failedCount };
  }

  function stopPreviewCameras() {
    const cams = Array.isArray(state.previewCameras) ? state.previewCameras : [];
    for (const c of cams) {
      if (c && c.stream) {
        try {
          c.stream.getTracks().forEach((t) => void t.stop());
        } catch (_e) {}
      }
    }
    state.previewCameras = [];
  }

  async function openAllCameras(videoDevices, heroDeviceId) {
    const hero =
      videoDevices.find((d) => d.deviceId && d.deviceId === heroDeviceId) || videoDevices[0];
    const ordered = [];
    if (hero) ordered.push(hero);
    for (const d of videoDevices) {
      if (d !== hero) ordered.push(d);
    }
    const cameras = [];
    for (const d of ordered) {
      const label = d.label || 'Camera';
      try {
        const opened = await openCameraWithWatchdog(d.deviceId || undefined, 640, 480, safeDiag);
        cameras.push({ deviceId: d.deviceId, label, stream: opened.stream, opened, failed: false });
      } catch (err) {
        safeDiag('preview-camera-open-failed', {
          deviceId: d.deviceId,
          label,
          message: err && err.message,
        });
        cameras.push({
          deviceId: d.deviceId,
          label,
          stream: null,
          failed: true,
          error: err && err.message,
        });
      }
    }

    if (cameras.length && cameras[0].failed) {
      const firstOk = cameras.findIndex((c) => !c.failed);
      if (firstOk > 0) {
        const [ok] = cameras.splice(firstOk, 1);
        cameras.unshift(ok);
      }
    }
    return cameras;
  }

  async function onEnableDevices() {
    el.enableBtn.disabled = true;
    el.setupStatus.textContent = 'Requesting microphone and camera access…';

    let micStream = null;
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      el.setupStatus.textContent = `Could not access microphone: ${err.message}`;
      el.enableBtn.disabled = false;
      return;
    }
    state.rawStream = micStream;

    await populateDeviceLists();
    let devices = [];
    try {
      devices = await navigator.mediaDevices.enumerateDevices();
    } catch (_e) {
      devices = [];
    }
    const videoDevices = devices.filter((d) => d.kind === 'videoinput');
    const heroDeviceId = el.camSelect.value || (videoDevices[0] && videoDevices[0].deviceId);

    const cameras = videoDevices.length ? await openAllCameras(videoDevices, heroDeviceId) : [];
    state.previewCameras = cameras;
    const opened = cameras.filter((c) => !c.failed);
    state.hasVideo = opened.length > 0;

    el.previewRow.classList.remove('im-hidden');
    el.previewRow.style.display = '';
    try {
      renderPreviewGrid(cameras);
    } catch (err) {
      safeDiag('preview-grid-render-failed', { message: err && err.message });
    }

    startLevelMeterTest(micStream);
    el.startBtn.disabled = false;

    el.btnSlot.dataset.state = 'ready';
    el.setupStatus.textContent = '';

    if (!videoDevices.length) {
      el.setupStatus.textContent = 'Camera unavailable or denied — continuing audio-only.';
      return;
    }
    if (!opened.length) {
      el.setupStatus.textContent = 'No camera could be opened — continuing audio-only.';
    }
  }

  async function restartPreviewStream() {
    if (!state.rawStream) return;
    const micDeviceId = el.micSelect.value || undefined;
    const currentMic = state.rawStream.getAudioTracks()[0];
    const currentMicId =
      currentMic && typeof currentMic.getSettings === 'function'
        ? currentMic.getSettings().deviceId
        : undefined;
    if (micDeviceId && currentMicId && micDeviceId === currentMicId) return;

    el.setupStatus.textContent = 'Switching microphone…';
    try {
      const newMic = await navigator.mediaDevices.getUserMedia({
        audio: micDeviceId ? { deviceId: { exact: micDeviceId } } : true,
      });
      if (state.rawStream) state.rawStream.getTracks().forEach((t) => void t.stop());
      state.rawStream = newMic;
      stopLevelMeterTest();
      startLevelMeterTest(newMic);
      el.setupStatus.textContent = '';
    } catch (err) {
      el.setupStatus.textContent = `Could not switch microphone: ${err.message}`;
      window.__imDiag &&
        window.__imDiag('restart-mic-failed', { message: err.message, name: err.name });
    }
  }

  async function populateDeviceLists() {
    let devices = [];
    try {
      devices = await navigator.mediaDevices.enumerateDevices();
    } catch (_err) {
      devices = [];
    }
    fillSelect(
      el.micSelect,
      devices.filter((d) => d.kind === 'audioinput'),
      'Microphone'
    );
    fillSelect(
      el.camSelect,
      devices.filter((d) => d.kind === 'videoinput'),
      'Camera'
    );
  }

  function fillSelect(select, devices, label) {
    select.innerHTML = '';
    if (!devices.length) {
      const opt = document.createElement('option');
      opt.textContent = `No ${label.toLowerCase()} found`;
      select.appendChild(opt);
      return;
    }
    devices.forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `${label} ${i + 1}`;
      select.appendChild(opt);
    });
  }

  function stopLevelMeterTest() {
    if (state.testMeterHandle) cancelAnimationFrame(state.testMeterHandle);
    state.testMeterHandle = null;
    if (state.testAudioCtx) {
      state.testAudioCtx.close().catch(() => {});
      state.testAudioCtx = null;
    }
  }

  function startLevelMeterTest(stream) {
    stopLevelMeterTest();
    const ctx = new AudioContext();
    state.testAudioCtx = ctx;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const data = new Uint8Array(analyser.fftSize);

    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      const level = Math.min(1, Math.sqrt(sum / data.length) * 4);

      if (el.previewGrid)
        el.previewGrid.style.setProperty('--mic-pct', `${Math.round(level * 100)}%`);
      state.testMeterHandle = requestAnimationFrame(tick);
    };
    tick();
  }

  return {
    safeDiag,
    attachStreamToVideo,
    logStreamDiagnostics,
    describeCameraDiagnostics,
    safeAttachCameraPreview,
    describePreviewFailure,
    onEnableDevices,
    restartPreviewStream,
    renderPreviewGrid,
    stopPreviewCameras,
    openAllCameras,
    populateDeviceLists,
    fillSelect,
    stopLevelMeterTest,
    startLevelMeterTest,
  };
}
