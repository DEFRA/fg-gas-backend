import { findOverlapping } from "./requirement-overlap.js";

// What a template would cover, for the overlap rule.
const coverage = (template, subjectRefs) => ({
  templateCode: template.code,
  allowMultiple: template.allowMultiple,
  subjectRefs,
});

const freeSubjectRefs = (requirements, template, eligible) =>
  eligible.filter(
    (ref) => !findOverlapping(requirements, coverage(template, [ref])),
  );

const isAgreementWideTaken = (requirements, template) =>
  findOverlapping(requirements, coverage(template, [])) !== undefined;

// Why a template cannot be added, as a refusal names it.
const ALREADY_INCLUDED = "already-included";
const NOT_APPLICABLE = "not-applicable";
const ALL_SUBJECTS_COVERED = "all-subjects-covered";

const agreementWideAddability = async (agreement, definition, template) => {
  if (isAgreementWideTaken(agreement.requirementList, template)) {
    return { reason: ALREADY_INCLUDED };
  }

  return (await definition.appliesToAgreement(template, agreement))
    ? { addable: [] }
    : { reason: NOT_APPLICABLE };
};

// The subjects a template may still be added for, none for an agreement-wide
// one; else why it cannot be, with what the grant calls the subjects it
// already covers when every one it applies to is taken.
const subjectsFor = async (agreement, definition, template) => {
  if (template.isAgreementWide) {
    return agreementWideAddability(agreement, definition, template);
  }

  const eligible = (await definition.eligibleSubjects(template, agreement)).map(
    ({ id }) => id,
  );

  if (eligible.length === 0) {
    return { reason: NOT_APPLICABLE };
  }

  const free = freeSubjectRefs(agreement.requirementList, template, eligible);

  return free.length > 0
    ? { addable: free }
    : {
        reason: ALL_SUBJECTS_COVERED,
        subjectNoun: definition.subjectNoun(agreement, eligible),
      };
};

// What a refusal to add a template says of it: its title, why, and for
// subjects all taken what the grant calls them.
const notAddableFacts = (template, { reason, subjectNoun = null }) => ({
  title: template.title,
  reason,
  subjectNoun,
});

const addabilityOf = async (agreement, definition) => {
  const candidates = definition.templates.filter(
    (template) => template.isAddable,
  );
  const subjects = await Promise.all(
    candidates.map((template) => subjectsFor(agreement, definition, template)),
  );

  return candidates.map((template, index) => ({
    template,
    ...subjects[index],
  }));
};

// The templates an operator may still add to this agreement, each with the
// subjects it may cover, and those they no longer may, each as a refusal
// would say. An agreement-wide template covers none.
export const findTemplateAddability = async (agreement, definition) => {
  const addability = await addabilityOf(agreement, definition);

  return {
    addable: addability
      .filter(({ addable }) => addable !== undefined)
      .map(({ template, addable }) => ({
        template,
        eligibleSubjectRefs: addable,
      })),
    notAddable: addability
      .filter(({ addable }) => addable === undefined)
      .map(({ template, ...refused }) => ({
        code: template.code,
        ...notAddableFacts(template, refused),
      })),
  };
};

// Why the template can no longer be added, as a refusal says it; null while
// it can.
export const notAddableReason = async (agreement, definition, template) => {
  const addability = await subjectsFor(agreement, definition, template);

  return addability.addable === undefined
    ? notAddableFacts(template, addability)
    : null;
};
