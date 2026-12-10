import { describe, expect, it } from "vitest";
import {
  SHARED,
  pinnedHashes,
  presentHashes,
} from "../../scripts/shared-files.js";
import { unpinnedImportsOf } from "../../test/helpers/shared-imports.js";

const SHARED_WITH =
  "These files are shared with fg-cw-backend and must change in both: make " +
  "the change in both, run npm run shared:hash in each, and check the " +
  "SHARED.sha256 files match.";

describe.each(Object.entries(SHARED))("the shared %s files", (_, group) => {
  it("match SHARED.sha256, file by file", () => {
    expect(Object.fromEntries(presentHashes(group)), SHARED_WITH).toEqual(
      Object.fromEntries(pinnedHashes(group)),
    );
  });

  it("import only pinned files, but the service's own", () => {
    expect(unpinnedImportsOf(group.dir, group.files)).toEqual([]);
  });
});
