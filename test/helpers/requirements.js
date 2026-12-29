import { readFileSync } from "node:fs";
import { withWorstFetchStatus } from "../../src/common/config-broker/config-catalog.repository.js";
import {
  Application,
  ApplicationPhase,
} from "../../src/grants/models/application.js";
import {
  ConfigVersion,
  FetchStatus,
} from "../../src/grants/models/config-version.js";
import { GrantDocument } from "../../src/grants/models/grant-document.js";
import { Grant } from "../../src/grants/models/grant.js";
import { testPhase } from "./applications.js";
import { wreck } from "./wreck.js";

const fixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../fixtures/requirements/${name}`, import.meta.url),
      "utf8",
    ),
  );

const grantDefinition = fixture("gas.json");
const agreementDefinition = fixture("agreement.json");
export const requirementsDefinition = fixture("requirements.json");

export const OPERATOR_ID = "6b0c2d4e-1f3a-4c5b-8d7e-9a0b1c2d3e4f";
export const OPERATOR = {
  "x-actor": "Sam Assessor",
  "x-actor-id": OPERATOR_ID,
};

export const REQUIRED_ROLES = grantDefinition.requirements.requiredRoles;

export const sbi = "300000001";

// Actions 1 and 2 share a code, so deduplicated templates cover both with one
// requirement. Only action 1 is large enough for a delivery plan.
export const answers = {
  businessName: "Larkfield Farm Ltd",
  activities: [
    {
      code: "MAINTAIN",
      description: "Hedge laying",
      quantity: 12,
      unit: "metres",
    },
    {
      code: "MAINTAIN",
      description: "Ditch clearing",
      quantity: 4,
      unit: "metres",
    },
    {
      code: "TRAIN",
      description: "Hedge skills course",
      quantity: 2,
      unit: "sessions",
    },
  ],
  capitalItems: [
    { code: "SIGNAGE", description: "Funding sign", quantity: 1, unit: "sign" },
  ],
};

const storedFile = (s3Key, at) => ({
  s3Key,
  fetchStatus: FetchStatus.Fetched,
  fetchAttempts: 0,
  fetchError: null,
  fetchedAt: at,
  lastFetchAttemptAt: at,
});

// A published version of the grant with every one of its files stored, as
// GAS leaves it once it has fetched them. `requirements: null` publishes none.
export const seedRequirementsGrant = async (
  db,
  code,
  {
    version = "1.0.0",
    requiredRoles = null,
    requirements = requirementsDefinition,
  } = {},
) => {
  const at = new Date().toISOString();
  const doc = ConfigVersion.new({
    grantCode: code,
    version,
    status: "active",
    s3Key: `${code}/${version}/gas/gas.json`,
    s3Bucket: "config-broker-local",
  }).toDocument();
  doc.definitions = {
    grant: storedFile(`${code}/${version}/gas/gas.json`, at),
    agreement: storedFile(`${code}/${version}/gas/agreement.json`, at),
    ...(requirements && {
      requirements: storedFile(`${code}/${version}/gas/requirements.json`, at),
    }),
  };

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
    db.collection("grants").insertOne(
      new GrantDocument(
        new Grant({
          ...structuredClone(grantDefinition),
          code,
          version,
          requirements: requiredRoles ? { requiredRoles } : undefined,
        }),
      ),
    ),
    db.collection("agreements__definitions").insertOne({
      code,
      version,
      definition: { ...agreementDefinition, code },
    }),
    requirements &&
      db
        .collection("agreements__requirement_definitions")
        .insertOne({ code, version, definition: { ...requirements, code } }),
  ]);
};

export const insertRequirementsApplication = (db, { code, clientRef }) =>
  db.collection("applications").insertOne(
    Application.new({
      currentPhase: ApplicationPhase.PreAward,
      currentStage: "TAILOR_AGREEMENT",
      currentStatus: "REQUIREMENTS_REVIEW",
      clientRef,
      code,
      configVersion: "1.0.0",
      submittedAt: "2026-12-01T09:00:00.000Z",
      identifiers: { sbi, frn: "3000000001", crn: "3000000002" },
      metadata: {},
      phases: [testPhase(ApplicationPhase.PreAward, answers)],
    }),
  );

// Through the QA endpoint, which creates the agreement as the
// agreement.create command does.
export const createDraftAgreement = async ({ code, clientRef }) => {
  const { payload } = await wreck.post("/api/test/agreements", {
    payload: {
      code,
      clientRef,
      currentConfigVersion: "1.0.0",
      identifiers: { sbi },
      answers,
    },
  });

  return payload.agreementData;
};

export const requirementsPath = (code, clientRef, suffix = "") =>
  `/grant-admin/grants/${code}/applications/${clientRef}/requirements${suffix}`;

export const requirementPath = (code, clientRef, requirementId, suffix = "") =>
  requirementsPath(
    code,
    clientRef,
    `/${encodeURIComponent(requirementId)}${suffix}`,
  );

// wreck rejects on an error status; the answer is the Boom body.
export const refusalOf = async (request) => {
  const error = await request.catch((e) => e);

  return { statusCode: error.output.statusCode, body: error.data.payload };
};
