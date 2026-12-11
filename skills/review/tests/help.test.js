import test, { is, ok } from 'tst';
import { runHelp } from './help.js';

for (const words of [['--help'], ['-h'], ['help'], ['ingest', '--help']]) {
  test(`review ${words.join(' ')} prints usage and exits 0 without I/O`, async () => {
    const r = await runHelp('scripts/review', words, { denyFs: true });
    is(r.exitCode, 0);
    ok(r.stdout.includes('Usage: review ingest'), 'usage on stdout');
    ok(r.stdout.includes('review sweep'), 'sweep documented');
    is(r.stderr, '');
  });
}

test('review without a command prints usage on stderr and exits 2', async () => {
  const r = await runHelp('scripts/review', []);
  is(r.exitCode, 2);
  ok(r.stderr.includes('Usage: review ingest'));
});
