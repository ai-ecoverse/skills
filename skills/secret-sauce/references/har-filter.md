# HAR filters

## While recording: URL globs

`record` and `har-start` take `--filter <pattern>`: a Playwright URL glob or a bare origin,
matched against the whole request URL. It repeats; a leading `!` excludes, and an exclude wins.
A filter that contains `=>`, `function` or `;` is refused. A glob can't see the content type,
so pick the API's path or host:

| Want | Glob |
| --- | --- |
| REST under `/api/` | `'**/api/**'` |
| GraphQL endpoint | `'**/graphql*'` |
| A separate API host | `'https://api.example.com/**'` |
| Versioned paths | `'**/v1/**'` |
| Several at once | `'**/{api,graphql,rest}/**'` |
| All but analytics | `'!**/analytics/**'` |
| All but one host | `'!https://tracker.example'` |

Check the `entries` count in the `stopped` event. When it is 0, record again without
`--filter`: a wrong glob looks like an app without an API.

## Afterwards: by content type

When the traffic shares no pattern, record without `--filter` and list the API calls of the
finished HAR. `e.request.headers` and `e.response.headers` are arrays of `{name, value}`, not
maps: `headers['content-type']` is always undefined.

```js
const keep = (e) => {
  if (!e.response) return false;
  const { url } = e.request;
  const type = String(e.response.content?.mimeType ?? '').toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|css|map)(\?|$)/i.test(url)) return false;
  if (
    /(google-analytics|googletagmanager|googleadservices|doubleclick|segment\.io|mixpanel|sentry\.io|amplitude|hotjar|fullstory|clarity\.ms|facebook\.net|tiktok|redditstatic|reddit\.com|linkedin\.com\/px|datadoghq|taboola|outbrain)/i.test(
      url
    )
  )
    return false;
  if (/application\/([\w.+-]*json|graphql|x-www-form-urlencoded)/.test(type)) return true;
  return /\/(api|graphql|v\d+|rest)\b/i.test(url);
};

const har = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'));
for (const e of har.log.entries.filter(keep)) {
  console.log(e.response.status, e.request.method, e.request.url);
}
```

Run `d=$(mktemp -d)` (a new shell does not keep the recording's `$d`), save the script as
`"$d/api-calls.js"`, then run `node "$d/api-calls.js" <path from the stopped event>`.
