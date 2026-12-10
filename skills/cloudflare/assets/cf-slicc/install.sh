#!/bin/sh
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=${CF_USER_ROOT:-/opt/user}
DEST=${CF_WRAPPER:-/usr/local/bin/cf}
WANT=$(node -p 'require(process.argv[1]).dependencies.cf' "$HERE/../../package.json")
case "$WANT" in
  '' | *[!0-9A-Za-z.+-]*) echo "install: no cf version pinned in $HERE/../../package.json" >&2; exit 1 ;;
esac
HAVE=$(node -p 'require(process.argv[1]).version' "$ROOT/node_modules/cf/package.json" 2>/dev/null || true)
ADD=
if [ "$HAVE" != "$WANT" ]; then
  ADD="cd '$ROOT' && pnpm add --ignore-scripts cf@$WANT && "
fi
sudo sh -c "umask 022 && mkdir -p '$ROOT' && ${ADD}chmod -R u+rwX,go=rX '$ROOT' \
  && mkdir -p '$(dirname "$DEST")' && cp '$HERE/cf-wrapper.sh' '$DEST' \
  && chown 0:0 '$DEST' && chmod 755 '$DEST'"
"$DEST" --version
