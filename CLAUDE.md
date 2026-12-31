# CLAUDE.md — ai-ecoverse/skills

Agent skills for the [SLICC](https://github.com/ai-ecoverse/slicc) runtime. Each skill lives in `skills/<name>/` with a required `SKILL.md` and optional `package.json`, `scripts/*.jsh`, `references/`, `assets/`. `SKILL.md` frontmatter: `name`, `description`, `allowed-tools: bash`; commands come from `package.json` `bin` (§1). The `description` doubles as the activation prompt — fill it with the phrases a user would say, within 1,024 characters (`npm run lint` and tessl-lint fail above that, and on a value with an unquoted `: `).

This file covers `.jsh` scripts, page observers, and sprinkle UIs. The script guidance is distilled from the slicc-jsh and slicc-kernel source (ground truth), the repo's `.jsh` files, and its PR review history. Precedence when sources disagree: runtime source > this file > header comments in old scripts > slicc's `docs/*.md` (several are drifted). **When in doubt about the runtime surface, probe it** on the pinned kernel (`typeof process.argv.parseFlags`) — many old header comments describe SLICC 6 and are wrong.

## 1. Execution model

- A `.jsh` file is **JavaScript, not bash**. jsh runs it in a kernel worker as the body of an `AsyncFunction` — so **top-level `await` and top-level `return` are both legal**. A static `import` is a `SyntaxError`; use `await import()`.
- Commands: a skill is an npm package. Its `package.json` `bin` maps each command name to an executable file that starts with `#!/usr/bin/env jsh` (`"slack": "scripts/slack.jsh"`, or an extensionless `"intercom": "scripts/intercom"`). Seven installs it with `cd /opt/user && pnpm add <package>`, and the kernel turns each `bin` entry there into a command in `/usr/bin`. A non-built-in `sliccy:<name>` module is a dependency (`@ai-ecoverse/sliccy-browser`). On a host, `npm i -g` the folder and run the commands with [slicc-jsh](https://github.com/ai-ecoverse/slicc-jsh). Skills without a `package.json` still have the SLICC 6 layout; a PR that touches one moves it to the package layout (§16).
- `process.argv` is `['jsh', <scriptPath>, ...args]`.
- stdout/stderr stream as they are written.
- Signals end a script with 128 + the signal number: SIGINT→130, SIGKILL→137, SIGTERM→143.
- Exit codes: clean completion → 0; `process.exit(N)` / `cli.die` → N; **any uncaught throw → 1** with the stack on stderr; a script jsh can't open → 1 (`jsh: cannot open …`); a command bash can't find → 127.
- `process.exit()`, `cli.die()` and `cli.help()` **end the run at once**, as in Node: no surrounding `catch` or `finally` runs. See §6.

## 2. Globals and require()

The realm is **SLICC 7**: slicc-jsh on slicc-kernel (probed 2026-12-19 on the pinned packages: kernel node **Node 22.22.0**, `process.versions.jsh` **0.64.20**). SLICC 6 is no longer supported.

**`.jsh` globals:** `process` (`argv` with non-enumerable `argv.parseFlags()`, `argv0` is `'jsh'`, `env`, `cwd()`/`chdir`, `exit()`, `platform`/`arch`/`pid`/`on`/`nextTick`, stdio streams), `console` (Node's own, including `debug`/`table`/`dir`), `fetch` (over the kernel's network, not the page's fetch), `require`/`module`/`exports`, `Buffer`, `__dirname`/`__filename`, and web globals (`URL`, `URLSearchParams`, `TextEncoder`/`TextDecoder`, `Blob`, `FormData`, `Headers`/`Request`/`Response`, `atob`/`btoa`, `AbortController`, `WebSocket`, `crypto`, `structuredClone`, timers). There are no bare `fs`/`path`/`exec` globals (issue #168).

**`require` vs ESM (aligns with §16):** inside a `.jsh` (and CJS run with the kernel's `node`), `require` is a function and resolves `sliccy:*` → Node builtins → `node_modules`. An ES module (`.mjs`, or a `.js` file the loader treats as ESM) has **no** `require` (`typeof require === 'undefined'`) — use `import`. Type-annotated `.ts` fails with `SyntaxError` on the kernel's node; a `.ts` file that is plain ESM can load, but suites should be `.js` with `import` (§16).

**Builtins:** `fs`, `fs/promises`, `path`, `crypto`, `child_process`, `process`, `buffer`, `assert`, `assert/strict`, `util`, `events`, `os`, `stream`, `url`, `tty`, `readline`, `readline/promises`, `module`, `vm`, `zlib`, `http`, `https`, `net`, `tls`, `dns`, `worker_threads`, `perf_hooks`, `async_hooks`, `v8`, `constants`, `querystring`, `string_decoder`, `timers`, `stream/web`, `stream/consumers` all resolve; `playwright` doesn't. Prefer `fetch()` for HTTP from scripts anyway. **`fs` is Node's**: `fs.promises.readFile(p, 'utf8')` (text) or `fs.promises.readFile(p)` (bytes), `writeFile`/`mkdir(p, { recursive: true })`/`readdir`/`stat` (`isDirectory()`/`isFile()` are methods)/`rm`/`chmod`, `fs.existsSync`, `fs.readFileSync(0, 'utf8')` for stdin; sync reads have no size cap. `await fs.readFile(p)` without a callback throws `ERR_INVALID_ARG_TYPE` — SLICC 6's promise dialect (`readFileBinary`, `writeFileBinary`, `exists`, `readDir`, `fetchToFile`) is gone (#487).

**Paths:** find the skill's own files from `__dirname` / `skill.dir`, not `/workspace/skills/<name>` (#491). The kernel has no `/workspace` or `/shared`; per-user state goes under `$XDG_STATE_HOME` (§7.8), which is unset in the kernel, so default it to `~/.local/state`.

**Packages:** npm packages resolve from `node_modules` (pnpm / the skill's deps). Native addons are unavailable in the kernel. `sliccy:browser` is not built into jsh — install `@ai-ecoverse/sliccy-browser` (see §3).

## 3. sliccy: module quick reference

Built into [slicc-jsh](https://github.com/ai-ecoverse/slicc-jsh): `cli`, `color`, `exec`, `fmt`, `http`, `pool`, `skill`, `time`. Anything else is either `@ai-ecoverse/sliccy-<name>` from `node_modules`, or SLICC-product-only (`agent`, `usb`, `serial`, `hid`, `computer` → `only available inside SLICC` on bare jsh/kernel). SLICC 6's `webhook`, `crontask` and `oauth-token` modules don't exist: use the crontab watch recipe (§11) and `skill.token`.

```js
const exec = require('sliccy:exec');
exec(cmd)                    // → {stdout, stderr, exitCode} — real shell (injection risk, §7)
exec.spawn(argv[])           // no shell parsing — use for anything containing a variable
exec.start(cmd|argv, {stdin, args})  // → {kill(sig), stdin:{write,end}, done}

const skill = require('sliccy:skill');
skill.dir; skill.root; skill.refs; skill.assets   // script-relative — never hardcode /workspace/skills/...
await skill.config()                          // null if absent — Promise is truthy, so ALWAYS (await skill.config()) || {}
await skill.config({key: val})                // shallow-merge + persist
await skill.token(providerId, params?)        // runs `jerk <id> get --reveal`; throws jerk's message, err.exitCode 3 = not signed in

const http = require('sliccy:http');
const api = http.client({baseUrl, token, headers, retry: {on: [429, 503], maxAttempts: 3}, timeoutMs});
await api.get(path, {params, headers})        // .post/.put/.patch/.delete; body objects auto-JSON'd
await api.get(path, {raw: true})              // → {body, headers, status} instead of parsed body
// throws HttpError{status, statusText, url, body} on non-2xx; honors Retry-After; normalizes a
// missing leading slash (hand-rolled BASE+path concat produced "api.github.comuser", PR #127);
// retry shape is {on, maxAttempts} — {attempts, backoff} is silently ignored;
// repeated query params: pass an array in params — never comma-join (Gmail metadataHeaders bug)

const browser = require('sliccy:browser');     // needs @ai-ecoverse/sliccy-browser in dependencies
await browser.findTab({urlMatch: /strava\.com/})   // → tab | null; prefer urlMatch over {domain} —
                                                    // domain:'icloud.com' missed www.icloud.com; escape dots
await browser.ensureTab(url, {matchUrl})
await browser.eval(tab, fnOrString)                 // pass a real Function when possible — auto-serialized to an IIFE
await browser.evalAsync(tab, fnOrString)            // async, transparent double-JSON unwrap host-side
await browser.cookie(tab, name); await browser.localStorage(tab, key)
await browser.fetch(tab, url, {method, headers, body, responseType})  // runs INSIDE the tab's origin —
                                                    // session cookies automatic; → {ok, status, headers, body, bodyEncoding?}
browser.websocket.on(tab, {urlMatch}).filter({parseAs, where, project}).forward({sink})
                                                    // sinks: vfs|log (webhook|scoop throw ENOTSUP outside SLICC); filters are declarative JSON only

const cli = require('sliccy:cli');
cli.die(msg, {exitCode, prefix})   // "<prefix>: msg" to stderr (prefix defaults to Error), exits at once (default 1)
cli.out(value)                     // string → stdout; else pretty JSON — the --json output primitive
cli.warn(msg); cli.help(text)      // help → stdout, exit 0

const color = require('sliccy:color');   // .green .red .yellow .gray .bold .cyan .dim (+ .enabled)
                                          // identity when !TTY or NO_COLOR — never gate logic on color
const time = require('sliccy:time');      // parseDuration/ago/range/future — 'm' = MINUTES, 'M' = months
const fmt = require('sliccy:fmt');        // trunc/col/table (ANSI-aware), date(v, 'short'|'iso'|'human'|'locale')
const pool = require('sliccy:pool');      // pool(concurrency, items, fn) — bounded fan-out, results in order
```

`sliccy:agent` exists only inside the full SLICC product (not on the kernel harness jsh). Skill packages that need `sliccy:browser` must list `@ai-ecoverse/sliccy-browser` in `dependencies` (§16).

## 4. Canonical script skeleton

Best exemplars in-repo: `skills/strava/scripts/strava.jsh`, `skills/swarm/scripts/swarm.jsh`, `skills/garmin/scripts/garmin.jsh` (richest formatters, jerk tokens), `skills/linkedin` and `skills/signal` (crontab watches).

```js
#!/usr/bin/env jsh
// mytool.jsh — one-line description (uses browser session)
const browser = require('sliccy:browser');
const cli = require('sliccy:cli');
const color = require('sliccy:color');
const fmt = require('sliccy:fmt');

const HELP = `
mytool — what it does

USAGE
  mytool list [--limit N]      ...
  mytool get <id>              ...

FLAGS
  --json       Output raw JSON

REQUIRES
  example.com open and logged in in your browser
`.trim();

// ── args ──────────────────────────────────────────────────────────────
const parsed = process.argv.parseFlags();       // {positional, flags, subcommand, passthrough}
const subcommand = parsed.subcommand || '';
const positional = parsed.positional.slice(1);  // drop the leading subcommand
const flags = parsed.flags;                     // booleans are real `true`; repeated flags become arrays

// ── session ───────────────────────────────────────────────────────────
let _tab = null;                                // memoize — SSO redirects move tabs off-domain mid-flow
async function getTab() {
  if (_tab) return _tab;
  _tab = await browser.findTab({ urlMatch: /example\.com/ });
  if (!_tab) cli.die('open example.com in your browser first', { prefix: 'mytool' });
  return _tab;
}

async function apiFetch(tab, path, opts = {}) { // ONE wrapper — uniform auth-expiry guidance for every command
  const res = await browser.fetch(tab, `https://example.com${path}`, {
    ...opts,
    headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, text/plain, */*', ...(opts.headers || {}) },
  });
  if (res.status === 401 || res.status === 403)
    cli.die('session expired — log in to example.com in your browser, then retry', { prefix: 'mytool' });
  if (!res.ok) cli.die(`example returned ${res.status} for ${path}`, { prefix: 'mytool' });
  return res.body;
}

// ── commands ──────────────────────────────────────────────────────────
async function cmdList(tab, flags) {
  const parsedLimit = parseInt(flags.limit ?? flags.l, 10);
  const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 50) : 10;
  const data = await apiFetch(tab, `/api/items?limit=${limit}`);
  if (flags.json) { cli.out(data); return; }
  const items = Array.isArray(data) ? data : (data.items || data.results || []);
  if (!items.length) { console.log(color.dim('  No items found.')); return; }
  for (const it of items) console.log(`  ${color.cyan(color.bold(it.name))}  ${color.dim(`id:${it.id}`)}`);
}

async function cmdGet(tab, positional, flags) {
  const id = positional[0];
  if (!id) cli.die('usage: mytool get <id>', { prefix: 'mytool' });
  const data = await apiFetch(tab, `/api/items/${encodeURIComponent(id)}`);
  if (flags.json) { cli.out(data); return; }
  const item = data.item || data;                 // shape-shifting APIs — §9
  console.log(`  ${color.cyan(color.bold(item.name || 'Item'))}  ${color.dim(`id:${item.id ?? id}`)}`);
}

// ── main ──────────────────────────────────────────────────────────────
async function main() {
  if (flags.help || flags.h || !subcommand || subcommand === 'help') { cli.help(HELP); }
  const tab = await getTab();
  try {
    if (subcommand === 'list') await cmdList(tab, flags);
    else if (subcommand === 'get') await cmdGet(tab, positional, flags);
    else cli.die(`unknown command: ${subcommand}\nRun 'mytool --help' for usage.`, { prefix: 'mytool' });
  } catch (err) {
    cli.die(err.message, { prefix: 'mytool' });
  }
}
await main();
```

`process.argv.parseFlags()` is the runtime's own parser. Don't copy the local reimplementations in `gh.jsh`/`strava.jsh`, or their comments saying it is gone.

## 5. Auth patterns, in order of preference

1. **Browser session, token never leaves the page** — the house style (strava, jira, slack, suno, navan, teams, linkedin, …). `browser.fetch` in the tab origin carries cookies automatically; when a bearer token must be read from `window`/`localStorage`, mint and use it **inside** `evalAsync` rather than returning it to the realm.
2. `skill.token(provider)` → [jerk](https://github.com/ai-ecoverse/slicc-jerk), which signs in (`jerk <id> create`), keeps and refreshes the token (garmin, linkedin, aem, gh). Pair it with an **upfront** `cli.die` listing every credential fallback when none resolves; an empty token surfacing later as an opaque 401 was a P1 (gh.jsh).
3. `skill.config()` persisted tokens with refresh + expiry skew (older skills; prefer jerk).
4. Env vars (gmail's `GWS_*`).
5. Config files on disk — least preferred; if displaying a token, truncate it.

External-CLI-plus-manual-secret-wiring skills lost historically (#52 abandoned); reuse-the-browser-session won.

## 6. Error handling

- `cli.die(msg, {prefix: '<tool>'})` with an **actionable** message: say what the user should do ("log in to X and retry"), not what the code couldn't do.
- **Exits are final.** `cli.die`/`process.exit` end the run at once, so a `finally` never runs after them: release locks, stop recordings and delete temp files before you exit, or `return` instead (#489). A `catch` around dispatch needs no exit guard. A fake `exit` in a test has to throw: count only the first exit code, and drop every effect after it (`skills/aem/tests/run.js`).
- `await` before falsy fallbacks: `skill.config() || {}` never falls back — a Promise is always truthy. `(await skill.config()) || {}` (confirmed-live garmin bug).
- Validate required args at the top of each command with a usage line. Check the HTTP status, not just that the call returned — `fetch` resolves on a 401, and the old curl-based aem.jsh took curl's exit 0 as success. The kernel shell has no `curl` (§16).
- Exit non-zero on failure **even in `--json` mode** (#76).

## 7. Security (every rule here has a P1 behind it)

1. **`exec()` runs a real shell** — proven live: a value of `x; echo INJECTED` executed the injected command. Prefer `exec.spawn([bin, ...args])` for anything containing a variable. If you must build a shell string, validate each interpolated value against a strict allowlist (`/^[A-Za-z0-9._-]+$/` for names, `/^[A-Za-z0-9._/-]+$/` for paths) or single-quote it with `'\''` escaping (see `shellQuote` in aem.jsh, validators in slack.jsh).
2. Embed values into page-eval JS via `JSON.stringify(value)`, never string concatenation. Validate IDs structurally first (`urn:li:activity:<digits>`, linkedin.jsh).
3. **Never post-process `JSON.stringify` output with regex escaping** — single-quote escaping is a no-op and backslash-doubling corrupts `\"`. When hand-escaping is unavoidable, escape backslashes first. Escape XML metacharacters in constructed XML (`&` broke concur).
4. **No hardcoded IDs, no silent fallback to a default identity.** Resolve the current user/athlete/mailbox dynamically and `die` loudly on failure — the single most repeated P1 (gh, linkedin, strava, slack all shipped the author's own IDs as fallbacks).
5. Nothing secret to stdout — everything a `.jsh` prints lands in the agent transcript (#203).
   The one exception is a broker-facing `auth token` subcommand (the `gh auth token` pattern that jerk's providers call). It may print the **stored** token only if it is documented as not for agents, never echoes a `--token` argument, and exits non-zero when the token is missing or expired (`printful auth token`, #495).
6. Gate spending/destructive operations behind `--confirm` with a preview (navan is the reference; also `--dry-run`, jira). Paginate fully before any destructive operation on the list (#21). Bound fan-out with `pool()` — `Promise.all` over 100+ calls hits rate limits (#53).
7. Quote (don't rewrite) remote-controlled strings echoed into suggested commands — branch names are attacker-controlled (#48), but sanitizing broke legitimate `feature@2` (#49).
8. **Local files are private.** Keep per-user state in `$XDG_STATE_HOME/<tool>` (default `~/.local/state/<tool>`), not in the skill folder (read-only once installed as a package) or `/shared` (absent, #731). Create the directory with mode `0700` and files with `0600` by writing a temp file and renaming it; `mode` doesn't change an existing file, so `chmod` it (#610, #767, #770). Put scratch in `fs.mkdtempSync(path.join(os.tmpdir(), '<tool>-'))` or `mktemp -d`, never a fixed `/tmp` name (#625, #749), and delete a decoded secret on every exit path, signals included (#657).

## 8. The bridge rules (the jsh-specific bug class)

1. **Serialize exactly once across `evalAsync`.** Return raw values from the page; the host does a transparent double-JSON unwrap. Page-side `JSON.stringify` + realm-side `String()` produced `''` and `'[object Object]'` (speck). Defensive guard on receipt: `typeof raw === 'string' ? JSON.parse(raw) : raw` (suno).
2. String-form eval must be an **invoked IIFE** — `"(async () => {...})()"` — a bare function expression makes `evalAsync` silently return `{}` (apple-music). Passing a real `Function` avoids this: the bridge serializes it to a call expression for you.
3. `browser.fetch` reads the response body exactly once. When an endpoint serves HTML, request `Accept: text/html` explicitly — a JSON Accept hint against an HTML response can trip a body-already-read error in the bridge (strava). If the bridge misbehaves on empty-bodied PATCH/DELETE responses, do the fetch manually inside `evalAsync` and read the body once (apple-music).
4. The current bridge JSON-encodes plain-object bodies with `Content-Type: application/json`; older bridge versions didn't (P1s on #193). `JSON.stringify` explicitly anyway — explicit survives runtime churn.
5. **Page-context code resolves paths against the page origin** — a `fetch('/tmp/x.png')` inside the page hits `https://host/tmp/x.png`, not your filesystem (#79). On the realm side, write the bytes with `fs.promises.writeFile(p, Buffer.from(res.body, 'base64'))`. Binary responses arrive base64 with `bodyEncoding: 'base64'`; force with `responseType: 'binary'`.
6. Encoding traps: `btoa` is Latin-1-only (CJK/emoji throw — chunk through `TextEncoder`); base64url needs `-_`→`+/` and padding restored before `atob`; shell argv caps at ~1 MB, so pipe large payloads through stdin in base64 chunks (concur.jsh `writeFile`).
7. Handle expected non-JSON: a login wall returns HTML where JSON was expected — detect `<html`/`<!DOCTYPE` in the text and translate to "session may have expired" (linkedin) instead of a JSON.parse stack.
8. Meta-trap: scan for both mojibake byte families (C3A2/C382 and EF BF BD) after editing.

## 9. Defensive patterns for shape-shifting APIs

- Fallback chains at every boundary: `data.currentAthlete || data`, `Array.isArray(data) ? data : (data.items || data.results || [])`, `data.count ?? data.num ?? data`.
- When a detail endpoint nests what a list endpoint flattens, normalize once at the fetch site (`{...data, ...(data.summaryDTO || {})}`, garmin) so downstream code handles one shape.
- Clamp numeric flags: `const n = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 50) : DEFAULT;`
- `try { JSON.parse } catch` around every text boundary; `stripHtml` before rendering strings from web APIs.
- Record wire-format discoveries with the **date and issue number** you verified them (`captured live 2026-07-10, issue #208`) in the skill's `references/` — the only durable record of undocumented APIs. Not in code comments: the review flags new ones (§12).

## 10. Output conventions

- Every command supports `--json` → `cli.out(data)` with the **raw** response, early-return. Human mode otherwise.
- Human output: two-space indent, leading blank line per section, `color.dim('  ' + '─'.repeat(52))` separators, dimmed empty-state messages (`'  No activities found.'`), `color.cyan(color.bold(name))` for titles, `color.dim('id:…')` so the agent can chain commands, `color.green('✓')` for success.
- Emoji as data icons is fine (strava's activity map); keep IDs in output — downstream agent calls need them.

## 11. Approach selection — lessons from abandoned and rewritten PRs

- **Live verification against a real authenticated session is the merge bar.** #187 passed a synthetic harness while a P1 broke every authenticated command; its successor #200 merged on "12/16 subcommands exercised with real data, zero bugs". State what you verified live in the PR body.
- **Prove no cleaner data source exists before DOM-scraping — then scrape without guilt.** The teams saga's wire test (HAR + WebSocket capture showing zero caption traffic → captions are WebRTC/DOM-only) is the template (af9efcd).
- **MutationObserver per semantic element beats polling**, and you must learn the DOM's actual lifecycle first (each caption element grows, then finalizes; iterate the real spans, not `list.children`) — five approach revisions in #215/#216 to get there.
- **When a rich-text editor ignores DOM edits, drive real CDP input from the accessibility snapshot** — Teams' CKEditor drops execCommand/paste as orphan nodes, and the eval context may be detached mid-meeting.
- **When an API rejects your well-formed request, HAR-capture the working web client and diff payloads** — LinkedIn's message-send needed `Content-Type: text/plain;charset=UTF-8` and a 16-raw-byte `trackingId`, discoverable no other way (#208).
- **Direct generation beats framework + data contract for LLM-authored artifacts**: the reveal.js + JSON-contract presentations skill (3,730 lines) lost to "the agent writes complete HTML/CSS directly" (363 lines) because the contract drifted from the renderer (#65→#74). Generic npm utility deps lost to purpose-built `sliccy:` APIs the same way (#27).
- **Keep feature logic decoupled from the I/O layer** — concur's new commands survived a platform migration by transplant because they only touched `callOp()` internals (#145→#158).
- **Injected page state must be re-armable and rollback-safe**: idempotent guard (`if (window.__slicc_observer) return;`), clean up webhook + state file when injection fails, and on restart delete the prior webhook **only after** the replacement is installed — an orphaned webhook leaked captions across meetings (#216). Flush cursors must survive buffer resets (#215).
- **Watches are a crontab job.** `<tool> watch` adds a job named by a `# name: <tool>-…` line to the user's crontab (log in `/var/log/cron/<user>/`) that runs `<tool> watch-poll`, and writes the webhook `~/.slicc/webhooks/<name>.json` (target `cone`). Each new event goes out as `agent send cone --lick=webhook --source <name> <json>`, keyed so a repeat is delivered once; signal moves its cursor only after the send succeeds. `unwatch` removes the job, the webhook file and the watch state. See linkedin and signal.
- Every advertised flag must change behavior, and help text / `SKILL.md` / code stay in lockstep — flag-parses-but-does-nothing and doc drift are reliably flagged as P1/P2 (#66, #122).
- Derive paths from `skill.dir` — never hardcode `/workspace/skills/<name>/` (three P1s).

## 12. Process

- No direct pushes to main — every skill change goes through a PR (#56/#57).
- Fork PRs can't reach secret-gated CI; maintainers re-push the branch in-repo rather than using `pull_request_target` (#119→#125, #149).
- When parallel agents produce duplicate PRs, the first-opened, independently verified one wins — even over a more complete later duplicate (#191 vs #199).
- Before "fixing" an assumption about the runtime, read the slicc-jsh / slicc-kernel source or probe it on the pinned kernel.
- **The review's repo rules** (item 5 of `review-prompt` in `.github/workflows/ci.yml`): no new comments in code, YAML, HTML or CSS — give the reason in the PR body, the commit message or `references/` (flagged on 12 PRs in Oct–Dec 2026, e.g. #599, #734, #757); no new `.md` files except `README.md`, a skill's `SKILL.md` and `references/`; nothing tracked under `test/unit/`; a conventional-commit title, where only `feat`, `fix` and `perf` release (a `refactor:` that changes behaviour never ships, #733) and a `!` after any type (`refactor(slack)!:`) releases a major version (`.releaserc.json`'s conventionalcommits preset, #948).
- **Hooks:** `npm ci` in a fresh checkout installs them. `pre-push` runs `npm run lint` (about 20 s), so a non-executable `bin`, a biome-jsh error or broken `SKILL.md` frontmatter fails before CI does. The pre-commit diff-coverage hook first links every `tools/**/*.test.mjs` into the ignored `test/unit/tools/`, so a change under `tools/` is covered by its committed test.

## 13. .bsh observers (page-injected, not realm)

`.bsh` files are JavaScript **injected into the target page via CDP on navigation** — no realm, no `sliccy:` bridges, no `require` (bundle dependencies into the file first). Filename maps to hostname: `-.okta.com.bsh` = `*.okta.com` wildcard, `login.okta.com.bsh` = exact; `// @match <glob>` directives (first 10 lines) restrict further. This section is not yet verified on SLICC 7; for change notifications prefer a crontab watch (§11). Rules from `skills/secret-sauce/references/observers.md`: pick the cheapest observer (webhook/SSE > PerformanceObserver > MutationObserver > polling), guard injection idempotently, post via `fetch().catch(() => {})` — an observer must never throw. Shell work belongs in a `.jsh`, not a `.bsh`.

## 14. Keep sprinkle UIs consistent

- **Start with a sibling UI.** Compare the same kind of task before choosing controls or spacing. [Review](skills/review/templates/review.shtml) and [Loose ends](skills/loose-ends/templates/loose-ends.shtml) are examples of lists of work for a human. Their shared foundation covers typography, buttons, badges, icons, and focus styles. Keep those conventions aligned when editing duplicated styles; each installed skill must still work on its own.
- **Use semantic theme tokens.** Build on the host's `--s2-*` content, background, border, font, and radius tokens. Check foreground/background pairs in both themes, including muted text, inputs, selection, hover, and disabled states. Use the existing type hierarchy and icon scale; status must also have a text label, not only a color.
- **Design the narrow rail first.** Measure the sprinkle's actual width inside the browser window. Use wrapping, `min-width: 0`, and container queries where layout depends on panel width. Long titles and paths must not push actions outside the panel. Keep action labels visible; omit decorative icons before turning understandable controls into unexplained symbols.
- **Give related actions a stable order.** In a review/work queue, keep Preview and secondary actions together, with the primary approval/publication action at the far right. Let rows wrap cleanly when necessary. Put infrequent tools in a labeled disclosure so the work stays prominent. A clickable headline and its Preview control should open the same preview implementation; HTML, Markdown, and other renderers should share the surrounding review flow.
- **Let the producer supply domain wording.** Review's `primaryActionLabel` defaults to Approve; AEM sources supply Publish. Carry configurable fields through the skill instructions, CLI, source protocol, and queue upserts. Document defaults and override precedence, preserve omitted fields, and render labels via `textContent`. Keep dispatch behavior explicit and separate from the displayed caption. See the [Review source protocol](skills/review/references/SOURCE_PROTOCOL.md).
- **Treat keyboard and state feedback as part of the design.** Use native buttons and links, accessible names, visible focus, and predictable focus return after closing a preview or composer. Loading, empty, failed, pending, and completed states need readable explanations. Distinguish a saved draft from a sent request and an acknowledged result.

## 15. Test the rendered UI and its lifecycle

For a UI change, define the flow before testing: entry point → user action → visible result → persisted state or emitted event. Use the actual SLICC harness for integration checks; a passing unit test or standalone HTML render does not exercise the host bridge. For documentation-only edits, check the instructions, links, and diff; a harness run is unnecessary.

### Harness and fixtures

1. **Reuse the intended harness.** Inventory existing sessions and follow the user's choice; use the oldest when requested. Record the checkout, runtime, and selected browser target so tests do not drift into another session. Run one browser driver at a time against that harness. Connect the available browser tooling or Playwright/CDP to its existing browser.
2. **Install the complete runtime bundle.** A host checkout and the harness filesystem are different. Install the changed skill package (`cd /opt/user && pnpm add <package>`), then run its documented install command. For example, `review install` rewrites the changed files of `review.shtml`, `overlay/` and `cgi-bin/` in `~/sprinkles/review`, keeps the panel's own data, and an open panel reloads by itself. If there is no installer, copy the complete browser runtime bundle to its documented location, preserving relative paths for modules, styles, and images as well as the template. Preserve existing user state/configuration.

   Confirm the new UI and its imported modules are loaded before interpreting test results. Probe APIs in the realm that calls them; verify `.jsh` worker and sprinkle iframe bridges separately.
3. **Seed through the real contract without replacing user data.** In a reused harness, prefer an upsert such as Review's `ensure-item`, with unique test-owned IDs. Use reproducible example data with realistic titles, paths, counts, mixed statuses, long content, and relevant loading/error cases; clean up only the fixtures created by the run. Review's `load-items` replaces and immediately persists the entire queue; namespacing its items does not protect existing entries. Test queue replacement and empty states in isolated test state where possible. If an occupied panel must be used, first snapshot its full persisted state (including the queue, drafts, and comments), verify the backup is readable, and restore it in `finally`, then verify it survives reopening. Prevent concurrent edits during replacement/restoration; if that cannot be ensured, use isolated test state instead of restoring an old snapshot over newer work.

### Four-mode check

For changes to a rail's layout or shared controls, check the same content in all four combinations. These widths are practical starting points; also exercise a changed breakpoint or other supported surface when relevant.

| Theme | Narrow rail | Wide rail |
| --- | --- | --- |
| Light | 320 px | 640 px |
| Dark | 320 px | 640 px |

Set the host theme and the actual rail width. Measure the panel's bounding box; a 1440 px browser viewport can still contain a 320 px rail. After reconnecting browser automation, recheck viewport and panel dimensions. Inspect wrapping, horizontal overflow, clipped menus/composers, scroll behavior, contrast, action order, and focus visibility. Check both the initial viewport and content reached by scrolling.

### Interaction and persistence checks

- **Exercise the visible entry points.** Click the control, test keyboard activation, and inspect the resulting DOM/state. For iframe previews, scope locators and selection to the asset frame. Test every supported format affected by the change. For annotations, include repeated phrases and a selection across inline elements, then verify the saved and dispatched quote context identifies the selected occurrence.
- **Check the full state lifecycle.** Save a draft, switch items, reload the source, close/reopen the panel, and confirm the draft remains attached to the correct item. Delay initialization or source reads where relevant: startup must not overwrite saved state with an empty default, and an old response must not replace a newer selection.
- **Verify the action and acknowledgement.** Inspect the emitted action, item ID, path, and payload. Check pending-state disabling, repeat clicks, failure/retry, and acknowledgement. Use a test recipient for dispatch checks that would otherwise publish, send messages, or invoke an editing agent; say where that test stops. It proves the UI handoff, not the external operation. Keep the authenticated integration checks from §11 when those operations change.
- **Clean up instrumentation in `finally`.** Remove the exact listeners/interceptors you installed, including capture listeners that call `stopImmediatePropagation`, and remove temporary fixture commands. Restore test-modified state and leave the intended harness usable. An orphaned test receiver can silently swallow the user's next real action.
- **Pair browser checks with focused regression tests.** Test contracts such as upsert preservation, CLI override precedence, event payloads, and duplicate dispatch with the shipped implementation. Use browser checks for DOM ranges, iframe behavior, focus, and layout. Add tests for behavior at risk; avoid tests that only repeat static markup. After a fix, rerun the failed flow and affected modes.

### Screenshot and PR evidence

Capture before/after screenshots with the same fixtures, theme, rail width, and scroll position. Wait for observable readiness (content loaded, intended state visible) rather than an arbitrary sleep. Inspect each image before claiming the layout works. Capture the whole sprinkle, and include the interaction/error state when that is what changed. Include the surrounding host when dock placement or resizing matters. Keep temporary scripts and captures outside the repository unless they are intended fixtures.

Attach screenshots to the UI PR with captions identifying theme, rail width, and state. Uploaded image URLs must actually render on GitHub; local file links in a PR body are not attachments. State which flows and runtime were tested, whether dispatch used a test recipient, relevant console errors, and any untested behavior. Check the final PR body after upload and replace stale “after” images when the design changes. The Review work in [PR #369](https://github.com/ai-ecoverse/skills/pull/369) provides examples of the four-mode evidence and protocol tests.

## 16. Skill self-tests and packages (SLICC 7 CI)

CI runs the skills the way SLICC 7 (seven) does: on [slicc-kernel](https://github.com/ai-ecoverse/slicc-kernel) in a Chrome tab, with the `node` and `jsh` of [slicc-jsh](https://github.com/ai-ecoverse/slicc-jsh), through [slicc-shared-web's harness](https://github.com/ai-ecoverse/slicc-shared-web#integration-test-harness). `test/integration/kernel.mjs` boots the kernel on OPFS from `test/integration/page/`, with seven's base packages (wasm-bash, wasm-coreutils, and wasi-pnpm where needed). That shell has bash and GNU coreutils only, so a script a suite runs can't call `grep`, `sed`, `awk`, `find`, `jq` or `curl` (#641: `grep` exited 127 and skipped the logout after sealing a token). Every version is a pinned devDependency, so Renovate moves the kernel, jsh, bash, coreutils, pnpm and `tst` together. The pipeline in `.github/workflows/ci.yml` shards `test/integration/*.test.mjs` as `ci / integration`; the whole suite takes about a minute.

- **`skills-{0..3}.test.mjs`** each take a fixed quarter of the skills. They copy each skill's tracked files to `/home/skills/<name>`, and `tst` with `minimatch` (from `package-lock.json`, with their dependencies) to `/node_modules`. They then run each `*.test.{js,ts}` that imports `tst` as `TST_FORMAT=tap TST_MUTE=0 timeout 300 node <file>` in the skill's folder. A suite passes when it exits 0 and at least one test ran, not skipped. A failing canary fails its partition, and so does a partition where no suite ran.
- **`commands.test.mjs`** runs `npm pack` on every skill whose `package.json` has `bin`. It installs the tarballs into `/opt/user` with the kernel's pnpm, as seven's *Your packages* does (`commands: { append: ['/opt/user/node_modules'] }`; npm's registry is answered from the harness's cache). Each command must then answer `--help` with exit 0, and print the same stdout as on the host `jsh`, from the same tarball installed with npm. A `bin` file left out of `files` or a missing `sliccy:` dependency fails here.
- **`skill-gate.test.mjs`** checks the skills the PR changed, without a browser. Each one needs a tst suite. A skill whose shipped files changed (anything outside `tests/` and `evals/`) and that has commands (a `*.jsh` outside those folders, or an extensionless file starting with a jsh `#!`) must be a package whose `bin` lists every one of them. A change to a skill's tests alone doesn't move it.
- **`npm run lint`** runs `tools/check-skill-packages.mjs` over every skill that has a `bin`. Each `bin` target must be tracked, executable in git, start with `#!/usr/bin/env jsh` and be in `files`. Every command must be in `bin`. Every `sliccy:<name>` other than jsh's own (`cli`, `color`, `exec`, `fmt`, `http`, `pool`, `skill`, `time`) must be in `dependencies` as `@ai-ecoverse/sliccy-<name>`. `tools/check-skill-frontmatter.mjs` checks every `SKILL.md`: valid YAML, `name` equal to the folder, a `description` of at most 1,024 characters (#610, #641, #691, #758, #821 failed tessl-lint on these). The rest of tessl-lint runs locally without a login (`node tools/stage-tessl-skill.mjs skills/<name> "$(mktemp -d)/<name>"`, then `tessl skill lint` in that folder). `tessl review` needs a login: read its score in the `tessl-review` job log rather than start `tessl login`, whose device code waits for a person.
- **Locally:** `npm test` runs all of it headless; `npx slicc-cdp install-browser` once gets the Chrome for Testing it uses. A single suite also runs on the host: `cd skills/<name> && TST_FORMAT=tap node tests/<file>.test.js`, with `tst` from the root `node_modules`.
- **Artifacts.** Each skill's TAP, the console log and a screenshot of the tab are in the `integration-<shard>` artifact, under `artifacts/skills-<n>/` and `artifacts/commands/`.
- **Runner.** Write `*.test.{js,ts}` files that `import test, { is } from 'tst'`; `require('node:test')` files don't satisfy the gate (#389). The kernel's `node` is Node 22.22: ES module syntax in a `.js` file is detected, but a `.ts` suite doesn't load, and `require` is not defined in an ES module, so use `import` or `createRequire(import.meta.url)`.
- **`same()` does not compare object values**: `same({a:1},{a:2})` passes, in npm's `tst` 9.5 too. Use `is()`, which is deep, or an assertion that can't silently hold.
- **Test the shipped code, and prove it RED.** A suite runs the shipped script or module, not a regex over its source (#657, #731). Codex deletes the guarded line and denies the PR when every test still passes (#615, #623, #641, #691, #770, #803). Start from the helpers skills copy into `tests/`: `extract.js` loads named functions from a `.jsh` with a stubbed scope, `node-fs.js` is an in-memory fs with Node's semantics, `script.js` strips the `#!` line before compiling, and `help.js` runs `--help` with all I/O trapped. `skills/apple-developer/tests/cli.test.js` runs whole commands against a stubbed tab. Break the code a new assertion guards and watch it fail before you keep it.

## 17. Skill evals

`skills/<name>/evals/tasks.json` asks whether an agent does the skill's job better with the skill than without it (`none` against `none+<name>`). `tools/skill-evals/` runs it on SLICC 7 in headless Chrome, and `.github/workflows/skill-evals.yml` runs it on every PR that changes the skill (tests, READMEs and a `package.json` whose `bin` stays the same don't count) with 3 repeats and at most $2 per skill. A low score never fails the PR; a failed run does. `skills/gmaps/evals/tasks.json` is an example.

- **Task:** say what a user would say and don't name the skill. Pick a task the agent can't already do well alone, or the eval can only show cost. Write moving dates as `{{date:+1:YYYY-MM-DD}}`.
- **Rubric items:** each weight key is defined in the rubric as `key — what must be true`, and the weights add up to 100. Give the most weight to the result the user needs, not to the tool used.
- **Setup and GPU:** `"setup": "<command>"` next to `benchmark` runs once as the cone, with the skill installed; every run with the skill starts from the result. With `"gpu": true` CI uses `cloud-run-gpu`, and the job stops before the first run when Chrome has no GPU there. A task with `"onRequest": true` in its `slicc` object only runs when `--tasks` (or the workflow's `tasks` input) names it; a PR starts no job for a skill whose tasks are all on request. Try a new task with `--conditions none` first: it only runs the agent without the skill. `skills/intent/evals/tasks.json` uses all three.
- **Dated facts:** put the expected values in the rubric with the date and at least two sources, name the time zone, and accept any other valid answer. Avoid borderline cases.
- **What the judge sees:** the task, the rubric, the commands with their output, the final answer, and screenshots if a tab was open. Long texts are cut in the middle. It can't look anything up, so a fact missing from the rubric can't be checked.
- **Did the agent use it?** For a skill with a `bin`, the report counts the calls of its commands in the agent's shell scripts (a loop counts once, `--help` doesn't). For other skills it says whether the agent opened a file of the skill.
- **Before you count scores:** read the first round's `traces/` and settle the rubric. Three repeats catch a broken skill; claim a lift only when the report's 95% interval excludes 0.
- **Run it:** `node tools/skill-evals/run.mjs --check` needs no key. With `AWS_BEARER_TOKEN_BEDROCK` set: `node tools/skill-evals/run.mjs --skills <name> --repeats 1 --budget 2 --run-cap 0.5 --out "$(mktemp -d)"`. Never commit or upload `traces/`: they hold the full transcript.
