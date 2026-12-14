import Joi from "joi";
import { clientRef } from "../../common/schemas/client-ref.js";
import { code } from "./code.js";
import { bannerSchema } from "./get-claims-response.schema.js";

const requirementId = Joi.string()
  .pattern(/^requirement:[1-9]\d*$/)
  .example("requirement:2");

const subjectRef = Joi.string()
  .pattern(/^(action|item):[1-9]\d*$/)
  .example("action:1");

export const requirementsParamsSchema = Joi.object({ code, clientRef }).label(
  "RequirementsParams",
);

export const requirementParamsSchema = requirementsParamsSchema
  .keys({ requirementId: requirementId.required() })
  .label("RequirementParams");

const SUBJECT_REFS_MAX = 500;
const GATE_SIZE = 5;
const CHANGES_PAGE_SIZE = 50;

const revision = Joi.number().integer().min(1).required();
// A blank note, or null, is no note: whether one is needed, and how long it
// may be, is the grant's to say, so the model answers it as a form problem.
const note = Joi.string().trim().empty(["", null]).optional();
const parameterValues = Joi.object().unknown(true).label("ParameterValues");
const subjectRefs = Joi.array().items(subjectRef).max(SUBJECT_REFS_MAX);

export const editRequirementRequestSchema = Joi.object({
  revision,
  parameterValues: parameterValues.required(),
  note,
}).label("EditRequirementRequest");

export const addRequirementRequestSchema = Joi.object({
  templateCode: Joi.string().required(),
  subjectRefs: subjectRefs.required(),
  parameterValues: parameterValues.required(),
  note,
}).label("AddRequirementRequest");

export const changeRequirementRequestSchema = Joi.object({
  revision,
  note,
}).label("ChangeRequirementRequest");

export const removeRequirementRequestSchema = Joi.object({
  revision,
  subjectRefs: subjectRefs.optional(),
  note,
}).label("RemoveRequirementRequest");

export const splitRequirementRequestSchema = Joi.object({
  revision,
  subjectRefs: subjectRefs.required(),
  parameterValues: parameterValues.required(),
  note,
}).label("SplitRequirementRequest");

const REQUIREMENTS_GROUPINGS = ["category", "subject"];
const REQUIREMENTS_SHOWS = [
  "all",
  "incomplete",
  "tailored",
  "added",
  "removed",
];

export const requirementsViewParamsSchema = requirementsParamsSchema
  .keys({
    grouping: Joi.string()
      .valid(...REQUIREMENTS_GROUPINGS)
      .required(),
    show: Joi.string()
      .valid(...REQUIREMENTS_SHOWS)
      .required(),
  })
  .label("RequirementsViewParams");

const templateCode = Joi.string().pattern(/^[A-Za-z0-9._-]+$/);

export const addRequirementParamsSchema = requirementsParamsSchema
  .keys({ templateCode: templateCode.required() })
  .label("AddRequirementParams");

export const requirementChangesParamsSchema = requirementsParamsSchema
  .keys({ page: Joi.number().integer().min(1).max(10000).required() })
  .label("RequirementChangesParams");

const component = Joi.object({ component: Joi.string().required() })
  .unknown(true)
  .label("RequirementComponent");

const parameters = Joi.object()
  .pattern(Joi.string(), Joi.object().unknown(true))
  .label("ParameterDefinitions");

const status = Joi.string().valid(
  "incomplete",
  "removed",
  "added",
  "tailored",
  "complete",
);

const actorAt = Joi.object({
  actorName: Joi.string().required(),
  at: Joi.string().required(),
});

const wordingSide = Joi.object({
  incomplete: Joi.boolean().required(),
  text: Joi.string().allow(null).required(),
}).label("WordingSide");

const historyEntrySchema = Joi.object({
  action: Joi.string()
    .valid("edited", "added", "removed", "restored", "split")
    .required(),
  actorName: Joi.string().required(),
  at: Joi.string().required(),
  subjectPlaces: Joi.string().allow(null).required(),
  wording: Joi.object({
    changed: Joi.boolean().required(),
    before: wordingSide.allow(null).required(),
    after: wordingSide.allow(null).required(),
  }).required(),
  note: Joi.string().allow(null).required(),
}).label("RequirementHistoryEntry");

const subjectNoun = Joi.object({
  one: Joi.string().required(),
  other: Joi.string().required(),
}).label("SubjectNoun");

const subjectChoice = Joi.object({
  ref: subjectRef.required(),
  text: Joi.string().required(),
}).label("SubjectChoice");

const agreementSchema = Joi.object({
  agreementNumber: Joi.string().required(),
  state: Joi.string().required(),
  requirementsEditable: Joi.boolean().required(),
}).label("RequirementsAgreement");

const pageFields = {
  banner: bannerSchema.required(),
  access: Joi.string().valid("full", "view-only").required(),
  availableTabs: Joi.array().items(Joi.string()).required(),
};

const rowSchema = Joi.object({
  id: requirementId.required(),
  name: Joi.string().required(),
  hint: Joi.string().required(),
  status: status.required(),
}).label("RequirementRow");

const viewCount = Joi.number().integer().min(0).required();

const gateSchema = Joi.object({
  incompleteCount: Joi.number().integer().min(0).required(),
  items: Joi.array()
    .items(
      Joi.object({
        id: requirementId.required(),
        name: Joi.string().required(),
        subjectsShort: Joi.string().required(),
        missingCount: Joi.number().integer().min(0).required(),
      }),
    )
    .max(GATE_SIZE)
    .required(),
}).label("RequirementsGate");

const addedAgainSchema = Joi.object({
  requirementId: requirementId.required(),
  subjectPlaces: Joi.string().required(),
}).label("RequirementAddedAgain");

