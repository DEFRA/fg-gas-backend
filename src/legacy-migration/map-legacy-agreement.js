import { AgreementVersion } from "../agreements/models/agreement-version.js";
import { Agreement } from "../agreements/models/agreement.js";
import { agreementValueSchema } from "../agreements/schemas/agreement-value.schema.js";

const CLAIM_ID_PATTERN = /^R(\d{8})$/;
const INVOICE_NUMBER_PATTERN = /^(R\d{8})-V(\d{3})Q([X1-4])$/;
const ISO_DATE_PREFIX_PATTERN = /^(\d{4}-\d{2}-\d{2})/;
const FINALIZED_STATES = new Set(["accepted", "terminated"]);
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

const omitUndefined = (obj) =>
  Object.fromEntries(
    Object.entries(obj).filter(([, value]) => value !== undefined),
  );

const isNonEmptyString = (value) =>
  typeof value === "string" && value.trim().length > 0;

const toFiniteNumber = (raw) => {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const parsed = typeof raw === "number" ? raw : Number(raw.toString());
  return Number.isFinite(parsed) ? parsed : undefined;
};

const normaliseBsonScalar = (value) => {
  if (value instanceof Date) {
    return { matched: true, value: value.toISOString() };
  }
  if (
    value._bsontype === "Decimal128" ||
    typeof value.$numberDecimal === "string"
  ) {
    return {
      matched: true,
      value: Number(value.$numberDecimal ?? value.toString()),
    };
  }
  if (value._bsontype === "ObjectId") {
    return { matched: true, value: value.toString() };
  }
  return { matched: false };
};

const normaliseBsonValue = (value) => {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  const scalar = normaliseBsonScalar(value);
  if (scalar.matched) {
    return scalar.value;
  }
  if (Array.isArray(value)) {
    return value.map(normaliseBsonValue);
  }
  const entries =
    value instanceof Map ? Array.from(value.entries()) : Object.entries(value);
  return Object.fromEntries(
    entries.map(([k, v]) => [k, normaliseBsonValue(v)]),
  );
};

const toIsoTimestamp = (value) => {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  return undefined;
};

const toIsoDateOnly = (value) => {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  const match = ISO_DATE_PREFIX_PATTERN.exec(String(value ?? ""));
  return match ? match[1] : undefined;
};

const toObjectEntries = (value) => {
  if (!value) {
    return [];
  }
  return value instanceof Map
    ? Array.from(value.entries())
    : Object.entries(value);
};

const parseClaimSequence = (claimId) => {
  const match =
    typeof claimId === "string" ? CLAIM_ID_PATTERN.exec(claimId) : null;
  return match ? Number(match[1]) : null;
};

const parseInvoiceNumber = (invoiceNumber) => {
  const match =
    typeof invoiceNumber === "string"
      ? INVOICE_NUMBER_PATTERN.exec(invoiceNumber)
      : null;
  return match
    ? { claimId: match[1], paymentRequestNumber: Number(match[2]) }
    : null;
};

const mapAddress = (address = {}) =>
  Object.fromEntries(
    ADDRESS_FIELDS.map((field) => [field, address?.[field] ?? ""]),
  );

const mapCustomerName = (name = {}) => ({
  title: name?.title ?? "",
  first: name?.first,
  middle: name?.middle ?? "",
  last: name?.last,
});

const mapApplicant = (applicant) => {
  if (!applicant) {
    return undefined;
  }

  return {
    business: {
      name: applicant.business?.name,
      address: mapAddress(applicant.business?.address),
    },
    customer: {
      name: mapCustomerName(applicant.customer?.name),
    },
  };
};

const mapParcel = (parcel) => {
  const quantity = toFiniteNumber(parcel.area?.quantity);
  const unit = parcel.area?.unit;

  return {
    id: `${parcel.sheetId}-${parcel.parcelId}`,
    sheetId: parcel.sheetId,
    parcelId: parcel.parcelId,
    ...(quantity !== undefined && unit ? { area: { quantity, unit } } : {}),
  };
};

