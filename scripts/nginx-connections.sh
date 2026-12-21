#!/usr/bin/env bash
# SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
# Copyright (c) 2026 Julian Zienert
#
# Lets nginx hold the connections of a large event. Debian's nginx.conf allows
# 768 connections per worker process, with one worker per CPU core, and every
# guest in a room holds two of them: the guest to nginx and nginx to the
# server. That ends at about 380 guests per core, for all rooms together.
#
# The script raises worker_connections (in events {}) to 8192 and
# worker_rlimit_nofile (top level) to 16384. A value that is higher already
# stays. It keeps a copy of nginx.conf, checks the result with `nginx -t` and
# reloads nginx. When the check fails, the copy goes back and nothing changes.
# A second run finds nothing to do.
#
#   sudo bash scripts/nginx-connections.sh
#
# Tests point it elsewhere: NGINX_CONF (the file), NGINX_BIN and SYSTEMCTL_BIN
# (stand-ins for the two commands). Root is needed only for the real file.
set -euo pipefail

CONF="${NGINX_CONF:-/etc/nginx/nginx.conf}"
NGINX="${NGINX_BIN:-nginx}"
SYSTEMCTL="${SYSTEMCTL_BIN:-systemctl}"
WANT_CONNECTIONS=8192
WANT_NOFILE=16384

if [ -z "${NGINX_CONF:-}" ] && [ "$(id -u)" -ne 0 ]; then
    echo "Run this as root: sudo bash $0" >&2
    exit 2
fi
if [ ! -f "$CONF" ]; then
    echo "No $CONF found." >&2
    exit 2
fi

# The value of a directive that is not commented out, or "unset".
value_of() {
    local value
    value=$(sed -n -E "s/^[[:space:]]*$1[[:space:]]+([^;[:space:]]+)[[:space:]]*;.*/\1/p" "$CONF" | head -n 1)
    echo "${value:-unset}"
}

# Whether a directive is missing or set to a number below the one we want.
too_low() {
    local value
    value=$(value_of "$1")
    [ "$value" = unset ] && return 0
    case "$value" in
        *[!0-9]*) return 1 ;; # not a plain number: leave it alone
    esac
    [ "$value" -lt "$2" ]
}

report() {
    echo "CPU cores:            $(nproc 2>/dev/null || echo '?')"
    echo "worker_processes:     $(value_of worker_processes)"
    echo "worker_connections:   $(value_of worker_connections)"
    echo "worker_rlimit_nofile: $(value_of worker_rlimit_nofile)"
    local pid
    pid=$(pgrep -f 'cuevote-server/index.js' 2>/dev/null | head -n 1 || true)
    if [ -n "$pid" ] && [ -r "/proc/$pid/limits" ]; then
        echo "Server open files:    $(awk '/Max open files/ { print $4 }' "/proc/$pid/limits")"
    fi
}

echo "Now in $CONF:"
report

raise_connections=0
raise_nofile=0
too_low worker_connections "$WANT_CONNECTIONS" && raise_connections=1
too_low worker_rlimit_nofile "$WANT_NOFILE" && raise_nofile=1
if [ "$raise_connections" -eq 0 ] && [ "$raise_nofile" -eq 0 ]; then
    echo "Nothing to change."
    exit 0
fi

if ! grep -Eq '^[[:space:]]*events[[:space:]]*\{' "$CONF"; then
    echo "$CONF has no events {} block; set worker_connections by hand." >&2
    exit 1
fi

backup="$CONF.bak-$(date +%Y%m%d-%H%M%S)"
cp -p "$CONF" "$backup"
echo "Copy kept: $backup"

has_connections=0
has_nofile=0
[ "$(value_of worker_connections)" != unset ] && has_connections=1
[ "$(value_of worker_rlimit_nofile)" != unset ] && has_nofile=1

edited=$(mktemp)
trap 'rm -f "$edited"' EXIT
awk -v want_conn="$WANT_CONNECTIONS" -v want_nofile="$WANT_NOFILE" \
    -v raise_conn="$raise_connections" -v raise_nofile="$raise_nofile" \
    -v has_conn="$has_connections" -v has_nofile="$has_nofile" '
    # Set or add the two directives; every other line stays as it is.
    # [ \t] rather than [[:space:]]: older versions of mawk, the awk of
    # Debian, know no character classes. No quote marks in here.
    raise_nofile && !has_nofile && !added_nofile && /^[ \t]*events[ \t]*\{/ {
        print "worker_rlimit_nofile " want_nofile ";"
        added_nofile = 1
    }
    raise_conn && has_conn && /^[ \t]*worker_connections[ \t]+[0-9]+[ \t]*;/ {
        sub(/worker_connections[ \t]+[0-9]+/, "worker_connections " want_conn)
    }
    raise_nofile && has_nofile && /^[ \t]*worker_rlimit_nofile[ \t]+[0-9]+[ \t]*;/ {
        sub(/worker_rlimit_nofile[ \t]+[0-9]+/, "worker_rlimit_nofile " want_nofile)
    }
    { print }
    raise_conn && !has_conn && !added_conn && /^[ \t]*events[ \t]*\{/ {
        print "\tworker_connections " want_conn ";"
        added_conn = 1
    }
' "$CONF" > "$edited"
# Writing into the file keeps its owner and mode.
cat "$edited" > "$CONF"

if ! "$NGINX" -t; then
    cat "$backup" > "$CONF"
    echo "nginx -t failed: the old file is back, nothing changed." >&2
    exit 1
fi
"$SYSTEMCTL" reload nginx

echo "Now in $CONF:"
report
echo "nginx reloaded."
