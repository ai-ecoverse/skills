#!/usr/bin/env jsh
// garmin.jsh — Garmin Connect CLI (DI OAuth2 Bearer token against connectapi.garmin.com)

const cli = require('sliccy:cli');
const fmt = require('sliccy:fmt');
const skill = require('sliccy:skill');
const http = require('sliccy:http');
const exec = require('sliccy:exec');
const c = require('sliccy:color');

// ─── Constants ───────────────────────────────────────────────────────────────

const API_BASE = 'https://connectapi.garmin.com';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmtDuration(seconds) {
  if (!seconds && seconds !== 0) return c.dim('—');
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtDistance(meters) {
  if (!meters && meters !== 0) return c.dim('—');
  return `${(meters / 1000).toFixed(2)} km`;
}

function fmtElevation(meters) {
  if (!meters && meters !== 0) return c.dim('—');
  return `${Math.round(meters)} m`;
}

function fmtDate(isoStr) {
  if (!isoStr) return c.dim('—');
  const d = new Date(isoStr);
  return fmt.date(d, 'short');
}

function fmtActivityType(a) {
  const raw = a.activityType?.typeKey || a.activityType?.typeId || '?';
  return String(raw).replace(/_/g, ' ');
}

// ─── Token management ────────────────────────────────────────────────────────

let _token = null;

async function getAccessToken() {
  if (_token) return _token;
  const fromEnv = (process.env.GARMIN_TOKEN || '').trim();
  if (fromEnv) {
    _token = fromEnv;
    return _token;
  }
  let token = '';
  try {
    token = ((await skill.token('garmin')) || '').trim();
  } catch (err) {
    if (err?.exitCode === 3) {
      cli.die('Not logged in. Run: garmin login (or set GARMIN_TOKEN)', { prefix: 'garmin' });
    }
    cli.die(`Could not get a Garmin token: ${err?.message || err}\nRun: garmin login (or set GARMIN_TOKEN)`, {
      prefix: 'garmin',
    });
  }
  if (!token) cli.die('Not logged in. Run: garmin login (or set GARMIN_TOKEN)', { prefix: 'garmin' });
  _token = token;
  return _token;
}

/** Build a configured http.client for connectapi.garmin.com */
async function apiClient() {
  const token = await getAccessToken();
  return http.client({
    baseUrl: API_BASE,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept:        'application/json',
      'NK':          'NT',
    },
    // sliccy:http's documented retry shape is { on, maxAttempts } (backoff
    // is always exponential, not configurable) -- the previous
    // { attempts, backoff } keys aren't recognized by the real client, so
    // retries on 429/503 were silently relying on whatever default
    // maxAttempts applies rather than the intended 3. Low-severity (no
    // incorrect output, just weaker resilience under rate-limiting), but a
    // one-line fix to match the actual API.
    retry: { on: [429, 503], maxAttempts: 3 },
  });
}

// ─── Subcommands ─────────────────────────────────────────────────────────────

async function cmdLogin() {
  console.log(c.cyan('Opening Garmin SSO login…'));
  console.log(c.dim('A browser tab will open. Sign in, then come back here.'));

  const { stdout, stderr, exitCode } = await exec.spawn(['jerk', 'garmin', 'create']);

  if (exitCode !== 0) {
    cli.die(`jerk garmin create failed:\n${stderr.trim() || `exit code ${exitCode}`}`, { prefix: 'garmin' });
  }

  console.log(c.green('✓ Logged in to Garmin Connect'));
  if (stdout.trim()) console.log(c.dim(`  ${stdout.trim()}`));
  console.log(c.dim('  jerk keeps the grant and refreshes the access token'));
}

async function cmdActivities(flags) {
  const limit  = parseInt(flags.limit  ?? flags.l ?? 20, 10);
  const start  = parseInt(flags.start  ?? flags.s ?? 0,  10);
  const asJson = !!(flags.json);

  const client = await apiClient();
  const data   = await client.get(
    `/activitylist-service/activities/search/activities?limit=${limit}&start=${start}`
  );

  if (asJson) {
    cli.out(data);
    return;
  }

  const activities = Array.isArray(data) ? data : (data.activityList || data.activities || []);

  if (!activities.length) {
    console.log(c.dim('No activities found.'));
    return;
  }

  console.log(c.bold(c.cyan(`\n  Garmin Activities (${activities.length})\n`)));

  const header = [
    fmt.col(c.bold('Date'),     12),
    fmt.col(c.bold('Name'),     28),
    fmt.col(c.bold('Type'),     18),
    fmt.col(c.bold('Distance'), 12),
    fmt.col(c.bold('Duration'),  10),
    fmt.col(c.bold('Elevation'), 10),
  ].join('  ');
  console.log('  ' + header);
  console.log('  ' + c.dim('─'.repeat(94)));

  for (const a of activities) {
    const row = [
      fmt.col(c.gray(fmtDate(a.startTimeLocal || a.startTimeGMT)), 12),
      fmt.col(fmt.trunc(a.activityName || c.dim('—'), 27), 28),
      fmt.col(c.dim(fmtActivityType(a)), 18),
      fmt.col(c.green(fmtDistance(a.distance)), 12),
      fmt.col(c.yellow(fmtDuration(a.duration)), 10),
      fmt.col(c.dim(fmtElevation(a.elevationGain)), 10),
    ].join('  ');
    console.log('  ' + row);
  }

  console.log();
  if (activities.length === limit) {
    console.log(c.dim(`  Showing ${start}–${start + limit}. Use --start ${start + limit} to load more.`));
  }
}

