import { Long } from "mongodb";
import { describe, expect, it } from "vitest";
import { eventDetailResponseSchema } from "../schemas/event-detail-response.schema.js";
import { toEventHistory } from "./map-event-history.js";

const at = (minute) =>
  new Date(Date.UTC(2026, 5, 16, 10, minute)).toISOString();

const attempt = (minute, message = "boom") => ({
  kind: "attempt",
  at: at(minute),
  name: "Error",
  message,
  stack: null,
});

const death = (minute) => ({ kind: "dead-lettered", at: at(minute) });

const redriven = (minute, by = "Ada") => ({
  kind: "redriven",
  at: at(minute),
  by,
});

const edited = (minute, before) => ({
  kind: "payload-edited",
  at: at(minute),
  by: "Ada",
  note: "typo",
  ...(before && { before }),
});

const historyFor = ({ history = [], ...overrides } = {}) =>
  toEventHistory(
    {
      publicationDate: at(0),
      completionDate: null,
      status: "DEAD_LETTER",
      event: { data: { a: 9 } },
      ...overrides,
    },
    history,
  );

describe("toEventHistory", () => {
  it("is the receipt alone until something has happened", () => {
    expect(historyFor()).toEqual([{ kind: "received", at: at(0) }]);
  });

  it("reads a receipt stored as a Date", () => {
    expect(historyFor({ publicationDate: new Date(at(0)) })).toEqual([
      { kind: "received", at: at(0) },
    ]);
  });

  it("is newest first, in stored order whatever the clocks said", () => {
    const history = [attempt(7), death(3), redriven(2), attempt(1)];

    expect(
      historyFor({ history, completionDate: at(0) }).map((entry) => [
        entry.kind,
        entry.at,
      ]),
    ).toEqual([
      ["delivered", at(0)],
      ["attempt", at(1)],
      ["redriven", at(2)],
      ["dead-lettered", at(3)],
      ["attempt", at(7)],
      ["received", at(0)],
    ]);
  });

  it("numbers the attempts across redrives", () => {
    const history = [attempt(1), attempt(2), death(2), redriven(3), attempt(4)];

    expect(
      historyFor({ history })
        .filter(({ kind }) => kind === "attempt")
        .map(({ number }) => number),
    ).toEqual([3, 2, 1]);
  });

  it("serves two attempts alike in every field as two", () => {
    expect(
      historyFor({ history: [attempt(1), attempt(1)] }).slice(0, 2),
    ).toEqual([
      { ...attempt(1), number: 2 },
      { ...attempt(1), number: 1 },
    ]);
  });

  it("names the platform where an operator gave no name", () => {
    const [entry] = historyFor({ history: [redriven(1, null)] });

    expect(entry.by).toBe("System");
  });

  it("serves a purge with its reason and note", () => {
    const purge = {
      kind: "purged",
      at: at(1),
      by: "Ada",
      reasonCode: "OTHER",
      note: null,
    };

    expect(historyFor({ history: [purge] })[0]).toEqual(purge);
  });

  it("serves a death whose time was never recorded", () => {
    expect(
      historyFor({ history: [{ kind: "dead-lettered", at: null }] })[0],
    ).toEqual({ kind: "dead-lettered", at: null });
  });

  describe("an edit's payloads", () => {
    const payload = (a) => ({ data: { a } });

    const diffsOf = (history) =>
      historyFor({ history })
        .filter(({ kind }) => kind === "payload-edited")
        .map(({ before, after }) => [before?.data.a, after?.data.a])
        .reverse();

    it("are what it replaced, and the next edit's or the payload now", () => {
      expect(
        diffsOf([
          edited(1, payload(0)),
          redriven(2),
          attempt(3),
          death(3),
          edited(4, payload(1)),
        ]),
      ).toEqual([
        [0, 1],
        [1, 9],
      ]);
    });

    it("are both absent where either was not kept", () => {
      const [last, aged, first] = historyFor({
        history: [edited(1, payload(0)), edited(2), edited(3, payload(2))],
      });

      expect(first).toEqual({ ...edited(1), before: null, after: null });
      expect(aged).toEqual({ ...edited(2), before: null, after: null });
      expect(last).toMatchObject({ before: payload(2), after: payload(9) });
    });

    it("hold their BSON numbers as an edit can send them back", () => {
      const [entry] = historyFor({
        history: [edited(1, { data: { a: Long.fromNumber(5) } })],
        event: { data: { a: Long.fromNumber(6) } },
      });

      expect(entry).toMatchObject({ before: payload(5), after: payload(6) });
    });
  });

  it.each([
    attempt(1),
    death(1),
    redriven(1),
    {
      kind: "purged",
      at: at(1),
      by: "Ada",
      reasonCode: "OTHER",
      note: null,
    },
    edited(1, { data: { a: 0 } }),
  ])("serves no stored field it does not name, on $kind", (entry) => {
    expect(historyFor({ history: [{ ...entry, extra: { a: 1 } }] })).toEqual(
      historyFor({ history: [entry] }),
    );
  });

  it("serves no payload kept as it was received", () => {
    const received = { data: { a: 0 } };
    const history = historyFor({ history: [{ ...edited(1), received }] });
    const { error } = eventDetailResponseSchema
      .extract("history")
      .validate(history);

    expect(history[0]).toEqual({ ...edited(1), before: null, after: null });
    expect(error).toBeUndefined();
  });

  it("invents no field that is missing", () => {
    const [entry] = historyFor({ history: [{ kind: "purged", at: at(1) }] });

    expect(entry).toMatchObject({
      by: undefined,
      reasonCode: undefined,
      note: undefined,
    });
  });

  it("refuses a kind it does not know", () => {
    expect(() =>
      historyFor({ history: [{ kind: "merged", at: at(1) }] }),
    ).toThrow(TypeError);
  });
});
