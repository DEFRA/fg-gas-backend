import { MongoClient } from "mongodb";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { holdCwRoles, resetCwStub, setCwStub } from "../helpers/cw-stub.js";
import {
  OPERATOR,
  OPERATOR_ID,
  REQUIRED_ROLES,
  createDraftAgreement,
  insertRequirementsApplication,
  refusalOf,
  requirementPath,
  requirementsDefinition,
  requirementsPath,
  seedRequirementsGrant,
} from "../helpers/requirements.js";
import { wreck } from "../helpers/wreck.js";

const CODE_PREFIX = "req-admin-";

let client;
let db;
let agreements;
let outbox;
let code;
let clientRef;

beforeAll(async () => {
  client = await MongoClient.connect(env.MONGO_URI);
  db = client.db();
  agreements = db.collection("agreements__agreements");
  outbox = db.collection("outbox");
});

const clearAgreements = () =>
  Promise.all([
    agreements.deleteMany({ code: { $regex: `^${CODE_PREFIX}` } }),
    db
      .collection("agreements__versions")
      .deleteMany({ "snapshot.code": { $regex: `^${CODE_PREFIX}` } }),
  ]);

afterAll(async () => {
  await clearAgreements();
  await client?.close();
});

// Requirements definitions are cached per grant version inside GAS, so every
// test publishes its own grant.
beforeEach(async () => {
  await resetCwStub();
  code = `${CODE_PREFIX}${randomUUID().slice(0, 8)}`;
  clientRef = `app-${randomUUID().slice(0, 8)}`;
});

const seed = async ({ requiredRoles, requirements, agreement = true } = {}) => {
  await seedRequirementsGrant(db, code, { requiredRoles, requirements });
  await insertRequirementsApplication(db, { code, clientRef });

  return agreement ? createDraftAgreement({ code, clientRef }) : null;
};

const getWorkspace = () =>
  wreck.get(`${requirementsPath(code, clientRef)}/views/category/all`, {
    headers: OPERATOR,
  });

const getAddChoice = () =>
  wreck.get(`${requirementsPath(code, clientRef)}/add`, { headers: OPERATOR });

const getAddForm = (templateCode) =>
  wreck.get(`${requirementsPath(code, clientRef)}/add/${templateCode}`, {
    headers: OPERATOR,
  });

const getRequirement = (id) =>
  wreck.get(requirementPath(code, clientRef, id), { headers: OPERATOR });

const edit = (id, payload) =>
  wreck.put(requirementPath(code, clientRef, id), {
    headers: OPERATOR,
    payload,
  });

const add = (payload) =>
  wreck.post(requirementsPath(code, clientRef), {
    headers: OPERATOR,
    payload,
  });

const change = (id, verb, payload) =>
  wreck.post(requirementPath(code, clientRef, id, `/${verb}`), {
    headers: OPERATOR,
    payload,
  });

const requirementNow = async (id) =>
  (await getRequirement(id)).payload.requirement;

const storedRequirement = async (id) =>
  (await agreements.findOne({ code })).requirements.find(
    (requirement) => requirement.id === id,
  );

const auditRows = (action) =>
  outbox
    .find({
      target: env.GAS__SNS__AUDIT_TOPIC_ARN,
      "event.audit.entities.action": action,
      "event.audit.details.code": code,
    })
    .toArray();

const operator = { id: OPERATOR_ID, name: "Sam Assessor" };

