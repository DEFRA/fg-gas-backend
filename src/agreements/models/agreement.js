import Boom from "@hapi/boom";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  nextRequirementOrdinal,
  resolveAgreementIdentitySequence,
} from "./agreement-identity-sequence.js";
import {
  assertValidRequirements,
  changeRequirements,
} from "./agreement-requirements.js";
import { requirementNotFound } from "./requirement-refusals.js";
import { Requirement } from "./requirement.js";

const cloneOptional = (value) =>
  value === undefined ? undefined : structuredClone(value);

// A copy of a requirement has none of its rules, so the offer gate could not
// tell whether it is complete.
const asRequirement = (requirement) => {
  if (!(requirement instanceof Requirement)) {
    throw Boom.badImplementation("An agreement holds only Requirements");
  }

  return requirement;
};

const omitUndefined = (document) =>
  Object.fromEntries(
    Object.entries(document).filter(([, value]) => value !== undefined),
  );

// What a transition's processes may set. The first four are the
// application's facts, which they may restate but not change.
const immutableValueFields = ["schemeCode", "name", "applicant", "application"];
const transitionValueFields = new Set([
  ...immutableValueFields,
  "startDate",
  "endDate",
  "parcels",
  "actions",
  "items",
  "annualAmountPence",
  "totalAmountPence",
  "paymentSchedule",
]);

const assertRequirementsDefinitionFor = (agreement, definition) => {
  if (definition === undefined) {
    throw Boom.badImplementation(
      "A new agreement needs its requirements definition, or null when its grant version has none",
    );
  }
  if (
    definition !== null &&
    (definition.code !== agreement.code ||
      definition.configVersion !== agreement.configVersion)
  ) {
    throw Boom.badImplementation(
      `Agreement "${agreement.agreementNumber}" is seeded from ${agreement.code} ${agreement.configVersion}, not ${definition.code} ${definition.configVersion}`,
    );
  }
};

export class Agreement {
  constructor({
    agreementNumber,
    version,
    code,
    clientRef,
    configVersion,
    correlationId,
    identifiers,
    schemeCode,
    name,
    applicant,
    application,
    startDate,
    endDate,
    parcels,
    actions,
    items,
    annualAmountPence,
    totalAmountPence,
    paymentSchedule,
    requirements,
    identitySequence,
    state,
    createdAt,
    updatedAt,
    acceptedAt,
  }) {
    this.agreementNumber = agreementNumber;
    this.version = version;
    this.code = code;
    this.clientRef = clientRef;
    this.configVersion = configVersion;
    this.correlationId = correlationId;
    this.identifiers = structuredClone(identifiers);
    this.schemeCode = schemeCode;
    this.name = name;
    this.applicant = cloneOptional(applicant);
    this.application = cloneOptional(application);
    this.startDate = startDate;
    this.endDate = endDate;
    this.parcels = cloneOptional(parcels);
    this.actions = cloneOptional(actions);
    this.items = cloneOptional(items);
    this.annualAmountPence = annualAmountPence;
    this.totalAmountPence = totalAmountPence;
    this.paymentSchedule = cloneOptional(paymentSchedule);
    this.requirements = requirements?.map(asRequirement);
    this.identitySequence = resolveAgreementIdentitySequence({
      actions,
      identitySequence,
      items,
      paymentSchedule,
    });
    this.state = state;
    this.createdAt = createdAt;
    this.updatedAt = updatedAt;
    this.acceptedAt = acceptedAt;
  }

  static fromDocument(document) {
    return new Agreement({
      agreementNumber: document.agreementNumber,
      version: document.version,
      code: document.code,
      clientRef: document.clientRef,
      configVersion: document.configVersion,
      correlationId: document.correlationId,
      identifiers: document.identifiers,
      schemeCode: document.schemeCode,
      name: document.name,
      applicant: document.applicant,
      application: document.application,
      startDate: document.startDate,
      endDate: document.endDate,
      parcels: document.parcels,
      actions: document.actions,
      items: document.items,
      annualAmountPence: document.annualAmountPence,
      totalAmountPence: document.totalAmountPence,
      paymentSchedule: document.paymentSchedule,
      requirements: document.requirements?.map((requirement) =>
        Requirement.fromDocument(requirement),
      ),
      identitySequence: document.identitySequence,
      state: document.state,
      createdAt: document.createdAt,
      updatedAt: document.updatedAt,
      acceptedAt: document.acceptedAt,
    });
  }

