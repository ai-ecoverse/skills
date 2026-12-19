---
name: v86
description: >-
  Boot and drive 32-bit x86 virtual machines in SLICC with `v86`, the v86 PC
  emulator compiled to WebAssembly, from the @ai-ecoverse/js-v86 package. Each
  VM runs in the background; boot it from an ISO, a hard disk or floppy image,
  a Linux kernel or a saved state, then type into it, press keys, move the
  mouse, read its text screen or serial console, take PNG screenshots and save
  its state. SeaBIOS is bundled, no guest image is: the user supplies one or
  you download it. Use when the user asks to "run a VM", "start a virtual
  machine", "boot an ISO", "boot Alpine or FreeDOS", "run a disk image or
  floppy", "emulate x86", "play a DOS game", "run a retro OS",
  "install an OS", or wants a guest OS with a screen to watch. Triggers on
  "v86", "qemu", "virtual machine", "VM", "Alpine VM", "DOS game", "retro OS",
  "boot an ISO", "install an OS". Guests are i386/i686 only, never x86_64;
  guest network is plain HTTP through `-net ne2k,relay=fetch`. For a Linux
  shell or RISC-V Linux, use vpod.
allowed-tools: bash
---

# v86: x86 virtual machines in the browser

`v86` boots a 32-bit x86 PC inside the tab: Linux, DOS, KolibriOS and other
small systems, from an ISO, a disk or floppy image, a Linux kernel or a saved
state. The command comes from the
[`@ai-ecoverse/js-v86`](https://www.npmjs.com/package/@ai-ecoverse/js-v86)
package, which homescoop builds around upstream
[v86](https://github.com/copy/v86). This skill says when and how to use it;
the package's `README.md` and `v86 --help` are the reference.

v86 emulates a **32-bit x86 CPU**: use i386/i686 builds of a system (Alpine
`x86`, not `x86_64`), never x86_64 ones. There is no hardware virtualisation,
so expect a fraction of native speed; small guests (Buildroot, Alpine,
FreeDOS, KolibriOS) work best. When the user needs a Linux shell rather than
an x86 PC, or an x86_64-only system, use the vpod skill instead: it runs an
Alpine Linux guest on RISC-V.

## Install (SLICC 7)

```bash
pnpm add -g @ai-ecoverse/js-v86
v86 --version                             # the v86, package and SeaBIOS versions
v86 --help                                # every subcommand and option
```

## Get a guest image

The package ships the BIOS (SeaBIOS and the VGA BIOS) but no guest. Use an
image the user gives you, or download one. The v86 demo's images are good
first guests:

- `https://i.copy.sh/freedos722.img`: a FreeDOS floppy (`-fda`), boots to
  `A:\>` with games on it
- `https://i.copy.sh/buildroot-bzimage68.bin`: a Linux kernel with a shell on
  the serial port (`-kernel`)
- `https://i.copy.sh/kolibri.img`: a KolibriOS floppy (`-fda`), graphical
- Alpine's 32-bit `alpine-virt-*-x86.iso` (`-cdrom`)

The package README downloads them with `curl`. The kernel's shell has no
`curl`, and these hosts send no CORS headers, so a download from the tab only
works with a SLICC transport that isn't bound by CORS (slicc-extension or a
linked slicc-cli). Otherwise ask the user to download the image and put it in
the workspace. Before a long boot, check the file name or release page says
`x86`, `i386` or `i686`.

## Boot

```bash
v86 start -fda freedos722.img                     # floppy; prints the VM's pid
v86 start -n linux -kernel buildroot.bin -m 64    # a Linux kernel image
v86 start -n alp -cdrom alpine-virt-x86.iso -m 256
v86 start -n disk -hda disk.img -boot c           # a raw hard disk
v86 ls                                            # running VMs; --json for JSON
v86 stop -n linux                                 # power off; --force kills it
```

Each `v86 start -n NAME` starts one VM in a background process, so `ps` shows
it and `kill` powers it off. Every command takes `-n NAME` (default `vm0`;
letters, digits, `.`, `_` and `-`), and a name already running is refused.
`start` returns once the VM is up, or fails after 120 s. It needs at least
one of `-cdrom`, `-hda`, `-fda`, `-kernel` or `-state`.

| Option | Meaning |
|---|---|
| `-m MiB` | guest RAM, 8 to 512, default 128 |
| `-cdrom ISO`, `-hda IMG`, `-hdb IMG`, `-fda IMG` | CD, hard disks, floppy |
| `-boot a\|c\|d` | boot from floppy, disk or CD |
| `-kernel BZIMAGE [-initrd FILE] [-append CMDLINE]` | boot a Linux kernel directly |
| `-state FILE` | resume a state saved with `v86 state save` |
| `-net ne2k\|virtio[,relay=fetch]` | network card, with the HTTP relay |
| `-vga MiB` | video memory, 1 to 64, default 8 |
| `-acpi` | turn ACPI on |
| `-bios FILE`, `-vgabios FILE` | another BIOS than the bundled SeaBIOS |

## Look, then act

The VM doesn't take keyboard focus. Read the screen, act, read it again:

```bash
v86 text --wait 'login:' -t 120         # the text screen, once REGEX matches
v86 type 'root\n'                       # type text; \n is Enter
v86 key ctrl-alt-del                    # named keys and chords
v86 mouse move 20 -5                    # relative move
v86 mouse click right --double          # left, middle or right
v86 mouse --to 320,240                  # homes the pointer, then moves there
v86 screenshot screen.png               # the screen as a PNG
```

- `v86 text` prints the text-mode screen. It is cheaper than a screenshot and
  greppable. In graphics mode it prints nothing and says to use `screenshot`.
- `--wait REGEX` polls until the screen matches; `-t` is the timeout in
  seconds (default 60). On a timeout it prints the screen and exits 1.
- `type` and `serial --send` understand `\n`, `\r`, `\t`, `\e`, `\xHH` and
  `\\`. `type --delay MS` slows typing for guests that drop keys.
- Keys: `enter`, `tab`, `esc`, `backspace`, `space`, `delete`, `insert`,
  `home`, `end`, `pgup`, `pgdn`, the arrows, `f1` to `f12`, a letter or
  digit, with `ctrl-`, `alt-`, `shift-` or `super-` in front.
- `screenshot` writes a PNG of graphics or text mode. It needs a browser: on
  slicc-kernel's Node entry it refuses, so use `v86 text` there.
- Don't type right after `start`: wait for the prompt with `--wait`.

## Serial console

Linux guests with `console=ttyS0`, or one like Buildroot, talk on the serial
port:

```bash
v86 serial -n linux --wait '% $' -t 300           # wait for the shell prompt
v86 serial -n linux --send 'uname -m\n' --wait '% $'   # i686
v86 serial -n linux --tail 50                     # the last lines it wrote
```

With `--send`, `serial` prints only what the guest wrote after the send.
Without it, `--tail LINES` (default 25) shows the end of everything written.

## Saved states

```bash
v86 state save ready.bin                # the whole machine: RAM, devices, disks
v86 state load ready.bin                # back into the running VM
v86 start -n again -state ready.bin     # a new VM from it
```

Save a state after a slow boot or an install, and start later runs from it.
Resume a state with the same `-net` card it was saved with.

## Network

`-net ne2k,relay=fetch` (or `virtio,relay=fetch`) gives the guest plain HTTP
on port 80. The VM is 192.168.86.100, its router and DNS 192.168.86.1; a
Linux guest gets them with `udhcpc`, other guests need them set by hand. Each
request goes through slicc-kernel's `fetch`, upgraded to https except for
localhost, so it reaches what the page's network reaches. There is no raw TCP
or UDP, no other port and no inbound connection.

## Where state lives

The records of running VMs are in `~/.local/state/v86/run`
(`$XDG_STATE_HOME/v86/run` when that is set), or in `$XDG_RUNTIME_DIR/v86`
when that is set. v86 refuses those directories
unless they are yours and only you can write them.

## What doesn't work

- **Disks don't persist.** Writes to `-hda` or a floppy stay in the VM's
  memory; `v86 state save` keeps everything.
- **No `serve`.** Nothing streams the screen to a person yet; `v86
  screenshot` and `v86 text` show it.
- **No `-fs9p`.** v86's 9p filesystem loads over `XMLHttpRequest`, which
  slicc-kernel programs don't have.
- **No sound.** The speaker is off.
- **A reload ends every VM.** Save a state first to come back.
- **No x86_64.** A 64-bit kernel or ISO doesn't boot.

## Licence

v86 is by Fabian Hemmer and its contributors, BSD-2-Clause. The bundled BIOS
is v86's build of SeaBIOS 1.16.2, LGPL-3.0, shipped with its source. The
package's `THIRD-PARTY-NOTICES.md`, in `$(pnpm root -g)/@ai-ecoverse/js-v86/`,
lists every licence.
