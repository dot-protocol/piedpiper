#!/usr/bin/env bash
# piperchat-zstd-v1.dict trainer
#
# Trains a zstd dictionary on a piperchat message JSONL corpus and writes
# the dict binary to lib/dict/piperchat-zstd-v1.dict.
#
# Usage:
#   tools/dict-trainer/train.sh <corpus.jsonl> [maxdict_kb]
#
# Default maxdict = 64 KB (sweet spot for the current ~300KB corpus;
# see docs/superpowers/specs/2026-05-16-piperchat-v1.4-zstd-dict-design.md §8).

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

CORPUS_JSONL="${1:?usage: train.sh <corpus.jsonl> [maxdict_kb]}"
MAXDICT_KB="${2:-64}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "[dict-trainer] splitting corpus into per-message files in $WORK"
python3 "$HERE/split-corpus.py" "$CORPUS_JSONL" "$WORK"

OUT_DIR="$ROOT/lib/dict"
OUT_DICT="$OUT_DIR/piperchat-zstd-v1.dict"
mkdir -p "$OUT_DIR"

echo "[dict-trainer] training zstd dictionary (maxdict=${MAXDICT_KB}K)"
zstd --train "$WORK"/sample-*.json \
  --maxdict="${MAXDICT_KB}K" \
  -o "$OUT_DICT" \
  -q

ls -la "$OUT_DICT"
echo "[dict-trainer] dict size: $(wc -c <"$OUT_DICT") bytes"
echo "[dict-trainer] commit $OUT_DICT to git when satisfied"
