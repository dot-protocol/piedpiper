#!/usr/bin/env python3
"""Split a piperchat message JSONL corpus into one file per message.

zstd --train requires one sample per file. This script reads a JSONL file
where each line is a piperchat message envelope (or any JSON body) and
writes one numbered file per message into the output directory.

Usage:
    python3 split-corpus.py <input.jsonl> <output_dir>
"""

import json
import os
import sys
from pathlib import Path


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    src = Path(sys.argv[1])
    dst = Path(sys.argv[2])
    if not src.is_file():
        print(f"ERROR: {src} not a file", file=sys.stderr)
        return 1
    dst.mkdir(parents=True, exist_ok=True)

    n = 0
    bytes_total = 0
    for line in src.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            # Validate it parses as JSON; re-serialize so each sample is
            # canonical (consistent quoting / whitespace) and the dict
            # picks up structural patterns rather than serialization noise.
            obj = json.loads(line)
            canonical = json.dumps(obj, separators=(",", ":"), sort_keys=True)
        except json.JSONDecodeError:
            # If a line isn't valid JSON, use it raw (still useful for
            # textual patterns).
            canonical = line
        (dst / f"sample-{n:06d}.json").write_text(canonical)
        bytes_total += len(canonical)
        n += 1

    print(f"wrote {n} samples ({bytes_total} bytes, avg {bytes_total/max(n,1):.0f} B/sample)")
    print(f"output dir: {dst}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
