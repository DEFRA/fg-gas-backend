import { beforeEach, describe, expect, it, vi } from "vitest";
import { DuePaymentStatus } from "../models/payment.js";

const mockFindPaymentBySource = vi.fn();
const mockFindPaymentByClaimId = vi.fn();
const mockInsertPayment = vi.fn();
const mockCountAgreementPayments = vi.fn();
const mockResolvePaymentDefinition = vi.fn();

vi.mock("../repositories/payment.repository.js", () => ({
  findPaymentBySource: (...args) => mockFindPaymentBySource(...args),
  findPaymentByClaimId: (...args) => mockFindPaymentByClaimId(...args),
  insertPayment: (...args) => mockInsertPayment(...args),
  countAgreementPayments: (...args) => mockCountAgreementPayments(...args),
}));

vi.mock("./resolve-payment-definition.js", () => ({
  resolvePaymentDefinition: (...args) => mockResolvePaymentDefinition(...args),
}));

const {
  buildHistoricalAgreementPayment,
  checkHistoricalAgreementPayment,
  countHistoricalAgreementPayments,
  importHistoricalAgreementPayment,
} = await import("./import-historical-agreement-payment.use-case.js");

const baseAgreement = {
  agreementNumber: "FPTT900000001",
  version: 1,
  code: "frps-private-beta",
  configVersion: "1.0.0",
  correlationId: "corr-agreement-1",
  acceptedAt: "2025-03-01T10:00:00.000Z",
  updatedAt: "2025-03-01T10:00:00.000Z",
  paymentSchedule: {
    instalments: [
      {
        id: "instalment:1",
        dueDate: "2025-06-01",
        totalAmountPence: 50000,
        correlationId: "legacy-due-corr-1",
      },
      {
        id: "instalment:2",
        dueDate: "2025-09-01",
        totalAmountPence: 50000,
      },
    ],
  },
};

const resolvedPayment = {
  sbi: "900000001",
  frn: "9000000001",
  scheme: "SFI",
  sourceSystem: "GAS",
  deliveryBody: "RP00",
  fesCode: "SFI",
  ledger: "AP",
  totalAmountPence: 100000,
  currency: "GBP",
  marketingYear: "2025",
  payments: [
    {
      dueDate: "2025-06-01",
      totalAmountPence: 50000,
      invoiceLines: [
        {
          description: "Line 1",
          amountPence: 50000,
          schemeCode: "SFI",
          accountCode: "SOS273",
          fundCode: "DRD10",
          deliveryBody: "RP00",
          marketingYear: "2025",
        },
      ],
    },
    {
      dueDate: "2025-09-01",
      totalAmountPence: 50000,
      invoiceLines: [
        {
          description: "Line 2",
          amountPence: 50000,
          schemeCode: "SFI",
          accountCode: "SOS273",
          fundCode: "DRD10",
          deliveryBody: "RP00",
          marketingYear: "2025",
        },
      ],
    },
  ],
};

describe("import-historical-agreement-payment.use-case", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolvePaymentDefinition.mockResolvedValue(resolvedPayment);
  });

  it("preserves legacy instalment correlationIds and marks all due payments delivered", async () => {
    const payment = await buildHistoricalAgreementPayment({
      agreement: baseAgreement,
      paymentHubClaimId: "R00000042",
      invoiceNumber: "R00000042-V001Q1",
      originalInvoiceNumber: "R00000042-V001Q1",
      paymentRequestNumber: 1,
      correlationId: "legacy-invoice-corr",
      createdAt: "2025-03-02T10:00:00.000Z",
    });

    expect(payment.correlationId).toBe("legacy-invoice-corr");
    expect(payment.payments[0].status).toBe(DuePaymentStatus.DELIVERED);
    expect(payment.payments[0].correlationId).toBe("legacy-due-corr-1");
    expect(payment.payments[1].correlationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it("detects paymentHubClaimId collision as a conflict when source is missing", async () => {
    const payment = await buildHistoricalAgreementPayment({
      agreement: baseAgreement,
      paymentHubClaimId: "R00000042",
      invoiceNumber: "R00000042-V001Q1",
      paymentRequestNumber: 1,
    });

    mockFindPaymentBySource.mockResolvedValue(null);
    mockFindPaymentByClaimId.mockResolvedValue({
      id: "existing-other-payment",
      paymentHubClaimId: "R00000042",
    });

    const check = await checkHistoricalAgreementPayment(payment);
    expect(check.status).toBe("conflict");

    const imported = await importHistoricalAgreementPayment(payment);
    expect(imported.outcome).toBe("conflict");
    expect(mockInsertPayment).not.toHaveBeenCalled();
  });

  it("inserts missing payments and skips identical ones", async () => {
    const payment = await buildHistoricalAgreementPayment({
      agreement: baseAgreement,
      paymentHubClaimId: "R00000042",
      invoiceNumber: "R00000042-V001Q1",
      paymentRequestNumber: 1,
    });

    mockFindPaymentBySource.mockResolvedValueOnce(null);
    mockFindPaymentByClaimId.mockResolvedValueOnce(null);

    const inserted = await importHistoricalAgreementPayment(payment);
    expect(inserted.outcome).toBe("inserted");
    expect(mockInsertPayment).toHaveBeenCalledTimes(1);

    mockFindPaymentBySource.mockResolvedValueOnce(payment);
    const skipped = await importHistoricalAgreementPayment(payment);
    expect(skipped.outcome).toBe("skipped");
  });

  it("delegates payment count reconciliation to repository", async () => {
    mockCountAgreementPayments.mockResolvedValue(3);
    const count = await countHistoricalAgreementPayments([
      "FPTT900000001",
      "FPTT900000002",
    ]);
    expect(count).toBe(3);
    expect(mockCountAgreementPayments).toHaveBeenCalledWith([
      "FPTT900000001",
      "FPTT900000002",
    ]);
  });
});
