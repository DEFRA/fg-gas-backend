import { AgreementVersion } from "./agreement-version.js";
import { Agreement } from "./agreement.js";
import { agreementValueSchema } from "../schemas/agreement-value.schema.js";

// Temporary: maps the frozen legacy FPTT records into GAS. Mirrors the
// frps-private-beta Agreement Definition's creation and acceptance mappings,
// reading the stored legacy payment calculation in place of Land Grants.

const toTimestamp = (value) =>
  value ? new Date(value).toISOString() : undefined;

const toDate = (value) => (value ? String(value).slice(0, 10) : undefined);

const parcelRef = ({ sheetId, parcelId }) => `${sheetId}-${parcelId}`;

const mapParcels = (application) =>
  (application?.parcel ?? []).map((parcel) => ({
    id: parcelRef(parcel),
    sheetId: parcel.sheetId,
    parcelId: parcel.parcelId,
    ...(parcel.area && {
      area: { quantity: parcel.area.quantity, unit: parcel.area.unit },
    }),
  }));

const findDuration = (application, parcel, code) =>
  application?.parcel
    ?.find((candidate) => parcelRef(candidate) === parcel)
    ?.actions?.find((action) => action.code === code)?.durationYears;

const totalFor = (annual, duration) =>
  annual !== undefined && duration !== undefined
    ? annual * duration
    : undefined;

const toVersionString = (value) =>
  value === undefined || value === null ? undefined : String(value);

const mapParcelItem = (version, item) => {
  const parcel = parcelRef(item);
  const durationYears =
    item.durationYears ?? findDuration(version.application, parcel, item.code);

  return {
    code: item.code,
    description: item.description,
    version: toVersionString(item.version),
    parcel,
    quantity: item.quantity,
    unit: item.unit,
    ratePence: item.rateInPence,
    annualAmountPence: item.annualPaymentPence,
    durationYears,
    totalAmountPence: totalFor(item.annualPaymentPence, durationYears),
  };
};

const mapAgreementLevelItem = (version, item) => {
  const durationYears =
    item.durationYears ??
    version.application?.agreement?.find(({ code }) => code === item.code)
      ?.durationYears;

  return {
    code: item.code,
    description: item.description,
    version: toVersionString(item.version),
    annualAmountPence: item.annualPaymentPence,
    durationYears,
    totalAmountPence: totalFor(item.annualPaymentPence, durationYears),
  };
};

// Versions withdrawn before a payment was calculated have only the actions
// that were applied for.
const mapAppliedActions = (application) =>
  (application?.parcel ?? []).flatMap((parcel) =>
    (parcel.actions ?? []).map((action) => ({
      code: action.code,
      version: toVersionString(action.version),
      parcel: parcelRef(parcel),
      quantity: action.appliedFor?.quantity,
      unit: action.appliedFor?.unit,
      durationYears: action.durationYears,
    })),
  );

const mapActions = (version) => {
  const { payment } = version;
  const parcelItems = Object.entries(payment?.parcelItems ?? {});
  const agreementItems = Object.entries(payment?.agreementLevelItems ?? {});
  const actionIds = { parcel: new Map(), agreement: new Map() };

  if (!payment) {
    return {
      actionIds,
      actions: mapAppliedActions(version.application).map((action, index) =>
        compact({ id: `action:${index + 1}`, ...action }),
      ),
    };
  }

  const entries = [
    ...parcelItems.map(([key, item]) => ({
      ids: actionIds.parcel,
      key,
      action: mapParcelItem(version, item),
    })),
    ...agreementItems.map(([key, item]) => ({
      ids: actionIds.agreement,
      key,
      action: mapAgreementLevelItem(version, item),
    })),
  ];

  return {
    actionIds,
    actions: entries.map(({ ids, key, action }, index) => {
      const id = `action:${index + 1}`;
      ids.set(key, id);
      return compact({ id, ...action });
    }),
  };
};

const lineItemActionId = (lineItem, actionIds) =>
  lineItem.parcelItemId === undefined || lineItem.parcelItemId === null
    ? actionIds.agreement.get(String(lineItem.agreementLevelItemId))
    : actionIds.parcel.get(String(lineItem.parcelItemId));

const mapPaymentSchedule = (payment, actionIds) =>
  payment?.payments?.length
    ? compact({
        frequency: payment.frequency,
        instalments: payment.payments.map((instalment, index) =>
          compact({
            id: `instalment:${index + 1}`,
            dueDate: toDate(instalment.paymentDate),
            totalAmountPence: instalment.totalPaymentPence,
            correlationId: instalment.correlationId,
            lineItems: instalment.lineItems.map((lineItem) =>
              compact({
                actionId: lineItemActionId(lineItem, actionIds),
                amountPence: lineItem.paymentPence,
              }),
            ),
          }),
        ),
      })
    : undefined;

