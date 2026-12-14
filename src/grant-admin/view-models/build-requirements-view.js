import {
  STATUS_ORDER,
  latestRestoralOf,
  newestFirst,
  originalTextOf,
  removalOf,
  statusOf,
  toHistoryEntryView,
  toHistoryView,
} from "./requirement-history-view.js";
import { toReasonView } from "./requirement-reason-view.js";
import {
  toAppliesTo,
  toShortSubject,
  toSubjectChoices,
  toSubjectLabels,
  toSubjectPlaces,
} from "./requirement-subject-wording.js";

const GATE_LIMIT = 5;

const CHANGES_PAGE_SIZE = 50;

const statusTagsOf = ({ standing }) =>
  STATUS_ORDER.filter((status) => standing[status]);

const isShown = (show, statusTags) =>
  show === "all" || statusTags.includes(show);

// `[reference] [title]`, or the title alone.
const nameOf = ({ referenceCode, title }) =>
  referenceCode ? `${referenceCode} ${title}` : title;

const isWritable = (mayChange, agreement) =>
  mayChange && Boolean(agreement?.requirementsEditable);

// Who changed a requirement last, and when.
const lastChangeOf = ({ lastModifiedBy, lastModifiedAt }) =>
  lastModifiedBy
    ? { actorName: lastModifiedBy.name, at: lastModifiedAt }
    : null;

const toAgreementView = (agreement) => ({
  agreementNumber: agreement.agreementNumber,
  state: agreement.state,
  requirementsEditable: agreement.requirementsEditable,
});

// Each requirement with its tags, worked out once for every part of the page.
const tagged = (requirements) =>
  requirements.map((requirement) => ({
    requirement,
    statusTags: statusTagsOf(requirement),
  }));

const toRow = ({ requirement, statusTags }, hint) => ({
  id: requirement.id,
  name: nameOf(requirement),
  hint,
  status: statusOf(statusTags),
});

const byCategory = (workspace, shown) =>
  workspace.categories
    .toSorted((a, b) => a.order - b.order)
    .map((category) => ({
      heading: category.label,
      rows: shown
        .filter(({ requirement }) => requirement.categoryCode === category.code)
        .map((entry) =>
          toRow(entry, toAppliesTo(entry.requirement, workspace.subjects)),
        ),
    }));

const subjectGroup = (heading, entries) => ({
  heading,
  rows: entries.map((entry) => toRow(entry, entry.requirement.categoryLabel)),
});

// A requirement covering several subjects is listed under each of them;
// agreement-wide ones come last.
const bySubject = (workspace, shown) => [
  ...workspace.subjects.map(({ ref, label }) =>
    subjectGroup(
      label,
      shown.filter(({ requirement }) => requirement.subjectRefs.includes(ref)),
    ),
  ),
  subjectGroup(
    "Whole agreement",
    shown.filter(({ requirement }) => requirement.subjectRefs.length === 0),
  ),
];

const groupsOf = (workspace, entries, view) => {
  const shown = entries.filter(({ statusTags }) =>
    isShown(view.show, statusTags),
  );
  const groups =
    view.grouping === "subject"
      ? bySubject(workspace, shown)
      : byCategory(workspace, shown);

  return groups.filter(({ rows }) => rows.length > 0);
};

const viewCountsOf = (entries) =>
  Object.fromEntries(
    ["all", ...STATUS_ORDER].map((show) => [
      show,
      entries.filter(({ statusTags }) => isShown(show, statusTags)).length,
    ]),
  );

// What stands between the agreement and its offer, while it can still change.
const gateOf = (workspace, entries) => {
  const incomplete = entries.filter(({ statusTags }) =>
    statusTags.includes("incomplete"),
  );

  return {
    incompleteCount: incomplete.length,
    items: incomplete.slice(0, GATE_LIMIT).map(({ requirement }) => ({
      id: requirement.id,
      name: nameOf(requirement),
      subjectsShort: toShortSubject(requirement, workspace.subjects),
      missingCount: requirement.missingParameterCount,
    })),
  };
};

