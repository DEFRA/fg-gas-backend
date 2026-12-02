// Legacy FPTT records as farming-grants-agreements-api exports them for the
// FGP-1320 import (JSON: ids as strings, decimals as numbers).
const CODE = "frps-private-beta";

const applicant = {
  business: {
    name: " Test Farm ",
    address: { line1: "1 Farm Lane", city: "Leeds", postalCode: "LS1 1AA" },
  },
  customer: { name: { title: "Mr", first: "Ted", last: "Farmer" } },
};

export const legacyPayment = {
  agreementStartDate: "2026-01-01",
  agreementEndDate: "2028-12-31",
  frequency: "Quarterly",
  agreementTotalPence: 242298,
  annualTotalPence: 80766,
  parcelItems: {
    1: {
      code: "CMOR1",
      description: "Assess moorland",
      version: 1,
      unit: "ha",
      quantity: 4.53,
      rateInPence: 1060,
      annualPaymentPence: 53566,
      sheetId: "SE1234",
      parcelId: "7890",
    },
  },
  agreementLevelItems: {
    1: {
      code: "CMOR1",
      description: "Agreement-level item",
      version: "1.0.0",
      annualPaymentPence: 27200,
    },
  },
  payments: [
    {
      paymentDate: "2026-04-05",
      totalPaymentPence: 20197,
      correlationId: "payment-1",
      lineItems: [
        { parcelItemId: 1, paymentPence: 13392 },
        { agreementLevelItemId: 1, paymentPence: 6805 },
      ],
    },
  ],
};

export const legacyVersion = (overrides = {}) =>
  structuredClone({
    _id: "version-1",
    notificationMessageId: "message-1",
    correlationId: "correlation-1",
    clientRef: "client-ref-1",
    code: CODE,
    identifiers: { sbi: "900000001", frn: "1102838829", crn: "9000000001" },
    status: "offered",
    scheme: "SFI",
    applicant,
    application: {
      parcel: [
        {
          sheetId: "SE1234",
          parcelId: "7890",
          area: { unit: "ha", quantity: 10.5 },
          actions: [
            {
              code: "CMOR1",
              version: "1",
              durationYears: 3,
              appliedFor: { unit: "ha", quantity: 4.53 },
            },
          ],
        },
      ],
      agreement: [{ code: "CMOR1", durationYears: 3 }],
    },
    payment: legacyPayment,
    claimId: "R00000007",
    originalInvoiceNumber: "",
    createdAt: "2026-01-01T09:00:00.000Z",
    updatedAt: "2026-01-02T09:00:00.000Z",
    ...overrides,
  });

export const legacyRecord = (versions) => ({
  agreement: {
    agreementNumber: "FPTT123456789",
    clientRef: "client-ref-1",
    sbi: "900000001",
    createdAt: "2026-01-01T09:00:00.000Z",
  },
  grant: { code: CODE, claimId: "R00000007" },
  versions,
  invoices: [
    {
      agreementNumber: "FPTT123456789",
      invoiceNumber: "R00000007-V001Q2",
      claimId: "R00000007",
      correlationId: "invoice-1",
      createdAt: "2026-01-03T09:00:00.000Z",
    },
  ],
});

export const acceptedRecord = () =>
  legacyRecord([
    legacyVersion(),
    legacyVersion({
      _id: "version-2",
      status: "accepted",
      signatureDate: "2026-01-03T10:00:00.000Z",
      updatedAt: "2026-01-03T10:00:00.000Z",
    }),
  ]);