async function cmdActivity(id, flags) {
  if (!id) cli.die('Usage: garmin activity <id>', { prefix: 'garmin' });

  const client = await apiClient();
  const data   = await client.get(`/activity-service/activity/${id}`);

  if (flags.json) {
    cli.out(data);
    return;
  }

  // The single-activity detail endpoint nests almost every stat under
  // summaryDTO (distance, duration, averageHR, averagePower, ...) and uses
  // activityTypeDTO instead of activityType -- unlike the list endpoint
  // (cmdActivities), which returns those same fields flattened at the top
  // level. Every field lookup below (a.distance, a.duration, a.averageHR,
  // etc.) was written for the flattened shape, so against the real detail
  // response every one of them read undefined and rendered as "—".
  // Confirmed live against a real activity: name/id/location showed
  // correctly, but every other stat was blank. Flatten summaryDTO onto the
  // top level (and normalize the type field) so the existing field-access
  // code below works against both shapes.
  const a = { ...data, ...(data.summaryDTO || {}), activityType: data.activityType || data.activityTypeDTO };
  console.log(c.bold(c.cyan(`\n  ${a.activityName || 'Activity'}`)));
  console.log(c.dim(`  ID: ${a.activityId}`));
  console.log();

  const info = [
    ['Date',          fmtDate(a.startTimeLocal || a.startTimeGMT)],
    ['Type',          fmtActivityType(a)],
    ['Distance',      fmtDistance(a.distance)],
    ['Duration',      fmtDuration(a.duration)],
    ['Moving Time',   fmtDuration(a.movingDuration)],
    ['Elevation Gain',fmtElevation(a.elevationGain)],
    ['Elevation Loss',fmtElevation(a.elevationLoss)],
    ['Avg HR',        a.averageHR  ? `${Math.round(a.averageHR)} bpm`  : c.dim('—')],
    ['Max HR',        a.maxHR      ? `${Math.round(a.maxHR)} bpm`      : c.dim('—')],
    ['Avg Speed',     a.averageSpeed ? `${(a.averageSpeed * 3.6).toFixed(1)} km/h` : c.dim('—')],
    ['Calories',      a.calories   ? `${Math.round(a.calories)} kcal`  : c.dim('—')],
    ['Steps',         a.steps      ? String(a.steps)                    : c.dim('—')],
    // averageRunningCadenceInStepsPerMinute only exists for running
    // activities; summaryDTO uses averageBikeCadence for cycling. Confirmed
    // live against a real ride: cadence data existed (68) but rendered as
    // "—" because only the running key was checked.
    ['Avg Cadence',   (a.averageRunningCadenceInStepsPerMinute || a.averageBikeCadence)
                        ? `${Math.round(a.averageRunningCadenceInStepsPerMinute || a.averageBikeCadence)} spm`
                        : c.dim('—')],
    // summaryDTO's real key is averagePower, not avgPower. Confirmed live:
    // real power data existed (107W) but rendered as "—" due to the typo.
    ['Avg Power',     a.averagePower ? `${Math.round(a.averagePower)} W`     : c.dim('—')],
    ['Location',      a.locationName || c.dim('—')],
    ['Description',   a.description  || c.dim('—')],
  ];

  for (const [label, value] of info) {
    console.log(`  ${c.gray(fmt.col(label + ':', 18))} ${value}`);
  }
  console.log();
}

async function cmdDevices(flags) {
  const client = await apiClient();
  const data   = await client.get('/device-service/deviceregistration/devices');

  if (flags.json) {
    cli.out(data);
    return;
  }

  const devices = Array.isArray(data) ? data : (data.devices || data.deviceRegistrations || []);

  if (!devices.length) {
    console.log(c.dim('No registered devices found.'));
    return;
  }

  console.log(c.bold(c.cyan(`\n  Registered Garmin Devices (${devices.length})\n`)));

  for (const d of devices) {
    const name    = d.productDisplayName || d.deviceType?.displayName || d.modelName || 'Unknown';
    const serial  = d.serialNumber   || c.dim('—');
    const version = d.currentFirmwareVersion || d.firmwareVersion || c.dim('—');
    const lastSync= d.lastMessageReceived || d.lastSynced || null;

    console.log(`  ${c.bold(name)}`);
    console.log(`    ${c.gray('Serial:')}   ${serial}`);
    console.log(`    ${c.gray('Firmware:')} ${version}`);
    if (lastSync) {
      console.log(`    ${c.gray('Last sync:')} ${fmtDate(lastSync)}`);
    }
    if (d.deviceId) {
      console.log(`    ${c.gray('Device ID:')} ${c.dim(String(d.deviceId))}`);
    }
    console.log();
  }
}

