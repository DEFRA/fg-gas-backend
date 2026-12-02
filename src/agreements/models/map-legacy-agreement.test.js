import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  buildAgreementDocumentPageModel,
  buildAgreementPageModel,
} from "../services/build-agreement-page-model.js";
import { compileAgreementDefinition } from "../use-cases/compile-agreement-definition.js";
import {
  acceptedRecord,
  legacyPayment as payment,
  legacyRecord,
  legacyVersion,
} from "../../../test/fixtures/legacy-fptt-agreement.js";
import { legacyEvidence, mapLegacyAgreement } from "./map-legacy-agreement.js";

const CODE = "frps-private-beta";
const CONFIG_VERSION = "1.0.0";

const fpttDefinition = () =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../test/fixtures/fptt-agreement-definition.json",
        import.meta.url,
      ),
    ),
  );

describe("mapLegacyAgreement", () => {
  it("maps each legacy version in order and keeps identities", () => {
    const versions = mapLegacyAgreement(acceptedRecord(), CONFIG_VERSION);

    expect(versions.map(({ version }) => version)).toEqual([1, 2]);
    expect(versions.map(({ snapshot }) => snapshot.state)).toEqual([
      "offered",
      "accepted",
    ]);

    const current = versions.at(-1).snapshot;
    expect(current).toMatchObject({
      agreementNumber: "FPTT123456789",
      code: CODE,
      clientRef: "client-ref-1",
      configVersion: CONFIG_VERSION,
      correlationId: "correlation-1",
      identifiers: { sbi: "900000001", frn: "1102838829", crn: "9000000001" },
      schemeCode: "SFI",
      name: "Test Farm FPTT",
      startDate: "2026-01-01",
      endDate: "2028-12-31",
      annualAmountPence: 80766,
      totalAmountPence: 242298,
      createdAt: "2026-01-01T09:00:00.000Z",
      updatedAt: "2026-01-03T10:00:00.000Z",
      acceptedAt: "2026-01-03T10:00:00.000Z",
    });
    expect(versions.at(-1).versionedAt).toBe("2026-01-03T10:00:00.000Z");
  });

  it("maps the legacy payment calculation into actions and a schedule", () => {
    const [{ snapshot }] = mapLegacyAgreement(acceptedRecord(), "1.0.0");

    expect(snapshot.parcels).toEqual([
      {
        id: "SE1234-7890",
        sheetId: "SE1234",
        parcelId: "7890",
        area: { unit: "ha", quantity: 10.5 },
      },
    ]);
    expect(snapshot.actions).toEqual([
      {
        id: "action:1",
        code: "CMOR1",
        description: "Assess moorland",
        version: "1",
        parcel: "SE1234-7890",
        quantity: 4.53,
        unit: "ha",
        ratePence: 1060,
        annualAmountPence: 53566,
        durationYears: 3,
        totalAmountPence: 160698,
      },
      {
        id: "action:2",
        code: "CMOR1",
        description: "Agreement-level item",
        version: "1.0.0",
        annualAmountPence: 27200,
        durationYears: 3,
        totalAmountPence: 81600,
      },
    ]);
    expect(snapshot.paymentSchedule).toEqual({
      frequency: "Quarterly",
      instalments: [
        {
          id: "instalment:1",
          dueDate: "2026-04-05",
          totalAmountPence: 20197,
          correlationId: "payment-1",
          lineItems: [
            { actionId: "action:1", amountPence: 13392 },
            { actionId: "action:2", amountPence: 6805 },
          ],
        },
      ],
    });
  });

  it("keeps the first acceptance time on a later terminated version", () => {
    const record = acceptedRecord();
    record.versions.push(
      legacyVersion({
        _id: "version-3",
        status: "terminated",
        updatedAt: "2026-06-01T10:00:00.000Z",
      }),
    );

    const versions = mapLegacyAgreement(record, CONFIG_VERSION);

    expect(versions.at(-1).snapshot).toMatchObject({
      state: "terminated",
      acceptedAt: "2026-01-03T10:00:00.000Z",
    });
  });

  it("uses the applied-for actions when no payment was calculated", () => {
    const record = legacyRecord([
      legacyVersion({ status: "withdrawn", payment: undefined }),
    ]);

    const [{ snapshot }] = mapLegacyAgreement(record, CONFIG_VERSION);

    expect(snapshot.actions).toEqual([
      {
        id: "action:1",
        code: "CMOR1",
        version: "1",
        parcel: "SE1234-7890",
        quantity: 4.53,
        unit: "ha",
        durationYears: 3,
      },
    ]);
    expect(snapshot.paymentSchedule).toBeUndefined();
    expect(snapshot.acceptedAt).toBeUndefined();
  });

  it("keeps only the applicant fields an Agreement holds", () => {
    const record = acceptedRecord();
    // As the legacy store keeps it: an _id on every nested part.
    record.versions[1].applicant = {
      _id: "applicant-id",
      business: {
        _id: "business-id",
        name: "Test Farm",
        email: { address: "farm@example.test" },
        address: { _id: "address-id", line1: "1 Farm Lane", city: "Leeds" },
      },
      customer: {
        _id: "customer-id",
        name: { _id: "name-id", first: "Ted", last: "Farmer" },
      },
    };

    const { snapshot } = mapLegacyAgreement(record, CONFIG_VERSION).at(-1);

    const expected = {
      business: {
        name: "Test Farm",
        address: { line1: "1 Farm Lane", city: "Leeds" },
      },
      customer: { name: { first: "Ted", last: "Farmer" } },
    };
    expect(snapshot.applicant).toEqual(expected);
    expect(snapshot.application.applicant).toEqual(expected);
  });

  it("names the version that cannot be represented in GAS", () => {
    const record = acceptedRecord();
    record.versions[1].payment = {
      ...payment,
      payments: [
        {
          ...payment.payments[0],
          lineItems: [{ parcelItemId: 1, paymentPence: 1 }],
        },
      ],
    };

    expect(() => mapLegacyAgreement(record, CONFIG_VERSION)).toThrow(
      /^version 2: .*totalAmountPence must equal the sum of lineItems/,
    );
  });

  it.each(["accepted", "withdrawn", "cancelled", "terminated"])(
    "renders a %s import with the FPTT Agreement Definition",
    async (status) => {
      vi.stubEnv("LAND_GRANTS_URL", "http://land-grants");
      const agreementDefinition = compileAgreementDefinition(
        fpttDefinition(),
        CODE,
        CONFIG_VERSION,
      );
      const record = legacyRecord([
        legacyVersion({ status, signatureDate: "2026-01-03T10:00:00.000Z" }),
      ]);
      const [{ snapshot: agreement }] = mapLegacyAgreement(
        record,
        CONFIG_VERSION,
      );
      const { pageId } = agreementDefinition.resolvePageForState(status);

      await expect(
        buildAgreementPageModel({
          agreement,
          agreementDefinition,
          page: pageId,
          mode: "view",
        }),
      ).resolves.toMatchObject({ agreement: { state: status } });
      await expect(
        buildAgreementDocumentPageModel({ agreement, agreementDefinition }),
      ).resolves.toHaveProperty("sections");
    },
  );
});

describe("legacyEvidence", () => {
  it("keeps claim identities on each version and invoices on the latest", () => {
    const record = acceptedRecord();

    expect(legacyEvidence(record, 0)).toEqual({
      versionId: "version-1",
      claimId: "R00000007",
      originalInvoiceNumber: "",
    });
    expect(legacyEvidence(record, 1)).toEqual({
      versionId: "version-2",
      claimId: "R00000007",
      originalInvoiceNumber: "",
      invoices: [
        {
          invoiceNumber: "R00000007-V001Q2",
          claimId: "R00000007",
          correlationId: "invoice-1",
          createdAt: "2026-01-03T09:00:00.000Z",
        },
      ],
    });
  });
});
