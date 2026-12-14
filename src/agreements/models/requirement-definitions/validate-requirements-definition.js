import Boom from "@hapi/boom";
import jsonata from "jsonata";
import { requirementsDefinitionSchema } from "../../schemas/requirements-definition.schema.js";
import {
  findComponentProblems,
  findPlaceholders,
} from "./requirement-content.js";
import {
  findParameterValueProblem,
  isEmptyValue,
  normaliseParameterValue,
} from "./requirement-parameters.js";

const JSONATA_PREFIX = "jsonata:";

const findExpressionProblems = (expression, path) => {
  if (expression === undefined) {
    return [];
  }

  try {
    jsonata(expression.slice(JSONATA_PREFIX.length));
    return [];
  } catch (error) {
    return [`"${path}" is not a valid expression: ${error.message}`];
  }
};

const findBijectionProblems = (content, parameters, path) => {
  const placeholders = findPlaceholders(content);
  const keys = Object.keys(parameters);

  return [
    ...[...placeholders]
      .filter((key) => !keys.includes(key))
      .map((key) => `"${path}" uses {{${key}}}, which is not a parameter`),
    ...keys
      .filter((key) => !placeholders.has(key))
      .map((key) => `"${path}" never uses the parameter "${key}"`),
  ];
};

const findDefaultProblems = (parameter, path) => {
  if (isEmptyValue(parameter.defaultValue)) {
    return [];
  }

  const problem = findParameterValueProblem(
    parameter,
    normaliseParameterValue(parameter, parameter.defaultValue),
  );
  return problem ? [`"${path}.defaultValue" ${problem}`] : [];
};

const compilePattern = (pattern) => new RegExp(pattern);

const findPatternProblems = ({ pattern }, path) => {
  if (pattern === undefined) {
    return [];
  }

  try {
    compilePattern(pattern);
    return [];
  } catch (error) {
    return [`"${path}.pattern" is not a valid pattern: ${error.message}`];
  }
};

const isAbove = (low, high) =>
  low !== undefined && high !== undefined && low > high;

// Bounds no value could meet leave a requirement that can never be completed.
const findBoundProblems = (parameter, path) => {
  const optionCount = parameter.options?.length;

  return [
    ...findPatternProblems(parameter, path),
    ...[
      ["min", "max"],
      ["minLength", "maxLength"],
      ["minSelected", "maxSelected"],
    ]
      .filter(([low, high]) => isAbove(parameter[low], parameter[high]))
      .map(([low, high]) => `"${path}.${low}" is above its ${high}`),
    ...(parameter.type === "multiselect"
      ? ["minSelected", "maxSelected"]
          .filter((bound) => isAbove(parameter[bound], optionCount))
          .map(
            (bound) =>
              `"${path}.${bound}" is above the ${optionCount} options it has`,
          )
      : []),
  ];
};

// A default is only checked against bounds a value could meet.
const findValueRuleProblems = (parameter, path) => {
  const boundProblems = findBoundProblems(parameter, path);

  return boundProblems.length > 0
    ? boundProblems
    : findDefaultProblems(parameter, path);
};

const findOptionProblems = (option, path) => [
  ...(option.parameters
    ? findBijectionProblems(option.text ?? "", option.parameters, path)
    : []),
  ...Object.entries(option.parameters ?? {}).flatMap(([key, nested]) =>
    findValueRuleProblems(nested, `${path}.parameters.${key}`),
  ),
];

const findParameterProblems = (parameter, path) => [
  ...findValueRuleProblems(parameter, path),
  ...(parameter.type === "select"
    ? parameter.options.flatMap((option, index) =>
        findOptionProblems(option, `${path}.options[${index}]`),
      )
    : []),
];

// Parameter values are one flat map, so a nested key names one value only.
const findKeyCollisions = (parameters, path) => {
  const topKeys = Object.keys(parameters);
  const owners = new Map();

  return Object.entries(parameters).flatMap(([key, parameter]) => {
    const nestedKeys = new Set(
      (parameter.options ?? []).flatMap((option) =>
        Object.keys(option.parameters ?? {}),
      ),
    );

    return [...nestedKeys].flatMap((nestedKey) => {
      const owner = topKeys.includes(nestedKey)
        ? nestedKey
        : owners.get(nestedKey);
      owners.set(nestedKey, key);
      return owner === undefined
        ? []
        : [
            `"${path}.${key}" nests "${nestedKey}", which "${owner}" already names`,
          ];
    });
  });
};

const findScopeProblems = ({ level, match, deduplicateByCode }, path) =>
  level === "agreement" && (match || deduplicateByCode !== undefined)
    ? [`"${path}" must not match subjects for an agreement-wide template`]
    : [];

const findFlagProblems = (template, path) => [
  ...(template.mandatory && !template.includedByDefault
    ? [`"${path}" is mandatory, so must be included by default`]
    : []),
  ...(template.allowMultiple && template.mandatory
    ? [`"${path}" allows multiple, so must not be mandatory`]
    : []),
  ...(template.editable === false && Object.keys(template.parameters).length
    ? [`"${path}" is not editable, so must have no parameters`]
    : []),
];

const findTemplateProblems = (template, index, categoryCodes) => {
  const path = `templates[${index}]`;
  const parametersPath = `${path}.parameters`;

  return [
    ...(categoryCodes.has(template.category)
      ? []
      : [
          `"${path}.category" ("${template.category}") does not match any category`,
        ]),
    ...findScopeProblems(template.scope, `${path}.scope`),
    ...findFlagProblems(template, path),
    ...findExpressionProblems(template.condition, `${path}.condition`),
    ...findComponentProblems(template.components, `${path}.components`),
    ...findBijectionProblems(
      template.components,
      template.parameters,
      `${path}.components`,
    ),
    ...Object.entries(template.parameters).flatMap(([key, parameter]) =>
      findParameterProblems(parameter, `${parametersPath}.${key}`),
    ),
    ...findKeyCollisions(template.parameters, parametersPath),
  ];
};

const findReferenceProblems = ({
  categories,
  templates,
  subjectLabels,
  subjectLocations,
}) => {
  const categoryCodes = new Set(categories.map(({ code }) => code));

  return [
    ...findExpressionProblems(subjectLabels?.action, "subjectLabels.action"),
    ...findExpressionProblems(subjectLabels?.item, "subjectLabels.item"),
    ...findExpressionProblems(
      subjectLocations?.action?.location,
      "subjectLocations.action.location",
    ),
    ...findExpressionProblems(
      subjectLocations?.item?.location,
      "subjectLocations.item.location",
    ),
    ...templates.flatMap((template, index) =>
      findTemplateProblems(template, index, categoryCodes),
    ),
  ];
};

const invalid = (code, problems) =>
  Boom.badImplementation(
    `Invalid requirements definition "${code}": ${problems.join(", ")}`,
  );

// badImplementation, not badRequest: a broken definition is a configuration
// defect, never something a caller supplied.
export const validateRequirementsDefinition = (definition) => {
  const { configVersion, ...producerDefinition } = definition;
  const { value, error } = requirementsDefinitionSchema.validate(
    producerDefinition,
    { abortEarly: false },
  );

  if (error) {
    throw invalid(
      definition?.code,
      error.details.map(({ message }) => message),
    );
  }

  const problems = findReferenceProblems(value);

  if (problems.length > 0) {
    throw invalid(value.code, problems);
  }

  return { ...value, configVersion };
};
