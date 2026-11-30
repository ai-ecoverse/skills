import assert from 'node:assert/strict';
import test from 'node:test';

import { packFilename } from './npm-pack.mjs';

const entry = {
  id: '@ai-ecoverse/slack@1.0.0',
  name: '@ai-ecoverse/slack',
  filename: 'ai-ecoverse-slack-1.0.0.tgz',
};

test('reads the filename from the array npm 11 prints', () => {
  assert.equal(packFilename(JSON.stringify([entry])), 'ai-ecoverse-slack-1.0.0.tgz');
});

test('reads the filename from the object keyed by package name that npm 12 prints', () => {
  assert.equal(
    packFilename(JSON.stringify({ '@ai-ecoverse/slack': entry })),
    'ai-ecoverse-slack-1.0.0.tgz'
  );
});

test('fails loudly when the output has no filename', () => {
  assert.throws(() => packFilename('[]'), /no filename/);
  assert.throws(() => packFilename('{}'), /no filename/);
  assert.throws(() => packFilename('null'), /no filename/);
});
