import { Agreement } from "./agreement.js";

export class AgreementVersion {
  constructor({
    agreementNumber,
    version,
    snapshot,
    versionedAt,
    actionExecution,
  }) {
    this.agreementNumber = agreementNumber;
    this.version = version;
    this.snapshot = snapshot;
    this.versionedAt = versionedAt;
    this.actionExecution = actionExecution;
  }

  static fromDocument(document) {
    return new AgreementVersion({
      agreementNumber: document.agreementNumber,
      version: document.version,
      snapshot: Agreement.fromDocument(document.snapshot),
      versionedAt: document.versionedAt,
      actionExecution: document.actionExecution && {
        name: document.actionExecution.name,
        idempotencyKey: document.actionExecution.idempotencyKey,
      },
    });
  }

  toDocument() {
    return {
      agreementNumber: this.agreementNumber,
      version: this.version,
      snapshot: this.snapshot.toDocument(),
      versionedAt: this.versionedAt,
      ...(this.actionExecution && {
        actionExecution: {
          name: this.actionExecution.name,
          idempotencyKey: this.actionExecution.idempotencyKey,
        },
      }),
    };
  }

  static create({ agreement, versionedAt = new Date().toISOString() }) {
    return new AgreementVersion({
      agreementNumber: agreement.agreementNumber,
      version: agreement.version,
      snapshot: agreement,
      versionedAt,
    });
  }
}
