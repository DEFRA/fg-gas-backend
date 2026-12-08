import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../common/logger.js";
import { buildBanner } from "./build-banner.js";

vi.mock("../../common/logger.js");

const application = {
  clientRef: "wood-1001",
  code: "woodland",
  currentStatus: "STATUS_PREPARING_CLAIM",
  identifiers: { sbi: "900000008" },
  phases: [
    {
      code: "PHASE_PRE_AWARD",
      answers: {
        applicant: { business: { name: "Example Woodland Holdings" } },
        landParcels: [{ parcelId: "AA0006" }],
        woodlandName: null,
        hectares: 40.25,
        confirmed: true,
      },
    },
  ],
};

const grantWith = (banner) => ({ pages: { claims: { details: { banner } } } });

const banner = {
  title: { text: "$.answers.applicant.business.name", type: "string" },
  summary: {
    scheme: {
      label: "Scheme",
      text: "Woodland Management Plan",
      type: "string",
    },
    sbi: { label: "SBI", text: "$.identifiers.sbi", type: "string" },
  },
};

const build = (grant) =>
  buildBanner({
    page: grant.pages?.claims,
    pageName: "claims",
    applicationContext: {
      clientRef: application.clientRef,
      code: application.code,
      identifiers: application.identifiers,
      answers: application.phases[0].answers,
    },
  });

describe("buildBanner", () => {
  beforeEach(() => {
    vi.mocked(logger.warn).mockClear();
  });

  it("resolves a reference to the answer it points at", async () => {
    const result = await build(grantWith(banner));

    expect(result.title).toEqual({
      text: "Example Woodland Holdings",
      type: "string",
    });
  });

  it("resolves each summary field, keeping its label", async () => {
    const { summary } = await build(grantWith(banner));

    expect(summary.sbi).toEqual({
      label: "SBI",
      text: "900000008",
      type: "string",
    });
  });

  // A scheme name that never varies is written as itself.
  it("leaves literal text alone", async () => {
    const { summary } = await build(grantWith(banner));

    expect(summary.scheme.text).toBe("Woodland Management Plan");
  });

  it("resolves a jsonata expression", async () => {
    const { title } = await build(
      grantWith({
        title: {
          text: "jsonata:$.clientRef & ' (' & $.identifiers.sbi & ')'",
          type: "string",
        },
      }),
    );

    expect(title.text).toBe("wood-1001 (900000008)");
  });

  // One missing answer is a gap in a header, not a reason to refuse the
  // entitlements underneath it.
  it("drops a field it cannot resolve and warns", async () => {
    const { summary, title } = await build(
      grantWith({
        title: { text: "$.answers.neverAsked.about", type: "string" },
        summary: {
          sbi: { label: "SBI", text: "$.identifiers.sbi", type: "string" },
          missing: {
            label: "Missing",
            text: "$.answers.nothing",
            type: "string",
          },
        },
      }),
    );

    expect(title).toBeUndefined();
    expect(summary.sbi.text).toBe("900000008");
    expect(summary.missing).toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });

  // A page headed by nothing tells a case officer less than an honest 404 does.
  it("refuses a page the grant configures no banner for", async () => {
    await expect(build({ code: "woodland", pages: undefined })).rejects.toThrow(
      'Grant configures no "claims" page',
    );
    await expect(
      build({ code: "woodland", pages: { payments: {} } }),
    ).rejects.toThrow(/configures no "claims" page/);
  });

  it("names the page it was asked for when refusing", async () => {
    await expect(
      buildBanner({
        page: undefined,
        pageName: "requirements",
        applicationContext: {},
      }),
    ).rejects.toThrow('Grant configures no "requirements" page');
  });

  it("refuses with a 404 rather than a server error", async () => {
    await expect(
      build({ code: "woodland", pages: undefined }),
    ).rejects.toMatchObject({ output: { statusCode: 404 } });
  });

  it("has an empty summary when the banner configures none", async () => {
    const result = await build(
      grantWith({ title: { text: "$.clientRef", type: "string" } }),
    );

    expect(result).toEqual({
      title: { text: "wood-1001", type: "string" },
      summary: {},
    });
  });

  it("drops a field whose reference resolves to a null answer", async () => {
    const { title, summary } = await build(
      grantWith({
        title: { text: "$.answers.woodlandName", type: "string" },
        summary: {
          woodland: {
            label: "Woodland",
            text: "$.answers.woodlandName",
            type: "string",
          },
          sbi: { label: "SBI", text: "$.identifiers.sbi", type: "string" },
        },
      }),
    );

    expect(title).toBeUndefined();
    expect(summary.woodland).toBeUndefined();
    expect(summary.sbi.text).toBe("900000008");
    expect(logger.warn).toHaveBeenCalled();
  });

  it.each([
    ["an object", "$.answers.applicant"],
    ["an array", "$.answers.landParcels"],
  ])("raises a reference that resolves to %s", async (_, text) => {
    await expect(
      build(grantWith({ title: { text, type: "string" } })),
    ).rejects.toMatchObject({ output: { statusCode: 500 } });
  });

  it("raises a malformed jsonata expression", async () => {
    await expect(
      build(
        grantWith({
          title: { text: "jsonata:$.clientRef &&&", type: "string" },
        }),
      ),
    ).rejects.toThrow();
  });

  it.each([
    ["a number", "$.answers.hectares", 40.25],
    ["a boolean", "$.answers.confirmed", true],
  ])("keeps a field resolving to %s", async (_, text, expected) => {
    const { summary } = await build(
      grantWith({
        title: { text: "$.clientRef", type: "string" },
        summary: { field: { label: "Field", text, type: "string" } },
      }),
    );

    expect(summary.field.text).toBe(expected);
  });
});