const mapParcels = (version) => {
  const seen = new Set();
  const parcels = [];

  for (const raw of version.application?.parcel ?? []) {
    const mapped = mapParcel(raw);
    if (!seen.has(mapped.id)) {
      seen.add(mapped.id);
      parcels.push(mapped);
    }
  }

  return parcels;
};

const quantityFields = (rawQty, unit) => {
  const quantity = toFiniteNumber(rawQty);
  return quantity !== undefined && unit ? { quantity, unit } : {};
};

const amountFields = (annualRaw, durationRaw) => {
  const annual = toFiniteNumber(annualRaw);
  const duration = toFiniteNumber(durationRaw);
  return omitUndefined({
    durationYears: duration,
    annualAmountPence: annual,
    totalAmountPence:
      annual !== undefined && duration !== undefined
        ? annual * duration
        : undefined,
  });
};

const indexApplicationActionDurations = (version) => {
  const map = new Map();
  for (const parcel of version.application?.parcel ?? []) {
    const parcelRef = `${parcel.sheetId}-${parcel.parcelId}`;
    for (const action of parcel.actions ?? []) {
      const dur = toFiniteNumber(action.durationYears);
      if (dur !== undefined) {
        map.set(`${parcelRef}|${action.code}`, dur);
      }
    }
  }
  return map;
};

const indexAgreementLevelActionDurations = (version) => {
  const map = new Map();
  for (const action of version.application?.agreementLevelActions ?? []) {
    const dur = toFiniteNumber(action.durationYears);
    if (dur !== undefined) {
      map.set(action.code, dur);
    }
  }
  return map;
};

const buildActionFromParcelItem = (id, item, durationByKey) => {
  const parcelRef = `${item.sheetId}-${item.parcelId}`;
  const duration =
    item.durationYears ?? durationByKey.get(`${parcelRef}|${item.code}`);

  return omitUndefined({
    id,
    code: item.code,
    description: item.description || undefined,
    version: item.version !== undefined ? String(item.version) : undefined,
    parcel: parcelRef,
    ratePence: item.rateInPence,
    ...quantityFields(item.quantity, item.unit),
    ...amountFields(item.annualPaymentPence, duration),
  });
};

const buildActionFromAgreementItem = (id, item, agreementDurationByCode) =>
  omitUndefined({
    id,
    code: item.code,
    description: item.description || undefined,
    version: item.version !== undefined ? String(item.version) : undefined,
    ...amountFields(
      item.annualPaymentPence,
      item.durationYears ?? agreementDurationByCode.get(item.code),
    ),
  });

const mapParcelAction = (id, parcelRef, action) =>
  omitUndefined({
    id,
    code: action.code,
    version: action.version !== undefined ? String(action.version) : undefined,
    parcel: parcelRef,
    durationYears: toFiniteNumber(action.durationYears),
    ...quantityFields(action.appliedFor?.quantity, action.appliedFor?.unit),
  });

const mapAgreementLevelApplicationAction = (id, action) =>
  omitUndefined({
    id,
    code: action.code,
    description: action.description || undefined,
    version: action.version !== undefined ? String(action.version) : undefined,
    durationYears: toFiniteNumber(action.durationYears),
  });

const mapParcelActionsFromApplication = (parcels, nextId) => {
  const actions = [];
  for (const parcel of parcels) {
    const parcelRef = `${parcel.sheetId}-${parcel.parcelId}`;
    for (const action of parcel.actions ?? []) {
      actions.push(mapParcelAction(nextId(), parcelRef, action));
    }
  }
  return actions;
};

const mapActionsFromApplication = (version) => {
  let seq = 1;
  const nextId = () => `action:${seq++}`;
  const parcelActions = mapParcelActionsFromApplication(
    version.application?.parcel ?? [],
    nextId,
  );
  const agreementActions = (
    version.application?.agreementLevelActions ?? []
  ).map((action) => mapAgreementLevelApplicationAction(nextId(), action));

  return [...parcelActions, ...agreementActions];
};

