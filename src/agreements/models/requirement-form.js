import Boom from "@hapi/boom";
import { refusal, requirementErrorCodes } from "./requirement-refusals.js";

const { INVALID_REQUIREMENT_PARAMETERS } = requirementErrorCodes;

// Which field is refused and why, with the facts needed to say so; Grant Ops'
// sentences are worded from these at the edge.
export const fieldError = (field, problem, facts = {}) => ({
  fieldErrors: [{ field, problem, ...facts }],
});

// A form's problems are each a refusal, or null. They are answered together,
// in the order the form shows their fields, under the first one's code.
export const assertForm = (...problems) => {
  const [first, ...rest] = problems.filter(Boolean);

  if (first) {
    first.output.payload.fieldErrors = [first, ...rest].flatMap(
      (problem) => problem.output.payload.fieldErrors,
    );
    throw first;
  }
};

const missingProblem = ({ field, parameter }) => ({
  field,
  problem: "missing",
  label: parameter.label,
  type: parameter.type,
  ...(parameter.minSelected !== undefined && {
    minSelected: parameter.minSelected,
  }),
});

const valueProblem = ({ field, parameter, problem }) => ({
  field,
  problem: "invalid",
  reason: problem,
  ...(parameter && { label: parameter.label }),
});

// Content an operator saves is always complete. Each field error is against
// the field it is about; keys that are no parameter come last.
export const valuesProblem = (template, rendered) => {
  const fields = template.fieldsInOrder();
  const position = ({ field }) =>
    fields.includes(field) ? fields.indexOf(field) : fields.length;
  const fieldErrors = [
    ...rendered.missing.map(missingProblem),
    ...rendered.errors.map(valueProblem),
  ].toSorted((a, b) => position(a) - position(b));

  return fieldErrors.length > 0
    ? refusal(
        Boom.badData("The requirement's values are not valid"),
        INVALID_REQUIREMENT_PARAMETERS,
        { fieldErrors },
      )
    : null;
};