const compact = (value) =>
  Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  );

const mapPaymentTotals = (payment = {}) => ({
  startDate: toDate(payment.agreementStartDate),
  endDate: toDate(payment.agreementEndDate),
  annualAmountPence: payment.annualTotalPence,
  totalAmountPence: payment.agreementTotalPence,
});

const pick = (source, fields) =>
  source && compact(Object.fromEntries(fields.map((f) => [f, source[f]])));

const ADDRESS_FIELDS = [
  "line1",
  "line2",
  "line3",
  "line4",
  "line5",
  "street",
  "city",
  "postalCode",
];
const NAME_FIELDS = ["title", "first", "middle", "last"];

const projectBusiness = (business) =>
  business && {
    ...pick(business, ["name"]),
    ...(business.address && {
      address: pick(business.address, ADDRESS_FIELDS),
    }),
  };

const projectCustomer = (customer) =>
  customer && compact({ name: pick(customer.name, NAME_FIELDS) });

// The legacy store adds an _id to each nested part of the applicant; keep only
// the fields an Agreement holds.
const projectApplicant = (applicant) =>
  applicant &&
  compact({
    business: projectBusiness(applicant.business),
    customer: projectCustomer(applicant.customer),
  });

const agreementName = ({ agreementName: name, applicant }) =>
  name ?? `${applicant?.business?.name?.trim()} FPTT`;

const mapValues = (version) => {
  const { actions, actionIds } = mapActions(version);
  const applicant = projectApplicant(version.applicant);

  return compact({
    schemeCode: version.scheme ?? "SFI",
    name: agreementName(version),
    applicant,
    // The shape the Definition's pages read as $.agreement.application.
    application: compact({
      scheme: version.scheme,
      applicant,
      application: version.application,
      consentObjects: version.consentObjects,
    }),
    parcels: mapParcels(version.application),
    actions,
    items: [],
    ...mapPaymentTotals(version.payment),
    paymentSchedule: mapPaymentSchedule(version.payment, actionIds),
  });
};

const validateValues = (version, index) => {
  const { value, error } = agreementValueSchema.validate(mapValues(version), {
    abortEarly: false,
    convert: false,
  });

  if (error) {
    const reasons = error.details.map(({ message }) => message).join("; ");
    throw new Error(`version ${index + 1}: ${reasons}`);
  }

  return value;
};

const mapIdentifiers = ({ sbi, frn, crn, defraId } = {}) =>
  compact({ sbi, frn, crn, defraId });

const ACCEPTED_STATES = new Set(["accepted", "terminated"]);

// Once accepted, a later version keeps the original acceptance time.
const resolveAcceptedAt = (version, previousAcceptedAt) => {
  if (previousAcceptedAt || !ACCEPTED_STATES.has(version.status)) {
    return previousAcceptedAt;
  }
  return toTimestamp(version.signatureDate ?? version.updatedAt);
};

const mapVersion = ({ record, version, index, configVersion, acceptedAt }) => {
  const updatedAt = toTimestamp(version.updatedAt ?? version.createdAt);
  const agreement = new Agreement({
    ...validateValues(version, index),
    agreementNumber: record.agreement.agreementNumber,
    version: index + 1,
    code: record.grant.code,
    clientRef: version.clientRef,
    configVersion,
    correlationId: version.correlationId,
    identifiers: mapIdentifiers(version.identifiers),
    state: version.status,
    createdAt: toTimestamp(record.agreement.createdAt ?? version.createdAt),
    updatedAt,
    acceptedAt: resolveAcceptedAt(version, acceptedAt),
  });

  return AgreementVersion.create({ agreement, versionedAt: updatedAt });
};

/**
 * Maps one legacy Agreement into its GAS Agreement Versions, oldest first.
 * The latest is the current Agreement. Throws with a reason when a version
 * cannot be represented in GAS.
 */
export const mapLegacyAgreement = (record, configVersion) => {
  const versions = [];

  record.versions.forEach((version, index) => {
    versions.push(
      mapVersion({
        record,
        version,
        index,
        configVersion,
        acceptedAt: versions.at(-1)?.snapshot.acceptedAt,
      }),
    );
  });

  return versions;
};

const toInvoice = ({ invoiceNumber, claimId, correlationId, createdAt }) =>
  compact({ invoiceNumber, claimId, correlationId, createdAt });

/**
 * The legacy payment and claim identities kept on each imported Version. The
 * invoices, which carry the payment request number, go on the latest. No
 * Payment is created for them.
 */
export const legacyEvidence = (record, index) => {
  const version = record.versions[index];
  const isLatest = index === record.versions.length - 1;

  return compact({
    versionId: version._id,
    claimId: version.claimId ?? record.grant.claimId,
    originalInvoiceNumber: version.originalInvoiceNumber,
    invoices: isLatest ? record.invoices.map(toInvoice) : undefined,
  });
};
