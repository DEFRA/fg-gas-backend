import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  DuePaymentStatus,
  Payment,
  PaymentSourceType,
} from "../models/payment.js";
import {
  ClaimIdCounter,
  findCounterSequence,
  seedCounterMinimum,
} from "../repositories/counter.repository.js";
import {
  countAgreementPayments,
  findPaymentByClaimId,
  findPaymentBySource,
  insertPayment,
} from "../repositories/payment.repository.js";
import { resolvePaymentDefinition } from "./resolve-payment-definition.js";

const deterministicUuid = (seed) => {
  const hex = createHash("sha256").update(seed).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};

const toDeliveredDuePayment = (
  duePayment,
  agreementNumber,
  version,
  index,
  legacyCorrelationId,
) => ({
  ...duePayment,
  status: DuePaymentStatus.DELIVERED,
  correlationId:
    duePayment.correlationId ??
    legacyCorrelationId ??
    deterministicUuid(
      `historical-due-payment:${agreementNumber}:v${version}:${index}:${duePayment.dueDate}`,
    ),
});

const toComparablePayment = (payment) => ({
  source: payment.source,
  sbi: payment.sbi,
  frn: payment.frn,
  paymentHubClaimId: payment.paymentHubClaimId,
  scheme: payment.scheme,
  sourceSystem: payment.sourceSystem,
  deliveryBody: payment.deliveryBody,
  fesCode: payment.fesCode,
  paymentRequestNumber: payment.paymentRequestNumber,
  invoiceNumber: payment.invoiceNumber,
  originalInvoiceNumber: payment.originalInvoiceNumber,
  ledger: payment.ledger,
  totalAmountPence: payment.totalAmountPence,
  currency: payment.currency,
  marketingYear: payment.marketingYear,
  payments: payment.payments.map(
    ({ dueDate, totalAmountPence, status, invoiceLines }) => ({
      dueDate,
      totalAmountPence,
      status,
      invoiceLines,
    }),
  ),
});

export const buildHistoricalAgreementPayment = async ({
  agreement,
  paymentHubClaimId,
  invoiceNumber,
  originalInvoiceNumber = "",
  paymentRequestNumber,
  correlationId,
  createdAt,
}) => {
  const executedAt = createdAt ?? agreement.acceptedAt ?? agreement.updatedAt;
  const resolved = await resolvePaymentDefinition({
    code: agreement.code,
    configVersion: agreement.configVersion,
    context: { agreement, execution: { executedAt } },
  });

  const source = {
    type: PaymentSourceType.AGREEMENT,
    agreementNumber: agreement.agreementNumber,
    version: agreement.version,
  };

  return Payment.create({
    id: deterministicUuid(
      `historical-payment:${agreement.agreementNumber}:v${agreement.version}:${invoiceNumber}`,
    ),
    source,
    correlationId: correlationId ?? agreement.correlationId,
    sbi: resolved.sbi,
    frn: resolved.frn,
    paymentHubClaimId,
    scheme: resolved.scheme,
    sourceSystem: resolved.sourceSystem,
    deliveryBody: resolved.deliveryBody,
    fesCode: resolved.fesCode,
    paymentRequestNumber,
    invoiceNumber,
    originalInvoiceNumber,
    ledger: resolved.ledger,
    totalAmountPence: resolved.totalAmountPence,
    currency: resolved.currency,
    marketingYear: resolved.marketingYear,
    payments: resolved.payments.map((due, index) =>
      toDeliveredDuePayment(
        due,
        agreement.agreementNumber,
        agreement.version,
        index,
        agreement.paymentSchedule?.instalments?.[index]?.correlationId,
      ),
    ),
    createdAt: executedAt,
  });
};

export const checkHistoricalAgreementPayment = async (payment, session) => {
  const existing = await findPaymentBySource(payment.source, session);
  if (!existing) {
    const byClaimId = await findPaymentByClaimId(
      payment.paymentHubClaimId,
      session,
    );
    return byClaimId
      ? { status: "conflict", existing: byClaimId }
      : { status: "missing" };
  }

  return isDeepStrictEqual(
    toComparablePayment(existing),
    toComparablePayment(payment),
  )
    ? { status: "identical", existing }
    : { status: "conflict", existing };
};

export const importHistoricalAgreementPayment = async (payment, session) => {
  const check = await checkHistoricalAgreementPayment(payment, session);
  if (check.status === "identical") {
    return { outcome: "skipped", payment: check.existing };
  }
  if (check.status === "conflict") {
    return { outcome: "conflict", payment: check.existing };
  }

  // Deliberately does not save any outbox/publication event: historical
  // payments are already delivered in the legacy Payment Service.
  await insertPayment(payment, session);
  return { outcome: "inserted", payment };
};

export const countHistoricalAgreementPayments = (agreementNumbers) =>
  countAgreementPayments(agreementNumbers);

export const findClaimIdCounterSequence = (session) =>
  findCounterSequence(ClaimIdCounter, session);

export const seedClaimIdCounterMinimum = (minSequence, session) =>
  seedCounterMinimum(ClaimIdCounter, minSequence, session);
