import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  acceptedRecord,
  legacyRecord,
  legacyVersion,
} from "../../../test/fixtures/legacy-fptt-agreement.js";
import { config } from "../../common/config.js";
import { withTransaction } from "../../common/with-transaction.js";
import {
  findAgreementNumberBySourceIdentity,
  findStoredAgreement,
  insertImportedAgreement,
} from "../repositories/legacy-agreement-import.repository.js";
import {
  buildAgreementDocumentPageModel,
  buildAgreementPageModel,
} from "../services/build-agreement-page-model.js";
import { fetchLegacyAgreements } from "../services/fetch-legacy-agreements.js";
import { importLegacyAgreementsUseCase } from "./import-legacy-agreements.use-case.js";
import { loadAgreementDefinition } from "./load-agreement-definition.js";

vi.mock("../../common/with-transaction.js");
vi.mock("../repositories/legacy-agreement-import.repository.js");
vi.mock("../services/build-agreement-page-model.js");
vi.mock("../services/fetch-legacy-agreements.js");
vi.mock("./load-agreement-definition.js");

const CODE = "frps-private-beta";
const ACTOR = "0f0e0d0c-0b0a-4908-8706-050403020100";

const otherRecord = () => {
  const record = acceptedRecord();
  record.agreement.agreementNumber = "FPTT987654321";
  record.agreement.clientRef = "client-ref-2";
  for (const version of record.versions) {
    version.clientRef = "client-ref-2";
  }
  return record;
};

// The two collections, keyed by Agreement Number.
let stored;

const run = () =>
  importLegacyAgreementsUseCase({ code: CODE, importedBy: ACTOR });

