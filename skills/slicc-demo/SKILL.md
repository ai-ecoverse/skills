---
name: slicc-demo
description: "Gives an interactive tour of SLICC, the agent that runs in a browser tab. Opens a panel with 12 cards (cone, scoops, sprinkles, licks, skills, shell, trays, dips, linked computer, teleportation, secret sauce and a wildcard), explains the concept the user picks, and demonstrates it live with real commands. Use when the user wants to know what SLICC is or can do, is new to SLICC, or asks for a demo, a tour or an introduction. Triggers on 'what can you do', 'what is SLICC', 'explain SLICC', 'give me a demo', 'show me around', 'how does this work', 'what are scoops', 'what is a sprinkle', 'what is a lick', 'what is a dip', 'how do trays work', 'what is teleportation', and on licks from sprinkle:slicc-demo. Not for building a panel, setting up a schedule or doing other real work with these features."
allowed-tools: bash
---

# SLICC tour

The panel shows one card per concept. A click reaches you as a lick, and you answer in the panel
with `slicc-demo detail`. You are the cone that opens the panel, so you own it. Do the short demos
yourself.

If the user asks about a single concept and doesn't want a tour, answer in the chat from its
section in [references/concepts.md](references/concepts.md), without the panel.

## 1. Install the command

Run `slicc-demo topics`. If it prints the 12 topics, go to step 2. Otherwise:

- **`command not found`:** this skill is an npm package. Install its folder:
  `cd /opt/user && sudo pnpm add <this skill's folder>`. The user approves the `sudo`; in a root
  terminal, leave it out.
- **`bad interpreter`:** the command needs jsh. Ask the user to install **Node.js (jsh)** in the
  **Install / Update** panel, which `panel open updates` shows.

Then run `slicc-demo topics` again.

## 2. Open the panel

```bash
slicc-demo install && panel open sprinkle:slicc-demo
panel list | grep slicc-demo
```

The id shows as `sprinkle:cone/slicc-demo`, and its state must be `open`, `shown` or `active`. If `panel open` finds no such panel, wait two
seconds for SLICC to notice the new file, and try once more. Exit 3 means that no tab shows your
chat: ask the user to open it.

Tell the user in one sentence to pick a card, and end your turn. The next click wakes you.

## 3. Answer the clicks

Each click is a `<lick channel="sprinkle" source="sprinkle:cone/slicc-demo">` (with your own user
name in place of `cone`). Its text is the action,
and its body is the data:

| Action | Data | What to do |
| --- | --- | --- |
| `tell-me-more` | `{"topic": "Scoops"}` | explain the topic |
| `show-me` | `{"topic": "Scoops"}` | demonstrate it live |
| `wildcard` | `{"topics": ["Licks", "Dips"]}` | build something small that needs both |

The panel shows a spinner until you send text, so always answer, also when something fails.

First read the topic's section in [references/concepts.md](references/concepts.md): it has the
facts and a demo that works.

### Tell me more

Write two to four short paragraphs from the facts in that section, with one example that fits what
you know about the user. Don't add features that aren't there.

```bash
slicc-demo detail Scoops --tag "agent --async" --tag parallel <<'EOF'
A **scoop** is a helper I start when a job is long or can run next to others.

I hand it a complete brief with `agent --async`, and its report wakes me when it is done.
EOF
```

`**bold**`, `` `code` `` and blank lines are formatted; other Markdown and HTML shows as text. Each
call replaces the text and opens the drawer.

### Show me

1. Say what is about to happen: `slicc-demo detail Shell "Running a pipeline…"`.
2. Run the demo from the topic's section.
3. Check that it worked, then send the command and its real output to the panel. If it failed or
   needs something that isn't there, such as a connected browser, say that and what would fix it.
   Never show output you didn't get.
4. Remove what the demo made: files, crontab jobs, scoops and tabs.

A demo must not need a login, send a message or print a cookie, token or join URL.

### Wildcard

Send a teaser for the topic `Wildcard`, build one small thing that needs both concepts, check that
it works, and send what you built and how to try it.

```bash
slicc-demo detail Wildcard "**Licks + Dips.** Give me a minute…" --tag wildcard
```

## 4. End the tour

When the user is done, run `panel close sprinkle:slicc-demo`, and check with `crontab -l` and
`agent list` that no demo is left. Suggest one real task to try next. `rm -r ~/sprinkles/slicc-demo`
removes the panel from the rail.
