// How a requirement's subjects are named on Grant Ops' pages, from the
// agreement's subjects and the noun the grant gives them.

const plural = (count, one, other) => (count === 1 ? one : other);

// `A`, `A and B`, `A, B and C`.
const toListText = (items) =>
  items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const capitalise = (text) => text.charAt(0).toUpperCase() + text.slice(1);

const subjectsOf = (subjectRefs, subjects) =>
  subjectRefs.map((ref) => {
    const subject = subjects.find((candidate) => candidate.ref === ref);

    if (!subject) {
      throw new Error(`Subject ${ref} is not on the agreement`);
    }

    return subject;
  });

const allLocated = (covered) =>
  covered.every(({ location }) => location !== null);

const labelsOf = (covered) => covered.map(({ label }) => label).join("; ");

// The subjects by code, in the order the codes first appear.
const byCode = (covered) =>
  [...new Set(covered.map(({ code }) => code))].map((code) =>
    covered.filter((subject) => subject.code === code),
  );

const locationsOf = (covered) =>
  toListText(covered.map(({ location }) => location));

// One action across several places, when every subject has a place and all
// share a code.
const oneActionAt = (covered, noun) => {
  const groups =
    covered.length > 1 && allLocated(covered) ? byCode(covered) : [];

  if (groups.length !== 1) {
    return null;
  }

  const [only] = groups;
  const { code, description } = only[0];
  const action = description ? `${code} ${description}` : code;

  return `${action}, ${noun.other} ${locationsOf(only)}`;
};

// What a requirement applies to, in full: one label, one action across
// several places, or each label.
export const toAppliesTo = ({ subjectRefs, subjectNoun }, subjects) => {
  const covered = subjectsOf(subjectRefs, subjects);

  if (covered.length === 0) {
    return "Whole agreement";
  }

  return oneActionAt(covered, subjectNoun) ?? labelsOf(covered);
};

// What a requirement applies to, briefly: `ACT1 on <places> A and B`.
export const toShortSubject = ({ subjectRefs, subjectNoun }, subjects) => {
  const covered = subjectsOf(subjectRefs, subjects);

  if (covered.length === 0) {
    return "the whole agreement";
  }

  return allLocated(covered)
    ? byCode(covered)
        .map(
          (group) =>
            `${group[0].code} on ${plural(group.length, subjectNoun.one, subjectNoun.other)} ${locationsOf(group)}`,
        )
        .join("; ")
    : labelsOf(covered);
};

// Where a requirement applies, within it: `<places> A and B`, when its
// subjects share one code and the grant names them; else briefly.
export const toSubjectPlaces = (requirement, subjects) => {
  const covered = subjectsOf(requirement.subjectRefs, subjects);
  const noun = requirement.subjectNoun;
  const groups = allLocated(covered) ? byCode(covered) : [];

  return groups.length === 1
    ? `${plural(groups[0].length, noun.one, noun.other)} ${locationsOf(groups[0])}`
    : toShortSubject(requirement, subjects);
};

// Each subject as a checkbox names it, under a legend that already says what
// they are: `<Place> A` when every subject has a place and all share a code,
// else its label.
export const toSubjectChoices = ({ subjectRefs, subjectNoun }, subjects) => {
  const covered = subjectsOf(subjectRefs, subjects);
  const byPlace = allLocated(covered) && byCode(covered).length === 1;

  return covered.map((subject) => ({
    ref: subject.ref,
    text: byPlace
      ? `${capitalise(subjectNoun.one)} ${subject.location}`
      : subject.label,
  }));
};

export const toSubjectLabels = (subjectRefs, subjects) =>
  subjectsOf(subjectRefs, subjects).map(({ ref, label }) => ({
    ref,
    text: label,
  }));
