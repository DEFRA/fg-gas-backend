import { MongoClient } from "mongodb";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { env } from "node:process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sendMessage } from "../helpers/sqs.js";

const code = "pigs-might-fly";
const clientRef = "pmf-create-agreement-client";
const sbi = "900000015";
const caseworkingUpdateTarget =
  "arn:aws:sns:eu-west-2:000000000000:gas__sns__update_case_status_fifo.fifo";
const pmfGrantDefinition = JSON.parse(
  readFileSync(
    new URL("../fixtures/pmf-grant-definition.json", import.meta.url),
    "utf8",
  ),
);

const createApplication = () => {
  const createdAt = "2026-07-15T12:00:00.000Z";

  return {
    currentPhase: "PRE_AWARD",
    currentStage: "REVIEW_APPLICATION",
    currentStatus: "IN_REVIEW",
    clientRef,
    code,
    createdAt,
    updatedAt: createdAt,
    submittedAt: createdAt,
    identifiers: { sbi },
    originalConfigVersion: "1.0.1",
    currentConfigVersion: "1.0.1",
    metadata: { configVersion: "legacy-version" },
    phases: [
      {
        code: "PRE_AWARD",
        versions: [
          {
            version: 1,
            source: "CUSTOMER",
            submittedAt: createdAt,
            configVersion: "1.0.1",
            answers: {
              whitePigsCount: 5,
              britishLandracePigsCount: 0,
              berkshirePigsCount: 0,
              otherPigsCount: 0,
            },
          },
        ],
      },
    ],
    agreements: {},
  };
};

describe("PMF Agreement creation", () => {
  let applications;
  let agreements;
  let client;
  let grants;
  let outbox;
  let versions;

  const clearScenarioData = () =>
    Promise.all([
      applications.deleteMany({ clientRef, code }),
      agreements.deleteMany({ clientRef, code }),
      grants.deleteMany({ code }),
      outbox.deleteMany({
        $or: [
          { "event.data.clientRef": clientRef },
          { "event.data.caseRef": clientRef },
          { "event.audit.details.clientRef": clientRef },
        ],
      }),
      versions.deleteMany({ "snapshot.clientRef": clientRef }),
    ]);

  beforeAll(async () => {
    client = await MongoClient.connect(env.MONGO_URI);
    const database = client.db();
    applications = database.collection("applications");
    agreements = database.collection("agreements__agreements");
    grants = database.collection("grants");
    outbox = database.collection("outbox");
    versions = database.collection("agreements__versions");
  });

  beforeEach(async () => {
    await clearScenarioData();
    await grants.insertOne({
      ...structuredClone(pmfGrantDefinition),
      version: "1.0.1",
    });
    await applications.insertOne(createApplication());
  });

  afterAll(async () => {
    await clearScenarioData();
    await client?.close();
  });

  it("creates the offer, stores it on the application and updates Caseworking", async () => {
    await sendMessage(env.GAS__SQS__UPDATE_STATUS_QUEUE_URL, {
      id: randomUUID(),
      traceparent: "pmf-create-agreement-trace",
      type: "cloud.defra.local.fg-cw-backend.case.status.updated",
      source: "CW",
      data: {
        caseRef: clientRef,
        workflowCode: code,
        previousStatus: "PRE_AWARD:REVIEW_APPLICATION:IN_REVIEW",
        currentStatus: "PRE_AWARD:FINAL_REVIEW:APPLICATION_APPROVED",
      },
    });

    await expect(agreements).toHaveRecord({
      code,
      clientRef,
      state: "offered",
      version: 1,
    });
    const agreement = await agreements.findOne({ clientRef, code });

    await expect(versions).toHaveRecord({
      agreementNumber: agreement.agreementNumber,
      version: 1,
      "snapshot.state": "offered",
      "snapshot.application.whitePigsCount": 5,
      "snapshot.actions.0.id": "action:1",
      "snapshot.actions.0.code": "largeWhite",
      "snapshot.actions.0.totalAmountPence": 5000,
      "snapshot.startDate": "2026-08-01",
      "snapshot.endDate": "2027-07-31",
      "snapshot.totalAmountPence": 5000,
      "snapshot.paymentSchedule.instalments.0.id": "instalment:1",
      "snapshot.paymentSchedule.instalments.0.lineItems.0.actionId": "action:1",
    });
    expect(agreement).toMatchObject({
      application: createApplication().phases[0].versions[0].answers,
      actions: [
        {
          id: "action:1",
          code: "largeWhite",
          description: "Large White Pig",
          quantity: 5,
          unit: "head",
          ratePence: 1000,
          totalAmountPence: 5000,
        },
      ],
      items: [],
      startDate: "2026-08-01",
      endDate: "2027-07-31",
      totalAmountPence: 5000,
      paymentSchedule: {
        instalments: [
          {
            id: "instalment:1",
            dueDate: "2026-11-06",
            totalAmountPence: 5000,
            lineItems: [{ actionId: "action:1", amountPence: 5000 }],
          },
        ],
      },
    });
    expect(agreement).not.toHaveProperty("payload");
    expect(agreement).not.toHaveProperty("supplementaryData");
    expect(agreement).not.toHaveProperty("paymentCalculation");
    expect(JSON.stringify(agreement)).not.toContain("pigType");
    const version = await versions.findOne({
      agreementNumber: agreement.agreementNumber,
      version: 1,
    });
    const currentAgreementValue = structuredClone(agreement);
    delete currentAgreementValue._id;
    expect(version.snapshot).toEqual(currentAgreementValue);
    await expect(applications).toHaveRecord({
      clientRef,
      code,
      currentStatus: "AGREEMENT_DRAFTED",
      [`agreements.${agreement.agreementNumber}.latestStatus`]: "OFFERED",
    });
    await expect(outbox).toHaveRecord({
      target: caseworkingUpdateTarget,
      "event.type": "cloud.defra.local.fg-gas-backend.case.update.status",
      "event.data.caseRef": clientRef,
      "event.data.workflowCode": code,
      "event.data.newStatus": "PRE_AWARD:REVIEW_OFFER:AGREEMENT_DRAFTED",
      "event.data.supplementaryData.targetNode": "agreements",
      "event.data.supplementaryData.data.agreementRef":
        agreement.agreementNumber,
    });
    await expect(outbox).toHaveRecord({
      target: env.GAS__SNS__REPORTING_EVENTS_TOPIC_ARN,
      status: "COMPLETED",
      "event.eventData.eventType": "AGREEMENT_CREATED",
      "event.eventData.agreementId": agreement.agreementNumber,
    });
    await expect(outbox).toHaveRecord({
      target: env.GAS__SNS__REPORTING_EVENTS_TOPIC_ARN,
      "event.eventData.eventType": "AGREEMENT_STATUS_CHANGED",
      "event.eventData.agreementId": agreement.agreementNumber,
      "event.eventData.agreementStatus": "offered",
    });
    await expect(outbox).toHaveRecord({
      target: env.GAS__SNS__AUDIT_TOPIC_ARN,
      "event.audit.entities.entity": "AGREEMENT",
      "event.audit.entities.action": "CREATE_AGREEMENT_RECORD",
      "event.audit.entities.entityid": agreement.agreementNumber,
      "event.audit.status": "success",
      "event.audit.accounts.sbi": sbi,
      "event.audit.details.clientRef": clientRef,
      "event.audit.details.code": code,
      "event.audit.details.state": "offered",
    });
  });
});
