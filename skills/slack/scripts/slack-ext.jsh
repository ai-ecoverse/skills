#!/usr/bin/env jsh
// slack-ext.jsh — Slack admin user-management commands
//
// Exposes Slack's legacy users.admin.* namespace for converting users between
// account types (regular member, multi-channel guest, single-channel guest) and
// for adding/removing channels on guest accounts.
//
// ── Wire facts, all verified live 2026-09-18 ──────────────────────────────────
//
// 1. METHOD NAMES — these are LEGACY, UNDOCUMENTED methods in the
//    users.admin.* namespace. The documented admin.users.* namespace is NOT used
//    here (those methods return `not_allowed_token_type` for xoxc session tokens
//    and require an org-level app token with admin.users:write).
//    Real methods (return "not_authed" on unauthenticated probe):
//      users.admin.setUltraRestricted  → single-channel guest
//      users.admin.setRestricted       → multi-channel guest
//      users.admin.setRegular          → regular member
//    Fake methods (return "unknown_method" on probe — do NOT call):
//      admin.users.setRestricted
//      admin.users.setUltraRestricted
//
// 2. TOKEN — these methods REJECT bot tokens (xoxb) with not_allowed_token_type.
//    They work with the xoxc admin user token from Slack's localStorage.
//    An xoxc token MUST travel with the `d` cookie (Slack's session cookie).
//    This script uses browser.fetch from the Slack tab (same-origin XHR), which
//    sends cookies automatically — exactly the same mechanism as slack.jsh.
//
// 3. PARAMETER NAMES — users.admin.setUltraRestricted takes `channel` (SINGULAR).
//    Passing `channels` returns invalid_arguments. Verified both ways.
//
// 4. VERIFICATION WITHOUT MUTATION — use user id U000000BOGUS0 to confirm auth,
//    permission, and parameter shape. A correct call returns `user_not_found`,
//    which proves everything is right except the target. Verified live.
//
// 5. AUDIT ATTRIBUTION — these calls run as the admin user whose xoxc token is
//    in use. These calls are INDISTINGUISHABLE FROM THE HUMAN'S OWN DIRECT
//    ACTIONS in Slack's channel event history. Enterprise Audit Logs would
//    record the acting app, but admin.audit.* returns unknown_method.
//    Operators must understand this before using these commands.
//
// 6. CHANNEL ADD/REMOVE — uses the standard documented conversations.invite and
//    conversations.kick methods (both verified real via unauthenticated probe).
//
// ── Safety policy ─────────────────────────────────────────────────────────────
//
// Every mutating command requires --confirm. Without it the command prints what
// WOULD happen and exits 0 without touching Slack.
// Bots are always refused; already-in-state is a no-op.

const browser = require('sliccy:browser');
// On a host, sliccy-browser finds Chrome itself when SLICC_CDP_URL is unset:
// `slicc browsers --json`, then DevToolsActivePort under SLICC's profile dirs
// (for a Chrome started with --remote-debugging-port=0), then 127.0.0.1:9222.
// Don't default SLICC_CDP_URL to 9222 here: that turns discovery off (seen 2026-11-23:
// SLICC's Chrome listened on a random port, nothing on 9222).
//
// When it can't reach Chrome, its error spans several lines and says "Pass
// --cdp", which this CLI has no flag for. cdpFailureHint() turns that into one
// line: what was tried, and how to point the CLI at Chrome. Any other error
// gives null and is left alone.
function cdpFailureHint(err) {
  const message = String((err && err.message) || err || '');
  const cdp = /^(no debugger is connected|CDP connection (failed|timed out)|unsupported CDP URL|json\/version)/;
  if (!cdp.test(message) && !message.includes('does not launch Chrome')) return null;
  const lines = message.split('\n').map((line) => line.trim()).filter(Boolean);
  const env = (process.env && process.env.SLICC_CDP_URL) || '';
  if (env.trim()) {
    return `cannot reach Chrome DevTools at SLICC_CDP_URL=${env.trim()} (${lines[0]}); check that Chrome is listening there, or unset SLICC_CDP_URL to find it automatically`;
  }
  const tried = lines.filter((l) => l.startsWith('- ') && l !== '- SLICC_CDP_URL: not set').map((l) => l.slice(2));
  return `cannot find Chrome DevTools (tried ${tried.length ? tried.join('; ') : lines[0]}); start Chrome with --remote-debugging-port=9222, or set SLICC_CDP_URL=http://127.0.0.1:<port>`;
}
const cli = require('sliccy:cli');
const color = require('sliccy:color');
const http = require('sliccy:http');
const skill = require('sliccy:skill');
const fs = require('fs');

const PREFIX = 'slack-ext';
// Declared up here: the parseArgv catch below uses it at module init, before
// the channel-archive section would have initialised it (temporal dead zone).
const CHANNEL_ATTRIBUTION =
  'xoxc session call: indistinguishable from a direct human action in channel event history.';
const SLACK_DOMAIN = 'app.slack.com';

// App Manifest API (see the `app` section below). Called over plain HTTPS with a
// bearer app configuration token when one is configured; otherwise (since
// 2026-10-02) through the Slack tab with the xoxc session token, like every
// other command here. See wire fact A in the `app` section.
const SLACK_API_BASE = 'https://slack.com/api';
const APP_TOKEN_ENV = 'SLACK_APP_CONFIG_TOKEN';
const APP_TOKEN_CONFIG_KEY = 'appConfigToken';

const HELP = `slack-ext [--ws=<TEAM_ID>] <command> [options]

Admin user-management commands for Slack Enterprise Grid.
Requires an open Slack tab (app.slack.com) logged in as an admin.

IMPORTANT: These commands run as the admin whose token is in use. Every
call is indistinguishable from a direct human action in Slack's channel
event history. Enterprise Audit Logs would record the acting app, but those
API methods return unknown_method. See SKILL.md wire facts for details.
These use undocumented legacy endpoints (users.admin.*) that could change
without notice. Bot tokens (xoxb) are rejected; only xoxc session tokens work.

Global flags:
  --ws=<TEAM_ID>               Workspace team ID (required for mutations)
  --json                       Output raw API response for read commands

Commands:
  status <user_id>
      Show user type (regular / multi-channel guest / single-channel guest /
      bot / deactivated) and, for guests, which channels they are in.

  set-single <user_id> --channel=<channel_id> [--confirm]
      Convert a member to a SINGLE-channel guest (setUltraRestricted).
      Requires --ws and --channel. The user loses access to all channels
      except the one specified. Without --confirm, shows what would happen.

  set-multi <user_id> [--confirm]
      Convert a member to a MULTI-channel guest (setRestricted).
      Requires --ws. The user is downgraded; channel access must then be
      set separately with add-channel. Without --confirm, shows what would
      happen.

  set-member <user_id> [--confirm]
      Promote a guest back to a regular member (setRegular). The inverse of
      set-single and set-multi. Requires --ws. Without --confirm, shows what
      would happen.

  add-channel <user_id> --channel=<channel_id> [--confirm]
      Invite a multi-channel guest to an additional channel.
      Requires --ws and --channel. Without --confirm, shows what would happen.

  remove-channel <user_id> --channel=<channel_id> [--confirm]
      Remove a guest from a channel (conversations.kick).
      Requires --ws and --channel. Without --confirm, shows what would happen.

App manifest commands, for app configuration instead of users:

  app export <app_id> [--out=<file>] [--json]
      Fetch the live app manifest (apps.manifest.export) and pretty-print it,
      or write it to <file> with --out.

  app show <app_id> [--json]
      Human summary of the live manifest: name, bot user, bot scopes, event
      subscriptions + request URL, and the notable boolean settings.

  app validate <app_id> --manifest=<file> [--json]
      Validate a candidate manifest file (apps.manifest.validate). Each error
      is rendered with its JSON pointer into the manifest.
      A PASS DOES NOT MEAN SAFE: a partial manifest validates ok=true.
      Always run 'app diff' before applying anything.

  app diff <app_id> --manifest=<file> [--json]
      Compare a candidate manifest against the LIVE one, leaf field by leaf
      field, and flag every DELETION (present live, absent in the candidate).
      Slack has no merge semantics: an omitted field is REMOVED and arrays are
      REPLACED WHOLESALE, so deletions are the silent-damage case.

  app set-scopes <app_id> [--add=a,b] [--remove=c,d] [--confirm]
      Add and/or remove bot scopes (/oauth_config/scopes/bot). Export, adjust
      that one array, update with the complete manifest. Reports
      permissions_updated; when true, the app must be REINSTALLED before the
      new scope reaches the live bot token.

  app set-events <app_id> [--add=a,b] [--remove=c,d] [--confirm]
      Add and/or remove subscribed bot events
      (/settings/event_subscriptions/bot_events). Touches nothing else.

  app set-request-url <app_id> <https url> [--confirm]
      Set the event-subscription request URL.
      Slack VERIFIES the URL immediately on save: it posts a url_verification
      challenge and REJECTS the update unless the endpoint echoes the challenge
      value back. The endpoint must already be live and answering before this
      command is run.

  app apply <app_id> --manifest=<file> [--allow-deletions] [--confirm]
      Apply a manifest file. The file is overlaid on a fresh live export, so a
      field the file omits is PRESERVED rather than deleted. The diff shown is
      live-vs-FILE, so you still see everything the file leaves out. If that
      diff contains deletions the command REFUSES and names them; pass
      --allow-deletions to send the file as the complete manifest and really
      delete them.

  app token-rotate [--refresh-token=<tok>] [--confirm] [--json]
      Rotate the app configuration token pair (tooling.tokens.rotate).
      A rotate INVALIDATES the refresh token it consumes, so never run it
      speculatively. The new pair is written to the skill config BEFORE
      anything else happens with it; if that write fails the pair is printed
      so the credential is not lost.

Every mutating app command requires --confirm and prints the full diff first.
Any deletion the command was not explicitly asked to make is a hard stop, even
with --confirm: re-run with --allow-deletions once every named deletion is
intended. Writes always export the live manifest first and send the complete
result, because apps.manifest.update deletes anything the payload omits. The
manifest is re-exported immediately before the update; if it changed since the
diff was shown, the write is refused.

App credential, first match wins:
  --token=<tok>  >  $SLACK_APP_CONFIG_TOKEN  >  skill config "appConfigToken"
  >  the browser session (xoxc) token of the Slack tab for --ws (default: the
     active tab's workspace).
  --session      use the browser session even if a config token is set
  --no-session   never fall back to the browser session
Every app command prints which path it used (to stderr): "auth: app
configuration token" or "auth: browser session (xoxc), acts as <user>". On the
session path a manifest change is the HUMAN's own action, made as that user.
The session path needs the Slack user to be able to manage the app (measured
with an org admin who is an app collaborator). token-rotate is config-token
only: it rotates that credential. Minting a config token is a human step:
api.slack.com/apps -> Your App Configuration Tokens -> Generate Token.

Two manifest methods will never be wired up: apps.manifest.create and
apps.manifest.delete. Deleting a Slack app is unrecoverable, and there is no
reason for a CLI to offer it.

All mutating commands check the current account state first and refuse to
act if the user is already in the requested state.

Examples:
  slack-ext --ws=T06DUTYDQ status W5BPKRLUA
  slack-ext --ws=T06DUTYDQ set-single W5BPKRLUA --channel=C0899S7HV0E
  slack-ext --ws=T06DUTYDQ set-single W5BPKRLUA --channel=C0899S7HV0E --confirm
  slack-ext --ws=T06DUTYDQ set-multi W5BPKRLUA --confirm
  slack-ext --ws=T06DUTYDQ set-member W5BPKRLUA --confirm
  slack-ext --ws=T06DUTYDQ add-channel W5BPKRLUA --channel=C0899S7HV0E --confirm
  slack-ext --ws=T06DUTYDQ remove-channel W5BPKRLUA --channel=C0899S7HV0E --confirm
  slack-ext channel-archive C04633RSEDU --max-members=2 --min-idle-days=180
  slack-ext channel-archive C04633RSEDU --max-members=2 --min-idle-days=180 --confirm
  slack-ext app show A0123456789
  slack-ext app export A0123456789 --out=./manifest.json
  slack-ext app validate A0123456789 --manifest=./manifest.json
  slack-ext app diff A0123456789 --manifest=./manifest.json
  slack-ext app set-scopes A0123456789 --add=chat:write --confirm
  slack-ext app set-events A0123456789 --remove=team_join --confirm
  slack-ext app set-request-url A0123456789 https://relay.example.com --confirm
  slack-ext app apply A0123456789 --manifest=./manifest.json --confirm
  slack-ext approvals show I0EXAMPLE01
  slack-ext connect-revoke I0EXAMPLE01 --channel=C0EXAMPLE01 --confirm
  slack-ext --ws=T0EXAMPLE01 guest-invite guest@example.com --channel=C0EXAMPLE01 --confirm
  slack-ext --ws=T0EXAMPLE01 connect-status C0EXAMPLE01
  slack-ext --ws=T0EXAMPLE01 connect-invite C0EXAMPLE01 --emails=a@example.com,b@example.org
  slack-ext --ws=T0EXAMPLE01 connect-invite C0EXAMPLE01 --emails=a@example.com --post-only --confirm
  slack-ext --ws=T0EXAMPLE01 connect-permissions C0EXAMPLE01 --team=E0EXAMPLE02 --upgrade --confirm

Enterprise Grid admin commands (use ORG-LEVEL token; calls look like human actions in
  channel event history — see SKILL.md attribution caveat):

  eg-status <user_id>
      Show enterprise-level user info: type, org membership, workspaces.

  eg-set-restricted <user_id> [--confirm]
      Make a full member a MULTI-CHANNEL GUEST at the org level.
      API: enterprise.users.admin.setRestricted. Reads back state to verify.

  eg-set-regular <user_id> [--confirm]
      Promote a guest back to a FULL MEMBER at the org level.
      API: enterprise.users.admin.setRegular. Reads back state to verify.

  eg-deactivate <user_id> [--confirm]
      DEACTIVATE a user (reversible). API: enterprise.users.admin.setStatus
      with status=delete. TRAP: 'delete' means deactivate, NOT permanent delete.
      The reactivation status value is unknown — do not guess it.

  eg-forget <user_id> [--confirm]
      PERMANENTLY scrub user identity (GDPR). real_name → 'Deactivated User',
      handle → deactivateduser<N>. API: users.admin.profileDeidentify.
      IRREVERSIBLE. Separate command; never a flag on eg-deactivate.

  eg-bulk-guest [<user_id>...] [--file=<path>] [--confirm]
      Convert a list of full members to multi-channel guests.
      Reads back each user after the call to confirm the state change.
      Primary use: convert vendor accounts from full member to guest.

  eg-set-ultra-restricted <user_id> [--confirm]
      ** UNVERIFIED endpoint ** Make a single-channel guest at org level.
      Method exists but ok:true was never observed. Do not use in production.

Channel management commands:

  channel-search [--query=<q>] [--limit=<n>] [--max=<n>] [--types=<t>] [--sort=<s>] [--sort-dir=<d>]
                 [--server-query] [--json]
      Enumerate channels via admin.conversations.search, paging next_cursor to
      the end, and match --query locally as a case-insensitive substring of the
      name (or an exact channel id). channel_ids is silently ignored by Slack.
      --limit: page size, 2..20 (default 20). Slack rejects more than 20 with
               invalid_arguments; larger values are clamped.
      --max:   stop after this many MATCHES (never caps rows before matching).
      --server-query: send --query to Slack too. Faster, but Slack matches word
               prefixes only: santander missed #aem-gruposantander.
      --types: exclude_archived (default) | all | private | private_exclude | archived
      --sort:  name (default) | member_count | created
              (last_activity_ts returns invalid_sort — probed live)

  channel-to-public <channel_id> [--confirm]
      Convert a private channel to public. API: admin.conversations.convertToPublic.

  channel-to-private <channel_id> [--confirm]
      Convert a public channel to private. API: admin.conversations.convertToPrivate.
      After conversion, conversations.info returns channel_not_found for non-members
      — this is expected, not an error.

  channel-archive <channel_id> [--confirm] [--max-members=N] [--min-idle-days=N]
                  [--allow-shared] [--json]
      Archive a channel (admin.conversations.archive, org token; works on
      private channels the admin is not in). The dry run READS the channel and
      prints its state: visibility, archived, members, external users,
      sharing/host, last activity + days idle, and what --confirm would do.
      --confirm re-reads the channel immediately before the write and refuses,
      naming the reason, when a guard does not hold:
        not-found, sharing-unknown (Slack did not report the sharing flags),
        ext-shared-hosted-elsewhere, ext-shared-host-unknown,
        ext-shared-requires-allow-shared (a Slack Connect channel we host:
        archiving DISCONNECTS every external org, and unarchiving does not
        reconnect them; pass --allow-shared, and the output then names the
        external users and orgs that will be cut off), members-over-limit / members-unknown
        (--max-members; an unknown count is never read as 0),
        active-recently / activity-unknown (--min-idle-days).
      already-archived is 'nothing to do' and exits 0.
      After the write the state is read back, retrying because the search
      index lags a write (measured up to ~51 s): 10 attempts, 10 s apart.
      Exit: 0 done/nothing to do/dry run, 1 refused or API error,
            3 written but the read-back never showed it (unconfirmed).
      Unknown or misspelled flags (unknown-flag, with a suggestion), a bad
      guard value (invalid-value) and a stray word (unexpected-argument)
      are refused before any Slack call, dry run included.
      --json: stdout is exactly one JSON document on every path (the
      attribution notice is its 'notice' field); errors also go to stderr.

  channel-unarchive <channel_id> [--confirm] [--json]
      Unarchive a channel (admin.conversations.unarchive). Same dry run,
      re-check and read-back as channel-archive. Refuses not-found and
      ext-shared-hosted-elsewhere; not-archived is 'nothing to do' (exit 0).

Slack Connect approvals and guest invites (ORG-level token):

  approvals [--query=<q>] [--limit=<n>] [--all] [--detail]
      List Slack Connect shared channel invite approvals.
      API: conversations.sharedApprovals.list. Paginates automatically.
      --detail prints, per invite: inviter, invitee and their org (and whether
      it requires sponsorship), and BOTH sides' approval state, so "approved
      on our side, waiting on the other org" is visible. Icons are stripped.

  approvals show <invite_id> [--query=<q>]
      The --detail view for one invite (I…). Read-only.

  connect-revoke <invite_id> --channel=<channel_id> [--confirm]
      Revoke a Slack Connect invite (conversations.revokeSharedInvite).
      The dry run reads the invite from sharedApprovals.list and shows it.
      --confirm revokes, then re-reads the row and reports its new status
      (expected: expired). Exit 3 when the re-read does not confirm it.
      An already-expired invite is 'nothing to do' (exit 0).
      team_is_restricted means a workspace-scoped token; use the org token.

  guest-invite <email> --channel=<channel_id> [--confirm]
      Invite <email> as a SINGLE-channel guest of workspace --ws (T…) into one
      channel (users.admin.inviteBulk). Requires --ws. On --confirm Slack
      emails the invitee at once. Reports each invite's own result and exits 1
      if any failed: a top-level ok:true is not enough. "Expires" is Slack's
      expiration_ts; whether it ends the invite or the guest account is
      unverified. Multi-channel guest invites are not offered (untested).

Slack Connect channel invites and permissions (WORKSPACE token, --ws=<T…>):

  connect-status <channel_id> [--json]
      Read-only. Name, archived, private, is_ext_shared,
      is_pending_ext_shared, host org, the connected external orgs split into
      "Post and Invite" and "post-only" (connected_limited_team_ids), and
      pending orgs. Names come from team.info; an id it cannot resolve is
      shown bare. The check to run before and after the two commands below.

  connect-invite <channel_id> --emails=a@x.com,b@y.com [--post-only] [--confirm] [--json]
      Invite people from an external org into a channel by email
      (conversations.inviteShared, ONE call per address: Slack accepts one
      email per call). Requires --ws. DEFAULT IS POST AND INVITE:
      external_limited=false is always sent, because Slack's own default is
      post-only. --post-only sends external_limited=true. Emails are
      lowercased, deduped and must look like addresses. The dry run reads the
      channel (conversations.info) and shows the emails, its sharing state and
      the permission. Refused, with the reason named: not-found, archived,
      hosted-elsewhere (conversation_host_id is another org), host-unknown,
      sharing-unknown. On --confirm Slack emails every address at once; each
      address's result (and invite_id) is printed and the channel is re-read.
      ratelimit / ratelimited answers are retried (4 tries, 30 s apart).
      internal_error / fatal_error (Slack: "some aspect of the operation may
      have succeeded") and transport errors are outcome UNKNOWN, never
      retried. Exit: 0 all invited, 1 any address failed or refused,
            3 an outcome is unknown.
      AN UNCHANGED READ-BACK IS EXPECTED: until an invitee accepts, the
      channel still reads is_ext_shared:false, is_pending_ext_shared:false,
      pending_connected_team_ids:[], and the invite is not in 'approvals'.
      Follow up with: slack-ext approvals --query=<channel name> --detail
      (an invite the other org approved can still wait on OUR side and expire).

  connect-permissions <channel_id> --team=<org_or_team_id> --upgrade|--downgrade [--confirm] [--json]
      Change one connected external org's permission in a channel
      (conversations.externalInvitePermissions.set, action=upgrade|downgrade).
      --upgrade: post-only -> Post and Invite. --downgrade: the reverse.
      Requires --ws. --team may be the org's E id or one of its T ids (resolved
      with team.info). The dry run reads the channel. Refused when the team is
      not connected (team-not-connected), the channel is not shared, archived,
      or hosted elsewhere. 'Nothing to do' (exit 0, no call) when the team
      already has the target permission. A ratelimited write is retried (4
      tries, 30 s apart); internal_error / fatal_error are outcome UNKNOWN
      (read back, exit 3), never retried. --confirm re-reads conversations.info until the team
      is still in connected_team_ids and its presence in
      connected_limited_team_ids matches (5 tries, 3 s apart).
      Exit: 0 done/nothing to do/dry run, 1 refused or API error,
            3 written but the read-back never showed it (unconfirmed).

App governance commands:

  admin-app approve <app_id|request_id> [--confirm]
      Approve an app. request_id (I…) is SINGLE-USE — once resolved, further
      calls with the same request_id return request_already_resolved.
      To reverse a resolved request, use the app_id (A…).

  admin-app restrict <app_id|request_id> [--confirm]
      Restrict an app. Same single-use request_id caveat applies.

  admin-app clear <app_id> [--confirm]
      Clear the approval/restriction resolution for an app.

  admin-app permissions <app_id> --type=<no_one|everyone|named_entities> [--confirm]
      Set install permissions for an app.

  admin-app list [--restricted]
      List approved apps (default) or restricted apps (--restricted).

See also: slack user <id> (read-only profile from the standard slack CLI)
`;

// ── Argument parsing ──────────────────────────────────────────────────────────
const { BOOL_FLAGS, parseArgv, parseList, jsonInvocation } = require('./argv.js');