describe("GET /grant-admin/grants/{code}/applications/{clientRef}/requirements/views/category/all", () => {
  it("answers an empty workspace before the agreement is drafted", async () => {
    await seed({ agreement: false });

    const { payload } = await getWorkspace();

    expect(payload).toEqual({
      banner: {
        title: { text: "Larkfield Farm Ltd", type: "string" },
        summary: expect.objectContaining({
          applicationId: {
            label: "Application ID",
            text: clientRef,
            type: "string",
          },
          sbi: { label: "SBI", text: "300000001", type: "string" },
        }),
      },
      access: "full",
      availableTabs: ["requirements"],
      agreement: null,
      canAdd: false,
      subjectNoun: null,
      viewCounts: { all: 0, incomplete: 0, tailored: 0, added: 0, removed: 0 },
      groups: [],
      gate: null,
      changeCount: 0,
      requirements: [],
    });
  });

  it("answers the draft agreement's seeded requirements, what may be added, and audits the read", async () => {
    const { agreementNumber } = await seed();

    const { payload } = await getWorkspace();

    expect(payload.agreement).toEqual({
      agreementNumber,
      state: "draft",
      requirementsEditable: true,
    });
    expect(payload).toMatchObject({ canAdd: true, subjectNoun: null });
    expect(payload.viewCounts).toEqual({
      all: 10,
      incomplete: 3,
      tailored: 0,
      added: 0,
      removed: 0,
    });
    const rows = payload.groups.flatMap((group) => group.rows);
    expect(rows.map(({ id }) => id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `requirement:${index + 1}`),
    );
    expect(Object.keys(rows[0])).toEqual(["id", "name", "hint", "status"]);
    expect(rows[3]).toEqual({
      id: "requirement:4",
      name: expect.stringContaining("A1 "),
      hint: "MAINTAIN Hedge laying, sites Hedge laying and Ditch clearing",
      status: "complete",
    });
    expect(rows[7]).toMatchObject({
      id: "requirement:8",
      status: "incomplete",
    });
    expect(payload.gate).toMatchObject({ incompleteCount: 3 });
    expect(payload.gate.items).toHaveLength(3);
    expect(
      payload.gate.items.find(({ id }) => id === "requirement:8"),
    ).toMatchObject({ missingCount: 1 });
    expect(payload.changeCount).toBe(0);
    expect(payload.requirements.map(({ id }) => id)).toHaveLength(10);
    const [row] = await auditRows("VIEW_AGREEMENT_REQUIREMENTS");
    expect(row.event.security.pmccode).toBe("0706");
    expect(row.event.audit).toMatchObject({
      status: "success",
      entities: [{ entityid: agreementNumber }],
      details: { clientRef, agreementNumber },
    });
  });

  it("answers 404 REQUIREMENTS_NOT_CONFIGURED for a grant version that publishes no requirements", async () => {
    await seed({ requirements: null, agreement: false });

    const { statusCode, body } = await refusalOf(getWorkspace());

    expect(statusCode).toBe(404);
    expect(body.errorCode).toBe("REQUIREMENTS_NOT_CONFIGURED");
  });
});

describe("GET /grant-admin/grants/{code}/applications/{clientRef}/requirements/add", () => {
  it("offers each template that can be added, by name", async () => {
    await seed();

    const { payload } = await getAddChoice();

    expect(payload).toMatchObject({
      access: "full",
      editable: true,
      skipChoice: false,
      templates: [
        {
          code: "ACT_SUPERVISION",
          name: "Supervise training sessions",
          hint: null,
        },
        { code: "SPECIAL_CONDITION", name: "Special condition", hint: null },
      ],
    });
  });

  it("answers the form for one template, with what it may apply to and its wording from its default values, and none for a template that cannot be added", async () => {
    await seed();

    const { payload } = await getAddForm("SPECIAL_CONDITION");
    const supervision = await getAddForm("ACT_SUPERVISION");
    const seeded = await refusalOf(getAddForm("GEN_RECORD_KEEPING"));

    expect(payload).toMatchObject({
      editable: true,
      offersChoice: true,
      template: {
        title: "Special condition",
        scopeLevel: "agreement",
        subjectChoices: [],
        text: null,
      },
    });
    expect(payload.templateDefinition.components).toEqual([
      { component: "heading", level: 5, text: "{{conditionHeading}}" },
      { component: "paragraph", text: "{{conditionText}}" },
    ]);
    expect(supervision.payload.template).toMatchObject({
      subjectChoices: [
        { ref: "action:3", text: "TRAIN — Hedge skills course (action:3)" },
      ],
      text: "A qualified supervisor must attend at least 50% of sessions.",
    });
    expect(seeded.statusCode).toBe(404);
    expect(seeded.body.errorCode).toBe("REQUIREMENT_TEMPLATE_NOT_ADDABLE");
  });
});

