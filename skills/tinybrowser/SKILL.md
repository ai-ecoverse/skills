---
name: tinybrowser
description: Read the rendered text of a public page or a kernel-local web app, or save an 800×600 PNG, using an in-process WebAssembly browser in SLICC 7.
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
