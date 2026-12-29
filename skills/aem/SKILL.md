---
name: aem
description: |
  AEM Edge Delivery Services (EDS) skill: the `aem` and `aem-ext` commands.
  Use for AEM Edge Delivery Services, EDS pages, Franklin, Helix, document-based
  authoring, or to list, get, put, preview, publish, upload, unpublish or delete
  content, including removing a published page or asset. Covers Helix 6
  (api.aem.live Source Bus) and Helix 5 (admin.hlx.page, admin.da.live).
  On SLICC 7, for Helix 6, lead with the no-token path: sign in at
  api.aem.live in a browser tab and call the Source Bus with
  `aem-ext --tab` (or `curlwright --tab`). `aem-ext` also gives longer-lived
  auth: `auth login` (a ~24-hour session cookie) and `auth key create`
  (365-day admin API keys), both outlasting the ~20-minute Adobe IMS token.
  Triggers: login, session expired, 401 from AEM, API keys, apiKeys,
  `access.admin.apiKeyId`, authentication keeps expiring, long-running jobs.
allowed-tools: bash
---

# AEM (Edge Delivery Services)

Shell commands for AEM Edge Delivery Services: `aem` and `aem-ext` manage EDS page
content on Helix 5 and Helix 6.

## Install (SLICC 7)

This skill is an npm package whose `bin` maps `aem` and `aem-ext` to the
extensionless `#!/usr/bin/env jsh` scripts in `scripts/`. On SLICC 7 a skill folder's
scripts are not commands by themselves (measured on slicc-agent 8.13.0, with the old
`.jsh` layout: `which aem aem-ext oauth-token` found nothing, though the files were in
`/usr/share/skills/aem/scripts`); installing the package makes them commands:

```bash
cd /opt/user && pnpm add <this skill's folder>   # SLICC 7: aem, aem-ext
command -v aem aem-ext
```

Outside SLICC 7, `npm install -g` this folder and run the commands with slicc-jsh.
`oauth-token` is not part of this package; `aem` and `aem-ext` get the Adobe IMS
token through `skill.token('adobe')`. On SLICC 7 prefer the tab path below.

## Helix 6 on SLICC 7: sign in at api.aem.live in a tab (no token)

Lead with this for a Helix 6 site (Source Bus at `api.aem.live`). No token, API key
or cookie value enters SLICC: the request runs inside the signed-in `api.aem.live`
tab (a same-origin fetch), so the browser sends the session cookie itself. `aem-ext`
does this through `require('sliccy:browser')` (package `@ai-ecoverse/sliccy-browser`,
a dependency of this package); the raw `curlwright` calls below are the same requests
by hand. Measured by hand 2026-12-10 on `ai-ecoverse/slicc-website`, slicc-agent
8.13.0; the `aem-ext` path is covered by mocked tests and awaits a live check.

```bash
# 1. The user signs in; the tab lands on https://api.aem.live/profile.
#    aem-ext never opens this tab itself: with no signed-in tab it says so and prints this command.
playwright-cli open 'https://api.aem.live/auth/adobe?selectAccount=true'

# 2. Tab mode is opt-in: --tab (no id) finds the open api.aem.live tab, --tab <id>
#    overrides it, AEM_TAB=auto|<id> does the same. /profile is checked first.
aem-ext --tab list /<folder>/ --org <org> --site <site>
aem-ext --tab get /<path> --org <org> --site <site> --output page.html
aem-ext --tab put /<path> --org <org> --site <site> page.html     # 201, bytes sent unchanged
aem-ext --tab preview /<path> --org <org> --site <site>           # 200
aem-ext --tab publish /<path> --org <org> --site <site>           # 200: only after the user's explicit yes
```

A missing tab, or a `/profile` that answers 401, ends with the sign-in command above;
open it only when the user asks. Manual fallback with `curlwright` (use
`playwright-cli tab-list` for the tab id):

```bash
curlwright -s --tab <tab> https://api.aem.live/profile                       # 200; 401 = sign in again
B=https://api.aem.live/<org>/sites/<site>
curlwright -s --tab <tab> $B/source/<path>.html                              # 200
curlwright -s --tab <tab> -X PUT -H 'Content-Type: text/html' --data-binary @page.html $B/source/<path>.html  # 201
curlwright -s --tab <tab> -X POST $B/preview/<path>                          # 200
curlwright -s --tab <tab> -X POST $B/live/<path>                             # 200: only after the user's explicit yes
```

