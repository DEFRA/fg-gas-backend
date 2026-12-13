// Caseworking's Explore sources, as GAS defines them: what GAS plans, runs and
// shows of Caseworking's collections (docs/explore-query-contract.md). GAS's
// engine reads them through `engineSourceOf` (../descriptors.js); Caseworking
// knows none of this, only its allow list of the collections and index keys
// these read, so a collection or index added here is added there too, in its
// allow list and a migration. Checked-in data, validated by a unit test, never
// at start-up. A `stored` fact's known values are read by GAS from its first
// index line (load-explore-vocabulary.js). Frozen on its owner's entry in
// ../../use-cases/explore-owners.js.

// A path Explore shows but no index reads.
const shown = (path, type = "text") => ({ path, type, index: null });

// A path an index reads, as `index` names its part.
const indexed = (path, type, index, more = {}) => ({
  path,
  type,
  index,
  ...more,
});

// A fact a box filters by, named as its path.
const fact = (path) => indexed(path, "text", "fact", { name: path });

// A fact's values, each labelled as itself.
const asThemselves = (...values) =>
  values.map((value) => ({ value, label: value }));

const labelled = (pairs) =>
  Object.entries(pairs).map(([value, label]) => ({ value, label }));

const anyValue = { values: null, within: null };

const EVENT_STATUSES = labelled({
  PUBLISHED: "Queued",
  PROCESSING: "Processing",
  FAILED: "Failed",
  RESUBMITTED: "Resubmitted",
  COMPLETED: "Completed",
  DEAD_LETTER: "Dead letter",
  PURGED: "Purged",
});

const LAST_ERROR_NAME = "lastError.name";

// Caseworking's outbox and inbox: the same shape, their own event types, time
// type and links.
const eventBox = (box, { timeType, eventTypes, links }) => ({
  box,
  collection: box,
  time: { field: "publicationDate", type: timeType },
  lead: [],
  facts: {
    status: { values: EVENT_STATUSES, within: null },
    eventType: {
      values: asThemselves(...eventTypes, "Unrecognised"),
      within: null,
    },
    [LAST_ERROR_NAME]: anyValue,
    errorKey: anyValue,
  },
  refs: ["ref", "trace", "id"],
  links,
  indexes: [
    ["status"],
    ["eventType"],
    ["eventType", "status"],
    ["status", LAST_ERROR_NAME],
    ["status", "errorKey", "eventType"],
  ],
});

