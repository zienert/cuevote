#!/usr/bin/env bash
# SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
# Copyright (c) 2026 Julian Zienert
#
# Sandbox tests for nginx-connections.sh. It runs on a copy of Debian's
# nginx.conf in a throw-away directory; nginx and systemctl are stand-ins, so
# no real file or service is touched.
#
#   bash scripts/test-nginx-connections.sh
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
SCRIPT="$REPO/scripts/nginx-connections.sh"
BOX="$(mktemp -d)"
trap 'rm -rf "$BOX"' EXIT
CONF="$BOX/nginx.conf"
failures=0

check() {
    if eval "$2"; then
        echo "ok   $1"
    else
        echo "FAIL $1"
        failures=$((failures + 1))
    fi
}

# Debian's nginx.conf, cut down to the lines that matter here.
debian_conf() {
    cat > "$CONF" <<'EOF'
user www-data;
worker_processes auto;
pid /run/nginx.pid;
include /etc/nginx/modules-enabled/*.conf;

events {
	worker_connections 768;
	# multi_accept on;
}

http {
	sendfile on;
	include /etc/nginx/sites-enabled/*;
}
EOF
    fresh_box
}

fresh_box() {
    rm -f "$BOX"/nginx.conf.bak-* "$BOX/calls"
}

backups() {
    ls "$BOX"/nginx.conf.bak-* 2> /dev/null | wc -l | tr -d ' '
}

printf '#!/bin/sh\necho "$*" >> "%s/calls"\n' "$BOX" > "$BOX/systemctl"
printf '#!/bin/sh\necho "$*" >> "%s/calls"\nexit 1\n' "$BOX" > "$BOX/systemctl-bad"
printf '#!/bin/sh\nexit 0\n' > "$BOX/nginx-ok"
printf '#!/bin/sh\nexit 1\n' > "$BOX/nginx-bad"
# Stops the script the way Ctrl-C or a closed SSH session would, in the middle
# of its check.
printf '#!/bin/sh\nkill -TERM "$PPID"\nexit 0\n' > "$BOX/nginx-stop"
chmod +x "$BOX"/systemctl* "$BOX"/nginx-*

run() {
    NGINX_CONF="$CONF" NGINX_BIN="$BOX/$1" SYSTEMCTL_BIN="$BOX/${2:-systemctl}" \
        bash "$SCRIPT" > "$BOX/out" 2>&1
}

debian_conf
run nginx-ok
status=$?
check "raises Debian's 768 connections" '[ $status -eq 0 ] && grep -q "^	worker_connections 8192;$" "$CONF"'
check "adds the open-file limit at the top level" '[ "$(grep -n "^worker_rlimit_nofile 16384;$" "$CONF" | cut -d: -f1)" -lt "$(grep -n "^events {" "$CONF" | cut -d: -f1)" ]'
check "keeps every other line" '[ "$(grep -vc "worker_connections\|worker_rlimit_nofile" "$CONF")" -eq 13 ] && grep -q "# multi_accept on;" "$CONF"'
check "keeps a copy and reloads nginx once" '[ "$(backups)" -eq 1 ] && [ "$(cat "$BOX/calls")" = "reload nginx" ]'

fresh_box
cp "$CONF" "$BOX/raised"
run nginx-ok
status=$?
check "a second run changes no file but reloads" '[ $status -eq 0 ] && cmp -s "$BOX/raised" "$CONF" && [ "$(backups)" -eq 0 ] && [ "$(cat "$BOX/calls")" = "reload nginx" ]'

debian_conf
run nginx-ok systemctl-bad
status=$?
fresh_box
run nginx-ok
status2=$?
check "a run after a failed reload reloads again" '[ $status -ne 0 ] && [ $status2 -eq 0 ] && [ "$(cat "$BOX/calls")" = "reload nginx" ]'

debian_conf
cp "$CONF" "$BOX/before"
run nginx-bad
status=$?
check "a failed nginx -t puts the old file back" '[ $status -eq 1 ] && cmp -s "$BOX/before" "$CONF" && [ ! -f "$BOX/calls" ]'

debian_conf
run nginx-stop
status=$?
check "a stop before nginx -t passed puts the old file back" '[ $status -eq 130 ] && cmp -s "$BOX/before" "$CONF" && [ ! -f "$BOX/calls" ]'

debian_conf
sed 's/768/20000/' "$CONF" > "$BOX/higher" && cat "$BOX/higher" > "$CONF"
run nginx-ok
check "a higher value stays, with twice as many open files" 'grep -q "worker_connections 20000;" "$CONF" && grep -q "^worker_rlimit_nofile 40000;$" "$CONF"'

debian_conf
printf 'worker_processes auto;\nevents { worker_connections 768; }\nhttp {\n}\n' > "$CONF"
cp "$CONF" "$BOX/oneline"
run nginx-ok
status=$?
check "leaves a one-line events block to the admin" '[ $status -eq 1 ] && cmp -s "$BOX/oneline" "$CONF" && [ "$(backups)" -eq 0 ]'

if [ "$failures" -gt 0 ]; then
    echo "$failures failed"
    exit 1
fi
echo "all passed"
