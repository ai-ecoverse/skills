---
name: mermaid
description: >
  Render Mermaid diagrams to SVG from the shell. Reads a .mmd file or stdin
  (flowchart, sequence, class, state, er, gantt, mindmap, and the other
  diagram types Mermaid supports) and writes an SVG, laid out in a new
  browser tab that is closed afterwards. Use when the user asks to render a
  mermaid diagram, turn a flowchart into an image, make an SVG from a
  sequence diagram, preview a .mmd file, or says "mermaid", "flowchart LR",
  "sequenceDiagram", or "render this diagram".
allowed-tools: bash
---

# Mermaid

`mermaid` renders a diagram to SVG. It opens a new `about:blank` tab through
`sliccy:browser`, writes a page into it that runs Mermaid, reads the SVG
back, and closes the tab. No page file or cache is written.

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `mermaid` to the
`#!/usr/bin/env jsh` script `scripts/mermaid.jsh`. Its dependencies are
`@ai-ecoverse/sliccy-browser`, which provides `sliccy:browser`, and the
`mermaid` npm package, whose prebuilt `dist/mermaid.min.js` is the script the
page runs. Nothing is bundled at render time.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v mermaid
```

On a host, `npm install -g` this folder and run `mermaid` with
[slicc-jsh](https://github.com/ai-ecoverse/slicc-jsh); `sliccy:browser` then
drives Chrome over the DevTools Protocol (`SLICC_CDP_URL`, else the Chrome
it finds).

## Commands

```bash
mermaid render diagram.mmd -o diagram.svg
mermaid diagram.mmd -o diagram.svg
cat diagram.mmd | mermaid render -o diagram.svg
mermaid render --theme dark -o diagram.svg <<'EOF'
sequenceDiagram
  Alice->>Bob: hello
EOF
```

A bare path is the same as `mermaid render <path>`. `-` or a `render`
with no path reads stdin. With no `-o`, the SVG is printed.

Themes: `default`, `neutral`, `dark`, `forest`, `base`.

## What this does not do

- It does not render Graphviz DOT. `dot` is a different language. A wasm
  build of Graphviz already exists as `@hpcc-js/wasm-graphviz` and runs
  without a browser. It is not wired up here.
- It does not emit PNG. The SVG is the picture. Rasterising it is a
  separate step once you have a converter that accepts SVG.
- Diagram source is rendered with Mermaid's `securityLevel: 'strict'`.
  A diagram that fails to parse exits 1 and prints Mermaid's message.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | SVG written or printed |
| 1 | Missing package, missing file, no reachable browser, parse error, or the browser returned nothing |
| 2 | Bad flags, unknown theme, or too many arguments |
