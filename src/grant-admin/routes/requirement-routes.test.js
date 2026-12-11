import Boom from "@hapi/boom";
import hapi from "@hapi/hapi";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  addAgreementRequirement,
  editAgreementRequirement,
  removeAgreementRequirement,
  restoreAgreementRequirement,
  splitAgreementRequirement,
} from "../../agreements/services/agreement-requirements.service.js";
import {
  readRequirementDetail,
  readRequirementsWorkspace,
} from "../services/requirements-page.js";
import { addRequirementRoute } from "./add-requirement.route.js";
import { editRequirementRoute } from "./edit-requirement.route.js";
import { getAddRequirementChoiceRoute } from "./get-add-requirement-choice.route.js";
import { getAddRequirementRoute } from "./get-add-requirement.route.js";
import { getRequirementChangesRoute } from "./get-requirement-changes.route.js";
import { getRequirementRoute } from "./get-requirement.route.js";
import { getRequirementsViewRoute } from "./get-requirements-view.route.js";
import { removeRequirementRoute } from "./remove-requirement.route.js";
import { restoreRequirementRoute } from "./restore-requirement.route.js";
import { splitRequirementRoute } from "./split-requirement.route.js";

vi.mock("../../common/logger.js");
vi.mock("../../agreements/services/agreement-requirements.service.js");
vi.mock("../services/requirements-page.js", async (importOriginal) => ({
  ...(await importOriginal()),
  readRequirementsWorkspace: vi.fn(),
  readRequirementDetail: vi.fn(),
  requirementChangeAuthority: vi.fn(),
}));

const HEADERS = {
  "x-actor": "Jo Operator",
  "x-actor-id": "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
};
const BASE = "/grant-admin/grants/woodland/applications/app-1/requirements";
const ONE = `${BASE}/requirement:1`;

const WRITES = [
  addAgreementRequirement,
  editAgreementRequirement,
  removeAgreementRequirement,
  restoreAgreementRequirement,
  splitAgreementRequirement,
];

const AGREEMENT = {
  agreementNumber: "FPTT000000001",
  state: "draft",
  requirementsEditable: true,
};

const SUBJECTS = [
  {
    ref: "action:1",
    code: "HEDGE",
    description: "Hedge laying",
    label: "HEDGE — Hedge laying (action:1)",
    location: null,
  },
];

const pageWith = (body) => ({
  banner: {},
  access: "full",
  mayChange: true,
  availableTabs: ["requirements"],
  ...body,
});

const DEFAULT_REASON = {
  label: "Reason for change",
  helpText: null,
  mandatory: false,
};

const REASON_COMMENTS = {
  edit: DEFAULT_REASON,
  add: DEFAULT_REASON,
  split: DEFAULT_REASON,
  remove: { label: "Explain the removal", helpText: null, mandatory: true },
  restore: null,
};

const WORKSPACE_PAGE = pageWith({
  workspace: {
    agreement: AGREEMENT,
    categories: [],
    subjects: SUBJECTS,
    requirements: [],
    addableTemplates: [
      {
        code: "HEDGE_CUTTING",
        referenceCode: "H1",
        title: "Hedge cutting",
        description: null,
        scopeLevel: "action",
        eligibleSubjectRefs: ["action:1"],
        parameters: {},
        components: [],
      },
    ],
    notAddableTemplates: [
      {
        code: "HEDGE_LAYING",
        title: "Hedge laying",
        reason: "all-subjects-covered",
        subjectNoun: { one: "parcel", other: "parcels" },
      },
    ],
    reasonComments: REASON_COMMENTS,
  },
});

const DETAIL_PAGE = pageWith({
  detail: {
    agreement: AGREEMENT,
    subjects: SUBJECTS,
    requirement: {
      id: "requirement:1",
      revision: 3,
      referenceCode: null,
      categoryLabel: "Land management",
      title: "Hedge cutting",
      subjectRefs: ["action:1"],
      editable: true,
      included: true,
      standing: {
        incomplete: false,
        tailored: false,
        added: false,
        removed: false,
      },
      addedAgain: null,
      parameterValues: {},
      text: "Do not cut hedges before October.",
      lastModifiedBy: null,
      lastModifiedAt: null,
      changeHistory: [],
      missingParameterKeys: [],
      subjectNoun: null,
      changes: {
        edit: true,
        remove: true,
        removeSome: false,
        restore: false,
        split: false,
      },
    },
    templateDefinition: { parameters: {}, components: [] },
    reasonComments: REASON_COMMENTS,
  },
});

