import { describe, expect, it } from "vitest";
import {
  AgreementLifecycle,
  defaultAgreementLifecycle,
} from "./agreement-lifecycle.js";
import { IncompleteAgreementRequirementsError } from "./incomplete-agreement-requirements.error.js";
import { InvalidAgreementTransitionError } from "./invalid-agreement-transition.error.js";
import { Requirement } from "./requirement.js";

describe("AgreementLifecycle", () => {
  const lifecycle = new AgreementLifecycle();

  it("resolves the initial state", () => {
    expect(lifecycle.getInitialState()).toBe("offered");
  });

  it("resolves the available actions for the current state", () => {
    expect(lifecycle.getAvailableActions("offered")).toEqual([
      "accept",
      "withdraw",
      "cancel",
    ]);
  });

  it("resolves no available actions for a terminal state", () => {
    expect(lifecycle.getAvailableActions("terminated")).toEqual([]);
  });

  it("resolves the target state for a valid action", () => {
    expect(lifecycle.resolveAction("offered", "accept").transition).toEqual({
      from: "offered",
      action: "accept",
      target: "accepted",
    });
  });

  it("resolves an action preparation page", () => {
    const configured = new AgreementLifecycle({
      create: { target: "offered" },
      states: {
        offered: {
          on: {
            accept: { target: "accepted", page: "accept" },
          },
        },
        accepted: {},
      },
    });

    expect(configured.resolveAction("offered", "accept").preparationPage).toBe(
      "accept",
    );
  });

  it("resolves withdraw and cancel from offered", () => {
    expect(lifecycle.resolveAction("offered", "withdraw").transition).toEqual({
      from: "offered",
      action: "withdraw",
      target: "withdrawn",
    });
    expect(lifecycle.resolveAction("offered", "cancel").transition).toEqual({
      from: "offered",
      action: "cancel",
      target: "cancelled",
    });
  });

  it("resolves the configured action for a target state", () => {
    expect(
      lifecycle.resolveActionForTarget("offered", "withdrawn").transition,
    ).toEqual({
      from: "offered",
      action: "withdraw",
      target: "withdrawn",
    });
  });

  it("rejects a target without a configured transition", () => {
    expect(() =>
      lifecycle.resolveActionForTarget("accepted", "withdrawn"),
    ).toThrow(InvalidAgreementTransitionError);
  });

  it("rejects an ambiguous target", () => {
    const ambiguous = new AgreementLifecycle({
      create: { target: "offered" },
      states: {
        offered: {
          on: {
            withdraw: { target: "withdrawn" },
            forceWithdraw: { target: "withdrawn" },
          },
        },
        withdrawn: {},
      },
    });

    expect(() =>
      ambiguous.resolveActionForTarget("offered", "withdrawn"),
    ).toThrow('configures multiple actions targeting "withdrawn"');
  });

  it("resolves terminate from accepted", () => {
    expect(lifecycle.resolveAction("accepted", "terminate").transition).toEqual(
      {
        from: "accepted",
        action: "terminate",
        target: "terminated",
      },
    );
  });

  it("rejects an invalid transition with an actionable error", () => {
    expect(() => lifecycle.resolveAction("accepted", "accept")).toThrow(
      InvalidAgreementTransitionError,
    );

    try {
      lifecycle.resolveAction("accepted", "accept");
      expect.unreachable();
    } catch (error) {
      expect(error.from).toBe("accepted");
      expect(error.action).toBe("accept");
      expect(error.availableActions).toEqual(["terminate"]);
    }
  });

  it("rejects an action from a terminal state", () => {
    expect(() => lifecycle.resolveAction("withdrawn", "accept")).toThrow(
      InvalidAgreementTransitionError,
    );
  });

  it.each(["toString", "__proto__"])(
    "rejects inherited object property %s as an unavailable action",
    (action) => {
      expect(() => lifecycle.resolveAction("offered", action)).toThrow(
        InvalidAgreementTransitionError,
      );
    },
  );

  it("uses the default lifecycle definition by default", () => {
    expect(lifecycle.definition).toBe(defaultAgreementLifecycle);
  });

  it("treats an unknown state as an integrity failure", () => {
    try {
      lifecycle.getAvailableActions("unknown");
      expect.unreachable("expected available action resolution to fail");
    } catch (error) {
      expect(error.output.statusCode).toBe(500);
      expect(error.message).toBe(
        'Agreement lifecycle has unknown persisted state "unknown"',
      );
    }
  });
});

