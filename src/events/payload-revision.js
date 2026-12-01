// Moved on by every edit, purge and redrive, so an editor opened before one is
// refused. Absent on a row none has touched, which is revision 0.
export const payloadRevisionOf = ({ payloadRevision = 0 }) => {
  if (!Number.isInteger(payloadRevision)) {
    throw new TypeError("Payload revision is not an integer");
  }

  return payloadRevision;
};

const STORED = "$payloadRevision";

// For an update pipeline. No default, so a revision that is neither a number
// nor absent fails the write.
export const nextRevision = {
  $switch: {
    branches: [
      {
        case: { $isNumber: STORED },
        then: { $add: [STORED, 1] },
      },
      { case: { $eq: [{ $type: STORED }, "missing"] }, then: 1 },
    ],
  },
};
