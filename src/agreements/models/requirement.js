import Boom from "@hapi/boom";
import { isDeepStrictEqual } from "node:util";
import { refusal, requirementErrorCodes } from "./requirement-refusals.js";
import {
  changeEntry,
  copyActor,
  copyChange,
  optional,
} from "./requirement-change.js";

const {
  MANDATORY_REQUIREMENT_NOT_REMOVABLE,
  REQUIREMENT_ALREADY_REMOVED,
  REQUIREMENT_NOT_EDITABLE,
  REQUIREMENT_NOT_REMOVED,
  REQUIREMENT_REVISION_CONFLICT,
} = requirementErrorCodes;

const contentOf = ({ status, parameterValues }) => ({
  status,
  parameterValues,
});

const INCOMPLETE = { incomplete: true, text: null };

// An edit only ever saves complete wording, so wording missing before an edit
// means the requirement was incomplete; any other missing side has no wording.
const sideOf = ({ action }, text) => {
  if (typeof text === "string") {
    return { incomplete: false, text };
  }

  return action === "edited" ? INCOMPLETE : null;
};

const recordsValues = (entry) => entry.values !== undefined;

const PARTIAL_ACTIONS = new Set(["removed", "restored"]);

// Each required value the baseline leaves empty takes the value an edit first
// gave it, and an option so chosen has its own required values completed too.
const completedBaseline = (template, edits, baseline) => {
  const completed = template
    .missingKeys(baseline)
    .filter((key) => !Object.hasOwn(baseline, key))
    .flatMap((key) => {
      const first = edits.find(({ values }) =>
        Object.hasOwn(values.after, key),
      );
      return first ? [[key, first.values.after[key]]] : [];
    });

  return completed.length > 0
    ? completedBaseline(template, edits, {
        ...baseline,
        ...Object.fromEntries(completed),
      })
    : baseline;
};

// An agreement's clause, drawn from a template and tailored since. Every
// change answers a new Requirement, one revision on, with the change recorded
// in its history.
export class Requirement {
  constructor({
    id,
    revision,
    templateCode,
    templateConfigVersion,
    subjectRefs,
    origin,
    mandatory,
    allowMultiple,
    editable,
    included,
    status,
    parameterValues,
    lastModifiedBy,
    lastModifiedAt,
    changeHistory,
    splitFromId,
  }) {
    this.id = id;
    this.revision = revision;
    this.templateCode = templateCode;
    this.templateConfigVersion = templateConfigVersion;
    this.subjectRefs = subjectRefs;
    this.origin = origin;
    this.mandatory = mandatory;
    this.allowMultiple = allowMultiple;
    this.editable = editable;
    this.included = included;
    this.status = status;
    this.parameterValues = parameterValues;
    this.lastModifiedBy = lastModifiedBy;
    this.lastModifiedAt = lastModifiedAt;
    this.changeHistory = changeHistory;
    if (splitFromId !== undefined) {
      this.splitFromId = splitFromId;
    }
  }

  static fromDocument(document) {
    return new Requirement({
      id: document.id,
      revision: document.revision,
      templateCode: document.templateCode,
      templateConfigVersion: document.templateConfigVersion,
      subjectRefs: [...document.subjectRefs],
      origin: document.origin,
      mandatory: document.mandatory,
      allowMultiple: document.allowMultiple,
      editable: document.editable,
      included: document.included,
      status: document.status,
      parameterValues: structuredClone(document.parameterValues),
      lastModifiedBy: copyActor(document.lastModifiedBy),
      lastModifiedAt: document.lastModifiedAt,
      changeHistory: document.changeHistory.map(copyChange),
      splitFromId: document.splitFromId,
    });
  }

  // A requirement as first recorded from a template, with the values given as
  // worded; the caller decides whether problems are acceptable.
  static fromTemplate({
    template,
    configVersion,
    id,
    subjectRefs,
    origin,
    parameterValues,
  }) {
    return new Requirement({
      id,
      revision: 1,
      templateCode: template.code,
      templateConfigVersion: configVersion,
      subjectRefs,
      origin,
      mandatory: template.mandatory,
      allowMultiple: template.allowMultiple,
      editable: template.isEditable,
      included: true,
      ...contentOf(template.word(parameterValues)),
      lastModifiedBy: null,
      lastModifiedAt: null,
      changeHistory: [],
    });
  }

