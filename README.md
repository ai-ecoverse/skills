# ai-ecoverse/skills

![ai-ecoverse/skills — a collection of installable agent skills](hero-banner.jpg)

A collection of agent skills for [SLICC](https://github.com/ai-ecoverse/slicc), installable via [upskill](https://github.com/ai-ecoverse/upskill).

## Install

Install a single skill:

```sh
upskill ai-ecoverse/skills --skill <name>
```

Install all skills:

```sh
upskill ai-ecoverse/skills --all
```

## Skill directory structure

Each skill lives in its own directory under `skills/`:

```
skills/{skill-name}/
├── SKILL.md              # Required — skill definition with YAML frontmatter
├── scripts/              # .jsh scripts (callable as shell commands)
├── references/           # API docs, endpoint references
└── assets/               # Observer scripts, .bsh auto-injectors, etc.
```

Only `SKILL.md` is required. Add the other directories as needed.

### Tessl plugin membership

To publish a skill through Tessl, add its canonical `skills/{skill-name}` path to exactly one
source manifest: `tiles/basic/.tessl-plugin/plugin.json` or
`tiles/advanced/.tessl-plugin/plugin.json`. The manifest is the only membership declaration;
do not create a symlink or copy under `tiles/`. CI and publishing assemble concrete plugin trees
with `tools/stage-tessl-plugin.mjs`.

## CI and releases

`.github/workflows/ci.yml` calls [slicc-shared-web's pipeline](https://github.com/ai-ecoverse/slicc-shared-web#pipeline): `npm run lint`, then `npm test` sharded over four runners (`ci / integration`), then the Claude and Codex reviews (`ci / review`). `npm test` runs the `tools/` tests and `test/integration/`, where each skill's `tst` suite runs on slicc-kernel's `node` in Chrome and every packaged skill is installed with pnpm, as SLICC 7 does. On `main`, semantic-release tags `vX.Y.Z` and creates the GitHub release from the conventional commits; nothing goes to npm. A new tag publishes the Tessl plugins whose skills changed since the previous one. Pull requests also get Tessl lint and review, the pandoc and xlsx bundle checks, and, for a skill with a harness adapter, its harness evals.

## Pre-commit hooks

Run `npm install` once per checkout or worktree; it installs the shared pre-commit hooks from `@ai-ecoverse/slicc-shared-web`. Install [uv](https://docs.astral.sh/uv/) for the diff-coverage check: staged lines in `tools/` need unit tests in the gitignored `test/unit/`, run with `npm run test:unit`. `.jsh` scripts are not measured.

## SKILL.md frontmatter

Every `SKILL.md` starts with YAML frontmatter that defines the skill metadata:

```yaml
---
name: my-skill
description: Short description of what the skill does and when to use it
allowed-tools: bash
---
```

| Field | Required | Description |
|-------|----------|-------------|
| `name` | Yes | Skill identifier; must match the directory name |
| `description` | Yes | What the skill does and when to trigger it, at most 1,024 characters |
| `allowed-tools` | No | Tools the skill is allowed to use |

The body of `SKILL.md` contains the full skill definition — instructions, examples, constraints, and any other context the agent needs.

## Related repos

- **[ai-ecoverse/slicc](https://github.com/ai-ecoverse/slicc)** — The SLICC agent runtime that loads and executes skills
- **[ai-ecoverse/upskill](https://github.com/ai-ecoverse/upskill)** — CLI tool for installing and managing skills from GitHub repos

## License

Apache 2.0 — see [LICENSE](LICENSE).

**Exception:** `skills/llm-wiki/` is MIT-licensed (upstream origin). See [skills/llm-wiki/LICENSE](skills/llm-wiki/LICENSE).

Portions of `skills/ai-writing-detector/` are derived from Simon Willison's [LLM cliché highlighter](https://github.com/simonw/tools/blob/main/llm-cliche-highlighter.html) (Apache-2.0). See [skills/ai-writing-detector/references/NOTICE-simonw-tools.txt](skills/ai-writing-detector/references/NOTICE-simonw-tools.txt).

`tools/skill-evals/judge.mjs`, `judge-spec.mjs` and `format.mjs` are modified from SLICC's [`packages/bench`](https://github.com/ai-ecoverse/slicc/tree/36f738a4e50980ae5f38e7ae8d6571f05135a688/packages/bench) (Apache-2.0). The judge's prompt is not part of this repo: `judge-spec.mjs` reads it from [browser-use/benchmark](https://github.com/browser-use/benchmark) when evals run.
