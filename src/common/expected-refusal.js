// A refusal the caller is expected to meet and explain, logged as one line at
// info rather than as a failure.
export const asExpectedRefusal = (boom) => {
  boom.data = { ...boom.data, logLevel: "info" };
  return boom;
};