describe("importLegacyAgreementsUseCase", () => {
  beforeEach(() => {
    stored = new Map();
    config.legacyAgreementImport = { configVersion: "1.0.0" };
    const session = { id: "session" };
    withTransaction.mockImplementation((work) => work(session));
    findStoredAgreement.mockImplementation(async (agreementNumber) =>
      structuredClone(
        stored.get(agreementNumber) ?? { current: null, versions: [] },
      ),
    );
    findAgreementNumberBySourceIdentity.mockResolvedValue(null);
    insertImportedAgreement.mockImplementation(async (documents) => {
      stored.set(documents.current._id, structuredClone(documents));
    });
    loadAgreementDefinition.mockResolvedValue({
      resolvePageForState: (state) => ({ pageId: state }),
    });
    buildAgreementPageModel.mockResolvedValue({});
    buildAgreementDocumentPageModel.mockResolvedValue({});
    fetchLegacyAgreements.mockResolvedValue([acceptedRecord(), otherRecord()]);
  });

  it("imports every Agreement with the pinned Definition version", async () => {
    const report = await run();

    expect(loadAgreementDefinition).toHaveBeenCalledWith({
      code: CODE,
      configVersion: "1.0.0",
      resolution: "exact",
    });
    expect(report).toMatchObject({
      code: CODE,
      configVersion: "1.0.0",
      imported: 2,
      skipped: 0,
      failed: 0,
    });
    expect(report.agreements[0]).toEqual({
      agreementNumber: "FPTT123456789",
      outcome: "imported",
      source: { state: "accepted", versions: 2, claimId: "R00000007" },
      gas: { state: "accepted", versions: 2, claimId: "R00000007" },
    });

    const { current, versions } = stored.get("FPTT123456789");
    expect(current).toMatchObject({
      _id: "FPTT123456789",
      state: "accepted",
      version: 2,
      configVersion: "1.0.0",
      migration: {
        source: "farming-grants-agreements-api",
        importedBy: ACTOR,
      },
    });
    expect(versions.map(({ version }) => version)).toEqual([1, 2]);
    expect(versions[1].legacy.invoices[0].invoiceNumber).toBe(
      "R00000007-V001Q2",
    );
  });

  it("render-checks every version on its state's page and the document", async () => {
    await run();

    expect(buildAgreementPageModel).toHaveBeenCalledTimes(4);
    expect(buildAgreementPageModel).toHaveBeenCalledWith(
      expect.objectContaining({ page: "accepted", mode: "view" }),
    );
    expect(buildAgreementDocumentPageModel).toHaveBeenCalledTimes(4);
  });

  it("skips Agreements already imported identically", async () => {
    await run();
    insertImportedAgreement.mockClear();

    const report = await run();

    expect(report).toMatchObject({ imported: 0, skipped: 2, failed: 0 });
    expect(insertImportedAgreement).not.toHaveBeenCalled();
  });

  it("reports a conflict and writes nothing when GAS holds different data", async () => {
    await run();
    stored.get("FPTT987654321").current.state = "terminated";
    stored.delete("FPTT123456789");
    insertImportedAgreement.mockClear();

    const report = await run();

    expect(report).toMatchObject({ imported: 0, skipped: 0, failed: 1 });
    expect(report.agreements).toEqual([
      expect.objectContaining({
        agreementNumber: "FPTT123456789",
        outcome: "not imported",
        gas: null,
      }),
      expect.objectContaining({
        agreementNumber: "FPTT987654321",
        outcome: "conflict",
        reason: "a different Agreement with this number is already in GAS",
      }),
    ]);
    expect(insertImportedAgreement).not.toHaveBeenCalled();
  });

  it("writes nothing when any record cannot be mapped", async () => {
    const broken = otherRecord();
    broken.versions[1].applicant = undefined;
    broken.versions[1].payment.payments[0].totalPaymentPence = 1;
    fetchLegacyAgreements.mockResolvedValue([acceptedRecord(), broken]);

    const report = await run();

    expect(report).toMatchObject({ imported: 0, failed: 1 });
    expect(report.agreements[1]).toMatchObject({
      agreementNumber: "FPTT987654321",
      outcome: "failed",
      reason: expect.stringMatching(/^version 2: /),
    });
    expect(insertImportedAgreement).not.toHaveBeenCalled();
  });

  it("writes nothing when a version cannot be rendered", async () => {
    buildAgreementDocumentPageModel.mockRejectedValueOnce(
      new Error('Unable to build page model "document"'),
    );

    const report = await run();

    expect(report.failed).toBe(1);
    expect(report.agreements[0].reason).toBe(
      'Unable to build page model "document"',
    );
    expect(insertImportedAgreement).not.toHaveBeenCalled();
  });

  it("rejects a record for another grant code", async () => {
    const woodland = legacyRecord([legacyVersion()]);
    woodland.grant.code = "woodland";
    fetchLegacyAgreements.mockResolvedValue([woodland]);

    const report = await run();

    expect(report.agreements[0]).toMatchObject({
      outcome: "failed",
      reason: 'grant code "woodland" is not "frps-private-beta"',
    });
    expect(insertImportedAgreement).not.toHaveBeenCalled();
  });

  it("reports a conflict when another GAS Agreement holds the clientRef", async () => {
    findAgreementNumberBySourceIdentity.mockImplementation(
      async ({ clientRef }) =>
        clientRef === "client-ref-2" ? "FPTT555555555" : null,
    );

    const report = await run();

    expect(report.agreements[1]).toMatchObject({
      agreementNumber: "FPTT987654321",
      outcome: "conflict",
      reason: "FPTT555555555 in GAS has the same clientRef",
    });
    expect(report.agreements[0].outcome).toBe("not imported");
    expect(insertImportedAgreement).not.toHaveBeenCalled();
  });

  it("reports a conflict when two source records share a clientRef", async () => {
    const twin = acceptedRecord();
    twin.agreement.agreementNumber = "FPTT987654321";
    fetchLegacyAgreements.mockResolvedValue([acceptedRecord(), twin]);

    const report = await run();

    expect(report.agreements.map(({ outcome }) => outcome)).toEqual([
      "conflict",
      "conflict",
    ]);
    expect(report.agreements[0].reason).toBe(
      "another legacy Agreement has the same clientRef",
    );
    expect(insertImportedAgreement).not.toHaveBeenCalled();
  });

  it("still reports when a record is missing its parts", async () => {
    fetchLegacyAgreements.mockResolvedValue([acceptedRecord(), {}]);

    const report = await run();

    expect(report.agreements[1]).toMatchObject({
      outcome: "failed",
      source: { versions: 0 },
      gas: null,
    });
    expect(report.failed).toBe(1);
    expect(insertImportedAgreement).not.toHaveBeenCalled();
  });

  it("aborts when GAS changes between the check and the write", async () => {
    findStoredAgreement.mockImplementation(async (agreementNumber, session) =>
      session
        ? { current: { _id: agreementNumber }, versions: [] }
        : { current: null, versions: [] },
    );

    await expect(run()).rejects.toThrow(
      "FPTT123456789 changed in GAS during the import",
    );
    expect(insertImportedAgreement).not.toHaveBeenCalled();
  });
});