describe("GET /grant-admin/grants/{code}/applications/{clientRef}/requirements/{requirementId}", () => {
  it("answers the requirement beside the template it was recorded from", async () => {
    await seed();

    const { payload } = await getRequirement("requirement:4");

    expect(payload).toMatchObject({
      access: "full",
      editable: true,
      requirement: {
        id: "requirement:4",
        revision: 1,
        referenceCode: "A1",
        parameterValues: { evidenceTypes: ["PHOTOS", "INVOICES"] },
        canSplit: true,
      },
      templateDefinition: {
        parameters: {
          evidenceTypes: expect.objectContaining({
            type: "multiselect",
            required: true,
          }),
        },
      },
    });
    expect(payload.requirement).toMatchObject({
      name: "A1 Deliver each activity to the agreed standard",
      status: "complete",
      missingParameterKeys: [],
      subjectNoun: { one: "site", other: "sites" },
      subjectChoices: [
        { ref: "action:1", text: "Site Hedge laying" },
        { ref: "action:2", text: "Site Ditch clearing" },
      ],
      canRemoveSome: false,
      removal: null,
      history: [],
    });
    expect(Object.keys(payload.templateDefinition)).toEqual([
      "parameters",
      "components",
    ]);
    const optional = { label: "Reason for change (optional)", hint: null };
    expect(payload.reasons).toEqual({
      edit: optional,
      split: optional,
      remove: optional,
      restore: optional,
    });
  });
});

describe("GET /grant-admin/grants/{code}/applications/{clientRef}/requirements/views/{grouping}/{show}", () => {
  const getView = (path) =>
    wreck.get(`${requirementsPath(code, clientRef)}/views/${path}`, {
      headers: OPERATOR,
    });

  it("answers the rows one view shows, under each subject they cover", async () => {
    await seed();

    const { payload } = await getView("subject/incomplete");

    expect(payload.viewCounts.incomplete).toBe(3);
    expect(
      payload.groups.flatMap(({ rows }) => rows).map(({ status }) => status),
    ).toEqual(expect.arrayContaining(["incomplete"]));
    expect(
      payload.groups.every(({ rows }) =>
        rows.every(({ status }) => status === "incomplete"),
      ),
    ).toBe(true);
  });
});

describe("GET /grant-admin/grants/{code}/applications/{clientRef}/requirements/changes/{page}", () => {
  const getChanges = (page) =>
    wreck.get(`${requirementsPath(code, clientRef)}/changes/${page}`, {
      headers: OPERATOR,
    });

  it("lists every change newest first, and no page past the last", async () => {
    await seed();
    await edit("requirement:2", {
      revision: 1,
      parameterValues: { reportDueDate: { day: 30, month: 4 } },
    });
    await change("requirement:7", "remove", { revision: 1 });

    const { payload } = await getChanges(1);
    const past = await refusalOf(getChanges(2));

    expect(payload).toMatchObject({ count: 2, page: 1, pageCount: 1 });
    expect(
      payload.changes.map(({ requirementId, entry }) => [
        requirementId,
        entry.action,
      ]),
    ).toEqual([
      ["requirement:7", "removed"],
      ["requirement:2", "edited"],
    ]);
    expect(past.statusCode).toBe(404);
    expect(past.body.errorCode).toBe("REQUIREMENT_CHANGES_PAGE_NOT_FOUND");
  });
});

