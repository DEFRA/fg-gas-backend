import Boom from "@hapi/boom";
import { isDeepStrictEqual } from "node:util";
import {
  agreementsCollection,
  findAgreementByNumber,
  findAgreementBySourceIdentity,
  insertAgreementVersion,
  insertCurrentAgreement,
  versionsCollection,
} from "../agreements/repositories/agreement.repository.js";
import { db } from "../common/mongo-client.js";
import { withTransaction } from "../common/with-transaction.js";
import {
  checkHistoricalAgreementPayment,
  countHistoricalAgreementPayments,
  importHistoricalAgreementPayment,
  seedClaimIdCounterMinimum,
} from "../payments/index.js";

const stripUndefined = (value) => JSON.parse(JSON.stringify(value));

const findStoredVersions = (agreementNumber, session) =>
  db
    .collection(versionsCollection)
    .find({ agreementNumber }, { session, projection: { _id: 0 } })
    .sort({ version: 1 })
    .toArray();

const toComparableVersion = (version) =>
  stripUndefined({
    agreementNumber: version.agreementNumber,
    version: version.version,
    snapshot: version.snapshot,
    versionedAt: version.versionedAt,
  });

const hasSourceIdentityCollision = async (currentAgreement, session) => {
  const bySource = await findAgreementBySourceIdentity(
    { code: currentAgreement.code, clientRef: currentAgreement.clientRef },
    session,
  );
  return Boolean(
    bySource && bySource.agreementNumber !== currentAgreement.agreementNumber,
  );
};

const checkStoredAgreementState = async (
  { currentAgreement, mappedVersions },
  session,
) => {
  if (await hasSourceIdentityCollision(currentAgreement, session)) {
    return "conflict";
  }

  const existing = await findAgreementByNumber(
    currentAgreement.agreementNumber,
    session,
  );
  const storedVersions = await findStoredVersions(
    currentAgreement.agreementNumber,
    session,
  );

  if (!existing && storedVersions.length === 0) {
    return "missing";
  }

  if (!existing || storedVersions.length !== mappedVersions.length) {
    return "conflict";
  }

  const agreementMatches = isDeepStrictEqual(
    stripUndefined(existing),
    stripUndefined(currentAgreement),
  );
  const versionsMatch = isDeepStrictEqual(
    storedVersions.map(toComparableVersion),
    mappedVersions.map(toComparableVersion),
  );

  return agreementMatches && versionsMatch ? "identical" : "conflict";
};

export const inspectTargetAgreementState = async ({
  currentAgreement,
  mappedVersions,
  payment,
}) => {
  const agreementStatus = await checkStoredAgreementState({
    currentAgreement,
    mappedVersions,
  });

  if (agreementStatus === "conflict") {
    return "conflict";
  }

  if (!payment) {
    return agreementStatus;
  }

  const paymentCheck = await checkHistoricalAgreementPayment(payment);
  if (paymentCheck.status === "conflict") {
    return "conflict";
  }

  if (agreementStatus === "identical" && paymentCheck.status === "identical") {
    return "identical";
  }

  return agreementStatus === "missing" && paymentCheck.status === "missing"
    ? "missing"
    : "conflict";
};

const persistAgreementAndVersions = async (
  { currentAgreement, mappedVersions, payment },
  session,
) => {
  const agreementStatus = await checkStoredAgreementState(
    { currentAgreement, mappedVersions },
    session,
  );

  if (agreementStatus === "conflict") {
    return "conflict";
  }

  if (agreementStatus === "missing") {
    await insertCurrentAgreement(currentAgreement, session);
    for (const version of mappedVersions) {
      await insertAgreementVersion(version, session);
    }
  }

  if (payment) {
    const paymentResult = await importHistoricalAgreementPayment(
      payment,
      session,
    );
    if (paymentResult.outcome === "conflict") {
      return "conflict";
    }
  }

  return agreementStatus === "identical" ? "skipped" : "inserted";
};

export const applyLegacyMigrationBatch = async ({
  records,
  minClaimCounterSeq,
}) =>
  withTransaction(async (session) => {
    const outcomes = { inserted: 0, skipped: 0, conflicts: [] };

    for (const item of records) {
      const outcome = await persistAgreementAndVersions(item, session);
      if (outcome === "inserted") {
        outcomes.inserted++;
      } else if (outcome === "skipped") {
        outcomes.skipped++;
      } else {
        outcomes.conflicts.push(item.currentAgreement.agreementNumber);
      }
    }

    if (outcomes.conflicts.length > 0) {
      throw Boom.conflict(
        `Conflicting target data for: ${outcomes.conflicts.join(", ")}`,
      );
    }

    const seededCounterSeq =
      minClaimCounterSeq > 0
        ? await seedClaimIdCounterMinimum(minClaimCounterSeq, session)
        : null;

    return {
      inserted: outcomes.inserted,
      skipped: outcomes.skipped,
      seededCounterSeq,
    };
  });

export const reconcileMigratedRecords = async (records) => {
  const agreementNumbers = records.map(
    (item) => item.currentAgreement.agreementNumber,
  );
  const [targetAgreements, targetVersions, targetPayments] = await Promise.all([
    db
      .collection(agreementsCollection)
      .countDocuments(
        { _id: { $in: agreementNumbers } },
        { readPreference: "primary" },
      ),
    db
      .collection(versionsCollection)
      .countDocuments(
        { agreementNumber: { $in: agreementNumbers } },
        { readPreference: "primary" },
      ),
    countHistoricalAgreementPayments(agreementNumbers),
  ]);

  const expectedVersions = records.reduce(
    (sum, item) => sum + item.mappedVersions.length,
    0,
  );
  const expectedPayments = records.filter((item) =>
    Boolean(item.payment),
  ).length;

  return {
    sourceAgreements: agreementNumbers.length,
    targetAgreements,
    sourceVersions: expectedVersions,
    targetVersions,
    sourcePayments: expectedPayments,
    targetPayments,
    countsMatch:
      targetAgreements === agreementNumbers.length &&
      targetVersions === expectedVersions &&
      targetPayments === expectedPayments,
  };
};
