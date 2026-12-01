import { randomInt } from "node:crypto";

const validatePrefix = (prefix) => {
  if (!prefix || typeof prefix !== "string") {
    throw new Error("Agreement number prefix is required");
  }
};

const MAX_SUFFIX_LENGTH = 14;

const validateSuffixLength = (suffixLength) => {
  if (
    !Number.isInteger(suffixLength) ||
    suffixLength < 1 ||
    suffixLength > MAX_SUFFIX_LENGTH
  ) {
    throw new Error(
      `suffixLength must be an integer between 1 and ${MAX_SUFFIX_LENGTH}`,
    );
  }
};

const resolveSuffixBounds = ({ suffixLength, range }) => {
  const defaultMin = 10 ** (suffixLength - 1);
  const defaultMax = 10 ** suffixLength - 1;

  if (!range) {
    return { min: defaultMin, maxExclusive: defaultMax + 1 };
  }

  const { min, max } = range;
  if (
    !Number.isInteger(min) ||
    !Number.isInteger(max) ||
    min < defaultMin ||
    max > defaultMax ||
    min > max
  ) {
    throw new Error(
      `agreementNumberRange must satisfy ${defaultMin} <= min <= max <= ${defaultMax}`,
    );
  }

  return { min, maxExclusive: max + 1 };
};

export const generateAgreementNumber = ({
  prefix,
  suffixLength = 9,
  range,
}) => {
  validatePrefix(prefix);
  validateSuffixLength(suffixLength);
  const { min, maxExclusive } = resolveSuffixBounds({ suffixLength, range });
  const suffix = randomInt(min, maxExclusive);

  return `${prefix}${suffix}`;
};
