import Boom from "@hapi/boom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildAgreementDocumentPageModel } from "../services/build-agreement-page-model.js";
import { getAgreementDocumentPageModelUseCase } from "./get-agreement-document-page-model.use-case.js";
import {
  loadApplicantAgreementContext,
  loadCurrentAgreementContext,
} from "./load-current-agreement-context.js";
import { loadAgreementDocument } from "./load-current-agreement.js";

vi.mock("../../common/logger.js");
vi.mock("../../events/write-audit-event.js");
vi.mock("../services/build-agreement-page-model.js");
vi.mock("./load-current-agreement-context.js");
vi.mock("./load-current-agreement.js", async (importOriginal) => ({
  ...(await importOriginal()),
  loadAgreementDocument: vi.fn(),
}));

const agreement = {
  agreementNumber: "PMF123",
  state: "draft",
  version: 1,
  identifiers: { sbi: "900000013" },
};
const pageModel = { agreement: { agreementNumber: "PMF123" } };

const agreementDefinition = {};
const context = { agreementDefinition, etag: '"PMF123:1:1.0.0"' };

describe("getAgreementDocumentPageModelUseCase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadAgreementDocument.mockResolvedValue(agreement);
    buildAgreementDocumentPageModel.mockResolvedValue(pageModel);
  });

  it("hides an agreement the applicant may not see", async () => {
    loadApplicantAgreementContext.mockRejectedValue(
      Boom.notFound("Agreement not found"),
    );

    await expect(
      getAgreementDocumentPageModelUseCase({
        agreementNumber: "PMF123",
        access: { source: "defra", sbi: "900000013" },
      }),
    ).rejects.toMatchObject({ output: { statusCode: 404 } });
    expect(loadApplicantAgreementContext).toHaveBeenCalledWith({ agreement });
    expect(buildAgreementDocumentPageModel).not.toHaveBeenCalled();
  });

  it("shows an agreement in any state to staff", async () => {
    loadCurrentAgreementContext.mockResolvedValue(context);

    await expect(
      getAgreementDocumentPageModelUseCase({
        agreementNumber: "PMF123",
        access: { source: "entra", sbi: "900000013" },
      }),
    ).resolves.toEqual({ agreement, pageModel, etag: '"PMF123:1:1.0.0"' });
    expect(loadApplicantAgreementContext).not.toHaveBeenCalled();
    expect(buildAgreementDocumentPageModel).toHaveBeenCalledWith({
      agreement,
      agreementDefinition,
    });
  });

  it("shows the applicant an agreement they may see", async () => {
    loadApplicantAgreementContext.mockResolvedValue(context);

    await expect(
      getAgreementDocumentPageModelUseCase({
        agreementNumber: "PMF123",
        access: { source: "defra", sbi: "900000013" },
      }),
    ).resolves.toMatchObject({ pageModel });
    expect(loadApplicantAgreementContext).toHaveBeenCalledWith({ agreement });
  });
});
