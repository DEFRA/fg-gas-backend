// An agreement-wide requirement covers the one subject "agreement".
const coveredSubjects = ({ subjectRefs }) =>
  subjectRefs.length === 0 ? ["agreement"] : subjectRefs;

// Included requirements from one template may cover the same subject only
// when both are repeatable.
const overlaps = (existing, candidate) =>
  existing.id !== candidate.id &&
  existing.included &&
  existing.templateCode === candidate.templateCode &&
  !(existing.allowMultiple && candidate.allowMultiple) &&
  coveredSubjects(existing).some((subject) =>
    coveredSubjects(candidate).includes(subject),
  );

// The included requirement the candidate would overlap if it were included.
export const findOverlapping = (requirements, candidate) =>
  requirements.find((existing) => overlaps(existing, candidate));

// Which of the candidate's subjects the included requirements it would
// overlap cover.
export const overlappedSubjectRefs = (overlapping, candidate) =>
  candidate.subjectRefs.filter((ref) =>
    overlapping.some(({ subjectRefs }) => subjectRefs.includes(ref)),
  );

export const filterOverlapping = (requirements, candidate) =>
  requirements.filter((existing) => overlaps(existing, candidate));
