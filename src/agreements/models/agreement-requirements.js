import Boom from "@hapi/boom";
import { parseSemver } from "../../common/semver.js";
import { agreementValueSchema } from "../schemas/agreement-value.schema.js";
import { nextRequirementOrdinal } from "./agreement-identity-sequence.js";
import {
  filterOverlapping,
  findOverlapping,
  overlappedSubjectRefs,
} from "./requirement-overlap.js";
import { notAddableReason } from "./requirement-addability.js";
import { assertForm, fieldError, valuesProblem } from "./requirement-form.js";
import { refusal, requirementErrorCodes } from "./requirement-refusals.js";

const {
  INVALID_REQUIREMENT_PARAMETERS,
  INVALID_REQUIREMENT_SUBJECTS,
  INVALID_REQUIREMENT_TEMPLATE,
  INVALID_SPLIT_SUBJECTS,
  REQUIREMENT_ALREADY_COVERED,
  REQUIREMENT_ALREADY_EXISTS,
  REQUIREMENT_TEMPLATE_NOT_ADDABLE,
} = requirementErrorCodes;

const replaceRequirement = (requirements, requirement) =>
  requirements.map((existing) =>
    existing.id === requirement.id ? requirement : existing,
  );

// Where the operator chose the subjects, the refusal is about that choice.
const assertNoOverlap = (requirements, candidate, subjectsChosen) => {
  const overlapping = findOverlapping(requirements, candidate);

  if (overlapping) {
    throw refusal(
      Boom.conflict(
        `Requirement "${overlapping.id}" already covers these subjects`,
      ),
      REQUIREMENT_ALREADY_EXISTS,
      subjectsChosen && fieldError("subjectRefs", "alreadyApplies"),
    );
  }
};

const VALUE_KEYS = Object.keys(agreementValueSchema.describe().keys);

// Requirements are checked against the agreement they belong to, so a
// requirement can never cover a subject the agreement does not have.
export const assertValidRequirements = (agreement) => {
  const values = Object.fromEntries(
    VALUE_KEYS.filter((key) => agreement[key] !== undefined).map((key) => [
      key,
      agreement[key],
    ]),
  );
  const { error } = agreementValueSchema.validate(values, {
    abortEarly: false,
    convert: false,
  });

  if (error) {
    throw Boom.badImplementation(
      `Agreement "${agreement.agreementNumber}" requirements are invalid: ${error.details.map(({ message }) => message).join(", ")}`,
    );
  }

  return agreement;
};

// A removed requirement is added again when another of its template now
// applies to its subjects, so it cannot come back: the first such
// requirement, and which of its subjects they cover; null otherwise.
export const addedAgainOf = (requirement, requirements) => {
  const overlapping = requirement.included
    ? []
    : filterOverlapping(requirements, requirement);

  return overlapping.length > 0
    ? {
        requirementId: overlapping[0].id,
        subjectRefs: overlappedSubjectRefs(overlapping, requirement),
      }
    : null;
};

// What an operator may do to a requirement, among the agreement's
// requirements, while they can change.
export const availableChanges = (requirement, requirements) => {
  const { edit, remove, removeSome, split } = requirement.ownChanges;

  return {
    edit,
    remove,
    removeSome,
    restore:
      !requirement.included && addedAgainOf(requirement, requirements) === null,
    split,
  };
};

const editRequirement = (
  agreement,
  {
    requirementId,
    revision,
    startedFrom,
    template,
    parameterValues,
    actor,
    at,
    note,
    reason,
  },
) => {
  const before = agreement.findRequirement(requirementId);
  before.assertRecordedFrom(template);
  const worded = template.word(
    startedFrom
      ? before.mergeEdit(startedFrom, template, parameterValues)
      : parameterValues,
  );
  const sameValues = before.hasValues(worded);

  // A requirement someone has removed is refused as removed, however stale
  // the change; merged values the latest revision already holds are no
  // conflict.
  before.assertIncluded();
  if (!sameValues) {
    before.assertRevision(revision, {
      mergedText: worded.text,
      mergedValues: worded.parameterValues,
    });
  }
  before.assertEditable();

  // Nor, without a note, are they a change, so no reason is asked for.
  const unchanged = sameValues && note === undefined;
  assertForm(
    valuesProblem(template, worded),
    unchanged ? null : reason.problem(note),
  );

  if (unchanged) {
    return {
      requirements: agreement.requirementList,
      before,
      after: before,
      unchanged: true,
    };
  }

  const after = before.edit(worded, { actor, at, note });

  return {
    requirements: replaceRequirement(agreement.requirementList, after),
    before,
    after,
  };
};

