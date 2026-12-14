import Boom from "@hapi/boom";
import Joi from "joi";
import { AgreementStatus } from "./agreement.js";

export const ApplicationPhase = {
  PreAward: "PRE_AWARD",
};

export const ApplicationStage = {
  Assessment: "ASSESSMENT",
  Award: "AWARD",
};

export const ApplicationStatus = {
  Approved: "APPLICATION_APPROVED",
  Received: "APPLICATION_RECEIVED",
  Review: "IN_REVIEW",
  Accepted: "OFFER_ACCEPTED",
  Rejected: "OFFER_REJECTED",
  Withdrawn: "APPLICATION_WITHDRAWN",
  WithdrawRequested: "WITHDRAWAL_REQUESTED",
};

export class Application {
  static validationSchema = Joi.object({
    clientRef: Joi.string().required(),
    code: Joi.string().required(),
    phases: Joi.array().required(),
  });

  constructor(props) {
    const { error } = Application.validationSchema.validate(props, {
      stripUnknown: true,
      abortEarly: false,
    });

    if (error) {
      throw Boom.badRequest(
        `Invalid Application: ${error.details.map((d) => d.message).join(", ")}`,
      );
    }

    const {
      currentPhase,
      currentStage,
      currentStatus,
      clientRef,
      code,
      configVersion,
      originalConfigVersion,
      currentConfigVersion,
      createdAt,
      updatedAt,
      submittedAt,
      identifiers,
      metadata,
      phases,
      agreements,
    } = props;

    this.currentPhase = currentPhase;
    this.currentStage = currentStage;
    this.currentStatus = currentStatus;
    this.clientRef = clientRef;
    this.code = code;
    this.originalConfigVersion = originalConfigVersion ?? configVersion ?? null;
    this.currentConfigVersion = currentConfigVersion ?? configVersion ?? null;
    this.createdAt = createdAt;
    this.updatedAt = updatedAt;
    this.submittedAt = submittedAt;
    this.identifiers = identifiers;
    this.metadata = metadata ?? {};
    this.phases = phases;
    this.agreements = agreements;
  }

  static new({
    currentPhase,
    currentStage,
    currentStatus,
    clientRef,
    code,
    configVersion,
    submittedAt,
    identifiers,
    metadata,
    phases,
  }) {
    const createdAt = new Date().toISOString();

    return new Application({
      currentPhase,
      currentStage,
      currentStatus,
      clientRef,
      code,
      originalConfigVersion: configVersion,
      currentConfigVersion: configVersion,
      submittedAt,
      createdAt,
      updatedAt: createdAt,
      identifiers,
      metadata,
      phases,
      agreements: {},
    });
  }

  isReplacementAllowed(positions) {
    return positions.includes(this.getFullyQualifiedStatus());
  }

  approve() {
    if (this.currentStatus === ApplicationStatus.Approved) {
      throw new Error(
        `Application with clientRef "${this.clientRef}" and code "${this.code}" is already approved`,
      );
    }

    this.currentStatus = ApplicationStatus.Approved;
    this.updatedAt = this.#getTimestamp();
  }

  getFullyQualifiedStatus() {
    return `${this.currentPhase}:${this.currentStage}:${this.currentStatus}`;
  }

  moveTo({ phase, stage, status }, grant) {
    const previous = this.getFullyQualifiedStatus();
    const next = [phase, stage, status].join(":");

    if (previous === next) {
      return { changed: false, previous, new: previous, processes: [] };
    }

    const transition = grant.isValidTransition(phase, stage, status, previous);
    if (!transition.valid) {
      throw Boom.badRequest(
        `Invalid transition from "${previous}" to "${next}"`,
      );
    }

    this.currentPhase = phase;
    this.currentStage = stage;
    this.currentStatus = status;
    this.updatedAt = this.#getTimestamp();

    return {
      changed: true,
      previous,
      new: next,
      processes: transition.processes ?? [],
    };
  }

  // The same position as getFullyQualifiedStatus, by part rather than joined,
  currentPosition() {
    return {
      phase: this.currentPhase,
      stage: this.currentStage,
      status: this.currentStatus,
    };
  }