`GET $B/source/<folder>/` (trailing slash) lists a folder.

Traps:

- An `api.aem.live/profile` tab left from an earlier session answers 401. Open a
  fresh `/auth/adobe` tab instead of reusing it.
- `jerk aem create` opens `admin.hlx.page/login/...?client_id=aem-cli`, the Helix 5
  host, and answered 401 in the user's browser (ai-ecoverse/slicc-jerk#525, fix in
  progress). Do not depend on it; Helix 5 keeps working through the sections below.
- A page on a site such as `www.sliccy.com` can be a Source Bus document
  (`sourcebus:/...` in the `sourceLocation` of the preview response), not a file in
  the site's git repo. Edit it through `source/`, not through git.

## Authentication

Two commands, three credential styles:

- `aem` — Adobe IMS user token only. Run `oauth-token adobe` (auto-triggered on first
  use). No manual configuration needed. **In practice that token stops working after
  ~20 minutes**, which breaks long content jobs, and `oauth-token adobe --force-login`
  is not guaranteed to recover it (it can answer "interactive login was not completed"
  with no consent window).
- `aem-ext` — the same content verbs plus two longer-lived credentials:
  - `aem-ext auth login` drives a browser IDP login and harvests the session's
    `auth_token` cookie — **up to 24 hours**, no key management needed. See
    [Browser login (`aem-ext auth login`)](#browser-login-aem-ext-auth-login).
  - `aem-ext auth key create` mints an AEM **admin API key**, up to **365 days**. See
    [Long-lived API keys (`aem-ext`)](#long-lived-api-keys-aem-ext) and
    `references/api-keys.md`.

  Full write-up of all three credentials, the header rule, and the traps found while
  building the login flow: `references/auth.md`.

### The header rule (verified live 2026-09-07)

The three credential types use different auth schemes and **do not cross over**:

| Credential | Header | Lifetime |
|---|---|---|
| Adobe IMS user token | `Authorization: Bearer <token>` | ~20 minutes in practice |
| Admin API key (a JWT) | `X-Auth-Token: <key>` (or `Authorization: token <key>`) | up to 365 days |
| `auth login` cookie | `Cookie: auth_token=<value>` | up to 24h (curl only — see below) |
| signed-in `api.aem.live` tab | none (the tab sends its own cookie) | the tab's session |

Sending `Bearer <api-key>` returns 401, and so does `X-Auth-Token: <ims-token>`. An API
key sent with the wrong scheme looks exactly like an expired credential.

**The cookie authenticates through curl or through curlwright, never through SLICC's
own `fetch()`.** SLICC's global `fetch()` goes through the browser Fetch API, which
silently strips a caller-set `Cookie` header. `curl` does not strip it, and
`aem` and `aem-ext` shell out to `curl` for cookie-credentialed requests (verified
live 2026-09-07: GET, PUT and POST authenticated against `api.aem.live` with
`curl -H "Cookie: auth_token=..."`). `aem-ext --tab` (through `sliccy:browser`) and `curlwright --tab <api.aem.live tab>`
need no `Cookie` header at all: the fetch runs inside the signed-in tab (same origin),
so the browser sends the cookie itself (verified live 2026-12-10, see the section above).

### Credential resolution order (`aem-ext`)

0. `--tab [id]` or `AEM_TAB`: requests run inside the signed-in api.aem.live tab
   through `sliccy:browser` (no id: the open tab is found)
1. `--api-key <value>`, or the `AEM_API_KEY` environment variable
2. the `aem.apikey` secret (or `--secret-name <name>`), via the `secret` command
3. an `auth_token` cookie from `aem-ext auth login` (up to 24h) — stored the same way
   as the API key (secret `aem.authcookie`), falling back to the skill config if the
   secrets manager rejects the write
4. the Adobe IMS user token from `skill.token('adobe')`

`--ims` skips 0–3 and forces the IMS token. Minting, registering and revoking keys
always require the IMS token — neither an API key nor a login cookie can write site
config.

## Browser login (`aem-ext auth login`)

```bash
aem-ext auth login                              # Adobe IDP, foreground browser tab
aem-ext auth login --idp google --select-account # pick an IDP, force an account chooser
aem-ext auth login --print-url                   # just resolve the IDP URL, don't drive a browser
aem-ext auth status                              # confirm identity + expiry after logging in
```

`GET https://api.aem.live/login` answers JSON with one link per identity provider
(`adobe`, `google`, `microsoft`, `adobe-stage`); `auth login` opens the resolved link in
a **foreground** browser tab (`playwright-cli tab-new <url> --foreground`, not the
`sliccy:browser` bridge — that bridge's `ensureTab`/`createPage` always opens in the
background with no override, which would both hide an interactive login from the user
and throttle any JS-heavy IDP step). If the user already has an SSO session, the tab
redirects straight to `/profile` with no interaction — verified live 2026-09-07,
~8-28 seconds end to end against `ai-ecoverse/slicc-website`. Otherwise, complete the
login in that visible tab and `aem-ext` keeps polling until it reaches `/profile`
(`--timeout <sec>`, default 120).

Three traps found while building this, all handled in `aem-ext` — see
`references/auth.md` for the detail:

1. `playwright-cli cookie-get auth_token` prints `auth_token=<jwt>` plus
   tab-separated metadata, not the bare value. Using the raw line as the cookie value
   sends `Cookie: auth_token=auth_token=eyJ...` — a 401 with no hint why.
2. `Buffer.from(x, 'base64url')` throws in this runtime; decoding a JWT needs the
   manual `-`/`_` → `+`/`/` swap and `=` padding instead.
3. A cookie that expired hours ago decodes exactly like a fresh one and fails with a
   plain 401. `exp` is checked against "now" before the cookie is stored or used.

The harvested cookie is stored the same way `auth key create --save-secret` stores an
API key (`secret set`, session-scoped, no `--persist`), falling back to the skill
config if the secrets manager rejects even that — it has been observed to hang far
longer than a normal request, and `secret set --persist` has separately failed with
"Failed to fetch" in this environment, so `auth login` bounds that call and degrades
rather than hanging.

## Usage

```
aem <command> <eds-url-or-path> [options]
aem-ext <command> [<eds-url-or-path>] [options]     # same verbs + API-key / tab auth
```

Run `aem-ext --help` for the full flag list.

All commands accept full EDS URLs: `https://main--repo--org.aem.page/path`
Or use `--org`/`--repo` flags with a plain path.

## Commands

- `aem list <url>` — List pages in a directory
- `aem get <url> [--output <vfs-path>]` — Get page HTML
- `aem put <url> <vfs-file>` — Write HTML from a VFS file
- `aem preview <url>` — Trigger AEM preview
- `aem publish <url>` — Trigger AEM publish
- `aem upload <vfs-file> <url>` — Upload a media file
- `aem delete <url> --yes` — Unpublish live and preview, then delete source
- `aem unpublish <url> --yes` — Alias for `delete --unpublish-only` (leave source)
- `aem help` — Show usage

`aem-ext` mirrors the content verbs on the new credential resolution and adds key
management:

- `aem-ext auth status [--org <o> --site <s>] [--json]` — which credential wins, its
  type, subject/roles/expiry, and whether it really has access to the site
- `aem-ext auth login [--idp adobe|google|microsoft|adobe-stage] [--select-account] [--print-url] [--timeout <sec>]` —
  foreground-browser IDP login, harvesting the `auth_token` cookie (up to 24h; verified
  live 2026-09-07, see [Browser login](#browser-login-aem-ext-auth-login))
- `aem-ext auth key create --org <o> --site <s> [--roles admin] [--description <d>] [--expires-in <s>] [--register] [--save-secret [name]]` — mint a key
- `aem-ext auth key list --org <o> --site <s>` — keys with their registration state
- `aem-ext auth key register --org <o> --site <s> --id <jti>` — the Helix 6 registration step
- `aem-ext auth key delete --org <o> --site <s> --id <jti> --confirm` — revoke
- `aem-ext list|get|put|status|preview|publish` — content verbs on the resolved credential
- `aem-ext review --path PATH --org O --site S` and `aem-ext sweep --org O --site S` —
  read-only Review sources; emitted cards set `primaryActionLabel:"Publish"`.
  Use `review ingest aem-ext` or `review sweep` to populate the queue; their
  `--primary-action-label LABEL` flag overrides that caption.

## Architecture version: Helix 5 and Helix 6

Sites run on one of two API generations, and the CLI handles both.

| | Helix 5 | Helix 6 |
|---|---|---|
| Content (author source) | `https://admin.da.live/source/<org>/<site>/<path>` | `https://api.aem.live/<org>/sites/<site>/source/<path>` |
| Operations | `https://admin.hlx.page/<verb>/<org>/<site>/<ref>/<path>` | `https://api.aem.live/<org>/sites/<site>/<verb>/<path>` |
| `ref` in the path | yes | dropped where it never mattered |

Helix 6 is in early access. Which generation a site uses is detected per site and
cached for the run, so no flag is normally needed:

- `--hlx6` forces the Helix 6 API.
- `--hlx5` forces the Helix 5 API.
- `--api <host>` points at a different Helix 6 host and implies `--hlx6`.
- `--site <name>` is an alias for `--repo`, matching Helix 6 vocabulary.

Detection probes the Helix 6 source listing for the site. A Helix 5 site has no
such route and answers 404; a 401 or 403 is reported as an authentication
problem rather than swallowed as "not Helix 6".

### Why detection matters

**A site that has been upgraded to Helix 6 is no longer readable through
`admin.da.live`, and the old endpoint does not say so.** It answers 200 with
content from an unrelated project. Any code that assumes `admin.da.live` for
every site will read the wrong document without an error, and a write will land
in a store nobody is looking at. That is the failure this detection exists to
prevent, so avoid hardcoding either backend.

## The Source Bus (Helix 6 content)

On Helix 6 the author content lives behind `/<org>/sites/<site>/source/<path>`,
which the team calls the Source Bus. It is a plain HTTP resource:

- `GET .../source/<path>` returns the document HTML.
- `PUT .../source/<path>` with `Content-Type: text/html` and the file as the
  request body creates or overwrites it, answering **201** in both cases. No
  multipart wrapper is involved, unlike Helix 5.
- `GET .../source/<path>/` lists a folder. **The trailing slash is what makes
  it a listing**; without it the same path returns 404. Entries look like
  `{"name":"my-post.html","size":4595,"content-type":"text/html","last-modified":"..."}`,
  and folders like `{"name":"blog/","content-type":"application/folder"}`. The
  reported `size` has been observed to disagree with the byte length returned by
  `GET`, so treat it as informational.
- Everything requires a credential: `Authorization: Bearer <IMS access token>`, an
  API key, or the session cookie of a signed-in `api.aem.live` tab (see the top of
  this file); without one the answer is 401.

Keep request headers minimal. Adding headers such as `Cache-Control` triggers a
CORS preflight that the endpoint rejects.

The wider Helix 6 surface, from the architecture design notes, is
`/<org>/sites/<site>/` plus `status`, `preview`, `live`, `config`, `source`,
`snapshots`, `jobs`, `log`, with `/<org>/config`, `/<org>/profiles`,
`/<org>/sites` at organisation level and `/login`, `/logout`, `/profile`,
`/auth`, `/register`, `/discover` at the root.

### What is verified and what is not

`list`, `get`, `put`, `upload` and `delete` were exercised by hand against a live
Helix 6 site. The `preview` and `live` *POST* routes are taken from the design
notes and have not been verified in `aem`, so on a site detected as Helix 6 those
two commands stop and ask for an explicit `--hlx6` rather than POSTing to a
guessed route on a production site. `delete` uses the same Helix 6 path shape
but **DELETE** of `live`, then `preview`, then `source` is verified (HTTP 204,
empty body, 2026-09-17 on `ai-ecoverse/slicc-website`), so it does not require
`--hlx6`. Binary media through the Source Bus uses the same raw `PUT` as HTML
and is untested, so `upload` reports the HTTP status it received instead of
claiming success. `delete` on Helix 5 is refused — see [Deleting content](#deleting-content).

**Update 2026-09-03:** Helix 6 `POST .../preview/<path>` and `GET .../status/<path>`
were verified live (200 with an admin API key), so `aem-ext` treats them as supported.
The `aem` command still requires the explicit `--hlx6` for `preview`/`publish`;
relaxing it for `preview` is a safe follow-up. Helix 6 `POST live/<path>` (publish)
answered 200 through the signed-in tab on 2026-12-10 (`ai-ecoverse/slicc-website`).

## Long-lived API keys (`aem-ext`)

`aem-ext` exists because a 20-minute credential cannot carry a long content job. It is a
separate script; `aem` is unchanged.

```bash
# one-time: mint a 365-day key, enable it, and store it in the secrets manager
aem-ext auth key create --org myorg --site mysite --roles admin --register --save-secret

# from then on, every command resolves that key automatically
aem-ext auth status --org myorg --site mysite
aem-ext list /blog --org myorg --site mysite
aem-ext get /blog/my-post --org myorg --site mysite --output /shared/post.html
aem-ext put /blog/my-post --org myorg --site mysite /shared/post.html
aem-ext preview /blog/my-post --org myorg --site mysite
aem-ext publish /blog/my-post --org myorg --site mysite
```

Without `--save-secret` the key value is printed **once**, because the API returns it
exactly once and never again (`config.json` lists metadata only). Prefer
`--save-secret`, which keeps it out of the transcript; the secrets manager masks the
value locally and the fetch proxy unmasks it server-side, so `aem-ext` never needs to
see it.

### On Helix 6 a new key returns 401 until it is registered

<https://www.aem.live/docs/admin-apikeys> states that a new key is "automatically
enabled … There is no need to manually add the API Key ID to the
`access.admin.apiKeyId` property". **That is true on Helix 5 and false on Helix 6**
(verified live 2026-09-03): a freshly minted key returned 401 on every
`/<org>/sites/<site>/…` resource while `GET /profile` returned 200 for the same key —
a false positive that makes a dead key look healthy. That is why
`aem-ext auth status --org <o> --site <s>` probes `source/` rather than `/profile`.

Fix it with `--register` at create time, or afterwards:

```bash
aem-ext auth key register --org myorg --site mysite --id '<jti>'
```

Registration writes `access.admin.apiKeyId`, and **that POST is a whole-object
overwrite**: `aem-ext` always reads `config.json` first and merges, preserving the
existing `role` map (the site's admin/author email lists) and any other registered key
ids. Sending just `apiKeyId` would lock real people out. `aem-ext` reports the role map
before and after so the merge is visible.

### Other sharp edges

- **`--expires-in`**: the Helix 6 property API rejects `expiresIn` with 400
  (`must NOT have additional properties`). The Helix 5 create helper on
  `admin.hlx.page` still answers for migrated Helix 6 sites and does honour it, so
  `aem-ext` mints through that route when the flag is used and warns that it did.
  Without the flag every key lasts a year.
- **URL-safe jti**: a raw `jti` can contain `+` and `/`. The `apiKeys` object key and
  the DELETE path use `+`→`-`, `/`→`_`; `access.admin.apiKeyId` stores the raw form.
  `aem-ext` accepts either spelling.
- **Revoking is immediate**: `auth key delete` shows a preview and exits non-zero unless
  `--confirm` is passed, then also removes the id from `access.admin.apiKeyId`.
- Helix 6 `preview` and `status` are now verified with an API key (200 on both), so
  `aem-ext` does not gate them behind a flag the way `aem` still does.

Full endpoint/auth reference, including everything that was and was not verified:
`references/api-keys.md`.

## Deleting content

`aem delete` is destructive and will not fire on a bare invocation. Stdin in this
runtime is one-shot and buffered, so there is no interactive y/n prompt — pass
`--yes` to proceed.

```
aem delete <eds-url-or-path> [--yes] [--dry-run] [--unpublish-only] [--verify] [--hlx6]
aem unpublish <eds-url-or-path> --yes    # same as delete --unpublish-only
```

- Without `--yes`: print the DELETE URLs it *would* call, exit non-zero, change nothing.
- `--dry-run`: print the same URLs, make zero mutating network calls, exit 0.
- `--unpublish-only` (or the `unpublish` alias): DELETE `live` and `preview` only;
  leave `source` intact.
- `--verify`: after deleting, poll the **delivery** hosts (`aem.page` / `aem.live`)
  for HTTP 404. Do not confirm success with an admin GET — see the trap below.
- Unknown flags are rejected before any network call. A typo such as `--dry-runn`
  with `--yes` must not fail open and delete. Other verbs still swallow unknown
  flags; that leniency is unchanged.

Order is mandatory and encoded in the command: **live, then preview, then source**.
Unpublish before removing the source, otherwise a published copy can be stranded
with no source left to unpublish from.

Success is HTTP **204 with an empty body**. The CLI does not run that body through
a JSON parser (`parseOperationResponse` is for POST preview/publish payloads).

**Admin GET is not an oracle.** After a successful 204, `GET .../live/<path>` and
`GET .../preview/<path>` on `api.aem.live` still return 200, while
`GET .../source/<path>` correctly returns 404. Only the delivery hosts tell the
truth (`https://main--<repo>--<org>.aem.page/<path>` and `.aem.live/<path>` return
404). Using the admin GET as a success check would report a false failure and
invite a destructive retry. Verified 2026-09-17 against `ai-ecoverse/slicc-website`
(12/12 DELETEs returned 204; delivery hosts 404; admin live/preview GET still 200).

Helix 6 is the verified backend for delete; `--hlx6` / `--api <host>` still work
because the command goes through `operationUrl()`. **Helix 5 is refused** — DELETE
has not been tested against `admin.hlx.page` or `admin.da.live`, and this CLI will
not guess a destructive route. If the site is actually Helix 6, pass `--hlx6`.

Path handling is split on purpose. `live` and `preview` match `preview` / `publish`:
a leading slash and a trailing `.html` are stripped; asset extensions (`.pdf`, `.png`,
…) are kept. `source` is **not** inferred from the suffix: `cmdPut` always stores
`*.html` (so `put /guides/v1.2` lands at `guides/v1.2.html`) while `cmdUpload` stores
the path as given (so `upload x.png /hero` lands at `hero`). Delete GETs both
candidates on the source route — that GET is a reliable oracle, unlike live/preview
GET which keep returning 200 after a 204 — and deletes the one that exists. If both
exist it refuses the source stage rather than guessing; if neither exists it says so
and names both paths checked, instead of treating a 404 as silent success. `--dry-run`
probes too and prints the resolved source URL. `aem delete --help` prints usage and
exits 0.

## Typical Workflow

For editing a page, follow this sequence:

1. **Get** — Fetch the current page HTML:
   ```bash
   aem get https://main--myrepo--myorg.aem.page/page --output /workspace/page.html
   ```
2. **Edit** — Modify `/workspace/page.html` as needed.
3. **Put** — Write the updated HTML back. Verify the command exits successfully (exit code 0) before continuing:
   ```bash
   aem put https://main--myrepo--myorg.aem.page/page /workspace/page.html
   ```
4. **Preview** — Trigger a preview and confirm the response indicates success:
   ```bash
   aem preview https://main--myrepo--myorg.aem.page/page
   ```
5. **Verify** — Optionally re-fetch the page (`aem get`) or inspect the preview URL to confirm the changes appear correctly.
6. **Publish** — Once the preview looks correct, publish:
   ```bash
   aem publish https://main--myrepo--myorg.aem.page/page
   ```

**Error guidance:**
- If `aem put` fails, check that the VFS file path is correct and the file is valid HTML before retrying.
- If `aem preview` or `aem publish` fails, re-run the command — transient network issues are common. If it continues to fail, verify authentication with `oauth-token adobe`.
- Always confirm `aem put` succeeds before running `aem preview` to avoid publishing stale content.

## Examples

```bash
aem list https://main--myrepo--myorg.aem.page/
aem get https://main--myrepo--myorg.aem.page/products/overview
aem get https://main--myrepo--myorg.aem.page/page --output /workspace/page.html
aem put https://main--myrepo--myorg.aem.page/page /workspace/page.html
aem preview https://main--myrepo--myorg.aem.page/page
aem publish https://main--myrepo--myorg.aem.page/page
aem upload /workspace/image.png https://main--myrepo--myorg.aem.page/media_123.png
aem delete https://main--myrepo--myorg.aem.page/assets/old.pdf --dry-run
aem delete https://main--myrepo--myorg.aem.page/assets/old.pdf --yes
aem unpublish https://main--myrepo--myorg.aem.page/page --yes

# Helix 6 site: same commands, backend detected automatically
aem list https://main--aem-website--adobe.aem.page/blog
aem get https://main--aem-website--adobe.aem.page/blog/my-post --output /shared/post.html
aem put https://main--aem-website--adobe.aem.page/blog/my-post /shared/post.html

# Long-lived auth: mint once, then run for a year without re-authenticating
aem-ext auth key create --org myorg --site mysite --register --save-secret
aem-ext auth status --org myorg --site mysite
aem-ext auth key list --org myorg --site mysite --json
aem-ext put /blog/my-post --org myorg --site mysite /shared/post.html
aem-ext auth key delete --org myorg --site mysite --id '<jti>' --confirm

# Force a backend, or use Helix 6 vocabulary with plain paths
aem list /blog --org adobe --site aem-website --hlx6
aem get /blog/my-post --org myorg --repo myrepo --hlx5
```
