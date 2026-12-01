import { AgreementVersion } from "../agreements/models/agreement-version.js";
import { Agreement } from "../agreements/models/agreement.js";
import { agreementValueSchema } from "../agreements/schemas/agreement-value.schema.js";

const CLAIM_ID_PATTERN = /^R(\d{8})$/;
const INVOICE_NUMBER_PATTERN = /^(R\d{8})-V(\d{3})QX$/;
const ISO_DATE_PREFIX_PATTERN = /^(\d{4}-\d{2}-\d{2})/;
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

const toFiniteNumber = (raw) => {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const parsed = typeof raw === "number" ? raw : Number(raw.toString());
  return Number.isFinite(parsed) ? parsed : undefined;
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

const buildActionFromParcelItem = (id, item) =>
  omitUndefined({
    id,
    code: item.code,
    description: item.description || undefined,
    version: item.version !== undefined ? String(item.version) : undefined,
    parcel: `${item.sheetId}-${item.parcelId}`,
    ratePence: item.rateInPence,
    ...quantityFields(item.quantity, item.unit),
    ...amountFields(item.annualPaymentPence, item.durationYears),
  });

const buildActionFromAgreementItem = (id, item) =>
  omitUndefined({
    id,
    code: item.code,
    description: item.description || undefined,
    version: item.version !== undefined ? String(item.version) : undefined,
    ...amountFields(item.annualPaymentPence, item.durationYears),
  });

const mapParcelAction = (id, parcelRef, action) =>
  omitUndefined({
    id,
    code: action.code,
    parcel: parcelRef,
    durationYears: toFiniteNumber(action.durationYears),
    ...quantityFields(action.appliedFor?.quantity, action.appliedFor?.unit),
  });

const mapActionsFromApplication = (version) => {
  const actions = [];
  let seq = 1;

  for (const parcel of version.application?.parcel ?? []) {
    const parcelRef = `${parcel.sheetId}-${parcel.parcelId}`;
    for (const action of parcel.actions ?? []) {
      actions.push(mapParcelAction(`action:${seq++}`, parcelRef, action));
    }
  }

  return actions;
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

  const actions = [];
  const parcelKeyToActionId = new Map();
  const agreementKeyToActionId = new Map();
  let seq = 1;

  for (const [key, item] of parcelEntries) {
    const id = `action:${seq++}`;
    parcelKeyToActionId.set(String(key), id);
    actions.push(buildActionFromParcelItem(id, item));
  }

  for (const [key, item] of agreementEntries) {
    const id = `action:${seq++}`;
    agreementKeyToActionId.set(String(key), id);
    actions.push(buildActionFromAgreementItem(id, item));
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
    instalments: payment.payments.map((inst, index) => ({
      id: `instalment:${index + 1}`,
      dueDate: toIsoDateOnly(inst.paymentDate),
      totalAmountPence: inst.totalPaymentPence,
      lineItems: (inst.lineItems ?? []).map((line) =>
        mapScheduleLineItem(line, parcelKeyToActionId, agreementKeyToActionId),
      ),
    })),
  });
};

const normaliseApplicationPayload = (version) =>
  JSON.parse(
    JSON.stringify({
      ...(version.application ?? {}),
      scheme: version.scheme,
      applicant: version.applicant,
    }),
  );

const extractPaymentSummary = (payment) =>
  omitUndefined({
    startDate: toIsoDateOnly(payment?.agreementStartDate),
    endDate: toIsoDateOnly(payment?.agreementEndDate),
    annualAmountPence: payment?.annualTotalPence,
    totalAmountPence: payment?.agreementTotalPence,
  });

const buildAgreementValues = (version) => {
  const { actions, parcelKeyToActionId, agreementKeyToActionId } =
    mapActionsAndKeyIndex(version);
  const businessName = version.applicant?.business?.name?.trim();

  return omitUndefined({
    schemeCode: version.scheme ?? "SFI",
    name: businessName ? `${businessName} FPTT` : undefined,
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

const extractAcceptedInvoiceSpec = ({
  agreementNumber,
  acceptedVersion,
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

  const paymentHubClaimId = invoice.claimId ?? grant.claimId;
  if (parseClaimSequence(paymentHubClaimId) === null) {
    return {
      paymentSpec: null,
      errors: [`Invalid legacy claimId on ${agreementNumber}`],
    };
  }

  return {
    paymentSpec: {
      agreement: acceptedVersion,
      paymentHubClaimId,
      invoiceNumber: invoice.invoiceNumber,
      originalInvoiceNumber: "",
      paymentRequestNumber: parsed.paymentRequestNumber,
      correlationId: invoice.correlationId ?? acceptedVersion.correlationId,
      createdAt:
        toIsoTimestamp(invoice.createdAt) ?? acceptedVersion.acceptedAt,
    },
    errors: [],
  };
};

const resolvePaymentSpec = ({ agreement, grant, versions, invoices }) => {
  const acceptedVersion = [...versions]
    .reverse()
    .find((v) => v.state === "accepted");

  if (!acceptedVersion) {
    return { paymentSpec: null, errors: [] };
  }

  if (!Array.isArray(invoices) || invoices.length === 0) {
    return {
      paymentSpec: null,
      errors: ["Accepted agreement is missing legacy invoice record"],
    };
  }

  return extractAcceptedInvoiceSpec({
    agreementNumber: agreement.agreementNumber,
    acceptedVersion,
    grant,
    invoice: invoices[invoices.length - 1],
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

const resolveAcceptedAt = ({
  runningAcceptedAt,
  state,
  rawVersion,
  updatedAt,
}) =>
  runningAcceptedAt ??
  (state === "accepted"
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
  const { error, value: validatedValues } = agreementValueSchema.validate(
    buildAgreementValues(rawVersion),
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
      identifiers: rawVersion.identifiers,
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

export const mapLegacyAgreementRecord = ({ record, code, configVersion }) => {
  const { agreement, grant, versions = [], invoices = [] } = record;
  const maxClaimSeq = collectMaxClaimSeq({ grant, versions, invoices });

  if (versions.length === 0) {
    return {
      agreementNumber: agreement.agreementNumber,
      errors: ["Legacy agreement has no versions"],
      mappedVersions: [],
      currentAgreement: null,
      paymentSpec: null,
      maxClaimSeq,
    };
  }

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
