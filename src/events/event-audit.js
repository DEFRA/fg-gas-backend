import { config } from "../common/config.js";

// One audit predicate for the record link and the stamp backfill, keyed on target topic.

// A getter, not captured at import: tests mock config per suite.
const auditTopicArn = () => config?.sns?.auditTopicArn ?? null;

// Compared by topic name, not ARN: account ids differ between environments.
const topicName = (arn) =>
  typeof arn === "string" ? arn.slice(arn.lastIndexOf(":") + 1) : null;

export const isAuditTarget = (target) => {
  const name = topicName(auditTopicArn());

  return Boolean(name) && topicName(target) === name;
};