describe("changing requirements", () => {
  it("edits a requirement's values, recording who and why", async () => {
    const { agreementNumber } = await seed();

    const { payload, res } = await edit("requirement:2", {
      revision: 1,
      parameterValues: {
        reportDueDate: { day: 30, month: 4 },
        reportRecipient: "  the county office ",
      },
      note: "  Agreed on the site visit. ",
    });

    expect(res.statusCode).toBe(200);
    expect(payload).toEqual({ requirementId: "requirement:2", changed: true });
    const requirement = await requirementNow("requirement:2");
    expect(requirement).toMatchObject({
      id: "requirement:2",
      revision: 2,
      status: "tailored",
      missingParameterKeys: [],
      parameterValues: {
        reportDueDate: { day: 30, month: 4 },
        reportRecipient: "the county office",
      },
      text: "You must send a progress report by 30 April each year to the county office.",
      originalText: "You must send a progress report by 31 March each year.",
      lastChange: { actorName: "Sam Assessor", at: expect.any(String) },
      history: [
        {
          action: "edited",
          actorName: "Sam Assessor",
          at: expect.any(String),
          subjectPlaces: null,
          wording: {
            changed: true,
            before: {
              incomplete: false,
              text: "You must send a progress report by 31 March each year.",
            },
            after: {
              incomplete: false,
              text: "You must send a progress report by 30 April each year to the county office.",
            },
          },
          note: "Agreed on the site visit.",
        },
      ],
    });
    const stored = await agreements.findOne({ agreementNumber });
    expect(stored.version).toBe(2);
    expect(stored.requirements[1]).toMatchObject({
      revision: 2,
      parameterValues: requirement.parameterValues,
      changeHistory: [
        {
          action: "edited",
          values: {
            before: { reportDueDate: { day: 31, month: 3 } },
            after: requirement.parameterValues,
          },
        },
      ],
    });
    expect(stored.requirements[1]).not.toHaveProperty("text");
  });

  it("records nothing for a save whose values store as they already are, and no note", async () => {
    const { agreementNumber } = await seed();
    const parameterValues = {
      reportDueDate: { day: 30, month: 4 },
      reportRecipient: "the county office",
    };
    await edit("requirement:2", { revision: 1, parameterValues });

    const { payload, res } = await edit("requirement:2", {
      revision: 2,
      parameterValues: {
        ...parameterValues,
        reportRecipient: " the county office  ",
      },
    });

    expect(res.statusCode).toBe(200);
    expect(payload).toEqual({ requirementId: "requirement:2", changed: false });
    expect((await requirementNow("requirement:2")).history).toHaveLength(1);
    const stored = await agreements.findOne({ agreementNumber });
    expect(stored.version).toBe(2);
    const audits = await auditRows("EDIT_AGREEMENT_REQUIREMENT");
    expect(audits.map(({ event }) => event.audit.details.changed)).toEqual([
      true,
      false,
    ]);
  });

  it("adds a requirement for one activity", async () => {
    await seed();

    const { payload, res } = await add({
      templateCode: "ACT_SUPERVISION",
      subjectRefs: ["action:3"],
      parameterValues: {
        supervisedPercent: 75,
        supervisorQualification: "a level 3 award",
      },
    });

    expect(res.statusCode).toBe(201);
    expect(payload).toEqual({ requirementId: "requirement:11" });
    expect((await storedRequirement("requirement:11")).subjectRefs).toEqual([
      "action:3",
    ]);
    expect(await requirementNow("requirement:11")).toMatchObject({
      status: "added",
      text: "A qualified supervisor must attend at least 75% of sessions (qualification: a level 3 award).",
    });
    const { payload: workspace } = await getWorkspace();
    expect(workspace.viewCounts.added).toBe(1);
    expect(workspace.requirements.map(({ id }) => id).slice(5, 9)).toEqual([
      "requirement:6",
      "requirement:7",
      "requirement:11",
      "requirement:8",
    ]);
    const { payload: choice } = await getAddChoice();
    expect(choice.templates.map(({ code: c }) => c)).toEqual([
      "SPECIAL_CONDITION",
    ]);
    expect(choice.skipChoice).toBe(true);
  });

  it("removes an optional requirement and restores it", async () => {
    await seed();

    const removed = await change("requirement:7", "remove", {
      revision: 1,
      note: "No access to the site.",
    });
    const whileRemoved = await requirementNow("requirement:7");
    const restored = await change("requirement:7", "restore", { revision: 2 });

    expect(removed.payload).toEqual({ requirementId: "requirement:7" });
    expect(whileRemoved).toMatchObject({
      revision: 2,
      status: "removed",
      canRestore: true,
      removal: { actorName: "Sam Assessor", at: expect.any(String) },
      history: [
        {
          action: "removed",
          note: "No access to the site.",
          wording: { changed: true, after: null },
        },
      ],
    });
    expect(restored.payload).toEqual({ requirementId: "requirement:7" });
    expect(await requirementNow("requirement:7")).toMatchObject({
      revision: 3,
      removal: null,
      history: [
        {
          action: "restored",
          subjectPlaces: null,
          wording: {
            before: null,
            after: {
              incomplete: false,
              text: "You must allow up to 2 visits a year at the site of this activity.",
            },
          },
        },
        { action: "removed" },
      ],
    });
  });

  it("neither offers nor makes a restore once the template covers the subjects again", async () => {
    await seed();
    const supervision = {
      templateCode: "ACT_SUPERVISION",
      subjectRefs: ["action:3"],
      parameterValues: {
        supervisedPercent: 75,
        supervisorQualification: "a level 3 award",
      },
    };
    await add(supervision);
    await change("requirement:11", "remove", { revision: 1 });
    await add(supervision);

    const removed = await requirementNow("requirement:11");
    const { statusCode, body } = await refusalOf(
      change("requirement:11", "restore", { revision: 2 }),
    );

    expect(removed).toMatchObject({
      status: "removed",
      canRestore: false,
      addedAgain: expect.objectContaining({ requirementId: "requirement:12" }),
    });
    expect(statusCode).toBe(409);
    expect(body).toMatchObject({
      errorCode: "REQUIREMENT_ALREADY_COVERED",
      page: { requirement: { id: "requirement:11", canRestore: false } },
    });
  });

  it("splits one activity out of a shared requirement with its own values", async () => {
    const { agreementNumber } = await seed();

    const { payload, res } = await change("requirement:4", "split", {
      revision: 1,
      subjectRefs: ["action:2"],
      parameterValues: { evidenceTypes: ["LOGS"] },
    });

    expect(res.statusCode).toBe(201);
    expect(payload).toEqual({
      requirementId: "requirement:4",
      splitRequirementId: "requirement:11",
    });
    const source = await requirementNow("requirement:4");
    const part = await requirementNow("requirement:11");
    expect(source).toMatchObject({
      id: "requirement:4",
      revision: 2,
      status: "complete",
      parameterValues: { evidenceTypes: ["PHOTOS", "INVOICES"] },
      history: [
        {
          action: "split",
          subjectPlaces: null,
          wording: { changed: false, before: null, after: null },
        },
      ],
    });
    expect(part).toMatchObject({
      id: "requirement:11",
      revision: 1,
      status: "tailored",
      parameterValues: { evidenceTypes: ["LOGS"] },
      history: [{ action: "split" }],
    });
    const stored = await agreements.findOne({ agreementNumber });
    expect(stored.requirements[3]).toMatchObject({
      subjectRefs: ["action:1"],
      changeHistory: [
        {
          action: "split",
          subjectRefs: ["action:2"],
          splitRequirementId: "requirement:11",
        },
      ],
    });
    expect(stored.requirements[3].changeHistory.at(-1)).not.toHaveProperty(
      "values",
    );
    expect(stored.requirements[10]).toMatchObject({
      splitFromId: "requirement:4",
      origin: "seeded",
      subjectRefs: ["action:2"],
      changeHistory: [
        { action: "split", revision: 1, subjectRefs: ["action:2"] },
      ],
    });
    expect(part.text).toMatch(
      /^You must keep work logs as evidence of each delivery\./,
    );
    const { payload: overview } = await getWorkspace();
    expect(
      overview.requirements
        .filter(({ id }) => ["requirement:4", "requirement:11"].includes(id))
        .map(({ id, splitValues }) => [id, splitValues]),
    ).toEqual([
      ["requirement:4", null],
      ["requirement:11", "work logs"],
    ]);
    const [row] = await auditRows("SPLIT_AGREEMENT_REQUIREMENT");
    expect(row.event.audit.details).toMatchObject({
      agreementNumber,
      sourceRequirementId: "requirement:4",
      splitRequirementId: "requirement:11",
      splitAction: "tailor",
      subjectRefCount: 1,
    });
  });

  it("removes an optional requirement from one activity, and restores it there on its own", async () => {
    await seed();

    const removed = await change("requirement:7", "remove", {
      revision: 1,
      subjectRefs: ["action:2"],
    });
    const source = await requirementNow("requirement:7");
    const part = await requirementNow("requirement:11");
    const storedSource = await storedRequirement("requirement:7");
    const storedPart = await storedRequirement("requirement:11");
    const restored = await change("requirement:11", "restore", {
      revision: 1,
    });

    expect(removed.payload).toEqual({
      requirementId: "requirement:7",
      removedRequirementId: "requirement:11",
    });
    expect(source).toMatchObject({
      id: "requirement:7",
      revision: 2,
      appliesTo: "MAINTAIN — Hedge laying (action:1)",
      canRemoveSome: false,
    });
    expect(source.history[0]).toEqual({
      action: "removed",
      actorName: "Sam Assessor",
      at: expect.any(String),
      subjectPlaces: "site Ditch clearing",
      wording: {
        changed: true,
        before: { incomplete: false, text: source.text },
        after: null,
      },
      note: null,
    });
    expect(storedSource.subjectRefs).toEqual(["action:1"]);
    expect(storedSource.changeHistory.at(-1)).toEqual({
      revision: 2,
      action: "removed",
      actor: operator,
      timestamp: expect.any(String),
      subjectRefs: ["action:2"],
      splitRequirementId: "requirement:11",
    });
    expect(part).toMatchObject({
      id: "requirement:11",
      status: "removed",
      history: [
        {
          action: "removed",
          subjectPlaces: "site Ditch clearing",
        },
      ],
    });
    expect(storedPart.subjectRefs).toEqual(["action:2"]);
    expect(restored.payload).toEqual({ requirementId: "requirement:11" });
    const back = await requirementNow("requirement:11");
    expect(back).toMatchObject({
      id: "requirement:11",
      revision: 2,
      history: [
        { action: "restored", subjectPlaces: "site Ditch clearing" },
        { action: "removed" },
      ],
    });
    const [audit] = await auditRows("REMOVE_AGREEMENT_REQUIREMENT");
    expect(audit.event.audit.details).toMatchObject({
      sourceRequirementId: "requirement:7",
      splitRequirementId: "requirement:11",
      splitAction: "remove",
    });
  });

  it("refuses a stale revision with 412, the wording and values saving it would give, and the form as it now stands", async () => {
    await seed();
    const values = { reportDueDate: { day: 30, month: 4 } };
    await edit("requirement:2", { revision: 1, parameterValues: values });

    const { statusCode, body } = await refusalOf(
      edit("requirement:2", {
        revision: 1,
        parameterValues: { reportDueDate: { day: 31, month: 5 } },
      }),
    );

    expect(statusCode).toBe(412);
    expect(Object.keys(body).toSorted()).toEqual(
      [
        "statusCode",
        "error",
        "message",
        "errorCode",
        "mergedText",
        "mergedValues",
        "page",
      ].toSorted(),
    );
    expect(body).toMatchObject({
      errorCode: "REQUIREMENT_REVISION_CONFLICT",
      mergedText: "You must send a progress report by 31 May each year.",
      mergedValues: { reportDueDate: { day: 31, month: 5 } },
      page: {
        requirement: {
          id: "requirement:2",
          revision: 2,
          lastChange: { actorName: "Sam Assessor", at: expect.any(String) },
        },
        templateDefinition: {
          parameters: expect.objectContaining({
            reportDueDate: expect.any(Object),
          }),
        },
      },
    });
  });

  it("merges a stale edit over the change saved since, keeping the values it left alone", async () => {
    await seed();
    await edit("requirement:2", {
      revision: 1,
      parameterValues: { reportDueDate: { day: 30, month: 4 } },
    });

    const { statusCode, body } = await refusalOf(
      edit("requirement:2", {
        revision: 1,
        parameterValues: {
          reportDueDate: { day: 31, month: 3 },
          reportRecipient: "the RPA",
        },
      }),
    );

    expect(statusCode).toBe(412);
    expect(body).toMatchObject({
      mergedText:
        "You must send a progress report by 30 April each year to the RPA.",
      mergedValues: {
        reportDueDate: { day: 30, month: 4 },
        reportRecipient: "the RPA",
      },
    });
  });

  it("refuses to edit, split or remove a removed requirement until it is restored", async () => {
    await seed();
    await change("requirement:7", "remove", { revision: 1 });

    const refusals = [
      await refusalOf(
        edit("requirement:7", { revision: 2, parameterValues: {} }),
      ),
      await refusalOf(
        change("requirement:7", "split", {
          revision: 2,
          subjectRefs: ["action:2"],
          parameterValues: {},
        }),
      ),
      await refusalOf(change("requirement:7", "remove", { revision: 2 })),
    ];

    for (const { statusCode, body } of refusals) {
      expect(statusCode).toBe(409);
      expect(body.errorCode).toBe("REQUIREMENT_ALREADY_REMOVED");
      expect(body).not.toHaveProperty("page");
    }
  });

  it("refuses every problem with a change at once, in the order of the form", async () => {
    await seed();

    const { statusCode, body } = await refusalOf(
      change("requirement:4", "split", {
        revision: 1,
        subjectRefs: [],
        parameterValues: { evidenceTypes: [] },
        note: "x".repeat(501),
      }),
    );

    expect(statusCode).toBe(422);
    expect(body.errorCode).toBe("INVALID_SPLIT_SUBJECTS");
    expect(body.fieldErrors.map(({ field }) => field)).toEqual([
      "subjectRefs",
      "evidenceTypes",
      "note",
    ]);
    expect(body.page.requirement.id).toBe("requirement:4");
  });

  it("refuses every change with 409 AGREEMENT_NOT_EDITABLE once the agreement is offered", async () => {
    const { agreementNumber } = await seed();
    await agreements.updateOne(
      { agreementNumber },
      { $set: { state: "offered" } },
    );

    const { statusCode, body } = await refusalOf(
      change("requirement:7", "remove", { revision: 1 }),
    );
    const { payload: workspace } = await getWorkspace();

    expect(statusCode).toBe(409);
    expect(body.errorCode).toBe("AGREEMENT_NOT_EDITABLE");
    expect(workspace).toMatchObject({
      agreement: { state: "offered", requirementsEditable: false },
      canAdd: false,
      gate: null,
    });
    expect((await requirementNow("requirement:7")).canEdit).toBe(false);
  });

  it("audits each change with PMC 0706, without its clause text or note", async () => {
    const { agreementNumber } = await seed();
    const note = "Discussed with Ms Example at Larkfield.";
    const clause = "You must keep the gate to the north meadow closed.";
    await add({
      templateCode: "SPECIAL_CONDITION",
      subjectRefs: [],
      parameterValues: { conditionHeading: "Gate", conditionText: clause },
      note,
    });
    await edit("requirement:11", {
      revision: 1,
      parameterValues: { conditionHeading: "Gates", conditionText: clause },
      note,
    });

    const rows = [
      ...(await auditRows("ADD_AGREEMENT_REQUIREMENT")),
      ...(await auditRows("EDIT_AGREEMENT_REQUIREMENT")),
    ];

    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.event.security.pmccode).toBe("0706");
      expect(row.event.audit).toMatchObject({
        status: "success",
        accounts: { sbi: "300000001" },
        details: {
          agreementNumber,
          requirementId: "requirement:11",
          templateCode: "SPECIAL_CONDITION",
          hasNote: true,
          actor: "Sam Assessor",
          afterValuesHash: expect.stringMatching(/^sha256:/),
        },
      });
      expect(JSON.stringify(row)).not.toContain("north meadow");
      expect(JSON.stringify(row)).not.toContain("Ms Example");
    }
    expect(rows[1].event.audit.details.changedParamKeys).toEqual([
      "conditionHeading",
    ]);
  });
});

