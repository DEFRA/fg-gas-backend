import { MongoClient } from "mongodb";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { grant1, grant3 } from "../fixtures/grants.js";
import {
  seedConfigVersion,
  submitApplication,
} from "../helpers/applications.js";
import { createGrant, insertGrant } from "../helpers/grants.js";
import { wreck } from "../helpers/wreck.js";

let db;
let applications;
let applicationSeries;
let client;
let outbox;

beforeAll(async () => {
  client = await MongoClient.connect(env.MONGO_URI);
  db = client.db();
  applications = db.collection("applications");
  applicationSeries = db.collection("application_series");
  outbox = db.collection("outbox");
  applicationSeries.deleteMany({});
});

afterAll(async () => {
  await client?.close();
});

describe("POST /grants/{code}/applications", () => {
  it("stores submitted application", async () => {
    await insertGrant({
      code: "test-code-1",
      version: "0.0.0",
      metadata: {
        description: "test description 1",
        startDate: "2100-01-01T00:00:00.000Z",
      },
      actions: [],
      amendablePositions: [],
      phases: [
        {
          code: "PHASE_1",
          questions: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
              question1: {
                type: "string",
                description: "This is a test question",
              },
            },
          },
          stages: [
            { code: "STAGE_1", statuses: [{ code: "NEW", validFrom: [] }] },
          ],
        },
      ],
    });

    await seedConfigVersion(db, "test-code-1");

    const submittedAt = new Date();

    const clientRef = `cr-12345-${randomUUID()}`;

    const response = await wreck.post("/grants/test-code-1/applications", {
      headers: {
        "x-cdp-request-id": "xxxx-xxxx-xxxx-xxxx",
      },
      payload: {
        metadata: {
          clientRef,
          submittedAt,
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

    expect(response.res.statusCode).toEqual(204);
    expect(response.res.statusMessage).toEqual("No Content");

    const documents = await applications
      .find({}, { projection: { _id: 0 } })
      .toArray();

    expect(documents).toEqual([
      {
        currentPhase: "PHASE_1",
        currentStage: "STAGE_1",
        currentStatus: "NEW",
        clientRef,
        originalConfigVersion: "1.0.0",
        currentConfigVersion: "1.0.0",
        submittedAt,
        code: "test-code-1",
        refs: [
          `ref:${clientRef}`,
          "sbi:123456789",
          "frn:1234567890",
          "crn:1234567890",
        ],
        agreements: {},
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        identifiers: {
          sbi: "123456789",
          frn: "1234567890",
          crn: "1234567890",
        },
        metadata: {
          defraId: "1234567890",
        },
        phases: [
          {
            code: "PHASE_1",
            versions: [
              {
                version: 1,
                source: "CUSTOMER",
                submittedAt,
                configVersion: "1.0.0",
                answers: {
                  question1: "test answer",
                },
              },
            ],
          },
        ],
      },
    ]);

    await expect(outbox).toHaveRecord({
      target: env.GAS__SNS__GRANT_APPLICATION_CREATED_TOPIC_ARN,
    });

    await expect(outbox).toHaveRecord({
      target: env.GAS__SNS__CREATE_NEW_CASE_TOPIC_ARN,
    });

    await expect(
      env.GAS__SQS__GRANT_APPLICATION_CREATED_QUEUE_URL,
    ).toHaveReceived({
      id: expect.any(String),
      time: expect.any(String),
      source: "fg-gas-backend",
      specversion: "1.0",
      type: `cloud.defra.local.fg-gas-backend.application.created`,
      datacontenttype: "application/json",
      traceparent: "xxxx-xxxx-xxxx-xxxx",
      data: {
        clientRef,
        code: "test-code-1",
        originalConfigVersion: "1.0.0",
        status: "PHASE_1:STAGE_1:NEW",
      },
      messageGroupId: `${clientRef}-test-code-1`,
    });

    await expect(env.CW__SQS__CREATE_NEW_CASE_QUEUE_URL).toHaveReceived({
      id: expect.any(String),
      time: expect.any(String),
      source: "fg-gas-backend",
      specversion: "1.0",
      type: `cloud.defra.local.fg-gas-backend.case.create`,
      datacontenttype: "application/json",
      traceparent: "xxxx-xxxx-xxxx-xxxx",
      messageGroupId: `${clientRef}-test-code-1`,
      data: {
        caseRef: clientRef,
        previousCaseRef: null,
        workflowCode: "test-code-1",
        payload: {
          originalConfigVersion: "1.0.0",
          createdAt: expect.any(String),
          submittedAt: expect.any(String),
          identifiers: {
            sbi: "123456789",
            frn: "1234567890",
            crn: "1234567890",
          },
          metadata: {
            defraId: "1234567890",
          },
          answers: {
            question1: "test answer",
          },
        },
      },
    });
  });

  it("queues each Water submission report once when a submission is retried", async () => {
    const code = "water-management";
    const clientRef = `wmg-${randomUUID()}`;
    await insertGrant({ ...grant1, code });
    await seedConfigVersion(db, code);
    const payload = {
      metadata: {
        clientRef,
        submittedAt: "2000-01-01T12:00:00.000Z",
        sbi: "800000001",
        frn: "1000000001",
        crn: "9000000001",
        configVersion: "1.0.0",
      },
      answers: {
        applicant: {
          business: { name: "Example Farm" },
          customer: { name: { first: "Jane", last: "Doe" } },
        },
        itemsPlanningToInstall: ["WATER_STORAGE_TANKS"],
        waterStorageCapacity: 1000,
        totalScore: 80,
        estimatedMaxGrant: 28400,
      },
    };

    const path = `/grants/${code}/applications`;
    const response = await wreck.post(path, { payload });
    expect(response.res.statusCode).toBe(204);
    await expect(wreck.post(path, { payload })).rejects.toMatchObject({
      data: { payload: { statusCode: 409 } },
    });

    const application = await applications.findOne({ code, clientRef });
    const reports = await outbox
      .find({
        target: env.GAS__SNS__REPORTING_EVENTS_TOPIC_ARN,
        "event.eventData.applicationId": clientRef,
      })
      .sort({ publicationDate: 1, _id: 1 })
      .toArray();
    expect(reports).toHaveLength(2);
    expect(reports[0]).toMatchObject({
      eventType: "ApplicationCreatedReport",
      event: {
        eventData: {
          eventType: "APPLICATION_CREATED",
          applicationType: code,
          applicationReceiptDate: application.createdAt,
          applicationPayload: {
            totalScore: 80,
            estimatedMaxGrant: 28400,
          },
        },
      },
    });
    expect(reports[1]).toMatchObject({
      eventType: "ApplicationStatusChangedReport",
      event: {
        eventData: {
          eventType: "APPLICATION_STATUS_CHANGED",
          applicationId: clientRef,
          applicationType: code,
          applicationStatus: application.currentStatus,
          statusDate: application.createdAt,
        },
      },
    });
  });

  it("stores submitted application and preserves extra metadata", async () => {
    await insertGrant({
      code: "test-code-1",
      version: "0.0.0",
      metadata: {
        description: "test description 1",
        startDate: "2100-01-01T00:00:00.000Z",
      },
      actions: [],
      amendablePositions: [],
      phases: [
        {
          code: "PHASE_1",
          questions: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
              question1: {
                type: "string",
                description: "This is a test question",
              },
            },
          },
          stages: [
            { code: "STAGE_1", statuses: [{ code: "NEW", validFrom: [] }] },
          ],
        },
      ],
    });

    await seedConfigVersion(db, "test-code-1");

    const submittedAt = new Date();

    const clientRef = `cr-12345-${randomUUID()}`;

    const response = await wreck.post("/grants/test-code-1/applications", {
      headers: {
        "x-cdp-request-id": "xxxx-xxxx-xxxx-xxxx",
      },
      payload: {
        metadata: {
          clientRef,
          submittedAt,
          sbi: "123456789",
          frn: "1234567890",
          crn: "1234567890",
          wubble: "wobble",
          configVersion: "1.0.0",
        },
        answers: {
          question1: "test answer",
        },
      },
    });

    expect(response.res.statusCode).toEqual(204);

    const documents = await applications
      .find({}, { projection: { _id: 0 } })
      .toArray();

    expect(documents).toEqual([
      {
        currentPhase: "PHASE_1",
        currentStage: "STAGE_1",
        currentStatus: "NEW",
        clientRef,
        originalConfigVersion: "1.0.0",
        currentConfigVersion: "1.0.0",
        submittedAt,
        code: "test-code-1",
        refs: [
          `ref:${clientRef}`,
          "sbi:123456789",
          "frn:1234567890",
          "crn:1234567890",
        ],
        agreements: {},
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        identifiers: {
          sbi: "123456789",
          frn: "1234567890",
          crn: "1234567890",
        },
        metadata: {
          wubble: "wobble",
        },
        phases: [
          {
            code: "PHASE_1",
            versions: [
              {
                version: 1,
                source: "CUSTOMER",
                submittedAt,
                configVersion: "1.0.0",
                answers: {
                  question1: "test answer",
                },
              },
            ],
          },
        ],
      },
    ]);

    await expect(env.CW__SQS__CREATE_NEW_CASE_QUEUE_URL).toHaveReceived({
      id: expect.any(String),
      time: expect.any(String),
      source: "fg-gas-backend",
      specversion: "1.0",
      type: `cloud.defra.local.fg-gas-backend.case.create`,
      datacontenttype: "application/json",
      traceparent: "xxxx-xxxx-xxxx-xxxx",
      messageGroupId: clientRef + "-test-code-1",
      data: {
        caseRef: clientRef,
        previousCaseRef: null,
        workflowCode: "test-code-1",
        payload: {
          originalConfigVersion: "1.0.0",
          createdAt: expect.any(String),
          submittedAt: expect.any(String),
          identifiers: {
            sbi: "123456789",
            frn: "1234567890",
            crn: "1234567890",
          },
          metadata: {
            wubble: "wobble",
          },
          answers: {
            question1: "test answer",
          },
        },
      },
    });
  });

  it("returns 400 when schema validation fails", async () => {
    await insertGrant({
      code: "test-code-1",
      version: "0.0.0",
      metadata: {
        description: "test description 1",
        startDate: "2100-01-01T00:00:00.000Z",
      },
      actions: [],
      amendablePositions: [],

      phases: [
        {
          code: "PHASE_1",
          questions: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
              question1: {
                type: "string",
                description: "This is a test question",
              },
            },
          },
          stages: [
            { code: "STAGE_1", statuses: [{ code: "NEW", validFrom: [] }] },
          ],
        },
      ],
    });

    await seedConfigVersion(db, "test-code-1");

    let response;
    try {
      await wreck.post("/grants/test-code-1/applications", {
        json: true,
        payload: {
          metadata: {
            clientRef: "12345",
            submittedAt: new Date(),
            sbi: "123456789",
            frn: "1234567890",
            crn: "1234567890",
            defraId: "1234567890",
            configVersion: "1.0.0",
          },
          answers: {
            question1: 42, // Invalid type
          },
        },
      });
    } catch (err) {
      response = err.data.payload;
    }

    const documents = await applications
      .find({}, { projection: { _id: 0 } })
      .toArray();

    expect(documents).toEqual([]);

    expect(response).toEqual({
      statusCode: 400,
      error: "Bad Request",
      message:
        'Application with clientRef "12345" has invalid answers: question1 must be string',
    });
  });

  it("returns 400 when an answer has more decimal places than its question allows", async () => {
    await insertGrant({
      code: "test-code-1",
      version: "0.0.0",
      metadata: {
        description: "test description 1",
        startDate: "2100-01-01T00:00:00.000Z",
      },
      actions: [],
      amendablePositions: [],

      phases: [
        {
          code: "PHASE_1",
          questions: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
              hectares: {
                type: "number",
                fgMaxDecimalPlaces: 4,
              },
            },
          },
          stages: [
            { code: "STAGE_1", statuses: [{ code: "NEW", validFrom: [] }] },
          ],
        },
      ],
    });

    await seedConfigVersion(db, "test-code-1");

    let response;
    try {
      await wreck.post("/grants/test-code-1/applications", {
        json: true,
        payload: {
          metadata: {
            clientRef: "12345",
            submittedAt: new Date(),
            sbi: "123456789",
            frn: "1234567890",
            crn: "1234567890",
            defraId: "1234567890",
            configVersion: "1.0.0",
          },
          answers: {
            hectares: 270.54729999999995, // floating-point noise from a sum
          },
        },
      });
    } catch (err) {
      response = err.data.payload;
    }

    const documents = await applications
      .find({}, { projection: { _id: 0 } })
      .toArray();

    expect(documents).toEqual([]);

    expect(response).toEqual({
      statusCode: 400,
      error: "Bad Request",
      message:
        'Application with clientRef "12345" has invalid answers: hectares must have at most 4 decimal places',
    });
  });

  it("returns 409 when clientRef exists", async () => {
    await insertGrant({
      code: "test-code-1",
      version: "0.0.0",
      metadata: {
        description: "test description 1",
        startDate: "2100-01-01T00:00:00.000Z",
      },
      actions: [],
      amendablePositions: [],

      phases: [
        {
          code: "PHASE_1",
          questions: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
              question1: {
                type: "string",
                description: "This is a test question",
              },
            },
          },
          stages: [
            { code: "STAGE_1", statuses: [{ code: "NEW", validFrom: [] }] },
          ],
        },
      ],
    });

    await seedConfigVersion(db, "test-code-1");

    await wreck.post("/grants/test-code-1/applications", {
      json: true,
      payload: {
        metadata: {
          clientRef: "12345",
          submittedAt: new Date(),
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

    let response;
    try {
      await wreck.post("/grants/test-code-1/applications", {
        json: true,
        payload: {
          metadata: {
            clientRef: "12345", // Duplicate clientRef
            submittedAt: new Date(),
            sbi: "123456789",
            frn: "1234567890",
            crn: "1234567890",
            defraId: "1234567890",
            configVersion: "1.0.0",
          },
          answers: {
            question1: "test answer 2",
          },
        },
      });
    } catch (err) {
      response = err.data.payload;
    }

    const documents = await applications
      .find({}, { projection: { _id: 0 } })
      .toArray();

    expect(documents).toEqual([
      {
        phases: [
          {
            code: "PHASE_1",
            versions: [
              {
                version: 1,
                source: "CUSTOMER",
                submittedAt: expect.any(Date),
                configVersion: "1.0.0",
                answers: { question1: "test answer" },
              },
            ],
          },
        ],
        clientRef: "12345",
        originalConfigVersion: "1.0.0",
        currentConfigVersion: "1.0.0",
        code: "test-code-1",
        refs: [
          "ref:12345",
          "sbi:123456789",
          "frn:1234567890",
          "crn:1234567890",
        ],
        identifiers: {
          crn: "1234567890",
          frn: "1234567890",
          sbi: "123456789",
        },
        metadata: {
          defraId: "1234567890",
        },
        agreements: {},
        currentPhase: "PHASE_1",
        currentStage: "STAGE_1",
        currentStatus: "NEW",
        createdAt: expect.any(String),
        submittedAt: expect.any(Date),
        updatedAt: expect.any(String),
      },
    ]);

    expect(response).toEqual({
      statusCode: 409,
      error: "Conflict",
      message: 'Application with clientRef "12345" exists',
    });
  });

  it("responds with 400 when the application send invalid unit value", async () => {
    await insertGrant(grant3);

    await seedConfigVersion(db, "test-code-3");

    let response;
    try {
      await wreck.post("/grants/test-code-3/applications", {
        json: true,
        payload: {
          metadata: {
            clientRef: "12345",
            submittedAt: new Date(),
            sbi: "123456789",
            frn: "1234567890",
            crn: "1234567890",
            defraId: "1234567890",
            configVersion: "1.0.0",
          },
          answers: {
            scheme: "SFI",
            year: 2025,
            hasCheckedLandIsUpToDate: true,
            actionApplications: [
              {
                parcelId: "123456",
                sheetId: "AB1234",
                code: "WEEDING",
                appliedFor: {
                  unit: "liters",
                  quantity: 2,
                },
              },
            ],
          },
        },
      });
    } catch (err) {
      response = err.data.payload;
    }

    expect(response).toEqual({
      statusCode: 400,
      error: "Bad Request",
      message:
        'Application with clientRef "12345" has invalid answers: actionApplications/0/appliedFor/unit must be equal to one of the allowed values',
    });
  });

  it("responds with 400 when the application send missing code value", async () => {
    await insertGrant(grant3);

    await seedConfigVersion(db, "test-code-3");

    let response;
    try {
      await wreck.post("/grants/test-code-3/applications", {
        json: true,
        payload: {
          metadata: {
            clientRef: "12345",
            submittedAt: new Date(),
            sbi: "123456789",
            frn: "1234567890",
            crn: "1234567890",
            defraId: "1234567890",
            configVersion: "1.0.0",
          },
          answers: {
            scheme: "SFI",
            year: 2025,
            hasCheckedLandIsUpToDate: true,
            actionApplications: [
              {
                parcelId: "123456",
                sheetId: "AB1234",
                appliedFor: {
                  unit: "count",
                  quantity: 1,
                },
              },
            ],
          },
        },
      });
    } catch (err) {
      response = err.data.payload;
    }

    expect(response).toEqual({
      statusCode: 400,
      error: "Bad Request",
      message:
        "Application with clientRef \"12345\" has invalid answers: actionApplications/0 must have required property 'code'",
    });
  });

  it("responds with 400 when the application send invalid sheet value", async () => {
    await insertGrant(grant3);

    await seedConfigVersion(db, "test-code-3");

    let response;
    try {
      await wreck.post("/grants/test-code-3/applications", {
        json: true,
        payload: {
          metadata: {
            clientRef: "12345",
            submittedAt: new Date(),
            sbi: "123456789",
            frn: "1234567890",
            crn: "1234567890",
            defraId: "1234567890",
            configVersion: "1.0.0",
          },
          answers: {
            scheme: "SFI",
            year: 2025,
            hasCheckedLandIsUpToDate: true,
            actionApplications: [
              {
                parcelId: "123456",
                sheetId: "A1234",
                code: "TREE_PLANTING",
                appliedFor: {
                  unit: "ha",
                  quantity: 3,
                },
              },
            ],
          },
        },
      });
    } catch (err) {
      response = err.data.payload;
    }

    expect(response).toEqual({
      statusCode: 400,
      error: "Bad Request",
      message:
        'Application with clientRef "12345" has invalid answers: actionApplications/0/sheetId must match pattern "[A-Z]{2}[0-9]{4}"',
    });
  });

  it("replaces an existing application when replacement is allowed", async () => {
    await insertGrant({
      code: "test-code-1",
      version: "0.0.0",
      metadata: {
        description: "test description 1",
        startDate: "2100-01-01T00:00:00.000Z",
      },
      actions: [],
      amendablePositions: ["PHASE_1:STAGE_1:NEW"],
      phases: [
        {
          code: "PHASE_1",
          questions: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
              question1: {
                type: "string",
                description: "This is a test question",
              },
            },
          },
          stages: [
            { code: "STAGE_1", statuses: [{ code: "NEW", validFrom: [] }] },
          ],
        },
      ],
    });

    await seedConfigVersion(db, "test-code-1");

    const previousClientRef = `cr-prev-${randomUUID()}`;
    const newClientRef = `cr-new-${randomUUID()}`;
    const submittedAt = new Date();

    await applications.insertOne({
      currentPhase: "PHASE_1",
      currentStage: "STAGE_1",
      currentStatus: "NEW",
      clientRef: previousClientRef,
      code: "test-code-1",
      originalConfigVersion: "1.0.0",
      currentConfigVersion: "1.0.0",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      submittedAt: new Date("2024-01-01T00:00:00.000Z"),
      identifiers: { sbi: "123456789", frn: "1234567890", crn: "1234567890" },
      metadata: { defraId: "1234567890" },
      phases: [
        {
          code: "PHASE_1",
          versions: [
            {
              version: 1,
              source: "CUSTOMER",
              submittedAt: new Date("2024-01-01T00:00:00.000Z"),
              configVersion: "1.0.0",
              answers: { question1: "original answer" },
            },
          ],
        },
      ],
      agreements: {},
    });

    await applicationSeries.insertOne({
      clientRefs: [previousClientRef],
      latestClientRef: previousClientRef,
      latestClientId: "previous-application-id",
      code: "test-code-1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const response = await wreck.post("/grants/test-code-1/applications", {
      headers: {
        "x-cdp-request-id": "xxxx-xxxx-xxxx-xxxx",
      },
      payload: {
        metadata: {
          clientRef: newClientRef,
          previousClientRef,
          submittedAt,
          sbi: "123456789",
          frn: "1234567890",
          crn: "1234567890",
          defraId: "1234567890",
          configVersion: "1.0.0",
        },
        answers: {
          question1: "replacement answer",
        },
      },
    });

    expect(response.res.statusCode).toEqual(204);

    const newApplicationDocs = await applications
      .find({ clientRef: newClientRef }, { projection: { _id: 0 } })
      .toArray();

    expect(newApplicationDocs).toEqual([
      {
        currentPhase: "PHASE_1",
        currentStage: "STAGE_1",
        currentStatus: "NEW",
        clientRef: newClientRef,
        originalConfigVersion: "1.0.0",
        currentConfigVersion: "1.0.0",
        submittedAt,
        code: "test-code-1",
        refs: [
          `ref:${newClientRef}`,
          "sbi:123456789",
          "frn:1234567890",
          "crn:1234567890",
          `ref:${previousClientRef}`,
        ],
        agreements: {},
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        identifiers: {
          sbi: "123456789",
          frn: "1234567890",
          crn: "1234567890",
        },
        metadata: {
          defraId: "1234567890",
          previousClientRef,
        },
        phases: [
          {
            code: "PHASE_1",
            versions: [
              {
                version: 1,
                source: "CUSTOMER",
                submittedAt,
                configVersion: "1.0.0",
                answers: {
                  question1: "replacement answer",
                },
              },
            ],
          },
        ],
      },
    ]);

    const seriesDocs = await applicationSeries
      .find({ latestClientRef: newClientRef }, { projection: { _id: 0 } })
      .toArray();

    expect(seriesDocs).toEqual([
      {
        clientRefs: expect.arrayContaining([previousClientRef, newClientRef]),
        latestClientRef: newClientRef,
        latestClientId: expect.any(String),
        code: "test-code-1",
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      },
    ]);
    expect(seriesDocs[0].clientRefs).toHaveLength(2);

    await expect(outbox).toHaveRecord({
      target: env.GAS__SNS__GRANT_APPLICATION_CREATED_TOPIC_ARN,
    });

    await expect(
      env.GAS__SQS__GRANT_APPLICATION_CREATED_QUEUE_URL,
    ).toHaveReceived({
      id: expect.any(String),
      time: expect.any(String),
      source: "fg-gas-backend",
      specversion: "1.0",
      type: `cloud.defra.local.fg-gas-backend.application.created`,
      datacontenttype: "application/json",
      traceparent: "xxxx-xxxx-xxxx-xxxx",
      data: {
        clientRef: newClientRef,
        code: "test-code-1",
        originalConfigVersion: "1.0.0",
        status: "PHASE_1:STAGE_1:NEW",
      },
      messageGroupId: `${newClientRef}-test-code-1`,
    });
  });

  it("returns 409 when replacing an application that does not allow replacement", async () => {
    await insertGrant({
      code: "test-code-2",
      version: "0.0.0",
      metadata: {
        description: "test description 1",
        startDate: "2100-01-01T00:00:00.000Z",
      },
      actions: [],
      amendablePositions: [],
      phases: [
        {
          code: "PHASE_1",
          questions: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
              question1: {
                type: "string",
                description: "This is a test question",
              },
            },
          },
          stages: [
            { code: "STAGE_1", statuses: [{ code: "NEW", validFrom: [] }] },
          ],
        },
      ],
    });

    await seedConfigVersion(db, "test-code-2");

    const previousClientRef = `cr-prev-${randomUUID()}`;

    await wreck.post("/grants/test-code-2/applications", {
      payload: {
        metadata: {
          clientRef: previousClientRef,
          submittedAt: new Date(),
          sbi: "123456789",
          frn: "1234567890",
          crn: "1234567890",
          defraId: "1234567890",
          configVersion: "1.0.0",
        },
        answers: {
          question1: "original answer",
        },
      },
    });

    let response;
    try {
      await wreck.post("/grants/test-code-2/applications", {
        json: true,
        payload: {
          metadata: {
            clientRef: `cr-new-${randomUUID()}`,
            previousClientRef,
            submittedAt: new Date(),
            sbi: "123456789",
            frn: "1234567890",
            crn: "1234567890",
            defraId: "1234567890",
            configVersion: "1.0.0",
          },
          answers: {
            question1: "replacement answer",
          },
        },
      });
    } catch (err) {
      response = err.data.payload;
    }

    expect(response).toEqual({
      statusCode: 409,
      error: "Conflict",
      message: expect.stringContaining(previousClientRef),
    });
  });

  it("returns 404 when the previous application does not exist", async () => {
    await insertGrant({
      code: "test-code-1",
      version: "0.0.0",
      metadata: {
        description: "test description 1",
        startDate: "2100-01-01T00:00:00.000Z",
      },
      actions: [],
      amendablePositions: [],
      phases: [
        {
          code: "PHASE_1",
          questions: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
              question1: {
                type: "string",
                description: "This is a test question",
              },
            },
          },
          stages: [
            { code: "STAGE_1", statuses: [{ code: "NEW", validFrom: [] }] },
          ],
        },
      ],
    });

    await seedConfigVersion(db, "test-code-1");

    let response;
    try {
      await wreck.post("/grants/test-code-1/applications", {
        json: true,
        payload: {
          metadata: {
            clientRef: `cr-new-${randomUUID()}`,
            previousClientRef: "non-existent-ref",
            submittedAt: new Date(),
            sbi: "123456789",
            frn: "1234567890",
            crn: "1234567890",
            defraId: "1234567890",
            configVersion: "1.0.0",
          },
          answers: {
            question1: "answer",
          },
        },
      });
    } catch (err) {
      response = err.data.payload;
    }

    expect(response).toEqual({
      statusCode: 404,
      error: "Not Found",
      message:
        'Application with clientRef "non-existent-ref" and code "test-code-1" not found',
    });
  });

  it("responds with 400 when the application send invalid parcel Id value", async () => {
    await insertGrant(grant3);

    await seedConfigVersion(db, "test-code-3");

    let response;
    try {
      await wreck.post("/grants/test-code-3/applications", {
        json: true,
        payload: {
          metadata: {
            clientRef: "12345",
            submittedAt: new Date(),
            sbi: "123456789",
            frn: "1234567890",
            crn: "1234567890",
            defraId: "1234567890",
            configVersion: "1.0.0",
          },
          answers: {
            scheme: "SFI",
            year: 2025,
            hasCheckedLandIsUpToDate: true,
            actionApplications: [
              {
                parcelId: "abc123",
                sheetId: "AB1234",
                code: "TREE_PLANTING",
                appliedFor: {
                  unit: "ha",
                  quantity: 10,
                },
              },
            ],
          },
        },
      });
    } catch (err) {
      response = err.data.payload;
    }

    expect(response).toEqual({
      statusCode: 400,
      error: "Bad Request",
      message:
        'Application with clientRef "12345" has invalid answers: actionApplications/0/parcelId must match pattern "^\\d+$"',
    });
  });

  // The audit topic is standard, not FIFO. Asserting the row is merely written
  // would still pass if the subscriber could not publish it - it would retry
  // and land in DEAD_LETTER. Wait for it to actually drain.
  it("publishes the SUBMIT_APPLICATION audit event and marks the outbox row complete", async () => {
    await createGrant();

    const { clientRef } = await submitApplication(db);

    await expect(outbox).toHaveRecord({
      "event.audit.entities.entityid": clientRef,
      status: "COMPLETED",
    });

    const completed = await outbox.findOne({
      "event.audit.entities.entityid": clientRef,
      status: "COMPLETED",
    });

    expect(completed.completionDate).toBeDefined();
    // messageGroupId is an SNS FIFO transport parameter - it must never be
    // published inside the message body, where it fails the audit schema.
    expect(completed.event).not.toHaveProperty("messageGroupId");
  });
});
