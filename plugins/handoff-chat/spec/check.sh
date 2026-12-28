#!/usr/bin/env bash
# Model-checks plugins/handoff-chat/spec/Sidequest.tla and asserts every mutant is refuted.
set -euo pipefail

SPEC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERSION=1.7.4
SHA256=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/tla2tools"
JAR="$CACHE/tla2tools-$VERSION.jar"

if [ ! -f "$JAR" ]; then
	mkdir -p "$CACHE"
	part="$(mktemp "$CACHE/download.XXXXXX")"
	trap 'rm -f "$part"' EXIT
	curl -fsSL -o "$part" "https://github.com/tlaplus/tlaplus/releases/download/v$VERSION/tla2tools.jar"
	echo "$SHA256  $part" | sha256sum --check --quiet
	mv "$part" "$JAR"
fi
echo "$SHA256  $JAR" | sha256sum --check --quiet

STATES="$(mktemp -d)"
trap 'rm -rf "$STATES" "${part:-}"' EXIT

tlc() {
	(cd "$SPEC_DIR" && java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -workers 1 -metadir "$STATES/$1" -config "$1" Sidequest.tla)
}

expect() {
	local out
	out="$(tlc "$1" 2>&1)" || true
	if ! grep -qF "$2" <<<"$out"; then
		printf 'error: %s: expected TLC to say "%s", got:\n%s\n' "$1" "$2" "$out" >&2
		exit 1
	fi
	echo "ok $1: $2"
}

expect Sidequest.cfg "Model checking completed. No error has been found."
expect MutantNoIdempotency.cfg "Invariant NoDuplicateRequestSession is violated."
expect MutantNoCleanup.cfg "Invariant NoOrphanPartialSession is violated."
expect MutantCascadePromoted.cfg "Action property CascadeRespectsPromotedAction is violated."