const refusal = (statusCode, errorCode) => {
  const error = new Boom.Boom("refused", { statusCode });
  error.output.payload.errorCode = errorCode;
  return error;
};

const ADD = {
  templateCode: "HEDGE_CUTTING",
  subjectRefs: ["action:1"],
  parameterValues: {},
};
const SPLIT = { revision: 3, subjectRefs: ["action:2"], parameterValues: {} };

describe("requirement routes", () => {
  let server;

  beforeAll(async () => {
    server = hapi.server();
    server.ext("onRequest", (request, h) => {
      request.auth.credentials = { service: "fg-grants-platform-admin" };
      return h.continue;
    });
    server.route([
      addRequirementRoute,
      editRequirementRoute,
      getAddRequirementChoiceRoute,
      getAddRequirementRoute,
      getRequirementChangesRoute,
      getRequirementRoute,
      getRequirementsViewRoute,
      removeRequirementRoute,
      restoreRequirementRoute,
      splitRequirementRoute,
    ]);
    await server.initialize();
  });

  afterAll(async () => {
    await server.stop();
  });

  beforeEach(() => {
    readRequirementsWorkspace.mockResolvedValue(WORKSPACE_PAGE);
    readRequirementDetail.mockResolvedValue(DETAIL_PAGE);
  });

  const send = (method, url, payload, headers = HEADERS) =>
    server.inject({ method, url, payload, headers });

  it.each([
    ["an addition with no template", "POST", BASE, { subjectRefs: [] }],
    [
      "an addition with no subjects",
      "POST",
      BASE,
      { templateCode: "HEDGE_CUTTING", parameterValues: {} },
    ],
    [
      "an addition to a subject that is not an action or item",
      "POST",
      BASE,
      { ...ADD, subjectRefs: ["parcel:1"] },
    ],
    ["an addition with a revision", "POST", BASE, { ...ADD, revision: 1 }],
    ["an edit with no revision", "PUT", ONE, { parameterValues: {} }],
    [
      "an edit with a revision of zero",
      "PUT",
      ONE,
      { revision: 0, parameterValues: {} },
    ],
    ["an edit with no values", "PUT", ONE, { revision: 1 }],
    [
      "an edit with an unknown field",
      "PUT",
      ONE,
      { revision: 1, parameterValues: {}, extra: true },
    ],
    [
      "an edit with a note over 10000 characters",
      "PUT",
      ONE,
      { revision: 1, parameterValues: {}, note: "x".repeat(10001) },
    ],
    [
      "an edit that names no operator",
      "PUT",
      ONE,
      { revision: 1, parameterValues: {} },
      { "x-actor": "Jo" },
    ],
    ["a removal with no revision", "POST", `${ONE}/remove`, {}],
    [
      "a removal with values",
      "POST",
      `${ONE}/remove`,
      { revision: 1, parameterValues: {} },
    ],
    ["a restore with no revision", "POST", `${ONE}/restore`, {}],
    [
      "a restore with values",
      "POST",
      `${ONE}/restore`,
      { revision: 1, parameterValues: {} },
    ],
    [
      "a split with no subject list",
      "POST",
      `${ONE}/split`,
      { revision: 3, parameterValues: {} },
    ],
    [
      "a split without values",
      "POST",
      `${ONE}/split`,
      { revision: 3, subjectRefs: ["action:2"] },
    ],
    [
      "a split with an action",
      "POST",
      `${ONE}/split`,
      { ...SPLIT, action: "remove" },
    ],
    [
      "a split with no revision",
      "POST",
      `${ONE}/split`,
      { subjectRefs: ["action:2"], parameterValues: {} },
    ],
    ["a template code that is not one", "GET", `${BASE}/add/not%20a%20code`],
    ["changes page 0", "GET", `${BASE}/changes/0`],
    ["changes page first", "GET", `${BASE}/changes/first`],
    ["a requirement id without its kind", "GET", `${BASE}/2`],
    ["a requirement id numbered from zero", "GET", `${BASE}/requirement:0`],
    [
      "a read that names no operator",
      "GET",
      ONE,
      undefined,
      { "x-actor": "Jo" },
    ],
    ["a grouping it does not have", "GET", `${BASE}/views/by-action/all`],
    ["a Show option it does not have", "GET", `${BASE}/views/category/fixed`],
  ])("refuses %s with 400", async (_name, method, url, payload, headers) => {
    expect((await send(method, url, payload, headers)).statusCode).toBe(400);
    for (const mock of [
      ...WRITES,
      readRequirementsWorkspace,
      readRequirementDetail,
    ]) {
      expect(mock).not.toHaveBeenCalled();
    }
  });

  it.each([
    [
      "a template that can no longer be added, by name",
      "HEDGE_LAYING",
      {
        title: "Hedge laying",
        reason: "all-subjects-covered",
        subjectNoun: { one: "parcel", other: "parcels" },
      },
    ],
    ["a template it does not offer, unnamed", "OTHER", undefined],
  ])("refuses the form for %s", async (_name, templateCode, template) => {
    const res = await send("GET", `${BASE}/add/${templateCode}`);

    expect(res.statusCode).toBe(404);
    expect(res.result).toMatchObject({
      errorCode: "REQUIREMENT_TEMPLATE_NOT_ADDABLE",
    });
    expect(res.result.template).toEqual(template);
  });

  it.each([
    ["addition", addAgreementRequirement, "POST", BASE, ADD],
    [
      "edit",
      editAgreementRequirement,
      "PUT",
      ONE,
      { revision: 3, parameterValues: {} },
    ],
    [
      "removal",
      removeAgreementRequirement,
      "POST",
      `${ONE}/remove`,
      {
        revision: 3,
      },
    ],
    [
      "restore",
      restoreAgreementRequirement,
      "POST",
      `${ONE}/restore`,
      {
        revision: 3,
      },
    ],
    ["split", splitAgreementRequirement, "POST", `${ONE}/split`, SPLIT],
  ])(
    "refuses an %s result that breaks the response schema",
    async (_name, write, method, url, payload) => {
      write.mockResolvedValue({ requirementId: "not-a-requirement" });

      expect((await send(method, url, payload)).statusCode).toBe(500);
    },
  );

  it.each([
    [
      "a refused addition on the template's form",
      addAgreementRequirement,
      BASE,
      ADD,
      refusal(409, "REQUIREMENT_ALREADY_EXISTS"),
      expect.objectContaining({
        editable: true,
        offersChoice: false,
        template: {
          title: "Hedge cutting",
          scopeLevel: "action",
          subjectChoices: [
            { ref: "action:1", text: "HEDGE — Hedge laying (action:1)" },
          ],
        },
      }),
    ],
    [
      "an addition of a template that cannot be added with no form",
      addAgreementRequirement,
      BASE,
      { ...ADD, templateCode: "UNKNOWN" },
      refusal(422, "INVALID_REQUIREMENT_TEMPLATE"),
      undefined,
    ],
    [
      "a refused removal on the requirement's page",
      removeAgreementRequirement,
      `${ONE}/remove`,
      { revision: 3, subjectRefs: [] },
      refusal(422, "INVALID_REQUIREMENT_SUBJECTS"),
      expect.objectContaining({
        editable: true,
        requirement: expect.objectContaining({ id: "requirement:1" }),
      }),
    ],
  ])("answers %s", async (_name, write, url, payload, error, page) => {
    const { errorCode } = error.output.payload;
    write.mockRejectedValue(error);

    const { statusCode, result } = await send("POST", url, payload);

    expect(statusCode).toBe(error.output.statusCode);
    expect(result.errorCode).toBe(errorCode);
    expect(result.page).toEqual(page);
  });

  it("answers a restore refused for its blank reason on the requirement's page, its reason box as configured", async () => {
    const error = refusal(422, "INVALID_REQUIREMENT_NOTE");
    error.output.payload.fieldErrors = [{ field: "note", problem: "required" }];
    restoreAgreementRequirement.mockRejectedValue(error);
    readRequirementDetail.mockResolvedValue(
      pageWith({
        detail: {
          ...DETAIL_PAGE.detail,
          reasonComments: {
            ...REASON_COMMENTS,
            restore: {
              label: "Explain this change",
              helpText:
                "You must include an explanation for auditing purposes.",
              mandatory: true,
            },
          },
        },
      }),
    );

    const { statusCode, result } = await send("POST", `${ONE}/restore`, {
      revision: 3,
    });

    expect(statusCode).toBe(422);
    expect(result.fieldErrors).toEqual([
      { field: "note", message: "Enter a reason" },
    ]);
    expect(result.page.reasons).toEqual({
      edit: { label: "Reason for change (optional)", hint: null },
      split: { label: "Reason for change (optional)", hint: null },
      remove: { label: "Explain the removal", hint: null },
      restore: {
        label: "Explain this change",
        hint: "You must include an explanation for auditing purposes.",
      },
    });
  });
});