const mapActionsAndKeyIndex = (version) => {
  const parcelEntries = toObjectEntries(version.payment?.parcelItems);
  const agreementEntries = toObjectEntries(
    version.payment?.agreementLevelItems,
  );

  if (parcelEntries.length === 0 && agreementEntries.length === 0) {
    return {
      actions: mapActionsFromApplication(version),
      parcelKeyToActionId: new Map(),
      agreementKeyToActionId: new Map(),
    };
  }

  const durationByKey = indexApplicationActionDurations(version);
  const agreementDurationByCode = indexAgreementLevelActionDurations(version);
  const actions = [];
  const parcelKeyToActionId = new Map();
  const agreementKeyToActionId = new Map();
  let seq = 1;

  for (const [key, item] of parcelEntries) {
    const id = `action:${seq++}`;
    parcelKeyToActionId.set(String(key), id);
    actions.push(buildActionFromParcelItem(id, item, durationByKey));
  }

  for (const [key, item] of agreementEntries) {
    const id = `action:${seq++}`;
    agreementKeyToActionId.set(String(key), id);
    actions.push(
      buildActionFromAgreementItem(id, item, agreementDurationByCode),
    );
  }

  return { actions, parcelKeyToActionId, agreementKeyToActionId };
};

const mapScheduleLineItem = (
  line,
  parcelKeyToActionId,
  agreementKeyToActionId,
) => {
  const actionId =
    line.parcelItemId !== undefined && line.parcelItemId !== null
      ? parcelKeyToActionId.get(String(line.parcelItemId))
      : agreementKeyToActionId.get(String(line.agreementLevelItemId));

  return omitUndefined({
    actionId,
    amountPence: line.paymentPence,
    description: line.description || undefined,
  });
};

const mapPaymentSchedule = (
  payment,
  parcelKeyToActionId,
  agreementKeyToActionId,
) => {
  if (!Array.isArray(payment?.payments) || payment.payments.length === 0) {
    return undefined;
  }

  return omitUndefined({
    frequency: payment.frequency || undefined,
    instalments: payment.payments.map((inst, index) =>
      omitUndefined({
        id: `instalment:${index + 1}`,
        dueDate: toIsoDateOnly(inst.paymentDate),
        totalAmountPence: inst.totalPaymentPence,
        correlationId: inst.correlationId || undefined,
        lineItems: (inst.lineItems ?? []).map((line) =>
          mapScheduleLineItem(
            line,
            parcelKeyToActionId,
            agreementKeyToActionId,
          ),
        ),
      }),
    ),
  });
};

const normaliseApplicationPayload = (version) =>
  normaliseBsonValue({
    ...(version.application ?? {}),
    scheme: version.scheme,
    applicant: version.applicant,
  });

const extractPaymentSummary = (payment) =>
  omitUndefined({
    startDate: toIsoDateOnly(payment?.agreementStartDate),
    endDate: toIsoDateOnly(payment?.agreementEndDate),
    annualAmountPence: payment?.annualTotalPence,
    totalAmountPence: payment?.agreementTotalPence,
  });

const resolveAgreementName = (version, code, businessName) => {
  if (isNonEmptyString(version.name)) {
    return version.name.trim();
  }
  if (!businessName) {
    return undefined;
  }
  return code === "frps-private-beta" ? `${businessName} FPTT` : businessName;
};

const buildAgreementValues = (version, code) => {
  const { actions, parcelKeyToActionId, agreementKeyToActionId } =
    mapActionsAndKeyIndex(version);
  const businessName = version.applicant?.business?.name?.trim();
  const schemeCode =
    version.scheme ?? (code === "frps-private-beta" ? "SFI" : undefined);

  return omitUndefined({
    schemeCode,
    name: resolveAgreementName(version, code, businessName),
    applicant: mapApplicant(version.applicant),
    application: normaliseApplicationPayload(version),
    parcels: mapParcels(version),
    actions,
    items: [],
    ...extractPaymentSummary(version.payment),
    paymentSchedule: mapPaymentSchedule(
      version.payment,
      parcelKeyToActionId,
      agreementKeyToActionId,
    ),
  });
};

const resolveInvoiceClaimId = ({ invoice, rawFinalizedVersion, grant }) =>
  invoice.claimId ?? rawFinalizedVersion?.claimId ?? grant.claimId;

