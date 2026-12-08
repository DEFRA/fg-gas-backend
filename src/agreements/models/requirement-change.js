export const optional = (key, value) =>
  value === undefined ? {} : { [key]: value };

export const copyActor = (actor) => actor && { id: actor.id, name: actor.name };

const copyValues = (values) =>
  values && {
    before: structuredClone(values.before),
    after: structuredClone(values.after),
  };

// A change entry is held as it is stored.
export const copyChange = (entry) => ({
  revision: entry.revision,
  action: entry.action,
  actor: copyActor(entry.actor),
  timestamp: entry.timestamp,
  ...optional("values", copyValues(entry.values)),
  ...optional("note", entry.note),
  ...optional("subjectRefs", entry.subjectRefs && [...entry.subjectRefs]),
  ...optional("splitRequirementId", entry.splitRequirementId),
  ...optional("splitFromId", entry.splitFromId),
});

export const changeEntry = ({
  revision,
  action,
  actor,
  at,
  values,
  note,
  details,
}) => ({
  revision,
  action,
  actor,
  timestamp: at,
  ...optional("values", values),
  ...optional("note", note),
  ...details,
});