describe("the reason each change asks for", () => {
  const explain = {
    label: "Explain this change",
    helpText: "You must include an explanation for auditing purposes.",
    mandatory: true,
  };
  const seedAsking = (comments) =>
    seed({ requirements: { ...requirementsDefinition, comments } });

  it("answers each form's reason box as the grant configures it", async () => {
    await seedAsking({ add: explain, split: null, restore: explain });

    const { payload: page } = await getRequirement("requirement:7");
    const { payload: form } = await getAddForm("ACT_SUPERVISION");

    const box = {
      label: "Explain this change",
      hint: "You must include an explanation for auditing purposes.",
    };
    expect(page.reasons).toEqual({
      edit: { label: "Reason for change (optional)", hint: null },
      split: null,
      remove: { label: "Reason for change (optional)", hint: null },
      restore: box,
    });
    expect(form.reason).toEqual(box);
  });

  it("refuses a removal and a restore without a mandatory reason, on the requirement's page", async () => {
    await seedAsking({ remove: explain, restore: explain });

    const refusedRemoval = await refusalOf(
      change("requirement:7", "remove", { revision: 1 }),
    );
    await change("requirement:7", "remove", {
      revision: 1,
      note: "No access to the site.",
    });
    const refusedRestore = await refusalOf(
      change("requirement:7", "restore", { revision: 2 }),
    );
    const restored = await change("requirement:7", "restore", {
      revision: 2,
      note: "Access agreed.",
    });

    for (const { statusCode, body } of [refusedRemoval, refusedRestore]) {
      expect(statusCode).toBe(422);
      expect(body).toMatchObject({
        errorCode: "INVALID_REQUIREMENT_NOTE",
        fieldErrors: [{ field: "note", message: "Enter a reason" }],
        page: {
          requirement: { id: "requirement:7" },
          reasons: { restore: { label: "Explain this change" } },
        },
      });
    }
    expect(restored.payload).toEqual({ requirementId: "requirement:7" });
    expect((await requirementNow("requirement:7")).history[0]).toMatchObject({
      action: "restored",
      note: "Access agreed.",
    });
  });

  it("records nothing for an edit changing nothing before asking its mandatory reason", async () => {
    await seedAsking({ edit: explain });
    const { parameterValues } = await requirementNow("requirement:2");

    const unchanged = await edit("requirement:2", {
      revision: 1,
      parameterValues,
    });
    const refused = await refusalOf(
      edit("requirement:2", {
        revision: 1,
        parameterValues: { ...parameterValues, reportRecipient: "the office" },
      }),
    );

    expect(unchanged.payload).toEqual({
      requirementId: "requirement:2",
      changed: false,
    });
    expect(refused.body.fieldErrors).toEqual([
      { field: "note", message: "Enter a reason" },
    ]);
  });

  it("refuses a reason for a change that asks none", async () => {
    await seedAsking({ remove: null });

    const { statusCode, body } = await refusalOf(
      change("requirement:7", "remove", { revision: 1, note: "Not needed." }),
    );

    expect(statusCode).toBe(422);
    expect(body.errorCode).toBe("INVALID_REQUIREMENT_NOTE");
    expect((await requirementNow("requirement:7")).status).not.toBe("removed");
  });

  it.each(["", "   ", null])(
    "refuses a mandatory reason given as %j with 422 Enter a reason",
    async (note) => {
      await seedAsking({ restore: explain, remove: explain });
      await change("requirement:7", "remove", { revision: 1, note: "Gone." });

      const { statusCode, body } = await refusalOf(
        change("requirement:7", "restore", { revision: 2, note }),
      );

      expect(statusCode).toBe(422);
      expect(body).toMatchObject({
        errorCode: "INVALID_REQUIREMENT_NOTE",
        fieldErrors: [{ field: "note", message: "Enter a reason" }],
      });
    },
  );

  it.each(["", "   ", null])(
    "takes a reason given as %j as none, where it is optional or not asked",
    async (note) => {
      await seedAsking({ remove: null });

      await change("requirement:7", "remove", { revision: 1, note });
      await change("requirement:7", "restore", { revision: 2, note });

      const { status, history } = await requirementNow("requirement:7");
      expect(status).not.toBe("removed");
      expect(history.slice(0, 2)).toMatchObject([
        { action: "restored", note: null },
        { action: "removed", note: null },
      ]);
    },
  );
});

