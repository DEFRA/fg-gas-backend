import Joi from "joi";

const REFERENCE_CODE_MAX_LENGTH = 40;
const TITLE_MAX_LENGTH = 200;
const DESCRIPTION_MAX_LENGTH = 150;

const jsonataExpression = Joi.string().pattern(/^jsonata:.+/s, {
  name: "jsonata: expression",
});

const parameterKey = Joi.string().pattern(/^[a-zA-Z]\w*$/, {
  name: "parameter key",
});

const isoDate = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/, {
  name: "YYYY-MM-DD date",
});

const parameterFields = {
  label: Joi.string().required(),
  hint: Joi.string().optional(),
  required: Joi.boolean().default(true),
  defaultValue: Joi.any().allow(null).optional(),
  prefix: Joi.string().allow("").optional(),
  suffix: Joi.string().allow("").optional(),
};

const textParameter = (type) =>
  Joi.object({
    type: Joi.string().valid(type).required(),
    ...parameterFields,
    minLength: Joi.number().integer().min(0).optional(),
    maxLength: Joi.number().integer().min(1).optional(),
    pattern: Joi.string().optional(),
  });

const numberParameter = Joi.object({
  type: Joi.string().valid("number").required(),
  ...parameterFields,
  min: Joi.number().optional(),
  max: Joi.number().optional(),
  decimalPlaces: Joi.number().integer().min(0).max(10).optional(),
  unit: Joi.string().optional(),
});

const dateParameter = Joi.object({
  type: Joi.string().valid("date").required(),
  ...parameterFields,
  min: isoDate.optional(),
  max: isoDate.optional(),
});

const dayMonthParameter = Joi.object({
  type: Joi.string().valid("dayMonth").required(),
  ...parameterFields,
});

const optionFields = {
  value: Joi.string().required(),
  label: Joi.string().required(),
};

const selectParameter = (option) =>
  Joi.object({
    type: Joi.string().valid("select").required(),
    ...parameterFields,
    options: Joi.array().items(option).min(1).unique("value").required(),
  });

const multiselectParameter = Joi.object({
  type: Joi.string().valid("multiselect").required(),
  ...parameterFields,
  options: Joi.array()
    .items(Joi.object({ ...optionFields, text: Joi.string().required() }))
    .min(1)
    .unique("value")
    .required(),
  minSelected: Joi.number().integer().min(0).optional(),
  maxSelected: Joi.number().integer().min(1).optional(),
  separator: Joi.string().optional(),
  lastSeparator: Joi.string().optional(),
});

const parameterSwitch = (select) =>
  Joi.alternatives()
    .conditional(".type", {
      switch: [
        { is: "text", then: textParameter("text") },
        { is: "textarea", then: textParameter("textarea") },
        { is: "number", then: numberParameter },
        { is: "date", then: dateParameter },
        { is: "dayMonth", then: dayMonthParameter },
        { is: "select", then: select },
        { is: "multiselect", then: multiselectParameter },
      ],
      otherwise: Joi.object({
        type: Joi.string()
          .valid(
            "text",
            "textarea",
            "number",
            "date",
            "dayMonth",
            "select",
            "multiselect",
          )
          .required(),
      }).unknown(true),
    })
    .label("Parameter");

// One level of nesting only: a nested select offers plain options.
const nestedParameter = parameterSwitch(
  selectParameter(Joi.object({ ...optionFields, text: Joi.string() })),
);

const parameter = parameterSwitch(
  selectParameter(
    Joi.object({
      ...optionFields,
      text: Joi.string(),
      parameters: Joi.object().pattern(parameterKey, nestedParameter),
    }),
  ),
);

const scope = Joi.object({
  level: Joi.string().valid("agreement", "action", "item").required(),
  match: Joi.object({
    codes: Joi.array().items(Joi.string()).min(1).unique().optional(),
  }).optional(),
  deduplicateByCode: Joi.boolean().optional(),
}).label("Scope");

const component = Joi.object({ component: Joi.string().required() })
  .unknown(true)
  .label("Component");

const template = Joi.object({
  code: Joi.string()
    .pattern(/^[A-Za-z0-9._-]+$/)
    .required(),
  referenceCode: Joi.string().max(REFERENCE_CODE_MAX_LENGTH).optional(),
  category: Joi.string().required(),
  title: Joi.string().max(TITLE_MAX_LENGTH).required(),
  description: Joi.string().max(DESCRIPTION_MAX_LENGTH).optional(),
  order: Joi.number().integer().required(),
  scope: scope.required(),
  condition: jsonataExpression.optional(),
  mandatory: Joi.boolean().required(),
  includedByDefault: Joi.boolean().required(),
  allowMultiple: Joi.boolean().default(false),
  editable: Joi.boolean().optional(),
  components: Joi.array().items(component).min(1).required(),
  parameters: Joi.object().pattern(parameterKey, parameter).default({}),
}).label("Template");

// Where a subject is, and what one such place is called.
const subjectLocation = Joi.object({
  location: jsonataExpression.required(),
  noun: Joi.object({
    one: Joi.string().required(),
    other: Joi.string().required(),
  }).optional(),
}).label("SubjectLocation");

const category = Joi.object({
  code: Joi.string()
    .pattern(/^[A-Z0-9_-]+$/)
    .required(),
  label: Joi.string().required(),
  description: Joi.string().optional(),
  order: Joi.number().integer().required(),
}).label("Category");

// How a change asks for its reason, as Case Working configures an action's
// comment; null asks for none.
const comment = Joi.object({
  label: Joi.string().required(),
  helpText: Joi.string().allow(null).optional(),
  mandatory: Joi.boolean().required(),
})
  .allow(null)
  .label("Comment");

// configVersion is platform-owned and added after producer validation.
export const requirementsDefinitionSchema = Joi.object({
  code: Joi.string().required(),
  schemaVersion: Joi.number().valid(1).required(),
  subjectLabels: Joi.object({
    action: jsonataExpression.optional(),
    item: jsonataExpression.optional(),
  }).optional(),
  subjectLocations: Joi.object({
    action: subjectLocation.optional(),
    item: subjectLocation.optional(),
  }).optional(),
  comments: Joi.object({
    edit: comment.optional(),
    add: comment.optional(),
    split: comment.optional(),
    remove: comment.optional(),
    restore: comment.optional(),
  }).optional(),
  categories: Joi.array().items(category).min(1).unique("code").required(),
  templates: Joi.array().items(template).min(1).unique("code").required(),
})
  .required()
  .label("RequirementsDefinition");
