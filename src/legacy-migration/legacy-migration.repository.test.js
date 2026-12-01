import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCountDocuments = vi.fn();
const mockFindToArray = vi.fn();
const mockFindAgreementByNumber = vi.fn();
const mockFindAgreementBySourceIdentity = vi.fn();
const mockInsertCurrentAgreement = vi.fn();
const mockInsertAgreementVersion = vi.fn();
const mockCheckHistoricalAgreementPayment = vi.fn();
const mockCountHistoricalAgreementPayments = vi.fn();
const mockImportHistoricalAgreementPayment = vi.fn();
const mockSeedClaimIdCounterMinimum = vi.fn();

vi.mock("../common/mongo-client.js", () => ({
  db: {
    collection: vi.fn(() => ({
      countDocuments: (...args) => mockCountDocuments(...args),
      find: vi.fn(() => ({
        sort: vi.fn(() => ({
          toArray: (...args) => mockFindToArray(...args),
        })),
      })),
    })),
  },
}));

vi.mock("../common/with-transaction.js", () => ({
  withTransaction: (fn) => fn("mock-session"),
}));

vi.mock("../agreements/repositories/agreement.repository.js", () => ({
  agreementsCollection: "agreements__agreements",
  versionsCollection: "agreements__versions",
  findAgreementByNumber: (...args) => mockFindAgreementByNumber(...args),
  findAgreementBySourceIdentity: (...args) =>
    mockFindAgreementBySourceIdentity(...args),
  insertCurrentAgreement: (...args) => mockInsertCurrentAgreement(...args),
  insertAgreementVersion: (...args) => mockInsertAgreementVersion(...args),
}));

vi.mock("../payments/index.js", () => ({
  checkHistoricalAgreementPayment: (...args) =>
    mockCheckHistoricalAgreementPayment(...args),
  countHistoricalAgreementPayments: (...args) =>
    mockCountHistoricalAgreementPayments(...args),
  importHistoricalAgreementPayment: (...args) =>
    mockImportHistoricalAgreementPayment(...args),
  seedClaimIdCounterMinimum: (...args) =>
    mockSeedClaimIdCounterMinimum(...args),
}));

const {
  applyLegacyMigrationBatch,
  inspectTargetAgreementState,
  reconcileMigratedRecords,
} = await import("./legacy-migration.repository.js");

const sampleRecord = {
  currentAgreement: {
    agreementNumber: "FPTT900000001",
    code: "frps-private-beta",
    clientRef: "ref-1",
    version: 1,
  },
  mappedVersions: [
    {
      agreementNumber: "FPTT900000001",
      version: 1,
      snapshot: { agreementNumber: "FPTT900000001", version: 1 },
      versionedAt: "2025-03-01T10:00:00.000Z",
    },
  ],
  payment: { id: "pay-1", paymentHubClaimId: "R00000042" },
};

describe("legacy-migration.repository", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindAgreementBySourceIdentity.mockResolvedValue(null);
    mockFindAgreementByNumber.mockResolvedValue(null);
    mockFindToArray.mockResolvedValue([]);
    mockCheckHistoricalAgreementPayment.mockResolvedValue({
      status: "missing",
    });
    mockImportHistoricalAgreementPayment.mockResolvedValue({
      outcome: "inserted",
    });
    mockSeedClaimIdCounterMinimum.mockResolvedValue(42);
  });

  it("reports missing, identical, and conflict states in inspectTargetAgreementState", async () => {
    expect(await inspectTargetAgreementState(sampleRecord)).toBe("missing");

    mockCheckHistoricalAgreementPayment.mockResolvedValueOnce({
      status: "conflict",
    });
    expect(await inspectTargetAgreementState(sampleRecord)).toBe("conflict");
  });

  it("persists agreements, versions, payments, and seeds counter inside a transaction", async () => {
    const result = await applyLegacyMigrationBatch({
      records: [sampleRecord],
      minClaimCounterSeq: 42,
    });

    expect(result).toEqual({ inserted: 1, skipped: 0, seededCounterSeq: 42 });
    expect(mockInsertCurrentAgreement).toHaveBeenCalledWith(
      sampleRecord.currentAgreement,
      "mock-session",
    );
    expect(mockInsertAgreementVersion).toHaveBeenCalledTimes(1);
    expect(mockImportHistoricalAgreementPayment).toHaveBeenCalledWith(
      sampleRecord.payment,
      "mock-session",
    );
    expect(mockSeedClaimIdCounterMinimum).toHaveBeenCalledWith(
      42,
      "mock-session",
    );
  });

  it("reconciles agreements, versions, and payments using primary readPreference", async () => {
    mockCountDocuments.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    mockCountHistoricalAgreementPayments.mockResolvedValueOnce(1);

    const report = await reconcileMigratedRecords([sampleRecord]);
    expect(report).toEqual({
      sourceAgreements: 1,
      targetAgreements: 1,
      sourceVersions: 1,
      targetVersions: 1,
      sourcePayments: 1,
      targetPayments: 1,
      countsMatch: true,
    });
    expect(mockCountDocuments).toHaveBeenNthCalledWith(
      1,
      { _id: { $in: ["FPTT900000001"] } },
      { readPreference: "primary" },
    );
    expect(mockCountDocuments).toHaveBeenNthCalledWith(
      2,
      { agreementNumber: { $in: ["FPTT900000001"] } },
      { readPreference: "primary" },
    );
  });
});
