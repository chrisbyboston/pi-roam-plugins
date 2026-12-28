#!/usr/bin/env bash
# Model-checks plugins/handoff-chat/spec/Sidequest.tla and asserts every mutant is refuted.
set -euo pipefail

SPEC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "$SPEC_DIR/../../../scripts/check-tla" "$SPEC_DIR"
