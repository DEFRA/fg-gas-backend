import { toSubjectPlaces } from "./requirement-subject-wording.js";

// Most important first: a requirement shows the first status that applies.
export const STATUS_ORDER = ["incomplete", "removed", "added", "tailored"];

export const statusOf = (statusTags) =>
  STATUS_ORDER.find((status) => statusTags.includes(status)) ?? "complete";

// Newest first; within one requirement, the later revision first.
export const newestFirst = (entries) =>
  entries.toSorted(
    (a, b) => b.timestamp.localeCompare(a.timestamp) || b.revision - a.revision,
  );

const sameSide = (a, b) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.incomplete === b.incomplete &&
    a.text === b.text);

// A remove or restore of some subjects names where it happened.
const placesOf = (entry, requirement, subjects) =>
  entry.partial
    ? toSubjectPlaces(
        {
          subjectRefs: entry.subjectRefs,
          subjectNoun: requirement.subjectNoun,
        },
        subjects,
      )
    : null;

export const toHistoryEntryView = (entry, requirement, subjects) => {
  const { before, after } = entry.wording;

  return {
    action: entry.action,
    actorName: entry.actor.name,
    at: entry.timestamp,
    subjectPlaces: placesOf(entry, requirement, subjects),
    wording: { changed: !sameSide(before, after), before, after },
    note: entry.note ?? null,
  };
};

// A requirement added or split off starts its history with its first wording.
const STARTS_WITH_WORDING = new Set(["added", "split"]);

const firstAlteringEdit = (history) =>
  history.findLast(
    (entry) =>
      entry.action === "edited" &&
      !sameSide(entry.wording.before, entry.wording.after),
  );

// The wording before an edit first changed it, when the history does not
// already show it: null while no edit has altered the wording, when it had no
// wording before then, or when it was added or split off.
export const originalTextOf = ({ changeHistory }) => {
  const history = newestFirst(changeHistory);
  if (STARTS_WITH_WORDING.has(history.at(-1)?.action)) {
    return null;
  }

  return firstAlteringEdit(history)?.wording.before?.text ?? null;
};

export const toHistoryView = (requirement, subjects) =>
  newestFirst(requirement.changeHistory).map((entry) =>
    toHistoryEntryView(entry, requirement, subjects),
  );

const latest = ({ changeHistory }, action) =>
  newestFirst(changeHistory).find((entry) => entry.action === action);

// Who removed a requirement that is out of the agreement, and when.
export const removalOf = (requirement) => {
  const removal = requirement.included
    ? undefined
    : latest(requirement, "removed");

  return removal
    ? { actorName: removal.actor.name, at: removal.timestamp }
    : null;
};

// The latest restore, and whether it brought back some subjects only.
export const latestRestoralOf = (requirement) => {
  const restoral = latest(requirement, "restored");

  return restoral
    ? {
        actorName: restoral.actor.name,
        at: restoral.timestamp,
        partial: restoral.partial,
      }
    : null;
};
