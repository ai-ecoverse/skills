import { base64PCM16ToFloat32 } from './pcm-codec.js';

export class AudioPlayer {
  constructor(audioContext, sampleRate = 24000) {
    this.ctx = audioContext;
    this.sampleRate = sampleRate;
    this.playheadTime = audioContext.currentTime;
    this.activeSources = [];

    this.destinationNode = this.ctx.createMediaStreamDestination();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.gainNode = this.ctx.createGain();

    this.gainNode.connect(this.ctx.destination);
    this.gainNode.connect(this.destinationNode);
    this.gainNode.connect(this.analyser);

    const DITHER_SECONDS = 1;
    const DITHER_PEAK = 1 / 32768;
    const ditherBuffer = this.ctx.createBuffer(
      1,
      Math.round(DITHER_SECONDS * this.ctx.sampleRate),
      this.ctx.sampleRate
    );
    const ditherData = ditherBuffer.getChannelData(0);
    for (let i = 0; i < ditherData.length; i++) {
      ditherData[i] = (Math.random() * 2 - 1) * DITHER_PEAK;
    }
    this.silenceNode = this.ctx.createBufferSource();
    this.silenceNode.buffer = ditherBuffer;
    this.silenceNode.loop = true;
    this.silenceNode.connect(this.gainNode);
    this.silenceNode.start();
  }

  get stream() {
    return this.destinationNode.stream;
  }

  enqueueBase64(base64) {
    if (!base64) return;
    this.enqueueFloat32(base64PCM16ToFloat32(base64));
  }

  enqueueFloat32(float32Array) {
    if (!float32Array || !float32Array.length) return;
    const buffer = this.ctx.createBuffer(1, float32Array.length, this.sampleRate);
    buffer.copyToChannel(float32Array, 0);

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gainNode);

    const startAt = Math.max(this.ctx.currentTime, this.playheadTime);
    source.start(startAt);
    this.playheadTime = startAt + buffer.duration;

    this.activeSources.push(source);
    source.onended = () => {
      const idx = this.activeSources.indexOf(source);
      if (idx >= 0) this.activeSources.splice(idx, 1);
    };
  }

  flush() {
    for (const source of this.activeSources) {
      try {
        source.stop();
      } catch (_err) {}
    }
    this.activeSources = [];
    this.playheadTime = this.ctx.currentTime;
  }

  isDraining() {
    return this.ctx.currentTime < this.playheadTime - 0.02;
  }

  waitForDrain(pollMs = 50, maxWaitMs = 20000) {
    return new Promise((resolve) => {
      const deadline = Date.now() + maxWaitMs;
      const check = () => {
        if (!this.isDraining() || Date.now() >= deadline) resolve();
        else setTimeout(check, pollMs);
      };
      check();
    });
  }

  currentLevel() {
    const data = new Uint8Array(this.analyser.fftSize);
    this.analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / data.length);
  }

  getTimeDomainData(target) {
    this.analyser.getByteTimeDomainData(target);
    return target;
  }
}
