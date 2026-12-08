import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { db } from "../../common/mongo-client.js";
import { AgreementVersion } from "../models/agreement-version.js";
import { Agreement } from "../models/agreement.js";
import {
  agreementsCollection,
  findAgreementByNumber,
  findAgreementBySourceIdentity,
  findVersionByIdempotencyKey,
  insertAgreementVersion,
  insertCurrentAgreement,
  replaceCurrentAgreement,
  versionsCollection,
} from "./agreement.repository.js";

vi.mock("../../common/mongo-client.js");

const agreement = new Agreement({
  agreementNumber: "PMF900000001",
  version: 1,
  code: "pigs-might-fly",
  clientRef: "xnp-rr3-nfa",
  configVersion: "1.0.1",
  correlationId: "b5e8b244-6d60-42cd-8da6-3294c7439239",
  identifiers: { sbi: "900000013" },
  schemeCode: "WMP",
  name: "Oakridge Estate WMP",
  applicant: {
    business: {
      name: "Oakridge Estate",
      address: { line1: "Farm House", postalCode: "YO1 1AA" },
    },
    customer: { name: { first: "Alex", last: "Farmer" } },
  },
  application: { whitePigsCount: 5 },
  actions: [{ id: "action:1", code: "largeWhite" }],
  items: [],
  totalAmountPence: 5000,
  state: "offered",
  createdAt: "2026-07-17T11:29:00.000Z",
  updatedAt: "2026-07-17T11:29:00.000Z",
});

