# decide-quickly setup

## Packages

`pnpm add` installs the pinned packages from `package.json`. Nothing is built or installed at run time.

| Package | Used for |
| --- | --- |
| `@ai-ecoverse/kev.js` | the Kev model behind `kev ask` |
| `@ai-ecoverse/cua-s1.js` | the form model behind `cua-s1 plan` |
| `onnxruntime-web` | runs both, on WebGPU or single-threaded WASM |

## Weights

| Command | Files | Approx size |
| --- | --- | --- |
| `cua-s1 plan` | the cua-s1-forms graph | 3 MB |
| `kev ask --model 0.8b` (default) | q8f32 | 860 MB |
| `kev ask --model 4b` | q8f32 | 4.7 GB |
| `kev ask --model 9b` | q8f32 | 8.8 GB |

They are downloaded from huggingface.co on first use into `$XDG_CACHE_HOME/decide-quickly/<bundle>` (default `~/.cache/decide-quickly/<bundle>`), such as `kev-0.8b` or `cua-s1-forms`. Each file is checked against the size in the bundle's manifest before it is kept, and the cua-s1 graph against its SHA-256 before every run. A download that stops halfway continues with the files that are missing.

`--from` uses a directory you already have and skips the download. It must hold the bundle as published, with `manifest.json` at its root.

## Newer or broken weights

A `manifest.json` that is already there is never downloaded again, so a new version of the weights is not picked up by itself. Delete the bundle's directory to fetch the current one. Do the same when `kev ask` reports a wrong file size, or a `RangeError` that names a position limit (weights older than kev.js 0.6.0).
