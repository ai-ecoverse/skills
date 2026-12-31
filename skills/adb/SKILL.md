---
name: adb
description: >
  Control an Android phone or tablet over USB directly from SLICC — list devices, run shell
  commands, capture the screen, and pull files — by speaking the ADB wire protocol over WebUSB.
  No host `adb` binary, no adb server, no MCP bridge. Use when the user mentions adb, Android,
  a connected phone or tablet, Pixel, Samsung, Motorola, moto, OnePlus, Xiaomi, a USB-connected
  device, device screenshots, screen capture from a phone, running a shell command on a phone,
  pulling a file off a phone, checking getprop, dumpsys, logcat, installed packages, or wants to
  automate, inspect, script, mirror, watch, stream, or drive an Android device's screen. Triggers on phrases like "connect to my
  phone", "run this on my phone", "screenshot my phone", "adb shell", "adb devices",
  "what's on my Android", "pull that file off my phone", "control my Android",
  "mirror my phone", "show me my phone screen", "stream my phone".
allowed-tools: bash
---

# adb

Run ADB commands from the SLICC shell. `adb` speaks the ADB wire protocol itself and
reaches the phone through SLICC's page (WebUSB), so the computer needs no `adb` and no
adb server.

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `adb` to the
`#!/usr/bin/env jsh` script `scripts/adb.jsh`.

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v adb
```

It needs SLICC open in Chrome, Edge or Opera on a desktop. `usb` comes with SLICC.

## Set up a phone

1. **Turn on USB debugging** on the phone: Settings → System → Developer options. Tap
   *Build number* seven times under About phone to unlock that menu.
2. **Pick the phone:** run `usb request`. The user clicks **Choose…** in SLICC's tab and
   picks the phone in the browser's list. `adb devices` then shows it.
3. **Provide a signing key the phone already trusts** at `~/.android/adbkey`. Copy it from
   a computer whose adb the phone has approved, and `chmod 600` it. A new key doesn't work:
   this client can't enrol one, so the phone never asks to approve it.
4. **Check it:** `sudo adb connect` prints the phone's model. If the interface is busy, run
   `adb kill-server` on the computer: its adb server holds the same USB interface.

Only `adb devices` works without root. SLICC lets root alone write to a USB device, so run
the rest with `sudo`, which SLICC reviews like any other command. Under `sudo`, `adb` still
finds the key in the home of the user who ran it.

## Use it

```sh
adb devices                       # phones with an ADB interface
sudo adb shell getprop ro.product.model
sudo adb screencap ~/phone.png    # then look at the picture
sudo adb pull /sdcard/Download/report.pdf ~/report.pdf
sudo adb view                     # live screen in a browser tab
```

- **Flags go before the subcommand**, as with real adb: `--serial <s>` picks a phone,
  `--key <path>` another key, `--timeout <ms>` the limit per transfer, `--no-reset` skips
  the USB reset, `--json` prints JSON. Everything after `shell` goes to the phone as it is.
- **`adb shell`** exits with the phone's own status and keeps stderr apart. `--json` gives
  `{command, stdout, stderr, exitCode}`.
- **Stop at the first failed command** and report its message; don't retry an
  authentication error with the same key.

## Live screen

`sudo adb view` opens a tab that shows the phone. A click on the picture taps there, and the
buttons send Home, Back and Recents. It runs until **Stop**, ^C or closing the tab, and holds
the phone meanwhile, so other `adb` commands wait until it ends.

The page comes from this command's own server at `http://<port>.kernel.localhost/`, which a
browser tab reaches only while a linked `slicc` CLI runs on this computer. With the extension
alone, use `adb screencap`. A still screen sends no frames, so change something on the phone
before you decide that the stream hangs.

## Security

- The key is an ADB identity: whoever has it can drive every phone that trusts it. Prefer a
  key of its own that you can revoke on the phone. `adb` never prints it.
- `adb shell` sends its words to a real shell on the phone. Never pass it text from a web
  page or a file without checking it. `pull` quotes its path.

## Limits

- No `push`, `install` or endless `logcat`: they need ADB's sync protocol or an open stream.
  Use `adb shell logcat -d` for the log so far.
- Output arrives when the command ends, and `--timeout` applies when the phone stays silent.
- `pull` needs Android 7 or later, whose `shell_v2` reports a failed read.
