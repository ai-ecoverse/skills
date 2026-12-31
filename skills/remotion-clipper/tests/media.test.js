import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok, rejects } from 'tst';

const require = createRequire(import.meta.url);
const { createMedia, sampleTimes, stamp } = require('../scripts/media.js');

const video = {
  type: 'video',
  computePacketStats: async () => ({ packetCount: 150, averagePacketRate: 30 }),
  getDisplayWidth: async () => 1920,
  getDisplayHeight: async () => 1080,
  getCodec: async () => 'avc',
};
const audio = {
  type: 'audio',
  getCodec: async () => 'aac',
  getNumberOfChannels: async () => 2,
  getSampleRate: async () => 48000,
};

function library({ discarded = [], tracks = { video, audio } } = {}) {
  const seen = {};
  class Input {
    constructor(options) {
      seen.source = options.source;
    }
    canRead = async () => true;
    getFormat = async () => ({ name: 'MP4' });
    computeDuration = async () => 5;
    getPrimaryVideoTrack = async () => tracks.video ?? null;
    getPrimaryAudioTrack = async () => tracks.audio ?? null;
  }
  const media = {
    ALL_FORMATS: [],
    Input,
    BlobSource: class {
      constructor(blob) {
        this.blob = blob;
      }
    },
    Output: class {
      constructor(options) {
        Object.assign(this, options);
      }
    },
    Mp4OutputFormat: class {},
    WebMOutputFormat: class {},
    BufferTarget: class {},
    Conversion: {
      init: async (options) => {
        seen.conversion = options;
        return {
          isValid: !discarded.length,
          discardedTracks: discarded,
          execute: async () => {
            options.output.target.buffer = new Uint8Array([1, 2, 3]).buffer;
          },
        };
      },
    },
  };
  return { seen, media, ...createMedia(media) };
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remotion-media-'));
const clip = path.join(dir, 'clip.mp4');
fs.writeFileSync(clip, Buffer.alloc(64));

test('inspect reports the usual codec names, the size and the frame count', async () => {
  is(await library().inspectMedia(clip), {
    path: clip,
    sizeBytes: 64,
    container: 'mp4',
    dimensions: { width: 1920, height: 1080 },
    durationInSeconds: 5,
    fps: 30,
    videoCodec: 'h264',
    audioCodec: 'aac',
    numberOfAudioChannels: 2,
    sampleRate: 48000,
    numberOfFrames: 150,
  });
  const sound = await library({ tracks: { audio } }).inspectMedia(clip);
  is([sound.dimensions, sound.videoCodec, sound.fps], [null, null, null]);
  await rejects(() => library().inspectMedia(path.join(dir, 'gone.mp4')), /does not exist/);
});

test('transcode asks for the named codecs and fails when a track would be lost', async () => {
  const lib = library();
  const { bytes } = await lib.transcode(clip, {
    container: 'webm',
    videoCodec: 'h265',
    audioCodec: 'opus',
  });
  is([...bytes], [1, 2, 3]);
  is([lib.seen.conversion.video.codec, lib.seen.conversion.audio.codec], ['hevc', 'opus']);
  ok(lib.seen.conversion.output.format instanceof lib.media.WebMOutputFormat);
  const lossy = library({ discarded: [{ track: audio, reason: 'no_encodable_target_codec' }] });
  const options = { container: 'mp4', videoCodec: 'h264', audioCodec: 'mp3' };
  await rejects(() => lossy.transcode(clip, options), /audio: no encodable target codec/);
  await rejects(
    () => library().transcode(clip, { ...options, videoCodec: 'prores' }),
    /--video-codec must be one of h264/
  );
});

test('a filmstrip samples the middle of each part, so a cut never falls on a sample', () => {
  is(sampleTimes(8, 4), [1, 3, 5, 7]);
  is([stamp(1), stamp(61.25), stamp(600)], ['0:01.0', '1:01.3', '10:00.0']);
});