// parseArgv throws on a malformed flag (e.g. --confirm=fasle). This call is at
// module top level, OUTSIDE the try/catch that wraps main(), so the throw would
// otherwise surface as an uncaught exception with a stack trace instead of the
// clean refusal a CLI owes its caller. Exit code is 1 either way; this is about
// the message, and about a malformed boolean never reaching a mutation guard.
let parsed;
try {
  parsed = parseArgv(process.argv.slice(2));
} catch (err) {
  const message = (err && err.message) || String(err);
  // channel-archive / channel-unarchive promise ONE JSON document on stdout
  // in --json mode, including this path (e.g. --allow-shared=maybe).
  const j = jsonInvocation(process.argv.slice(2), [
    'channel-archive',
    'channel-unarchive',
    'connect-invite',
    'connect-permissions',
    'connect-status',
  ]);
  if (j) {
    cli.out({
      notice: CHANNEL_ATTRIBUTION,
      action: j.command.replace('channel-', ''),
      channel_id: j.channelId,
      status: 'invalid-value',
      error: 'invalid-value: ' + message,
      exitCode: 1,
    });
  }
  cli.die(message, { prefix: PREFIX });
}
const flags = parsed.flags;
const words = parsed.positional;

// ── Browser / auth helpers ────────────────────────────────────────────────────
// Copied from slack.jsh: find the Slack tab, read the xoxc token from
// localStorage, and make authenticated XHR calls via browser.fetch (same-origin,
// cookies included automatically).

let _cachedTab = null;
let _cachedTabUrl = null;

async function findSlackTab() {
  if (_cachedTab) return _cachedTab;
  let tab = await browser.findTab({ domain: SLACK_DOMAIN, urlMatch: /\/client\/[A-Z0-9]+/ });
  if (!tab) tab = await browser.findTab({ domain: SLACK_DOMAIN });
  if (!tab) {
    cli.die(
      'No Slack tab found. Open app.slack.com in your browser and try again.',
      { prefix: PREFIX }
    );
  }
  _cachedTab = tab;
  _cachedTabUrl = tab.url;
  return tab;
}

let _configFault = null;

