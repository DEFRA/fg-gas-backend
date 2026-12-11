import { MongoClient } from "mongodb";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { resetCwStub } from "../helpers/cw-stub.js";
import {
  OPERATOR,
  answers,
  refusalOf,
  requirementPath,
  requirementsDefinition,
  requirementsPath,
  sbi,
  seedRequirementsGrant,
} from "../helpers/requirements.js";
import { sendMessage } from "../helpers/sqs.js";
import { wreck } from "../helpers/wreck.js";

const CODE_PREFIX = "req-life-";
const SCENARIO_TIMEOUT = 60_000;

let client;
let db;
let agreements;
let versions;
let applications;
let outbox;
let code;

beforeAll(async () => {
  client = await MongoClient.connect(env.MONGO_URI);
  db = client.db();
  agreements = db.collection("agreements__agreements");
  versions = db.collection("agreements__versions");
  applications = db.collection("applications");
  outbox = db.collection("outbox");
});

const clearAgreements = () =>
  Promise.all([
    agreements.deleteMany({ code: { $regex: `^${CODE_PREFIX}` } }),
    versions.deleteMany({ "snapshot.code": { $regex: `^${CODE_PREFIX}` } }),
  ]);

afterAll(async () => {
  await clearAgreements();
  await client?.close();
});

// Requirements definitions are cached per grant version inside GAS, so every
// scenario publishes its own grant.
beforeEach(async () => {
  await resetCwStub();
  code = `${CODE_PREFIX}${randomUUID().slice(0, 8)}`;
  await seedRequirementsGrant(db, code);
});

const waitFor = (find) =>
  vi.waitUntil(find, { timeout: 20_000, interval: 200 });

const caseworkingUpdateTarget =
  "arn:aws:sns:eu-west-2:000000000000:gas__sns__update_case_status_fifo.fifo";

const position = (stage, status) => `PRE_AWARD:${stage}:${status}`;

const caseworkingMoves = (clientRef, previousStatus, currentStatus) =>
  sendMessage(env.GAS__SQS__UPDATE_STATUS_QUEUE_URL, {
    id: randomUUID(),
    traceparent: `requirements-lifecycle-${clientRef}`,
    type: "cloud.defra.local.fg-cw-backend.case.status.updated",
    source: "CW",
    data: {
      caseRef: clientRef,
      workflowCode: code,
      previousStatus,
      currentStatus,
    },
  });

const submit = (clientRef, previousClientRef) =>
  wreck.post(`/grants/${code}/applications`, {
    payload: {
      metadata: {
        clientRef,
        ...(previousClientRef && { previousClientRef }),
        submittedAt: new Date().toISOString(),
        sbi,
        frn: "3000000001",
        crn: "3000000002",
        defraId: "3000000003",
        configVersion: "1.0.0",
      },
      answers,
    },
  });

// Caseworking moves the case on, GAS drafts the agreement and the case moves
// to the fixture's tailoring status.
const draftAgreementFor = async (clientRef) => {
  await caseworkingMoves(
    clientRef,
    position("REVIEW_APPLICATION", "APPLICATION_RECEIVED"),
    position("REVIEW_APPLICATION", "DRAFT_AGREEMENT_GENERATING"),
  );
  const agreement = await waitFor(() =>
    agreements.findOne({ code, clientRef }),
  );
  await waitFor(() =>
    applications.findOne({
      code,
      clientRef,
      currentStatus: "REQUIREMENTS_REVIEW",
      [`agreements.${agreement.agreementNumber}.latestStatus`]: "DRAFT",
    }),
  );

  return agreement;
};

const submitAndDraft = async () => {
  const clientRef = `app-${randomUUID().slice(0, 8)}`;
  await submit(clientRef);

  return { clientRef, agreement: await draftAgreementFor(clientRef) };
};

const requestOffer = (clientRef) =>
  caseworkingMoves(
    clientRef,
    position("TAILOR_AGREEMENT", "REQUIREMENTS_REVIEW"),
    position("TAILOR_AGREEMENT", "OFFER_REQUESTED"),
  );

