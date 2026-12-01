import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildAgreementPageModel } from "../agreements/services/build-agreement-page-model.js";
import { loadAgreementDefinition } from "../agreements/use-cases/load-agreement-definition.js";
import {
  buildHistoricalAgreementPayment,
  findClaimIdCounterSequence,
} from "../payments/index.js";
import { fetchLegacyMigrationSource } from "./legacy-migration-source.js";
import {
  applyLegacyMigrationBatch,
  inspectTargetAgreementState,
  reconcileMigratedRecords,
} from "./legacy-migration.repository.js";
import {
  applyLegacyMigration,
  dryRunLegacyMigration,
} from "./run-legacy-migration.use-case.js";

vi.mock("../agreements/services/build-agreement-page-model.js");
vi.mock("../agreements/use-cases/load-agreement-definition.js");
vi.mock("../payments/index.js");
vi.mock("./legacy-migration-source.js");
vi.mock("./legacy-migration.repository.js");

const validChecksum = `sha256:${"a".repeat(64)}`;

const sampleRecord = {
  agreement: {
    agreementNumber: "FPTT900000001",
    clientRef: "ref-fptt-900000001",
  },
  grant: { code: "frps-private-beta" },
  versions: [
    {
      code: "frps-private-beta",
      scheme: "SFI",
      clientRef: "ref-fptt-900000001",
      correlationId: "corr-900000001",
      status: "offered",
      createdAt: new Date("2025-03-01T10:00:00.000Z"),
      updatedAt: new Date("2025-03-01T10:00:00.000Z"),
      identifiers: {
        sbi: "900000101",
        frn: "9000000001",
        crn: "900000202",
      },
      applicant: {
        business: {
          name: "River Meadow Farm",
          address: {
            line1: "1 Meadow Lane",
            city: "Testford",
            postalCode: "ZZ99 1AA",
          },
        },
        customer: { name: { first: "Alex", last: "Farmer" } },
      },
      application: {
        parcel: [
          {
            sheetId: "AA1234",
            parcelId: "1001",
            area: { quantity: 10, unit: "ha" },
            actions: [
              {
                code: "CMOR1",
                durationYears: 3,
                appliedFor: { quantity: 8, unit: "ha" },
              },
            ],
          },
        ],
      },
    },
  ],
  invoices: [],
};

describe("run-legacy-migration use cases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadAgreementDefinition).mockResolvedValue({
      configVersion: "1.0.0",
      resolvePageForState: vi.fn().mockReturnValue({ pageId: "offered" }),
    });
    vi.mocked(buildAgreementPageModel).mockResolvedValue({ title: "Offer" });
    vi.mocked(findClaimIdCounterSequence).mockResolvedValue(10);
    vi.mocked(buildHistoricalAgreementPayment).mockResolvedValue(null);
    vi.mocked(fetchLegacyMigrationSource).mockResolvedValue({
      code: "frps-private-beta",
      claimIdCounter: { counter: "claimIds", seq: 42 },
      agreements: [sampleRecord],
      sourceChecksum: validChecksum,
    });
    vi.mocked(inspectTargetAgreementState).mockResolvedValue("missing");
  });

  it("dry-run validates records, verifies rendering, and writes nothing", async () => {
    const report = await dryRunLegacyMigration({
      code: "frps-private-beta",
      configVersion: "1.0.0",
    });

    expect(report).toMatchObject({
      valid: true,
      code: "frps-private-beta",
      configVersion: "1.0.0",
      sourceChecksum: validChecksum,
      agreements: 1,
      versions: 1,
      byState: { offered: 1 },
      toInsert: 1,
      toSkip: 0,
      conflicts: 0,
      failures: [],
      claimCounter: {
        legacySeq: 42,
        maxObservedClaimSeq: 0,
        currentGasSeq: 10,
        requiredMinClaimSeq: 42,
      },
    });
    expect(applyLegacyMigrationBatch).not.toHaveBeenCalled();
  });

  it("dry-run reports conflict when existing target data differs", async () => {
    vi.mocked(inspectTargetAgreementState).mockResolvedValue("conflict");

    const report = await dryRunLegacyMigration({
      code: "frps-private-beta",
      configVersion: "1.0.0",
    });

    expect(report.valid).toBe(false);
    expect(report.conflicts).toBe(1);
    expect(report.failures[0].agreementNumber).toBe("FPTT900000001");
  });

  it("apply refuses to write when sourceChecksum does not match", async () => {
    await expect(
      applyLegacyMigration({
        code: "frps-private-beta",
        configVersion: "1.0.0",
        confirmation: "APPLY_LEGACY_MIGRATION",
        expectedAgreements: 1,
        expectedVersions: 1,
        sourceChecksum: `sha256:${"b".repeat(64)}`,
      }),
    ).rejects.toThrow("Source checksum mismatch");

    expect(applyLegacyMigrationBatch).not.toHaveBeenCalled();
  });

  it("apply writes batch, seeds claim counter, and returns reconciliation", async () => {
    vi.mocked(applyLegacyMigrationBatch).mockResolvedValue({
      inserted: 1,
      skipped: 0,
      seededCounterSeq: 42,
    });
    vi.mocked(reconcileMigratedRecords).mockResolvedValue({
      sourceAgreements: 1,
      targetAgreements: 1,
      sourceVersions: 1,
      targetVersions: 1,
      countsMatch: true,
    });

    const result = await applyLegacyMigration({
      code: "frps-private-beta",
      configVersion: "1.0.0",
      confirmation: "APPLY_LEGACY_MIGRATION",
      expectedAgreements: 1,
      expectedVersions: 1,
      sourceChecksum: validChecksum,
    });

    expect(applyLegacyMigrationBatch).toHaveBeenCalledWith(
      expect.objectContaining({ minClaimCounterSeq: 42 }),
    );
    expect(result).toMatchObject({
      valid: true,
      inserted: 1,
      skipped: 0,
      seededCounterSeq: 42,
      reconciliation: {
        sourceAgreements: 1,
        targetAgreements: 1,
        sourceVersions: 1,
        targetVersions: 1,
        countsMatch: true,
      },
    });
  });
});