  toDocument() {
    return {
      id: this.id,
      revision: this.revision,
      templateCode: this.templateCode,
      templateConfigVersion: this.templateConfigVersion,
      subjectRefs: [...this.subjectRefs],
      origin: this.origin,
      mandatory: this.mandatory,
      allowMultiple: this.allowMultiple,
      editable: this.editable,
      included: this.included,
      status: this.status,
      parameterValues: structuredClone(this.parameterValues),
      lastModifiedBy: copyActor(this.lastModifiedBy),
      lastModifiedAt: this.lastModifiedAt,
      changeHistory: this.changeHistory.map(copyChange),
      ...optional("splitFromId", this.splitFromId),
    };
  }

  // An included requirement whose values are not all given and valid. The
  // applicant never sees an agreement with one.
  get isIncomplete() {
    return this.included && this.status !== "complete";
  }

  // The wording its values give under the template it was recorded from;
  // none while incomplete. A complete requirement always has wording.
  wordingWith(template) {
    if (this.status !== "complete") {
      return { text: null, components: null };
    }

    const { status, text, components } = template.render(this.parameterValues);
    if (status !== "complete") {
      throw Boom.badImplementation(
        `Requirement "${this.id}" is complete, but its values do not word`,
      );
    }

    return { text, components };
  }

