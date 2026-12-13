import { afterEach, describe, expect, it, vi } from "vitest";
import { meterFor } from "./meter.js";
import { refusalOf } from "./refusal.js";
import { runFull } from "./run-full.js";

vi.mock("../logger.js");

const ESTIMATE_MS = 4000;
const RUN_MS = 5000;

const MAX_TIME_MS_EXPIRED = 50;

// A small source whose store sizes it slowly, then holds every find open
// until its time is up, as an owner does that is slow to answer.
const slowStore = () => {
  const find = vi.fn((_, { maxTimeMS }) => ({
    toArray: () =>
      new Promise((_resolve, reject) => {
        setTimeout(
          () =>
            reject(
              Object.assign(new Error("timed out"), {
                code: MAX_TIME_MS_EXPIRED,
              }),
            ),
          maxTimeMS,
        );
      }),
    close: vi.fn(),
  }));
  const estimatedDocumentCount = vi.fn(
    () =>
      new Promise((resolve) => {
        setTimeout(() => resolve(3), ESTIMATE_MS);
      }),
  );

  return { find, estimatedDocumentCount };
};

const sourceOf = (store) => ({
  name: "things",
  service: "Test",
  size: "small",
  store,
  collection: "things",
  time: "createdAt",
  answersAt: null,
  open: () => null,
  openPaths: [],
  paths: [{ path: "ref", type: "text" }],
});

const ROWS = {
  v: 4,
  source: "things",
  mode: "rows",
  columns: [{ path: "ref" }],
  where: null,
  unwind: [],
  groupBy: null,
  orderBy: null,
  limit: 50,
  positions: null,
};

afterEach(() => {
  vi.useRealTimers();
});

describe("runFull on a slow store", () => {
  it("gives the find only the time the estimate left", async () => {
    vi.useFakeTimers();

    const reads = slowStore();
    const store = { collection: () => reads };
    const meter = meterFor(Date.now() + RUN_MS);

    const ran = runFull(sourceOf(store), ROWS, meter, null).catch(
      (error) => error,
    );

    await vi.advanceTimersByTimeAsync(ESTIMATE_MS);

    expect(reads.find).toHaveBeenCalledTimes(1);
    expect(reads.find.mock.calls[0][1].maxTimeMS).toBe(RUN_MS - ESTIMATE_MS);

    await vi.advanceTimersByTimeAsync(RUN_MS - ESTIMATE_MS);

    expect(refusalOf(await ran)).toBe("TOO_SLOW");
  });

  it("refuses as too slow, finding nothing, when the estimate took all the time", async () => {
    vi.useFakeTimers();

    const reads = slowStore();
    const store = { collection: () => reads };
    const meter = meterFor(Date.now() + ESTIMATE_MS);
    const ran = runFull(sourceOf(store), ROWS, meter, null).catch(
      (error) => error,
    );

    await vi.advanceTimersByTimeAsync(ESTIMATE_MS);

    expect(refusalOf(await ran)).toBe("TOO_SLOW");
    expect(reads.find).not.toHaveBeenCalled();
  });
});
