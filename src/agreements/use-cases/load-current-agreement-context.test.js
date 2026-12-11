import Boom from "@hapi/boom";
import { expect, it, vi } from "vitest";
import { loadDefinitionForAgreement } from "./load-agreement-definition.js";
import {
  loadApplicantAgreementContext,
  loadCurrentAgreementContext,
} from "./load-current-agreement-context.js";
import { loadCurrentAgreementByNumber } from "./load-current-agreement.js";

vi.mock("./load-agreement-definition.js");
vi.mock("./load-current-agreement.js");

it("returns the loaded Agreement with the definition it resolves to", async () => {
  const agreement = {
    agreementNumber: "PMF900000001",
    code: "pigs-might-fly",
    configVersion: "1.0.1",
    version: 1,
  };
  const agreementDefinition = { configVersion: "1.2.0" };
  loadCurrentAgreementByNumber.mockResolvedValue(agreement);
  loadDefinitionForAgreement.mockResolvedValue(agreementDefinition);

  await expect(
    loadCurrentAgreementContext({
      agreementNumber: agreement.agreementNumber,
    }),
  ).resolves.toEqual({
    agreement,
    agreementDefinition,
    etag: '"PMF900000001:1:1.2.0"',
  });
  expect(loadDefinitionForAgreement).toHaveBeenCalledWith(agreement);
});

it("answers an agreement the applicant may not see as not found", async () => {
  const agreement = {
    agreementNumber: "PMF900000001",
    state: "draft",
    version: 1,
  };
  const agreementDefinition = {
    configVersion: "1.2.0",
    assertApplicantVisible: vi.fn(() => {
      throw Boom.notFound("Agreement not found");
    }),
  };
  loadDefinitionForAgreement.mockResolvedValue(agreementDefinition);

  await expect(
    loadApplicantAgreementContext({ agreement }),
  ).rejects.toMatchObject({ output: { statusCode: 404 } });
  expect(agreementDefinition.assertApplicantVisible).toHaveBeenCalledWith(
    "draft",
  );
});

it("gives the applicant an agreement they may see", async () => {
  const agreement = {
    agreementNumber: "PMF900000001",
    state: "offered",
    version: 1,
  };
  const agreementDefinition = {
    configVersion: "1.2.0",
    assertApplicantVisible: vi.fn(),
  };
  loadDefinitionForAgreement.mockResolvedValue(agreementDefinition);

  await expect(
    loadApplicantAgreementContext({ agreement }),
  ).resolves.toMatchObject({ agreement, agreementDefinition });
});