describe("AgreementLifecycle requirements gates", () => {
  const lifecycle = new AgreementLifecycle({
    create: { target: "draft" },
    states: {
      draft: {
        applicantVisible: false,
        requirementsEditable: true,
        on: {
          offer: { target: "offered" },
          cancel: { target: "cancelled" },
          review: { target: "review" },
        },
      },
      review: { applicantVisible: false },
      offered: { on: { accept: { target: "accepted" } } },
      accepted: {},
      cancelled: { applicantVisible: false },
    },
  });

  const requirement = (id, overrides = {}) =>
    new Requirement({ id, included: true, status: "complete", ...overrides });

  const draftWith = (requirementList) => ({
    agreementNumber: "SFI123456789",
    state: "draft",
    requirementList,
  });

  it.each([
    { state: "offered", visible: true, editable: false },
    { state: "draft", visible: false, editable: true },
    { state: "unknown", visible: true, editable: false },
  ])(
    "treats $state as applicant visible $visible and requirements editable $editable unless it says otherwise",
    ({ state, visible, editable }) => {
      expect(lifecycle.isApplicantVisible(state)).toBe(visible);
      expect(lifecycle.isRequirementsEditable(state)).toBe(editable);
    },
  );

  it("refuses a state the applicant sees while included requirements are incomplete", () => {
    const agreement = draftWith([
      requirement("requirement:1"),
      requirement("requirement:2", { status: "incomplete" }),
      requirement("requirement:3", { status: "incomplete" }),
    ]);

    try {
      lifecycle.assertRequirementsCompleteIn(agreement, "offered");
      expect.unreachable("expected incomplete requirements to be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(IncompleteAgreementRequirementsError);
      expect(error.agreementNumber).toBe("SFI123456789");
      expect(error.incompleteIds).toEqual(["requirement:2", "requirement:3"]);
      expect(error.message).toBe(
        'Agreement "SFI123456789" cannot be offered: requirements requirement:2, requirement:3 are incomplete',
      );
    }
  });

  it.each(["draft", "cancelled", "review"])(
    "lets incomplete requirements stay in %s, which the applicant does not see",
    (target) => {
      const agreement = draftWith([
        requirement("requirement:1", { status: "incomplete" }),
      ]);

      expect(() =>
        lifecycle.assertRequirementsCompleteIn(agreement, target),
      ).not.toThrow();
    },
  );

  it("refuses the applicant's state after a hidden state the requirements cannot change in", () => {
    const inReview = {
      ...draftWith([requirement("requirement:1", { status: "incomplete" })]),
      state: "review",
    };

    expect(() =>
      lifecycle.assertRequirementsCompleteIn(inReview, "offered"),
    ).toThrow(IncompleteAgreementRequirementsError);
  });

  it("refuses incomplete requirements in any state the applicant sees, not only on leaving an editable one", () => {
    expect(() =>
      lifecycle.assertRequirementsCompleteIn(
        {
          state: "offered",
          requirementList: [
            requirement("requirement:1", { status: "incomplete" }),
          ],
        },
        "accepted",
      ),
    ).toThrow(IncompleteAgreementRequirementsError);
  });

  it("ignores excluded requirements", () => {
    const agreement = draftWith([
      requirement("requirement:1"),
      requirement("requirement:2", { included: false, status: "incomplete" }),
    ]);

    expect(() =>
      lifecycle.assertRequirementsCompleteIn(agreement, "offered"),
    ).not.toThrow();
  });

  it("lets an agreement without requirements into any state", () => {
    expect(() =>
      lifecycle.assertRequirementsCompleteIn(draftWith([]), "offered"),
    ).not.toThrow();
  });
});