const bannerInputsSchema = Joi.object({
  id: requirementId.required(),
  title: Joi.string().required(),
  text: Joi.string().allow(null).required(),
  subjectCount: Joi.number().integer().min(0).required(),
  subjectsShort: Joi.string().required(),
  subjectPlaces: Joi.string().required(),
  lastChange: actorAt.allow(null).required(),
  removal: actorAt.allow(null).required(),
  latestRestoral: actorAt
    .keys({ partial: Joi.boolean().required() })
    .allow(null)
    .required(),
  addedAgain: addedAgainSchema.allow(null).required(),
  splitValues: Joi.string().allow(null).required(),
}).label("RequirementBannerInputs");

export const requirementsResponseSchema = Joi.object({
  ...pageFields,
  agreement: agreementSchema.allow(null).required(),
  canAdd: Joi.boolean().required(),
  subjectNoun: subjectNoun.allow(null).required(),
  viewCounts: Joi.object(
    Object.fromEntries(REQUIREMENTS_SHOWS.map((show) => [show, viewCount])),
  ).required(),
  groups: Joi.array()
    .items(
      Joi.object({
        heading: Joi.string().required(),
        rows: Joi.array().items(rowSchema).min(1).required(),
      }),
    )
    .required(),
  gate: gateSchema.allow(null).required(),
  changeCount: Joi.number().integer().min(0).required(),
  requirements: Joi.array().items(bannerInputsSchema).required(),
}).label("AgreementRequirementsPage");

const requirementViewSchema = Joi.object({
  id: requirementId.required(),
  revision: Joi.number().integer().required(),
  referenceCode: Joi.string().allow(null).required(),
  categoryLabel: Joi.string().required(),
  title: Joi.string().required(),
  name: Joi.string().required(),
  status: status.required(),
  editable: Joi.boolean().required(),
  parameterValues: parameterValues.required(),
  text: Joi.string().allow(null).required(),
  originalText: Joi.string().allow(null).required(),
  missingParameterKeys: Joi.array().items(Joi.string()).required(),
  appliesTo: Joi.string().required(),
  subjectNoun: subjectNoun.required(),
  subjectChoices: Joi.array().items(subjectChoice).required(),
  lastChange: actorAt.allow(null).required(),
  removal: actorAt.allow(null).required(),
  history: Joi.array().items(historyEntrySchema).required(),
  canEdit: Joi.boolean().required(),
  canRemove: Joi.boolean().required(),
  canRemoveSome: Joi.boolean().required(),
  canRestore: Joi.boolean().required(),
  addedAgain: addedAgainSchema.allow(null).required(),
  canSplit: Joi.boolean().required(),
}).label("AgreementRequirementView");

const reasonSchema = Joi.object({
  label: Joi.string().required(),
  hint: Joi.string().allow(null).required(),
})
  .allow(null)
  .label("RequirementReason");

const templateDefinitionSchema = Joi.object({
  parameters: parameters.required(),
  components: Joi.array().items(component).required(),
}).label("RequirementTemplate");

export const requirementResponseSchema = Joi.object({
  ...pageFields,
  editable: Joi.boolean().required(),
  requirement: requirementViewSchema.required(),
  templateDefinition: templateDefinitionSchema.required(),
  reasons: Joi.object({
    edit: reasonSchema.required(),
    split: reasonSchema.required(),
    remove: reasonSchema.required(),
    restore: reasonSchema.required(),
  }).required(),
}).label("AgreementRequirementPage");

export const addRequirementChoiceResponseSchema = Joi.object({
  ...pageFields,
  editable: Joi.boolean().required(),
  templates: Joi.array()
    .items(
      Joi.object({
        code: templateCode.required(),
        name: Joi.string().required(),
        hint: Joi.string().allow(null).required(),
      }),
    )
    .required(),
  skipChoice: Joi.boolean().required(),
}).label("AddAgreementRequirementChoicePage");

export const addRequirementResponseSchema = Joi.object({
  ...pageFields,
  editable: Joi.boolean().required(),
  offersChoice: Joi.boolean().required(),
  template: Joi.object({
    title: Joi.string().required(),
    scopeLevel: Joi.string().valid("agreement", "action", "item").required(),
    subjectNoun: subjectNoun.required(),
    subjectChoices: Joi.array().items(subjectChoice).required(),
    text: Joi.string().allow(null).required(),
  }).required(),
  templateDefinition: templateDefinitionSchema.required(),
  reason: reasonSchema.required(),
}).label("AddAgreementRequirementPage");

export const requirementChangesResponseSchema = Joi.object({
  ...pageFields,
  count: Joi.number().integer().min(0).required(),
  page: Joi.number().integer().min(1).required(),
  pageCount: Joi.number().integer().min(1).required(),
  changes: Joi.array()
    .items(
      Joi.object({
        requirementId: requirementId.required(),
        name: Joi.string().required(),
        appliesTo: Joi.string().required(),
        entry: historyEntrySchema.required(),
      }),
    )
    .max(CHANGES_PAGE_SIZE)
    .required(),
}).label("AgreementRequirementChangesPage");

export const requirementChangeResponseSchema = Joi.object({
  requirementId: requirementId.required(),
}).label("AgreementRequirementChange");

export const requirementEditResponseSchema = requirementChangeResponseSchema
  .keys({ changed: Joi.boolean().required() })
  .label("AgreementRequirementEdit");

export const requirementRemoveResponseSchema = requirementChangeResponseSchema
  .keys({ removedRequirementId: requirementId.optional() })
  .label("AgreementRequirementRemove");

export const requirementSplitResponseSchema = requirementChangeResponseSchema
  .keys({ splitRequirementId: requirementId.required() })
  .label("AgreementRequirementSplit");
