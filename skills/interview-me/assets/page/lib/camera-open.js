export const FIRST_FRAME_TIMEOUT_MS = 1500;
export const OPEN_RETRY_DELAY_MS = 600;
export const MAX_OPEN_ATTEMPTS = 4;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function openFrameReader(track) {
  const proc = new MediaStreamTrackProcessor({ track });
  const reader = proc.readable.getReader();
  return {
    reader,
    async firstFrame(timeoutMs) {
      return Promise.race([
        reader.read().then((r) => {
          if (r.value) {
            const ts = r.value.timestamp;
            r.value.close();
            return ts;
          }
          return null;
        }),
        sleep(timeoutMs).then(() => 'TIMEOUT'),
      ]);
    },
  };
}

export async function openCameraWithWatchdog(deviceId, width, height, onDiagnostic, attempt = 0) {
  const diag = (stage, detail) => {
    try {
      if (onDiagnostic) onDiagnostic(stage, detail);
    } catch (_e) {}
  };
  const constraints = {
    video: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      width: { ideal: width },
      height: { ideal: height },
      frameRate: { ideal: 30 },
    },
  };
  const t0 = performance.now();
  const stream = await navigator.mediaDevices.getUserMedia(constraints);
  const openMs = performance.now() - t0;
  const track = stream.getVideoTracks()[0];

  let reader = null;
  let firstTsUs = null;
  let frameCount = 0;
  try {
    const probe = openFrameReader(track);
    reader = probe.reader;
    const first = await probe.firstFrame(FIRST_FRAME_TIMEOUT_MS);
    if (first === 'TIMEOUT' || first == null) {
      diag('camera-open:zero-frame', {
        deviceId,
        attempt,
        openMs: Math.round(openMs),
        settings: track.getSettings(),
        readyState: track.readyState,
        muted: track.muted,
      });
      try {
        await reader.cancel();
      } catch (_e) {}
      for (const t of stream.getTracks()) t.stop();
      if (attempt + 1 < MAX_OPEN_ATTEMPTS) {
        await sleep(OPEN_RETRY_DELAY_MS);
        return openCameraWithWatchdog(deviceId, width, height, onDiagnostic, attempt + 1);
      }
      throw new Error(
        `camera ${deviceId || '(default)'} delivered no frames after ${MAX_OPEN_ATTEMPTS} attempts`
      );
    }
    firstTsUs = first;
    frameCount = 1;
  } catch (err) {
    if (/delivered no frames/.test(err.message)) throw err;

    diag('camera-open:watchdog-unavailable', { deviceId, message: err.message });
  }

  const meter = {
    frames: frameCount,
    firstTsUs,
    lastTsUs: firstTsUs,
    recordingFirstTsUs: null,
    armed: false,
    framesSinceArmed: 0,
    stopped: false,
  };
  if (reader) {
    (async () => {
      try {
        while (!meter.stopped) {
          const r = await reader.read();
          if (r.done) break;
          if (r.value) {
            meter.frames++;
            meter.lastTsUs = r.value.timestamp;
            if (meter.armed) {
              if (meter.recordingFirstTsUs == null) meter.recordingFirstTsUs = r.value.timestamp;
              meter.framesSinceArmed++;
            }
            r.value.close();
          }
        }
      } catch (_e) {}
    })();
  }

  diag('camera-open:ok', {
    deviceId,
    attempt,
    openMs: Math.round(openMs),
    firstTsUs,
    settings: track.getSettings(),
  });
  return {
    stream,
    track,
    reader,
    meter,
    firstTsUs,
    openMs,
    attempts: attempt + 1,
    settings: track.getSettings(),
  };
}
