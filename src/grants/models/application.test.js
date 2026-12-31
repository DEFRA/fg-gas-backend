import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTestApplication,
  testPhase,
} from "../../../test/helpers/applications.js";
import { createTestGrant } from "../../../test/helpers/grants.js";
import { Agreement, AgreementStatus } from "./agreement.js";
import {
  Application,
  ApplicationPhase,
  ApplicationSource,
  ApplicationStage,
  ApplicationStatus,
  ApplicationVersion,
} from "./application.js";

describe("Application", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2021, 1, 1, 13));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("moveTo", () => {
    it("moves to a reachable target and returns the transition details", () => {
      const application = createTestApplication();
      const grant = createTestGrant();
      vi.setSystemTime(new Date("2021-02-02T13:00:00.000Z"));

      const result = application.moveTo(
        {
          phase: "PRE_AWARD",
          stage: "ASSESSMENT",
          status: "IN_REVIEW",
        },
        grant,
      );

      expect(result).toEqual({
        changed: true,
        previous: "PRE_AWARD:ASSESSMENT:APPLICATION_RECEIVED",
        new: "PRE_AWARD:ASSESSMENT:IN_REVIEW",
        processes: ["STORE_AGREEMENT_CASE"],
      });
      expect(application.currentPhase).toBe("PRE_AWARD");
      expect(application.currentStage).toBe("ASSESSMENT");
      expect(application.currentStatus).toBe("IN_REVIEW");
      expect(application.updatedAt).toBe("2021-02-02T13:00:00.000Z");
    });

    it("does nothing when the target is the current position", () => {
      const application = createTestApplication();
      const before = { ...application };
      const grant = createTestGrant();
      vi.setSystemTime(new Date("2021-02-02T13:00:00.000Z"));

      const result = application.moveTo(application.currentPosition(), grant);

      expect(result).toEqual({
        changed: false,
        previous: "PRE_AWARD:ASSESSMENT:APPLICATION_RECEIVED",
        new: "PRE_AWARD:ASSESSMENT:APPLICATION_RECEIVED",
        processes: [],
      });
      expect(application).toEqual(before);
    });

    it("rejects an unreachable target without mutating the application", () => {
      const application = createTestApplication();
      const before = { ...application };
      const grant = createTestGrant();
      vi.setSystemTime(new Date("2021-02-02T13:00:00.000Z"));

      expect(() =>
        application.moveTo(
          {
            phase: "PRE_AWARD",
            stage: "ASSESSMENT",
            status: "APPLICATION_REJECTED",
          },
          grant,
        ),
      ).toThrow(
        'Invalid transition from "PRE_AWARD:ASSESSMENT:APPLICATION_RECEIVED" to "PRE_AWARD:ASSESSMENT:APPLICATION_REJECTED"',
      );
      expect(application).toEqual(before);
    });
  });

  describe("isReplacementAllowed", () => {
    it("returns true when application fully qualified status is in amendablePositions", () => {
      const application = createTestApplication({
        currentStatus: "APPLICATION_AMEND",
        currentStage: "REVIEW_OFFER",
      });

      const amendablePositions = [
        "PRE_AWARD:REVIEW_APPLICATION:APPLICATION_AMEND",
        "PRE_AWARD:REVIEW_OFFER:APPLICATION_AMEND",
        "PRE_AWARD:CUSTOMER_AGREEMENT_REVIEW:APPLICATION_AMEND",
      ];

      expect(application.isReplacementAllowed(amendablePositions)).toBeTruthy();
    });

    it("returns false when application fully qualified status is not in amendablePositions", () => {
      const application = createTestApplication();

      const amendablePositions = [
        "PRE_AWARD:REVIEW_APPLICATION:APPLICATION_AMEND",
        "PRE_AWARD:REVIEW_OFFER:APPLICATION_AMEND",
        "PRE_AWARD:CUSTOMER_AGREEMENT_REVIEW:APPLICATION_AMEND",
      ];

      expect(application.isReplacementAllowed(amendablePositions)).toBeFalsy();
    });
  });

  describe("getActiveAgreement", () => {
    it("should return undefined if application has no agreements", () => {
      const application = createTestApplication();
      const agreement = application.getActiveAgreement();
      expect(agreement).toBeUndefined();
    });

    it("should get the active agreement", () => {
      const ag1 = new Agreement({
        agreementRef: "agreement-123",
        latestStatus: AgreementStatus.Offered,
        history: [],
      });
      const application = createTestApplication();
      application.addAgreement(ag1);
      const agreement = application.getActiveAgreement();
      expect(agreement).toEqual(ag1);
    });

    it("should get active agreement when other agreements are published", () => {
      const ag1 = new Agreement({
        agreementRef: "agreement-123",
        latestStatus: AgreementStatus.Rejected,
        history: [],
      });
      const ag2 = new Agreement({
        agreementRef: "agreement-567",
        latestStatus: AgreementStatus.Offered,
        history: [],
      });
      const application = createTestApplication();
      application.addAgreement(ag1);
      application.addAgreement(ag2);
      const agreement = application.getActiveAgreement();
      expect(agreement).toEqual(ag2);
    });
  });

  describe("getActiveAgreement with drafts", () => {
    it("treats a draft agreement as active", () => {
      const draft = new Agreement({
        agreementRef: "agreement-123",
        latestStatus: AgreementStatus.Draft,
        history: [],
      });
      const application = createTestApplication();
      application.addAgreement(draft);

      expect(application.getActiveAgreement()).toEqual(draft);
    });
  });

  describe("getDraftAgreement", () => {
    it("returns the draft agreement only", () => {
      const offered = new Agreement({
        agreementRef: "agreement-123",
        latestStatus: AgreementStatus.Offered,
        history: [],
      });
      const draft = new Agreement({
        agreementRef: "agreement-567",
        latestStatus: AgreementStatus.Draft,
        history: [],
      });
      const application = createTestApplication();
      application.addAgreement(offered);

      expect(application.getDraftAgreement()).toBeUndefined();

      application.addAgreement(draft);

      expect(application.getDraftAgreement()).toEqual(draft);
    });
  });

  describe("getAcceptedAgreement", () => {
    it("should return undefined if application has no agreements", () => {
      const application = createTestApplication();
      const agreement = application.getAcceptedAgreement();
      expect(agreement).toBeUndefined();
    });

    it("should get the accepted agreement", () => {
      const ag1 = new Agreement({
        agreementRef: "agreement-123",
        latestStatus: AgreementStatus.Accepted,
        history: [],
      });
      const application = createTestApplication();
      application.addAgreement(ag1);
      const agreement = application.getAcceptedAgreement();
      expect(agreement).toEqual(ag1);
    });

    it("should return undefined when no accepted agreements exist", () => {
      const ag1 = new Agreement({
        agreementRef: "agreement-123",
        latestStatus: AgreementStatus.Offered,
        history: [],
      });
      const application = createTestApplication();
      application.addAgreement(ag1);
      const agreement = application.getAcceptedAgreement();
      expect(agreement).toBeUndefined();
    });
  });

  it("approves application", () => {
    const application = createTestApplication();

    application.approve();

    expect(application.currentStatus).toBe(ApplicationStatus.Approved);
    expect(application.updatedAt).toBe("2021-02-01T13:00:00.000Z");
  });

  it("throws an error when approving an already approved application", () => {
    const application = createTestApplication({
      currentStatus: ApplicationStatus.Approved,
    });

    expect(() => {
      application.approve();
    }).toThrowError(
      'Application with clientRef "application-1" and code "grant-1" is already approved',
    );
  });

  it("creates a new Application", () => {
    const application = createTestApplication();

    expect(application).toEqual({
      currentPhase: ApplicationPhase.PreAward,
      currentStage: ApplicationStage.Assessment,
      currentStatus: ApplicationStatus.Received,
      clientRef: "application-1",
      code: "grant-1",
      createdAt: "2021-02-01T13:00:00.000Z",
      submittedAt: "2021-01-01T00:00:00.000Z",
      updatedAt: "2021-02-01T13:00:00.000Z",
      originalConfigVersion: "1.0.0",
      currentConfigVersion: "1.0.0",
      agreements: {},
      identifiers: {
        sbi: "sbi-1",
        frn: "frn-1",
        crn: "crn-1",
      },
      metadata: {
        defraId: "defraId-1",
      },
      phases: [
        {
          code: ApplicationPhase.PreAward,
          versions: [
            {
              version: 1,
              source: ApplicationSource.Customer,
              submittedAt: "2021-01-01T00:00:00.000Z",
              configVersion: "1.0.0",
              answers: {
                answer1: "test",
              },
            },
          ],
        },
      ],
    });
  });

  it("adds an agreement to an application", () => {
    const application = createTestApplication();

    const agreement = Agreement.new({
      agreementRef: "agreement-1",
      date: "2021-02-01T13:00:00.000Z",
    });

    application.addAgreement(agreement);

    expect(application.agreements).toEqual({
      "agreement-1": agreement,
    });
  });

  it("throws an error when adding a duplicate agreement to an application", () => {
    const application = createTestApplication();

    const agreement = Agreement.new({
      agreementRef: "agreement-1",
      date: "2021-02-01T13:00:00.000Z",
    });

    application.addAgreement(agreement);

    expect(() => {
      application.addAgreement(agreement);
    }).toThrowError(
      'Agreement "agreement-1" already exists on application "application-1"',
    );
  });

  it("accepts an agreement on an application", () => {
    const application = createTestApplication();

    const agreement = Agreement.new({
      agreementRef: "agreement-1",
      date: "2021-02-01T13:00:00.000Z",
    });

    application.addAgreement(agreement);
    application.acceptAgreement("agreement-1", {
      acceptedDate: "2021-02-02T14:00:00.000Z",
      startDate: "2021-03-02T14:00:00.000Z",
      endDate: "2022-02-02T14:00:00.000Z",
    });

    const ag = application.getAgreement("agreement-1");
    expect(ag.latestStatus).toBe(AgreementStatus.Accepted);

    expect(ag.acceptedDate).toBe("2021-02-02T14:00:00.000Z");
    expect(ag.startDate).toBe("2021-03-02T14:00:00.000Z");
    expect(ag.endDate).toBe("2022-02-02T14:00:00.000Z");
  });

  it("throws an error when accepting a non-existent agreement", () => {
    const application = createTestApplication();

    expect(() => {
      application.acceptAgreement(
        "non-existent-agreement",
        "2021-02-02T14:00:00.000Z",
      );
    }).toThrowError(
      'Agreement "non-existent-agreement" does not exist on application "application-1"',
    );
  });

  it("withdraws an agreement on an application", () => {
    const application = createTestApplication();

    const agreement = Agreement.new({
      agreementRef: "agreement-1",
      date: "2021-02-01T13:00:00.000Z",
    });

    application.addAgreement(agreement);

    expect(application.currentStatus).toBe(ApplicationStatus.Received);
    expect(application.getAgreement("agreement-1").latestStatus).toBe(
      AgreementStatus.Offered,
    );

    application.withdrawAgreement("agreement-1", "2021-02-03T15:00:00.000Z");

    expect(application.getAgreement("agreement-1").latestStatus).toBe(
      AgreementStatus.Withdrawn,
    );
  });

  it("cancels an agreement on an application", () => {
    const application = createTestApplication();

    const agreement = Agreement.new({
      agreementRef: "agreement-1",
      date: "2021-02-01T13:00:00.000Z",
    });

    application.addAgreement(agreement);

    expect(application.getAgreement("agreement-1").latestStatus).toBe(
      AgreementStatus.Offered,
    );

    application.cancelAgreement("agreement-1", "2021-02-03T15:00:00.000Z");

    expect(application.getAgreement("agreement-1").latestStatus).toBe(
      AgreementStatus.Cancelled,
    );
  });

  it("offers a draft agreement on an application", () => {
    const application = createTestApplication();
    application.addAgreement(
      Agreement.new({
        agreementRef: "agreement-1",
        date: "2021-02-01T13:00:00.000Z",
        status: "draft",
      }),
    );

    application.offerAgreement("agreement-1", "2021-02-03T15:00:00.000Z");

    expect(application.getAgreement("agreement-1").latestStatus).toBe(
      AgreementStatus.Offered,
    );
    expect(application.updatedAt).toBe("2021-02-01T13:00:00.000Z");
  });

  it("throws an error when offering a non-existent agreement", () => {
    const application = createTestApplication();

    expect(() =>
      application.offerAgreement("non-existent-agreement", "2021-02-03"),
    ).toThrowError(
      'Agreement "non-existent-agreement" does not exist on application "application-1"',
    );
  });

  it("throws an error when cancelling a non-existent agreement", () => {
    const application = createTestApplication();

    expect(() => {
      application.cancelAgreement(
        "non-existent-agreement",
        "2021-02-03T15:00:00.000Z",
      );
    }).toThrowError(
      'Agreement "non-existent-agreement" does not exist on application "application-1"',
    );
  });

  it("withdraws an application", () => {
    const application = createTestApplication();

    application.withdraw();

    expect(application.currentStatus).toBe(ApplicationStatus.Withdrawn);
    expect(application.updatedAt).toBe("2021-02-01T13:00:00.000Z");
  });

  it("throws an error when withdrawing a non-existent agreement", () => {
    const application = createTestApplication();

    expect(() => {
      application.withdrawAgreement(
        "non-existent-agreement",
        "2021-02-03T15:00:00.000Z",
      );
    }).toThrowError(
      'Agreement "non-existent-agreement" does not exist on application "application-1"',
    );
  });

  it("terminates an agreement", () => {
    const application = createTestApplication();

    const agreement = Agreement.new({
      agreementRef: "agreement-1",
      date: "2021-02-01T13:00:00.000Z",
    });

    application.addAgreement(agreement);
    application.acceptAgreement("agreement-1", {
      acceptedDate: "2021-02-02T14:00:00.000Z",
      startDate: "2021-03-02T14:00:00.000Z",
      endDate: "2022-02-02T14:00:00.000Z",
    });

    application.terminateAgreement("agreement-1", "2021-06-01T00:00:00.000Z");

    expect(application.getAgreement("agreement-1").latestStatus).toBe(
      AgreementStatus.Terminated,
    );
  });

  it("throws an error when terminating a non-existent agreement", () => {
    const application = createTestApplication();

    expect(() => {
      application.terminateAgreement(
        "non-existent-agreement",
        "2021-06-01T00:00:00.000Z",
      );
    }).toThrowError(
      'Agreement "non-existent-agreement" does not exist on application "application-1"',
    );
  });

  it("gets the fully qualified status", () => {
    const application = createTestApplication();

    expect(application.getFullyQualifiedStatus()).toBe(
      `${ApplicationPhase.PreAward}:${ApplicationStage.Assessment}:${ApplicationStatus.Received}`,
    );
  });

  it("gets the current position by part", () => {
    const application = createTestApplication();

    expect(application.currentPosition()).toEqual({
      phase: ApplicationPhase.PreAward,
      stage: ApplicationStage.Assessment,
      status: ApplicationStatus.Received,
    });
  });

  it("returns null when getting a non-existent agreement", () => {
    const application = createTestApplication();

    expect(application.getAgreement("non-existent-agreement")).toBe(null);
  });

  it("returns empty array when no agreements exist", () => {
    const application = createTestApplication();

    const agreementsData = application.getAgreementsData();

    expect(agreementsData).toEqual([]);
  });

  it("returns array with single agreement data", () => {
    const application = createTestApplication();

    const agreement = Agreement.new({
      agreementRef: "agreement-1",
      date: "2021-02-01T13:00:00.000Z",
    });

    application.addAgreement(agreement);

    const agreementsData = application.getAgreementsData();

    expect(agreementsData).toEqual([
      {
        agreementRef: "agreement-1",
        agreementStatus: AgreementStatus.Offered,
        createdAt: "2021-02-01T13:00:00.000Z",
        updatedAt: "2021-02-01T13:00:00.000Z",
      },
    ]);
  });

  it("returns array with multiple agreements data", () => {
    const application = createTestApplication();

    const agreement1 = Agreement.new({
      agreementRef: "agreement-1",
      date: "2021-02-01T13:00:00.000Z",
    });

    const agreement2 = Agreement.new({
      agreementRef: "agreement-2",
      date: "2021-02-02T14:00:00.000Z",
    });

    application.addAgreement(agreement1);
    application.addAgreement(agreement2);

    const agreementsData = application.getAgreementsData();

    expect(agreementsData).toHaveLength(2);
    expect(agreementsData).toEqual(
      expect.arrayContaining([
        {
          agreementRef: "agreement-1",
          agreementStatus: AgreementStatus.Offered,
          createdAt: "2021-02-01T13:00:00.000Z",
          updatedAt: "2021-02-01T13:00:00.000Z",
        },
        {
          agreementRef: "agreement-2",
          agreementStatus: AgreementStatus.Offered,
          createdAt: "2021-02-02T14:00:00.000Z",
          updatedAt: "2021-02-01T13:00:00.000Z",
        },
      ]),
    );
  });

  it("includes correct createdAt from agreement history", () => {
    const application = createTestApplication();

    const agreement = Agreement.new({
      agreementRef: "agreement-1",
      date: "2021-02-01T13:00:00.000Z",
    });

    application.addAgreement(agreement);

    const agreementsData = application.getAgreementsData();

    expect(agreementsData[0].createdAt).toBe("2021-02-01T13:00:00.000Z");
    expect(agreementsData[0].createdAt).toBe(agreement.history[0].createdAt);
  });

  it("includes updated status after agreement state change", () => {
    const application = createTestApplication();

    const agreement = Agreement.new({
      agreementRef: "agreement-1",
      date: "2021-02-01T13:00:00.000Z",
    });

    application.addAgreement(agreement);
    application.acceptAgreement("agreement-1", "2021-02-02T14:00:00.000Z");

    const agreementsData = application.getAgreementsData();

    expect(agreementsData[0].agreementStatus).toBe(AgreementStatus.Accepted);
    expect(agreementsData[0].createdAt).toBe("2021-02-01T13:00:00.000Z");
    expect(agreementsData[0].updatedAt).toBe("2021-02-01T13:00:00.000Z");
  });

  it("returns correct data for multiple agreements with different statuses", () => {
    const application = createTestApplication();

    const agreement1 = Agreement.new({
      agreementRef: "agreement-1",
      date: "2021-02-01T13:00:00.000Z",
    });

    const agreement2 = Agreement.new({
      agreementRef: "agreement-2",
      date: "2021-02-02T14:00:00.000Z",
    });

    application.addAgreement(agreement1);
    application.addAgreement(agreement2);

    application.acceptAgreement("agreement-1", "2021-02-03T15:00:00.000Z");

    const agreementsData = application.getAgreementsData();

    expect(agreementsData).toHaveLength(2);

    const agreement1Data = agreementsData.find(
      (a) => a.agreementRef === "agreement-1",
    );
    const agreement2Data = agreementsData.find(
      (a) => a.agreementRef === "agreement-2",
    );

    expect(agreement1Data).toEqual({
      agreementRef: "agreement-1",
      agreementStatus: AgreementStatus.Accepted,
      createdAt: "2021-02-01T13:00:00.000Z",
      updatedAt: "2021-02-01T13:00:00.000Z",
    });

    expect(agreement2Data).toEqual({
      agreementRef: "agreement-2",
      agreementStatus: AgreementStatus.Offered,
      createdAt: "2021-02-02T14:00:00.000Z",
      updatedAt: "2021-02-01T13:00:00.000Z",
    });
  });

  describe("getAnswers", () => {
    it("returns the latest version's answers", () => {
      const application = createTestApplication();

      expect(application.getAnswers()).toEqual({ answer1: "test" });
    });

    it("returns the last entered phase's answers, without merging earlier phases", () => {
      const application = createTestApplication({
        phases: [
          testPhase(ApplicationPhase.PreAward, { preAward: "pre" }),
          testPhase("STAGE_TWO", { stageTwo: "two" }),
        ],
      });

      expect(application.getAnswers()).toEqual({ stageTwo: "two" });
    });

    it("returns the phase's current version, not an earlier one", () => {
      const current = new ApplicationVersion({
        version: 2,
        source: ApplicationSource.CustomerReturn,
        submittedAt: "2021-01-03T00:00:00.000Z",
        configVersion: "1.0.0",
        answers: { cost: 12000 },
      });
      const earlier = new ApplicationVersion({
        version: 1,
        source: ApplicationSource.Customer,
        submittedAt: "2021-01-01T00:00:00.000Z",
        configVersion: "1.0.0",
        answers: { cost: 10000 },
        supersededAt: "2021-01-02T00:00:00.000Z",
      });
      const application = createTestApplication({
        phases: [
          { code: ApplicationPhase.PreAward, versions: [current, earlier] },
        ],
      });

      expect(application.getAnswers()).toEqual({ cost: 12000 });
    });

    it("returns the latest answers when the current phase has none of its own", () => {
      const application = createTestApplication({ currentPhase: "CLAIM" });

      expect(application.getAnswers()).toEqual({ answer1: "test" });
    });

    it("returns an empty object when there are no phases", () => {
      const application = createTestApplication({ phases: [] });

      expect(application.getAnswers()).toEqual({});
    });
  });

  describe("referenceContext", () => {
    it("includes identity, position, identifiers and the latest version's answers", () => {
      const application = createTestApplication({
        currentPhase: "CLAIM",
        currentStage: "PREPARE_CLAIM",
        currentStatus: "PREPARING_CLAIM",
        phases: [
          testPhase(ApplicationPhase.PreAward, {
            applicant: { name: "Elmwood" },
            woodland: "Old",
          }),
          testPhase("CLAIM", { woodland: "New" }),
        ],
      });

      expect(application.referenceContext()).toEqual({
        clientRef: "application-1",
        code: "grant-1",
        phase: "CLAIM",
        stage: "PREPARE_CLAIM",
        status: "PREPARING_CLAIM",
        identifiers: { sbi: "sbi-1", frn: "frn-1", crn: "crn-1" },
        answers: { woodland: "New" },
      });
    });

    it("reads pre-award answers in a claim phase that stores none", () => {
      const application = createTestApplication({
        currentPhase: "CLAIM",
        phases: [
          testPhase(ApplicationPhase.PreAward, {
            applicant: { name: "Elmwood" },
          }),
        ],
      });

      expect(application.referenceContext().answers).toEqual({
        applicant: { name: "Elmwood" },
      });
    });

    it("uses empty objects when identifiers and phases are absent", () => {
      const application = new Application({
        clientRef: "application-1",
        code: "grant-1",
        phases: [],
      });

      expect(application.referenceContext()).toMatchObject({
        identifiers: {},
        answers: {},
      });
    });
  });

  describe("ApplicationVersion", () => {
    const props = {
      version: 1,
      source: ApplicationSource.Customer,
      submittedAt: "2021-01-01T00:00:00.000Z",
      configVersion: "1.0.0",
      answers: { cost: 10000 },
    };

    it("rejects a version it cannot hold", () => {
      expect(
        () => new ApplicationVersion({ ...props, source: "UNKNOWN" }),
      ).toThrowError(/^Invalid ApplicationVersion: "source" must be one of/);
    });

    it("starts a phase at v1 from the customer", () => {
      expect(
        ApplicationVersion.first({
          submittedAt: "2021-01-01T00:00:00.000Z",
          configVersion: "1.0.0",
          answers: { cost: 10000 },
        }),
      ).toEqual(props);
    });

    it("uses the time it was received when the submission has no submittedAt", () => {
      const version = ApplicationVersion.first({
        configVersion: "1.0.0",
        answers: {},
      });

      expect(version.submittedAt).toBe(new Date().toISOString());
    });

    it("records when it was superseded", () => {
      const version = new ApplicationVersion(props);

      version.supersede("2021-01-02T00:00:00.000Z");

      expect(version.supersededAt).toBe("2021-01-02T00:00:00.000Z");
    });

    it("is superseded now when no time is given", () => {
      const version = new ApplicationVersion(props);

      version.supersede();

      expect(version.supersededAt).toBe(new Date().toISOString());
    });

    it("refuses to be superseded twice", () => {
      const version = new ApplicationVersion({
        ...props,
        supersededAt: "2021-01-02T00:00:00.000Z",
      });

      expect(() => version.supersede()).toThrowError(
        expect.objectContaining({
          message:
            "Version 1 was already superseded at 2021-01-02T00:00:00.000Z",
          output: expect.objectContaining({ statusCode: 409 }),
        }),
      );
    });
  });

  describe("validation", () => {
    it("throws Boom.badRequest when required fields are missing", () => {
      expect(() => {
        // eslint-disable-next-line no-new
        new Application({
          currentPhase: ApplicationPhase.PreAward,
          currentStage: ApplicationStage.Assessment,
          currentStatus: ApplicationStatus.Received,
          // clientRef missing
          // code missing
          // phases missing
        });
      }).toThrowError(/Invalid Application:/);
    });

    it("throws Boom.badRequest listing all missing required fields", () => {
      expect(() => {
        // eslint-disable-next-line no-new
        new Application({
          currentPhase: ApplicationPhase.PreAward,
        });
      }).toThrowError(/Invalid Application:/);
    });
  });
});
