import { describe, expect, it, vi } from "vitest";
import { isAuditTarget } from "./event-audit.js";

// Inlined rather than referencing the constant below: `vi.mock` is hoisted
// above every declaration in this file.
vi.mock("../common/config.js", () => ({
  config: {
    sns: {
      auditTopicArn:
        "arn:aws:sns:eu-west-2:000000000000:gas__sns__audit_topic_arn",
    },
  },
}));

const ARN = "arn:aws:sns:eu-west-2:000000000000:gas__sns__audit_topic_arn";
const OTHER_ARN =
  "arn:aws:sns:eu-west-2:000000000000:gas__sns__create_new_case.fifo";

describe("isAuditTarget", () => {
  it("recognises the topic under a different account id", () => {
    expect(
      isAuditTarget(
        "arn:aws:sns:eu-west-2:332499610595:gas__sns__audit_topic_arn",
      ),
    ).toBe(true);
  });

  it("recognises the topic write-audit-event.js addresses", () => {
    expect(isAuditTarget(ARN)).toBe(true);
  });

  it.each([OTHER_ARN, "internal:message-bus", null, undefined, ""])(
    "does not recognise %p",
    (target) => {
      expect(isAuditTarget(target)).toBe(false);
    },
  );
});