const extractFinalizedInvoiceSpec = ({
  agreementNumber,
  finalizedVersion,
  rawFinalizedVersion,
  grant,
  invoice,
}) => {
  const parsed = parseInvoiceNumber(invoice.invoiceNumber);
  if (!parsed) {
    return {
      paymentSpec: null,
      errors: [`Invalid legacy invoiceNumber on ${agreementNumber}`],
    };
  }

  const paymentHubClaimId = resolveInvoiceClaimId({
    invoice,
    rawFinalizedVersion,
    grant,
  });
  if (
    parseClaimSequence(paymentHubClaimId) === null ||
    parsed.claimId !== paymentHubClaimId
  ) {
    return {
      paymentSpec: null,
      errors: [`Invalid or mismatched legacy claimId on ${agreementNumber}`],
    };
  }

  return {
    paymentSpec: {
      agreement: finalizedVersion,
      paymentHubClaimId,
      invoiceNumber: invoice.invoiceNumber,
      originalInvoiceNumber: rawFinalizedVersion?.originalInvoiceNumber ?? "",
      paymentRequestNumber: parsed.paymentRequestNumber,
      correlationId: invoice.correlationId ?? finalizedVersion.correlationId,
      createdAt:
        toIsoTimestamp(invoice.createdAt) ?? finalizedVersion.acceptedAt,
    },
    errors: [],
  };
};

const resolvePaymentSpec = ({
  agreement,
  grant,
  versions,
  rawVersions,
  invoices,
}) => {
  let finalizedIndex = -1;
  for (let i = versions.length - 1; i >= 0; i--) {
    if (FINALIZED_STATES.has(versions[i].state)) {
      finalizedIndex = i;
      break;
    }
  }

  if (finalizedIndex === -1) {
    return { paymentSpec: null, errors: [] };
  }

  if (!Array.isArray(invoices) || invoices.length === 0) {
    return {
      paymentSpec: null,
      errors: ["Finalised agreement is missing legacy invoice record"],
    };
  }

  if (invoices.length > 1) {
    return {
      paymentSpec: null,
      errors: [
        `Finalised agreement has ${invoices.length} legacy invoices; expected 1`,
      ],
    };
  }

  return extractFinalizedInvoiceSpec({
    agreementNumber: agreement.agreementNumber,
    finalizedVersion: versions[finalizedIndex],
    rawFinalizedVersion: rawVersions[finalizedIndex],
    grant,
    invoice: invoices[0],
  });
};

const collectMaxClaimSeq = ({ grant, versions, invoices }) => {
  const candidates = [
    grant?.claimId,
    ...(versions ?? []).map((v) => v.claimId),
    ...(invoices ?? []).map((inv) => inv.claimId),
  ];

  return candidates.reduce((max, claimId) => {
    const seq = parseClaimSequence(claimId);
    return seq !== null && seq > max ? seq : max;
  }, 0);
};

const hasRequiredIdentifiers = (ids) =>
  ["sbi", "frn", "crn"].every((field) => isNonEmptyString(ids?.[field]));

const pickIdentifiers = (ids) =>
  omitUndefined({
    sbi: ids.sbi,
    frn: ids.frn,
    crn: ids.crn,
    defId: ids.defId,
  });

const validateRequiredVersionIdentity = (
  rawVersion,
  agreement,
  code,
  index,
) => {
  if (rawVersion.code !== undefined && rawVersion.code !== code) {
    return `Version ${index + 1}: code "${rawVersion.code}" does not match "${code}"`;
  }
  if (!isNonEmptyString(rawVersion.clientRef ?? agreement.clientRef)) {
    return `Version ${index + 1}: missing clientRef`;
  }
  if (!isNonEmptyString(rawVersion.correlationId)) {
    return `Version ${index + 1}: missing correlationId`;
  }
  if (!hasRequiredIdentifiers(rawVersion.identifiers)) {
    return `Version ${index + 1}: missing required identifiers (sbi, frn, crn)`;
  }
  return null;
};

const resolveAcceptedAt = ({
  runningAcceptedAt,
  state,
  rawVersion,
  updatedAt,
}) =>
  runningAcceptedAt ??
  (FINALIZED_STATES.has(state)
    ? (toIsoTimestamp(rawVersion.signatureDate) ?? updatedAt)
    : undefined);

