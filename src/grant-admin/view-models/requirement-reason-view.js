// The reason box a change form shows, labelled as the grant configures it;
// null when the change asks for no reason.
export const toReasonView = (comment) =>
  comment && {
    label: comment.mandatory ? comment.label : `${comment.label} (optional)`,
    hint: comment.helpText,
  };
