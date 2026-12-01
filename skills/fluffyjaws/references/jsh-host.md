# fj on a host: jsh over Chrome DevTools

`fj` also runs outside SLICC, on macOS or Linux, under
[jsh](https://github.com/ai-ecoverse/slicc-jsh). It drives a logged-in
fluffyjaws.adobe.com tab in a Chrome that is already running with a DevTools
port; it doesn't launch Chrome. There, `sliccy:browser` is
[`@ai-ecoverse/sliccy-browser`](https://www.npmjs.com/package/@ai-ecoverse/sliccy-browser),
a dependency in this folder's `package.json` that needs Node 24 or later.

For agents that can speak MCP, the OAuth MCP server in `SKILL.md` needs none of this.

## Install

```bash
# jsh, once
curl -fsSL https://raw.githubusercontent.com/ai-ecoverse/slicc-jsh/main/install.sh | sh

# fj on PATH (installs sliccy-browser with it)
npm install -g ./skills/fluffyjaws                 # links to this checkout
npm install -g "$(npm pack ./skills/fluffyjaws)"   # or installs a copy
# or: pnpm add -g ./skills/fluffyjaws

# Chrome on a DevTools port, with fluffyjaws.adobe.com open and logged in:
# SLICC's Chrome is found by itself; another Chrome:
#   chrome --remote-debugging-port=9222
# For another port or host:
#   export SLICC_CDP_URL=http://127.0.0.1:9333   (or the ws:// URL from /json/version)
fj me
```

## Finding Chrome

With `SLICC_CDP_URL` set, the script connects there and nowhere else. Unset,
`@ai-ecoverse/sliccy-browser` tries `slicc browsers --json`, then a
`DevToolsActivePort` file under SLICC's profile directories, then
`http://127.0.0.1:9222`. If nothing answers, `fj` exits 1 with what it tried.

## What differs from SLICC 6

The script checks `process.versions.jsh`, which both jsh runtimes set (the host
one and SLICC 7's kernel). SLICC 6's realm doesn't.

- **State.** The MCP session id of `fj mcp init` (`.mcp-session`) lives in
  `$FJ_STATE_DIR`, else `$XDG_STATE_HOME/fj`, else `~/.local/state/fj`, not in
  the skill folder. SLICC 6 keeps it in the skill folder.
