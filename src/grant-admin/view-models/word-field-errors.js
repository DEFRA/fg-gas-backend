// The sentences Grant Ops shows against each refused field, worded from the
// problem Agreements found and the page the form is drawn again from.

// A leading word in capitals, such as SSSI, keeps its case.
const lowerFirst = (text) => {
  const [firstWord] = text.split(" ");

  return firstWord.length > 1 && firstWord === firstWord.toUpperCase()
    ? text
    : text.charAt(0).toLowerCase() + text.slice(1);
};

const missingVerb = ({ type, minSelected }) => {
  if (type === "select") {
    return "Select";
  }

  if (type === "multiselect") {
    const least = Math.max(minSelected ?? 1, 1);
    return `Select at least ${least === 1 ? "one" : least}`;
  }

  return "Enter";
};

const sentences = {
  tooLong: ({ maxLength }) => `Reason must be ${maxLength} characters or fewer`,
  required: () => "Enter a reason",
  missing: (error) => `${missingVerb(error)} ${lowerFirst(error.label)}`,
  invalid: ({ field, label, reason }) =>
    label ? `${label} ${reason}` : `"${field}" ${reason}`,
  alreadyApplies: (_error, noun) =>
    `This requirement already applies to some of the selected ${noun.other}`,
  subjectsForAgreementWide: (_error, noun) =>
    `This requirement covers the whole agreement, so do not select ${noun.other}`,
  chooseSubjects: (_error, noun) =>
    `Select the ${noun.other} this requirement applies to`,
  chooseSubjectsToRemove: (_error, noun) =>
    `Select the ${noun.other} to remove it from`,
  keepSomeSubjects: (_error, noun) =>
    `Leave at least one ${noun.one} on the original requirement`,
  chooseSubjectsToSplit: (_error, noun) =>
    `Select the ${noun.other} that need different values`,
  unchangedValues: (_error, noun) =>
    `Change at least one value for the ${noun.other} you split off`,
};

// Subjects are named as the grant names those of the requirement, or of the
// template being added.
export const wordFieldErrors = (fieldErrors, page) => {
  const noun = (page.requirement ?? page.template).subjectNoun;

  return fieldErrors.map((error) => ({
    field: error.field,
    message: sentences[error.problem](error, noun),
  }));
};
