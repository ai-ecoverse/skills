# `printful` — command reference

Global conventions:

- `--json` on any command emits the raw API payload instead of the summary.
- `--token <tok>` overrides the stored token for one call and is not persisted.
- Flags need the **long form with a value** (`--variant-id 4017`). The runtime
  hands single-dash flags over as booleans, so short aliases are not offered.
- Store selection: `--store-id <id>` sends `X-PF-Store-Id` (needed for
  account-level tokens). Store-level tokens ignore it.

## Auth and identity

| Command | Flags | Notes |
|---|---|---|
| `printful auth login` | `--token <tok>`, `--name <n>`, `--days N` | Validates with `GET /stores`, then stores. Without `--token`, mints via dashboard GraphQL if a `www.printful.com` tab is logged in. `--days` (default 90) and `--name` apply only to minting. |
| `printful auth status` | `--json` | Masked token, source (`private-token` / `graphql-mint`), expiry, live validity. |
| `printful auth logout` | — | Clears the token in `$XDG_STATE_HOME/printful/auth.json` (default `~/.local/state/printful/`). Does not delete it in the Developer Portal. |
| `printful auth token` | `--json` | Prints the **stored** private token for token brokers (`jerk printful get`); `--json` adds `source` and `expires_at`. Ignores `--token`. Exit 3 when nothing is stored or the stored token has expired. Its output is a live credential: not for agent sessions. |
| `printful whoami` | `--json` | `GET /stores` plus stored metadata. Token last-4 only. |
| `printful stores` | `--json` | `GET /stores` — id, name, type (`native`, `shopify`, …). |

`printful login` / `printful logout` are aliases of the `auth` forms.
## Files

| Command | Flags |
|---|---|
| `printful files get <id>` | — |
| `printful files add` | `--url <https>`, `--path <vfs>`, `--filename <name>`, `--wait` |
| `printful files wait <id>` | `--timeout <seconds>` (default 60) |

**There is no `files list`.** `GET /files` answers **410 "This API endpoint has
been permanently removed"** (measured 2026-09-08) even though it is still in
Printful's docs. `printful files list` exits 1 with that explanation rather than
letting a 410 look like an outage. The library is also append-only over the API
— `DELETE /files/<id>` is 404, so removing a file needs the web UI. Record the
id when you upload; `store product get <id>` shows the files on a product.

`files add --url` POSTs `{url, filename}` to `/files`. `files add --path`
requires a public URL — the CLI `serve`s the parent directory with
`--ttl 1d --no-bridge` and POSTs that URL. `--wait` polls until `status=ok`
or `failed`. Printful GETs the URL from their network; a sandbox-only path
never leaves `waiting`.

## Mockups

| Command | Flags |
|---|---|
| `printful mockup <sync-product-id>` | `--out <dir>` (default `$HOME/printful-mockups`), `--serve`, `--timeout <seconds>` (default 60) |

Printful renders mockups asynchronously **after** a sync product is created and
attaches them to each variant as files of `type: "preview"`. There is no
"get mockups" endpoint for an existing product, so this reads them off
`GET /store/products/{id}` and polls until they appear.

Each preview is downloaded into the VFS and printed as a markdown
`![variant](url)` line. `--serve` publishes the directory (7-day TTL) and points
the links at that URL, so they render in a chat client — a bare VFS path does
not. `--serve` also writes an `index.html` contact sheet, both because `serve`
requires an entry file and because it gives you one page showing every variant.
Without `--serve` the links point at Printful's CDN.

## Catalog

| Command | Flags |
|---|---|
| `printful catalog product <id>` | `--json` |
| `printful catalog variants <product-id>` | `--color <name>`, `--size <S\|M\|L\|…>`, `--in-stock` |

`catalog product 71` is Bella + Canvas 3001. Variant ids are what
`--variant-id` wants on store products and orders (Black / M = `4017`,
measured 2026-08-25).

## Store products (sync)

| Command | Flags |
|---|---|
| `printful store products` | `--limit N`, `--offset N` |
| `printful store product get <id>` | — |
| `printful store product create` | `--name`, `--variant-id`, `--file-id` and/or `--file-url`, `--retail-price`, `--placement front\|back\|…`, `--confirm` |

Without `--confirm`, `store product create` prints the body it would POST and
exits 0. A created sync product is **not** a Design Maker template and will not
appear under Meine Produkte.

## Orders

| Command | Flags |
|---|---|
| `printful orders` | `--limit N`, `--offset N`, `--status` |
| `printful order get <id>` | — |
| `printful order create` | `--variant-id`, `--file-id` / `--file-url`, `--quantity N`, `--name`, `--address1`, `--address2`, `--city`, `--state`, `--country`, `--zip` |
| `printful order confirm <id>` | `--confirm` |

`order create` **always** POSTs a draft (`confirm=0`, the API default) — it
never charges, and it takes no `--confirm` flag. Passing one is rejected with
a pointer to the confirm step, so a caller cannot believe a charge happened.

`order confirm` is the only paid step and is gated: without `--confirm` it
prints the order id, status and cost, then exits 0. `--timeout <seconds>`
(default 45) bounds how long it waits for the charge to settle.

**A 200 from `/confirm` does not mean you were charged.** Printful accepts the
order, then bills asynchronously. With no billing method the call returns 200
with `status: "pending"` and `error: null`, and only flips to `failed`
("No payment method added") a moment later. `order confirm` therefore polls
until the status settles and **exits 1 with Printful's reason** if it failed —
in `--json` mode too. Never treat the POST's success as payment.

Recipient fields map to the API `recipient` object. `--country` is an ISO
code (`DE`, `US`). `--state` is required for US/CA/AU.

## Escape hatch

| Command | Flags |
|---|---|
| `printful api [METHOD] <path\|url> [--data <json>]` | `--store-id` |

`METHOD` defaults to `GET`. Path is rooted at `https://api.printful.com`.
Only `api.printful.com` is ever given the token.
