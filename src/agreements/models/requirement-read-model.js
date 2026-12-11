import { addedAgainOf, availableChanges } from "./agreement-requirements.js";

const NO_CHANGES = {
  edit: false,
  remove: false,
  removeSome: false,
  restore: false,
  split: false,
};

// A requirement as Agreements answers it to other modules, whatever else it
// comes to store, with what an operator may do to it given whether the
// agreement's requirements can change at all.
export const toRequirementReadModel = (
  requirement,
  { worded, template, requirements, requirementsEditable, subjectNoun },
) => ({
  id: requirement.id,
  revision: requirement.revision,
  referenceCode: worded.referenceCode,
  categoryCode: worded.categoryCode,
  categoryLabel: worded.categoryLabel,
  title: worded.title,
  subjectRefs: requirement.subjectRefs,
  splitFromId: requirement.splitFromId ?? null,
  carvedOutAs: requirement.carvedOutAs,
  editable: requirement.editable,
  included: requirement.included,
  standing: requirement.standing(template),
  addedAgain: addedAgainOf(requirement, requirements),
  parameterValues: requirement.parameterValues,
  text: worded.text,
  lastModifiedBy: requirement.lastModifiedBy,
  lastModifiedAt: requirement.lastModifiedAt,
  changeHistory: requirement.changeRecords(template),
  missingParameterCount: template.countMissing(requirement.parameterValues),
  subjectNoun,
  valueTexts: template.wordValues(requirement.parameterValues),
  changes: requirementsEditable
    ? availableChanges(requirement, requirements)
    : NO_CHANGES,
});

// Every category the agreement's worded requirements are in: the
// definition's, then those its requirements keep from a version that has since
// dropped them, in the order that version gave them.
export const categoriesFor = (categories, requirements) => {
  const current = categories.map(({ code, label, order }) => ({
    code,
    label,
    order,
  }));
  const known = new Set(current.map(({ code }) => code));
  const last = Math.max(0, ...current.map(({ order }) => order));
  const kept = new Map(
    requirements
      .filter(({ categoryCode }) => !known.has(categoryCode))
      .toSorted((a, b) => a.categoryOrder - b.categoryOrder)
      .map(({ categoryCode, categoryLabel }) => [categoryCode, categoryLabel]),
  );

  return [
    ...current,
    ...[...kept].map(([code, label], index) => ({
      code,
      label,
      order: last + index + 1,
    })),
  ];
};

const ordinalOf = ({ id }) => Number(id.slice(id.indexOf(":") + 1));

const byListOrder = (a, b) =>
  a.categoryOrder - b.categoryOrder ||
  a.order - b.order ||
  ordinalOf(a) - ordinalOf(b);

// Worded requirements in category order, then template order, then as
// numbered, except that a requirement split or removed out of another comes
// directly after it.
export const inListOrder = (requirements) => {
  const sorted = requirements.toSorted(byListOrder);
  const ids = new Set(sorted.map(({ id }) => id));
  const partsOf = (source) =>
    sorted.filter(({ splitFromId }) => splitFromId === source.id);
  const withParts = (requirement) => [
    requirement,
    ...partsOf(requirement).flatMap(withParts),
  ];

  return sorted
    .filter(({ splitFromId }) => !ids.has(splitFromId))
    .flatMap(withParts);
};
