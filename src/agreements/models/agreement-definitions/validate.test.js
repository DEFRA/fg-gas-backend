import { describe, expect, it } from "vitest";
import { pmfAgreementDefinitionFixture } from "../../../../test/fixtures/pmf-agreement-definition.js";
import { validateAgreementDefinition } from "./validate.js";

const pmfAgreementDefinition = structuredClone(pmfAgreementDefinitionFixture);

describe("validateAgreementDefinition", () => {
  it("returns the validated definition when it is valid", () => {
    expect(validateAgreementDefinition(pmfAgreementDefinition)).toMatchObject({
      code: "pigs-might-fly",
    });
  });

  it("is entirely JSON serialisable", () => {
    expect(JSON.parse(JSON.stringify(pmfAgreementDefinition))).toEqual(
      pmfAgreementDefinition,
    );
  });

  it("throws an actionable error when the definition is missing required fields", () => {
    expect(() => validateAgreementDefinition({ code: "broken" })).toThrow(
      /Invalid agreement definition "broken"/,
    );
  });

  it("throws a 500-class error, since an invalid definition is a server config defect, not a client one", () => {
    try {
      validateAgreementDefinition({ code: "broken" });
      expect.unreachable("expected validateAgreementDefinition to throw");
    } catch (error) {
      expect(error.output.statusCode).toBe(500);
    }
  });

  it("throws when create.target does not match any state", () => {
    const definition = structuredClone(pmfAgreementDefinition);
    definition.create.target = "missing-state";

    expect(() => validateAgreementDefinition(definition)).toThrow(
      /"create.target" \("missing-state"\) does not match any key in "states"/,
    );
  });

  it("throws when there is no accepted state, whatever the grant calls its own", () => {
    const definition = structuredClone(pmfAgreementDefinition);
    definition.states.signed = definition.states.accepted;
    delete definition.states.accepted;

    expect(() => validateAgreementDefinition(definition)).toThrow(
      /"states.accepted" is required/,
    );
  });

  it.each([
    ["says the applicant sees it", { applicantVisible: true }],
    ["leaves the applicant seeing it by default", {}],
  ])(
    "throws when a state whose requirements can change %s",
    (_name, visibility) => {
      const definition = structuredClone(pmfAgreementDefinition);
      const { applicantVisible, ...offered } = definition.states.offered;
      definition.states.offered = {
        ...offered,
        ...visibility,
        requirementsEditable: true,
      };

      expect(() => validateAgreementDefinition(definition)).toThrow(
        /"states.offered.applicantVisible" must be false where requirementsEditable is true/,
      );
    },
  );

  it("accepts a state whose requirements can change that the applicant does not see", () => {
    const definition = structuredClone(pmfAgreementDefinition);
    definition.states.offered = {
      ...definition.states.offered,
      applicantVisible: false,
      requirementsEditable: true,
    };

    expect(() => validateAgreementDefinition(definition)).not.toThrow();
  });

  it("throws when an action target does not match any state", () => {
    const definition = structuredClone(pmfAgreementDefinition);
    definition.states.offered.on.accept.target = "also-missing";

    expect(() => validateAgreementDefinition(definition)).toThrow(
      /"states.offered.on.accept.target" \("also-missing"\) does not match any key in "states"/,
    );
  });

  it("throws when an action page does not match any page", () => {
    const definition = structuredClone(pmfAgreementDefinition);
    definition.states.offered.on.accept.page = "missing-page";

    expect(() => validateAgreementDefinition(definition)).toThrow(
      /"states.offered.on.accept.page" \("missing-page"\) does not match any key in "pages"/,
    );
  });

  it("reports every dangling reference at once, not just the first", () => {
    const definition = structuredClone(pmfAgreementDefinition);
    definition.create.target = "missing-state";
    definition.states.offered.on.accept.target = "also-missing";
    definition.states.offered.on.accept.page = "missing-page";

    try {
      validateAgreementDefinition(definition);
      expect.unreachable("expected validateAgreementDefinition to throw");
    } catch (error) {
      expect(error.message).toMatch(/create.target/);
      expect(error.message).toMatch(/states.offered.on.accept.target/);
      expect(error.message).toMatch(/states.offered.on.accept.page/);
    }
  });
});
