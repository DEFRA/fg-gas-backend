import { MongoClient } from "mongodb";
import { readFileSync } from "node:fs";
import { env } from "node:process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { wreck } from "../helpers/wreck.js";

const agreementNumber = "PMF823153886";
const code = "pigs-might-fly";
const clientRef = "document-view-client";
const sbi = "900000016";
const configVersion = "1.0.1";
const createdAt = "2026-07-15T12:00:00.000Z";
// The test GAS container has no LAND_GRANTS_URL, so point the payment
// calculation at LAND_DATA, which it does have. Viewing never calls it.
const fpttAgreementDefinition = (() => {
  const definition = JSON.parse(
    readFileSync(
      new URL("../fixtures/fptt-agreement-definition.json", import.meta.url),
      "utf8",
    ),
  );
  definition.processDefinitions.CALCULATE_FPTT_PAYMENT.endpoint.service =
    "LAND_DATA";
  return definition;
})();

const agreement = {
  _id: agreementNumber,
  agreementNumber,
  version: 1,
  code,
  clientRef,
  configVersion,
  correlationId: "7e8c624d-6cf3-4ac5-bb84-a6f6701a6b7d",
  identifiers: { sbi },
  applicant: {
    business: {
      name: "Gotham City Pigs Ltd",
      address: {
        line1: "1 Wayne Manor",
        city: "Gotham",
        postalCode: "GC1 1AA",
      },
    },
    customer: {
      name: {
        title: "Mx",
        first: "Bruce",
        middle: "Thomas",
        last: "Wayne",
      },
    },
  },
  application: { businessName: "Gotham City Pigs" },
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
  state: "offered",
  createdAt,
  updatedAt: createdAt,
};

const documentHeaders = {
  "x-agreement-source": "defra",
  "x-agreement-code": code,
  "x-agreement-sbi": sbi,
};

const getAgreementDocument = (headers = documentHeaders) =>
  wreck.request("GET", `/agreements/${agreementNumber}/document`, { headers });

const explicitTree = (components) => [
  {
    component: "grid-row",
    components: [{ component: "grid-column", width: "two-thirds", components }],
  },
];

const contentComponents = (pageModel) =>
  pageModel.components[0].components[0].components;

const sectionComponents = (section) => contentComponents(section);

describe("read-only Agreement document", () => {
  let agreements;
  let client;
  let outbox;

  beforeAll(async () => {
    client = await MongoClient.connect(env.MONGO_URI);
    agreements = client.db().collection("agreements__agreements");
    outbox = client.db().collection("outbox");
  });

  beforeEach(async () => {
    await Promise.all([
      agreements.deleteMany({ agreementNumber }),
      outbox.deleteMany({ "event.audit.entities.entityid": agreementNumber }),
    ]);
    await agreements.insertOne(structuredClone(agreement));
  });

  afterAll(async () => {
    await Promise.all([
      agreements.deleteMany({ agreementNumber }),
      outbox.deleteMany({ "event.audit.entities.entityid": agreementNumber }),
    ]);
    await client.close();
  });

  it("returns the configured document without applicant actions", async () => {
    const response = await getAgreementDocument();
    const payload = await wreck.read(response, { json: true });

    expect(response.statusCode).toBe(200);
    expect(payload).toMatchObject({
      agreement: { agreementNumber, code, clientRef, identifiers: { sbi } },
      page: {
        name: "document",
        title: "Pigs Might Fly agreement document",
        layout: "document",
        contents: true,
        print: true,
        watermark: { text: "DRAFT" },
      },
    });
    expect(payload.agreement.identifiers.sbi).toBe(sbi);
    expect(payload.agreement.applicant).toEqual({
      business: { name: "Gotham City Pigs Ltd" },
      customer: { name: { first: "Bruce", last: "Wayne" } },
    });
    expect(payload.agreement.applicant.business.address).toBeUndefined();
    expect(payload.agreement.applicant.customer.name.title).toBeUndefined();
    expect(payload.agreement.applicant.customer.name.middle).toBeUndefined();
    expect(contentComponents(payload)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          component: "notification-banner",
          title: "This is a draft version of your agreement",
        }),
      ]),
    );
    expect(payload.sections.map(({ id }) => id)).toEqual([
      "agreement-overview",
      "pigs-and-funding",
      "payment-schedule",
      "about-this-test-agreement",
    ]);
    expect(
      payload.sections.find(({ id }) => id === "pigs-and-funding"),
    ).toEqual({
      id: "pigs-and-funding",
      title: "Pigs and funding",
      components: explicitTree([
        {
          component: "table",
          head: [
            { text: "Pig type" },
            { text: "Number of pigs" },
            { text: "Funding amount" },
          ],
          rows: [[{ text: "Large White Pig" }, { text: 5 }, { text: "£50" }]],
        },
        {
          component: "summary-list",
          rows: [{ label: "Total funding", text: "£50" }],
        },
      ]),
    });
    expect(
      sectionComponents(
        payload.sections.find(({ id }) => id === "payment-schedule"),
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          component: "table",
          rows: [[{ text: "6 November 2026" }, { text: "£50" }]],
        }),
      ]),
    );
    await expect(outbox).toHaveRecord({
      target: env.GAS__SNS__AUDIT_TOPIC_ARN,
      "event.audit.entities.entity": "AGREEMENT",
      "event.audit.entities.action": "VIEW_AGREEMENT",
      "event.audit.entities.entityid": agreementNumber,
      "event.audit.status": "success",
      "event.audit.accounts.sbi": sbi,
      "event.audit.details.view": "document",
    });
  });

  it("audits a successful current Agreement view", async () => {
    const response = await wreck.request("GET", "/agreements/current", {
      headers: {
        ...documentHeaders,
        "x-agreement-client-ref": clientRef,
      },
    });

    expect(response.statusCode).toBe(200);
    await expect(outbox).toHaveRecord({
      target: env.GAS__SNS__AUDIT_TOPIC_ARN,
      "event.audit.entities.entity": "AGREEMENT",
      "event.audit.entities.action": "VIEW_AGREEMENT",
      "event.audit.entities.entityid": agreementNumber,
      "event.audit.status": "success",
      "event.audit.accounts.sbi": sbi,
      "event.audit.details.view": "current",
    });
  });

  it("returns the stored payment schedule without draft marking for an accepted Agreement document", async () => {
    await agreements.updateOne(
      { agreementNumber },
      {
        $set: {
          state: "accepted",
          acceptedAt: "2026-07-31T15:30:00.000Z",
        },
      },
    );

    const response = await getAgreementDocument();
    const payload = await wreck.read(response, { json: true });

    expect(response.statusCode).toBe(200);
    expect(payload.agreement.state).toBe("accepted");
    expect(payload.page.watermark).toBeUndefined();
    expect(payload).not.toHaveProperty("actions");
    expect(contentComponents(payload)).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ component: "notification-banner" }),
      ]),
    );
    expect(
      sectionComponents(
        payload.sections.find(({ id }) => id === "payment-schedule"),
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          component: "table",
          rows: [[{ text: "6 November 2026" }, { text: "£50" }]],
        }),
      ]),
    );
  });

  it("returns the same ETag as the Agreement's other routes", async () => {
    const response = await getAgreementDocument();

    expect(response.statusCode).toBe(200);
    expect(response.headers.etag).toBe(
      `"${agreementNumber}:1:${configVersion}"`,
    );
  });

  it("does not disclose the document to another SBI account", async () => {
    const response = await getAgreementDocument({
      ...documentHeaders,
      "x-agreement-sbi": "999999999",
    });

    expect(response.statusCode).toBe(404);
  });

  it("allows Caseworking to read a document when the grant and SBI match", async () => {
    const response = await getAgreementDocument({
      "x-agreement-source": "entra",
      "x-agreement-code": code,
      "x-agreement-sbi": sbi,
    });

    expect(response.statusCode).toBe(200);
  });

  it("requires Caseworking to provide an SBI", async () => {
    const response = await getAgreementDocument({
      "x-agreement-source": "entra",
      "x-agreement-code": code,
    });

    expect(response.statusCode).toBe(400);
  });

  it("does not disclose a document to Caseworking for another SBI", async () => {
    const response = await getAgreementDocument({
      "x-agreement-source": "entra",
      "x-agreement-code": code,
      "x-agreement-sbi": "999999999",
    });

    expect(response.statusCode).toBe(404);
  });
});

