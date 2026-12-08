import Boom from "@hapi/boom";

export const AgreementStatus = {
  Draft: "DRAFT",
  Offered: "OFFERED",
  Accepted: "ACCEPTED",
  Cancelled: "CANCELLED",
  Rejected: "REJECTED",
  Withdrawn: "WITHDRAWN",
  Terminated: "TERMINATED",
};

export const AgreementServiceStatus = {
  Draft: "draft",
  Accepted: "accepted",
  Cancelled: "cancelled",
  Withdrawn: "withdrawn",
  Offered: "offered",
  Rejected: "rejected",
  Terminated: "terminated",
};

export class AgreementHistoryEntry {
  constructor({ agreementStatus, createdAt }) {
    this.agreementStatus = agreementStatus;
    this.createdAt = createdAt;
  }
}

export class Agreement {
  constructor({
    agreementRef,
    latestStatus,
    updatedAt,
    history,
    startDate,
    endDate,
    acceptedDate,
  }) {
    this.agreementRef = agreementRef;
    this.latestStatus = latestStatus;
    this.updatedAt = updatedAt;
    this.history = history;
    this.startDate = startDate;
    this.endDate = endDate;
    this.acceptedDate = acceptedDate;
  }

  // An agreement arrives as a draft only when Agreements says so.
  static new({ agreementRef, date, status }) {
    const latestStatus =
      status === AgreementServiceStatus.Draft
        ? AgreementStatus.Draft
        : AgreementStatus.Offered;

    return new Agreement({
      agreementRef,
      latestStatus,
      updatedAt: new Date().toISOString(),
      history: [
        new AgreementHistoryEntry({
          agreementStatus: latestStatus,
          createdAt: date,
        }),
      ],
    });
  }

  accept({ startDate, endDate, acceptedDate }) {
    this.latestStatus = AgreementStatus.Accepted;
    this.updatedAt = new Date().toISOString();
    this.startDate = startDate;
    this.endDate = endDate;
    this.acceptedDate = acceptedDate;

    this.history.push(
      new AgreementHistoryEntry({
        agreementStatus: this.latestStatus,
        createdAt: new Date().toISOString(),
      }),
    );
  }

  offer(date) {
    if (this.latestStatus !== AgreementStatus.Draft) {
      throw Boom.conflict(
        `Agreement "${this.agreementRef}" is ${this.latestStatus}, so it cannot be offered`,
      );
    }

    this.latestStatus = AgreementStatus.Offered;
    this.updatedAt = new Date().toISOString();

    this.history.push(
      new AgreementHistoryEntry({
        agreementStatus: this.latestStatus,
        createdAt: date,
      }),
    );
  }

  cancel(date) {
    this.latestStatus = AgreementStatus.Cancelled;
    this.updatedAt = new Date().toISOString();

    this.history.push(
      new AgreementHistoryEntry({
        agreementStatus: this.latestStatus,
        createdAt: date,
      }),
    );
  }

  withdraw(date) {
    this.latestStatus = AgreementStatus.Withdrawn;
    this.updatedAt = new Date().toISOString();

    this.history.push(
      new AgreementHistoryEntry({
        agreementStatus: this.latestStatus,
        createdAt: date,
      }),
    );
  }

  terminate(date) {
    this.latestStatus = AgreementStatus.Terminated;
    this.updatedAt = new Date().toISOString();

    this.history.push(
      new AgreementHistoryEntry({
        agreementStatus: this.latestStatus,
        createdAt: date,
      }),
    );
  }
}