export const CW_SOURCES = [
  {
    name: "cases",
    label: "Cases, in Caseworking",
    size: "big",
    noun: { one: "case", many: "cases" },
    star: ["caseRef", "workflowCode", "currentStatus", "createdAt"],
    time: "createdAt",
    answersAt: "payload.answers",
    paths: [
      indexed("_id", "objectId", "id"),
      indexed("caseRef", "text", "ref", { name: "ref" }),
      fact("workflowCode"),
      fact("currentConfigVersion"),
      indexed("createdAt", "date", "time"),
      indexed("refs", "text", "refs"),
      indexed("payload.identifiers.sbi", "text", "ref", {
        name: "sbi",
        stable: true,
      }),
      shown("payload.identifiers.frn"),
      shown("payload.identifiers.crn"),
      shown("currentPhase"),
      shown("currentStage"),
      shown("currentStatus"),
      shown("assignedUserId"),
      shown("closed", "boolean"),
      shown("closedAt", "date"),
      shown("payload.submittedAt", "date"),
      shown("supplementaryData.agreements.agreementRef"),
      shown("supplementaryData.agreements.agreementStatus"),
      shown("phases.stages.taskGroups.tasks.code"),
      shown("phases.stages.taskGroups.tasks.value"),
      shown("phases.stages.taskGroups.tasks.completed", "boolean"),
    ],
    boxes: [
      {
        box: "cases",
        collection: "cases",
        time: { field: "createdAt", type: "date" },
        lead: [],
        facts: {
          workflowCode: { values: "stored", within: null },
          currentConfigVersion: { values: null, within: "workflowCode" },
        },
        refs: ["ref", "sbi"],
        links: [],
        indexes: [["workflowCode"], ["workflowCode", "currentConfigVersion"]],
      },
    ],
    open: {
      kind: "case",
      fields: { code: { path: "workflowCode" }, ref: { path: "caseRef" } },
    },
  },
  {
    name: "workflows",
    label: "Workflow versions, in Caseworking",
    size: "small",
    noun: { one: "workflow version", many: "workflow versions" },
    star: ["grantCode", "version", "status", "fetchStatus", "receivedAt"],
    time: "receivedAt",
    answersAt: null,
    paths: [
      shown("_id", "objectId"),
      fact("grantCode"),
      shown("version"),
      fact("status"),
      fact("fetchStatus"),
      indexed("receivedAt", "date", "time"),
      shown("definition.phases.code"),
      shown("definition.phases.stages.code"),
      shown("definition.phases.stages.name"),
      shown("definition.phases.stages.statuses.code"),
      shown("definition.phases.stages.taskGroups.tasks.code"),
      shown("definition.phases.stages.statuses.transitions.action.code"),
    ],
    boxes: [
      {
        box: "workflows",
        collection: "config_versions",
        time: { field: "receivedAt", type: "isoString" },
        lead: [],
        facts: {
          grantCode: { values: "stored", within: null },
          status: {
            values: labelled({ active: "Active", draft: "Draft" }),
            within: null,
          },
          fetchStatus: {
            values: labelled({
              fetched: "Stored",
              pending: "Not stored yet",
              transient_error: "Fetch error",
              permanent_error: "Failed",
            }),
            within: null,
          },
        },
        refs: [],
        links: [],
        indexes: [
          ["grantCode", "status", "fetchStatus"],
          ["status", "fetchStatus"],
        ],
      },
    ],
    attach: [
      {
        as: "definition",
        noun: "workflow definitions",
        collection: "workflows",
        on: [
          ["grantCode", "code"],
          ["version", "version"],
        ],
      },
    ],
    open: {
      kind: "workflow",
      fields: { code: { path: "grantCode" }, version: { path: "version" } },
    },
  },
  {
    name: "events",
    label: "Events, in Caseworking",
    size: "big",
    noun: { one: "event", many: "events" },
    star: ["publicationDate", "service", "box", "eventType", "status"],
    time: "publicationDate",
    answersAt: null,
    paths: [
      indexed("_id", "objectId", "id"),
      indexed("publicationDate", "date", "time"),
      indexed("service", "text", "box", {
        labels: labelled({
          GAS: "Grant Application Service",
          CW: "Caseworking",
        }),
      }),
      indexed("box", "text", "box", {
        labels: asThemselves("outbox", "inbox"),
      }),
      fact("eventType"),
      fact("status"),
      fact("errorKey"),
      fact(LAST_ERROR_NAME),
      indexed("refs", "text", "refs"),
      indexed("event.id", "text", "ref", { name: "id", stable: true }),
      shown("event.type"),
      shown("event.source"),
      shown("event.time", "date"),
      shown("event.data.clientRef"),
      shown("event.data.code"),
      shown("event.data.caseRef"),
      shown("event.data.workflowCode"),
      shown("event.data.agreementNumber"),
      shown("event.data.identifiers.sbi"),
      shown("event.data.newStatus"),
      shown("target"),
      shown("lastError.message"),
      shown("completionAttempts", "number"),
      shown("completionDate", "date"),
    ],
    boxes: [
      eventBox("outbox", {
        timeType: "date",
        eventTypes: ["Audit", "CaseStatusUpdated"],
        links: ["case"],
      }),
      eventBox("inbox", {
        timeType: "isoString",
        eventTypes: [
          "ConfigVersionUpdated",
          "CreateCase",
          "UpdateCaseStatus",
          "UpdateCaseSupplementaryData",
        ],
        links: ["case", "config"],
      }),
    ],
    added: { service: "service", box: "box" },
    open: {
      kind: "event",
      fields: {
        service: { box: "service" },
        box: { box: "box" },
        id: { path: "_id", text: true },
      },
    },
  },
];
