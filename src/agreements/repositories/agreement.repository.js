import { db } from "../../common/mongo-client.js";
import { AgreementVersion } from "../models/agreement-version.js";
import { Agreement } from "../models/agreement.js";

export const agreementsCollection = "agreements__agreements";
export const versionsCollection = "agreements__versions";

const primaryReadOptions = (session) => ({
  session,
  readPreference: "primary",
});

const toCurrentDocument = (agreement) => ({
  _id: agreement.agreementNumber,
  ...agreement.toDocument(),
});

export const findAgreementByNumber = async (agreementNumber, session) => {
  const document = await db
    .collection(agreementsCollection)
    .findOne({ _id: agreementNumber }, primaryReadOptions(session));

  return document ? Agreement.fromDocument(document) : null;
};

export const findAgreementBySourceIdentity = async (
  { code, clientRef },
  session,
) => {
  const document = await db
    .collection(agreementsCollection)
    .findOne({ code, clientRef }, { session });

  return document ? Agreement.fromDocument(document) : null;
};

export const insertCurrentAgreement = async (agreement, session) =>
  db
    .collection(agreementsCollection)
    .insertOne(toCurrentDocument(agreement), { session });

export const insertAgreementVersion = async (agreementVersion, session) =>
  db
    .collection(versionsCollection)
    .insertOne(agreementVersion.toDocument(), { session });

export const replaceCurrentAgreement = async (
  agreement,
  expectedVersion,
  session,
) =>
  db
    .collection(agreementsCollection)
    .replaceOne(
      { _id: agreement.agreementNumber, version: expectedVersion },
      toCurrentDocument(agreement),
      { session },
    );

export const findVersionByIdempotencyKey = async (
  agreementNumber,
  idempotencyKey,
  session,
) => {
  const document = await db.collection(versionsCollection).findOne(
    {
      agreementNumber,
      "actionExecution.idempotencyKey": idempotencyKey,
    },
    primaryReadOptions(session),
  );

  return document ? AgreementVersion.fromDocument(document) : null;
};
