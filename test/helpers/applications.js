import { randomUUID } from "node:crypto";
import { withWorstFetchStatus } from "../../src/common/config-broker/config-catalog.repository.js";
import {
  Application,
  ApplicationPhase,
  ApplicationStage,
  ApplicationStatus,
  ApplicationVersion,
} from "../../src/grants/models/application.js";
import {
  ConfigVersion,
  FetchStatus,
} from "../../src/grants/models/config-version.js";
import { wreck } from "./wreck.js";

export const testPhase = (
  code,
  answers,
  { submittedAt = "2021-01-01T00:00:00.000Z", configVersion = "1.0.0" } = {},
) => ({
  code,
  versions: [ApplicationVersion.first({ submittedAt, configVersion, answers })],
});

export const createTestApplication = (overrides = {}) => {
  return Application.new({
    currentPhase: ApplicationPhase.PreAward,
    currentStage: ApplicationStage.Assessment,
    currentStatus: ApplicationStatus.Received,
    clientRef: "application-1",
    code: "grant-1",
    configVersion: "1.0.0",
    submittedAt: "2021-01-01T00:00:00.000Z",
    identifiers: {
      sbi: "sbi-1",
      frn: "frn-1",
      crn: "crn-1",
    },
    metadata: {
      defraId: "defraId-1",
    },
    phases: [testPhase("PRE_AWARD", { answer1: "test" })],
    ...overrides,
  });
};

const createAgreementDefinition = (code) => ({
  code,
  agreementNumberPrefix: "TST",
  create: {
    target: "offered",
    application: "$.input.answers",
    values: { actions: [], items: [] },
    processes: [],
  },
  states: {
    offered: { page: "offered" },
    accepted: { page: "accepted" },
  },
  pages: {
    offered: {
      title: "Offer",
      components: [{ component: "heading", text: "Offer" }],
    },
    accepted: {
      title: "Accepted",
      components: [{ component: "heading", text: "Accepted" }],
    },
  },
});

// `withAgreementDefinition: false` seeds a legacy grant: published through the
// config broker like any other, so it has a config version, but shipping no
// gas/agreement.json. Its Agreements stay with the external service.
export const seedConfigVersion = async (
  db,
  code,
  version = "1.0.0",
  { withAgreementDefinition = true } = {},
) => {
  const cv = ConfigVersion.new({
    grantCode: code,
    version,
    status: "active",
    s3Key: `${code}/${version}/gas/gas.json`,
    s3Bucket: "config-broker-local",
  });
  const doc = cv.toDocument();
  const fetchedAt = new Date().toISOString();
  doc.definitions.grant.fetchStatus = FetchStatus.Fetched;
  doc.definitions.grant.fetchedAt = fetchedAt;
  if (withAgreementDefinition) {
    doc.definitions.agreement = {
      s3Key: `${code}/${version}/gas/agreement.json`,
      fetchStatus: FetchStatus.Fetched,
      fetchAttempts: 0,
      fetchError: null,
      fetchedAt,
      lastFetchAttemptAt: fetchedAt,
    };
  }
  await Promise.all([
    db
      .collection("config_versions")
      .updateOne(
        { grantCode: code, version },
        [
          { $replaceWith: { $mergeObjects: ["$$ROOT", { $literal: doc }] } },
          withWorstFetchStatus,
        ],
        { upsert: true },
      ),
    withAgreementDefinition
      ? db
          .collection("agreements__definitions")
          .updateOne(
            { code, version },
            { $set: { definition: createAgreementDefinition(code) } },
            { upsert: true },
          )
      : db.collection("agreements__definitions").deleteMany({ code, version }),
  ]);

  // Copy the legacy grant definition to the versioned entry so findStoredGrant resolves it
  const legacyGrant = await db.collection("grants").findOne({ code });
  if (legacyGrant) {
    const { _id, ...grantData } = legacyGrant;
    await db
      .collection("grants")
      .updateOne(
        { code, version },
        { $set: { ...grantData, version } },
        { upsert: true },
      );
  }
};

export const submitApplication = async (
  db,
  {
    withAgreementDefinition,
    code = "test-code-1",
    clientRef = `cr-12345-${randomUUID()}`,
  } = {},
) => {
  await seedConfigVersion(db, code, "1.0.0", { withAgreementDefinition });

  await wreck.post(`/grants/${code}/applications`, {
    headers: {
      "x-cdp-request-id": "xxxx-xxxx-xxxx-xxxx",
    },
    payload: {
      metadata: {
        clientRef,
        submittedAt: new Date().toISOString(),
        sbi: "123456789",
        frn: "1234567890",
        crn: "1234567890",
        defraId: "1234567890",
        configVersion: "1.0.0",
      },
      answers: {
        question1: "test answer",
      },
    },
  });

  return { clientRef, code };
};
