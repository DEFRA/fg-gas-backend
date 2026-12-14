import { describe, expect, it } from "vitest";
import { ChangeReason } from "./change-reason.js";

const refusedFor = (problem) =>
  expect.objectContaining({
    output: expect.objectContaining({
      statusCode: 422,
      payload: expect.objectContaining({
        errorCode: "INVALID_REQUIREMENT_NOTE",
        fieldErrors: [expect.objectContaining({ field: "note", problem })],
      }),
    }),
  });

const mandatory = new ChangeReason({
  label: "Explain this change",
  helpText: "You must include an explanation for auditing purposes.",
  mandatory: true,
});

describe("ChangeReason", () => {
  it("asks for an optional reason for change when the grant configures none", () => {
    const reason = new ChangeReason();

    expect(reason.comment).toEqual({
      label: "Reason for change",
      helpText: null,
      mandatory: false,
    });
    expect(reason.problem(undefined)).toBeNull();
  });

  it.each([undefined, null, "", "   "])(
    "takes an optional reason given as %j as no reason",
    (note) => {
      expect(
        new ChangeReason({ label: "Comment", mandatory: false }).problem(note),
      ).toBeNull();
    },
  );

  it("asks as the grant configures it, with no help text when it gives none", () => {
    expect(
      new ChangeReason({ label: "Comment", mandatory: false }).comment,
    ).toEqual({ label: "Comment", helpText: null, mandatory: false });
    expect(mandatory.comment).toEqual({
      label: "Explain this change",
      helpText: "You must include an explanation for auditing purposes.",
      mandatory: true,
    });
  });

  it.each([undefined, null, "", "   "])(
    "refuses a mandatory reason given as %j",
    (note) => {
      expect(mandatory.problem(note)).toEqual(refusedFor("required"));
    },
  );

  it("takes a mandatory reason of 500 characters", () => {
    expect(mandatory.problem("x".repeat(500))).toBeNull();
  });

  it("refuses a reason over 500 characters", () => {
    expect(mandatory.problem("x".repeat(501))).toEqual(
      expect.objectContaining({
        output: expect.objectContaining({
          payload: expect.objectContaining({
            fieldErrors: [
              { field: "note", problem: "tooLong", maxLength: 500 },
            ],
          }),
        }),
      }),
    );
  });

  it("asks for no reason when the grant configures none for the change", () => {
    const reason = new ChangeReason(null);

    expect(reason.comment).toBeNull();
    expect(reason.problem(undefined)).toBeNull();
    expect(reason.problem("")).toBeNull();
    expect(reason.problem("   ")).toBeNull();
    expect(() => reason.problem("Agreed")).toThrow(
      expect.objectContaining({
        output: expect.objectContaining({
          statusCode: 422,
          payload: expect.objectContaining({
            errorCode: "INVALID_REQUIREMENT_NOTE",
          }),
        }),
      }),
    );
  });
});
