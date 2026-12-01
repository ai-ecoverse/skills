---
name: fluffyjaws
description: Use Adobe FluffyJaws, Adobe's internal AI assistant, preferably as an MCP server (docs, Jira, Slack, AEM and Dynamics tools), or via the `fj` CLI. Triggers - FluffyJaws, fj, FluffyPacks, fj-mcp, ask FluffyJaws, internal Adobe AI chatbot.
allowed-tools: bash
---

# FluffyJaws

Best used as an **MCP server** (42 tools): `fluffyjaws_chat`, `fluffyjaws_investigation`, `full_documentation_search`, helpx / experience_league / wiki / oak / sling / marketo docs search, `jira_search`, `jira_issue_list`, `jira_url_fetch`, `slack_search`, `dynamics_*`, tenant / program / environment / pipeline tools, `github_code_search`, `github_repo_exec`, `internal_support_*`, `google_web_search`, `web_url_fetch`, and more.

- Endpoint: `https://api.fluffyjaws.adobe.com/api/v1/mcp`
- Auth: OAuth through Adobe Okta. The authorization server (`https://adobe.okta.com/oauth2/aus1gan31wnmCPyB60h8`) is advertised at `/.well-known/oauth-protected-resource/api/v1/mcp`.

## SLICC setup (verified 2026-12-01)

1. Add an `mcp.json` entry for the URL with `"oauth": {"clientId": "0oa29tm1098ltT2Kc0h8", "scope": "openid profile email offline_access"}`. This public Okta client ("SLICC FluffyJaws MCP", not a secret) has the redirect URI `https://www.sliccy.ai/oauth/mcp-callback`, so it works for SLICC on www.sliccy.ai.
2. Sign in under Settings › MCP servers. Tools show up as `mcp__<server>__*` in codemode; find them with `searchTools`.

Okta refuses dynamic client registration (E0000005 "Invalid session"), so `oauth.clientId` is required. Another SLICC origin or MCP client needs its redirect URI (`https://<origin>/oauth/mcp-callback`) added to that app, or its own public Okta OIDC app.

Don't reuse a server name that once held a typed-in (cookie) token: the vault keeps it (ai-ecoverse/slicc-vault#486). Pick a new name.

Other MCP clients (Claude Code, Cursor, mcpcat): same URL and OAuth. See `references/docs/mcp.md`.

## Fallback: `fj` CLI

Uses the cookie session of a logged-in `fluffyjaws.adobe.com` tab. Run `fj me` first and check the identity.

```bash
fj me
fj ask|chat "prompt" [--model ID] [--pack UUID] [--continue RESP_ID] [--reasoning low|medium|high] [--no-search] [--raw|--json]
fj packs [--scope recommended|mine|discover|…] [--q Q] [--limit N] ; fj pack UUID ; fj explore
fj convs ; fj conv UUID ; fj search "query"
fj mcp init|tools|call NAME '{json}'|session|shutdown
fj docs [page]
```

`fj --help` has the rest; endpoints are in `references/endpoints.md`. A redirect to `adobe.okta.com` means the session expired: sign in again in the tab. Streamed `fj ask` turns aren't saved in the web UI history.

On a host: `fj` also runs under jsh outside SLICC; see `references/jsh-host.md`.
