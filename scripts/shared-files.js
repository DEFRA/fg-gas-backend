#!/usr/bin/env node
/**
 * The files fg-gas-backend and fg-cw-backend share, which must be the same in
 * both, by group. Each group's SHARED.sha256 pins a sha256 of each file, by its
 * name, and is the same file in both repos.
 *
 * - buckets: the list pages' engine, which both services run.
 * - rawBson: what Explore's query contract cuts previews with
 *   (fg-gas-backend's docs/explore-query-contract.md, "Previews"); GAS reads
 *   it as an owner sends it.
 *
 * Usage: npm run shared:hash, after changing a shared file in both repos; the
 * SHARED.sha256 files must then match the other repo's.
 */

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const HASH_FILE = "SHARED.sha256";

export const SHARED = Object.freeze({
  buckets: Object.freeze({
    dir: join(ROOT, "src/common/buckets"),
    files: Object.freeze([
      "bucket.js",
      "cursor.js",
      "engine.js",
      "error-key.js",
      "plan.js",
      "refs.js",
      "refusal.js",
    ]),
  }),
  rawBson: Object.freeze({
    dir: join(ROOT, "src/common/raw-bson"),
    files: Object.freeze([
      "bson-bytes.js",
      "bson-bytes.test.js",
      "document-start.js",
      "document-start.test.js",
    ]),
  }),
});

const sha256 = (dir, name) =>
  createHash("sha256")
    .update(readFileSync(join(dir, name)))
    .digest("hex");

export const presentHashes = ({ dir, files }) =>
  new Map(files.map((name) => [name, sha256(dir, name)]));

export const pinnedHashes = ({ dir }) =>
  new Map(
    readFileSync(join(dir, HASH_FILE), "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("  ").reverse()),
  );

const hashLines = (hashes) =>
  [...hashes].map(([name, hash]) => `${hash}  ${name}\n`).join("");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  Object.values(SHARED).forEach((group) =>
    writeFileSync(join(group.dir, HASH_FILE), hashLines(presentHashes(group))),
  );
}
