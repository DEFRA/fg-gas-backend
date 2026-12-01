import { registerDefinitionCheck } from "../common/config-broker/definition-checks.js";
import { registerDefinitionStore } from "../common/config-broker/definition-stores.js";
import { config } from "../common/config.js";
import { registerExploreSource } from "../common/explore-sources/registry.js";
import { registerEventHandler } from "../events/index.js";
import { paymentsSource } from "./explore/payments.source.js";
import { handleAgreementPaymentRequested } from "./handlers/handle-agreement-payment-requested.js";
import { handleClaimPaymentRequested } from "./handlers/handle-claim-payment-requested.js";
import { findStoredVersions } from "./repositories/payment-definition.repository.js";
import { storePaymentDefinition } from "./use-cases/store-payment-definition.js";
import { compilePaymentDefinition } from "./use-cases/compile-payment-definition.js";
import {
  buildHistoricalAgreementPayment,
  checkHistoricalAgreementPayment,
  countHistoricalAgreementPayments,
  findClaimIdCounterSequence,
  importHistoricalAgreementPayment,
  seedClaimIdCounterMinimum,
} from "./use-cases/import-historical-agreement-payment.use-case.js";

export {
  buildHistoricalAgreementPayment,
  checkHistoricalAgreementPayment,
  countHistoricalAgreementPayments,
  findClaimIdCounterSequence,
  importHistoricalAgreementPayment,
  seedClaimIdCounterMinimum,
};

// Keep identical to the producer-owned type in
// agreements/events/agreement-payment-requested.event.js without crossing the
// Agreements-to-Payments module boundary. index.test.js guards this contract.
const AGREEMENT_PAYMENT_REQUESTED_EVENT_TYPE = `cloud.defra.${config.cdpEnvironment}.${config.serviceName}.agreement.payment.requested`;
// Keep identical to the producer-owned type in
// grants/events/claim-payment-requested.event.js without crossing the
// Grants-to-Payments module boundary. index.test.js guards this contract.
const CLAIM_PAYMENT_REQUESTED_EVENT_TYPE = `cloud.defra.${config.cdpEnvironment}.${config.serviceName}.claim.payment.requested`;

export const payments = {
  name: "payments",
  register() {
    registerDefinitionCheck("payment", ({ definition, grantCode }) =>
      compilePaymentDefinition(definition, grantCode),
    );
    registerDefinitionStore("payment", {
      storedVersions: findStoredVersions,
      store: storePaymentDefinition,
    });
    registerExploreSource(paymentsSource);
    registerEventHandler(
      AGREEMENT_PAYMENT_REQUESTED_EVENT_TYPE,
      handleAgreementPaymentRequested,
    );
    registerEventHandler(
      CLAIM_PAYMENT_REQUESTED_EVENT_TYPE,
      handleClaimPaymentRequested,
    );
  },
};
