import { decimalPlaces } from "../../../common/decimal-places.js";

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

// 29 February is a valid recurring date, so months have a leap year's days.
const LEAP_YEAR = 2024;

const daysInMonth = (month) =>
  new Date(Date.UTC(LEAP_YEAR, month, 0)).getUTCDate();

const PLACEHOLDER_DELIMITER = /\{\{|\}\}/;

const isCalendarDate = (value) => {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
};

const hasDayAndMonth = (value) =>
  value !== null &&
  typeof value === "object" &&
  Number.isInteger(value.month) &&
  Number.isInteger(value.day);

const isDayMonth = (value) =>
  hasDayAndMonth(value) &&
  value.month >= 1 &&
  value.month <= MONTHS.length &&
  value.day >= 1 &&
  value.day <= daysInMonth(value.month);

const firstProblem = (checks) => checks.find(([failed]) => failed)?.[1] ?? null;

const textProblem = (definition, value) => {
  if (typeof value !== "string") {
    return "must be text";
  }

  const { minLength = 0, maxLength = Infinity, pattern } = definition;
  return firstProblem([
    [PLACEHOLDER_DELIMITER.test(value), "must not contain {{ or }}"],
    [value.length < minLength, `must be ${minLength} characters or more`],
    [value.length > maxLength, `must be ${maxLength} characters or fewer`],
    [
      pattern !== undefined && !new RegExp(pattern).test(value),
      "is not in the expected format",
    ],
  ]);
};

// A percentage sign sits against its number; any other unit is a word apart.
const withUnit = (number, unit) => {
  if (unit === undefined) {
    return `${number}`;
  }

  return unit === "%" ? `${number}%` : `${number} ${unit}`;
};

const numberRangeProblem = ({ min, max, unit }) => {
  if (min !== undefined && max !== undefined) {
    return `must be between ${min} and ${withUnit(max, unit)}`;
  }

  return min === undefined
    ? `must be ${withUnit(max, unit)} or less`
    : `must be ${withUnit(min, unit)} or more`;
};

const numberProblem = (definition, value) => {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "must be a number";
  }

  const { min = -Infinity, max = Infinity, decimalPlaces: places } = definition;
  return firstProblem([
    [value < min || value > max, numberRangeProblem(definition)],
    [
      places !== undefined && decimalPlaces(value) > places,
      places === 0
        ? "must be a whole number"
        : `must have ${places} decimal places or fewer`,
    ],
  ]);
};

const dateRangeProblem = ({ min, max }) => {
  if (min !== undefined && max !== undefined) {
    return `must be between ${formatDate(min)} and ${formatDate(max)}`;
  }

  return min === undefined
    ? `must be on or before ${formatDate(max)}`
    : `must be on or after ${formatDate(min)}`;
};

const dateProblem = (definition, value) => {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !isCalendarDate(value)
  ) {
    return "must be a real date";
  }
  const { min, max } = definition;
  const outOfRange =
    (min !== undefined && value < min) || (max !== undefined && value > max);

  return outOfRange ? dateRangeProblem(definition) : null;
};

const dayMonthProblem = (_definition, value) =>
  isDayMonth(value) ? null : "must be a real date";

const findOption = (definition, value) =>
  definition.options.find((option) => option.value === value);

// Unknown values sort last, where the problem check still sees them.
const optionIndex = (definition, value) => {
  const index = definition.options.findIndex(
    (option) => option.value === value,
  );
  return index === -1 ? definition.options.length : index;
};

const selectProblem = (definition, value) =>
  findOption(definition, value) ? null : "must be one of the options";

const selectionCountProblem = (definition, count) => {
  if (count < (definition.minSelected ?? 0)) {
    return `must have ${definition.minSelected} or more selected`;
  }

  return count > (definition.maxSelected ?? Infinity)
    ? `must have ${definition.maxSelected} or fewer selected`
    : null;
};

const multiselectProblem = (definition, value) => {
  if (
    !Array.isArray(value) ||
    new Set(value).size !== value.length ||
    !value.every((item) => findOption(definition, item))
  ) {
    return "must be a selection of the options";
  }

  return selectionCountProblem(definition, value.length);
};

const formatDate = (value) => {
  const [year, month, day] = value.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
};

const trimText = (value) => value.replace(/\r\n?/g, "\n").trim();

// A readable list, "a, b and c", unless the template sets its own separators;
// a separator set alone also goes before the last item.
const joinSelection = (
  texts,
  { separator, lastSeparator = separator ?? " and " },
) => {
  if (texts.length < 2) {
    return texts.join("");
  }

  return `${texts.slice(0, -1).join(separator ?? ", ")}${lastSeparator}${texts.at(-1)}`;
};

const textType = {
  normalise: (_definition, value) =>
    typeof value === "string" ? trimText(value) : value,
  problem: textProblem,
  format: (_definition, value) => value,
};

// Each type answers whether a value is empty, what is wrong with a present
// one, and the clause text it contributes. Values arrive already normalised.
const parameterTypes = {
  text: textType,
  textarea: textType,
  number: {
    normalise: (_definition, value) => value,
    problem: numberProblem,
    format: (_definition, value) => String(value),
  },
  date: {
    normalise: (_definition, value) => value,
    problem: dateProblem,
    format: (_definition, value) => formatDate(value),
  },
  dayMonth: {
    normalise: (_definition, value) =>
      hasDayAndMonth(value) ? { day: value.day, month: value.month } : value,
    problem: dayMonthProblem,
    format: (_definition, { day, month }) => `${day} ${MONTHS[month - 1]}`,
  },
  select: {
    normalise: (_definition, value) => value,
    problem: selectProblem,
    format: (definition, value) => {
      const option = findOption(definition, value);
      return option.text ?? option.label;
    },
  },
  multiselect: {
    normalise: (definition, value) =>
      Array.isArray(value)
        ? value.toSorted(
            (a, b) => optionIndex(definition, a) - optionIndex(definition, b),
          )
        : value,
    problem: multiselectProblem,
    format: (definition, value) =>
      joinSelection(
        value.map((item) => findOption(definition, item).text),
        definition,
      ),
  },
};

export const isEmptyValue = (value) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

export const normaliseParameterValue = (definition, value) =>
  parameterTypes[definition.type].normalise(definition, value);

// Null when the present value is acceptable for its parameter.
export const findParameterValueProblem = (definition, value) =>
  parameterTypes[definition.type].problem(definition, value);

export const formatParameterValue = (definition, value) =>
  parameterTypes[definition.type].format(definition, value);

// The select option whose nested parameters are active for this value.
export const selectedOption = (definition, value) =>
  definition.type === "select" ? findOption(definition, value) : undefined;
