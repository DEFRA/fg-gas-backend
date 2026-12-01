import { describe, expect, it } from "vitest";
import { mapLegacyAgreementRecord } from "./map-legacy-agreement.js";

const createLegacyAcceptedVersion = (overrides = {}) => ({
  code: "frps-private-beta",
  scheme: "SFI",
  clientRef: "ref-fptt-900000001",
  correlationId: "corr-900000001",
  status: "accepted",
  claimId: "R00000042",
  createdAt: new Date("2025-03-01T10:00:00.000Z"),
  updatedAt: new Date("2025-03-02T10:00:00.000Z"),
  signatureDate: "2025-03-02T10:00:00.000Z",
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
    customer: {
      name: {
        first: "Alex",
        last: "Farmer",
      },
    },
  },
  application: {
    parcel: [
      {
        sheetId: "AA1234",
        parcelId: "1001",
        area: {
          quantity: { _bsontype: "Decimal128", toString: () => "10.5" },
          unit: "ha",
        },
        actions: [
          {
            code: "CMOR1",
            durationYears: 3,
            appliedFor: {
              quantity: { _bsontype: "Decimal128", toString: () => "8.25" },
              unit: "ha",
            },
          },
        ],
      },
    ],
  },
  payment: {
    agreementStartDate: "2025-04-01",
    agreementEndDate: "2028-03-31",
    frequency: "Quarterly",
    annualTotalPence: 10000,
    agreementTotalPence: 30000,
    parcelItems: {
      1: {
        code: "CMOR1",
        description: "Assess moorland",
        version: 1,
        sheetId: "AA1234",
        parcelId: "1001",
        quantity: { toString: () => "8.25" },
        unit: "ha",
        rateInPence: 1000,
        annualPaymentPence: 8000,
        durationYears: 3,
      },
    },
    agreementLevelItems: {
      1: {
        code: "CMOR1",
        description: "Agreement level",
        annualPaymentPence: 2000,
        durationYears: 3,
      },
    },
    payments: [
      {
        paymentDate: "2025-07-01",
        totalPaymentPence: 15000,
        lineItems: [
          { parcelItemId: 1, paymentPence: 12000 },
          { agreementLevelItemId: 1, paymentPence: 3000 },
        ],
      },
      {
        paymentDate: "2025-10-01",
        totalPaymentPence: 15000,
        lineItems: [
          { parcelItemId: 1, paymentPence: 12000 },
          { agreementLevelItemId: 1, paymentPence: 3000 },
        ],
      },
    ],
  },
  ...overrides,
});

