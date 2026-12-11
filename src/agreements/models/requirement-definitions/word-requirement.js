import { flattenComponentsToText, interpolate } from "./requirement-content.js";
import {
  findParameterValueProblem,
  formatParameterValue,
  isEmptyValue,
  normaliseParameterValue,
  selectedOption,
} from "./requirement-parameters.js";

// A nested parameter's field is named under the select that offers it.
const activeParameters = (parameters, values) =>
  Object.entries(parameters).flatMap(([key, parameter]) => [
    { key, parameter, field: key },
    ...Object.entries(
      selectedOption(parameter, values[key])?.parameters ?? {},
    ).map(([nestedKey, nested]) => ({
      key: nestedKey,
      parameter: nested,
      field: `${key}.${nestedKey}`,
    })),
  ]);

const readValue = (key, parameter, values) => {
  if (!Object.hasOwn(values, key)) {
    return undefined;
  }
  const value = normaliseParameterValue(parameter, values[key]);
  return isEmptyValue(value) ? undefined : value;
};

const readValues = (entries, values) =>
  Object.fromEntries(
    entries
      .map(({ key, parameter }) => [key, readValue(key, parameter, values)])
      .filter(([, value]) => value !== undefined),
  );

const topLevel = (parameters) =>
  Object.entries(parameters).map(([key, parameter]) => ({ key, parameter }));

// The select whose options offer a nested parameter; undefined for any other
// key.
export const findSelectKey = (parameters, key) =>
  Object.entries(parameters).find(([, parameter]) =>
    (parameter.options ?? []).some((option) =>
      Object.hasOwn(option.parameters ?? {}, key),
    ),
  )?.[0];

const isNestedKey = (parameters, key) =>
  findSelectKey(parameters, key) !== undefined;

// Normalises the values of the parameters the chosen options make active and
// drops the rest, so switching an option clears its nested values. Errors are
// values a parameter refuses, or keys no parameter has; missing are required
// parameters left empty. A parameter is null for an unknown key.
export const resolveParameterValues = (parameters, values) => {
  const active = activeParameters(
    parameters,
    readValues(topLevel(parameters), values),
  );
  const activeKeys = new Set(active.map(({ key }) => key));
  const resolved = readValues(active, values);

  const errors = [
    ...Object.keys(values)
      .filter((key) => !activeKeys.has(key) && !isNestedKey(parameters, key))
      .map((key) => ({
        key,
        field: key,
        parameter: null,
        problem: "is not a parameter of this requirement",
      })),
    ...active
      .filter(({ key }) => key in resolved)
      .map((entry) => ({
        ...entry,
        problem: findParameterValueProblem(
          entry.parameter,
          resolved[entry.key],
        ),
      }))
      .filter(({ problem }) => problem !== null),
  ];
  const missing = active.filter(
    ({ key, parameter }) => parameter.required && !(key in resolved),
  );

  return { values: resolved, errors, missing };
};

// The fields of the required values an operator still has to give, in
// template order.
export const findMissingValueFields = (template, parameterValues) =>
  resolveParameterValues(template.parameters, parameterValues).missing.map(
    ({ field }) => field,
  );

export const countMissingValues = (template, parameterValues) =>
  findMissingValueFields(template, parameterValues).length;

// Each parameter's field, nested ones after their select, in template order.
export const parameterFieldsInOrder = (parameters) =>
  Object.entries(parameters).flatMap(([key, parameter]) => [
    key,
    ...(parameter.options ?? []).flatMap((option) =>
      Object.keys(option.parameters ?? {}).map((nested) => `${key}.${nested}`),
    ),
  ]);

// A value as the wording gives it, without the words around it.
const wordValue = (parameter, value, values) => {
  const option = selectedOption(parameter, value);

  return option?.parameters && option.text !== undefined
    ? interpolate(option.text, expansionsFor(option.parameters, values))
    : formatParameterValue(parameter, value);
};

const expandParameter = (parameter, value, values) =>
  value === undefined
    ? ""
    : `${parameter.prefix ?? ""}${wordValue(parameter, value, values)}${parameter.suffix ?? ""}`;

const expansionsFor = (parameters, values) =>
  Object.fromEntries(
    Object.entries(parameters).map(([key, parameter]) => [
      key,
      expandParameter(parameter, values[key], values),
    ]),
  );

// Each top-level value given, in template order, as the wording gives it, so
// an option's text includes its nested values: a key and its text, such as
// `cattle and sheep`.
export const wordParameterValues = (template, parameterValues) => {
  const { values } = resolveParameterValues(
    template.parameters,
    parameterValues,
  );

  return topLevel(template.parameters)
    .filter(({ key }) => key in values)
    .map(({ key, parameter }) => ({
      key,
      text: wordValue(parameter, values[key], values),
    }));
};

const INCOMPLETE = { status: "incomplete", text: null, components: null };

const completeWording = (template, values) => {
  const components = interpolate(
    template.components,
    expansionsFor(template.parameters, values),
  );

  return {
    status: "complete",
    text: flattenComponentsToText(components),
    components,
  };
};

// The same template and values always give the same text and components.
export const wordRequirement = (template, parameterValues) => {
  const { values, errors, missing } = resolveParameterValues(
    template.parameters,
    parameterValues,
  );

  if (errors.length > 0 || missing.length > 0) {
    return { parameterValues: values, errors, missing, ...INCOMPLETE };
  }

  return {
    parameterValues: values,
    errors,
    missing,
    ...completeWording(template, values),
  };
};

// Values as stored were checked when they were saved, so they are worded
// without checking them again: incomplete only while a required one is empty.
export const renderRequirement = (template, parameterValues) => {
  const missing = activeParameters(template.parameters, parameterValues).some(
    ({ key, parameter }) =>
      parameter.required && !Object.hasOwn(parameterValues, key),
  );

  return missing ? INCOMPLETE : completeWording(template, parameterValues);
};

// The required values left empty, among those the chosen options make active.
export const missingParameterKeys = (parameters, values) =>
  resolveParameterValues(parameters, values).missing.map(({ key }) => key);

const defaultsOf = (parameters) =>
  Object.entries(parameters)
    .filter(([, parameter]) => !isEmptyValue(parameter.defaultValue))
    .map(([key, parameter]) => [key, parameter.defaultValue]);

// Top-level defaults, then the defaults of a defaulted option's parameters.
export const defaultParameterValues = (parameters) => {
  const values = Object.fromEntries(defaultsOf(parameters));
  const nested = Object.entries(parameters).flatMap(([key, parameter]) =>
    defaultsOf(selectedOption(parameter, values[key])?.parameters ?? {}),
  );

  return { ...values, ...Object.fromEntries(nested) };
};
