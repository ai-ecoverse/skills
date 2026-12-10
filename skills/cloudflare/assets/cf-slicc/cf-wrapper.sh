#!/bin/sh
CF_BIN=${CF_BIN:-/opt/user/node_modules/cf/bin/cf}
if sealed placeholder CLOUDFLARE_API_TOKEN >/dev/null 2>&1; then
  exec fnox exec -- /usr/bin/node "$CF_BIN" "$@"
fi
exec /usr/bin/node "$CF_BIN" "$@"
