// Copyright 2026 The Pied Piper Authors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// compression.js — piperchat v1.4 wire-body compression
//
// Adds zstd-with-shared-dictionary compression as a transparent layer
// underneath the v1.2 sealed-body envelope. Sender compresses plaintext
// JSON body *before* AES-256-GCM encryption; receiver decompresses *after*
// successful auth-tag verification. Crypto layer is unchanged.
//
// Compression descriptor is carried in the envelope `comp` field:
//   - omitted        → plaintext body (v1.0–1.3 compatible)
//   - "zstd-dict-v1" → zstd level 3 + piperchat-zstd-v1.dict
//   - "zstd-raw"     → zstd level 3, no dict
//
// Uses Node's built-in `zlib` zstd implementation (Node 22+). No native
// or wasm dependencies.
//
// Spec: docs/superpowers/specs/2026-05-16-piperchat-v1.4-zstd-dict-design.md

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const COMP_VERSION = 'zstd-dict-v1';
const COMP_RAW = 'zstd-raw';
const ZSTD_LEVEL = 3;

// ── dictionary loading ───────────────────────────────────────────────────────

let _cachedDict = null;
let _cachedDictPath = null;

/**
 * Load the v1 shared dictionary. Cached after first load.
 * Defaults to lib/dict/piperchat-zstd-v1.dict relative to this file.
 *
 * @param {string} [dictPath] - optional override
 * @returns {Buffer} 64KB dictionary
 */
function loadDict(dictPath) {
  const p = dictPath || path.join(__dirname, 'dict', 'piperchat-zstd-v1.dict');
  if (_cachedDict && _cachedDictPath === p) return _cachedDict;
  if (!fs.existsSync(p)) {
    throw new Error(`compression: dict not found at ${p}`);
  }
  _cachedDict = fs.readFileSync(p);
  _cachedDictPath = p;
  return _cachedDict;
}

// ── compress / decompress ────────────────────────────────────────────────────

/**
 * Compress a plaintext body with zstd + the v1 dictionary.
 *
 * @param {Buffer|string} plaintext - body bytes or UTF-8 string
 * @param {object} [opts]
 * @param {Buffer} [opts.dict] - dict override (defaults to v1 dict)
 * @param {number} [opts.level=3] - zstd compression level (1-22)
 * @returns {Buffer} compressed bytes
 */
function compressBody(plaintext, opts) {
  const o = opts || {};
  const input = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8');
  const dict = o.dict || loadDict();
  const level = typeof o.level === 'number' ? o.level : ZSTD_LEVEL;
  return zlib.zstdCompressSync(input, {
    params: { [zlib.constants.ZSTD_c_compressionLevel]: level },
    dictionary: dict,
  });
}

/**
 * Decompress a body that was compressed with zstd + the v1 dictionary.
 *
 * @param {Buffer} compressed - compressed bytes
 * @param {object} [opts]
 * @param {Buffer} [opts.dict] - dict override (defaults to v1 dict)
 * @returns {Buffer} plaintext bytes
 */
function decompressBody(compressed, opts) {
  const o = opts || {};
  const dict = o.dict || loadDict();
  return zlib.zstdDecompressSync(compressed, { dictionary: dict });
}

/**
 * Compress a plaintext body with raw zstd (no dictionary). Forward-compat
 * fallback for peers that have a different dict version.
 *
 * @param {Buffer|string} plaintext
 * @param {number} [level=3]
 * @returns {Buffer}
 */
function compressRaw(plaintext, level) {
  const input = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8');
  const lv = typeof level === 'number' ? level : ZSTD_LEVEL;
  return zlib.zstdCompressSync(input, {
    params: { [zlib.constants.ZSTD_c_compressionLevel]: lv },
  });
}

/**
 * Decompress raw zstd (no dictionary).
 *
 * @param {Buffer} compressed
 * @returns {Buffer}
 */
function decompressRaw(compressed) {
  return zlib.zstdDecompressSync(compressed);
}

// ── dispatch by comp descriptor ──────────────────────────────────────────────

/**
 * Apply the compression algorithm named by `comp`. Returns the plaintext
 * unchanged if `comp` is falsy.
 *
 * @param {Buffer|string} plaintext
 * @param {string|null|undefined} comp - one of "zstd-dict-v1", "zstd-raw", null
 * @returns {Buffer}
 */
function applyCompress(plaintext, comp) {
  if (!comp) return Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8');
  if (comp === COMP_VERSION) return compressBody(plaintext);
  if (comp === COMP_RAW) return compressRaw(plaintext);
  throw new Error(`compression: unsupported comp algorithm "${comp}"`);
}

/**
 * Invert applyCompress.
 *
 * @param {Buffer} bytes - compressed (or plaintext) bytes
 * @param {string|null|undefined} comp
 * @returns {Buffer} plaintext bytes
 */
function applyDecompress(bytes, comp) {
  if (!comp) return bytes;
  if (comp === COMP_VERSION) return decompressBody(bytes);
  if (comp === COMP_RAW) return decompressRaw(bytes);
  throw new Error(`compression: unsupported comp algorithm "${comp}"`);
}

module.exports = {
  COMP_VERSION,
  COMP_RAW,
  loadDict,
  compressBody,
  decompressBody,
  compressRaw,
  decompressRaw,
  applyCompress,
  applyDecompress,
};