const waitForOffer = async ({ clientRef, agreementNumber }) => {
  await waitFor(() =>
    agreements.findOne({ agreementNumber, state: "offered" }),
  );
  await waitFor(() =>
    applications.findOne({
      code,
      clientRef,
      currentStatus: "AGREEMENT_OFFERED",
      [`agreements.${agreementNumber}.latestStatus`]: "OFFERED",
    }),
  );
};

const statusCommand = async (clientRef, agreementNumber, status) => {
  const _id = randomUUID();
  await outbox.insertOne({
    _id,
    publicationDate: new Date(),
    target: "internal:message-bus",
    event: {
      id: randomUUID(),
      type: "agreement.status.update",
      data: { agreementNumber, clientRef, code, status },
    },
    completionAttempts: 1,
    status: "PUBLISHED",
    claimedBy: null,
    claimExpiresAt: null,
    segregationRef: `${clientRef}-${code}`,
  });
  await waitFor(() => outbox.findOne({ _id, status: "COMPLETED" }));
};

const edit = (clientRef, id, payload) =>
  wreck.put(requirementPath(code, clientRef, id), {
    headers: OPERATOR,
    payload,
  });

const add = (clientRef, payload) =>
  wreck.post(requirementsPath(code, clientRef), {
    headers: OPERATOR,
    payload,
  });

const change = (clientRef, id, verb, payload) =>
  wreck.post(requirementPath(code, clientRef, id, `/${verb}`), {
    headers: OPERATOR,
    payload,
  });

const completeMissingValues = async (clientRef) => {
  await edit(clientRef, "requirement:8", {
    revision: 1,
    parameterValues: { completionDate: "2027-05-15" },
  });
  await edit(clientRef, "requirement:9", {
    revision: 1,
    parameterValues: { outcome: "STANDARD" },
  });
  await edit(clientRef, "requirement:10", {
    revision: 1,
    parameterValues: {
      outcome: "TAILORED",
      targetPercent: 80,
      targetMeasure: "the planned training places",
    },
  });
};

const applicantHeaders = (clientRef) => ({
  "x-agreement-source": "defra",
  "x-agreement-code": code,
  "x-agreement-sbi": sbi,
  "x-agreement-client-ref": clientRef,
});

const getCurrentAgreement = (clientRef) =>
  wreck.get("/agreements/current", { headers: applicantHeaders(clientRef) });

const getDocument = (agreementNumber, source) =>
  wreck.get(`/agreements/${agreementNumber}/document`, {
    headers: {
      "x-agreement-source": source,
      "x-agreement-code": code,
      "x-agreement-sbi": sbi,
    },
  });

const nodesOf = (tree) =>
  [tree]
    .flat()
    .filter((node) => node !== null && typeof node === "object")
    .flatMap((node) => [
      node,
      ...Object.values(node).flatMap((value) =>
        typeof value === "object" ? nodesOf(value) : [],
      ),
    ]);

const seeded = (fields) => ({
  revision: 1,
  templateConfigVersion: "1.0.0",
  origin: "seeded",
  included: true,
  lastModifiedBy: null,
  lastModifiedAt: null,
  changeHistory: [],
  ...fields,
});