async function readLocalConfig(tab, attempts) {
  const tries = attempts || 4;
  _configFault = null;
  for (let i = 0; i < tries; i += 1) {
    try {
      const raw = await browser.localStorage(tab, 'localConfig_v2');
      if (raw) {
        const cfg = JSON.parse(raw);
        if (cfg && cfg.teams) return cfg;
        _configFault = 'localConfig_v2 has no teams';
      } else {
        _configFault = 'localConfig_v2 is empty';
      }
    } catch (e) {
      _configFault = String((e && e.message) || e).split('\n')[0].slice(0, 160);
    }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

const TOKEN_RECHECKS = 3;
const TOKEN_RECHECK_MS = 1000;

function describeMissingToken(workspaceId, cfg, fault, scopedTab) {
  const head = 'No token for workspace ' + workspaceId;
  if (!cfg) return head + ': could not read localConfig_v2 from the Slack tab (' + (fault || 'unknown error') + ')';
  const ids = Object.keys(cfg.teams || {});
  const pending = Array.isArray(cfg.pendingAuthTeams) ? cfg.pendingAuthTeams : Object.keys(cfg.pendingAuthTeams || {});
  const home = 'https://app.slack.com/client/' + workspaceId;
  if (pending.includes(workspaceId)) {
    return head + ': Slack is waiting for you to sign in to it again (pendingAuthTeams). Finish the sign-in at ' + home + ', then retry';
  }
  if (cfg.teams && cfg.teams[workspaceId]) {
    return head + ': localConfig_v2 lists it without a token. Reload ' + home + ' to refresh the session, then retry';
  }
  return head + ': localConfig_v2 lists ' + ids.length + ' signed-in workspaces (' + ids.slice(0, 6).join(', ') +
    (ids.length > 6 ? ', …' : '') + ') and not this one; ' + (scopedTab ? 'a tab on it is open' : 'no tab on it is open') +
    '. Open or reload ' + home + ' so Slack signs it in, then retry';
}

async function resolveWorkspaceToken(workspaceId) {
  const scopedMatch = {
    domain: SLACK_DOMAIN,
    urlMatch: new RegExp('/client/' + workspaceId + '(?![A-Z0-9])'),
  };
  let tab = await findSlackTab();
  let cfg = null;
  let fault = null;
  let scopedTab = null;
  for (let round = 0; round < TOKEN_RECHECKS; round += 1) {
    if (round > 0) await new Promise((r) => setTimeout(r, TOKEN_RECHECK_MS));
    cfg = await readLocalConfig(tab);
    fault = _configFault;
    let team = cfg && cfg.teams && cfg.teams[workspaceId];
    if (team && team.token) return { tab, token: team.token };

    scopedTab = await browser.findTab(scopedMatch);
    if (scopedTab) {
      _cachedTab = scopedTab;
      _cachedTabUrl = scopedTab.url;
      tab = scopedTab;
      const scopedCfg = await readLocalConfig(scopedTab);
      if (scopedCfg) {
        cfg = scopedCfg;
        fault = null;
      } else fault = _configFault;
      team = scopedCfg && scopedCfg.teams && scopedCfg.teams[workspaceId];
      if (team && team.token) return { tab: scopedTab, token: team.token };
    }
    if (!cfg) break;
  }
  return { tab, token: null, detail: describeMissingToken(workspaceId, cfg, fault, scopedTab) };
}

// ── Workspace resolution ──────────────────────────────────────────────────────

function getWorkspaceFromTabUrl() {
  if (!_cachedTabUrl) return null;
  const m = _cachedTabUrl.match(/\/client\/([A-Z0-9]+)/);
  return m ? m[1] : null;
}

// For mutations, --ws is required because team_id is a required API parameter
// and silently defaulting to the wrong workspace could change the wrong person.
// For read-only status, the auto-detected workspace is acceptable.
async function resolveWorkspace(forMutation) {
  const ws = flags.ws || flags.workspace;
  if (ws) {
    if (!/^[A-Z0-9]+$/.test(ws)) {
      cli.die(
        'Invalid workspace ID "' + ws + '". Expected alphanumeric (e.g. T06DUTYDQ, E23RE8G4F).',
        { prefix: PREFIX }
      );
    }
    return ws;
  }

  // For mutations, an explicit --ws is required to avoid hitting the wrong workspace
  if (forMutation) {
    cli.die(
      '--ws=<TEAM_ID> is required for this command.\n' +
        '  The team_id parameter must be explicit for user-management operations.\n' +
        '  Run "slack workspaces" to list available workspace IDs.',
      { prefix: PREFIX }
    );
  }

  // For read-only commands, auto-detect from the Slack tab
  await findSlackTab();
  const wsId = getWorkspaceFromTabUrl();
  if (wsId) return wsId;

  cli.die(
    'Could not determine workspace. Use --ws=<TEAM_ID> to specify one explicitly.',
    { prefix: PREFIX }
  );
}

let toldTabFailed = false;

function tabFailed(message) {
  if (/Failed to fetch/.test(message) && !toldTabFailed) {
    toldTabFailed = true;
    console.error(
      "Slack can't be reached from its tab, or it answered with a redirect. " +
        'Redirects are not followed, so no other host got the session token.'
    );
  }
  return { ok: false, error: 'xhr_error' };
}

// ── Slack API wrapper ─────────────────────────────────────────────────────────
// Makes authenticated calls via browser.fetch (same-origin XHR, cookies
// included automatically). Mirrors slackApi() in slack.jsh.

async function slackApi(method, params, workspaceId, opts) {
  const fatal = !opts || opts.fatal !== false;
  const { tab, token, detail } = await resolveWorkspaceToken(workspaceId);

  let data;
  if (!token) {
    data = {
      ok: false,
      error: 'token_not_found',
      detail,
    };
  } else {
    const body = new URLSearchParams();
    body.append('token', token);
    for (const [k, v] of Object.entries(params)) {
      body.append(k, String(v));
    }
    try {
      const resp = await browser.fetch(tab, '/api/' + method, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      data =
        resp && typeof resp.body === 'object' && resp.body
          ? resp.body
          : { ok: false, error: 'xhr_error' };
    } catch (e) {
      data = tabFailed(e?.message);
    }
  }

  if (!data.ok) {
    const { error } = data;
    if (error === 'invalid_auth' || error === 'token_not_found') {
      if (!fatal && error === 'invalid_auth') return data;
      cli.die(
        'Auth failed. Log into Slack at app.slack.com in your browser and try again.' +
          (data.detail ? '\n  Detail: ' + data.detail : ''),
        { prefix: PREFIX }
      );
    }
    if (error === 'not_allowed_token_type') {
      if (!fatal) return data;
      cli.die(
        'Token type rejected by Slack (not_allowed_token_type).\n' +
          '  These admin methods require an xoxc user token, not a bot (xoxb) token.\n' +
          '  Make sure you are logged in at app.slack.com as an admin user.',
        { prefix: PREFIX }
      );
    }
    if (error === 'ratelimited') {
      if (!fatal) return data;
      cli.die('Rate limited by Slack. Wait a moment and try again.', { prefix: PREFIX });
    }
    if (!fatal) return data;
    // slackErrorDetail appends response_metadata.messages, which is where Slack
    // says WHICH argument an invalid_arguments rejected.
    cli.die('Slack API error (' + method + '): ' + slackErrorDetail(data), { prefix: PREFIX });
  }

  return data;
}

// ── User helpers ──────────────────────────────────────────────────────────────

// Classify the user type from a users.info response object.
// Returns one of: 'regular', 'multi-channel guest', 'single-channel guest',
//                 'bot', 'deactivated'.
function userTypeLabel(user) {
  if (user.deleted) return 'deactivated';
  if (user.is_bot) return 'bot';
  if (user.is_ultra_restricted) return 'single-channel guest';
  if (user.is_restricted) return 'multi-channel guest';
  return 'regular';
}

async function lookupUser(userId, workspaceId) {
  const data = await slackApi('users.info', { user: userId }, workspaceId, { fatal: false });
  if (!data.ok) {
    if (data.error === 'user_not_found') {
      cli.die('User not found: ' + userId, { prefix: PREFIX });
    }
    cli.die('Could not look up user ' + userId + ': ' + data.error, { prefix: PREFIX });
  }
  return data.user;
}

// ── Pure parameter builders (extracted for test coverage) ────────────────────
// These functions build the API parameter objects. Keeping them pure makes them
// directly testable and documents the exact wire format in one place.

function buildSetUltraRestrictedParams(userId, channelId, teamId) {
  // CRITICAL: the parameter is `channel` (SINGULAR). `channels` returns
  // invalid_arguments. Verified live 2026-09-18.
  return { user: userId, team_id: teamId, channel: channelId };
}

function buildSetRestrictedParams(userId, teamId) {
  return { user: userId, team_id: teamId };
}

function buildSetRegularParams(userId, teamId) {
  return { user: userId, team_id: teamId };
}

// ── Output helpers ────────────────────────────────────────────────────────────

function section(title) {
  console.log('');
  console.log('  ' + color.cyan(color.bold(title)));
}

function kv(label, value) {
  const padded = (label + ':').padEnd(14);
  console.log('    ' + padded + ' ' + value);
}

function rule() {
  console.log(color.dim('  ' + '\u2500'.repeat(52)));
}

// ── Command: status ───────────────────────────────────────────────────────────

async function cmdStatus() {
  const userId = words[1];
  if (!userId) {
    cli.die('Usage: slack-ext [--ws=<TEAM_ID>] status <user_id>', { prefix: PREFIX });
  }

  const wsId = await resolveWorkspace(false);
  const user = await lookupUser(userId, wsId);

  const typeLabel = userTypeLabel(user);
  const p = user.profile || {};

  section('User: ' + (user.real_name || user.name));
  kv('ID', user.id);
  kv('Username', '@' + user.name);
  kv('Display', p.display_name || color.dim('(none)'));
  kv('Type', typeLabel);
  kv('Workspace', wsId);

  // FINDING 3 FIX: distinguish success-with-channels, success-empty, and failure.
  // An API failure must never be rendered as a statement of fact about the world.
  // Collapsing !ok and ok+empty into "(none found)" was a false claim on enterprise_is_restricted
  // or any other Slack error. convJsonStatus is also surfaced in --json output so scripted
  // callers can detect a failure; the JSON shape changes for guest users (documented in report).
  let convJsonStatus = null; // null = not a guest, otherwise { ok, channels?, error? }
  if (user.is_restricted || user.is_ultra_restricted) {
    // Fetch guest channel memberships
    const convData = await slackApi(
      'users.conversations',
      { user: userId, types: 'public_channel,private_channel', limit: '200' },
      wsId,
      { fatal: false }
    );
    if (!convData.ok) {
      // FAILURE path: state the fact and the actual error code.
      section('Guest channels');
      console.log(color.yellow('    API error: ' + convData.error));
      console.log(color.yellow('    Cannot confirm channel access. Verify manually.'));
      convJsonStatus = { ok: false, error: convData.error };
    } else if (Array.isArray(convData.channels) && convData.channels.length > 0) {
      // SUCCESS with channels
      section('Guest channels (' + convData.channels.length + ')');
      for (const ch of convData.channels) {
        console.log('    ' + (ch.name ? '#' + ch.name : ch.id) + ' (' + ch.id + ')');
      }
      convJsonStatus = { ok: true, channels: convData.channels };
    } else {
      // SUCCESS, but the guest has no channel memberships yet
      section('Guest channels');
      console.log(color.dim('    (none — guest has no channel access yet)'));
      convJsonStatus = { ok: true, channels: [] };
    }
  }

  if (flags.json) {
    console.log('');
    if (convJsonStatus === null) {
      // Non-guest user: output user object unchanged
      console.log(JSON.stringify(user, null, 2));
    } else {
      // Guest user: wrap user + channels info so scripted callers can detect
      // a failed channels lookup. JSON shape change from plain user object to
      // { user, channels } or { user, channels_error } for guest accounts.
      const out = { user };
      if (convJsonStatus.ok) {
        out.channels = convJsonStatus.channels;
      } else {
        out.channels_error = convJsonStatus.error;
      }
      console.log(JSON.stringify(out, null, 2));
    }
  }

  console.log('');
}

// ── Command: set-single ───────────────────────────────────────────────────────

async function cmdSetSingle() {
  const userId = words[1];
  const channelId = flags.channel;

  if (!userId) {
    cli.die(
      'Usage: slack-ext --ws=<TEAM_ID> set-single <user_id> --channel=<channel_id> [--confirm]',
      { prefix: PREFIX }
    );
  }
  if (!channelId) {
    cli.die('--channel=<channel_id> is required for set-single.', { prefix: PREFIX });
  }

  const wsId = await resolveWorkspace(true);
  const user = await lookupUser(userId, wsId);
  const typeLabel = userTypeLabel(user);

  if (user.is_bot) {
    cli.die(
      'Refusing to operate on bot user ' + userId + ' (@' + user.name + ').\n' +
        '  Bot account types are managed by the app that owns them.',
      { prefix: PREFIX }
    );
  }
  if (user.deleted) {
    cli.die('User ' + userId + ' is deactivated. Reactivate them first.', { prefix: PREFIX });
  }
  if (user.is_ultra_restricted) {
    // FINDING 2 FIX: a single-channel guest is defined by (type, channel). Moving
    // a guest from channel A to channel B is a real change. We must look up which
    // channel the guest is currently in and only no-op when it matches the request.
    // If the lookup fails, we cannot determine whether a change is needed and must
    // say so — we must NOT claim "no change needed" on a failed API call.
    const scgConv = await slackApi(
      'users.conversations',
      { user: userId, types: 'public_channel,private_channel', limit: '200' },
      wsId,
      { fatal: false }
    );
    if (!scgConv.ok) {
      cli.die(
        'Cannot determine current channel for single-channel guest ' + userId +
          ': users.conversations failed (' + scgConv.error + ').' +
          '\n  Cannot safely determine whether a change is needed. Resolve the API error first.',
        { prefix: PREFIX }
      );
    }
    const currentChannelIds = (scgConv.channels || []).map((c) => c.id);
    if (currentChannelIds.length === 1 && currentChannelIds[0] === channelId) {
      // True no-op: already in exactly the requested channel
      section('No change needed');
      kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
      kv('Already', 'single-channel guest in ' + channelId);
      console.log('');
      return;
    }
    // Guest is in a different channel (or no channels): fall through to the
    // setUltraRestricted path to move them. The --confirm gate still applies below.
  }

  const params = buildSetUltraRestrictedParams(userId, channelId, wsId);

  if (!flags.confirm) {
    section('Would change (no --confirm, nothing changed)');
    kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
    kv('Current', typeLabel);
    kv('New type', 'single-channel guest');
    kv('Channel', channelId);
    kv('Via', 'users.admin.setUltraRestricted');
    kv('Workspace', wsId);
    console.log('');
    console.log(
      color.yellow('  xoxc: this call appears as a direct human action in channel event history.')
    );
    console.log(color.dim('  Re-run with --confirm to proceed.'));
    console.log('');
    return;
  }

  const result = await slackApi('users.admin.setUltraRestricted', params, wsId);
  if (!result.ok) {
    cli.die('users.admin.setUltraRestricted failed: ' + result.error, { prefix: PREFIX });
  }

  section('Done');
  kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
  kv('New type', 'single-channel guest');
  kv('Channel', channelId);
  kv('Workspace', wsId);
  console.log('');
  console.log(color.dim("  xoxc session call: appears as the human's own action in channel event history."));
  console.log('');
}

// ── Command: set-multi ────────────────────────────────────────────────────────

async function cmdSetMulti() {
  const userId = words[1];

  if (!userId) {
    cli.die(
      'Usage: slack-ext --ws=<TEAM_ID> set-multi <user_id> [--confirm]',
      { prefix: PREFIX }
    );
  }

  const wsId = await resolveWorkspace(true);
  const user = await lookupUser(userId, wsId);
  const typeLabel = userTypeLabel(user);

  if (user.is_bot) {
    cli.die(
      'Refusing to operate on bot user ' + userId + ' (@' + user.name + ').\n' +
        '  Bot account types are managed by the app that owns them.',
      { prefix: PREFIX }
    );
  }
  if (user.deleted) {
    cli.die('User ' + userId + ' is deactivated. Reactivate them first.', { prefix: PREFIX });
  }
  if (user.is_restricted && !user.is_ultra_restricted) {
    section('No change needed');
    kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
    kv('Already', 'multi-channel guest');
    console.log('');
    return;
  }

  const params = buildSetRestrictedParams(userId, wsId);

  if (!flags.confirm) {
    section('Would change (no --confirm, nothing changed)');
    kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
    kv('Current', typeLabel);
    kv('New type', 'multi-channel guest');
    kv('Via', 'users.admin.setRestricted');
    kv('Workspace', wsId);
    console.log('');
    console.log(
      color.yellow('  xoxc: this call appears as a direct human action in channel event history.')
    );
    console.log(color.dim('  Re-run with --confirm to proceed.'));
    console.log('');
    return;
  }

  const result = await slackApi('users.admin.setRestricted', params, wsId);
  if (!result.ok) {
    cli.die('users.admin.setRestricted failed: ' + result.error, { prefix: PREFIX });
  }

  section('Done');
  kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
  kv('New type', 'multi-channel guest');
  kv('Workspace', wsId);
  console.log('');
  console.log(color.dim("  xoxc session call: appears as the human's own action in channel event history."));
  console.log('');
}

// ── Command: set-member ───────────────────────────────────────────────────────

async function cmdSetMember() {
  const userId = words[1];

  if (!userId) {
    cli.die(
      'Usage: slack-ext --ws=<TEAM_ID> set-member <user_id> [--confirm]',
      { prefix: PREFIX }
    );
  }

  const wsId = await resolveWorkspace(true);
  const user = await lookupUser(userId, wsId);
  const typeLabel = userTypeLabel(user);

  if (user.is_bot) {
    cli.die(
      'Refusing to operate on bot user ' + userId + ' (@' + user.name + ').\n' +
        '  Bot account types are managed by the app that owns them.',
      { prefix: PREFIX }
    );
  }
  if (user.deleted) {
    cli.die('User ' + userId + ' is deactivated. Reactivate them first.', { prefix: PREFIX });
  }
  if (!user.is_restricted && !user.is_ultra_restricted) {
    section('No change needed');
    kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
    kv('Already', 'regular member');
    console.log('');
    return;
  }

  const params = buildSetRegularParams(userId, wsId);

  if (!flags.confirm) {
    section('Would change (no --confirm, nothing changed)');
    kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
    kv('Current', typeLabel);
    kv('New type', 'regular member');
    kv('Via', 'users.admin.setRegular');
    kv('Workspace', wsId);
    console.log('');
    console.log(
      color.yellow('  xoxc: this call appears as a direct human action in channel event history.')
    );
    console.log(color.dim('  Re-run with --confirm to proceed.'));
    console.log('');
    return;
  }

  const result = await slackApi('users.admin.setRegular', params, wsId);
  if (!result.ok) {
    cli.die('users.admin.setRegular failed: ' + result.error, { prefix: PREFIX });
  }

  section('Done');
  kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
  kv('New type', 'regular member');
  kv('Workspace', wsId);
  console.log('');
  console.log(color.dim("  xoxc session call: appears as the human's own action in channel event history."));
  console.log('');
}

// ── Command: add-channel ──────────────────────────────────────────────────────

async function cmdAddChannel() {
  const userId = words[1];
  const channelId = flags.channel;

  if (!userId) {
    cli.die(
      'Usage: slack-ext --ws=<TEAM_ID> add-channel <user_id> --channel=<channel_id> [--confirm]',
      { prefix: PREFIX }
    );
  }
  if (!channelId) {
    cli.die('--channel=<channel_id> is required for add-channel.', { prefix: PREFIX });
  }

  const wsId = await resolveWorkspace(true);
  const user = await lookupUser(userId, wsId);

  if (user.is_bot) {
    cli.die(
      'Refusing to operate on bot user ' + userId + ' (@' + user.name + ').\n' +
        '  Bot account types are managed by the app that owns them.',
      { prefix: PREFIX }
    );
  }
  if (user.deleted) {
    cli.die('User ' + userId + ' is deactivated. Reactivate them first.', { prefix: PREFIX });
  }

  if (!flags.confirm) {
    section('Would change (no --confirm, nothing changed)');
    kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
    kv('Type', userTypeLabel(user));
    kv('Action', 'invite to channel ' + channelId);
    kv('Via', 'conversations.invite');
    kv('Workspace', wsId);
    console.log('');
    console.log(
      color.yellow('  xoxc: this call appears as a direct human action in channel event history.')
    );
    console.log(color.dim('  Re-run with --confirm to proceed.'));
    console.log('');
    return;
  }

  const result = await slackApi(
    'conversations.invite',
    { channel: channelId, users: userId },
    wsId,
    { fatal: false }
  );
  if (!result.ok) {
    if (result.error === 'already_in_channel') {
      section('No change needed');
      kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
      kv('Already in', channelId);
      console.log('');
      return;
    }
    cli.die('conversations.invite failed: ' + result.error, { prefix: PREFIX });
  }

  section('Done');
  kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
  kv('Added to', channelId);
  kv('Workspace', wsId);
  console.log('');
  console.log(color.dim("  xoxc session call: appears as the human's own action in channel event history."));
  console.log('');
}

// ── Command: remove-channel ───────────────────────────────────────────────────

async function cmdRemoveChannel() {
  const userId = words[1];
  const channelId = flags.channel;

  if (!userId) {
    cli.die(
      'Usage: slack-ext --ws=<TEAM_ID> remove-channel <user_id> --channel=<channel_id> [--confirm]',
      { prefix: PREFIX }
    );
  }
  if (!channelId) {
    cli.die('--channel=<channel_id> is required for remove-channel.', { prefix: PREFIX });
  }

  const wsId = await resolveWorkspace(true);
  const user = await lookupUser(userId, wsId);

  if (user.is_bot) {
    cli.die(
      'Refusing to operate on bot user ' + userId + ' (@' + user.name + ').\n' +
        '  Bot account types are managed by the app that owns them.',
      { prefix: PREFIX }
    );
  }
  if (user.deleted) {
    cli.die('User ' + userId + ' is deactivated. Reactivate them first.', { prefix: PREFIX });
  }

  if (!flags.confirm) {
    section('Would change (no --confirm, nothing changed)');
    kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
    kv('Type', userTypeLabel(user));
    kv('Action', 'remove from channel ' + channelId);
    kv('Via', 'conversations.kick');
    kv('Workspace', wsId);
    console.log('');
    console.log(
      color.yellow('  xoxc: this call appears as a direct human action in channel event history.')
    );
    console.log(color.dim('  Re-run with --confirm to proceed.'));
    console.log('');
    return;
  }

  const result = await slackApi(
    'conversations.kick',
    { channel: channelId, user: userId },
    wsId,
    { fatal: false }
  );
  if (!result.ok) {
    if (result.error === 'not_in_channel') {
      section('No change needed');
      kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
      kv('Not in', channelId);
      console.log('');
      return;
    }
    cli.die('conversations.kick failed: ' + result.error, { prefix: PREFIX });
  }

  section('Done');
  kv('User', (user.real_name || user.name) + ' (' + user.id + ')');
  kv('Removed from', channelId);
  kv('Workspace', wsId);
  console.log('');
  console.log(color.dim("  xoxc session call: appears as the human's own action in channel event history."));
  console.log('');
}

// ══ App manifest management (`slack-ext app <sub>`) ═══════════════════════════
//
// Wraps Slack's App Manifest API so app configuration (name, scopes, event
// subscriptions) can be read and compared from the CLI. The app-settings web UI
// is NOT automatable: api.slack.com/apps/<id>/oauth now 302s into
// app.slack.com/app-settings/... inside the Slack client SPA, which renders zero
// controls in a fresh tab and takes 30+ seconds when it renders at all, and its
// workspace picker is a Slack Kit `.c-basic-select` that ignores every synthetic
// event (click on the placeholder, click on `.c-select_button`,
// Enter/Space/ArrowDown KeyboardEvents, and a full
// pointerdown/mousedown/pointerup/mouseup/click sequence all leave
// aria-expanded="false"). Verified 2026-09-18. Re-checked 2026-10-02: the
// app-settings SPA in a background tab still rendered only its header after
// 50 s. The manifest API replaces all of that, so there is deliberately no UI
// automation in this section (the session path below uses the tab only as an
// authenticated same-origin fetch, never its DOM).
//
// ── Wire facts, each verified live 2026-09-18 ────────────────────────────────
//
// A. AUTH IS A THIRD, SEPARATE CREDENTIAL: an *app configuration token* of shape
//    xoxe.xoxp-..., sent as `Authorization: Bearer <token>`. It is NOT the xoxc
//    session token every other command in this file uses, and NOT a bot xoxb
//    token. There is deliberately NO fallback between them — a wrong-credential
//    call either fails confusingly or acts as the wrong identity.
//    SUPERSEDED IN PART, measured 2026-10-02 (cone, 17:40-17:46 CEST): the App
//    Manifest API ALSO accepts the Slack tab's xoxc SESSION token, sent the way
//    every other command here sends it (form field `token`, POST /api/<method>
//    through browser.fetch on the tab). Against app A0C2DNYR0TF:
//      apps.manifest.export {app_id}           -> ok:true, full manifest, with the
//                                                 token of workspace T0385CHDU9E
//                                                 AND of grid org E06V3987PMY
//      apps.manifest.validate {app_id,manifest} -> ok:true, errors: []
//      apps.manifest.update {app_id,manifest}   -> ok:true, permissions_updated:
//                                                 true; the re-export matched the
//                                                 candidate exactly
//      developer.apps.manifest.export           -> unknown_method (not used)
//    The xoxc user was an org admin AND an app collaborator. What a
//    non-collaborator gets back is UNVERIFIED, so errors on that path are
//    reported generically (error + response_metadata.messages).
//    The config token is therefore no longer the ONLY credential, but the two
//    are still never substituted silently: resolveAppAuth() picks exactly one
//    path, in a fixed order, and every command prints which one it used. A
//    session-path change is the logged-in human's own action.
// B. Requests are FORM-ENCODED (application/x-www-form-urlencoded); the
//    `manifest` parameter is a JSON STRING. A JSON request body is rejected:
//    posting {"refresh_token":"..."} as JSON returned invalid_arguments
//    ("missing required field: refresh_token") while the same value form-encoded
//    was parsed. Measured with curl.
// C. SLACK ANSWERS HTTP 200 WITH {ok:false,error:...} ON FAILURE. A bogus bearer
//    token returned HTTP 200 + invalid_auth. `body.ok` is the ONLY verdict;
//    reading the HTTP status would call every error a success.
// D. apps.manifest.export and apps.manifest.validate both answer `not_authed` to
//    an unauthenticated probe (a nonexistent method answers `unknown_method`),
//    so both method names are real.
//    Still true on 2026-10-02, but note what it does and does not show: it is a
//    probe with NO credential, so it proves the method names and nothing about
//    which credentials are accepted. The "config token only" reading of fact A
//    was never measured against a session token on 2026-09-18; with one, all
//    three methods answered ok:true on 2026-10-02 (see A).
// E. apps.manifest.validate returns structured errors carrying JSON POINTERS,
//    e.g. {"code":"illegal_bot_scopes","message":"Illegal bot scopes found
//    ...","pointer":"/oauth_config/scopes/bot"}. A valid manifest returns
//    ok=true with errors: [].
// F. Adding `; charset=utf-8` to the content-type makes Slack attach
//    warning:"superfluous_charset" to the response body. Harmless, and the
//    charset is sent anyway because it is what Slack's own docs specify.
//
// ── Why `app diff` exists: apps.manifest.update has NO merge semantics ───────
//
//   * OMITTING A FIELD DELETES IT. Omitting display_information.description
//     removed it from the live app.
//   * ARRAYS ARE REPLACED WHOLESALE. Sending bot_events: ["channel_created"]
//     removed team_join outright.
//   * A PARTIAL MANIFEST VALIDATES ok=true. A display_information-only payload
//     passes apps.manifest.validate, so the API will accept a payload that
//     silently strips the bot user, every scope and every event subscription.
//     The validator catches only *some* incoherence (omitting oauth_config fails
//     with requires_a_bot_scope@/features/bot_user), which is worse than blanket
//     rejection: the dangerous payloads are the ones that pass.
//
// The single measured exception was display_information.background_color, which
// survived being omitted because it can never be null. That is ONE exceptional
// field, NOT merge semantics — generalising from it is exactly the wrong
// conclusion, and it was drawn (wrongly) once already.
//
// Therefore any future write must export the live manifest, modify THAT object,
// and send the complete result. `app diff` is the pre-flight a human runs first:
// it enumerates every DELETION a candidate manifest would cause.
//
// apps.manifest.create and apps.manifest.delete are real methods and are
// deliberately NEVER wired up: deleting a Slack app is unrecoverable and there
// is no reason for a CLI to offer it. The guard below makes a call impossible
// even by accident.

const FORBIDDEN_MANIFEST_METHODS = new Set(['apps.manifest.create', 'apps.manifest.delete']);

const APP_TOKEN_HELP =
  'Provide an app configuration token (xoxe.xoxp-...) with --token=<tok>,\n' +
  '  export ' + APP_TOKEN_ENV + '=<tok>, or store it in the skill config as\n' +
  '  "' + APP_TOKEN_CONFIG_KEY + '".\n' +
  '  Minting one is a human step in the browser:\n' +
  '  api.slack.com/apps -> "Your App Configuration Tokens" -> Generate Token\n' +
  '  -> pick a workspace -> Generate.\n' +
  '  Without one, the app commands fall back to the Slack tab\'s browser session\n' +
  '  (unless --no-session is given).';

const APP_SESSION_ATTRIBUTION =
  "xoxc session call: a manifest change made this way is the human's own action, made as that user.";

// Read the configured app configuration token: explicit flag, env var, skill
// config (the repo convention). With { optional: true } a missing token returns
// null so resolveAppAuth() can fall back to the browser session; without it the
// absence is fatal (the --no-session case).
//
// A configured value is never treated as a session token: an xoxc- value here is
// refused, because the session path reads the token from the Slack tab for the
// chosen workspace (with its `d` cookie), never from a flag or env var.
async function getAppConfigToken(opts) {
  const optional = Boolean(opts && opts.optional);
  let token = typeof flags.token === 'string' && flags.token ? flags.token : '';
  if (!token && process.env && process.env[APP_TOKEN_ENV]) {
    token = process.env[APP_TOKEN_ENV];
  }
  if (!token) {
    const cfg = (await skill.config()) || {};
    if (cfg[APP_TOKEN_CONFIG_KEY]) token = cfg[APP_TOKEN_CONFIG_KEY];
  }
  if (!token) {
    if (optional) return null;
    cli.die('No app configuration token found.\n  ' + APP_TOKEN_HELP, { prefix: PREFIX });
  }
  // Deliberately NO generic shape check on the value beyond the two
  // known-wrong token types below. A SLICC masked secret (e.g. a session secret
  // named SLACK_APP_CONFIG_TOKEN scoped to slack.com) arrives in the script as an
  // opaque hex placeholder and is unmasked by the kernel at request time —
  // measured 2026-09-18, where a 'does it start with xoxe.' check warned on a
  // token that then authenticated successfully. Shape-checking a value you may
  // never see is a false alarm generator.
  if (/^xoxb-/.test(token)) {
    cli.die(
      'That is a BOT token (xoxb-), which the App Manifest API rejects.\n  ' + APP_TOKEN_HELP,
      { prefix: PREFIX }
    );
  }
  if (/^xoxc-/.test(token)) {
    cli.die(
      'That is a Slack SESSION token (xoxc-), passed as an app configuration token.\n' +
        '  The browser-session path reads the session token from the Slack tab itself\n' +
        '  (it needs the tab\'s cookie); use --session instead of passing the value.\n  ' +
        APP_TOKEN_HELP,
      { prefix: PREFIX }
    );
  }
  return token;
}

// ── Transports: one interface, two implementations ────────────────────────────
//
// Every app command talks to an "app client": { kind, label, post(method, params) }
// where post() resolves to the PARSED BODY (never a status) or to an ok:false
// body for a transport failure. The commands never look at kind except to print
// it; which credential is in use is decided once, in resolveAppAuth().
//
//   kind 'config'  — https://slack.com/api/<method> via sliccy:http, form body,
//                    `Authorization: Bearer <app configuration token>`.
//   kind 'session' — POST /api/<method> through browser.fetch on the Slack tab
//                    (same-origin, so the `d` cookie travels), form body with the
//                    xoxc token as the `token` field — the transport slackApi()
//                    uses for every other command in this file.

function unanswered(err) {
  const { code, message } = err?.cause || {};
  if (/^redirect: error\b/.test(message)) {
    return new Error("this SLICC can't refuse redirects yet, so nothing was sent. Reload it to update it, then retry");
  }
  const redirected = /unexpected redirect/.test(message);
  if (!redirected && code !== 'ECONNREFUSED' && code !== 'EACCES') return err;
  const what = redirected ? 'answered' : "can't be reached, or it answered";
  const retry = redirected ? '' : 'Check the connection and retry. ';
  return new Error(
    `https://slack.com ${what} with a redirect. ${retry}Redirects are not followed, so no other host got the refresh token. ` +
      'If this keeps happening, the API may have moved: look for an update of this skill'
  );
}

const httpFailed = (why) => ({ ok: false, error: 'http_error', response_metadata: { messages: [why] } });

// The refresh client sends NO Authorization header. That is not an
// oversight: tooling.tokens.rotate authenticates BY ARGUMENT (refresh_token),
// so no bearer is required and none is sent.
//
// An earlier version of this comment claimed a bearer header "took precedence and
// produced invalid_auth". That was re-probed and did NOT reproduce: with a bogus
// refresh_token the answer is invalid_refresh_token whether or not an
// Authorization header is present, and a bearer with no refresh_token gives
// invalid_arguments -- never invalid_auth. Sending no header remains correct, but
// because it is NOT REQUIRED rather than because it is harmful. Behaviour with a
// VALID refresh token plus a bearer is still untested (no spare token to burn),
// so do not add a header on the assumption that it is harmless either.
const refreshTokenClient = {
  kind: 'refresh',
  label: 'app refresh token',
  async post(method, params) {
    for (let attempt = 1; ; attempt++) {
      let res;
      try {
        res = await fetch(SLACK_API_BASE + '/' + method, {
          method: 'POST',
          redirect: 'error',
          headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
          body: formBody(params).toString(),
          signal: AbortSignal.timeout(60000),
        });
      } catch (e) {
        return httpFailed(unanswered(e).message);
      }
      if (attempt < 3 && [429, 500, 502, 503, 504].includes(res.status)) {
        const seconds = Number(res.headers.get('retry-after'));
        await new Promise((resolve) => setTimeout(resolve, seconds > 0 ? seconds * 1000 : 500 * 2 ** (attempt - 1)));
        continue;
      }
      if (!res.ok) return httpFailed('HTTP ' + res.status);
      return (await res.json().catch(() => null)) || { ok: false, error: 'bad_response' };
    }
  },
};

function appApiClient(token) {
  const config = {
    baseUrl: SLACK_API_BASE,
    retry: { on: [429, 500, 502, 503, 504], maxAttempts: 3 },
    timeoutMs: 60000,
  };
  if (token) config.token = () => token;
  return http.client(config);
}

function formBody(params) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    body.append(k, String(v));
  }
  return body;
}

function configTokenClient(token) {
  return {
    kind: 'config',
    label: 'app configuration token',
    async post(method, params) {
      let res;
      try {
        res = await appApiClient(token).post('/' + method, {
          body: formBody(params).toString(),
          headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
          raw: true,
        });
      } catch (e) {
        if (e && e.name === 'NodeExitError') throw e;
        // A transport/non-2xx failure is rare here (Slack uses 200 + ok:false), so
        // surface it as an ok:false body and let the caller report it uniformly.
        return { ok: false, error: 'http_error', detail: (e && e.message) || String(e) };
      }
      const data = res && typeof res.body === 'object' && res.body ? res.body : null;
      return data || { ok: false, error: 'bad_response' };
    },
  };
}

// The token value stays inside this closure: it is never returned, logged or
// put in an error message.
function sessionClient(tab, token, workspaceId) {
  return {
    kind: 'session',
    label: 'browser session (xoxc)',
    workspaceId: workspaceId,
    user: null,
    userId: null,
    async post(method, params) {
      const body = formBody(params);
      body.append('token', token);
      let resp;
      try {
        resp = await browser.fetch(tab, '/api/' + method, {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        });
      } catch (e) {
        if (e && e.name === 'NodeExitError') throw e;
        return tabFailed(e?.message);
      }
      return resp && typeof resp.body === 'object' && resp.body
        ? resp.body
        : { ok: false, error: 'bad_response' };
    },
  };
}

let _appAuth = null;

// Pick exactly ONE credential path, in a fixed order, and say which:
//   --token > $SLACK_APP_CONFIG_TOKEN > config appConfigToken > browser session
// --session forces the session path (ignoring env/config tokens), --no-session
// forbids it. The result is cached so a write's export/re-export/update all use
// the same identity.
async function resolveAppAuth() {
  if (_appAuth) return _appAuth;
  const forceSession = Boolean(flags.session);
  const noSession = Boolean(flags['no-session']);
  if (forceSession && noSession) {
    cli.die('--session and --no-session contradict each other; pass at most one.', {
      prefix: PREFIX,
    });
  }
  if (forceSession && typeof flags.token === 'string' && flags.token) {
    cli.die(
      '--session and --token contradict each other: --token names an app\n' +
        '  configuration token, --session asks for the browser session. Pass one.',
      { prefix: PREFIX }
    );
  }

  if (!forceSession) {
    const token = await getAppConfigToken({ optional: !noSession });
    if (token) {
      _appAuth = configTokenClient(token);
      console.error(color.dim('auth: app configuration token'));
      return _appAuth;
    }
  }

  _appAuth = await openSessionClient();
  return _appAuth;
}

async function openSessionClient() {
  const workspaceId = await resolveWorkspace(false);
  const { tab, token, detail } = await resolveWorkspaceToken(workspaceId);
  if (!token) {
    cli.die(
      'No app configuration token, and no Slack session token for workspace ' +
        workspaceId + ' in the open Slack tab.\n' +
        '  ' + detail + '\n' +
        '  Log into app.slack.com (or pass --ws=<id> for a workspace the tab knows),\n' +
        '  or ' + APP_TOKEN_HELP,
      { prefix: PREFIX }
    );
  }
  const client = sessionClient(tab, token, workspaceId);
  // Identity first: the operator has to know WHO a session-path change will be
  // attributed to before anything else happens. auth.test is read-only.
  const who = await client.post('auth.test', {});
  if (!who || !who.ok) {
    cli.die(
      'The Slack session for workspace ' + workspaceId + ' was rejected by auth.test (' +
        slackErrorDetail(who) + ').\n' +
        '  Log into app.slack.com in your browser and try again.',
      { prefix: PREFIX }
    );
  }
  client.user = who.user || who.user_id || '(unknown user)';
  client.userId = who.user_id || null;
  console.error(
    color.dim(
      'auth: browser session (xoxc), acts as ' + client.user +
        (client.userId ? ' (' + client.userId + ')' : '') + ' on ' + workspaceId
    )
  );
  console.error(color.dim('  ' + APP_SESSION_ATTRIBUTION));
  return client;
}

// Callers pass an app client; a bare string/null (legacy call shape) means the
// config-token transport.
function asAppClient(auth) {
  if (auth && typeof auth === 'object' && typeof auth.post === 'function') return auth;
  return configTokenClient(auth || null);
}

// Low-level call. Returns the PARSED BODY, never a status code, because Slack
// signals failure in the body with HTTP 200 (fact C above). The create/delete
// guard runs BEFORE any transport is touched, on both paths.
async function manifestApi(method, params, auth) {
  if (FORBIDDEN_MANIFEST_METHODS.has(method)) {
    cli.die(
      'Refusing to call ' + method + '.\n' +
        '  Creating and deleting Slack apps is deliberately not supported by this\n' +
        '  CLI: deleting an app is unrecoverable. Use api.slack.com/apps.',
      { prefix: PREFIX }
    );
  }
  const data = await asAppClient(auth).post(method, params || {});
  if (!data || typeof data !== 'object') return { ok: false, error: 'bad_response' };
  return data;
}

// Error mapping for an ok:false App Manifest API body. `slackErrorDetail` keeps
// response_metadata.messages, which is where Slack explains the error.
function dieOnManifestError(method, data, what, auth) {
  const err = (data && data.error) || 'unknown_error';
  const session = Boolean(auth && auth.kind === 'session');
  if (err === 'invalid_auth' || err === 'not_authed' || err === 'token_expired') {
    if (session) {
      cli.die(
        'Slack rejected the browser session for ' + method + ' (' + slackErrorDetail(data) + ').\n' +
          '  Log into app.slack.com in your browser and try again, or\n  ' + APP_TOKEN_HELP,
        { prefix: PREFIX }
      );
    }
    cli.die(
      'App configuration token rejected by Slack (' + err + ').\n' +
        '  These tokens expire and must then be rotated or regenerated.\n  ' + APP_TOKEN_HELP,
      { prefix: PREFIX }
    );
  }
  if (err === 'app_not_found' || err === 'invalid_app_id') {
    cli.die(
      'Slack does not recognise that app id (' + err + ').\n' +
        '  App ids look like A0123456789 and are listed on api.slack.com/apps.',
      { prefix: PREFIX }
    );
  }
  // UNVERIFIED on the session path: what a Slack user who cannot manage the app
  // (not a collaborator) gets back. Report it generically rather than guess.
  const hint = session
    ? '\n  (browser session as ' + (auth.user || 'the logged-in user') + ': the Slack user must be\n' +
      '  able to manage this app, e.g. as a collaborator. A config token may work instead.)'
    : '';
  cli.die(
    'Could not ' + what + ': ' + method + ' returned ' + slackErrorDetail(data) + hint,
    { prefix: PREFIX }
  );
}

// Single place where an App Manifest API response is judged. The verdict is
// data.ok — NOT the HTTP status, which is 200 even for invalid_auth.
async function manifestCall(method, params, auth, what) {
  const data = await manifestApi(method, params, auth);
  if (!data.ok) dieOnManifestError(method, data, what, auth);
  return data;
}

function requireAppId(sub) {
  const appId = words[2];
  if (!appId) {
    cli.die('Usage: slack-ext app ' + sub + ' <app_id> [options]', { prefix: PREFIX });
  }
  if (!/^A[A-Z0-9]+$/i.test(appId)) {
    cli.die(
      'Invalid app id "' + appId + '". App ids start with A (e.g. A0123456789)\n' +
        '  and are listed on api.slack.com/apps.',
      { prefix: PREFIX }
    );
  }
  return appId;
}

async function exportLiveManifest(appId, auth) {
  const data = await manifestCall(
    'apps.manifest.export',
    { app_id: appId },
    auth,
    'export the manifest for ' + appId
  );
  if (!data.manifest || typeof data.manifest !== 'object') {
    cli.die('apps.manifest.export returned no manifest object for ' + appId, { prefix: PREFIX });
  }
  return data.manifest;
}

async function readManifestFile(label) {
  const file = flags.manifest;
  if (!file || file === true) {
    cli.die('--manifest=<file> is required for ' + label + '.', { prefix: PREFIX });
  }
  let raw;
  try {
    raw = await fs.promises.readFile(file, 'utf8');
  } catch (e) {
    cli.die('Could not read manifest file ' + file + ': ' + ((e && e.message) || e), {
      prefix: PREFIX,
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(typeof raw === 'string' ? raw : String(raw));
  } catch (e) {
    cli.die(
      'Manifest file ' + file + ' is not valid JSON: ' + ((e && e.message) || e) + '\n' +
        '  The file must contain a single JSON manifest object.',
      { prefix: PREFIX }
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    cli.die('Manifest file ' + file + ' must contain a JSON object.', { prefix: PREFIX });
  }
  return parsed;
}

// ── Leaf walking and diffing ─────────────────────────────────────────────────

// isPlainObject, pointerJoin, manifestLeaves, collectSubtree, diffManifests
// extracted to ./manifest-diff.js
const { isPlainObject, pointerJoin, manifestLeaves, collectSubtree, diffManifests } = require('./manifest-diff.js');
function formatLeaf(value) {
  if (Array.isArray(value)) return '[' + value.map((v) => JSON.stringify(v)).join(', ') + ']';
  return JSON.stringify(value);
}

// ── Command: app export ──────────────────────────────────────────────────────

async function cmdAppExport() {
  const appId = requireAppId('export');
  const auth = await resolveAppAuth();
  const manifest = await exportLiveManifest(appId, auth);
  const text = JSON.stringify(manifest, null, 2);

  const out = flags.out;
  if (out && out !== true) {
    try {
      await fs.promises.writeFile(out, text + '\n');
    } catch (e) {
      cli.die('Could not write ' + out + ': ' + ((e && e.message) || e), { prefix: PREFIX });
    }
    section('Manifest exported');
    kv('App', appId);
    kv('File', out);
    kv('Leaves', String(Object.keys(manifestLeaves(manifest, '', {})).length));
    console.log('');
    console.log(
      color.dim('  Edit it, then run: slack-ext app diff ' + appId + ' --manifest=' + out)
    );
    console.log('');
    return;
  }

  if (flags.json) return cli.out(manifest);
  console.log(text);
}

// ── Command: app show ────────────────────────────────────────────────────────

async function cmdAppShow() {
  const appId = requireAppId('show');
  const auth = await resolveAppAuth();
  const manifest = await exportLiveManifest(appId, auth);

  if (flags.json) return cli.out(manifest);

  const di = manifest.display_information || {};
  const bot = (manifest.features && manifest.features.bot_user) || {};
  const oauth = manifest.oauth_config || {};
  const scopes = (oauth.scopes && oauth.scopes.bot) || [];
  const settings = manifest.settings || {};
  const events = settings.event_subscriptions || {};
  const botEvents = events.bot_events || [];

  section('App: ' + (di.name || appId));
  kv('App ID', appId);
  kv('Description', di.description || color.dim('(none)'));
  kv('Color', di.background_color || color.dim('(none)'));

  section('Bot user');
  kv('Display', bot.display_name || color.dim('(no bot user)'));
  kv('Always on', String(Boolean(bot.always_online)));

  section('Bot scopes (' + scopes.length + ')');
  if (scopes.length === 0) {
    console.log(color.dim('    (none)'));
  } else {
    for (const s of scopes) console.log('    ' + s);
  }

  section('Event subscriptions (' + botEvents.length + ')');
  kv('Request URL', events.request_url || color.dim('(none)'));
  if (botEvents.length === 0) {
    console.log(color.dim('    (no bot events)'));
  } else {
    for (const e of botEvents) console.log('    ' + e);
  }

  section('Settings');
  kv('Socket mode', String(Boolean(settings.socket_mode_enabled)));
  kv('Org deploy', String(Boolean(settings.org_deploy_enabled)));
  kv('Token rot.', String(Boolean(settings.token_rotation_enabled)));
  kv('App tok rot', String(Boolean(settings.app_level_token_rotation_enabled)));
  kv('MCP', String(Boolean(settings.is_mcp_enabled)));
  kv('PKCE', String(Boolean(oauth.pkce_enabled)));
  rule();
  console.log(
    color.dim('  Full manifest: slack-ext app export ' + appId + ' --out=./manifest.json')
  );
  console.log('');
}

// ── Command: app validate ────────────────────────────────────────────────────

function renderValidationErrors(errors) {
  section('Manifest INVALID (' + errors.length + ' error(s))');
  for (const err of errors) {
    const code = (err && err.code) || 'error';
    const message = (err && err.message) || JSON.stringify(err);
    // The JSON pointer is the only thing that says WHERE in the manifest the
    // problem is; printing the message alone makes the error unactionable.
    const pointer = err && err.pointer ? err.pointer : '(no pointer)';
    console.log('    ' + color.red('\u2717') + ' [' + code + '] ' + message);
    console.log('      ' + color.dim('pointer: ') + pointer);
  }
}

async function cmdAppValidate() {
  const appId = requireAppId('validate');
  const candidate = await readManifestFile('app validate');
  const auth = await resolveAppAuth();

  const data = await manifestApi(
    'apps.manifest.validate',
    { app_id: appId, manifest: JSON.stringify(candidate) },
    auth
  );

  const errors = Array.isArray(data.errors) ? data.errors : [];

  if (flags.json) cli.out(data);

  // body.ok is the verdict (HTTP is 200 either way). Errors are rendered with
  // their pointers before exiting non-zero.
  if (!data.ok) {
    if (errors.length > 0) {
      if (!flags.json) renderValidationErrors(errors);
      console.log('');
      cli.die('Manifest rejected by apps.manifest.validate (' + errors.length + ' error(s)).', {
        prefix: PREFIX,
      });
    }
    // No errors[] means the call itself failed (auth, bad app id, ...) rather
    // than the manifest being invalid.
    return dieOnManifestError('apps.manifest.validate', data, 'validate the manifest', auth);
  }

  if (flags.json) return;

  section('Manifest valid');
  kv('App', appId);
  kv('File', String(flags.manifest));
  console.log('');
  console.log(
    color.yellow('  VALID DOES NOT MEAN SAFE. A partial manifest validates ok=true:') +
      '\n  a display_information-only payload passes this check, and applying it\n' +
      '  would strip the bot user, every scope and every event subscription.\n' +
      '  Run: slack-ext app diff ' + appId + ' --manifest=' + String(flags.manifest)
  );
  console.log('');
}

// ── Diff rendering (shared by `app diff` and every write command) ─────────────
//
// `emit` is injected so the write path can render the very same diff, and so
// --json mode can suppress the human rendering without a second code path.

function renderDiffBody(diff, emit) {
  // Deletions first and loudest: they are the silent-damage case.
  if (diff.deletions.length > 0) {
    emit('');
    emit(
      '  ' +
        color.cyan(
          color.bold('DELETIONS (' + diff.deletions.length + ') — these would be REMOVED')
        )
    );
    for (const d of diff.deletions) {
      const suffix = d.entry ? ' ' + color.dim('(array entry)') : '';
      emit('    ' + color.red('- ' + d.pointer) + '  ' + formatLeaf(d.value) + suffix);
    }
  }

  if (diff.modifications.length > 0) {
    emit('');
    emit('  ' + color.cyan(color.bold('Modifications (' + diff.modifications.length + ')')));
    for (const m of diff.modifications) {
      emit(
        '    ' + color.yellow('~ ' + m.pointer) + '  ' + formatLeaf(m.from) + ' -> ' +
          formatLeaf(m.to)
      );
    }
  }

  if (diff.additions.length > 0) {
    emit('');
    emit('  ' + color.cyan(color.bold('Additions (' + diff.additions.length + ')')));
    for (const a of diff.additions) {
      const suffix = a.entry ? ' ' + color.dim('(array entry)') : '';
      emit('    ' + color.green('+ ' + a.pointer) + '  ' + formatLeaf(a.value) + suffix);
    }
  }
}

function renderDeletionWarning(diff, emit) {
  if (diff.deletions.length === 0) {
    emit(color.dim('  No deletions. Additions/modifications only.'));
    return;
  }
  emit(
    color.red('  WARNING: ' + diff.deletions.length + ' field(s)/entry(ies) would be DELETED.')
  );
  emit(
    '  apps.manifest.update has no merge semantics: a field omitted from the\n' +
      '  payload is REMOVED, and arrays are REPLACED WHOLESALE. Validation will\n' +
      '  NOT stop this — a partial manifest returns ok=true.'
  );
  const bg = diff.deletions.find((d) => d.pointer === '/display_information/background_color');
  if (bg) {
    emit(
      color.dim(
        '  (Measured exception: display_information.background_color survives\n' +
          '  omission because it can never be null. It is the ONLY field observed\n' +
          '  to do so — do not generalise from it.)'
      )
    );
  }
}

// ── Command: app diff ────────────────────────────────────────────────────────

async function cmdAppDiff() {
  const appId = requireAppId('diff');
  const candidate = await readManifestFile('app diff');
  const auth = await resolveAppAuth();
  const live = await exportLiveManifest(appId, auth);

  const diff = diffManifests(live, candidate);

  if (flags.json) return cli.out(diff);

  section('Diff vs live manifest');
  kv('App', appId);
  kv('Candidate', String(flags.manifest));
  kv('Live leaves', String(Object.keys(manifestLeaves(live, '', {})).length));

  if (!diff.changed) {
    console.log('');
    console.log(color.dim('  No changes — the candidate matches the live manifest.'));
    console.log('');
    return;
  }

  const emit = (line) => console.log(line);
  renderDiffBody(diff, emit);
  console.log('');
  renderDeletionWarning(diff, emit);
  console.log('');
}

// ══ WRITES ════════════════════════════════════════════════════════════════
//
// EVERY manifest write goes through updateFromLiveManifest() below. That is not
// a style preference: apps.manifest.update has no merge semantics (omitting a
// field DELETES it, arrays are REPLACED WHOLESALE, and a partial manifest
// VALIDATES ok=true), so a payload built from anything other than a fresh export
// silently strips whatever it does not mention. The helper exports first, refuses
// to continue if the export failed or carried no manifest, mutates a CLONE of
// that object, and sends the COMPLETE result. There is no other call site for
// apps.manifest.update in this file.

const UPDATE_METHOD = 'apps.manifest.update';

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

// Structural equality for two exported manifests: object key order is ignored,
// array order is NOT (Slack stores and returns arrays as sent).
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (isPlainObject(value)) {
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value === undefined ? null : value);
}

function manifestsEqual(a, b) {
  return canonicalJson(a) === canonicalJson(b);
}

// Walk/create an object path inside an ALREADY-EXPORTED manifest. Used only to
// reach the field a command owns; it never invents a manifest.
function ensureObjectPath(root, keys) {
  let node = root;
  for (const key of keys) {
    if (!isPlainObject(node[key])) node[key] = {};
    node = node[key];
  }
  return node;
}

// Overlay a user-supplied manifest onto the live export: present fields win,
// arrays replace wholesale (matching Slack), and fields the file omits are kept
// from the export. This is what makes `app apply` incapable of deleting anything
// unless --allow-deletions is given.
function deepOverlay(base, patch) {
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (isPlainObject(value) && isPlainObject(base[key])) {
      deepOverlay(base[key], value);
      continue;
    }
    base[key] = isPlainObject(value) || Array.isArray(value) ? deepClone(value) : value;
  }
  return base;
}

function sameDeletion(a, b) {
  return a.pointer === b.pointer && JSON.stringify(a.value) === JSON.stringify(b.value);
}

// parseList extracted to ./argv.js

function validateNames(names, pattern, what) {
  for (const name of names) {
    if (!pattern.test(name)) {
      cli.die(
        'Invalid ' + what + ' "' + name + '".\n' +
          '  Expected lowercase names such as channels:read or team_join, comma-separated.',
        { prefix: PREFIX }
      );
    }
  }
}

// Apply --add/--remove to an array of names, preserving existing order and
// appending additions. Returns the new array plus exactly what changed, so the
// caller can declare its intentional deletions to the safety gate.
function applyAddRemove(current, add, remove) {
  const existing = Array.isArray(current) ? current.slice() : [];
  const removed = remove.filter((name) => existing.includes(name));
  const skippedRemovals = remove.filter((name) => !existing.includes(name));
  const added = add.filter((name) => !existing.includes(name));
  const next = existing.filter((name) => !removed.includes(name)).concat(added);
  return { next: next, added: added, removed: removed, skippedRemovals: skippedRemovals };
}

function reinstallWarning(emit, appId) {
  emit('');
  emit(color.red(color.bold('  REINSTALL REQUIRED (permissions_updated = true)')));
  emit(
    '  Slack reports that this update changed the app\'s permissions. The change is\n' +
      '  live in the app CONFIGURATION but the existing bot token does NOT carry it:\n' +
      '  a scope only reaches the token when the app is REINSTALLED and the token is\n' +
      '  reissued. Until then calls with the old token keep failing on missing_scope.\n' +
      '  Reinstall at api.slack.com/apps/' + appId + '/install-on-team, then replace the\n' +
      '  stored bot token with the newly issued one.'
  );
}

/**
 * The single write path. Export -> modify a clone -> diff -> gate -> update.
 *
 * spec.appId       app id to export and update
 * spec.auth        app client from resolveAppAuth() (config token or session)
 * spec.action      human label, e.g. 'set-scopes'
 * spec.summary     [[label, value], ...] rendered above the diff
 * spec.mutate      (clone(liveManifest)) => next manifest (must return the WHOLE manifest)
 * spec.diffAgainst the object compared with live for the SAFETY diff. Defaults to
 *                  the payload. `app apply` passes the user's FILE here, because
 *                  its payload is the file overlaid on the live export: the
 *                  overlay cannot delete anything, so diffing it would hide
 *                  exactly the omissions the operator has to see.
 * spec.intentional [{pointer, value}] deletions this command means to make, or a
 *                  function returning them (read after mutate has run)
 * spec.rerun       the command line to re-run with --confirm
 */
async function updateFromLiveManifest(spec) {
  const emit = flags.json ? () => {} : (line) => console.log(line);

  // 1. ALWAYS export first. No export, no write — a write built on anything else
  //    would delete every field it failed to mention. exportLiveManifest() dies
  //    unless body.ok is true AND a manifest object came back.
  const live = await exportLiveManifest(spec.appId, spec.auth);

  // 2. Mutate a CLONE of the live manifest, never a fresh object.
  const next = spec.mutate(deepClone(live));
  if (!isPlainObject(next)) {
    cli.die('Internal error: ' + spec.action + ' produced no manifest object.', { prefix: PREFIX });
  }

  // 3. Diff and always show it. The comparison target is what the OPERATOR asked
  //    for, which for `apply` is the file itself rather than the safer overlay.
  const compare = spec.diffAgainst ? spec.diffAgainst : next;
  const diff = diffManifests(live, compare);
  emit('');
  emit('  ' + color.cyan(color.bold('app ' + spec.action + ' — proposed change')));
  emit('    ' + 'App:'.padEnd(14) + ' ' + spec.appId);
  for (const [label, value] of spec.summary || []) {
    emit('    ' + (label + ':').padEnd(14) + ' ' + value);
  }
  if (!diff.changed) {
    emit('');
    emit(color.dim('  No change needed — the live manifest already matches.'));
    emit('');
    if (flags.json) cli.out({ action: spec.action, app_id: spec.appId, changed: false, diff: diff });
    return { updated: false, reason: 'no-change', diff: diff, live: live, next: next };
  }
  renderDiffBody(diff, emit);

  // 4. Deletion gate. Deletions the command declared (a --remove the operator
  //    asked for) are expected; anything else is UNEXPECTED and blocked unless
  //    --allow-deletions is passed on top of --confirm. The three measured
  //    hazards all surface here as deletions.
  const intentional =
    typeof spec.intentional === 'function' ? spec.intentional() : spec.intentional || [];
  const unexpected = diff.deletions.filter(
    (d) => !intentional.some((i) => sameDeletion(i, d))
  );
  const allowDeletions = Boolean(flags['allow-deletions']);
  const blocked = unexpected.length > 0 && !allowDeletions;

  emit('');
  renderDeletionWarning(diff, emit);

  if (blocked) {
    const named = unexpected
      .map((d) => '    - ' + d.pointer + '  ' + formatLeaf(d.value) + (d.entry ? ' (entry)' : ''))
      .join('\n');
    // Hard stop, even with --confirm: the operator asked for one thing and the
    // payload would remove something else.
    cli.die(
      'Refusing to update ' + spec.appId + ': ' + unexpected.length +
        ' unrequested deletion(s).\n' + named + '\n' +
        '  These fields exist on the live app and are absent from the payload, so\n' +
        '  apps.manifest.update would REMOVE them (omission deletes; arrays are\n' +
        '  replaced wholesale). Nothing was changed.\n' +
        '  If every deletion above is intended, re-run with --allow-deletions.',
      { prefix: PREFIX }
    );
  }

  // 5. THE --confirm GATE. The only place apps.manifest.update can be reached is
  //    below this return.
  if (!flags.confirm) {
    emit('');
    emit(color.yellow('  No --confirm: nothing was changed.'));
    emit(color.dim('  Re-run with --confirm to apply: ' + spec.rerun));
    emit('');
    if (flags.json) {
      cli.out({
        action: spec.action,
        app_id: spec.appId,
        changed: true,
        confirmed: false,
        updated: false,
        diff: diff,
      });
    }
    return { updated: false, reason: 'no-confirm', diff: diff, live: live, next: next };
  }

  // 6. Re-export IMMEDIATELY before the update and refuse if the live manifest
  //    changed since step 1. The diff the operator just reviewed (and the
  //    payload built from it) describe the step-1 export; if someone else edited
  //    the app in between, sending `next` would silently revert their change.
  //    The comparison is structural (manifestsEqual), so key order is ignored.
  const recheck = await exportLiveManifest(spec.appId, spec.auth);
  if (!manifestsEqual(live, recheck)) {
    const drift = diffManifests(live, recheck);
    const named = []
      .concat(drift.deletions.map((d) => '    - ' + d.pointer))
      .concat(drift.modifications.map((m) => '    ~ ' + m.pointer))
      .concat(drift.additions.map((a) => '    + ' + a.pointer))
      .join('\n');
    cli.die(
      'Refusing to update ' + spec.appId + ': live manifest changed since the diff was shown.\n' +
        (named ? named + '\n' : '') +
        '  Someone or something changed the app between the export this diff was\n' +
        '  built from and the update. Sending the payload now would revert that\n' +
        '  change. Nothing was changed. Re-run to review a fresh diff.',
      { prefix: PREFIX }
    );
  }

  // 7. Update with the COMPLETE manifest object (a JSON string on the wire).
  const result = await manifestCall(
    UPDATE_METHOD,
    { app_id: spec.appId, manifest: JSON.stringify(next) },
    spec.auth,
    'update the manifest for ' + spec.appId
  );

  // 8. permissions_updated is the ONLY signal that the live bot token is now
  //    stale. Ignoring it is how "I added the scope but it still 403s" happens.
  const permissionsUpdated = result.permissions_updated === true;
  emit('');
  emit('  ' + color.green('\u2713') + ' Updated ' + spec.appId + ' (' + spec.action + ')');
  emit('    ' + 'Deleted:'.padEnd(14) + ' ' + String(diff.deletions.length));
  emit('    ' + 'Modified:'.padEnd(14) + ' ' + String(diff.modifications.length));
  emit('    ' + 'Added:'.padEnd(14) + ' ' + String(diff.additions.length));
  if (permissionsUpdated) {
    reinstallWarning(emit, spec.appId);
  } else {
    emit(color.dim('    permissions_updated = false — no reinstall needed.'));
  }
  emit('');

  if (flags.json) {
    cli.out({
      action: spec.action,
      app_id: spec.appId,
      changed: true,
      confirmed: true,
      updated: true,
      permissions_updated: permissionsUpdated,
      reinstall_required: permissionsUpdated,
      diff: diff,
    });
  }

  return {
    updated: true,
    permissionsUpdated: permissionsUpdated,
    diff: diff,
    live: live,
    next: next,
    result: result,
  };
}

// ── Command: app set-scopes ───────────────────────────────────────────────────

const SCOPE_PATTERN = /^[a-z0-9_.:-]+$/;
const EVENT_PATTERN = /^[a-z0-9_.]+$/;

async function cmdAppSetScopes() {
  const appId = requireAppId('set-scopes');
  const add = parseList(flags.add, 'add');
  const remove = parseList(flags.remove, 'remove');
  if (add.length === 0 && remove.length === 0) {
    cli.die(
      'Nothing to do. Pass --add=<scope,...> and/or --remove=<scope,...>.\n' +
        '  Usage: slack-ext app set-scopes <app_id> [--add=a,b] [--remove=c] [--confirm]',
      { prefix: PREFIX }
    );
  }
  validateNames(add, SCOPE_PATTERN, 'scope');
  validateNames(remove, SCOPE_PATTERN, 'scope');

  const auth = await resolveAppAuth();
  let change = null;

  return updateFromLiveManifest({
    appId: appId,
    auth: auth,
    action: 'set-scopes',
    summary: [
      ['Add', add.length ? add.join(', ') : color.dim('(none)')],
      ['Remove', remove.length ? remove.join(', ') : color.dim('(none)')],
      ['Field', '/oauth_config/scopes/bot'],
    ],
    // Touches oauth_config.scopes.bot and nothing else.
    mutate: (manifest) => {
      const scopes = ensureObjectPath(manifest, ['oauth_config', 'scopes']);
      change = applyAddRemove(scopes.bot, add, remove);
      scopes.bot = change.next;
      return manifest;
    },
    // The removals this command was ASKED for are expected deletions; read after
    // mutate() has run, which is why this is a function and not an array.
    intentional: () =>
      (change ? change.removed : []).map((scope) => ({
        pointer: '/oauth_config/scopes/bot',
        value: scope,
        entry: true,
      })),
    rerun:
      'slack-ext app set-scopes ' + appId +
      (add.length ? ' --add=' + add.join(',') : '') +
      (remove.length ? ' --remove=' + remove.join(',') : '') + ' --confirm',
  });
}

// ── Command: app set-events ───────────────────────────────────────────────────

async function cmdAppSetEvents() {
  const appId = requireAppId('set-events');
  const add = parseList(flags.add, 'add');
  const remove = parseList(flags.remove, 'remove');
  if (add.length === 0 && remove.length === 0) {
    cli.die(
      'Nothing to do. Pass --add=<event,...> and/or --remove=<event,...>.\n' +
        '  Usage: slack-ext app set-events <app_id> [--add=a,b] [--remove=c] [--confirm]',
      { prefix: PREFIX }
    );
  }
  validateNames(add, EVENT_PATTERN, 'event');
  validateNames(remove, EVENT_PATTERN, 'event');

  const auth = await resolveAppAuth();
  let change = null;

  return updateFromLiveManifest({
    appId: appId,
    auth: auth,
    action: 'set-events',
    summary: [
      ['Add', add.length ? add.join(', ') : color.dim('(none)')],
      ['Remove', remove.length ? remove.join(', ') : color.dim('(none)')],
      ['Field', '/settings/event_subscriptions/bot_events'],
    ],
    // Touches settings.event_subscriptions.bot_events and nothing else — in
    // particular it must never touch oauth_config.scopes.
    mutate: (manifest) => {
      const events = ensureObjectPath(manifest, ['settings', 'event_subscriptions']);
      change = applyAddRemove(events.bot_events, add, remove);
      events.bot_events = change.next;
      return manifest;
    },
    intentional: () =>
      (change ? change.removed : []).map((event) => ({
        pointer: '/settings/event_subscriptions/bot_events',
        value: event,
        entry: true,
      })),
    rerun:
      'slack-ext app set-events ' + appId +
      (add.length ? ' --add=' + add.join(',') : '') +
      (remove.length ? ' --remove=' + remove.join(',') : '') + ' --confirm',
  });
}

// ── Command: app set-request-url ─────────────────────────────────────────────

async function cmdAppSetRequestUrl() {
  const appId = requireAppId('set-request-url');
  const url = words[3];
  if (!url) {
    cli.die(
      'Usage: slack-ext app set-request-url <app_id> <https url> [--confirm]',
      { prefix: PREFIX }
    );
  }
  if (!/^https:\/\/[^\s]+$/.test(url)) {
    cli.die(
      'Invalid request URL "' + url + '". Slack requires an https:// URL.',
      { prefix: PREFIX }
    );
  }

  const auth = await resolveAppAuth();

  return updateFromLiveManifest({
    appId: appId,
    auth: auth,
    action: 'set-request-url',
    summary: [
      ['URL', url],
      ['Field', '/settings/event_subscriptions/request_url'],
    ],
    // Slack VERIFIES this URL at save time: it posts a url_verification
    // challenge and the update is rejected unless the endpoint echoes the
    // challenge value back. The endpoint must be live BEFORE this runs.
    mutate: (manifest) => {
      const events = ensureObjectPath(manifest, ['settings', 'event_subscriptions']);
      events.request_url = url;
      return manifest;
    },
    intentional: [],
    rerun: 'slack-ext app set-request-url ' + appId + ' ' + url + ' --confirm',
  });
}

// ── Command: app apply ───────────────────────────────────────────────────────

async function cmdAppApply() {
  const appId = requireAppId('apply');
  const candidate = await readManifestFile('app apply');
  const auth = await resolveAppAuth();
  const allowDeletions = Boolean(flags['allow-deletions']);

  return updateFromLiveManifest({
    appId: appId,
    auth: auth,
    action: 'apply',
    summary: [
      ['Manifest', String(flags.manifest)],
      ['Mode', allowDeletions ? 'full replace (--allow-deletions)' : 'overlay on live export'],
    ],
    // The file is OVERLAID on the live export, so a field the file omits is kept
    // rather than deleted. With --allow-deletions the file is taken as the
    // complete manifest, which is what actually performs the deletions the diff
    // reported. Either way the payload starts from a fresh export, and the diff
    // is computed live-vs-FILE (diffAgainst below) so the operator sees every
    // omission even though the overlay would not act on it.
    mutate: (manifest) =>
      allowDeletions ? deepClone(candidate) : deepOverlay(manifest, candidate),
    diffAgainst: candidate,
    intentional: [],
    rerun:
      'slack-ext app apply ' + appId + ' --manifest=' + String(flags.manifest) +
      (allowDeletions ? ' --allow-deletions' : '') + ' --confirm',
  });
}

// ── Command: app token-rotate ────────────────────────────────────────────────
//
// tooling.tokens.rotate authenticates BY ARGUMENT, not by header: measured
// 2026-09-18, refresh_token=<bogus> returns invalid_refresh_token, token=<bogus>
// returns invalid_auth, and no params returns invalid_arguments ("missing
// required field: refresh_token"). An Authorization header sent alongside a bogus
// refresh_token was suspected to take precedence, but that did NOT reproduce on
// re-probe (see the note above the manifest client). No header is sent because
// none is needed, not because one is known to break the call.
// WITHOUT one.

const REFRESH_TOKEN_ENV = 'SLACK_APP_REFRESH_TOKEN';
const REFRESH_TOKEN_CONFIG_KEY = 'appRefreshToken';

function maskToken(value) {
  const s = String(value || '');
  if (s.length <= 12) return '(' + s.length + ' chars)';
  return s.slice(0, 10) + '...' + s.slice(-4) + ' (' + s.length + ' chars)';
}

// token-rotate is CONFIG-TOKEN ONLY on purpose: it rotates the app configuration
// token pair, and the browser session is not that credential. --session is
// therefore refused outright rather than silently ignored, and the rotate never
// falls back to the tab (it authenticates by refresh_token argument alone).
async function cmdAppTokenRotate() {
  if (flags.session) {
    cli.die(
      'app token-rotate is config-token only: it rotates the app configuration\n' +
        '  token pair (tooling.tokens.rotate with a refresh token). The browser session\n' +
        '  (xoxc) is a different credential and is never rotated or used here.\n' +
        '  Re-run without --session.',
      { prefix: PREFIX }
    );
  }
  let refresh =
    typeof flags['refresh-token'] === 'string' && flags['refresh-token']
      ? flags['refresh-token']
      : '';
  let source = refresh ? '--refresh-token' : '';
  if (!refresh && process.env && process.env[REFRESH_TOKEN_ENV]) {
    refresh = process.env[REFRESH_TOKEN_ENV];
    source = '$' + REFRESH_TOKEN_ENV;
  }
  if (!refresh) {
    const cfg = (await skill.config()) || {};
    if (cfg[REFRESH_TOKEN_CONFIG_KEY]) {
      refresh = cfg[REFRESH_TOKEN_CONFIG_KEY];
      source = 'skill config ' + REFRESH_TOKEN_CONFIG_KEY;
    }
  }
  if (!refresh) {
    cli.die(
      'No refresh token. Pass --refresh-token=<tok>, export ' + REFRESH_TOKEN_ENV + ',\n' +
        '  or store one in the skill config as "' + REFRESH_TOKEN_CONFIG_KEY + '".\n' +
        '  The refresh token is issued next to the app configuration token at\n' +
        '  api.slack.com/apps -> "Your App Configuration Tokens".\n' +
        '  There is no browser-session fallback for token-rotate: it is config-token\n' +
        '  only, because it rotates that credential.',
      { prefix: PREFIX }
    );
  }

  // Rotation is ONE-SHOT AND DESTRUCTIVE: a successful rotate INVALIDATES the
  // refresh token that was just used. Never rotate speculatively — only on this
  // explicit command (or in response to a 401) — which is why --confirm is
  // required even though nothing about the app itself changes.
  if (!flags.confirm) {
    section('Would rotate app configuration token (no --confirm, nothing done)');
    kv('Refresh', maskToken(refresh));
    kv('Source', source);
    kv('Via', 'tooling.tokens.rotate');
    console.log('');
    console.log(
      color.yellow('  A rotate INVALIDATES the refresh token it consumes.') + '\n' +
        '  The new pair is written to the skill config BEFORE anything else happens\n' +
        '  with it; if that write fails the new pair is printed so it is not lost.\n' +
        '  Only a human can mint a replacement (api.slack.com/apps), so do not run\n' +
        '  this unless the current token actually needs replacing.'
    );
    console.log(color.dim('  Re-run with --confirm to rotate.'));
    console.log('');
    return { rotated: false };
  }

  // No bearer header here (see the note above): the refresh token IS the credential.
  const data = await manifestApi('tooling.tokens.rotate', { refresh_token: refresh }, refreshTokenClient);
  if (!data.ok) {
    if (data.error === 'invalid_refresh_token') {
      cli.die(
        'Slack rejected the refresh token (invalid_refresh_token).\n' +
          '  A refresh token is single-use: if it was already rotated, the pair from\n' +
          '  that rotation is the current one. If it is lost, mint a new token by hand\n' +
          '  at api.slack.com/apps -> "Your App Configuration Tokens".',
        { prefix: PREFIX }
      );
    }
    dieOnManifestError('tooling.tokens.rotate', data, 'rotate the app configuration token');
  }
  if (!data.token || !data.refresh_token) {
    cli.die(
      'tooling.tokens.rotate returned ok without a token pair — refusing to discard\n' +
        '  the old credential. Raw response keys: ' + Object.keys(data).join(', '),
      { prefix: PREFIX }
    );
  }

  // PERSIST FIRST, BEFORE ANY OTHER USE OF THE NEW PAIR. The rotate above has
  // already invalidated the old refresh token, so from this moment the ONLY copy
  // of a usable credential is in `data`. If this process dies before the write
  // lands, the credential is gone permanently and only a human can mint another.
  // That is why persistence happens here and not after the summary, and why a
  // failed write falls back to printing the pair.
  let persisted = false;
  let persistError = '';
  try {
    await skill.config({
      [APP_TOKEN_CONFIG_KEY]: data.token,
      [REFRESH_TOKEN_CONFIG_KEY]: data.refresh_token,
    });
    persisted = true;
  } catch (e) {
    if (e && e.name === 'NodeExitError') throw e;
    persistError = (e && e.message) || String(e);
  }

  if (!persisted) {
    // Last resort. Printing a secret is normally forbidden (it lands in the
    // transcript), but the old refresh token is ALREADY dead: losing this pair
    // means a human has to mint a replacement by hand. Surfacing beats swallowing.
    console.log('');
    console.log(color.red('  COULD NOT PERSIST THE NEW TOKEN PAIR: ' + persistError));
    console.log(color.red('  Store these NOW — the previous refresh token is already invalid:'));
    console.log('    ' + APP_TOKEN_CONFIG_KEY + ' = ' + data.token);
    console.log('    ' + REFRESH_TOKEN_CONFIG_KEY + ' = ' + data.refresh_token);
    console.log('');
  }

  section('Rotated app configuration token');
  kv('Access', maskToken(data.token));
  kv('Refresh', maskToken(data.refresh_token));
  kv('Stored', persisted ? 'skill config' : color.red('NOT STORED — see above'));
  if (data.exp) kv('Expires', String(data.exp) + ' (unix)');
  if (data.team_id) kv('Team', String(data.team_id));
  console.log('');
  console.log(color.dim('  The previous refresh token is now invalid — it cannot be reused.'));
  console.log('');

  if (flags.json) {
    // Never the token values: this output lands in the agent transcript.
    cli.out({
      rotated: true,
      persisted: persisted,
      access_token: maskToken(data.token),
      refresh_token: maskToken(data.refresh_token),
      exp: data.exp,
      team_id: data.team_id,
    });
  }

  return { rotated: true, persisted: persisted };
}

// ── app group dispatch ──────────────────────────────────────────────────────

async function cmdApp() {
  const sub = words[1] || '';
  if (sub === 'export') return cmdAppExport();
  if (sub === 'show') return cmdAppShow();
  if (sub === 'validate') return cmdAppValidate();
  if (sub === 'diff') return cmdAppDiff();
  if (sub === 'set-scopes') return cmdAppSetScopes();
  if (sub === 'set-events') return cmdAppSetEvents();
  if (sub === 'set-request-url') return cmdAppSetRequestUrl();
  if (sub === 'apply') return cmdAppApply();
  if (sub === 'token-rotate') return cmdAppTokenRotate();
  cli.die(
    'Unknown app subcommand: ' + (sub || '(none)') + '\n' +
      '  Read-only: export, show, validate, diff\n' +
      '  Writes (need --confirm): set-scopes, set-events, set-request-url, apply,\n' +
      '  token-rotate\n' +
      '  apps.manifest.create and apps.manifest.delete are deliberately never wired\n' +
      '  up (deleting a Slack app is unrecoverable).',
    { prefix: PREFIX }
  );
}

// ── Dispatch ──────────────────────────────────────────────────────────────────

async function main() {
  const cmd = words[0] || '';

  if (flags.help || flags.h || !cmd || cmd === 'help') {
    cli.help(HELP);
  }

  if (cmd === 'status') return cmdStatus();
  if (cmd === 'set-single') return cmdSetSingle();
  if (cmd === 'set-multi') return cmdSetMulti();
  if (cmd === 'set-member') return cmdSetMember();
  if (cmd === 'add-channel') return cmdAddChannel();
  if (cmd === 'remove-channel') return cmdRemoveChannel();
  if (cmd === 'app') return cmdApp();

  // ── Enterprise Grid commands ──
  if (cmd === 'eg-status') return cmdEgStatus();
  if (cmd === 'eg-set-restricted') return cmdEgSetRestricted();
  if (cmd === 'eg-set-regular') return cmdEgSetRegular();
  if (cmd === 'eg-deactivate') return cmdEgDeactivate();
  if (cmd === 'eg-forget') return cmdEgForget();
  if (cmd === 'eg-bulk-guest') return cmdEgBulkGuest();
  if (cmd === 'eg-set-ultra-restricted') return cmdEgSetUltraRestricted();

  // ── Channel management ──
  if (cmd === 'channel-search') return cmdChannelSearch();
  if (cmd === 'channel-to-public') return cmdChannelToPublic();
  if (cmd === 'channel-to-private') return cmdChannelToPrivate();
  if (cmd === 'channel-archive') return cmdChannelArchive();
  if (cmd === 'channel-unarchive') return cmdChannelUnarchive();

  // ── Slack Connect approvals ──
  if (cmd === 'approvals') return cmdApprovals();
  if (cmd === 'connect-revoke') return cmdConnectRevoke();
  if (cmd === 'guest-invite') return cmdGuestInvite();
  if (cmd === 'connect-status') return cmdConnectStatus();
  if (cmd === 'connect-invite') return cmdConnectInvite();
  if (cmd === 'connect-permissions') return cmdConnectPermissions();

  // ── App governance ──
  if (cmd === 'admin-app') return cmdAdminApp();

  cli.die(
    'Unknown command: ' + cmd + '\n  Run \'slack-ext --help\' for usage.',
    { prefix: PREFIX }
  );
}


// ══ Enterprise Grid admin commands (`slack-ext eg-*`, `channel-*`, etc.) ══════
//
// These commands use the enterprise.users.admin.* API namespace, which operates
// at the org level (org ID E06V3987PMY) rather than the workspace level.
//
// KEY DIFFERENCES FROM users.admin.* COMMANDS ABOVE:
//   • These take only a `user` param (no `team_id`) because they operate at
//     the Enterprise Grid org level.
//   • The token used is the ORG-LEVEL xoxc token from localStorage key
//     `teams['E06V3987PMY']`, not the workspace-level `teams['T0385CHDU9E']`.
//   • API methods: enterprise.users.admin.{setRestricted,setRegular,setStatus}
//     and users.admin.profileDeidentify (org-wide GDPR forget).
//   • Verified live 2026-09-22: bogus-user probe returns user_not_found (not
//     unknown_method) for all methods, confirming the endpoints are real.
//
// AUDIT ATTRIBUTION — CRITICAL:
//   Every call is attributed IN THE SLACK AUDIT LOG to the HUMAN whose xoxc
//   session token is in use. These are NOT bot operations. The sibling project
//   adobe-rnd/slack-automation performs writes as a bot. The bot identity
//   WOULD appear in Enterprise Audit Logs (auditlogs:read), but
//   admin.audit.* returns unknown_method — so currently there is no working
//   API call that distinguishes this script's actions from a human click. Operators must understand this before use.

const {
  buildEgSetRestrictedParams,
  buildEgSetRegularParams,
  buildEgSetStatusParams,
  buildDeidentifyParams,
  buildEgSetUltraRestrictedParams,
  buildConvertChannelParams,
  CHANNEL_SEARCH_PAGE_MAX,
  slackErrorDetail,
  searchChannels,
  buildApprovalsListParams,
  buildAppApproveRestrictParams,
  buildAppClearResolutionParams,
  buildAppPermissionsParams,
  buildAppListParams,
  resolveAppOrRequestId,
  isValidPermissionType,
  summarizeChannel,
  summarizeApproval,
  classifyUser,
  collectPages,
  buildGuestInviteParams,
  summarizeInviteResults,
  buildRevokeSharedInviteParams,
  findApprovalPaged,
  summarizeApprovalDetail,
  VALID_SEARCH_CHANNEL_TYPES,
  VALID_CHANNEL_SORT_FIELDS,
  runChannelArchiveFlow,
  checkChannelArchiveArgs,
  checkConnectArgs,
  runConnectInviteFlow,
  runConnectPermissionsFlow,
  readConnectStatus,
} = require('./slack-ext-grid.js');

// The Enterprise Grid org ID. Used as the "workspace" key when looking up the
// org-level xoxc token from localStorage (teams['E06V3987PMY'].token).
const ORG_ID = 'E06V3987PMY';

// ── Helper: resolve enterprise workspace / org ─────────────────────────────────
//
// Enterprise commands default to --org=E06V3987PMY but accept --org=<other> for
// other grids. For mutations, requiring an explicit --org prevents silent
// collateral damage to a different org.

async function resolveOrg(forMutation) {
  const orgId = flags.org || ORG_ID;
  if (!/^E[A-Z0-9]+$/.test(orgId)) {
    cli.die(
      'Invalid org ID "' + orgId + '". Expected E-prefixed alphanumeric (e.g. E06V3987PMY).',
      { prefix: PREFIX }
    );
  }
  if (forMutation && flags.org && flags.org !== ORG_ID) {
    // Explicitly-set non-default org for a mutation — fine, but warn.
    console.error(color.yellow('  Warning: operating on org ' + flags.org + ' (not the default E06V3987PMY).'));
  }
  return orgId;
}

// ── Command: eg-status ────────────────────────────────────────────────────────
//
// Reads and displays the enterprise-level user state for one user.

async function cmdEgStatus() {
  const userId = words[1];
  if (!userId) {
    cli.die('Usage: slack-ext eg-status <user_id>', { prefix: PREFIX });
  }
  const orgId = await resolveOrg(false);
  const data = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
  if (!data.ok) {
    if (data.error === 'user_not_found') cli.die('User not found: ' + userId, { prefix: PREFIX });
    cli.die('users.info failed: ' + data.error, { prefix: PREFIX });
  }
  const user = data.user;
  const uType = classifyUser(user);
  section('Enterprise user: ' + userId);
  kv('Name', (user.real_name || user.name || '(none)') + ' (' + user.id + ')');
  kv('Handle', '@' + (user.name || '?'));
  kv('Type', uType);
  const eu = user.enterprise_user;
  if (eu) {
    kv('Org', eu.enterprise_name + ' (' + eu.enterprise_id + ')');
    kv('Workspaces', eu.teams ? eu.teams.join(', ') : '(none)');
  }
  console.log('');
  console.log(color.dim('  Read-only; no --confirm required.'));
  console.log('');
  if (flags.json) cli.out({ user });
}

// ── Command: eg-set-restricted (multi-channel guest) ─────────────────────────

async function cmdEgSetRestricted() {
  const userId = words[1];
  if (!userId) cli.die('Usage: slack-ext eg-set-restricted <user_id> [--confirm]', { prefix: PREFIX });
  const orgId = await resolveOrg(true);

  const data = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
  if (!data.ok) {
    if (data.error === 'user_not_found') cli.die('User not found: ' + userId, { prefix: PREFIX });
    cli.die('users.info failed: ' + data.error, { prefix: PREFIX });
  }
  const user = data.user;
  if (user.is_bot) cli.die('Cannot change account type of a bot user.', { prefix: PREFIX });
  if (user.is_restricted && !user.is_ultra_restricted) {
    section('No change needed');
    kv('User', (user.real_name || user.name) + ' (' + userId + ')');
    kv('Current type', 'multi-channel guest (already)');
    console.log('');
    return;
  }

  const params = buildEgSetRestrictedParams(userId);

  section(flags.confirm ? 'Making multi-channel guest (org-level)' : 'Dry run — would make multi-channel guest (org-level)');
  kv('User', (user.real_name || user.name) + ' (' + userId + ')');
  kv('Current type', classifyUser(user));
  kv('Method', 'enterprise.users.admin.setRestricted');
  kv('Org', orgId);
  console.log('');
  console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const result = await slackApi('enterprise.users.admin.setRestricted', params, orgId, { fatal: false });
  if (!result.ok) {
    cli.die('enterprise.users.admin.setRestricted failed: ' + result.error, { prefix: PREFIX });
  }

  // Read back to confirm — ok:true alone is not evidence.
  const verify = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
  const newType = verify.ok ? classifyUser(verify.user) : '(read-back failed: ' + verify.error + ')';
  section('Done');
  kv('User', (user.real_name || user.name) + ' (' + userId + ')');
  kv('New type', newType);
  kv('Expected', 'multi-channel guest');
  kv('Match', newType === 'multi-channel guest' ? color.green('yes') : color.red('NO — verify manually'));
  console.log('');
}

// ── Command: eg-set-regular (full member) ─────────────────────────────────────

async function cmdEgSetRegular() {
  const userId = words[1];
  if (!userId) cli.die('Usage: slack-ext eg-set-regular <user_id> [--confirm]', { prefix: PREFIX });
  const orgId = await resolveOrg(true);

  const data = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
  if (!data.ok) {
    if (data.error === 'user_not_found') cli.die('User not found: ' + userId, { prefix: PREFIX });
    cli.die('users.info failed: ' + data.error, { prefix: PREFIX });
  }
  const user = data.user;
  if (user.is_bot) cli.die('Cannot change account type of a bot user.', { prefix: PREFIX });
  if (!user.is_restricted && !user.is_ultra_restricted && !user.deleted) {
    section('No change needed');
    kv('User', (user.real_name || user.name) + ' (' + userId + ')');
    kv('Current type', 'regular member (already)');
    console.log('');
    return;
  }

  const params = buildEgSetRegularParams(userId);

  section(flags.confirm ? 'Promoting to full member (org-level)' : 'Dry run — would promote to full member (org-level)');
  kv('User', (user.real_name || user.name) + ' (' + userId + ')');
  kv('Current type', classifyUser(user));
  kv('Method', 'enterprise.users.admin.setRegular');
  kv('Org', orgId);
  console.log('');
  console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const result = await slackApi('enterprise.users.admin.setRegular', params, orgId, { fatal: false });
  if (!result.ok) {
    cli.die('enterprise.users.admin.setRegular failed: ' + result.error, { prefix: PREFIX });
  }

  const verify = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
  const newType = verify.ok ? classifyUser(verify.user) : '(read-back failed: ' + verify.error + ')';
  section('Done');
  kv('User', (user.real_name || user.name) + ' (' + userId + ')');
  kv('New type', newType);
  kv('Match', newType === 'regular' ? color.green('yes') : color.red('NO — verify manually'));
  console.log('');
}

// ── Command: eg-deactivate ────────────────────────────────────────────────────
//
// Deactivates a user via enterprise.users.admin.setStatus with status='delete'.
// 'delete' is the observed wire value; it means DEACTIVATE (reversible).
// The reactivating status value is NOT KNOWN — do not guess it.

async function cmdEgDeactivate() {
  const userId = words[1];
  if (!userId) cli.die('Usage: slack-ext eg-deactivate <user_id> [--confirm]', { prefix: PREFIX });
  const orgId = await resolveOrg(true);

  const data = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
  if (!data.ok) {
    if (data.error === 'user_not_found') cli.die('User not found: ' + userId, { prefix: PREFIX });
    cli.die('users.info failed: ' + data.error, { prefix: PREFIX });
  }
  const user = data.user;
  if (user.is_bot) cli.die('Cannot deactivate a bot user via this command.', { prefix: PREFIX });
  if (user.deleted) {
    section('No change needed');
    kv('User', (user.real_name || user.name) + ' (' + userId + ')');
    kv('Status', 'already deactivated');
    console.log('');
    return;
  }

  // status='delete' = DEACTIVATE. Reversible. 'delete' does NOT mean permanent delete.
  const params = buildEgSetStatusParams(userId, 'delete');

  section(flags.confirm ? 'Deactivating user (org-level)' : 'Dry run — would deactivate (org-level)');
  kv('User', (user.real_name || user.name) + ' (' + userId + ')');
  kv('Current type', classifyUser(user));
  kv('Method', 'enterprise.users.admin.setStatus');
  kv('status param', '"delete" (= deactivate, NOT permanent; reversible)');
  kv('Org', orgId);
  console.log('');
  console.log(color.yellow('  NOTE: status=delete means DEACTIVATE. The account is recoverable.'));
  console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const result = await slackApi('enterprise.users.admin.setStatus', params, orgId, { fatal: false });
  if (!result.ok) {
    cli.die('enterprise.users.admin.setStatus failed: ' + result.error, { prefix: PREFIX });
  }

  const verify = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
  const newType = verify.ok ? classifyUser(verify.user) : '(read-back failed: ' + verify.error + ')';
  section('Done');
  kv('User', (user.real_name || user.name) + ' (' + userId + ')');
  kv('New type', newType);
  kv('Match', newType === 'deactivated' ? color.green('yes') : color.red('NO — verify manually'));
  console.log('');
}

// ── Command: eg-forget (GDPR, IRREVERSIBLE) ────────────────────────────────────
//
// DESIGN DECISION: this command must NEVER be a flag on eg-deactivate and must
// NEVER run inside an unattended bulk loop. It is its own command with an
// explicit named-user confirmation at runtime.
//
// users.admin.profileDeidentify effect (PERMANENT, CANNOT BE UNDONE):
//   real_name → "Deactivated User"
//   handle    → "deactivateduser<N>"
//   guest flags cleared
//   The user's messages remain but lose author attribution.

async function cmdEgForget() {
  const userId = words[1];
  if (!userId) cli.die('Usage: slack-ext eg-forget <user_id> [--confirm]', { prefix: PREFIX });
  const orgId = await resolveOrg(true);

  const data = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
  if (!data.ok) {
    if (data.error === 'user_not_found') cli.die('User not found: ' + userId, { prefix: PREFIX });
    cli.die('users.info failed: ' + data.error, { prefix: PREFIX });
  }
  const user = data.user;
  const displayName = (user.real_name || user.name || userId);
  const handle = user.name || userId;

  section('GDPR FORGET — IRREVERSIBLE');
  kv('User', displayName + ' (' + userId + ')');
  kv('Handle', '@' + handle);
  kv('Method', 'users.admin.profileDeidentify');
  console.log('');
  console.log(color.red('  !! IRREVERSIBLE !! This permanently scrubs the user\'s identity.'));
  console.log(color.red('  real_name → "Deactivated User", handle → deactivateduser<N>'));
  console.log(color.red('  Guest flags are cleared. Messages lose author attribution.'));
  console.log(color.red('  CANNOT BE UNDONE. There is no undo, no support ticket that restores it.'));
  console.log('');
  console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log(color.yellow('  No --confirm; nothing changed.'));
    console.log(color.yellow('  To proceed, re-run with --confirm. This confirms you have verified'));
    console.log(color.yellow('  the user ID above is the correct account and you accept it is permanent.'));
    console.log('');
    return;
  }

  // Extra safety: print the target name and ID in the final confirmation so
  // there is no ambiguity about what will be forgotten.
  console.log(color.red('  Proceeding. Target: ' + displayName + ' (' + userId + ')'));
  console.log('');

  const params = buildDeidentifyParams(userId);
  const result = await slackApi('users.admin.profileDeidentify', params, orgId, { fatal: false });
  if (!result.ok) {
    cli.die('users.admin.profileDeidentify failed: ' + result.error, { prefix: PREFIX });
  }

  // Read back to confirm — what we expect is real_name = 'Deactivated User'.
  const verify = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
  section('Forgot user (PERMANENT)');
  if (verify.ok) {
    kv('ID', userId);
    kv('Real name now', verify.user.real_name || '(empty)');
    kv('Handle now', '@' + (verify.user.name || '?'));
  } else {
    kv('ID', userId);
    kv('Read-back', 'failed: ' + verify.error);
  }
  console.log('');
}

// ── Command: eg-bulk-guest ─────────────────────────────────────────────────────
//
// Convert a list of full members to multi-channel guests via
// enterprise.users.admin.setRestricted. The primary motivating use case: convert
// 14 vendor accounts that are currently full members.
//
// Input: user IDs as positional args, or --file=<path> (one ID per line, # comments).
// Each user is read back via users.info after the call to confirm the change.
// ok:true alone is not treated as evidence.

async function cmdEgBulkGuest() {
  const orgId = await resolveOrg(true);

  // Collect user IDs from positional args and/or --file.
  let userIds = words.slice(1).filter(Boolean);
  if (flags.file) {
    const filePath = flags.file === true ? null : flags.file;
    if (!filePath) cli.die('--file requires a file path: --file=<path>', { prefix: PREFIX });
    let raw;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch (e) {
      cli.die('Cannot read file ' + filePath + ': ' + (e.message || e), { prefix: PREFIX });
    }
    const lines = raw.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#'));
    for (const line of lines) {
      const parts = line.split(/\s+/);
      if (/^U[A-Z0-9]+$/i.test(parts[0])) userIds.push(parts[0]);
    }
  }

  // Deduplicate
  userIds = [...new Set(userIds)];

  if (userIds.length === 0) {
    cli.die(
      'No user IDs provided. Pass them as arguments or use --file=<path>.\n' +
        '  Example: slack-ext eg-bulk-guest U12345 U67890 --confirm\n' +
        '  Example: slack-ext eg-bulk-guest --file=vendors.txt --confirm',
      { prefix: PREFIX }
    );
  }

  section(flags.confirm ? 'Bulk guest conversion (' + userIds.length + ' users)' : 'Dry run — bulk guest conversion (' + userIds.length + ' users)');
  console.log('  Method: enterprise.users.admin.setRestricted');
  console.log('  Org:    ' + orgId);
  console.log('');
  console.log(color.dim('  xoxc session calls: indistinguishable from direct human actions in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log('  Users that WOULD be converted:');
    for (const uid of userIds) console.log('    ' + uid);
    console.log('');
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const results = [];
  for (const userId of userIds) {
    // Look up current state
    const info = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
    if (!info.ok) {
      results.push({ userId, status: 'error', detail: 'users.info: ' + info.error });
      continue;
    }
    const user = info.user;
    const displayName = (user.real_name || user.name || userId);

    // Skip bots
    if (user.is_bot) {
      results.push({ userId, status: 'skipped', detail: 'bot user — skipped' });
      continue;
    }
    // Already a multi-channel guest
    if (user.is_restricted && !user.is_ultra_restricted) {
      results.push({ userId, status: 'no-op', detail: displayName + ' already multi-channel guest' });
      continue;
    }

    const params = buildEgSetRestrictedParams(userId);
    const result = await slackApi('enterprise.users.admin.setRestricted', params, orgId, { fatal: false });
    if (!result.ok) {
      results.push({ userId, status: 'error', detail: 'setRestricted: ' + result.error });
      continue;
    }

    // Read back to confirm
    const verify = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
    if (!verify.ok) {
      results.push({ userId, status: 'ok-unconfirmed', detail: displayName + ' — read-back failed: ' + verify.error });
      continue;
    }
    const newType = classifyUser(verify.user);
    const confirmed = newType === 'multi-channel guest';
    results.push({
      userId,
      status: confirmed ? 'ok' : 'mismatch',
      detail: displayName + ' → ' + newType + (confirmed ? '' : ' (expected multi-channel guest)'),
    });
  }

  // Summary table
  section('Results (' + results.length + ' users)');
  for (const r of results) {
    const badge =
      r.status === 'ok' ? color.green('  ok       ') :
      r.status === 'no-op' ? color.dim('  no-op    ') :
      r.status === 'skipped' ? color.dim('  skipped  ') :
      r.status === 'ok-unconfirmed' ? color.yellow('  unconfirmed') :
      color.red('  ERROR    ');
    console.log(badge + ' ' + r.userId + '  ' + r.detail);
  }
  console.log('');
  const errors = results.filter(r => r.status === 'error' || r.status === 'mismatch');
  if (errors.length > 0) {
    console.log(color.red('  ' + errors.length + ' user(s) had errors or mismatches — review above.'));
  } else {
    console.log(color.green('  All users processed without errors.'));
  }
  console.log('');

  if (flags.json) cli.out({ results });
}

// ── Command: eg-set-ultra-restricted (UNVERIFIED) ─────────────────────────────
//
// ** UNVERIFIED endpoint. The method enterprise.users.admin.setUltraRestricted
// is real (probe 2026-09-22 returned user_not_found, not unknown_method) but
// ok:true was NEVER OBSERVED from a live admin UI session. The parameter
// shape (just `user`, no `channel`) is a best-effort inference. Do NOT use
// this command in production until it has been verified against a live account
// and the channel restriction behaviour confirmed. **

async function cmdEgSetUltraRestricted() {
  const userId = words[1];
  if (!userId) cli.die('Usage: slack-ext eg-set-ultra-restricted <user_id> [--confirm]', { prefix: PREFIX });
  const orgId = await resolveOrg(true);

  console.log('');
  console.log(color.yellow('  WARNING: enterprise.users.admin.setUltraRestricted is UNVERIFIED.'));
  console.log(color.yellow('  The endpoint is real but ok:true was never observed from the UI.'));
  console.log(color.yellow('  Behaviour and parameter shape are unconfirmed. Do not use in production.'));
  console.log('');

  const data = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
  if (!data.ok) {
    if (data.error === 'user_not_found') cli.die('User not found: ' + userId, { prefix: PREFIX });
    cli.die('users.info failed: ' + data.error, { prefix: PREFIX });
  }
  const user = data.user;
  if (user.is_bot) cli.die('Cannot change account type of a bot user.', { prefix: PREFIX });

  const params = buildEgSetUltraRestrictedParams(userId);

  section(flags.confirm ? 'Making single-channel guest, org-level (UNVERIFIED)' : 'Dry run — would make single-channel guest, org-level (UNVERIFIED)');
  kv('User', (user.real_name || user.name) + ' (' + userId + ')');
  kv('Current type', classifyUser(user));
  kv('Method', 'enterprise.users.admin.setUltraRestricted (UNVERIFIED)');
  kv('Org', orgId);
  console.log('');
  console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log(color.yellow('  No --confirm; nothing changed.'));
    console.log('');
    return;
  }

  const result = await slackApi('enterprise.users.admin.setUltraRestricted', params, orgId, { fatal: false });
  if (!result.ok) {
    cli.die('enterprise.users.admin.setUltraRestricted failed: ' + result.error + '\n  (This endpoint is unverified — the error may indicate wrong parameter shape.)', { prefix: PREFIX });
  }

  const verify = await slackApi('users.info', { user: userId }, orgId, { fatal: false });
  const newType = verify.ok ? classifyUser(verify.user) : '(read-back failed: ' + verify.error + ')';
  section('Done (UNVERIFIED endpoint)');
  kv('User', (user.real_name || user.name) + ' (' + userId + ')');
  kv('New type', newType);
  kv('Expected', 'single-channel guest');
  kv('Match', newType === 'single-channel guest' ? color.green('yes') : color.red('NO — verify manually (endpoint unverified)'));
  console.log('');
}

// ══ Channel management ════════════════════════════════════════════════════════

// ── Command: channel-search ────────────────────────────────────────────────────
//
// Enumerates channels via admin.conversations.search and optionally filters
// locally. IMPORTANT: the channel_ids filter parameter is SILENTLY IGNORED by
// Slack — never pass it; always filter locally. See measured defect in
// slack-ext-grid.js wire facts.

async function cmdChannelSearch() {
  const orgId = await resolveOrg(false);
  const query = flags.query || flags.q || words[1] || '';
  // Page size. Slack accepts 2..20 only (limit=50 answered invalid_arguments,
  // "must be less than 20 [json-pointer:/limit]"); the builder clamps.
  const requestedLimit = parseInt(flags.limit || String(CHANNEL_SEARCH_PAGE_MAX), 10) || CHANNEL_SEARCH_PAGE_MAX;
  const max = parseInt(flags.max || '0', 10) || 0;
  const serverQuery = !!flags['server-query'];
  // search_channel_types controls which channels are included:
  //   exclude_archived (default) | all | private | private_exclude | archived
  // This is a significant filter: 'all' returns ~2072, 'exclude_archived' ~1515.
  const channelTypes = flags['search-channel-types'] || flags.types || 'exclude_archived';
  const sort = flags.sort || 'name';
  const sortDir = flags['sort-dir'] || 'asc';

  if (!VALID_SEARCH_CHANNEL_TYPES.has(channelTypes)) {
    cli.die(
      'Invalid --search-channel-types value: ' + channelTypes + '\n' +
        '  Valid values: ' + [...VALID_SEARCH_CHANNEL_TYPES].join(', '),
      { prefix: PREFIX }
    );
  }
  if (!VALID_CHANNEL_SORT_FIELDS.has(sort)) {
    cli.die(
      'Invalid --sort value: ' + sort + '\n' +
        '  Valid values: ' + [...VALID_CHANNEL_SORT_FIELDS].join(', ') + '\n' +
        '  Note: last_activity_ts returns invalid_sort (verified live).',
      { prefix: PREFIX }
    );
  }
  const limit = Math.min(CHANNEL_SEARCH_PAGE_MAX, Math.max(2, requestedLimit));

  section('Channel search');
  if (query) kv('Query', query);
  kv('Org', orgId);
  kv('Types', channelTypes);
  kv('Sort', sort + ' ' + sortDir);
  kv('Page limit', String(limit) + (limit !== requestedLimit ? ' (clamped from ' + requestedLimit + '; Slack accepts 2..20)' : ''));
  if (max) kv('Max results', String(max));
  console.log('');
  console.log(color.dim('  NOTE: channel_ids filter is silently ignored by Slack — filtering locally.'));
  if (query && serverQuery) {
    console.log(color.dim('  NOTE: --server-query: Slack matches word prefixes only, infix matches are missed.'));
  }
  console.log('');

  // One retry for a transient transport failure; Slack errors are not retried.
  const call = async (method, params) => {
    let data = await slackApi(method, params, orgId, { fatal: false });
    for (let i = 0; i < 2 && data && (data.error === 'xhr_error' || data.error === 'ratelimited'); i += 1) {
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
      data = await slackApi(method, params, orgId, { fatal: false });
    }
    return data;
  };
  const onPage = (p) => {
    if (p.pages % 10 === 0) {
      console.error(color.dim('  ... ' + p.fetched + (p.totalCount !== null ? '/' + p.totalCount : '') + ' channels scanned, ' + p.matches + ' matching'));
    }
  };
  const res = await searchChannels(call, {
    query, limit, types: channelTypes, sort, sortDir, serverQuery, max, onPage,
  });
  if (res.error) {
    cli.die(
      'admin.conversations.search failed: ' + res.error +
        (res.pages ? ' (after ' + res.pages + ' page(s), ' + res.fetched + ' channels scanned)' : ''),
      { prefix: PREFIX }
    );
  }
  const filtered = res.matches;

  kv('Scanned', String(res.fetched) + (res.totalCount !== null ? ' of ' + res.totalCount : '') +
    (res.complete ? '' : '+') + ' across ' + res.pages + ' page(s)' +
    (res.complete ? '' : max && filtered.length >= max ? ' (stopped early: --max reached)' : ' (stopped at the page cap)'));
  kv('Matching', String(filtered.length));
  console.log('');

  if (filtered.length === 0) {
    console.log('  (no channels matched)');
    console.log('');
    if (flags.json) cli.out({ channels: [], total: 0, scanned: res.fetched, complete: res.complete });
    return;
  }

  // Table output
  const cols = [
    { h: 'ID',       w: 12 },
    { h: 'Name',     w: 32 },
    { h: 'Members',  w: 8 },
    { h: 'Private',  w: 8 },
    { h: 'Archived', w: 9 },
  ];
  const header = cols.map(c => c.h.padEnd(c.w)).join('  ');
  console.log('  ' + color.bold(header));
  console.log('  ' + '\u2500'.repeat(header.length));
  for (const ch of filtered.slice(0, max || filtered.length)) {
    const row = [
      (ch.id || '').padEnd(cols[0].w),
      (ch.name || '').slice(0, cols[1].w - 1).padEnd(cols[1].w),
      String(ch.member_count || 0).padEnd(cols[2].w),
      (ch.is_private ? 'yes' : 'no').padEnd(cols[3].w),
      (ch.is_archived ? 'yes' : 'no').padEnd(cols[4].w),
    ].join('  ');
    console.log('  ' + row);
  }
  console.log('');

  if (flags.json) {
    cli.out({ channels: filtered.map(summarizeChannel), total: filtered.length, scanned: res.fetched, complete: res.complete });
  }
}

// ── Command: channel-to-public ────────────────────────────────────────────────

async function cmdChannelToPublic() {
  const channelId = words[1];
  if (!channelId) cli.die('Usage: slack-ext channel-to-public <channel_id> [--confirm]', { prefix: PREFIX });
  const orgId = await resolveOrg(true);

  section(flags.confirm ? 'Converting to public' : 'Dry run — would convert to public');
  kv('Channel', channelId);
  kv('Method', 'admin.conversations.convertToPublic');
  kv('Org', orgId);
  console.log('');
  console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const params = buildConvertChannelParams(channelId);
  const result = await slackApi('admin.conversations.convertToPublic', params, orgId, { fatal: false });
  if (!result.ok) {
    cli.die('admin.conversations.convertToPublic failed: ' + result.error, { prefix: PREFIX });
  }
  section('Done');
  kv('Channel', channelId);
  kv('Visibility', 'public');
  console.log('');
}

// ── Command: channel-to-private ───────────────────────────────────────────────
//
// PRIVATE CHANNEL INVISIBILITY WARNING:
// After converting to private, conversations.info returns channel_not_found for
// non-members, conversations.genericInfo returns ok:true with an EMPTY array,
// and the edge cache returns the id under failed_ids. This is expected behaviour
// for a private channel, NOT a sign of an error — but it looks exactly like a
// deleted channel to any caller that does not know to check failed_ids.

async function cmdChannelToPrivate() {
  const channelId = words[1];
  if (!channelId) cli.die('Usage: slack-ext channel-to-private <channel_id> [--confirm]', { prefix: PREFIX });
  const orgId = await resolveOrg(true);

  section(flags.confirm ? 'Converting to private' : 'Dry run — would convert to private');
  kv('Channel', channelId);
  kv('Method', 'admin.conversations.convertToPrivate');
  kv('Org', orgId);
  console.log('');
  console.log(color.yellow('  IMPORTANT: after converting, conversations.info returns channel_not_found'));
  console.log(color.yellow('  for any non-member of the private channel. This is expected, not an error.'));
  console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const params = buildConvertChannelParams(channelId);
  const result = await slackApi('admin.conversations.convertToPrivate', params, orgId, { fatal: false });
  if (!result.ok) {
    cli.die('admin.conversations.convertToPrivate failed: ' + result.error, { prefix: PREFIX });
  }
  section('Done');
  kv('Channel', channelId);
  kv('Visibility', 'private');
  console.log('');
  console.log(color.dim('  Note: conversations.info will now return channel_not_found for non-members.'));
  console.log(color.dim('  Use admin.conversations.search to confirm the channel still exists.'));
  console.log('');
}

// ── Commands: channel-archive / channel-unarchive ─────────────────────────────
//
// The flow lives in slack-ext-grid.js (runChannelArchiveFlow) with call/sleep/
// now injected; this wrapper wires it to the org token and renders the result.
//
// Unlike channel-to-public/-private, the dry run READS the channel and prints
// its current state; --confirm re-reads it immediately before the write and
// refuses with a named reason if a guard no longer holds; and the write is read
// back (with retries, because the search index lags a write by several seconds).
//
// id -> state: admin.conversations.search with query=<channel id> and
// search_channel_types=all, matched on id locally (measured: finds the channel,
// private non-member and archived included). conversations.info cannot be the
// read: it answers channel_not_found for a private channel the admin is not in.

function describeSharing(st) {
  if (st.host === 'sharing-unknown') {
    if (st.sharing_conflicts && st.sharing_conflicts.length) {
      return 'UNKNOWN (flags say not shared, but the row reports ' + st.sharing_conflicts.join('; ') + ')';
    }
    return 'UNKNOWN (Slack did not report is_ext_shared / is_pending_ext_shared as booleans)';
  }
  if (st.host === 'not-shared') return st.is_org_shared ? 'org-shared (internal), not ext-shared' : 'not ext-shared';
  const pending = st.is_pending_ext_shared && !st.is_ext_shared ? 'ext-share PENDING' : 'ext-shared';
  const orgs = st.external_team_ids === null ? null : st.external_team_ids.length;
  const ext = orgs === null ? 'unknown number of external orgs' : orgs + ' external org' + (orgs === 1 ? '' : 's');
  if (st.host === 'us') return pending + ', hosted by this org (' + st.conversation_host_id + '), ' + ext;
  if (st.host === 'other') return pending + ', hosted by ANOTHER org (' + st.conversation_host_id + ')';
  return pending + ', host unknown';
}

function renderChannelState(st) {
  kv('Channel', '#' + (st.name || '?') + ' (' + st.id + ')');
  kv('Visibility', st.is_private ? 'private' : 'public');
  kv('Archived', st.is_archived === null ? 'unknown' : st.is_archived ? 'yes' : 'no');
  kv(
    'Members',
    st.member_count === null
      ? 'unknown (Slack reported ' + JSON.stringify(st.member_count_raw) + ')'
      : String(st.member_count)
  );
  kv('External', st.external_user_count === null ? 'unknown' : String(st.external_user_count) + ' users');
  kv('Shared', describeSharing(st));
  kv(
    'Last activity',
    st.last_activity_date === null
      ? 'unknown (last_activity_ts=' + JSON.stringify(st.last_activity_ts) + ')'
      : st.last_activity_date + ' (' + st.idle_days + ' days idle)'
  );
}

async function cmdChannelArchiveOrUnarchive(action) {
  const cmd = 'channel-' + action;
  const json = flags.json === true;
  const channelId = words[1] || null;
  const usage =
    action === 'archive'
      ? 'Usage: slack-ext channel-archive <channel_id> [--confirm] [--max-members=N] [--min-idle-days=N] [--allow-shared] [--json]'
      : 'Usage: slack-ext channel-unarchive <channel_id> [--confirm] [--json]';

  // --json: stdout carries exactly ONE JSON document on every path, and no
  // human text. Human output goes through say(); errors still reach stderr via
  // cli.die, which never writes to stdout.
  let emitted = false;
  const emit = (obj) => {
    if (json && !emitted) {
      emitted = true;
      cli.out(Object.assign({ notice: CHANNEL_ATTRIBUTION }, obj));
    }
  };
  const say = (line) => {
    if (!json) console.log(line === undefined ? '' : line);
  };
  const fail = (status, message, extra, exitCode) => {
    const code = exitCode || 1;
    emit(
      Object.assign(
        { action, channel_id: channelId, mode: flags.confirm === true ? 'confirm' : 'dry-run' },
        extra || {},
        { status, error: message, exitCode: code }
      )
    );
    cli.die(message, { prefix: PREFIX, exitCode: code });
  };

  try {
    // 1. Arguments, before ANY Slack call (dry run and --confirm alike).
    //    Unknown or misspelled flags and bad guard values fail closed.
    const args = checkChannelArchiveArgs(action, flags, words);
    if (!args.ok) {
      const first = args.errors[0];
      fail(first.code, args.errors.map((e) => e.message).join('; ') + '\n' + usage, {
        errors: args.errors,
      });
    }
    if (!channelId) fail('usage', usage);
    if (!/^[CG][A-Z0-9]{6,}$/.test(channelId)) {
      fail('usage', 'Invalid channel id "' + channelId + '". Expected e.g. C04633RSEDU.\n' + usage);
    }
    // resolveOrg and findSlackTab would cli.die from inside, which cannot
    // carry a JSON document; check both here first.
    if (flags.org !== undefined && (typeof flags.org !== 'string' || !/^E[A-Z0-9]+$/.test(flags.org))) {
      fail('invalid-value', 'invalid-value: --org needs an E-prefixed org id (e.g. E06V3987PMY)');
    }
    const tab =
      (await browser.findTab({ domain: SLACK_DOMAIN, urlMatch: /\/client\/[A-Z0-9]+/ })) ||
      (await browser.findTab({ domain: SLACK_DOMAIN }));
    if (!tab) fail('no-slack-tab', 'No Slack tab found. Open app.slack.com in your browser and try again.');
    const orgId = await resolveOrg(true);
    const maxMembers = args.maxMembers;
    const minIdleDays = args.minIdleDays;

    const result = await runChannelArchiveFlow({
      action,
      channelId,
      orgId,
      confirm: flags.confirm === true,
      maxMembers,
      minIdleDays,
      allowShared: flags['allow-shared'] === true,
      call: (method, params) => slackApi(method, params, orgId, { fatal: false }),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
    });

    const verb = action === 'archive' ? 'archive' : 'unarchive';
    if (!json) {
      section(result.mode === 'dry-run' ? 'Dry run: ' + cmd + ' (current state)' : cmd + ' (state re-read just before the write)');
      if (result.state) renderChannelState(result.state);
      else kv('Channel', channelId + ' (not found)');
      kv('Org', orgId);
      kv('Method', result.method);
    }
    say('');
    say(color.dim('  ' + CHANNEL_ATTRIBUTION));
    say('');

    if (result.status === 'read-error') fail('read-error', result.error, result);

    const d = result.decision;
    if (result.mode === 'dry-run') {
      if (d.outcome === 'noop') {
        say(color.green('  ' + d.reason + ': nothing to do. --confirm would make no call.'));
      } else if (d.outcome === 'refuse') {
        say(color.red('  --confirm would REFUSE: ' + d.reason + ' (' + d.detail + ')'));
      } else {
        say(
          '  --confirm would: re-read this channel, re-apply the guards, call ' + result.method +
            ' (channel_id=' + channelId + '), then read it back.'
        );
        if (result.impact && result.state.host === 'us') say(color.red('  WARNING: ' + result.impact.text));
        if (action === 'unarchive') {
          say(color.dim('  If this was a Slack Connect channel, archiving disconnected its external orgs;'));
          say(color.dim('  unarchiving is not expected to reconnect them (a new invitation is needed).'));
        }
      }
      const guards = [];
      if (maxMembers !== null) guards.push('--max-members=' + maxMembers);
      if (minIdleDays !== null) guards.push('--min-idle-days=' + minIdleDays);
      if (flags['allow-shared'] === true) guards.push('--allow-shared');
      if (guards.length) say(color.dim('  Guards: ' + guards.join(' ')));
      say(color.yellow('  No --confirm; nothing changed.'));
      say(color.dim('  State can change before you confirm; --confirm re-reads it first.'));
      say('');
      emit(result);
      return;
    }

    if (d.outcome === 'noop') {
      say(color.green('  ' + d.reason + ': nothing to do. No call made.'));
      say('');
      emit(result);
      return;
    }
    if (d.outcome === 'refuse') {
      fail('refused', 'refused: ' + d.reason + ' (' + d.detail + '). Nothing changed.', result);
    }
    if (result.status === 'error') {
      fail('error', result.method + ' failed: ' + result.write.error, result);
    }

    if (result.impact && result.state.host === 'us') {
      say(color.red('  --allow-shared given. ' + result.impact.text));
      say('');
    }
    if (!json) {
      section(result.status);
      kv('Channel', '#' + (result.state.name || '?') + ' (' + channelId + ')');
      kv('Write', result.method + ' -> ok');
      kv('Read-back', (result.readback.confirmed ? 'confirmed' : 'NOT confirmed') + ' after ' + result.readback.attempts + ' attempt(s)');
      if (result.readback.state) {
        kv('Archived now', result.readback.state.is_archived ? 'yes' : 'no');
        if (result.impact && result.state.host === 'us') kv('Shared now', describeSharing(result.readback.state));
      }
    }
    say('');
    if (!result.readback.confirmed) {
      fail(
        result.status,
        verb + ' call answered ok:true but the search index did not show the new state after ' +
          result.readback.attempts + ' attempts. Check again with: slack-ext ' + cmd + ' ' + channelId,
        result,
        3
      );
    }
    emit(result);
  } catch (err) {
    // Last resort: a failure not anticipated above still yields one JSON
    // document in --json mode before the error propagates.
    if (json && !emitted) {
      emit({
        action,
        channel_id: channelId,
        status: 'error',
        error:
          err && err.name === 'NodeExitError'
            ? 'exited before a result was produced; see stderr'
            : String((err && err.message) || err),
        exitCode: (err && (err.exitCode || err.code)) || 1,
      });
    }
    throw err;
  }
}

async function cmdChannelArchive() {
  return cmdChannelArchiveOrUnarchive('archive');
}

async function cmdChannelUnarchive() {
  return cmdChannelArchiveOrUnarchive('unarchive');
}

// ══ Slack Connect approvals ════════════════════════════════════════════════════

// ── Command: approvals ─────────────────────────────────────────────────────────

async function cmdApprovals() {
  const sub = words[1] || '';
  if (sub === 'show') return cmdApprovalsShow();
  if (sub) {
    cli.die(
      'Unknown approvals subcommand: ' + sub + '\n  Usage: slack-ext approvals [--detail] | approvals show <invite_id>',
      { prefix: PREFIX }
    );
  }
  const orgId = await resolveOrg(false);
  const limit = parseInt(flags.limit || '25', 10) || 25;
  const query = flags.query || flags.q || '';
  const showAll = flags.all;
  // --detail --json: stdout is the JSON document only.
  const detailJson = !!(flags.detail && flags.json);

  if (!detailJson) {
    section('Slack Connect shared approvals');
    kv('Org', orgId);
    if (query) kv('Query', query);
    console.log('');
  }

  // Collect pages
  const collected = await collectPages(
    async (cursor) => {
      const params = buildApprovalsListParams(limit, query, cursor);
      return slackApi('conversations.sharedApprovals.list', params, orgId, { fatal: false });
    },
    'approvals',
    showAll ? 0 : (flags.max ? parseInt(flags.max, 10) : 200)
  );

  if (collected.error) {
    cli.die('conversations.sharedApprovals.list failed: ' + collected.error, { prefix: PREFIX });
  }

  // --detail: inviter, invitee + their org, and BOTH sides' approval state.
  if (flags.detail) {
    const details = collected.items.map(summarizeApprovalDetail);
    if (detailJson) {
      cli.out({ approvals: details, total: collected.total_fetched });
      return;
    }
    kv('Total fetched', String(collected.total_fetched));
    if (details.length === 0) console.log('\n  (no approvals found)');
    for (const d of details) printApprovalDetail(d);
    console.log('');
    return;
  }

  kv('Total fetched', String(collected.total_fetched));
  console.log('');

  if (collected.items.length === 0) {
    console.log('  (no approvals found)');
    console.log('');
    return;
  }

  // Table
  const cols = [
    { h: 'ID',          w: 14 },
    { h: 'Partner org', w: 26 },
    { h: 'Channel',     w: 22 },
    { h: 'Status',      w: 12 },
    { h: 'Expires',     w: 12 },
  ];
  const header = cols.map(c => c.h.padEnd(c.w)).join('  ');
  console.log('  ' + color.bold(header));
  console.log('  ' + '\u2500'.repeat(header.length));
  for (const a of collected.items) {
    const s = summarizeApproval(a);
    const expiry = s.expires ? new Date(s.expires * 1000).toISOString().slice(0, 10) : '-';
    const row = [
      (s.id || '').padEnd(cols[0].w),
      (s.partner_org || '').slice(0, cols[1].w - 1).padEnd(cols[1].w),
      (s.channel || '').slice(0, cols[2].w - 1).padEnd(cols[2].w),
      (s.status || '').padEnd(cols[3].w),
      expiry.padEnd(cols[4].w),
    ].join('  ');
    console.log('  ' + row);
  }
  console.log('');

  if (flags.json) cli.out({ approvals: collected.items.map(summarizeApproval), total: collected.total_fetched });
}

// ── Approval detail rendering ──────────────────────────────────────────────────

function fmtTs(ts) {
  const n = Number(ts) || 0;
  if (!n) return '-';
  return new Date(n * 1000).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
}

function nameId(name, id) {
  if (name && id) return name + ' (' + id + ')';
  return name || id || '-';
}

function printApprovalDetail(d) {
  console.log('');
  console.log('  ' + color.cyan(color.bold(d.id || '(no id)')) + '  ' + color.dim('status:' + (d.status || '?')));
  kv('Channel', nameId(d.channel.name ? '#' + d.channel.name : null, d.channel.id));
  kv('Inviter', nameId(d.inviter.real_name, d.inviter.id));
  kv('Invitee', nameId(d.invitee.real_name, d.invitee.id) + (d.invitee.email ? ' <' + d.invitee.email + '>' : ''));
  const t = d.connecting_team;
  kv('Invitee org', nameId(t.name, t.id || d.invitee.team_id) + (t.domain ? ' ' + color.dim(t.domain) : ''));
  kv('Sponsorship', t.requires_sponsorship === null ? 'unknown' : t.requires_sponsorship ? 'required' : 'not required');
  kv('Our side', d.home_approved ? color.green('approved ' + fmtTs(d.home_approved)) : color.yellow('NOT approved'));
  kv('Other org', d.away_approved ? color.green('approved ' + fmtTs(d.away_approved)) : color.yellow('NOT approved'));
  kv('Approved by', d.approving_user_id || '-');
  kv('Waiting on', d.waiting_on);
  kv('Connection', d.connection_status || '-');
  kv('Created', fmtTs(d.created));
  kv('Expires', fmtTs(d.expires));
  if (t.requires_sponsorship && !d.away_approved) {
    console.log(color.dim('    The other org requires sponsorship and has not approved; such invites can'));
    console.log(color.dim('    stall with no notice. A single-channel guest (guest-invite) is an alternative.'));
  }
}

// Find one approval row by invite id. Dies on a list error.
async function lookupApproval(orgId, inviteId) {
  const limit = parseInt(flags.limit || '25', 10) || 25;
  const query = flags.query || flags.q || '';
  const found = await findApprovalPaged(
    (cursor) =>
      slackApi(
        'conversations.sharedApprovals.list',
        buildApprovalsListParams(limit, query, cursor),
        orgId,
        { fatal: false }
      ),
    inviteId
  );
  if (found.error) {
    cli.die('conversations.sharedApprovals.list failed: ' + found.error, { prefix: PREFIX });
  }
  return found;
}

function checkInviteId(inviteId, usage) {
  if (!inviteId) cli.die(usage, { prefix: PREFIX });
  if (!/^I[A-Z0-9]+$/.test(inviteId)) {
    cli.die('Invalid invite ID "' + inviteId + '". Expected I-prefixed alphanumeric (e.g. I0EXAMPLE01).', { prefix: PREFIX });
  }
}

function checkChannelFlag(usage) {
  const channelId = flags.channel;
  if (!channelId || channelId === true) cli.die(usage, { prefix: PREFIX });
  if (!/^[CG][A-Z0-9]+$/.test(channelId)) {
    cli.die('Invalid channel ID "' + channelId + '". Expected exactly one channel ID (e.g. C0EXAMPLE01).', { prefix: PREFIX });
  }
  return channelId;
}

// ── Command: approvals show ────────────────────────────────────────────────────

async function cmdApprovalsShow() {
  const inviteId = words[2];
  checkInviteId(inviteId, 'Usage: slack-ext approvals show <invite_id> [--query=<q>]');
  const orgId = await resolveOrg(false);
  const found = await lookupApproval(orgId, inviteId);
  if (!found.row) {
    cli.die('Invite ' + inviteId + ' not found in conversations.sharedApprovals.list (' + found.scanned + ' rows scanned).', { prefix: PREFIX });
  }
  const d = summarizeApprovalDetail(found.row);
  if (flags.json) {
    cli.out({ approval: d });
    return;
  }
  section('Slack Connect invite');
  kv('Org', orgId);
  printApprovalDetail(d);
  console.log('');
  console.log(color.dim('  Read-only; no --confirm required.'));
  console.log('');
}

// ── Command: connect-revoke ────────────────────────────────────────────────────
//
// conversations.revokeSharedInvite (invite_id, channel). ORG token only; the
// workspace-scoped admin token answers team_is_restricted and changes nothing.
// ok:true is not proof: the row is re-read and its status reported
// (measured 2026-09-29: status becomes "expired", date_expire ~ now).

async function cmdConnectRevoke() {
  const usage = 'Usage: slack-ext connect-revoke <invite_id> --channel=<channel_id> [--confirm]';
  const inviteId = words[1];
  checkInviteId(inviteId, usage);
  const channelId = checkChannelFlag(usage);
  const orgId = await resolveOrg(true);

  const before = await lookupApproval(orgId, inviteId);
  if (!before.row) {
    cli.die(
      'Invite ' + inviteId + ' not found in conversations.sharedApprovals.list (' + before.scanned + ' rows scanned). Nothing to revoke.',
      { prefix: PREFIX }
    );
  }
  const d = summarizeApprovalDetail(before.row);
  if (d.channel.id && d.channel.id !== channelId) {
    cli.die(
      'Invite ' + inviteId + ' is for channel ' + d.channel.id + ', not ' + channelId + '. Refusing; check --channel.',
      { prefix: PREFIX }
    );
  }
  const params = buildRevokeSharedInviteParams(inviteId, channelId);

  if (d.status === 'expired') {
    if (flags.json) {
      cli.out({ action: 'revoke', status: 'nothing-to-do', approval: d });
      return;
    }
    section('No change needed');
    printApprovalDetail(d);
    console.log('');
    console.log('  Invite is already expired; nothing to revoke.');
    console.log('');
    return;
  }

  if (!flags.confirm) {
    if (flags.json) {
      cli.out({ action: 'revoke', dry_run: true, method: 'conversations.revokeSharedInvite', org: orgId, params, approval: d });
      return;
    }
    section('Dry run — would revoke Slack Connect invite');
    kv('Method', 'conversations.revokeSharedInvite');
    kv('Org', orgId);
    printApprovalDetail(d);
    console.log('');
    console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
    console.log('');
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const result = await slackApi('conversations.revokeSharedInvite', params, orgId, { fatal: false });
  if (!result.ok) {
    if (result.error === 'team_is_restricted') {
      cli.die(
        'conversations.revokeSharedInvite failed: team_is_restricted. Nothing was revoked.\n' +
          '  The token in use is workspace-scoped. Revoking needs the ORG-level token\n' +
          '  (localConfig_v2.teams[<E id>] on app.slack.com), selected with --org=<E id>.\n' +
          '  The token on <workspace>.slack.com/admin is the one that returns this error.',
        { prefix: PREFIX }
      );
    }
    cli.die('conversations.revokeSharedInvite failed: ' + result.error, { prefix: PREFIX });
  }

  // Re-read: ok:true alone is not evidence.
  const after = await lookupApproval(orgId, inviteId);
  const a = after.row ? summarizeApprovalDetail(after.row) : null;
  const confirmed = !!a && a.status === 'expired';
  if (flags.json) {
    cli.out({ action: 'revoke', result, before: d, after: a, confirmed });
  } else {
    section(confirmed ? 'Done' : 'Revoke sent, NOT confirmed');
    kv('Invite', inviteId);
    kv('Status before', d.status || '-');
    kv('Status now', a ? a.status || '-' : '(row not found on re-read)');
    kv('Expires now', a ? fmtTs(a.expires) : '-');
    kv('Match', confirmed ? color.green('yes') : color.red('NO — verify manually'));
    console.log('');
  }
  if (!confirmed) {
    cli.die(
      'revokeSharedInvite answered ok:true but the re-read shows ' +
        (a ? 'status ' + (a.status || '(none)') : 'no row') + ', expected expired. Verify manually.',
      { prefix: PREFIX, exitCode: 3 }
    );
  }
}

// ── Command: guest-invite ──────────────────────────────────────────────────────
//
// users.admin.inviteBulk as a single-channel guest (ultra_restricted), the only
// type tested (2026-09-29). team_id is the WORKSPACE id; the call uses the ORG
// token. Per-invite ok is checked: the top-level ok can be true while an
// invite failed.

async function cmdGuestInvite() {
  const usage = 'Usage: slack-ext --ws=<TEAM_ID> guest-invite <email> --channel=<channel_id> [--confirm]';
  const email = words[1];
  if (!email) cli.die(usage, { prefix: PREFIX });
  if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email)) {
    cli.die('Invalid email "' + email + '". Pass exactly one address.', { prefix: PREFIX });
  }
  const channelId = checkChannelFlag(usage);
  const teamId = await resolveWorkspace(true);
  if (!/^T[A-Z0-9]+$/.test(teamId)) {
    cli.die(
      '--ws must be the WORKSPACE ID (T…) the guest joins, not ' + teamId + '.\n' +
        '  users.admin.inviteBulk requires team_id=<workspace> on Enterprise Grid.',
      { prefix: PREFIX }
    );
  }
  const orgId = await resolveOrg(true);
  const params = buildGuestInviteParams(email, channelId, teamId);

  if (!flags.confirm) {
    if (flags.json) {
      cli.out({ action: 'guest-invite', dry_run: true, method: 'users.admin.inviteBulk', org: orgId, params });
      return;
    }
    section('Dry run — would invite a single-channel guest');
    kv('Email', email);
    kv('Workspace', teamId);
    kv('Channel', channelId);
    kv('Guest type', 'single-channel (ultra_restricted)');
    kv('Method', 'users.admin.inviteBulk');
    kv('Org', orgId);
    console.log('');
    console.log('  With --confirm, Slack emails the invitation to ' + email + ' immediately.');
    console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
    console.log('');
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const result = await slackApi('users.admin.inviteBulk', params, orgId, { fatal: false });
  if (!result.ok) {
    cli.die('users.admin.inviteBulk failed: ' + result.error, { prefix: PREFIX });
  }
  const s = summarizeInviteResults(result, [email]);
  if (flags.json) {
    cli.out({ action: 'guest-invite', result, summary: s });
  } else {
    section(s.ok ? 'Done' : 'Invite FAILED');
    for (const r of s.invites) {
      kv('Email', r.email || '-');
      kv('Result', r.ok ? color.green('invited') : color.red('FAILED: ' + r.error));
      if (r.invite_id) kv('Invite ID', r.invite_id);
      kv('Expires', fmtTs(r.expires));
      console.log('');
    }
  }
  if (!s.ok) {
    cli.die(
      s.failed + ' of ' + s.invites.length + ' invite(s) failed (top-level ok:true does not mean each invite succeeded).',
      { prefix: PREFIX }
    );
  }
}

// ══ Slack Connect channel invites and permissions ═════════════════════════════
//
// connect-invite (conversations.inviteShared), connect-permissions
// (conversations.externalInvitePermissions.set) and the read-only
// connect-status (conversations.info + team.info). The flows live in
// slack-ext-grid.js with call/sleep injected; these wrappers wire them to the
// WORKSPACE token (--ws=T…, the token both writes were measured with) and
// render the result. --json: stdout is exactly one JSON document on every path.

function connectOutput(json) {
  let emitted = false;
  const emit = (obj) => {
    if (json && !emitted) {
      emitted = true;
      cli.out(Object.assign({ notice: CHANNEL_ATTRIBUTION }, obj));
    }
  };
  const say = (line) => {
    if (!json) console.log(line === undefined ? '' : line);
  };
  const fail = (base, status, message, extra, exitCode) => {
    const code = exitCode || 1;
    emit(Object.assign({}, base, extra || {}, { status, error: message, exitCode: code }));
    cli.die(message, { prefix: PREFIX, exitCode: code });
  };
  return { emit, say, fail, emitted: () => emitted };
}

function fmtIds(ids, names, notShared) {
  if (ids === null || ids === undefined) {
    // Measured: a channel that was never shared has no connected_team_ids at
    // all. Still shown as not reported, never as an empty list.
    return notShared ? 'none (not shared; Slack omits the list)' : 'unknown (not reported by Slack)';
  }
  if (!ids.length) return 'none';
  return ids
    .map((t) => {
      const n = names && names[t] && names[t].name;
      return n ? n + ' (' + t + ')' : t;
    })
    .join(', ');
}

function fmtBool(v) {
  return v === null || v === undefined ? 'unknown' : v ? 'yes' : 'no';
}

function renderConnectState(st, names) {
  kv('Channel', '#' + (st.name || '?') + ' (' + st.id + ')');
  kv('Archived', fmtBool(st.is_archived));
  kv('Private', fmtBool(st.is_private));
  kv('ext_shared', fmtBool(st.is_ext_shared));
  kv('pending_ext', fmtBool(st.is_pending_ext_shared));
  const hostName = st.conversation_host_id && names && names[st.conversation_host_id];
  const hostLabel = st.conversation_host_id
    ? (hostName && hostName.name ? hostName.name + ' (' + st.conversation_host_id + ')' : st.conversation_host_id)
    : '-';
  const hostWord = {
    'not-shared': 'not shared',
    us: 'this org',
    other: 'ANOTHER org',
    unknown: 'unknown',
    'sharing-unknown': 'unknown (sharing flags missing)',
  }[st.host];
  kv('Host', st.conversation_host_id ? hostLabel + ' — ' + hostWord : hostWord);
  const ns = st.host === 'not-shared';
  kv('Post+Invite', fmtIds(st.post_and_invite_team_ids, names, ns));
  kv('Post-only', fmtIds(st.post_only_team_ids, names, ns));
  kv('Pending', fmtIds(st.pending_external_team_ids, names, ns));
}

// Shared prelude: arguments (before any call), the Slack tab, the workspace.
async function connectPrelude(command, out, base, usage, needWs) {
  const args = checkConnectArgs(command, flags, words);
  if (!args.ok) {
    out.fail(base, args.errors[0].code, args.errors.map((e) => e.message).join('; ') + '\n' + usage, {
      errors: args.errors,
    });
  }
  if (flags.org !== undefined && (typeof flags.org !== 'string' || !/^E[A-Z0-9]+$/.test(flags.org))) {
    out.fail(base, 'invalid-value', 'invalid-value: --org needs an E-prefixed org id (e.g. E06V3987PMY)');
  }
  const ws = flags.ws || flags.workspace;
  if (needWs && (typeof ws !== 'string' || !/^T[A-Z0-9]+$/.test(ws))) {
    out.fail(
      base,
      'usage',
      '--ws=<T…> is required and must be the WORKSPACE id (e.g. T0385CHDU9E), not ' +
        (ws === undefined ? 'missing' : JSON.stringify(ws)) + '.\n' + usage
    );
  }
  if (!needWs && ws !== undefined && (typeof ws !== 'string' || !/^T[A-Z0-9]+$/.test(ws))) {
    out.fail(
      base,
      'invalid-value',
      'invalid-value: --ws "' + ws + '" (expected a T… WORKSPACE id; an E… org id would select the org token)'
    );
  }
  const tab =
    (await browser.findTab({ domain: SLACK_DOMAIN, urlMatch: /\/client\/[A-Z0-9]+/ })) ||
    (await browser.findTab({ domain: SLACK_DOMAIN }));
  if (!tab) out.fail(base, 'no-slack-tab', 'No Slack tab found. Open app.slack.com in your browser and try again.');
  _cachedTab = _cachedTab || tab;
  _cachedTabUrl = _cachedTabUrl || tab.url;
  // Every connect-* call uses the WORKSPACE token. An auto-detected id is
  // held to the same rule: an enterprise-scoped /client/E… tab must not
  // silently select the org token.
  const workspaceId = ws || getWorkspaceFromTabUrl();
  if (!workspaceId) out.fail(base, 'usage', 'Could not determine the workspace. Pass --ws=<T…>.\n' + usage);
  if (!/^T[A-Z0-9]+$/.test(workspaceId)) {
    out.fail(
      base,
      'usage',
      'The Slack tab is on ' + workspaceId + ', not a T… workspace. Pass --ws=<T…> explicitly.\n' + usage
    );
  }
  const orgId = flags.org || ORG_ID;
  const call = (method, params) => slackApi(method, params, workspaceId, { fatal: false });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return { args, workspaceId, orgId, call, sleep };
}

function connectCatch(json, out, base, err) {
  if (json && !out.emitted()) {
    out.emit(
      Object.assign({}, base, {
        status: 'error',
        error:
          err && err.name === 'NodeExitError'
            ? 'exited before a result was produced; see stderr'
            : String((err && err.message) || err),
        exitCode: (err && (err.exitCode || err.code)) || 1,
      })
    );
  }
  throw err;
}

// ── Command: connect-status ────────────────────────────────────────────────────

async function cmdConnectStatus() {
  const usage = 'Usage: slack-ext [--ws=<T…>] connect-status <channel_id> [--json]';
  const json = flags.json === true;
  const out = connectOutput(json);
  const base = { action: 'connect-status', channel_id: words[1] || null };
  try {
    const p = await connectPrelude('connect-status', out, base, usage, false);
    const r = await readConnectStatus({
      channelId: p.args.channelId,
      workspaceId: p.workspaceId,
      orgId: p.orgId,
      call: p.call,
    });
    base.workspace = p.workspaceId;
    if (r.error) out.fail(base, 'read-error', r.error, { found: r.found });
    if (json) {
      out.emit(Object.assign({}, base, r, { status: 'ok' }));
      return;
    }
    section('Slack Connect status');
    renderConnectState(r.state, r.teams);
    kv('Workspace', p.workspaceId);
    const unresolved = Object.values(r.teams).filter((t) => !t.name);
    if (unresolved.length) {
      kv('Names', 'team.info failed for ' + unresolved.map((t) => t.id + ' (' + t.error + ')').join(', '));
    }
    console.log('');
    console.log(color.dim('  Post-only = listed in connected_limited_team_ids. Read-only; no --confirm required.'));
    console.log(color.dim('  A just-sent connect-invite does not show here until the invitee accepts.'));
    console.log('');
  } catch (err) {
    connectCatch(json, out, base, err);
  }
}

// ── Command: connect-invite ────────────────────────────────────────────────────

async function cmdConnectInvite() {
  const usage =
    'Usage: slack-ext --ws=<T…> connect-invite <channel_id> --emails=a@x.com,b@y.com [--post-only] [--confirm] [--json]';
  const json = flags.json === true;
  const out = connectOutput(json);
  const base = { action: 'connect-invite', channel_id: words[1] || null, mode: flags.confirm === true ? 'confirm' : 'dry-run' };
  try {
    const p = await connectPrelude('connect-invite', out, base, usage, true);
    const result = await runConnectInviteFlow({
      channelId: p.args.channelId,
      workspaceId: p.workspaceId,
      orgId: p.orgId,
      emails: p.args.emails,
      postOnly: p.args.postOnly,
      confirm: flags.confirm === true,
      call: p.call,
      sleep: p.sleep,
    });
    if (result.status === 'read-error') out.fail(base, 'read-error', result.error, result);

    if (!json) {
      section(result.mode === 'dry-run' ? 'Dry run: connect-invite (current state)' : 'connect-invite (state read just before the write)');
      if (result.state) renderConnectState(result.state);
      else kv('Channel', result.channel_id + ' (not found)');
      kv('Emails', result.emails.join(', '));
      kv('Permission', result.permission + (result.external_limited === 'true' ? ' (--post-only)' : ' (default)'));
      kv('Workspace', p.workspaceId);
      kv('Method', result.method + ' external_limited=' + result.external_limited + ', one call per address');
    }
    out.say('');
    out.say(color.dim('  ' + CHANNEL_ATTRIBUTION));
    out.say('');

    const d = result.decision;
    if (d.outcome === 'refuse') {
      out.fail(base, 'refused', 'refused: ' + d.reason + ' (' + d.detail + '). Nothing changed.', result);
    }
    if (result.mode === 'dry-run') {
      out.say(
        '  --confirm would: re-read this channel, call ' + result.method + ' once per address (' +
          result.emails.length + ' call(s)) as ' + result.permission + ', then read it back.'
      );
      out.say('  Slack emails each address an invitation at once.');
      out.say(color.yellow('  No --confirm; nothing changed.'));
      out.say('');
      out.emit(result);
      return;
    }
    if (!json && result.write) {
      const title = {
        invited: 'Invited',
        error: 'Invite FAILED',
        'partially-invited': 'Partially invited',
        'outcome-unknown': 'Invite outcome UNKNOWN',
      }[result.status];
      section(title || result.status);
      for (const w of result.write.results) {
        kv(
          w.email,
          w.outcome === 'ok'
            ? color.green('invited') + (w.invite_id ? ' ' + w.invite_id : '') + (w.attempts > 1 ? ' (attempt ' + w.attempts + ')' : '')
            : w.outcome === 'unknown'
              ? color.yellow('UNKNOWN: ' + w.error + ' (Slack: the invite may have been created; do not re-send blindly)')
              : color.red('FAILED: ' + w.error)
        );
      }
    }
    if (result.status === 'error') {
      out.fail(
        base,
        'error',
        result.method + ' failed for every address (' + result.write.results.map((w) => w.email + ': ' + w.error).join('; ') + '). Nothing was invited.',
        result
      );
    }
    if (!json) {
      console.log('');
      kv('Read-back', result.readback.state ? 'conversations.info re-read:' : 'failed (' + result.readback.error + ')');
      if (result.readback.state) renderConnectState(result.readback.state);
    }
    out.say('');
    out.say('  An unchanged channel is EXPECTED here: Slack shows nothing (not is_pending_ext_shared,');
    out.say('  not pending_connected_team_ids, not approvals) until an invitee ACCEPTS. Then it');
    out.say('  appears in: slack-ext approvals --query=' + ((result.state && result.state.name) || result.channel_id) + ' --detail');
    out.say('  and, once both sides approved, in: slack-ext connect-status ' + result.channel_id);
    if (result.readback.changed) out.say(color.dim('  (the sharing fields did change on this read-back)'));
    out.say('');
    if (result.status === 'partially-invited') {
      out.fail(
        base,
        'partially-invited',
        result.write.failed + ' of ' + result.write.results.length + ' address(es) failed' +
          (result.write.unknown ? ', ' + result.write.unknown + ' with an UNKNOWN outcome' : '') +
          '; see the per-address results above.',
        result
      );
    }
    if (result.status === 'outcome-unknown') {
      out.fail(
        base,
        'outcome-unknown',
        result.write.unknown + ' of ' + result.write.results.length + ' address(es) got an ambiguous answer ' +
          '(Slack: the operation may have partly succeeded). Do not re-send blindly; check later with: ' +
          'slack-ext approvals --query=' + ((result.state && result.state.name) || result.channel_id) + ' --detail',
        result,
        3
      );
    }
    out.emit(result);
  } catch (err) {
    connectCatch(json, out, base, err);
  }
}

// ── Command: connect-permissions ──────────────────────────────────────────────

async function cmdConnectPermissions() {
  const usage =
    'Usage: slack-ext --ws=<T…> connect-permissions <channel_id> --team=<org_or_team_id> --upgrade|--downgrade [--confirm] [--json]';
  const json = flags.json === true;
  const out = connectOutput(json);
  const base = { action: 'connect-permissions', channel_id: words[1] || null, mode: flags.confirm === true ? 'confirm' : 'dry-run' };
  try {
    const p = await connectPrelude('connect-permissions', out, base, usage, true);
    const result = await runConnectPermissionsFlow({
      channelId: p.args.channelId,
      workspaceId: p.workspaceId,
      orgId: p.orgId,
      team: p.args.team,
      action: p.args.action,
      confirm: flags.confirm === true,
      call: p.call,
      sleep: p.sleep,
    });
    if (result.status === 'read-error') out.fail(base, 'read-error', result.error, result);

    if (!json) {
      section(result.mode === 'dry-run' ? 'Dry run: connect-permissions (current state)' : 'connect-permissions (state read just before the write)');
      if (result.state) renderConnectState(result.state);
      else kv('Channel', result.channel_id + ' (not found)');
      kv('Team', p.args.team + (result.target_team && result.target_team !== p.args.team ? ' -> ' + result.target_team : ''));
      if (result.current) kv('Now', result.current);
      kv('Target', result.target + ' (--' + p.args.action + ')');
      kv('Workspace', p.workspaceId);
      kv('Method', result.method);
    }
    out.say('');
    out.say(color.dim('  ' + CHANNEL_ATTRIBUTION));
    out.say('');

    const d = result.decision;
    if (d.outcome === 'refuse') {
      out.fail(base, 'refused', 'refused: ' + d.reason + ' (' + d.detail + '). Nothing changed.', result);
    }
    if (d.outcome === 'noop') {
      out.say(color.green('  ' + d.reason + ': nothing to do (' + d.detail + '). No call made.'));
      out.say('');
      out.emit(result);
      return;
    }
    if (result.mode === 'dry-run') {
      out.say(
        '  --confirm would: re-read this channel, call ' + result.method + ' (channel=' + result.channel_id +
          ', target_team=' + result.target_team + ', action=' + p.args.action + '), then read it back.'
      );
      out.say(color.yellow('  No --confirm; nothing changed.'));
      out.say('');
      out.emit(result);
      return;
    }
    if (result.status === 'error') {
      out.fail(base, 'error', result.method + ' failed: ' + result.write.error + '. Nothing changed.', result);
    }
    if (!json) {
      section(result.status);
      if (result.write.outcome === 'unknown') {
        kv('Write', color.yellow(result.method + ' -> ' + result.write.error + ' (outcome UNKNOWN: Slack says it may have partly succeeded)'));
      }
      else kv('Write', result.method + ' -> ok' + (result.write.attempts > 1 ? ' (attempt ' + result.write.attempts + ')' : ''));
      kv('Read-back', (result.readback.confirmed ? 'confirmed' : 'NOT confirmed') + ' after ' + result.readback.attempts + ' attempt(s)');
      if (result.readback.state) renderConnectState(result.readback.state);
    }
    out.say('');
    if (result.write.outcome === 'unknown') {
      out.fail(
        base,
        'outcome-unknown',
        result.method + ' answered ' + result.write.error + ' (Slack: the operation may have partly succeeded). ' +
          (result.readback.confirmed
            ? 'The read-back shows ' + result.target_team + ' as ' + result.target + '.'
            : 'The read-back did not show ' + result.target_team + ' as ' + result.target + '.') +
          ' Verify with: slack-ext connect-status ' + result.channel_id,
        result,
        3
      );
    }
    if (!result.readback.confirmed) {
      out.fail(
        base,
        result.status,
        result.method + ' answered ok:true but conversations.info did not show ' + result.target_team + ' as ' +
          result.target + ' after ' + result.readback.attempts + ' attempts. Check again with: slack-ext connect-status ' +
          result.channel_id,
        result,
        3
      );
    }
    out.emit(result);
  } catch (err) {
    connectCatch(json, out, base, err);
  }
}

// ══ App governance ════════════════════════════════════════════════════════════

// ── Command: admin-app approve ─────────────────────────────────────────────────
//
// Approve an app install request or an already-resolved app.
// SINGLE-USE request_id: once a request is approved, trying to restrict the
// same request_id returns request_already_resolved. Use app_id+enterprise_id
// to reverse a resolved request.

async function cmdAdminAppApprove() {
  const input = words[1];
  if (!input) {
    cli.die(
      'Usage: slack-ext admin-app approve <app_id|request_id> [--confirm]\n' +
        '  app_id (A…) — approve a previously resolved app\n' +
        '  request_id (I…) — approve a pending install request (SINGLE-USE)',
      { prefix: PREFIX }
    );
  }
  const resolved = resolveAppOrRequestId(input);
  if (!resolved) {
    cli.die(
      'Invalid id "' + input + '". App IDs start with A (e.g. A0123456789);\n' +
        '  install request IDs start with I (e.g. I0C3EKRE3S5).',
      { prefix: PREFIX }
    );
  }
  const orgId = await resolveOrg(true);
  const params = buildAppApproveRestrictParams(Object.assign({ enterpriseId: orgId }, resolved));

  section(flags.confirm ? 'Approving app' : 'Dry run — would approve app');
  if (resolved.requestId) {
    kv('Request ID', resolved.requestId);
    console.log('');
    console.log(color.yellow('  SINGLE-USE: a request_id can only be resolved once. If you approve then'));
    console.log(color.yellow('  try to restrict the same request_id, Slack returns request_already_resolved.'));
    console.log(color.yellow('  To reverse, use the app_id (A…) + enterprise_id instead.'));
  } else {
    kv('App ID', resolved.appId);
    kv('Org', orgId);
  }
  console.log('');
  console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const result = await slackApi('admin.apps.approve', params, orgId, { fatal: false });
  if (!result.ok) {
    if (result.error === 'request_already_resolved') {
      cli.die(
        'request_already_resolved: this request_id was already actioned.\n' +
          '  To change the resolution, use the app_id (A…) + enterprise_id.',
        { prefix: PREFIX }
      );
    }
    cli.die('admin.apps.approve failed: ' + result.error, { prefix: PREFIX });
  }
  section('Done');
  kv('Approved', input);
  console.log('');
}

// ── Command: admin-app restrict ────────────────────────────────────────────────

async function cmdAdminAppRestrict() {
  const input = words[1];
  if (!input) {
    cli.die(
      'Usage: slack-ext admin-app restrict <app_id|request_id> [--confirm]\n' +
        '  request_id is SINGLE-USE — see admin-app approve for details.',
      { prefix: PREFIX }
    );
  }
  const resolved = resolveAppOrRequestId(input);
  if (!resolved) {
    cli.die(
      'Invalid id "' + input + '". App IDs start with A; request IDs start with I.',
      { prefix: PREFIX }
    );
  }
  const orgId = await resolveOrg(true);
  const params = buildAppApproveRestrictParams(Object.assign({ enterpriseId: orgId }, resolved));

  section(flags.confirm ? 'Restricting app' : 'Dry run — would restrict app');
  if (resolved.requestId) {
    kv('Request ID', resolved.requestId);
    console.log('');
    console.log(color.yellow('  SINGLE-USE: a request_id can only be resolved once.'));
  } else {
    kv('App ID', resolved.appId);
    kv('Org', orgId);
  }
  console.log('');
  console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const result = await slackApi('admin.apps.restrict', params, orgId, { fatal: false });
  if (!result.ok) {
    if (result.error === 'request_already_resolved') {
      cli.die(
        'request_already_resolved: this request_id was already actioned.\n' +
          '  To change the resolution, use the app_id (A…) + enterprise_id.',
        { prefix: PREFIX }
      );
    }
    cli.die('admin.apps.restrict failed: ' + result.error, { prefix: PREFIX });
  }
  section('Done');
  kv('Restricted', input);
  console.log('');
}

// ── Command: admin-app clear ───────────────────────────────────────────────────

async function cmdAdminAppClear() {
  const appId = words[1];
  if (!appId || !/^A[A-Z0-9]+$/i.test(appId)) {
    cli.die('Usage: slack-ext admin-app clear <app_id> [--confirm]  (app_id starts with A)', { prefix: PREFIX });
  }
  const orgId = await resolveOrg(true);
  const params = buildAppClearResolutionParams(appId, orgId);

  section(flags.confirm ? 'Clearing app resolution' : 'Dry run — would clear app resolution');
  kv('App ID', appId);
  kv('Org', orgId);
  kv('Method', 'admin.apps.clearResolution');
  console.log('');
  console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const result = await slackApi('admin.apps.clearResolution', params, orgId, { fatal: false });
  if (!result.ok) {
    cli.die('admin.apps.clearResolution failed: ' + result.error, { prefix: PREFIX });
  }
  section('Done');
  kv('Cleared', appId);
  console.log('');
}

// ── Command: admin-app permissions ────────────────────────────────────────────

async function cmdAdminAppPermissions() {
  const appId = words[1];
  const permType = flags.type || flags['permission-type'];
  if (!appId || !/^A[A-Z0-9]+$/i.test(appId)) {
    cli.die(
      'Usage: slack-ext admin-app permissions <app_id> --type=<permission_type> [--confirm]\n' +
        '  --type values: no_one | everyone | named_entities',
      { prefix: PREFIX }
    );
  }
  if (!permType || !isValidPermissionType(permType)) {
    cli.die(
      '--type is required and must be one of: no_one, everyone, named_entities\n' +
        '  Got: ' + (permType || '(none)'),
      { prefix: PREFIX }
    );
  }
  const orgId = await resolveOrg(true);
  const params = buildAppPermissionsParams(appId, permType);

  section(flags.confirm ? 'Setting app permissions' : 'Dry run — would set app permissions');
  kv('App ID', appId);
  kv('Permission type', permType);
  kv('Method', 'admin.apps.permissions.set');
  console.log('');
  console.log(color.dim('  xoxc session call: indistinguishable from a direct human action in channel event history.'));
  console.log('');

  if (!flags.confirm) {
    console.log(color.yellow('  No --confirm; nothing changed. Re-run with --confirm to apply.'));
    console.log('');
    return;
  }

  const result = await slackApi('admin.apps.permissions.set', params, orgId, { fatal: false });
  if (!result.ok) {
    cli.die('admin.apps.permissions.set failed: ' + result.error, { prefix: PREFIX });
  }
  section('Done');
  kv('App ID', appId);
  kv('permission_type', result.permission_type || permType);
  if (result.channel_restriction_mode) kv('channel_restriction_mode', result.channel_restriction_mode);
  console.log('');
  if (flags.json) cli.out({ ok: true, permission_type: result.permission_type, channel_restriction_mode: result.channel_restriction_mode });
}

// ── Command: admin-app list ────────────────────────────────────────────────────

async function cmdAdminAppList() {
  const orgId = await resolveOrg(false);
  const restricted = flags.restricted || words[1] === 'restricted';
  const method = restricted ? 'admin.apps.restricted.list' : 'admin.apps.approved.list';
  const listKey = restricted ? 'restricted_apps' : 'approved_apps';
  const limit = parseInt(flags.limit || '50', 10) || 50;

  section(restricted ? 'Restricted apps' : 'Approved apps');
  kv('Org', orgId);
  kv('Method', method);
  console.log('');

  const collected = await collectPages(
    async (cursor) => {
      const params = buildAppListParams(orgId, limit, cursor);
      const data = await slackApi(method, params, orgId, { fatal: false });
      // Normalize key: API uses approved_apps / restricted_apps
      if (data.ok && !data[listKey]) {
        // Some versions use 'apps' as the key
        data[listKey] = data.apps || [];
      }
      return data;
    },
    listKey,
    0
  );

  if (collected.error) {
    cli.die(method + ' failed: ' + collected.error, { prefix: PREFIX });
  }

  kv('Total', String(collected.total_fetched));
  console.log('');

  if (collected.items.length === 0) {
    console.log('  (none found)');
    console.log('');
    return;
  }

  const cols = [
    { h: 'App ID',   w: 12 },
    { h: 'Name',     w: 34 },
    { h: 'Internal', w: 9 },
    { h: 'Updated',  w: 12 },
  ];
  const header = cols.map(c => c.h.padEnd(c.w)).join('  ');
  console.log('  ' + color.bold(header));
  console.log('  ' + '\u2500'.repeat(header.length));
  for (const entry of collected.items) {
    const app = entry.app || entry;
    const updated = entry.date_updated
      ? new Date(entry.date_updated * 1000).toISOString().slice(0, 10)
      : '-';
    const row = [
      (app.id || '').padEnd(cols[0].w),
      (app.name || '').slice(0, cols[1].w - 1).padEnd(cols[1].w),
      (app.is_internal ? 'yes' : 'no').padEnd(cols[2].w),
      updated.padEnd(cols[3].w),
    ].join('  ');
    console.log('  ' + row);
  }
  console.log('');

  if (flags.json) cli.out({ apps: collected.items, total: collected.total_fetched });
}

// ── Enterprise Grid dispatch ───────────────────────────────────────────────────

async function cmdAdminApp() {
  const sub = words[1] || '';
  if (sub === 'approve') return cmdAdminAppApprove();
  if (sub === 'restrict') return cmdAdminAppRestrict();
  if (sub === 'clear') return cmdAdminAppClear();
  if (sub === 'permissions') return cmdAdminAppPermissions();
  if (sub === 'list') return cmdAdminAppList();
  cli.die(
    'Unknown admin-app subcommand: ' + (sub || '(none)') + '\n' +
      '  Read-only: list\n' +
      '  Writes (need --confirm): approve, restrict, clear, permissions',
    { prefix: PREFIX }
  );
}

// ── Entry point ─────────────────────────────────────────────────────────────
//
// This MUST stay the last top-level statement in the file. main() runs as soon
// as it is reached, and function declarations hoist but `const` does not: any
// top-level `const`/`let` below this point is still in its temporal dead zone
// when a command reads it. That shipped once - every eg-* and channel-* command
// died with "Cannot access 'ORG_ID' before initialization" - while the suites
// passed, because they strip from here to EOF and so never loaded that code.
// tests/slack-ext.test.js asserts nothing follows this block.
try {
  await main();
} catch (err) {
  if (err && err.name === 'NodeExitError') throw err;
  cli.die(cdpFailureHint(err) || (err && err.message) || String(err), { prefix: PREFIX });
}