const mapSingleVersion = ({
  rawVersion,
  index,
  agreement,
  code,
  configVersion,
  runningAcceptedAt,
}) => {
  const identityError = validateRequiredVersionIdentity(
    rawVersion,
    agreement,
    code,
    index,
  );
  if (identityError) {
    return { error: identityError };
  }

  const { error, value: validatedValues } = agreementValueSchema.validate(
    buildAgreementValues(rawVersion, code),
    { abortEarly: false, allowUnknown: false, convert: false },
  );
  if (error) {
    return {
      error: `Version ${index + 1}: ${error.details.map((d) => d.message).join("; ")}`,
    };
  }

  const createdAt = toIsoTimestamp(rawVersion.createdAt);
  if (!createdAt) {
    return { error: `Version ${index + 1}: missing valid createdAt timestamp` };
  }

  const state = String(rawVersion.status ?? "").toLowerCase();
  const updatedAt = toIsoTimestamp(rawVersion.updatedAt) ?? createdAt;
  const acceptedAt = resolveAcceptedAt({
    runningAcceptedAt,
    state,
    rawVersion,
    updatedAt,
  });

  const mapped = new Agreement(
    omitUndefined({
      agreementNumber: agreement.agreementNumber,
      version: index + 1,
      code,
      clientRef: rawVersion.clientRef ?? agreement.clientRef,
      configVersion,
      correlationId: rawVersion.correlationId,
      identifiers: pickIdentifiers(rawVersion.identifiers),
      ...validatedValues,
      state,
      createdAt,
      updatedAt,
      acceptedAt,
    }),
  );

  return {
    mapped,
    version: AgreementVersion.create({
      agreement: mapped,
      versionedAt: updatedAt,
    }),
    acceptedAt,
  };
};

const validateGrantEnvelope = (grant, code) => {
  if (!grant || typeof grant !== "object") {
    return "Legacy agreement is missing grant record";
  }
  if (grant.code !== undefined && grant.code !== code) {
    return `Legacy grant code "${grant.code}" does not match "${code}"`;
  }
  return null;
};

const validateRecordEnvelope = (record, code) => {
  if (!record?.agreement) {
    return "Malformed legacy migration record";
  }
  if (!isNonEmptyString(record.agreement.agreementNumber)) {
    return "Legacy agreement is missing agreementNumber";
  }
  const grantError = validateGrantEnvelope(record.grant, code);
  if (grantError) {
    return grantError;
  }
  if (!Array.isArray(record.versions) || record.versions.length === 0) {
    return "Legacy agreement has no versions";
  }
  return null;
};

const buildEnvelopeFailure = (record, envelopeError) => ({
  agreementNumber: record?.agreement?.agreementNumber ?? "unknown",
  errors: [envelopeError],
  mappedVersions: [],
  currentAgreement: null,
  paymentSpec: null,
  maxClaimSeq: 0,
});

export const mapLegacyAgreementRecord = ({ record, code, configVersion }) => {
  const envelopeError = validateRecordEnvelope(record, code);
  if (envelopeError) {
    return buildEnvelopeFailure(record, envelopeError);
  }

  const { agreement, grant, versions, invoices = [] } = record;
  const maxClaimSeq = collectMaxClaimSeq({ grant, versions, invoices });

  const errors = [];
  const mappedAgreements = [];
  const mappedVersions = [];
  let runningAcceptedAt;

  for (let index = 0; index < versions.length; index++) {
    const result = mapSingleVersion({
      rawVersion: versions[index],
      index,
      agreement,
      code,
      configVersion,
      runningAcceptedAt,
    });
    if (result.error) {
      errors.push(result.error);
      continue;
    }
    runningAcceptedAt = result.acceptedAt;
    mappedAgreements.push(result.mapped);
    mappedVersions.push(result.version);
  }

  const paymentResult = resolvePaymentSpec({
    agreement,
    grant,
    versions: mappedAgreements,
    rawVersions: versions,
    invoices,
  });
  errors.push(...paymentResult.errors);

  return {
    agreementNumber: agreement.agreementNumber,
    errors,
    mappedVersions,
    currentAgreement: mappedAgreements.at(-1) ?? null,
    paymentSpec: paymentResult.paymentSpec,
    maxClaimSeq,
  };
};