async function cmdProfile(flags) {
  const client = await apiClient();
  const self   = await client.get('/userprofile-service/socialProfile');
  const guid   = self?.userProfileId ? String(self.userProfileId) : self?.displayName;
  if (!guid) cli.die('Could not resolve your Garmin profile. Run: garmin login', { prefix: 'garmin' });

  const [social, personal] = await Promise.all([
    client.get(`/userprofile-service/socialProfile/${guid}`).catch(() => null),
    client.get(`/userprofile-service/userprofile/personal-information/${guid}`).catch(() => null),
  ]);

  if (flags.json) {
    cli.out({ social, personal });
    return;
  }

  const s = social   || {};
  const p = personal || {};

  console.log(c.bold(c.cyan('\n  Garmin Profile\n')));

  const displayName = s.displayName || s.userName || p.displayName || c.dim('—');
  const fullName    = [s.firstName, s.lastName].filter(Boolean).join(' ') || c.dim('—');
  const location    = s.location || c.dim('—');
  const joined      = s.memberSince ? fmtDate(s.memberSince) : c.dim('—');
  const followers   = s.followerCount != null ? String(s.followerCount) : c.dim('—');
  const following   = s.followingCount != null ? String(s.followingCount) : c.dim('—');

  const rows = [
    ['Display Name', displayName],
    ['Full Name',    fullName],
    ['Location',     location],
    ['Member Since', joined],
    ['Followers',    followers],
    ['Following',    following],
    ['GUID',         c.dim(guid)],
  ];

  for (const [label, value] of rows) {
    console.log(`  ${c.gray(fmt.col(label + ':', 16))} ${value}`);
  }

  // Personal info extras
  if (p.biometricProfile) {
    const b = p.biometricProfile;
    console.log();
    console.log(c.bold('  Biometrics'));
    if (b.height) console.log(`  ${c.gray(fmt.col('Height:', 16))} ${b.height} cm`);
    if (b.weight) console.log(`  ${c.gray(fmt.col('Weight:', 16))} ${(b.weight / 1000).toFixed(1)} kg`);
    if (b.vo2Max) console.log(`  ${c.gray(fmt.col('VO2 Max:', 16))} ${b.vo2Max}`);
  }

  console.log();
}

// ─── Help ─────────────────────────────────────────────────────────────────────

function showHelp() {
  cli.help(`
${c.bold(c.cyan('garmin'))} — Garmin Connect CLI

${c.bold('USAGE')}
  garmin <command> [options]

${c.bold('COMMANDS')}
  ${c.cyan('login')}                        Sign in via Garmin SSO (jerk garmin create)
  ${c.cyan('activities')}                   List recent Garmin activities
    ${c.gray('--limit N')}   (default 20)   Number of activities to fetch
    ${c.gray('--start N')}   (default 0)    Pagination offset
    ${c.gray('--json')}                     Output raw JSON
  ${c.cyan('activity <id>')}               Show single activity details
    ${c.gray('--json')}                     Output raw JSON
  ${c.cyan('devices')}                      List registered Garmin devices
    ${c.gray('--json')}                     Output raw JSON
  ${c.cyan('profile')}                      Show Garmin user profile
    ${c.gray('--json')}                     Output raw JSON
  ${c.cyan('--help')}                       Show this help

${c.bold('EXAMPLES')}
  garmin login
  garmin activities --limit 10
  garmin activities --start 20 --limit 5
  garmin activity 12345678901
  garmin devices
  garmin profile
  garmin activities --json | jq '.[0]'

${c.bold('AUTH')}
  Run ${c.cyan('garmin login')} once: jerk keeps the grant and refreshes the
  access token. GARMIN_TOKEN wins when set. Run it again when jerk asks.
`);
}

// ─── Entry point ─────────────────────────────────────────────────────────────

const { positional, flags, subcommand } = process.argv.parseFlags();
const cmd = subcommand || positional[0];

if (!cmd || flags.help || flags.h) {
  showHelp();
}

try {
  switch (cmd) {
    case 'login':
      await cmdLogin();
      break;

    case 'activities':
      await cmdActivities(flags);
      break;

    case 'activity':
      await cmdActivity(positional[1], flags);
      break;

    case 'devices':
      await cmdDevices(flags);
      break;

    case 'profile':
      await cmdProfile(flags);
      break;

    default:
      cli.die(`Unknown command: ${cmd}\nRun: garmin --help`, { prefix: 'garmin' });
  }
} catch (err) {
  if (err?.status === 401) {
    cli.die('Authentication error (401). Run: garmin login (or set a fresh GARMIN_TOKEN)', { prefix: 'garmin' });
  } else if (err?.status === 403) {
    cli.die('Access denied (403). Your token may lack permissions.', { prefix: 'garmin' });
  } else if (err?.status === 404) {
    cli.die(`Not found (404): ${err.message}`, { prefix: 'garmin' });
  } else if (err?.code === 'ENOTFOUND' || err?.code === 'ECONNREFUSED') {
    cli.die(`Network error: ${err.message}`, { prefix: 'garmin' });
  } else {
    cli.die(err?.message || String(err), { prefix: 'garmin' });
  }
}