// FGP-1706: grants-ui sends its form slug `farm-payments` as the caller's grant
// code, but FPTT Agreements are stored as `frps-private-beta`.
describe("current FPTT Agreement for a farm-payments caller", () => {
  const fpttCode = "frps-private-beta";
  const fpttAgreementNumber = "FPTT823153886";
  const fpttClientRef = "farm-payments-alias-client";
  const fpttConfigVersion = "1.0.0";

  let client;
  let db;

  const getCurrentAgreement = (headers) =>
    wreck.request("GET", "/agreements/current", {
      headers: {
        "x-agreement-source": "defra",
        "x-agreement-code": "farm-payments",
        "x-agreement-sbi": sbi,
        "x-agreement-client-ref": fpttClientRef,
        ...headers,
      },
    });

  beforeAll(async () => {
    client = await MongoClient.connect(env.MONGO_URI);
    db = client.db();
  });

  beforeEach(async () => {
    await db
      .collection("agreements__agreements")
      .deleteMany({ agreementNumber: fpttAgreementNumber });
    await Promise.all([
      db.collection("agreements__agreements").insertOne({
        ...structuredClone(agreement),
        _id: fpttAgreementNumber,
        agreementNumber: fpttAgreementNumber,
        code: fpttCode,
        clientRef: fpttClientRef,
        configVersion: fpttConfigVersion,
      }),
      db.collection("agreements__definitions").insertOne({
        code: fpttCode,
        version: fpttConfigVersion,
        definition: structuredClone(fpttAgreementDefinition),
      }),
      db.collection("config_versions").insertOne({
        grantCode: fpttCode,
        version: fpttConfigVersion,
        major: 1,
        minor: 0,
        patch: 0,
        status: "active",
        fetchStatus: "fetched",
        definitions: {
          agreement: {
            s3Key: `${fpttCode}/${fpttConfigVersion}/gas/agreement.json`,
            fetchStatus: "fetched",
          },
        },
      }),
    ]);
  });

  afterAll(async () => {
    await db
      .collection("agreements__agreements")
      .deleteMany({ agreementNumber: fpttAgreementNumber });
    await client.close();
  });

  it("finds the stored frps-private-beta Agreement", async () => {
    const response = await getCurrentAgreement();
    const payload = await wreck.read(response, { json: true });

    expect(response.statusCode).toBe(200);
    expect(payload.agreement).toMatchObject({
      agreementNumber: fpttAgreementNumber,
      code: fpttCode,
    });
  });

  it("does not find it for another grant code", async () => {
    const response = await getCurrentAgreement({
      "x-agreement-code": "woodland",
    });

    expect(response.statusCode).toBe(404);
  });

  it("does not disclose it to another SBI account", async () => {
    const response = await getCurrentAgreement({
      "x-agreement-sbi": "999999999",
    });

    expect(response.statusCode).toBe(404);
  });
});
