import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const pkg = () => JSON.parse(read('package.json'));

const skill = (config = {}) => ({
  'sliccy:skill': { config: async () => config },
});

const KEYS = {
  AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
  AWS_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
};

const reply = (status, text) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: new Headers(),
  text: async () => text,
});

test('package.json installs aws and aws-ext from shipped jsh scripts', () => {
  const manifest = pkg();
  is(manifest.name, '@ai-ecoverse/aws');
  is(manifest.bin, { aws: 'scripts/aws.jsh', 'aws-ext': 'scripts/aws-ext.jsh' });
  is(manifest.files, ['scripts', 'references', 'SKILL.md']);
  is(manifest.private, true);
  is(manifest.dependencies, undefined);
});

test('every bin target starts with the jsh hashbang', () => {
  for (const target of Object.values(pkg().bin)) {
    ok(read(target).startsWith('#!/usr/bin/env jsh\n'), target);
  }
});

test('SKILL.md drops the SLICC 6 command and script keys', () => {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(read('SKILL.md'))[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(read('SKILL.md').includes('## Install (SLICC 7)'));
});

test('aws --help prints usage and exits 0', async () => {
  const r = await run(pkg().bin.aws, ['--help'], { modules: skill() });
  is(r.exitCode, 0);
  ok(r.stdout.includes('aws sts get-caller-identity [--json]'), r.stdout);
  is(r.stderr, '');
});

test('aws-ext --help prints usage and exits 0', async () => {
  const r = await run(pkg().bin['aws-ext'], ['--help']);
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('aws-ext — cost analysis the upstream AWS CLI does not have'), r.stdout);
  is(r.stderr, '');
});

test('aws-ext sigv4 verify passes every bundled AWS test vector offline', async () => {
  const r = await run(pkg().bin['aws-ext'], ['sigv4', 'verify', '--json']);
  is(r.exitCode, 0);
  const report = JSON.parse(r.stdout);
  is(report.allPass, true);
  is(report.passed, report.total);
  ok(report.total >= 8);
  is(report.hmacPrimitive.pass, true);
  is(report.signingKeyDerivation.pass, true);
});

test('aws-ext sigv4 verify names the WebCrypto HMAC check without the SLICC 6 claim', async () => {
  const r = await run(pkg().bin['aws-ext'], ['sigv4', 'verify']);
  is(r.exitCode, 0);
  ok(r.stdout.includes('PASS  HMAC-SHA256 primitive via WebCrypto subtle\n'), r.stdout);
  ok(!r.stdout.includes('createHmac'), r.stdout);
});

test('aws version describes the signer without the SLICC 6 claim', async () => {
  const r = await run(pkg().bin.aws, ['version'], { modules: skill() });
  is(r.exitCode, 0);
  ok(r.stdout.startsWith('aws-skill/1.0.0 (SLICC .jsh, SigV4 via WebCrypto)\n'), r.stdout);
  ok(!r.stdout.includes('createHmac'), r.stdout);
});

test('a die inside dispatch is reported once, with its own exit code', async () => {
  const r = await run(pkg().bin.aws, ['configure', 'get'], { modules: skill() });
  is(r.exitCode, 1);
  is(
    r.stderr,
    '`aws configure get` is not supported: it would print a secret to stdout. Use `aws configure list`.\n'
  );
  is(r.stdout, '');
});

test('aws sts get-caller-identity signs with SigV4 and prints the identity', async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return reply(
      200,
      '<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>arn:aws:iam::123456789012:user/x</Arn><UserId>AIDAEXAMPLE</UserId><Account>123456789012</Account></GetCallerIdentityResult></GetCallerIdentityResponse>'
    );
  };
  const r = await run(pkg().bin.aws, ['sts', 'get-caller-identity', '--json'], {
    modules: skill(),
    env: KEYS,
    fetch,
  });
  is(r.exitCode, 0, r.stderr);
  is(calls.length, 1);
  is(calls[0].url, 'https://sts.amazonaws.com/');
  ok(
    calls[0].init.headers.Authorization.startsWith('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/'),
    JSON.stringify(calls[0].init.headers)
  );
  ok(calls[0].init.headers.Authorization.includes('/us-east-1/sts/aws4_request'));
  is(JSON.parse(r.stdout).Account, '123456789012');
});

test('an expired session token is reported as expired, once, with exit 1', async () => {
  const fetch = async () =>
    reply(
      403,
      '<ErrorResponse><Error><Code>ExpiredToken</Code><Message>The security token included in the request is expired</Message></Error></ErrorResponse>'
    );
  const r = await run(pkg().bin.aws, ['sts', 'get-caller-identity'], {
    modules: skill(),
    env: { ...KEYS, AWS_SESSION_TOKEN: 'session' },
    fetch,
  });
  is(r.exitCode, 1);
  ok(r.stderr.startsWith('ExpiredToken: The security token included in the request is expired'));
  ok(r.stderr.includes('temporary STS session credentials'), r.stderr);
  is(r.stderr.match(/ExpiredToken:/g).length, 1);
});
