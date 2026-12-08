// An agreement may not be in a state the applicant sees while an included
// requirement is incomplete.
export class IncompleteAgreementRequirementsError extends Error {
  constructor({ agreementNumber, state, incompleteIds }) {
    super(
      `Agreement "${agreementNumber}" cannot be ${state}: requirements ${incompleteIds.join(", ")} are incomplete`,
    );
    this.name = "IncompleteAgreementRequirementsError";
    this.agreementNumber = agreementNumber;
    this.incompleteIds = incompleteIds;
  }
}
