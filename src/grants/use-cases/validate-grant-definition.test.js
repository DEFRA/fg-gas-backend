import { readFileSync } from "node:fs";
import Boom from "@hapi/boom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../common/logger.js";
import { validateGrantDefinition } from "./validate-grant-definition.js";

vi.mock("../../common/logger.js");

const grantDefinition = {
  code: "woodland",
  metadata: { description: "Woodland", startDate: "2023-01-01T00:00:00Z" },
  actions: [],
  amendablePositions: [],
  phases: [
    {
      code: "PRE_AWARD",
      stages: [
        {
          code: "ASSESSMENT",
          statuses: [{ code: "APPLICATION_RECEIVED", validFrom: [] }],
        },
      ],
      questions: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
      },
    },
  ],
};

const readDefinition = (path) =>
  JSON.parse(readFileSync(new URL(`../../../${path}`, import.meta.url)));

const validate = (grant) =>
  validateGrantDefinition({
    definition: grant,
    grantCode: "woodland",
    version: "1.2.0",
  });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("validateGrantDefinition", () => {
  it("answers the grant built from the grant definition", () => {
    expect(validate(grantDefinition)).toMatchObject({
      code: "woodland",
      version: "1.2.0",
    });
  });

  it("accepts a grant definition naming who may change requirements", () => {
    const grant = {
      ...grantDefinition,
      requirements: { requiredRoles: { allOf: ["ROLE_REQS"] } },
    };

    expect(() => validate(grant)).not.toThrow();
  });

  it("rejects a grant definition with an unknown requirements setting", () => {
    const grant = {
      ...grantDefinition,
      requirements: { requiredRoles: { allOf: [] }, editors: ["someone"] },
    };

    expect(() => validate(grant)).toThrow(/editors/);
  });

  it("rejects a grant definition that cannot be built", () => {
    const grant = { code: "woodland" };

    expect(() => validate(grant)).toThrow();
  });

  it("logs and rejects a grant definition that points at no position", () => {
    const grant = {
      ...grantDefinition,
      amendablePositions: ["PRE_AWARD:ASSESSMENT:MISSING"],
    };

    expect(() => validate(grant)).toThrow(Boom.Boom);

    expect(logger.error).toHaveBeenCalledWith(
      { event: { action: "config-definition-check-failed" } },
      expect.stringContaining(
        'amendable position "PRE_AWARD:ASSESSMENT:MISSING"',
      ),
    );
  });

  it.each([
    "compose/seed/pigs-might-fly/1.0.0/gas/gas.json",
    "compose/seed/woodland/1.39.1/gas/gas.json",
    "test/fixtures/pmf-grant-definition.json",
    "test/fixtures/wmp/woodland.json",
    "test/fixtures/grasslands/grasslands.json",
  ])("accepts the grant definition in %s", (path) => {
    const grant = readDefinition(path);

    expect(() => validate(grant)).not.toThrow();
  });

  it("rejects a grant definition that runs a process GAS has no handler for", () => {
    const [phase] = grantDefinition.phases;
    const [stage] = phase.stages;
    const grant = {
      ...grantDefinition,
      phases: [
        {
          ...phase,
          stages: [
            {
              ...stage,
              statuses: [
                { code: "APPLICATION_RECEIVED", validFrom: [] },
                {
                  code: "IN_REVIEW",
                  validFrom: [
                    { code: "APPLICATION_RECEIVED", processes: ["UNHANDLED"] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    expect(() => validate(grant)).toThrow('runs unknown process "UNHANDLED"');
  });

  it("rejects a grant definition whose questions the answers validator cannot compile", () => {
    const [phase] = grantDefinition.phases;
    const grant = {
      ...grantDefinition,
      phases: [
        {
          ...phase,
          questions: { type: "object", unknownKeyword: true },
        },
      ],
    };

    expect(() => validate(grant)).toThrow(
      /questions cannot be compiled: .*unknownKeyword/,
    );
  });
});
