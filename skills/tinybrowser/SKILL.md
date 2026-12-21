---
name: tinybrowser
description: Use when someone asks to read or scrape rendered text from a public URL, take a PNG screenshot of a kernel-local web app, or connect slicc-cdp or playwright-cli to TinyBrowser. Runs a fresh headless WebAssembly browser in SLICC 7 for anonymous pages. For automation of an existing signed-in Chrome tab, use webapp-testing.
allowed-tools: bash
---

# TinyBrowser

Use `tinybrowser text` to read a page and `tinybrowser screenshot` to save a PNG in the caller's filesystem. Each command opens a fresh browser session. For an existing signed-in Chrome tab, use the webapp-testing skill.

## Install on Seven

Install **Node.js (jsh)** from Seven’s package catalog. In the system terminal, install the skill into **Your packages**.

```sh
cd /opt/user
pnpm add https://github.com/ai-ecoverse/skills/releases/latest/download/tinybrowser.tgz
```

For external sites, link the SLICC CLI to Seven and select that computer as the exit in Seven’s Network settings. A web app listening on the guest’s loopback works directly. A page-only transport is subject to CORS and can hide redirects.

## Read a page or save a screenshot

```sh
tinybrowser text https://example.com/
tinybrowser text http://127.0.0.1:8080/ --json
tinybrowser screenshot https://example.com/ /tmp/example.png --json
```

JSON includes the final URL, HTTP status, and page title, plus the text or the output path. A failed navigation or unsuccessful HTTP status exits nonzero. TinyBrowser sends anonymous GET and HEAD requests and uses its own rendering engine. Pages that require a login or a form submission need a different workflow.

## Connect a CDP client

To keep a TinyBrowser session open and list its tabs, follow [Connect SLICC clients to TinyBrowser over CDP](references/cdp.md). It covers guest Wasm and the host native daemon, with a JavaScript client, the working `playwright-cli tab-list` command, and the known `snapshot` refusal.

The [command entry point](scripts/tinybrowser.jsh) launches the [Wasm renderer](scripts/render.mjs). Both the renderer and the [CDP example](references/serve-cdp.mjs) start TinyBrowser's Promise API through the same [engine setup](scripts/engine.mjs) and [anonymous fetch adapter](scripts/request.mjs), which also refuses page WebSockets.