  get #recordedValues() {
    return this.changeHistory.filter(recordsValues);
  }

  // The values it held at a revision. Only the changes that set values record
  // them, so before the first of those it held what that one started from.
  valuesAt(revision) {
    const recorded = this.#recordedValues;
    const last = recorded.findLast((entry) => entry.revision <= revision);

    return (
      last?.values.after ?? recorded[0]?.values.before ?? this.parameterValues
    );
  }

  // The values it was first recorded with, and for each required value the
  // options they choose leave empty, the value an edit first gave it. An
  // optional value left empty stays empty.
  #baselineValues(template) {
    const edits = this.changeHistory.filter(
      ({ action }) => action === "edited",
    );

    return completedBaseline(template, edits, this.valuesAt(0));
  }

  // How a requirement stands in the agreement. Tailored and added describe
  // what the agreement now says, so a removed requirement is neither. A
  // seeded one is tailored when it was carved out of another, or when its
  // values now differ from its baseline.
  standing(template) {
    return {
      incomplete: this.isIncomplete,
      tailored:
        this.included &&
        this.origin === "seeded" &&
        (this.carvedOutAs !== null ||
          !isDeepStrictEqual(
            this.parameterValues,
            this.#baselineValues(template),
          )),
      added: this.included && this.origin === "added",
      removed: !this.included,
    };
  }

  // The values the agreement holds for it: none once it is removed.
  get includedValues() {
    return this.included ? this.parameterValues : null;
  }

  get isAgreementWide() {
    return this.subjectRefs.length === 0;
  }

  // A requirement carved out of another was split off it, or is the part
  // removed from some of its subjects.
  get carvedOutAs() {
    if (this.splitFromId === undefined) {
      return null;
    }

    return this.changeHistory[0].action === "split" ? "split" : "removed";
  }

  // What an operator may do to it on its own; restoring depends on the
  // agreement's other requirements.
  get ownChanges() {
    const shared = this.subjectRefs.length >= 2;

    return {
      edit: this.included && this.editable,
      remove: this.included && !this.mandatory,
      removeSome: this.included && !this.mandatory && shared,
      split: this.included && this.editable && shared,
    };
  }

  // The values an edit begun at an earlier revision saves: those it changed
  // from that revision, and this revision's for the rest, so a change saved
  // in between is never undone. A select the edit changed, or changed a value
  // nested under, keeps the edit's option and nested values.
  mergeEdit(startedFrom, template, parameterValues) {
    const given = template.word(parameterValues).parameterValues;
    const keys = [
      ...new Set([
        ...Object.keys(given),
        ...Object.keys(startedFrom),
        ...Object.keys(this.parameterValues),
      ]),
    ];
    const changed = keys.filter(
      (key) => !isDeepStrictEqual(given[key], startedFrom[key]),
    );
    const selects = new Set(
      changed.map((key) => template.selectKeyOf(key) ?? key),
    );
    const untouched = keys.filter(
      (key) =>
        !changed.includes(key) &&
        !selects.has(key) &&
        !selects.has(template.selectKeyOf(key)),
    );

    return {
      ...Object.fromEntries(
        Object.entries(parameterValues).filter(
          ([key]) => !untouched.includes(key),
        ),
      ),
      ...Object.fromEntries(
        untouched
          .filter((key) => Object.hasOwn(this.parameterValues, key))
          .map((key) => [key, this.parameterValues[key]]),
      ),
    };
  }

  // Whether the worded values are complete and those it already holds.
  hasValues(worded) {
    return (
      worded.status === "complete" &&
      isDeepStrictEqual(contentOf(worded), contentOf(this))
    );
  }

  // Each change as it happened, with the wording either side.
  changeRecords(template) {
    const wordingOf = (values) => values && template.render(values).text;

    return this.changeHistory.map((entry) => {
      const { before, after } = this.#valuesEitherSide(entry);

      return {
        revision: entry.revision,
        action: entry.action,
        actor: entry.actor,
        timestamp: entry.timestamp,
        wording: {
          before: sideOf(entry, wordingOf(before)),
          after: sideOf(entry, wordingOf(after)),
        },
        partial:
          PARTIAL_ACTIONS.has(entry.action) && entry.subjectRefs !== undefined,
        concernedSubjectRefs: this.#concernedSubjectRefs(entry),
        ...optional("note", entry.note),
        ...optional("subjectRefs", entry.subjectRefs),
      };
    });
  }

  // A change that moved subjects concerned those, but a split concerned the
  // subjects its source kept; any other, the subjects the requirement covered
  // then, before later changes carved some out.
  #concernedSubjectRefs(entry) {
    const splitSource =
      entry.action === "split" && entry.splitRequirementId !== undefined;

    if (entry.subjectRefs !== undefined && !splitSource) {
      return entry.subjectRefs;
    }

    const carvedOutLater = this.changeHistory.filter(
      (later) =>
        later.revision > entry.revision &&
        later.splitRequirementId !== undefined,
    );

    return [
      ...this.subjectRefs,
      ...carvedOutLater.flatMap((later) => later.subjectRefs),
    ];
  }

  // The values a change went from and to. A split leaves its source's
  // values as they were, so it shows none; a removal shows what was removed,
  // a restore what came back.
  #valuesEitherSide(entry) {
    if (recordsValues(entry)) {
      return entry.values;
    }

    const held = this.valuesAt(entry.revision);
    const sides = {
      removed: { before: held, after: null },
      restored: { before: null, after: held },
    };

    return sides[entry.action] ?? { before: null, after: null };
  }

  assertRecordedFrom(template) {
    if (template.code !== this.templateCode) {
      throw Boom.badImplementation(
        `Requirement "${this.id}" was recorded from "${this.templateCode}", not "${template.code}"`,
      );
    }
  }

  // What saving the change again would make is given with the conflict, so
  // the operator can compare it with what now stands.
  assertRevision(revision, submitted) {
    if (this.revision !== revision) {
      throw refusal(
        Boom.preconditionFailed(
          `Requirement "${this.id}" has changed since revision ${revision}`,
        ),
        REQUIREMENT_REVISION_CONFLICT,
        submitted,
      );
    }
  }

  assertEditable() {
    if (!this.editable) {
      throw refusal(
        Boom.conflict(`Requirement "${this.id}" is fixed text`),
        REQUIREMENT_NOT_EDITABLE,
      );
    }
  }

  assertRemovable() {
    if (this.mandatory) {
      throw refusal(
        Boom.conflict(`Requirement "${this.id}" is mandatory`),
        MANDATORY_REQUIREMENT_NOT_REMOVABLE,
      );
    }
  }

  assertIncluded() {
    if (!this.included) {
      throw refusal(
        Boom.conflict(`Requirement "${this.id}" is removed; restore it first`),
        REQUIREMENT_ALREADY_REMOVED,
      );
    }
  }

  assertNotYetRemoved() {
    if (!this.included) {
      throw refusal(
        Boom.conflict(`Requirement "${this.id}" is already removed`),
        REQUIREMENT_ALREADY_REMOVED,
      );
    }
  }

  assertRemoved() {
    if (this.included) {
      throw refusal(
        Boom.conflict(`Requirement "${this.id}" is not removed`),
        REQUIREMENT_NOT_REMOVED,
      );
    }
  }

  // An added requirement's history starts with its addition.
  recordAddition({ actor, at, note }) {
    return new Requirement({
      ...this,
      lastModifiedBy: actor,
      lastModifiedAt: at,
      changeHistory: [
        changeEntry({
          revision: 1,
          action: "added",
          actor,
          at,
          values: { before: null, after: this.parameterValues },
          note,
        }),
      ],
    });
  }

  edit(worded, by) {
    return this.#revise({
      ...by,
      action: "edited",
      changes: contentOf(worded),
      withValues: true,
    });
  }

  remove(by) {
    return this.#revise({
      ...by,
      action: "removed",
      changes: { included: false },
    });
  }

  // A requirement carved out of another is restored for its own subjects.
  restore(by) {
    return this.#revise({
      ...by,
      action: "restored",
      changes: { included: true },
      details: this.splitFromId && { subjectRefs: this.subjectRefs },
    });
  }

  // The subjects split off go to a new requirement worded as given.
  splitOff(subjectRefs, worded, by) {
    return this.#carveOut(subjectRefs, {
      ...by,
      action: "split",
      content: { ...contentOf(worded), included: true },
    });
  }

  // The subjects removed go to a new, removed requirement, which can be
  // restored on its own.
  removeFrom(subjectRefs, by) {
    return this.#carveOut(subjectRefs, {
      ...by,
      action: "removed",
      content: { ...contentOf(this), included: false },
    });
  }

  #revise({ action, actor, at, note, changes, details, withValues = false }) {
    const next = new Requirement({ ...this, ...changes });
    const revision = this.revision + 1;

    return new Requirement({
      ...next,
      revision,
      lastModifiedBy: actor,
      lastModifiedAt: at,
      changeHistory: [
        ...this.changeHistory,
        changeEntry({
          revision,
          action,
          actor,
          at,
          values: withValues
            ? { before: this.parameterValues, after: next.parameterValues }
            : undefined,
          note,
          details,
        }),
      ],
    });
  }

  // The source keeps its values for the rest. Both histories name the
  // subjects moved, and a part split off records the values it takes.
  #carveOut(subjectRefs, { partId, action, content, actor, at, note }) {
    const moved = this.subjectRefs.filter((ref) => subjectRefs.includes(ref));
    const source = this.#revise({
      action,
      actor,
      at,
      note,
      changes: {
        subjectRefs: this.subjectRefs.filter(
          (ref) => !subjectRefs.includes(ref),
        ),
      },
      details: { subjectRefs: moved, splitRequirementId: partId },
    });
    const part = new Requirement({
      ...this,
      ...content,
      id: partId,
      revision: 1,
      subjectRefs: moved,
      splitFromId: this.id,
      lastModifiedBy: actor,
      lastModifiedAt: at,
      changeHistory: [
        changeEntry({
          revision: 1,
          action,
          actor,
          at,
          values: content.included
            ? {
                before: this.parameterValues,
                after: content.parameterValues,
              }
            : undefined,
          note,
          details: { subjectRefs: moved, splitFromId: this.id },
        }),
      ],
    });

    return { source, part };
  }
}