// What a requirement split off another records that its source does not, as
// the wording gives each value, joined `; ` because a value may itself be a
// list; null for any other requirement.
const splitValuesOf = (requirement, requirements) => {
  if (requirement.carvedOutAs !== "split") {
    return null;
  }

  const source = requirements.find(({ id }) => id === requirement.splitFromId);
  const differing = requirement.valueTexts.filter(
    ({ key, text }) =>
      !source.valueTexts.some(
        (sourceValue) => sourceValue.key === key && sourceValue.text === text,
      ),
  );

  return differing.length > 0
    ? differing.map(({ text }) => text).join("; ")
    : null;
};

// The requirement a removed one has been added again as, and where.
const addedAgainOf = ({ addedAgain, subjectNoun }, subjects) =>
  addedAgain
    ? {
        requirementId: addedAgain.requirementId,
        subjectPlaces: toSubjectPlaces(
          { subjectRefs: addedAgain.subjectRefs, subjectNoun },
          subjects,
        ),
      }
    : null;

// What a banner about any one requirement needs to say what happened to it.
const toBannerInputs = (requirement, { subjects, requirements }) => ({
  id: requirement.id,
  title: requirement.title,
  text: requirement.text,
  subjectCount: requirement.subjectRefs.length,
  subjectsShort: toShortSubject(requirement, subjects),
  subjectPlaces: toSubjectPlaces(requirement, subjects),
  lastChange: lastChangeOf(requirement),
  removal: removalOf(requirement),
  latestRestoral: latestRestoralOf(requirement),
  addedAgain: addedAgainOf(requirement, subjects),
  splitValues: splitValuesOf(requirement, requirements),
});

const NO_AGREEMENT = {
  viewCounts: viewCountsOf([]),
  groups: [],
  gate: null,
  changeCount: 0,
  requirements: [],
};

const agreementParts = (workspace, view) => {
  const entries = tagged(workspace.requirements);

  return {
    viewCounts: viewCountsOf(entries),
    groups: groupsOf(workspace, entries, view),
    gate: workspace.agreement.requirementsEditable
      ? gateOf(workspace, entries)
      : null,
    changeCount: workspace.requirements.reduce(
      (total, { changeHistory }) => total + changeHistory.length,
      0,
    ),
    requirements: workspace.requirements.map((requirement) =>
      toBannerInputs(requirement, workspace),
    ),
  };
};

// The overview as one view shows it: its rows, grouped and in order.
export const buildRequirementsView = (
  { banner, access, mayChange, availableTabs, workspace },
  view,
) => {
  const writable = isWritable(mayChange, workspace.agreement);

  return {
    banner,
    access,
    availableTabs,
    agreement: workspace.agreement && toAgreementView(workspace.agreement),
    canAdd: writable && workspace.addableTemplates.length > 0,
    subjectNoun: workspace.subjectNoun,
    ...(workspace.agreement ? agreementParts(workspace, view) : NO_AGREEMENT),
  };
};

// Agreements says what may change; Grants says whether the operator may.
const toRequirementView = (requirement, subjects, writable) => {
  return {
    id: requirement.id,
    revision: requirement.revision,
    referenceCode: requirement.referenceCode,
    categoryLabel: requirement.categoryLabel,
    title: requirement.title,
    name: nameOf(requirement),
    status: statusOf(statusTagsOf(requirement)),
    editable: requirement.editable,
    parameterValues: requirement.parameterValues,
    text: requirement.text,
    originalText: originalTextOf(requirement),
    missingParameterKeys: requirement.missingParameterKeys,
    appliesTo: toAppliesTo(requirement, subjects),
    subjectNoun: requirement.subjectNoun,
    subjectChoices: toSubjectChoices(requirement, subjects),
    lastChange: lastChangeOf(requirement),
    removal: removalOf(requirement),
    history: toHistoryView(requirement, subjects),
    canEdit: writable && requirement.changes.edit,
    canRemove: writable && requirement.changes.remove,
    canRemoveSome: writable && requirement.changes.removeSome,
    canRestore: writable && requirement.changes.restore,
    addedAgain: writable ? addedAgainOf(requirement, subjects) : null,
    canSplit: writable && requirement.changes.split,
  };
};