describe("mapLegacyAgreementRecord", () => {
  it("maps an accepted FPTT agreement with versions, Decimal128 quantities, and payment/claim identities", () => {
    const offeredVersion = createLegacyAcceptedVersion({
      status: "offered",
      signatureDate: undefined,
      claimId: undefined,
      payment: undefined,
    });
    const acceptedVersion = createLegacyAcceptedVersion();

    const result = mapLegacyAgreementRecord({
      code: "frps-private-beta",
      configVersion: "1.0.0",
      record: {
        agreement: {
          agreementNumber: "FPTT900000001",
          clientRef: "ref-fptt-900000001",
        },
        grant: { code: "frps-private-beta", claimId: "R00000042" },
        versions: [offeredVersion, acceptedVersion],
        invoices: [
          {
            agreementNumber: "FPTT900000001",
            claimId: "R00000042",
            invoiceNumber: "R00000042-V001QX",
            correlationId: "corr-inv-1",
            createdAt: new Date("2025-03-02T10:05:00.000Z"),
          },
        ],
      },
    });

    expect(result.errors).toEqual([]);
    expect(result.mappedVersions).toHaveLength(2);
    expect(result.currentAgreement.agreementNumber).toBe("FPTT900000001");
    expect(result.currentAgreement.state).toBe("accepted");
    expect(result.currentAgreement.version).toBe(2);
    expect(result.currentAgreement.configVersion).toBe("1.0.0");
    expect(result.currentAgreement.acceptedAt).toBe("2025-03-02T10:00:00.000Z");
    expect(result.paymentSpec).toMatchObject({
      paymentHubClaimId: "R00000042",
      invoiceNumber: "R00000042-V001QX",
      paymentRequestNumber: 1,
    });
    expect(result.maxClaimSeq).toBe(42);
  });

  it.each(["offered", "withdrawn", "cancelled"])(
    "maps a %s agreement without requiring invoices",
    (status) => {
      const result = mapLegacyAgreementRecord({
        code: "frps-private-beta",
        configVersion: "1.0.0",
        record: {
          agreement: {
            agreementNumber: "FPTT900000002",
            clientRef: "ref-fptt-900000002",
          },
          grant: { code: "frps-private-beta" },
          versions: [
            createLegacyAcceptedVersion({
              status,
              signatureDate: undefined,
              claimId: undefined,
              payment: undefined,
            }),
          ],
          invoices: [],
        },
      });

      expect(result.errors).toEqual([]);
      expect(result.currentAgreement.state).toBe(status);
      expect(result.paymentSpec).toBeNull();
    },
  );

  it("preserves acceptedAt, historical Payment, action duration, and plain numeric application quantities on terminated agreements", () => {
    const terminated = createLegacyAcceptedVersion({
      status: "terminated",
      originalInvoiceNumber: "R00000042-V001QX",
      application: {
        parcel: [
          {
            sheetId: "AA1234",
            parcelId: "1001",
            area: {
              quantity: { _bsontype: "Decimal128", toString: () => "10.5" },
              unit: "ha",
            },
            actions: [
              {
                code: "CMOR1",
                durationYears: 3,
                appliedFor: {
                  quantity: { $numberDecimal: "8.25" },
                  unit: "ha",
                },
              },
            ],
          },
        ],
      },
      payment: {
        ...createLegacyAcceptedVersion().payment,
        parcelItems: {
          1: {
            code: "CMOR1",
            description: "Assess moorland",
            version: 1,
            sheetId: "AA1234",
            parcelId: "1001",
            quantity: { _bsontype: "Decimal128", toString: () => "8.25" },
            unit: "ha",
            rateInPence: 1000,
            annualPaymentPence: 8000,
          },
        },
      },
    });

    const result = mapLegacyAgreementRecord({
      code: "frps-private-beta",
      configVersion: "1.0.0",
      record: {
        agreement: {
          agreementNumber: "FPTT900000009",
          clientRef: "ref-fptt-900000009",
        },
        grant: { code: "frps-private-beta", claimId: "R00000042" },
        versions: [terminated],
        invoices: [
          {
            agreementNumber: "FPTT900000009",
            claimId: "R00000042",
            invoiceNumber: "R00000042-V001QX",
          },
        ],
      },
    });

    expect(result.errors).toEqual([]);
    expect(result.currentAgreement.state).toBe("terminated");
    expect(result.currentAgreement.acceptedAt).toBe("2025-03-02T10:00:00.000Z");
    expect(result.currentAgreement.application.parcel[0].area.quantity).toBe(
      10.5,
    );
    expect(
      result.currentAgreement.application.parcel[0].actions[0].appliedFor
        .quantity,
    ).toBe(8.25);
    expect(result.currentAgreement.actions[0].durationYears).toBe(3);
    expect(result.currentAgreement.actions[0].totalAmountPence).toBe(24000);
    expect(result.paymentSpec).toMatchObject({
      paymentHubClaimId: "R00000042",
      invoiceNumber: "R00000042-V001QX",
      originalInvoiceNumber: "R00000042-V001QX",
    });
  });

  it("reports an error when an accepted agreement has no legacy invoice", () => {
    const result = mapLegacyAgreementRecord({
      code: "frps-private-beta",
      configVersion: "1.0.0",
      record: {
        agreement: {
          agreementNumber: "FPTT900000003",
          clientRef: "ref-fptt-900000003",
        },
        grant: { code: "frps-private-beta", claimId: "R00000042" },
        versions: [createLegacyAcceptedVersion()],
        invoices: [],
      },
    });

    expect(result.errors).toContain(
      "Finalised agreement is missing legacy invoice record",
    );
  });

  it("reports an error when a legacy agreement has no versions", () => {
    const result = mapLegacyAgreementRecord({
      code: "frps-private-beta",
      configVersion: "1.0.0",
      record: {
        agreement: { agreementNumber: "FPTT900000004" },
        grant: { code: "frps-private-beta" },
        versions: [],
        invoices: [],
      },
    });

    expect(result.errors).toEqual(["Legacy agreement has no versions"]);
  });

  it("strips identifiers._id, preserves agreement-level action durations, rejects multiple invoices, and handles non-FPTT codes and malformed records", () => {
    const version = createLegacyAcceptedVersion({
      identifiers: {
        _id: {
          _bsontype: "ObjectId",
          toString: () => "507f1f77bcf86cd799439011",
        },
        sbi: "900000001",
        frn: "9000000001",
        crn: "9000000001",
      },
      application: {
        ...createLegacyAcceptedVersion().application,
        agreementLevelActions: [{ code: "CMOR1-BASE", durationYears: 3 }],
      },
      payment: {
        ...createLegacyAcceptedVersion().payment,
        agreementLevelItems: {
          1: {
            code: "CMOR1-BASE",
            description: "Base payment",
            version: 1,
            annualPaymentPence: 5000,
          },
        },
      },
    });

    const multiInvoice = mapLegacyAgreementRecord({
      code: "frps-private-beta",
      configVersion: "1.0.0",
      record: {
        agreement: {
          agreementNumber: "FPTT900000010",
          clientRef: "ref-fptt-900000010",
        },
        grant: { code: "frps-private-beta", claimId: "R00000042" },
        versions: [version],
        invoices: [
          { claimId: "R00000042", invoiceNumber: "R00000042-V001QX" },
          { claimId: "R00000042", invoiceNumber: "R00000042-V001Q1" },
        ],
      },
    });

    expect(multiInvoice.currentAgreement.identifiers).toEqual({
      sbi: "900000001",
      frn: "9000000001",
      crn: "9000000001",
    });
    const agreementAction = multiInvoice.currentAgreement.actions.find(
      (a) => a.code === "CMOR1-BASE",
    );
    expect(agreementAction.durationYears).toBe(3);
    expect(agreementAction.totalAmountPence).toBe(15000);
    expect(multiInvoice.errors).toContain(
      "Finalised agreement has 2 legacy invoices; expected 1",
    );

    const offeredNonFptt = mapLegacyAgreementRecord({
      code: "other-grant",
      configVersion: "1.0.0",
      record: {
        agreement: {
          agreementNumber: "OTH900000011",
          clientRef: "ref-oth-11",
        },
        grant: { code: "other-grant" },
        versions: [
          createLegacyAcceptedVersion({
            code: "other-grant",
            status: "offered",
            scheme: "CS",
            payment: undefined,
            application: {
              parcel: [],
              agreementLevelActions: [{ code: "BASE1", durationYears: 5 }],
            },
          }),
        ],
        invoices: [],
      },
    });

    expect(offeredNonFptt.errors).toEqual([]);
    expect(offeredNonFptt.currentAgreement.schemeCode).toBe("CS");
    expect(offeredNonFptt.currentAgreement.name).toBe("River Meadow Farm");
    expect(offeredNonFptt.currentAgreement.actions).toEqual([
      { id: "action:1", code: "BASE1", durationYears: 5 },
    ]);

    const malformed = mapLegacyAgreementRecord({
      code: "frps-private-beta",
      configVersion: "1.0.0",
      record: {
        agreement: { agreementNumber: "FPTT900000012" },
        grant: { code: "wrong-code" },
        versions: [createLegacyAcceptedVersion()],
      },
    });
    expect(malformed.errors[0]).toContain('does not match "frps-private-beta"');
  });
});
