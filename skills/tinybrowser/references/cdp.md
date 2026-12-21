# Connect SLICC clients to TinyBrowser over CDP

The skill’s `text` and `screenshot` commands use TinyBrowser’s in-process Promise API (`@tinybrowser/wasm/promise`) and dispose of their browser after each call. The `playwright-cli` examples below use SLICC’s command from the slicc-cdp project. For Chrome DevTools Protocol (CDP) discovery, start a separate TinyBrowser session and keep it running while the clients connect.

## Start a Wasm session inside Seven

In one Seven terminal, run the packaged example. It opens a tab and prints a loopback HTTP URL with a dynamically assigned port. For a blank tab, omit the page URL. For a public URL, select a linked SLICC CLI network exit first.

```sh
cd /opt/user
node node_modules/@ai-ecoverse/tinybrowser/references/serve-cdp.mjs https://example.com/
```

In a second terminal **inside the same Seven**, set `SLICC_CDP_URL` to the URL printed by the example. For instance, if it printed `http://127.0.0.1:32770`, run the following.

```sh
export SLICC_CDP_URL=http://127.0.0.1:32770
playwright-cli --cdp "$SLICC_CDP_URL" tab-list
```

Look for the page URL and title in the tab list. The network exit carries the page’s outbound HTTP requests. The CDP listener is on the guest’s loopback. Press Ctrl-C in the first terminal when finished.

## Connect from JavaScript

Install `@ai-ecoverse/slicc-cdp` where the client runs. Inside Seven, use `cd /opt/user && pnpm add @ai-ecoverse/slicc-cdp@2.15.9`. With the same `SLICC_CDP_URL` set in that shell, run this from the install directory.

```sh
node --input-type=module -e '
  import { connect } from "@ai-ecoverse/slicc-cdp";
  const client = await connect({ url: process.env.SLICC_CDP_URL });
  try {
    console.log((await client.send("Browser.getVersion")).product);
    const { targetInfos } = await client.send("Target.getTargets");
    console.log(targetInfos.map(({ type, url }) => ({ type, url })));
  } finally {
    client.close();
  }'
```

Expect `tinybrowser/0.0.23` and a page target. With TinyBrowser 0.0.18, SLICC’s `playwright-cli` 2.15.9 listed the guest Wasm tab, but `snapshot` on an ordinary HTTP page exited 1 with `slicc can't keep seven's origin out of this target`. TinyBrowser 0.0.18 lacks methods required by the CLI’s origin guard, including `Inspector.enable` and `Network.setBypassServiceWorker`. TinyBrowser 0.0.20 answers both, from [TinyBrowser #482](https://github.com/tinybrowser-dev/tinybrowser/pull/482) and [TinyBrowser #483](https://github.com/tinybrowser-dev/tinybrowser/pull/483), but `snapshot` on an ordinary HTTP page has not been checked against 0.0.20 or later. Use the skill’s `text` and `screenshot` commands for those outputs.

## Start a native session on the host

On a host with Node and npm, the upstream `tinybrowser` package starts its own native daemon. Use a dedicated profile and copy the `url` field from its JSON output.

```sh
npx --yes tinybrowser@0.0.23 daemon start --profile slicc-docs
```

Run the tab-list or JavaScript example above **on that host**, using the daemon’s URL. For the JavaScript example, install the client in the host project with `npm install @ai-ecoverse/slicc-cdp@2.15.9` (Node 24+). When finished, stop that profile.

```sh
npx --yes tinybrowser@0.0.23 daemon stop --profile slicc-docs
```
