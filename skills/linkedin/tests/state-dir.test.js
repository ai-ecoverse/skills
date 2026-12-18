import test, { is } from 'tst';
import { HOME, json, linkedin, linkedinTab, STATE } from './fixtures.js';

const SAVED = {
  companyId: '4242',
  companyUrn: 'urn:li:fsd_company:4242',
  companyName: 'Acme',
  auth: 'session',
};

test('setup writes config.json in $XDG_STATE_HOME/linkedin, private', async () => {
  const r = await linkedin(['setup', '4242', '--name=Acme'], { env: { XDG_STATE_HOME: '/xdg' } });
  is(r.exitCode, 0, r.stderr);
  is(json(r.fs, '/xdg/linkedin/config.json'), SAVED);
  is(r.fs.modes['/xdg/linkedin'], 0o700);
  is(r.fs.modes['/xdg/linkedin/config.json'], 0o600);
  is(Object.keys(r.fs.files), ['/xdg/linkedin/config.json']);
});

test('without XDG_STATE_HOME the state folder is ~/.local/state/linkedin', async () => {
  const r = await linkedin(['setup', '4242', '--name=Acme']);
  is(r.exitCode, 0, r.stderr);
  is(json(r.fs, `${STATE}/config.json`), SAVED);
  is(STATE, `${HOME}/.local/state/linkedin`);
  is(Object.keys(r.fs.files), [`${STATE}/config.json`]);
});

test('setup tightens a state folder that already exists', async () => {
  const r = await linkedin(['setup', '4242'], {
    files: { [`${STATE}/watch-state.json`]: '{}' },
  });
  is(r.exitCode, 0, r.stderr);
  is(r.fs.modes[STATE], 0o700);
});

test('commands read the page from the state folder', async () => {
  const tab = linkedinTab();
  const r = await linkedin(['list', '--limit', '1'], {
    tab,
    files: { [`${STATE}/config.json`]: JSON.stringify(SAVED) },
  });
  is(r.exitCode, 0, r.stderr);
  is(tab.fetches.length, 1);
  is(tab.fetches[0].includes('organizationalPageUUId:4242'), true);
});
