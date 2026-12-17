import Boom from "@hapi/boom";
import addFormats from "ajv-formats";
import Ajv2020 from "ajv/dist/2020.js";
import { decimalPlaces } from "../../common/decimal-places.js";

const fieldNamesSchema = {
  type: "array",
  items: { type: "string" },
  minItems: 1,
  uniqueItems: true,
};

const addListKeywords = (ajv) => {
  // Custom keyword to refuse entries that share the same values for the named fields
  ajv.addKeyword({
    keyword: "fgUniqueBy",
    type: "array",
    schemaType: "array",
    metaSchema: fieldNamesSchema,
    compile: (fields, parentSchema, { schemaEnv, errSchemaPath }) => {
      assertFieldsDeclared(
        "fgUniqueBy",
        errSchemaPath.split("/").at(-1),
        resolveEntry(parentSchema, schemaEnv.root.schema),
        fields,
      );

      return (entries) =>
        new Set(entries.map((entry) => entryKey(entry, fields))).size ===
        entries.length;
    },
    error: {
      message: (cxt) =>
        `must not have entries with the same ${cxt.schema.join(", ")}`,
    },
  });

  // Custom keyword to check every entry in one list matches an entry in another
  ajv.addKeyword({
    keyword: "fgReferences",
    type: "object",
    schemaType: "array",
    metaSchema: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          from: { type: "string" },
          to: { type: "string" },
          fields: {
            type: "object",
            minProperties: 1,
            additionalProperties: { type: "string" },
          },
        },
        required: ["from", "to", "fields"],
        additionalProperties: false,
      },
    },
    compile: (references, parentSchema, { schemaEnv }) => {
      references.forEach((reference) =>
        assertReferenceDeclared(reference, parentSchema, schemaEnv.root.schema),
      );

      const validate = (data) => {
        validate.errors = references
          .filter((reference) => !isResolved(reference, data))
          .map(toReferenceError);

        return validate.errors.length === 0;
      };

      return validate;
    },
  });
};

const createAnswersValidator = () => {
  const ajv = new Ajv2020({
    strict: true,
    allErrors: true,
    useDefaults: true,
    verbose: true,
    removeAdditional: true,
  });

  // Custom keyword to check sum of fields equals a target field exactly
  ajv.addKeyword({
    keyword: "fgSumEquals",
    type: "object",
    schemaType: "object",
    validate: (keywordSchema, data) => {
      const sum = sumFields(data, keywordSchema.fields);
      const target = data[keywordSchema.targetField];
      return Math.abs(sum - target) < floatTolerance(sum, target);
    },
    error: {
      message: (cxt) => {
        const { schema: keywordSchema } = cxt;
        return `fgSumEquals validation failed: sum of fields ${keywordSchema.fields.join(", ")} must equal ${keywordSchema.targetField}`;
      },
    },
  });

  // Custom keyword to check sum of fields is greater than or equal to a literal minimum
  ajv.addKeyword({
    keyword: "fgSumMin",
    type: "object",
    schemaType: "object",
    validate: (keywordSchema, data) => {
      const sum = sumFields(data, keywordSchema.fields);
      const { minimum } = keywordSchema;
      return sum + floatTolerance(sum, minimum) >= minimum;
    },
    error: {
      message: (cxt) => {
        const { schema: keywordSchema } = cxt;
        return `fgSumMin validation failed: sum of fields ${keywordSchema.fields.join(", ")} must be greater than or equal to ${keywordSchema.minimum}`;
      },
    },
  });

  // Custom keyword to check sum of fields is less than or equal to a target field
  ajv.addKeyword({
    keyword: "fgSumMax",
    type: "object",
    schemaType: "object",
    validate: (keywordSchema, data) => {
      const sum = sumFields(data, keywordSchema.fields);
      const target = data[keywordSchema.targetField];
      return sum <= target + floatTolerance(sum, target);
    },
    error: {
      message: (cxt) => {
        const { schema: keywordSchema } = cxt;
        return `fgSumMax validation failed: sum of fields ${keywordSchema.fields.join(", ")} must be less than or equal to ${keywordSchema.targetField}`;
      },
    },
  });

  // Custom keyword to cap decimal places; multipleOf is unreliable with floats
  ajv.addKeyword({
    keyword: "fgMaxDecimalPlaces",
    type: "number",
    schemaType: "number",
    metaSchema: { type: "integer", minimum: 0 },
    validate: (maximum, data) => decimalPlaces(data) <= maximum,
    error: {
      message: (cxt) => `must have at most ${cxt.schema} decimal places`,
    },
  });

  addListKeywords(ajv);

  addFormats(ajv, ["date-time", "date", "time", "duration", "email", "uri"]);

  return ajv;
};