  toDocument() {
    return omitUndefined({
      agreementNumber: this.agreementNumber,
      version: this.version,
      code: this.code,
      clientRef: this.clientRef,
      configVersion: this.configVersion,
      correlationId: this.correlationId,
      identifiers: structuredClone(this.identifiers),
      schemeCode: this.schemeCode,
      name: this.name,
      applicant: cloneOptional(this.applicant),
      application: cloneOptional(this.application),
      startDate: this.startDate,
      endDate: this.endDate,
      parcels: cloneOptional(this.parcels),
      actions: cloneOptional(this.actions),
      items: cloneOptional(this.items),
      annualAmountPence: this.annualAmountPence,
      totalAmountPence: this.totalAmountPence,
      paymentSchedule: cloneOptional(this.paymentSchedule),
      requirements: this.requirements?.map((requirement) =>
        requirement.toDocument(),
      ),
      identitySequence: { ...this.identitySequence },
      state: this.state,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      acceptedAt: this.acceptedAt,
    });
  }

  // None until the agreement is seeded.
  get requirementList() {
    return this.requirements ?? [];
  }

  findRequirement(requirementId) {
    const requirement = this.requirementList.find(
      ({ id }) => id === requirementId,
    );

    if (!requirement) {
      throw requirementNotFound(requirementId);
    }

    return requirement;
  }

  // Used to draw a fresh Agreement Number after an _id collision on insert,
  // without re-running the creation Processes that produced everything else.
  withAgreementNumber(agreementNumber) {
    return new Agreement({ ...this, agreementNumber });
  }

  // Complete if it is created into a state the applicant sees.
  #seed(lifecycle, requirements) {
    const seeded = assertValidRequirements(
      new Agreement({ ...this, requirements }),
    );
    lifecycle.assertRequirementsCompleteIn(seeded, seeded.state);

    return seeded;
  }

  // The one way an agreement's requirements change: only while its lifecycle
  // lets them, and only to requirements that are valid for it. A change never
  // touches the state or what was accepted, and leaves an agreement the
  // applicant sees complete.
  async changeRequirements(lifecycle, kind, command) {
    lifecycle.assertRequirementsEditable(this.state);
    const change = await changeRequirements(this, kind, command);

    if (change.unchanged) {
      return { ...change, agreement: this };
    }

    const agreement = assertValidRequirements(
      new Agreement({
        ...this,
        requirements: change.requirements,
        version: this.version + 1,
        updatedAt: command.at,
      }),
    );
    lifecycle.assertRequirementsCompleteIn(agreement, agreement.state);

    return { ...change, agreement };
  }

  // Checked before a transition's processes run, so a refused one calls
  // nothing. Its requirements cannot change on the way, so the agreement is
  // complete in the target if it is complete now.
  assertCanTransition(lifecycle, actionName) {
    const action = lifecycle.resolveAction(this.state, actionName);
    lifecycle.assertRequirementsCompleteIn(this, action.transition.target);

    return action;
  }

  assertTransitionValues(values) {
    const refused = Object.keys(values).find(
      (field) => !transitionValueFields.has(field),
    );
    if (refused) {
      throw Boom.badImplementation(
        `Agreement transition cannot set Agreement field "${refused}"`,
      );
    }

    const changed = immutableValueFields.find(
      (field) =>
        Object.hasOwn(values, field) &&
        !isDeepStrictEqual(values[field], this[field]),
    );
    if (changed) {
      throw Boom.badImplementation(
        `Agreement transition cannot change immutable Agreement field "${changed}"`,
      );
    }
  }

  transition({
    lifecycle,
    actionName,
    transitionedAt,
    values = {},
    configVersion,
  }) {
    const { target } = this.assertCanTransition(
      lifecycle,
      actionName,
    ).transition;
    this.assertTransitionValues(values);

    return new Agreement({
      ...this,
      ...values,
      acceptedAt:
        this.acceptedAt ?? (target === "accepted" ? transitionedAt : undefined),
      configVersion: configVersion ?? this.configVersion,
      state: target,
      version: this.version + 1,
      updatedAt: transitionedAt,
    });
  }

  // Seeded from the requirements definition of the grant version it is built
  // from, which is null when that version has none.
  static async create({
    agreementNumber,
    code,
    clientRef,
    configVersion,
    correlationId = randomUUID(),
    identifiers,
    values,
    state,
    createdAt = new Date().toISOString(),
    lifecycle,
    requirementsDefinition,
  }) {
    const created = new Agreement({
      agreementNumber,
      version: 1,
      code,
      clientRef,
      configVersion,
      correlationId,
      identifiers,
      ...values,
      state,
      createdAt,
      updatedAt: createdAt,
    });
    assertRequirementsDefinitionFor(created, requirementsDefinition);

    if (requirementsDefinition === null) {
      return created;
    }

    return created.#seed(
      lifecycle,
      await requirementsDefinition.seedRequirements(
        created,
        nextRequirementOrdinal(created),
      ),
    );
  }
}
