import { BSON } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import {
  isReadCut,
  isSizeFailure,
  isUnanswered,
  localCollection,
  localStore,
  readCut,
  sizeFailure,
  sizeTypeOf,
  storeOf,
  unanswered,
} from "./store.js";
import { startEnvelopeOf } from "./start-envelope.js";

vi.mock("../mongo-client.js", () => ({ db: {} }));

const cursorOf = (records) => ({
  toArray: async () => records,
  close: vi.fn(async () => {}),
  async *[Symbol.asyncIterator]() {
    yield* records;
  },
});

const viewOf = (records = []) => ({
  find: vi.fn(() => cursorOf(records)),
  aggregate: vi.fn(() => cursorOf(records)),
  countDocuments: vi.fn(async () => 3),
  estimatedDocumentCount: vi.fn(async () => 4),
});

const LONG = { note: "x".repeat(1000) };

describe("localCollection", () => {
  it("ends an aggregate at its limit, as an owner does", () => {
    const view = viewOf();

    localCollection(view).aggregate([{ $match: {} }], {
      limit: 7,
      hint: { _id: 1 },
    });

    expect(view.aggregate).toHaveBeenCalledWith(
      [{ $match: {} }, { $limit: 7 }],
      { hint: { _id: 1 } },
    );
  });

  it("passes a find, a count and a size on as they are", async () => {
    const view = viewOf();
    const collection = localCollection(view);

    collection.find({ a: 1 }, { limit: 2, raw: true });

    expect(view.find).toHaveBeenCalledWith({ a: 1 }, { limit: 2, raw: true });
    expect(await collection.countDocuments({}, { limit: 5 })).toBe(3);
    expect(await collection.estimatedDocumentCount({})).toBe(4);
  });

  it("cuts each record found to its start, as an owner sends it", async () => {
    const buf = BSON.serialize(LONG);
    const view = viewOf([buf]);
    const cursor = localCollection(view).find({}, { raw: true, preview: true });

    expect(view.find.mock.calls[0][1]).toEqual({ raw: true });
    expect(await cursor.toArray()).toEqual([startEnvelopeOf(buf)]);

    for await (const record of cursor) {
      expect(record).toEqual(startEnvelopeOf(buf));
    }

    await cursor.close();
  });

  it("cuts the document an aggregate names in each result", async () => {
    const result = BSON.serialize({ k: 1, d: LONG });
    const [cut] = await localCollection(viewOf([result]))
      .aggregate([], { raw: true, preview: { field: "d" } })
      .toArray();

    expect(BSON.serialize(BSON.deserialize(cut).d)).toEqual(
      startEnvelopeOf(BSON.serialize(LONG)),
    );
  });
});

describe("storeOf", () => {
  it("reads a source through its own store", () => {
    const store = { collection: vi.fn() };

    expect(storeOf({ store })).toBe(store);
    expect(storeOf({ store: localStore })).toBe(localStore);
  });

  it("never falls back on GAS's database for a source with none", () => {
    expect(() => storeOf({ name: "cases" })).toThrow(
      "Explore source cases has no store",
    );
  });
});

describe("how a read fails", () => {
  const sizeFailed = () =>
    Object.assign(new Error("x"), {
      code: 17124,
      errmsg:
        "PlanExecutor error :: caused by :: The argument to $size must be an array, but was of type: string",
    });

  it("names the type of a local $size failure, as mongod said it", async () => {
    const view = viewOf();

    view.find.mockReturnValue({
      toArray: async () => {
        throw sizeFailed();
      },
      close: vi.fn(),
    });

    const error = await localCollection(view)
      .find({}, {})
      .toArray()
      .catch((caught) => caught);

    expect(isSizeFailure(error)).toBe(true);
    expect(sizeTypeOf(error)).toBe("string");
    expect(error.errmsg).toBeUndefined();
  });

  it("passes any other failure of a local read on as it is", async () => {
    const view = viewOf();
    const failure = Object.assign(new Error("x"), { code: 2 });

    view.countDocuments.mockRejectedValue(failure);

    await expect(localCollection(view).countDocuments({})).rejects.toBe(
      failure,
    );
  });

  it("says a $size failure's type only where its store knows it", () => {
    expect(sizeTypeOf(sizeFailure("int"))).toBe("int");
    expect(sizeTypeOf(sizeFailure(null))).toBeNull();
  });

  it("marks a read cut short, and a store's failure to answer", () => {
    expect(isReadCut(readCut())).toBe(true);
    expect(isReadCut(new Error("x"))).toBe(false);
    expect(isUnanswered(unanswered(new Error("x")))).toBe(true);
    expect(isUnanswered(new Error("x"))).toBe(false);
  });
});
