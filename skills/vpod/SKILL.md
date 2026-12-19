---
name: vpod
description: >-
  Run real Linux commands in SLICC with `vpod`, an Alpine Linux guest (RISC-V,
  compiled to WebAssembly) from the @ai-ecoverse/js-vpod package: a genuine
  kernel and BusyBox userland with Python 3 and uv, not a shell
  reimplementation. Use when the user wants a Linux shell, a POSIX sandbox, or
  an isolated place to run untrusted or throwaway code; when a task needs
  coreutils, Python or other tools SLICC's own shell lacks; when they want a
  persistent scratch box whose files survive between commands; or when
  generated code must run without touching their files. Covers install,
  vpod run, vpod python, copying files in and out, saved and live sessions,
  and snapshots (vsnap-data adds NumPy and pandas). The guest has no network,
  so apk add, pip install and curl fail inside it. Triggers on "vpod", "run
  this in Linux", "Linux sandbox", "Linux VM", "give me a shell", "run
  untrusted code", "run this script safely", "isolated environment", "scratch
  box", "riscv". Not for x86 guests or ISOs (use v86).
allowed-tools: bash
---

# vpod: a Linux sandbox in the browser

`vpod` runs an Alpine Linux machine (RISC-V, with Python 3 and uv) as
WebAssembly inside the tab. The guest sees none of the user's files unless you
copy them in, and nothing it does leaves the WebAssembly sandbox. The command
comes from the [`@ai-ecoverse/js-vpod`](https://www.npmjs.com/package/@ai-ecoverse/js-vpod)
package, a thin wrapper that homescoop builds around upstream
[`@capsule-run/vpod`](https://github.com/capsulerun/vpod). This skill says when
and how to use it; the package's `README.md` and `vpod --help` are the
reference.

## Install (SLICC 7)

```bash
pnpm add -g @ai-ecoverse/js-vpod
vpod info                                 # versions, network: none, where state is kept
```

The first command that needs the machine downloads its snapshot (about
57 MiB, from registry.vpod.sh) and checks its sha256. Later commands start in
well under a second.

## Run commands

```bash
vpod run uname -a
vpod run python3 -c 'print(6 * 7)'        # several words are quoted for the guest
vpod run 'ls /etc | head -20'             # one argument keeps its shell operators
vpod run -t 600 'find / -name "*.so" | wc -l'   # timeout in seconds, default 120
vpod run -i 'wc -l' < notes.txt           # -i passes your stdin to the command
vpod run --json 'echo hi'                 # one JSON object instead of the streams
```

The guest's exit status is `vpod`'s, and its stdout and stderr are yours, so
`&&`, `||` and `2>` work as usual.

`vpod python` talks to a Python REPL that keeps its variables and imports for
the session:

```bash
vpod python 'import json; data = [1, 2, 3]'
vpod python 'print(sum(data))'            # 6
```

## Move files in and out

The guest can't see the filesystem you work in. Copy explicitly (up to 32 MiB
per file):

```bash
vpod put report.csv /root/report.csv
vpod run 'python3 -c "print(sum(1 for _ in open(\"/root/report.csv\")))"'
vpod get /root/out.json out.json
```

## Sessions

Every command runs in a named session, `default` unless you pass `-n NAME`.
After each command vpod saves the machine and the next command resumes it, so
files, the working directory, exported variables and the Python REPL carry
over, also across a reload:

```bash
vpod run 'cd /srv && export TOKEN=abc'
vpod run 'echo $TOKEN $(pwd)'             # abc /srv
vpod run -n scratch --fresh 'echo clean'  # --fresh starts the session over from its snapshot
vpod ls                                   # sessions
vpod rm scratch                           # or: vpod rm --all
```

Use one `-n` name per task, and a separate one for anything you might want to
throw away. Between commands a saved session's machine is paused: a background
process only runs while a command does.

**Live sessions** keep the machine running between commands, for servers and
background jobs:

```bash
vpod start -n job
vpod run -n job 'nohup sh -c "while :; do date >> /tmp/ticks; sleep 1; done" >/dev/null 2>&1 &'
vpod run -n job 'wc -l < /tmp/ticks'     # keeps growing between commands
vpod stop -n job                          # saves it; --force ends it without saving
```

A reload ends a live session without saving it: it comes back as it was before
`vpod start`, or at its last `vpod stop`.

## Snapshots

A snapshot is the machine a session starts from. `vsnap-base` is the default;
`vsnap-data` adds NumPy and pandas.

```bash
vpod snapshots                            # the registry's, and which are downloaded
vpod pull vsnap-data                      # download one ahead of time
vpod run -s vsnap-data --fresh -n data 'python3 -c "import pandas; print(pandas.__version__)"'
vpod import mytools ./mytools.snap        # a .snap built elsewhere (a file or a URL)
vpod clean --snapshots                    # delete downloads; they come back when needed
```

## Where state lives

Sessions are under `~/.local/state/vpod`, downloaded snapshots under
`~/.cache/vpod` and imported ones under `~/.local/share/vpod`. The
`XDG_STATE_HOME`, `XDG_CACHE_HOME` and `XDG_DATA_HOME` variables move them;
`vpod info` prints the paths in use.

## What doesn't work

- **No network in the guest.** `apk add`, `pip install`, `curl` and every other
  download fail. Pick a snapshot that already has what you need, or copy
  files in with `vpod put`.
- **No snapshot building.** A `.snap` needs a RISC-V container builder, Zig and
  Rust, which SLICC doesn't have. `vpod import` takes one built elsewhere.
- **`exit` powers the guest off.** The session's shell is the guest's first
  process, so `vpod run 'exit 1'` ends the machine. vpod says so and keeps the
  session as it was before that command. Let the last command's status be the
  exit code instead.
- **No JIT.** Shell and file work is quick; compiling and number crunching are
  slow.
- **One command at a time per saved session.** A second one fails while the
  first runs; use another `-n`. A live session queues them.

## Licence

vpod is Apache-2.0; the engine contains GPL code machine-translated from the
guest's Linux, BusyBox and apk-tools, whose source is a homescoop release asset.
The package's `THIRD-PARTY-NOTICES.md`, next to its `LICENSE` in
`$(pnpm root -g)/@ai-ecoverse/js-vpod/`, lists every component and links that
source.
