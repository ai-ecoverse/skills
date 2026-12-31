const fs = require('fs');

const CODECS = {
  mp4: { video: 'h264', audio: 'aac' },
  webm: { video: 'vp8', audio: 'opus' },
};
const VIDEO = { h264: 'avc', h265: 'hevc', vp8: 'vp8', vp9: 'vp9', av1: 'av1' };
const AUDIO = { aac: 'aac', opus: 'opus', mp3: 'mp3', vorbis: 'vorbis', flac: 'flac' };
const nameOf = (table, codec) =>
  Object.keys(table).find((name) => table[name] === codec) ?? codec ?? null;

function sampleTimes(duration, count) {
  return Array.from({ length: count }, (_, i) =>
    Number(((duration * (i + 0.5)) / count).toFixed(2))
  );
}

function stamp(seconds) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(1).padStart(4, '0')}`;
}

function known(table, codec, option) {
  if (!Object.hasOwn(table, codec))
    throw new Error(`${option} must be one of ${Object.keys(table).join(', ')}, got ${codec}`);
  return table[codec];
}

async function awake(work) {
  const timer = setInterval(() => {}, 1000);
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}

function createMedia(media) {
  async function openMedia(path) {
    if (!fs.existsSync(path)) throw new Error(`file does not exist: ${path}`);
    const bytes = await fs.promises.readFile(path);
    const input = new media.Input({
      source: new media.BlobSource(new Blob([bytes])),
      formats: media.ALL_FORMATS,
    });
    if (!(await input.canRead())) throw new Error(`${path} is not a media file this can read`);
    return { input, sizeBytes: bytes.length };
  }

  async function inspectMedia(path) {
    const { input, sizeBytes } = await openMedia(path);
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    const stats = await video?.computePacketStats();
    return {
      path,
      sizeBytes,
      container: (await input.getFormat()).name.toLowerCase(),
      dimensions: video
        ? { width: await video.getDisplayWidth(), height: await video.getDisplayHeight() }
        : null,
      durationInSeconds: await input.computeDuration(),
      fps: stats ? stats.averagePacketRate : null,
      videoCodec: video ? nameOf(VIDEO, await video.getCodec()) : null,
      audioCodec: audio ? nameOf(AUDIO, await audio.getCodec()) : null,
      numberOfAudioChannels: audio ? await audio.getNumberOfChannels() : null,
      sampleRate: audio ? await audio.getSampleRate() : null,
      numberOfFrames: stats ? stats.packetCount : null,
    };
  }

  async function filmstrip(path, { frames, width }) {
    const { input } = await openMedia(path);
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error(`${path} has no video track`);
    const duration = await input.computeDuration();
    const start = await track.getFirstTimestamp();
    const times = sampleTimes(duration - start, frames).map((time) => time + start);
    const height =
      2 *
      Math.round((width * (await track.getDisplayHeight())) / (await track.getDisplayWidth()) / 2);
    const sheet = new OffscreenCanvas(width * frames, height);
    const context = sheet.getContext('2d');
    const sink = new media.CanvasSink(track, { width, height, fit: 'fill' });
    const label = Math.max(11, Math.round(width / 12));
    context.font = `${label}px sans-serif`;
    context.textBaseline = 'top';
    let index = 0;
    for await (const frame of sink.canvasesAtTimestamps(times)) {
      const left = index * width;
      if (frame) context.drawImage(frame.canvas, left, 0);
      const text = stamp(times[index]);
      context.fillStyle = 'rgba(0, 0, 0, 0.7)';
      context.fillRect(left, 0, context.measureText(text).width + 8, label + 6);
      context.fillStyle = '#fff';
      context.fillText(text, left + 4, 3);
      index += 1;
    }
    const blob = await sheet.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    return {
      bytes: Buffer.from(await blob.arrayBuffer()),
      times,
      duration,
      sheet: { width: sheet.width, height },
    };
  }

  async function transcode(path, { container, videoCodec, audioCodec }) {
    const video = { codec: known(VIDEO, videoCodec, '--video-codec') };
    const audio = { codec: known(AUDIO, audioCodec, '--audio-codec') };
    const { input } = await openMedia(path);
    const output = new media.Output({
      format: container === 'mp4' ? new media.Mp4OutputFormat() : new media.WebMOutputFormat(),
      target: new media.BufferTarget(),
    });
    const conversion = await media.Conversion.init({
      input,
      output,
      video,
      audio,
      showWarnings: false,
    });
    if (!conversion.isValid || conversion.discardedTracks.length) {
      const why = conversion.discardedTracks
        .map(({ track, reason }) => `${track.type}: ${reason.replace(/_/g, ' ')}`)
        .join(', ');
      throw new Error(`cannot convert ${path} to ${container} (${why || 'no usable track'})`);
    }
    await conversion.execute();
    return { bytes: Buffer.from(output.target.buffer) };
  }
  return {
    inspectMedia,
    filmstrip: (...args) => awake(filmstrip(...args)),
    transcode: (...args) => awake(transcode(...args)),
  };
}

module.exports = { CODECS, createMedia, sampleTimes, stamp };
