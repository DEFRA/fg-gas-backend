import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// The pin of the shared Explore engine, which each upstream service carries
// a copy of; it ships with the rest of src/common/explore.
const SHARED_PIN = new URL(
  "../../common/explore/SHARED.sha256",
  import.meta.url,
);

// Which engine GAS runs: the sha256 of the pin's bytes, in lowercase hex, as
// each upstream answers its own beside its sources. An upstream whose engine
// is not this one is unavailable. Read once, as the file cannot change while
// the service runs.
export const engine = createHash("sha256")
  .update(readFileSync(SHARED_PIN))
  .digest("hex");