// Throws as answers validation would on a schema it cannot use, so a grant
// definition can be checked before any answers arrive.
export const compileAnswersSchema = (schema) =>
  createAnswersValidator().compile(schema);

export const validateAnswersAgainstSchema = (clientRef, schema, answers) => {
  const ajv = createAnswersValidator();

  // Ajv strips unknown fields and mutates the original
  const clonedAnswers = structuredClone(answers);

  let valid;
  try {
    valid = ajv.validate(schema, clonedAnswers);
  } catch (error) {
    throw Boom.badRequest(
      `Application with clientRef "${clientRef}" cannot be validated: ${error.message}`,
    );
  }

  if (!valid) {
    const errors = ajv.errorsText().replaceAll("data/", "");
    throw Boom.badRequest(
      `Application with clientRef "${clientRef}" has invalid answers: ${errors}`,
    );
  }

  return clonedAnswers;
};

const resolveFieldSum = (data, field) => {
  const arraySep = field.indexOf("[].");
  if (arraySep === -1) {
    return Number(data[field]) || 0;
  }
  const arrayField = field.slice(0, arraySep);
  const itemField = field.slice(arraySep + "[].".length);
  const arr = data[arrayField];
  if (!Array.isArray(arr)) {
    return 0;
  }
  return arr.reduce((acc, item) => acc + (Number(item?.[itemField]) || 0), 0);
};

const sumFields = (data, fields) =>
  fields.reduce((acc, field) => acc + resolveFieldSum(data, field), 0);

// Scaled relative tolerance for comparing floating-point sums.
// Number.EPSILON is the spacing around 1; at larger magnitudes we need to scale it,
// otherwise e.g. 8.5 + 4.2 fails equality with 12.7 even though they're "the same".
const floatTolerance = (...values) =>
  Number.EPSILON * 16 * Math.max(1, ...values.map(Math.abs));

const definitionAt = (root, ref) => {
  const [base, ...path] = ref.split("/");
  const definition =
    base === "#"
      ? path
          .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
          .reduce((node, part) => node?.[part], root)
      : undefined;

  if (definition === undefined) {
    throw new Error(`cannot resolve $ref: ${ref}`);
  }

  return definition;
};

const resolveRef = (schema, root) =>
  schema?.$ref
    ? { ...resolveRef(definitionAt(root, schema.$ref), root), ...schema }
    : schema;

const resolveEntry = ({ items }, root) => resolveRef(items, root);

const assertFieldsDeclared = (keyword, list, entry, fields) => {
  const declared = entry?.properties ?? {};
  const undeclared = fields.filter((field) => !Object.hasOwn(declared, field));

  if (undeclared.length > 0) {
    throw new Error(
      `${keyword} names fields that ${list} entries do not declare: ${undeclared.join(", ")}`,
    );
  }
};

const assertReferenceDeclared = (
  { from, to, fields },
  { properties = {} },
  root,
) => {
  const namedFields = [
    [from, Object.keys(fields)],
    [to, Object.values(fields)],
  ];

  for (const [name, names] of namedFields) {
    if (!Object.hasOwn(properties, name)) {
      throw new Error(`fgReferences names an undeclared list: ${name}`);
    }

    const list = resolveRef(properties[name], root);

    if (list.type !== "array") {
      throw new Error(
        `fgReferences names a question that is not a list: ${name}`,
      );
    }

    assertFieldsDeclared("fgReferences", name, resolveEntry(list, root), names);
  }
};

const entryKey = (entry, fields) =>
  JSON.stringify(fields.map((field) => entry?.[field]));

const hasFields = (entry, fields) =>
  fields.every((field) => (entry?.[field] ?? null) !== null);

const listEntries = (list) => (Array.isArray(list) ? list : []);

const isResolved = ({ from, to, fields }, data) => {
  const fromFields = Object.keys(fields);
  const toFields = Object.values(fields);
  const targets = new Set(
    listEntries(data[to])
      .filter((entry) => hasFields(entry, toFields))
      .map((entry) => entryKey(entry, toFields)),
  );

  return listEntries(data[from]).every(
    (entry) =>
      hasFields(entry, fromFields) && targets.has(entryKey(entry, fromFields)),
  );
};

const describeFields = (fields) =>
  Object.entries(fields)
    .map(([field, target]) => `${field} = ${target}`)
    .join(", ");

const toReferenceError = ({ from, to, fields }) => ({
  keyword: "fgReferences",
  params: { from, to, fields },
  message: `fgReferences validation failed: every entry in ${from} must match an entry in ${to} by ${describeFields(fields)}`,
});
