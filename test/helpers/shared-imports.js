import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

// What each service has of its own, imported by a shared file but not shared:
// its logger, its database client and its read timeout.
export const OWN_IMPORTS = Object.freeze([
  "../logger.js",
  "../mongo-client.js",
  "../read-timeout.js",
]);

const RELATIVE_IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+)["']/g;

const importsOf = (dir, name) =>
  [...readFileSync(join(dir, name), "utf8").matchAll(RELATIVE_IMPORT)].map(
    ([, specifier]) => specifier,
  );

// The relative imports of a shared file that are neither shared with it nor
// the service's own, as `file -> import`: a copy that imports them reads
// code the pin doesn't hold.
export const unpinnedImportsOf = (dir, shared) => {
  const pinned = new Set(shared.map((name) => resolve(dir, name)));

  return shared.flatMap((name) =>
    importsOf(dir, name)
      .filter(
        (specifier) =>
          !OWN_IMPORTS.includes(specifier) &&
          !pinned.has(resolve(dir, specifier)),
      )
      .map((specifier) => `${relative(dir, join(dir, name))} -> ${specifier}`),
  );
};
