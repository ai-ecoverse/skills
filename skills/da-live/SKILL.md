---
name: da-live
description: >
  Read and write Adobe Document Authoring (DA, da.live) content: list a site's folders,
  read, edit, create or delete HTML pages, spreadsheet-style sheets (.json) and images.
  Use when the user mentions da.live, Document Authoring, a DA site or a da.live address,
  asks to edit a page or its data there, add or change rows in a DA sheet, inspect a
  sheet's columns, upload an image to DA, or recalculate a sheet's totals. Sheet writes are
  checked against the sheet's columns and keep its totals right. Uses the user's signed-in
  da.live tab. To preview or publish afterwards, use the aem skill.
allowed-tools: bash
---

# da-live

Read and write [da.live](https://da.live) content with `da-live`. Its requests run inside a
da.live tab where the user is signed in, so no token leaves the browser.

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `da-live` to the
`#!/usr/bin/env jsh` script `scripts/da-live.jsh`, and it depends on
`@ai-ecoverse/sliccy-browser` to reach the tab.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v da-live
```

**Sign in:** a tab must be open on https://da.live and signed in. If a command says that the
tab is missing or signed out, ask the user to sign in there, then run it again. Without a
browser, `DA_TOKEN` takes an IMS user token; never print it.

## Name a file

A target is `<org>/<site>/<path>.<ext>`: `acme/site/index.html`, `acme/site/data/team.json`.
A da.live address works too, such as `https://da.live/edit#/acme/site/index`. Pages end in
`.html` and sheets in `.json`.

## Edit a page

```bash
da-live list acme/site                          # folders end in /
d=$(mktemp -d)
da-live get acme/site/about.html "$d/about.html"
# edit "$d/about.html"
da-live put "$d/about.html" acme/site/about.html
da-live get acme/site/about.html                # check what DA stored
```

- **`put` replaces the whole file**, so always start from a fresh `get`. Someone may have the
  page open in the editor: ask before you replace a page that people are working on.
- Keep DA's structure: `<body><header></header><main><div>…</div></main><footer></footer></body>`,
  where each `<div>` in `main` is a section and a block is a `<div class="name">`.
- `da-live delete <target> --confirm` deletes one file. Ask the user first.
- Images work the same way: `da-live put hero.png acme/site/media/hero.png`, up to 8 MB.

## Change a sheet

1. **Look at the columns:** `da-live schema acme/site/data/team.json`.
2. **Get the rows** with `da-live get`, and build the complete new list. `write` replaces every
   row of the sheet, not only those you changed.
3. **Write them:**
   ```bash
   da-live write acme/site/data/team.json '[{"name":"Ada","role":"dev"},{"name":"Bob","role":"ops"}]'
   # a file with several sheets: name one; the others keep their rows
   da-live write acme/site/data/site.json --sheet people '[{"name":"Ada","role":"dev"}]'
   ```
4. **Check it** with `da-live get`.

Every row needs exactly the keys of the sheet's first row. `write` names a missing or extra key
and writes nothing. If the sheet changed on the server meanwhile, it also writes nothing: start
again from step 2. Don't `put` a sheet that you edited by hand, because only `write` checks the
rows. `da-live recalc` repairs `total`, `limit` and `offset`.

`schema`, `write` and `recalc` also take a local `.json` file; start its path with `/` or `./`.

## After a change

DA stores the source only. The site changes when the page is previewed and published, which
the `aem` skill does. Every command exits 1 on an error and takes `--json`,
except that `get` without a file always prints the file itself.