describe("requirements access", () => {
  it("lets an operator holding the grant's roles change requirements", async () => {
    await seed({ requiredRoles: REQUIRED_ROLES });
    await holdCwRoles(OPERATOR_ID, ["ROLE_EGR", "ROLE_EGR_LEAD"]);

    const { payload } = await getWorkspace();
    const { res } = await change("requirement:7", "remove", { revision: 1 });

    expect(payload).toMatchObject({ access: "full", canAdd: true });
    expect(res.statusCode).toBe(200);
  });

  it("lets an operator with other roles only view, refusing a change with 403 and auditing it", async () => {
    await seed({ requiredRoles: REQUIRED_ROLES });
    await holdCwRoles(OPERATOR_ID, ["ROLE_SOMETHING_ELSE"]);

    const { payload } = await getWorkspace();
    const { statusCode, body } = await refusalOf(
      change("requirement:7", "remove", { revision: 1 }),
    );

    expect(payload).toMatchObject({
      access: "view-only",
      canAdd: false,
    });
    expect(payload.requirements).toHaveLength(10);
    expect(statusCode).toBe(403);
    expect(body.errorCode).toBe("REQUIREMENTS_ACCESS_DENIED");
    const [row] = await auditRows("REMOVE_AGREEMENT_REQUIREMENT");
    expect(row.event.audit).toMatchObject({
      status: "failure",
      details: {
        requirementId: "requirement:7",
        errorCode: "REQUIREMENTS_ACCESS_DENIED",
        statusCode: 403,
      },
    });
  });

  it("hides the requirements from an operator with no Caseworking roles", async () => {
    await seed({ requiredRoles: REQUIRED_ROLES });

    const workspace = await refusalOf(getWorkspace());
    const detail = await refusalOf(getRequirement("requirement:1"));

    expect(workspace.statusCode).toBe(403);
    expect(workspace.body.errorCode).toBe("REQUIREMENTS_ACCESS_DENIED");
    expect(detail.statusCode).toBe(403);
    const refusedViews = await auditRows("VIEW_AGREEMENT_REQUIREMENTS");
    expect(refusedViews).toHaveLength(2);
    expect(
      refusedViews.every(({ event }) => event.audit.status === "failure"),
    ).toBe(true);
  });

  it("answers 503 CASEWORKING_ROLES_UNAVAILABLE when Caseworking cannot say the operator's roles", async () => {
    await seed({ requiredRoles: REQUIRED_ROLES });
    await setCwStub({ users: { mode: "error" } });

    const { statusCode, body } = await refusalOf(getWorkspace());

    expect(statusCode).toBe(503);
    expect(body.errorCode).toBe("CASEWORKING_ROLES_UNAVAILABLE");
  });
});