describe("agreement requirements through the draft-first lifecycle", () => {
  it(
    "seeds the draft agreement's requirements from the requirements definition of its grant version",
    async () => {
      const { agreement } = await submitAndDraft();

      expect(agreement).toMatchObject({
        state: "draft",
        version: 1,
        configVersion: "1.0.0",
      });
      expect(agreement.requirements.map(({ id }) => id)).toEqual(
        Array.from({ length: 10 }, (_, n) => `requirement:${n + 1}`),
      );
      expect(agreement.requirements).toMatchObject([
        seeded({
          templateCode: "GEN_RECORD_KEEPING",
          subjectRefs: [],
          mandatory: true,
          editable: false,
          status: "complete",
          parameterValues: {},
        }),
        seeded({
          templateCode: "GEN_ANNUAL_REPORT",
          parameterValues: { reportDueDate: { day: 31, month: 3 } },
        }),
        seeded({
          templateCode: "GEN_FUNDING_ACKNOWLEDGEMENT",
          subjectRefs: [],
        }),
        seeded({
          templateCode: "ACT_DELIVERY_STANDARD",
          subjectRefs: ["action:1", "action:2"],
          parameterValues: { evidenceTypes: ["PHOTOS", "INVOICES"] },
        }),
        seeded({
          templateCode: "ACT_DELIVERY_STANDARD",
          subjectRefs: ["action:3"],
        }),
        seeded({
          templateCode: "ACT_LARGE_ACTIVITY_PLAN",
          subjectRefs: ["action:1"],
        }),
        seeded({
          templateCode: "ACT_SITE_VISITS",
          subjectRefs: ["action:1", "action:2"],
        }),
        seeded({
          templateCode: "ITEM_COMPLETION",
          subjectRefs: ["item:1"],
          status: "incomplete",
          parameterValues: {},
        }),
        seeded({
          templateCode: "OUT_ACTIVITY_OUTCOME",
          subjectRefs: ["action:1", "action:2"],
          status: "incomplete",
        }),
        seeded({
          templateCode: "OUT_ACTIVITY_OUTCOME",
          subjectRefs: ["action:3"],
          status: "incomplete",
        }),
      ]);
      for (const requirement of agreement.requirements) {
        expect(requirement).not.toHaveProperty("text");
        expect(requirement).not.toHaveProperty("components");
        expect(requirement).not.toHaveProperty("title");
        expect(requirement).not.toHaveProperty("categoryLabel");
      }
      const version = await versions.findOne({
        agreementNumber: agreement.agreementNumber,
        version: 1,
      });
      expect(version.snapshot.requirements).toEqual(agreement.requirements);
    },
    SCENARIO_TIMEOUT,
  );

  it(
    "hides the draft from the applicant, and shows an operator its document watermarked DRAFT with the requirements spliced in",
    async () => {
      const { clientRef, agreement } = await submitAndDraft();

      const current = await refusalOf(getCurrentAgreement(clientRef));
      const applicantDocument = await refusalOf(
        getDocument(agreement.agreementNumber, "defra"),
      );
      const { payload, res } = await getDocument(
        agreement.agreementNumber,
        "entra",
      );

      expect(current.statusCode).toBe(404);
      expect(applicantDocument.statusCode).toBe(404);
      expect(res.statusCode).toBe(200);
      expect(payload.page.watermark).toEqual({ text: "DRAFT" });
      const section = payload.sections.find(
        ({ id }) => id === "agreement-requirements",
      );
      const nodes = nodesOf(section.components);
      expect(nodes).toContainEqual({
        component: "paragraph",
        text: "You must keep invoices and delivery records for the duration of the agreement.",
      });
      expect(nodes).toContainEqual({
        component: "unordered-list",
        items: [
          { component: "text", text: "the date of each delivery" },
          { component: "text", text: "the quantity delivered" },
        ],
      });
      expect(nodes).toContainEqual({
        component: "url",
        text: "Find grant guidance",
        href: "https://www.gov.uk",
      });
    },
    SCENARIO_TIMEOUT,
  );

  it(
    "keeps concurrent edits to different requirements, and refuses a stale edit of the same one",
    async () => {
      const { clientRef, agreement } = await submitAndDraft();

      const [report, visits] = await Promise.all([
        edit(clientRef, "requirement:2", {
          revision: 1,
          parameterValues: { reportDueDate: { day: 30, month: 4 } },
        }),
        edit(clientRef, "requirement:7", {
          revision: 1,
          parameterValues: { visitsPerYear: 4 },
        }),
      ]);
      const stale = await refusalOf(
        edit(clientRef, "requirement:2", {
          revision: 1,
          parameterValues: { reportDueDate: { day: 1, month: 5 } },
        }),
      );

      expect(report.res.statusCode).toBe(200);
      expect(visits.res.statusCode).toBe(200);
      expect(
        await versions.countDocuments({
          agreementNumber: agreement.agreementNumber,
        }),
      ).toBe(3);
      expect(stale.statusCode).toBe(412);
      expect(stale.body).toMatchObject({
        errorCode: "REQUIREMENT_REVISION_CONFLICT",
        page: { requirement: { revision: 2 } },
      });
      const stored = await agreements.findOne({
        agreementNumber: agreement.agreementNumber,
      });
      expect(stored.version).toBe(3);
      expect(stored.requirements[1].parameterValues).toEqual({
        reportDueDate: { day: 30, month: 4 },
      });
      expect(stored.requirements[6].parameterValues).toEqual({
        visitsPerYear: 4,
      });
    },
    SCENARIO_TIMEOUT,
  );

  it(
    "splits an activity out of a shared requirement in one agreement version, audited",
    async () => {
      const { clientRef, agreement } = await submitAndDraft();
      const { agreementNumber } = agreement;

      const { payload } = await change(clientRef, "requirement:4", "split", {
        revision: 1,
        subjectRefs: ["action:2"],
        parameterValues: { evidenceTypes: ["LOGS"] },
      });

      expect(payload).toEqual({
        requirementId: "requirement:4",
        splitRequirementId: "requirement:11",
      });
      const stored = await agreements.findOne({ agreementNumber });
      expect(stored.version).toBe(2);
      expect(stored.requirements[10]).toMatchObject({
        id: "requirement:11",
        splitFromId: "requirement:4",
        subjectRefs: ["action:2"],
        parameterValues: { evidenceTypes: ["LOGS"] },
        changeHistory: [
          {
            action: "split",
            values: {
              before: { evidenceTypes: ["PHOTOS", "INVOICES"] },
              after: { evidenceTypes: ["LOGS"] },
            },
          },
        ],
      });
      expect(stored.requirements[3].subjectRefs).toEqual(["action:1"]);
      expect(await versions.countDocuments({ agreementNumber })).toBe(2);
      await expect(outbox).toHaveRecord({
        target: env.GAS__SNS__AUDIT_TOPIC_ARN,
        "event.audit.entities.action": "SPLIT_AGREEMENT_REQUIREMENT",
        "event.audit.entities.entityid": agreementNumber,
        "event.audit.status": "success",
        "event.audit.details.splitRequirementId": "requirement:11",
        "event.audit.details.agreementVersion": 2,
      });
    },
    SCENARIO_TIMEOUT,
  );

  it(
    "holds back an offer while requirements are incomplete, then offers the tailored agreement when the offer is requested again",
    async () => {
      const { clientRef, agreement } = await submitAndDraft();
      const { agreementNumber } = agreement;

      await requestOffer(clientRef);

      await waitFor(() =>
        outbox.findOne({
          target: env.GAS__SNS__AUDIT_TOPIC_ARN,
          "event.audit.entities.entityid": agreementNumber,
          "event.audit.status": "failure",
          "event.audit.details.incompleteIds": [
            "requirement:8",
            "requirement:9",
            "requirement:10",
          ],
        }),
      );
      await waitFor(() =>
        outbox.findOne({
          target: "internal:message-bus",
          "event.data.agreementNumber": agreementNumber,
          status: "COMPLETED",
        }),
      );
      expect(await agreements.findOne({ agreementNumber })).toMatchObject({
        state: "draft",
        version: 1,
      });
      await waitFor(() =>
        applications.findOne({
          code,
          clientRef,
          currentStatus: "AGREEMENT_NOT_READY",
          [`agreements.${agreementNumber}.latestStatus`]: "DRAFT",
        }),
      );
      await waitFor(() =>
        outbox.findOne({
          target: caseworkingUpdateTarget,
          "event.data.caseRef": clientRef,
          "event.data.newStatus": position(
            "TAILOR_AGREEMENT",
            "AGREEMENT_NOT_READY",
          ),
        }),
      );

      await completeMissingValues(clientRef);
      await add(clientRef, {
        templateCode: "SPECIAL_CONDITION",
        subjectRefs: [],
        parameterValues: {
          conditionHeading: "Lane hedge",
          conditionText: "You must keep the lane hedge below two metres.",
        },
      });
      await change(clientRef, "requirement:7", "remove", { revision: 1 });
      await caseworkingMoves(
        clientRef,
        position("TAILOR_AGREEMENT", "AGREEMENT_NOT_READY"),
        position("TAILOR_AGREEMENT", "REQUIREMENTS_REVIEW"),
      );
      await waitFor(() =>
        applications.findOne({
          code,
          clientRef,
          currentStatus: "REQUIREMENTS_REVIEW",
        }),
      );
      await requestOffer(clientRef);
      await waitForOffer({ clientRef, agreementNumber });

      const { payload, res } = await getCurrentAgreement(clientRef);

      expect(res.statusCode).toBe(200);
      expect(payload.agreement.state).toBe("offered");
      const page = JSON.stringify(payload);
      expect(page).toContain("You must complete this item by 15 May 2027.");
      expect(page).toContain(
        "By the end of year 1, at least 90% of the planned quantity has been delivered.",
      );
      expect(page).toContain(
        "By the end of year 1, at least 80% of the planned training places has been achieved.",
      );
      expect(page).toContain("You must keep the lane hedge below two metres.");
      expect(page).not.toContain("visits a year");
    },
    SCENARIO_TIMEOUT,
  );

  it(
    "withdraws a draft whose requirements are incomplete, without holding anything back",
    async () => {
      const { clientRef, agreement } = await submitAndDraft();
      const { agreementNumber } = agreement;

      await statusCommand(clientRef, agreementNumber, "withdrawn");

      expect(await agreements.findOne({ agreementNumber })).toMatchObject({
        state: "withdrawn",
        version: 2,
      });
      await expect(outbox).toHaveRecord({
        "event.type": "io.onsite.agreement.status.updated",
        "event.data.agreementNumber": agreementNumber,
        "event.data.status": "withdrawn",
      });
    },
    SCENARIO_TIMEOUT,
  );

  it(
    "keeps an offered agreement's requirements as they were offered when newer requirements are published",
    async () => {
      const { clientRef, agreement } = await submitAndDraft();
      const { agreementNumber } = agreement;
      await completeMissingValues(clientRef);
      await requestOffer(clientRef);
      await waitForOffer({ clientRef, agreementNumber });
      const offered = await agreements.findOne({ agreementNumber });

      await seedRequirementsGrant(db, code, {
        version: "1.1.0",
        requirements: {
          ...requirementsDefinition,
          categories: requirementsDefinition.categories.map((category) => ({
            ...category,
            label: `${category.label} (revised)`,
          })),
          templates: requirementsDefinition.templates.map((template) =>
            template.code === "GEN_RECORD_KEEPING"
              ? {
                  ...template,
                  components: [
                    {
                      component: "paragraph",
                      text: "You must keep records for seven years.",
                    },
                  ],
                }
              : template,
          ),
        },
      });
      const { payload: workspace } = await wreck.get(
        requirementsPath(code, clientRef, "/views/category/all"),
        { headers: OPERATOR },
      );
      const { payload: current } = await getCurrentAgreement(clientRef);

      expect(workspace.groups[0].heading).toBe("General conditions (revised)");
      expect(workspace.requirements[0]).toMatchObject({
        text: "You must keep invoices and delivery records for the duration of the agreement.",
      });
      expect(await agreements.findOne({ agreementNumber })).toEqual(offered);
      expect(JSON.stringify(current)).toContain(
        "You must keep invoices and delivery records for the duration of the agreement.",
      );
      expect(JSON.stringify(current)).not.toContain("seven years");
    },
    SCENARIO_TIMEOUT,
  );

  it(
    "seeds fresh requirements on the draft of a replacement application",
    async () => {
      const original = await submitAndDraft();
      await edit(original.clientRef, "requirement:2", {
        revision: 1,
        parameterValues: { reportDueDate: { day: 30, month: 4 } },
      });
      const clientRef = `app-${randomUUID().slice(0, 8)}`;

      await submit(clientRef, original.clientRef);
      const replacement = await draftAgreementFor(clientRef);

      expect(replacement.agreementNumber).not.toBe(
        original.agreement.agreementNumber,
      );
      expect(replacement).toMatchObject({ state: "draft", version: 1 });
      expect(replacement.requirements).toEqual(original.agreement.requirements);
      expect(replacement.requirements[1]).toMatchObject({
        revision: 1,
        parameterValues: { reportDueDate: { day: 31, month: 3 } },
        changeHistory: [],
      });
      await expect(db.collection("application_series")).toHaveRecord({
        code,
        clientRefs: [original.clientRef, clientRef],
      });
    },
    SCENARIO_TIMEOUT,
  );
});