export const buildRequirementView = ({
  banner,
  access,
  mayChange,
  availableTabs,
  detail,
}) => ({
  banner,
  access,
  availableTabs,
  editable: isWritable(mayChange, detail.agreement),
  requirement: toRequirementView(
    detail.requirement,
    detail.subjects,
    isWritable(mayChange, detail.agreement),
  ),
  templateDefinition: {
    parameters: detail.templateDefinition.parameters,
    components: detail.templateDefinition.components,
  },
  reasons: {
    edit: toReasonView(detail.reasonComments.edit),
    split: toReasonView(detail.reasonComments.split),
    remove: toReasonView(detail.reasonComments.remove),
    restore: toReasonView(detail.reasonComments.restore),
  },
});

const inSubjectOrder = (subjectRefs, subjects) =>
  subjects.map(({ ref }) => ref).filter((ref) => subjectRefs.includes(ref));

// Each card names the subjects its change concerned.
const changesOf = ({ requirements, subjects }) =>
  newestFirst(
    requirements.flatMap((requirement) =>
      requirement.changeHistory.map((entry) => ({
        timestamp: entry.timestamp,
        revision: entry.revision,
        requirement,
        entry,
      })),
    ),
  ).map(({ requirement, entry }) => ({
    requirementId: requirement.id,
    name: nameOf(requirement),
    appliesTo: toAppliesTo(
      {
        subjectRefs: inSubjectOrder(entry.concernedSubjectRefs, subjects),
        subjectNoun: requirement.subjectNoun,
      },
      subjects,
    ),
    entry: toHistoryEntryView(entry, requirement, subjects),
  }));

// One page of every change to the agreement's requirements, newest first;
// null past the last page.
export const buildRequirementChangesView = (
  { banner, access, availableTabs, workspace },
  page,
) => {
  const changes = changesOf(workspace);
  const pageCount = Math.max(1, Math.ceil(changes.length / CHANGES_PAGE_SIZE));

  if (page > pageCount) {
    return null;
  }

  return {
    banner,
    access,
    availableTabs,
    count: changes.length,
    page,
    pageCount,
    changes: changes.slice(
      (page - 1) * CHANGES_PAGE_SIZE,
      page * CHANGES_PAGE_SIZE,
    ),
  };
};

const toTemplateChoice = (template) => ({
  code: template.code,
  name: nameOf(template),
  hint: template.description,
});

// Which requirement to add; with only one to add there is nothing to choose.
export const buildAddRequirementChoiceView = ({
  banner,
  access,
  mayChange,
  availableTabs,
  workspace,
}) => ({
  banner,
  access,
  availableTabs,
  editable: isWritable(mayChange, workspace.agreement),
  templates: workspace.addableTemplates.map(toTemplateChoice),
  skipChoice: workspace.addableTemplates.length === 1,
});

// The form for adding one template; null when it cannot be added.
export const buildAddRequirementView = (
  { banner, access, mayChange, availableTabs, workspace },
  templateCode,
) => {
  const template = workspace.addableTemplates.find(
    ({ code }) => code === templateCode,
  );

  if (!template) {
    return null;
  }

  return {
    banner,
    access,
    availableTabs,
    editable: isWritable(mayChange, workspace.agreement),
    offersChoice: workspace.addableTemplates.length > 1,
    template: {
      title: template.title,
      scopeLevel: template.scopeLevel,
      subjectNoun: template.subjectNoun,
      subjectChoices: toSubjectLabels(
        template.eligibleSubjectRefs,
        workspace.subjects,
      ),
      text: template.text,
    },
    templateDefinition: {
      parameters: template.parameters,
      components: template.components,
    },
    reason: toReasonView(workspace.reasonComments.add),
  };
};

// What Grant Ops needs after a change: where to go next.
export const buildRequirementChangeView = (change) => ({
  requirementId: change.requirementId,
  ...(change.changed !== undefined && { changed: change.changed }),
  ...(change.removedRequirementId && {
    removedRequirementId: change.removedRequirementId,
  }),
  ...(change.splitRequirementId && {
    splitRequirementId: change.splitRequirementId,
  }),
});
