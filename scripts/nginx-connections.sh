#!/usr/bin/env bash
# SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
# Copyright (c) 2026 Julian Zienert
#
# Lets nginx hold the connections of a large event. Debian's nginx.conf allows
# 768 connections per worker process, with one worker per CPU core, and every
# guest in a room holds two of them: the guest to nginx and nginx to the
# server. That ends at about 380 guests per core at most, for all rooms
# together.
#
# The script raises worker_connections (in events {}) to 8192, and
# worker_rlimit_nofile (top level) to 16384 or to twice the connections,
# whichever is more. A value that is higher already stays. It keeps a copy of
# nginx.conf, checks the result with `nginx -t` and reloads nginx. When the
# check fails, or the run stops before the check passed, the copy goes back.
# Every run checks and reloads, so a run after a failed reload still brings
# the values into nginx; a second run changes no file.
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
MIN_NOFILE=16384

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

# A directive's value as a number: 0 when it is missing, nothing when it is
# not a plain number (a variable, a suffix), which the script leaves alone.
number_of() {
    local value
    value=$(value_of "$1")
    case "$value" in
        unset) echo 0 ;;
        *[!0-9]*) echo "" ;;
        *) echo "$value" ;;
    esac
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

connections_now=$(number_of worker_connections)
nofile_now=$(number_of worker_rlimit_nofile)
# Every connection is an open file. A higher number of connections that is set
# already stays, and the open files follow it.
connections_final=$WANT_CONNECTIONS
if [ -n "$connections_now" ] && [ "$connections_now" -gt "$connections_final" ]; then
    connections_final=$connections_now
fi
want_nofile=$MIN_NOFILE
if [ $((2 * connections_final)) -gt "$want_nofile" ]; then
    want_nofile=$((2 * connections_final))
fi

raise_connections=0
raise_nofile=0
if [ -n "$connections_now" ] && [ "$connections_now" -lt "$WANT_CONNECTIONS" ]; then raise_connections=1; fi
if [ -n "$nofile_now" ] && [ "$nofile_now" -lt "$want_nofile" ]; then raise_nofile=1; fi

# Until `nginx -t` passes, a stop of any kind puts the copy back.
backup=""
edited=""
restore_needed=0
cleanup() {
    if [ "$restore_needed" -eq 1 ]; then
        cat "$backup" > "$CONF"
        echo "Stopped before nginx -t passed: the old file is back." >&2
    fi
    if [ -n "$edited" ]; then rm -f "$edited"; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

if [ "$raise_connections" -eq 1 ] || [ "$raise_nofile" -eq 1 ]; then
    if grep -Eq '^[[:space:]]*events[[:space:]]*\{.*\}' "$CONF"; then
        echo "$CONF has its events {} block on one line; set worker_connections by hand." >&2
        exit 1
    fi
    if ! grep -Eq '^[[:space:]]*events[[:space:]]*\{' "$CONF"; then
        echo "$CONF has no events {} block; set worker_connections by hand." >&2
        exit 1
    fi

    backup="$CONF.bak-$(date +%Y%m%d-%H%M%S)"
    cp -p "$CONF" "$backup"
    echo "Copy kept: $backup"

    edited=$(mktemp)
    awk -v want_conn="$WANT_CONNECTIONS" -v want_nofile="$want_nofile" \
        -v raise_conn="$raise_connections" -v raise_nofile="$raise_nofile" \
        -v has_conn="$([ "$connections_now" = 0 ] && echo 0 || echo 1)" \
        -v has_nofile="$([ "$nofile_now" = 0 ] && echo 0 || echo 1)" '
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
    restore_needed=1
    # Writing into the file keeps its owner and mode.
    cat "$edited" > "$CONF"
else
    echo "The file has these values already."
fi

if ! "$NGINX" -t; then
    if [ "$restore_needed" -eq 1 ]; then
        cat "$backup" > "$CONF"
        restore_needed=0
        echo "nginx -t failed: the old file is back, nothing changed." >&2
    else
        echo "nginx -t failed on the file as it is; nothing changed." >&2
    fi
    exit 1
fi
restore_needed=0
"$SYSTEMCTL" reload nginx

echo "Now in $CONF:"
report
echo "nginx reloaded."