describe("single Agreement repository", () => {
  it("reads the current Agreement by number from the primary", async () => {
    const findOne = vi.fn().mockResolvedValue({
      _id: agreement.agreementNumber,
      ...structuredClone(agreement),
      migration: { name: "woodland", sourceChecksum: "internal" },
    });
    db.collection.mockReturnValue({ findOne });
    const session = {};

    const result = await findAgreementByNumber(
      agreement.agreementNumber,
      session,
    );

    expect(db.collection).toHaveBeenCalledWith(agreementsCollection);
    expect(findOne).toHaveBeenCalledWith(
      { _id: agreement.agreementNumber },
      { session, readPreference: "primary" },
    );
    expect(result).toEqual(agreement);
    expect(result).not.toHaveProperty("migration");
  });

  it("reads an idempotent action result from the primary", async () => {
    const idempotencyKey = "9ea924aa-45e9-43a7-888e-c25054ea658c";
    const version = new AgreementVersion({
      agreementNumber: agreement.agreementNumber,
      version: 2,
      snapshot: new Agreement({ ...agreement, version: 2 }),
      versionedAt: "2026-07-18T09:15:00.000Z",
      actionExecution: { name: "accept", idempotencyKey },
    });
    const document = structuredClone(version);
    document.snapshot.legacy = {
      source: "legacy-agreements",
      checksum: "internal",
      envelope: { applicant: "private" },
    };
    const findOne = vi.fn().mockResolvedValue(document);
    db.collection.mockReturnValue({ findOne });
    const session = {};

    const result = await findVersionByIdempotencyKey(
      agreement.agreementNumber,
      idempotencyKey,
      session,
    );

    expect(db.collection).toHaveBeenCalledWith(versionsCollection);
    expect(findOne).toHaveBeenCalledWith(
      {
        agreementNumber: agreement.agreementNumber,
        "actionExecution.idempotencyKey": idempotencyKey,
      },
      { session, readPreference: "primary" },
    );
    expect(result).toEqual(version);
    expect(result.snapshot).not.toHaveProperty("legacy");
  });

  it("finds the current Agreement by code and client reference", async () => {
    const findOne = vi.fn().mockResolvedValue({
      _id: agreement.agreementNumber,
      ...structuredClone(agreement),
    });
    db.collection.mockReturnValue({ findOne });

    const result = await findAgreementBySourceIdentity({
      code: agreement.code,
      clientRef: agreement.clientRef,
    });

    expect(db.collection).toHaveBeenCalledWith(agreementsCollection);
    expect(findOne).toHaveBeenCalledWith(
      { code: agreement.code, clientRef: agreement.clientRef },
      { session: undefined },
    );
    expect(result).toEqual(agreement);
  });

  it.each([
    ["by number", () => findAgreementByNumber("PMF900000009")],
    [
      "by code and client reference",
      () =>
        findAgreementBySourceIdentity({
          code: agreement.code,
          clientRef: "unknown",
        }),
    ],
  ])("answers null for an agreement it cannot find %s", async (_name, find) => {
    db.collection.mockReturnValue({ findOne: vi.fn().mockResolvedValue(null) });

    await expect(find()).resolves.toBeNull();
  });

  it("stores Agreement Number as the current document id", async () => {
    const insertOne = vi.fn();
    db.collection.mockReturnValue({ insertOne });
    const session = {};

    await insertCurrentAgreement(agreement, session);

    const [document] = insertOne.mock.calls[0];
    expect(insertOne).toHaveBeenCalledWith(
      { _id: agreement.agreementNumber, ...structuredClone(agreement) },
      { session },
    );
    expect(document).toMatchObject({
      schemeCode: "WMP",
      name: "Oakridge Estate WMP",
      applicant: {
        business: { name: "Oakridge Estate" },
        customer: { name: { first: "Alex", last: "Farmer" } },
      },
      application: { whitePigsCount: 5 },
      actions: [{ id: "action:1", code: "largeWhite" }],
      items: [],
      totalAmountPence: 5000,
    });
    expect(document).not.toHaveProperty("acceptedAt");
    expect(document).not.toHaveProperty("paymentCalculation");
    expect(document).not.toHaveProperty("supplementaryData");
  });

  it("replaces the current Agreement only at the expected version", async () => {
    const replaceOne = vi.fn().mockResolvedValue({ modifiedCount: 1 });
    db.collection.mockReturnValue({ replaceOne });
    const nextAgreement = new Agreement({
      ...agreement,
      version: 2,
      state: "accepted",
      updatedAt: "2026-07-18T09:15:00.000Z",
    });
    const session = {};

    await replaceCurrentAgreement(nextAgreement, 1, session);

    expect(db.collection).toHaveBeenCalledWith(agreementsCollection);
    expect(replaceOne).toHaveBeenCalledWith(
      { _id: agreement.agreementNumber, version: 1 },
      { _id: agreement.agreementNumber, ...structuredClone(nextAgreement) },
      { session },
    );
  });

  it("stores the complete immutable Version snapshot without a domain id", async () => {
    const insertOne = vi.fn();
    db.collection.mockReturnValue({ insertOne });
    const version = AgreementVersion.create({
      agreement,
      versionedAt: agreement.createdAt,
    });

    await insertAgreementVersion(version);

    const [document] = insertOne.mock.calls[0];
    expect(db.collection).toHaveBeenCalledWith(versionsCollection);
    expect(insertOne).toHaveBeenCalledWith(
      {
        agreementNumber: agreement.agreementNumber,
        version: 1,
        snapshot: structuredClone(agreement),
        versionedAt: agreement.createdAt,
      },
      { session: undefined },
    );
    expect(document.snapshot).toMatchObject({
      schemeCode: "WMP",
      name: "Oakridge Estate WMP",
      applicant: {
        business: { name: "Oakridge Estate" },
        customer: { name: { first: "Alex", last: "Farmer" } },
      },
      application: { whitePigsCount: 5 },
      actions: [{ id: "action:1", code: "largeWhite" }],
      items: [],
      totalAmountPence: 5000,
    });
    expect(document.snapshot).not.toHaveProperty("acceptedAt");
    expect(document.snapshot).not.toHaveProperty("paymentCalculation");
    expect(document.snapshot).not.toHaveProperty("supplementaryData");
  });

  describe("a stored agreement with requirements", () => {
    const stored = JSON.parse(
      readFileSync(
        new URL(
          "../../../test/fixtures/requirements/stored-agreement.json",
          import.meta.url,
        ),
      ),
    );

    const load = async (document) => {
      db.collection.mockReturnValue({
        findOne: vi.fn().mockResolvedValue(structuredClone(document)),
      });
      return findAgreementByNumber(stored.agreementNumber);
    };

    const save = async (record) => {
      const replaceOne = vi.fn().mockResolvedValue({ modifiedCount: 1 });
      db.collection.mockReturnValue({ replaceOne });
      await replaceCurrentAgreement(record, record.version);
      return replaceOne.mock.calls[0][1];
    };

    it("is stored exactly as it was read, and reads back the same", async () => {
      const saved = await save(await load(stored));
      const savedAgain = await save(await load(saved));

      expect(JSON.stringify(saved)).toBe(JSON.stringify(stored));
      expect(JSON.stringify(savedAgain)).toBe(JSON.stringify(stored));
    });

    it("keeps its version snapshot as it was read", async () => {
      const { _id, ...snapshot } = stored;
      const findOne = vi.fn().mockResolvedValue({
        agreementNumber: stored.agreementNumber,
        version: stored.version,
        snapshot: structuredClone(snapshot),
        versionedAt: stored.updatedAt,
      });
      const insertOne = vi.fn();
      db.collection.mockReturnValue({ findOne, insertOne });

      await insertAgreementVersion(
        await findVersionByIdempotencyKey(stored.agreementNumber, "key"),
      );

      expect(JSON.stringify(insertOne.mock.calls[0][0].snapshot)).toBe(
        JSON.stringify(snapshot),
      );
    });
  });
});
