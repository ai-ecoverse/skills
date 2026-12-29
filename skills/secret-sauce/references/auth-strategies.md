# Auth strategies

Pick the row that matches the API you discovered in Phase 1.

| Auth type              | How to detect                                                                 | Where the credential lives                         | How to call the API                                                                  |
|------------------------|-------------------------------------------------------------------------------|----------------------------------------------------|--------------------------------------------------------------------------------------|
| **PAT / API key**      | Public docs mention "personal access token" or `X-API-Key` header            | Ask user: `sealed ask NAME` in SLICC, else a private state file | `fetch()` with `Authorization: Bearer <PAT>` or the documented header                |
| **Bearer / JWT**       | `Authorization: Bearer ey…` in HAR; token in `localStorage`/`sessionStorage` | `localStorage.access_token` / `id_token`           | `fetch()` with the JWT in `Authorization`                                            |
| **Cookie session**     | No `Authorization` header in HAR; `Set-Cookie` on login                      | Browser cookie jar                                 | `playwright-cli eval` from the page (cookies attach automatically)                   |
| **Origin-validated**   | `fetch()` from Node → 401/403; same call from page works                     | n/a (server checks `Origin` header)                | `playwright-cli eval` from the page so the real origin is sent                       |
| **CSRF token**         | `X-CSRF-Token` / `X-Requested-With` on every mutating request                | `<meta name="csrf-token">`, cookie, or JS global   | Read token via `eval`, then attach to every non-GET request                          |
| **OAuth (3-legged)**   | Redirect dance, `client_id`, `code` parameter                                | Refresh token in cookie or localStorage            | Prefer a PAT; otherwise see `references/oauth-interception.md` if/when generated     |

## Decision shortcut

1. Try `fetch()` with whatever credential you found in `localStorage`.
2. If `401`/`403` and the response sets/checks a cookie, switch to page-context `eval`.
3. If the server rejects on `Origin`, switch to page-context `eval`.
4. If none of these work, ask the user for a PAT and document the steps to create one.

## Storing credentials

In SLICC, ask for a secret with `sealed ask NAME`: the user types it in a dialog, the script sees only a placeholder in `$NAME`, and the vault puts the real value into the request header for the domains its rule allows. Nothing reaches the chat or the disk.

Otherwise keep it in `$XDG_STATE_HOME/{app-name}/` (default `~/.local/state/{app-name}/`): a `0700` folder, the file `0600`, written to a temp file and renamed. Not in the skill's own folder, which is the installed package. Don't `cat` it: whatever a command prints is kept in the transcript.

## Bot detection notes

Some apps (Cloudflare Turnstile, hCaptcha, custom JS challenges) block direct
`fetch()` even with valid cookies. Always fall back to page-context `eval` — the
browser has already passed the challenge.
