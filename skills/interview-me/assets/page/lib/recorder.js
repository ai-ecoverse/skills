const VIDEO_MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
];

const AUDIO_MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm'];

const HUMAN_RECORDER_OPTIONS = { videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 64_000 };

export function pickSupportedMime(candidates) {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) {
    return candidates[0];
  }
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return candidates[candidates.length - 1];
}

export class TrackRecorder {
  constructor(stream, mimeCandidates, chunkMs = 1000, recorderOptions = {}) {
    this.mimeType = pickSupportedMime(mimeCandidates);
    this.chunks = [];

    this.flusher = null;
    this.recorder = new MediaRecorder(stream, { mimeType: this.mimeType, ...recorderOptions });
    this.recorder.ondataavailable = (e) => {
      if (!e.data || e.data.size <= 0) return;
      const index = this.chunks.length;
      this.chunks.push(e.data);
      if (this.flusher) {
        this.flusher.append(e.data, () => {
          this.chunks[index] = null;
        });
      }
    };
    this._chunkMs = chunkMs;
    this._stopped = null;
  }

  start() {
    this.recorder.start(this._chunkMs);
  }

  stop() {
    if (this._stopped) return this._stopped;
    this._stopped = new Promise((resolve) => {
      if (this.recorder.state === 'inactive') {
        resolve(this.blob());
        return;
      }
      this.recorder.onstop = () => resolve(this.blob());
      try {
        this.recorder.stop();
      } catch (_err) {
        resolve(this.blob());
      }
    });
    return this._stopped;
  }

  attachFlusher(flusher) {
    this.flusher = flusher;
    return flusher;
  }

  blob() {
    return new Blob(this.chunks.filter(Boolean), { type: this.mimeType });
  }

  retainedChunkCount() {
    return this.chunks.filter(Boolean).length;
  }

  extension() {
    if (this.mimeType.startsWith('video/mp4')) return 'mp4';
    if (this.mimeType.startsWith('audio/')) return 'webm';
    return 'webm';
  }
}

export function createHumanRecorder(stream) {
  return new TrackRecorder(stream, VIDEO_MIME_CANDIDATES, 1000, HUMAN_RECORDER_OPTIONS);
}

export function createAgentRecorder(stream) {
  return new TrackRecorder(stream, AUDIO_MIME_CANDIDATES, 1000);
}

export async function blobToUint8Array(blob) {
  const buf = await blob.arrayBuffer();
  return new Uint8Array(buf);
}

export function createCameraRecorder(
  videoTrack,
  sharedAudioTrack,
  { videoBitsPerSecond = 900_000 } = {}
) {
  const ms = new MediaStream([videoTrack]);
  if (sharedAudioTrack) ms.addTrack(sharedAudioTrack);
  return new TrackRecorder(ms, VIDEO_MIME_CANDIDATES, 1000, {
    videoBitsPerSecond,
    audioBitsPerSecond: 128_000,
  });
}