  referenceContext() {
    const answers = (this.phases ?? []).reduce(
      (merged, phase) => ({ ...merged, ...(phase.answers ?? {}) }),
      {},
    );

    return {
      clientRef: this.clientRef,
      code: this.code,
      phase: this.currentPhase,
      stage: this.currentStage,
      status: this.currentStatus,
      identifiers: this.identifiers ?? {},
      answers,
    };
  }

  addAgreement(agreement) {
    if (this.agreements[agreement.agreementRef]) {
      throw Boom.conflict(
        `Agreement "${agreement.agreementRef}" already exists on application "${this.clientRef}"`,
      );
    }

    this.agreements[agreement.agreementRef] = agreement;
    this.updatedAt = this.#getTimestamp();
  }

  // A draft is active too, so cancelling or withdrawing the application
  // reaches it.
  getActiveAgreement() {
    return Object.values(this.agreements).find((agg) =>
      [AgreementStatus.Draft, AgreementStatus.Offered].includes(
        agg.latestStatus,
      ),
    );
  }

  getDraftAgreement() {
    return Object.values(this.agreements).find(
      (agg) => agg.latestStatus === AgreementStatus.Draft,
    );
  }

  getAcceptedAgreement() {
    return Object.values(this.agreements).find(
      (agg) => agg.latestStatus === AgreementStatus.Accepted,
    );
  }

  getAgreement(agreementRef) {
    return this.agreements[agreementRef] || null;
  }

  acceptAgreement(agreementNumber, agreementDates) {
    const agreement = this.agreements[agreementNumber];

    if (!agreement) {
      throw Boom.badData(
        `Agreement "${agreementNumber}" does not exist on application "${this.clientRef}"`,
      );
    }

    agreement.accept(agreementDates);
    this.updatedAt = this.#getTimestamp();
  }

  offerAgreement(agreementRef, date) {
    const agreement = this.agreements[agreementRef];

    if (!agreement) {
      throw Boom.badData(
        `Agreement "${agreementRef}" does not exist on application "${this.clientRef}"`,
      );
    }

    agreement.offer(date);
    this.updatedAt = this.#getTimestamp();
  }

  cancelAgreement(agreementRef, date) {
    const agreement = this.agreements[agreementRef];

    if (!agreement) {
      throw Boom.badData(
        `Agreement "${agreementRef}" does not exist on application "${this.clientRef}"`,
      );
    }

    agreement.cancel(date);
    this.updatedAt = this.#getTimestamp();
  }

  withdraw() {
    this.currentStatus = ApplicationStatus.Withdrawn;
    this.updatedAt = this.#getTimestamp();
  }

  withdrawAgreement(agreementRef, date) {
    const agreement = this.agreements[agreementRef];

    if (!agreement) {
      throw Boom.badData(
        `Agreement "${agreementRef}" does not exist on application "${this.clientRef}"`,
      );
    }

    agreement.withdraw(date);

    this.updatedAt = this.#getTimestamp();
  }

  terminateAgreement(agreementRef, date) {
    const agreement = this.agreements[agreementRef];

    if (!agreement) {
      throw Boom.badData(
        `Agreement "${agreementRef}" does not exist on application "${this.clientRef}"`,
      );
    }

    agreement.terminate(date);
    this.updatedAt = this.#getTimestamp();
  }

  getAgreementsData() {
    return Object.values(this.agreements).map((agreement) => ({
      agreementRef: agreement.agreementRef,
      agreementStatus: agreement.latestStatus,
      createdAt: agreement.history[0]?.createdAt,
      updatedAt: agreement.updatedAt,
      acceptedDate: agreement.acceptedDate,
      startDate: agreement.startDate,
      endDate: agreement.endDate,
    }));
  }

  getAnswers() {
    const phase = this.phases?.find((p) => p.code === this.currentPhase);
    return phase?.answers ?? {};
  }

  #getTimestamp() {
    return new Date().toISOString();
  }
}
