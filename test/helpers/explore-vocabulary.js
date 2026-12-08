// A vocabulary as GAS builds it, small enough to read: the language tests
// and the corpus read queries against it.
const known = (path, type, extra = {}) => ({
  path,
  type,
  index: null,
  closed: false,
  within: null,
  ...extra,
});

const SERVICES = { gas: "GAS", cw: "CW" };

// A source by its qualified name: `local` is the one its service knows.
// The paths both services' events suggest.
const eventPaths = () => [
  known("_id", "objectId", { index: "id" }),
  known("eventType", "text", { index: "fact", closed: true }),
  known("status", "text", { index: "fact", closed: true }),
  known("service", "text", { index: "box", closed: true }),
  known("box", "text", { index: "box", closed: true }),
  known("refs", "text", { index: "refs", scans: 1 }),
  known("publicationDate", "date", { index: "time", stored: "date" }),
  known("lastError.message", "text"),
  known("errorKey", "text"),
];

const events = (name) =>
  source(name, "big", {
    time: "publicationDate",
    star: ["publicationDate", "eventType", "status"],
    paths: eventPaths(),
  });

const source = (name, size, { paths, star, time, ...rest }) => {
  const [namespace, local] = name.split(".");

  return {
    name,
    local,
    label: local,
    service: SERVICES[namespace],
    size,
    noun: { one: local.slice(0, -1), many: local },
    star,
    time,
    answersAt: null,
    paths: new Map(paths.map((entry) => [entry.path, entry])),
    ...rest,
  };
};

export const exploreVocabulary = () => ({
  sources: new Map([
    [
      "gas.applications",
      source("gas.applications", "big", {
        answersAt: "phases.answers",
        time: "createdAt",
        star: ["clientRef", "code", "currentStatus", "createdAt"],
        paths: [
          known("_id", "objectId", { index: "id" }),
          known("clientRef", "text", { index: "ref", scans: 1 }),
          known("identifiers.sbi", "text", { index: "ref", scans: 1 }),
          known("refs", "text", { index: "refs", scans: 1 }),
          known("code", "text", { index: "fact" }),
          known("currentConfigVersion", "text", {
            index: "fact",
            within: "code",
          }),
          known("currentStatus", "text"),
          known("createdAt", "date", { index: "time", stored: "isoString" }),
          known("phases.answers.applicant.business.name", "text"),
          known("phases.answers.parcels.parcelId", "text"),
          known("phases.answers.parcels.areaHa", "number"),
          known("phases.answers.agentDeclaration", "boolean"),
        ],
      }),
    ],
    [
      "cw.cases",
      source("cw.cases", "big", {
        answersAt: "payload.answers",
        time: "createdAt",
        star: ["caseRef", "workflowCode", "currentStatus", "createdAt"],
        paths: [
          known("_id", "objectId", { index: "id" }),
          known("caseRef", "text", { index: "ref", scans: 1 }),
          known("workflowCode", "text", { index: "fact" }),
          known("currentStatus", "text"),
          known("createdAt", "date", { index: "time", stored: "date" }),
          known("payload.answers.applicant.business.name", "text"),
        ],
      }),
    ],
    ["gas.events", events("gas.events")],
    [
      "gas.agreements",
      source("gas.agreements", "small", {
        time: "createdAt",
        star: ["agreementNumber", "state", "totalAmountPence"],
        paths: [
          known("_id", "text"),
          known("agreementNumber", "text"),
          known("state", "text"),
          known("totalAmountPence", "number"),
        ],
      }),
    ],
    [
      "gas.payments",
      source("gas.payments", "small", {
        time: "createdAt",
        star: ["sbi", "payments.status", "totalAmountPence"],
        paths: [
          known("sbi", "text"),
          known("payments.status", "text"),
          known("totalAmountPence", "number"),
        ],
      }),
    ],
    ["cw.events", events("cw.events")],
  ]),
  unavailable: new Map([
    ["gas.grants", new Error("not in this vocabulary")],
    ["cw.workflows", new Error("not in this vocabulary")],
  ]),
  names: [
    "gas.applications",
    "gas.grants",
    "gas.events",
    "gas.agreements",
    "gas.payments",
    "cw.cases",
    "cw.workflows",
    "cw.events",
  ],
  failures: new Map(),
});
