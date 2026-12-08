import { describe, expect, it } from "vitest";
import { availableTabsFor } from "./application-tabs.js";

const banner = { title: { text: "$.clientRef", type: "string" } };

describe("availableTabsFor", () => {
  it.each([
    [{}, []],
    [{ pages: { claims: { details: { banner } } } }, ["claims"]],
    [{ pages: { requirements: { details: {} } } }, []],
    [
      {
        pages: {
          requirements: { details: { banner } },
          claims: { details: { banner } },
        },
      },
      ["claims", "requirements"],
    ],
  ])("offers the tabs whose banner %j configures", (grant, tabs) => {
    expect(availableTabsFor(grant)).toEqual(tabs);
  });
});