const removalSubjectsProblem = (requirement, subjectRefs) => {
  const proper =
    subjectRefs === undefined ||
    (subjectRefs.length > 0 &&
      new Set(subjectRefs).size === subjectRefs.length &&
      subjectRefs.every((ref) => requirement.subjectRefs.includes(ref)));

  return proper
    ? null
    : invalidSubjects(
        `Requirement "${requirement.id}" does not cover these subjects`,
        "chooseSubjectsToRemove",
      );
};

const nextRequirementId = (agreement) =>
  `requirement:${nextRequirementOrdinal(agreement)}`;

const carvedOut = (agreement, before, { source, part }) => ({
  requirements: [
    ...replaceRequirement(agreement.requirementList, source),
    part,
  ],
  before,
  after: source,
  split: part,
});

// Removing a requirement from some of its subjects moves them to a new,
// removed requirement, which can be restored on its own.
const removeRequirement = (
  agreement,
  { requirementId, revision, subjectRefs, actor, at, note, reason },
) => {
  const before = agreement.findRequirement(requirementId);

  // Already removed, by someone else or not, before any stale revision.
  before.assertNotYetRemoved();
  before.assertRevision(revision);
  before.assertRemovable();
  assertForm(removalSubjectsProblem(before, subjectRefs), reason.problem(note));

  if (
    subjectRefs === undefined ||
    before.subjectRefs.every((ref) => subjectRefs.includes(ref))
  ) {
    const after = before.remove({ actor, at, note });

    return {
      requirements: replaceRequirement(agreement.requirementList, after),
      before,
      after,
    };
  }

  return carvedOut(
    agreement,
    before,
    before.removeFrom(subjectRefs, {
      partId: nextRequirementId(agreement),
      actor,
      at,
      note,
    }),
  );
};

const restoreRequirement = (
  agreement,
  { requirementId, revision, actor, at, note, reason },
) => {
  const before = agreement.findRequirement(requirementId);

  // Already restored, by someone else or not, before any stale revision.
  before.assertRemoved();
  before.assertRevision(revision);
  assertForm(reason.problem(note));

  if (addedAgainOf(before, agreement.requirementList)) {
    throw refusal(
      Boom.conflict(
        `Requirement "${before.id}" is covered again by another requirement from its template`,
      ),
      REQUIREMENT_ALREADY_COVERED,
    );
  }

  const after = before.restore({ actor, at, note });

  return {
    requirements: replaceRequirement(agreement.requirementList, after),
    before,
    after,
  };
};

const invalidSubjects = (message, problem) =>
  refusal(
    Boom.badData(message),
    INVALID_REQUIREMENT_SUBJECTS,
    fieldError("subjectRefs", problem),
  );

const addSubjectsProblem = async (agreement, definition, template, refs) => {
  if (template.isAgreementWide) {
    return refs.length > 0
      ? invalidSubjects(
          `"${template.code}" covers the whole agreement`,
          "subjectsForAgreementWide",
        )
      : null;
  }

  const eligible = await definition.eligibleSubjects(template, agreement);
  const eligibleRefs = new Set(eligible.map(({ id }) => id));
  const proper =
    refs.length > 0 &&
    new Set(refs).size === refs.length &&
    refs.every((ref) => eligibleRefs.has(ref));

  return proper
    ? null
    : invalidSubjects(
        `"${template.code}" cannot cover these subjects`,
        "chooseSubjects",
      );
};

const findAddableTemplate = (definition, templateCode) => {
  const template = definition.findTemplate(templateCode);

  if (!template?.isAddable) {
    throw refusal(
      Boom.badData(`"${templateCode}" is not a requirement that can be added`),
      INVALID_REQUIREMENT_TEMPLATE,
    );
  }

  return template;
};

