---
name: garmin
description: >
  Interact with Garmin Connect — list activities, view fitness data, inspect health stats,
  browse devices, and check your profile. Use when the user mentions Garmin, Garmin Connect,
  activities, fitness tracking, health data, running, cycling, swimming, workouts, GPS watch,
  devices, activity history, fitness stats, heart rate, steps, or wants to query data from
  connect.garmin.com. Triggers on phrases like "my Garmin activities", "workout history",
  "list my runs", "show my Garmin data", "fitness summary", "check my Garmin", "recent
  activities", "my Garmin devices", or anything requesting health metrics, running stats,
  cycling data, step counts, heart rate zones, or device information.
allowed-tools: bash
---

# Garmin Connect Skill

CLI access to Garmin Connect with a DI OAuth2 Bearer token against
`connectapi.garmin.com`. Bypasses the Cloudflare-protected `gc-api` endpoint entirely.
The token comes from [jerk](https://github.com/ai-ecoverse/slicc-jerk)'s `garmin`
provider through `skill.token('garmin')`; `GARMIN_TOKEN` wins when it is set.

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `garmin` to the
`#!/usr/bin/env jsh` script `scripts/garmin.jsh`. It needs no other package;
`skill.token('garmin')` runs `jerk garmin get --reveal`.

```sh
cd /opt/user && pnpm add <this skill's folder>
which garmin
```

## Usage

```
garmin login                                         Sign in via Garmin SSO (jerk garmin create)
garmin activities [--limit N] [--start N] [--json]   List recent activities
garmin activity <id> [--json]                        Single activity detail
garmin devices [--json]                              List registered devices
garmin profile [--json]                              Show user profile
garmin --help                                        Show help
```

## Requirements

Run `garmin login` once. It runs `jerk garmin create`: a browser tab opens for
Garmin SSO, you sign in, and jerk catches the session ticket and keeps the grant.
Every command then asks jerk for an access token, which jerk refreshes from the
stored refresh token. Tokens are never printed.

- Access token: ~26 hours, refreshed by jerk
- Refresh token: about 30 days

When jerk can no longer refresh, commands say `Not logged in. Run: garmin login`.
With `GARMIN_TOKEN` set, that token is used as is and is not refreshed.

## Auth Flow

1. `garmin login` runs `jerk garmin create`, which opens Garmin SSO in the browser
2. User signs in → jerk captures `?ticket=ST-...` from the `connect.garmin.com/modern` redirect
3. jerk exchanges the ticket at `diauth.garmin.com/di-oauth2-service/oauth/token` and keeps the grant
4. Each command gets a Bearer token from `skill.token('garmin')` and calls
   `connectapi.garmin.com` directly (no Cloudflare); `profile` looks up the signed-in user first

## Flags

- `--limit N` — number of activities to fetch (default 20)
- `--start N` — pagination offset (default 0)
- `--json` — output raw JSON instead of formatted text