const assertStillAddable = async (agreement, definition, template) => {
  const reason = await notAddableReason(agreement, definition, template);

  if (reason) {
    throw refusal(
      Boom.conflict(`"${template.code}" can no longer be added`),
      REQUIREMENT_TEMPLATE_NOT_ADDABLE,
      reason,
    );
  }
};

// Requirements are added from the latest definition of the agreement's own
// grant and major version.
const assertDefinitionFor = (agreement, definition) => {
  if (
    definition.code !== agreement.code ||
    parseSemver(definition.configVersion)?.major !==
      parseSemver(agreement.configVersion)?.major
  ) {
    throw Boom.badImplementation(
      `Agreement "${agreement.agreementNumber}" (${agreement.code} ${agreement.configVersion}) cannot take requirements from ${definition.code} ${definition.configVersion}`,
    );
  }
};

const addRequirement = async (
  agreement,
  {
    definition,
    templateCode,
    subjectRefs,
    parameterValues,
    actor,
    at,
    note,
    reason,
  },
) => {
  assertDefinitionFor(agreement, definition);
  const template = findAddableTemplate(definition, templateCode);
  await assertStillAddable(agreement, definition, template);
  assertForm(
    await addSubjectsProblem(agreement, definition, template, subjectRefs),
    valuesProblem(template, template.word(parameterValues)),
    reason.problem(note),
  );

  const added = definition
    .newRequirement({
      template,
      id: nextRequirementId(agreement),
      subjectRefs,
      origin: "added",
      parameterValues,
    })
    .recordAddition({ actor, at, note });
  assertNoOverlap(agreement.requirementList, added, !template.isAgreementWide);

  return {
    requirements: [...agreement.requirementList, added],
    after: added,
  };
};

const splitSubjectsProblemOf = (source, subjectRefs) =>
  source.subjectRefs.every((ref) => subjectRefs.includes(ref))
    ? "keepSomeSubjects"
    : "chooseSubjectsToSplit";

const splitSubjectsProblem = (source, subjectRefs) => {
  const proper =
    subjectRefs.length > 0 &&
    subjectRefs.length < source.subjectRefs.length &&
    new Set(subjectRefs).size === subjectRefs.length &&
    subjectRefs.every((ref) => source.subjectRefs.includes(ref));

  return proper
    ? null
    : refusal(
        Boom.badData(
          "Split out some, but not all, of the requirement's subjects",
        ),
        INVALID_SPLIT_SUBJECTS,
        fieldError("subjectRefs", splitSubjectsProblemOf(source, subjectRefs)),
      );
};

// A split only tailors: the subjects split off take values of their own.
const splitValuesProblem = (template, worded, source) => {
  if (source.hasValues(worded)) {
    const [firstKey] = Object.keys(template.parameters);

    return refusal(
      Boom.badData("A split must change at least one value"),
      INVALID_REQUIREMENT_PARAMETERS,
      fieldError(firstKey, "unchangedValues"),
    );
  }

  return valuesProblem(template, worded);
};

const splitRequirement = (
  agreement,
  {
    requirementId,
    revision,
    subjectRefs,
    template,
    parameterValues,
    actor,
    at,
    note,
    reason,
  },
) => {
  const before = agreement.findRequirement(requirementId);
  before.assertRecordedFrom(template);
  before.assertIncluded();
  before.assertRevision(revision);
  before.assertEditable();

  const worded = template.word(parameterValues);
  assertForm(
    splitSubjectsProblem(before, subjectRefs),
    splitValuesProblem(template, worded, before),
    reason.problem(note),
  );

  return carvedOut(
    agreement,
    before,
    before.splitOff(subjectRefs, worded, {
      partId: nextRequirementId(agreement),
      actor,
      at,
      note,
    }),
  );
};

const operations = {
  edit: editRequirement,
  add: addRequirement,
  remove: removeRequirement,
  restore: restoreRequirement,
  split: splitRequirement,
};

// One requirement change, as the agreement applies it: the change's own rules
// first, then the requirements it leaves. The grant's latest definition says
// how the change asks for its reason.
export const changeRequirements = async (agreement, kind, command) =>
  operations[kind](agreement, {
    ...command,
    reason: command.definition.reasonFor(kind),
  });
