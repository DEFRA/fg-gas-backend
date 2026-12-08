import Boom from "@hapi/boom";
import { describe, expect, it, vi } from "vitest";
import { buildAgreementPageModel } from "../services/build-agreement-page-model.js";
import { getCurrentAgreementPageModelUseCase } from "./get-current-agreement-page-model.use-case.js";
import { loadApplicantAgreementContext } from "./load-current-agreement-context.js";

vi.mock("../../events/write-audit-event.js");
vi.mock("../services/build-agreement-page-model.js");
vi.mock("./load-current-agreement-context.js");

describe("getCurrentAgreementPageModelUseCase", () => {
  it("renders the page for the Agreement lifecycle state", async () => {
    const agreement = {
      agreementNumber: "PMF123",
      state: "offered",
      version: 1,
    };
    const agreementDefinition = {
      resolvePageForState: vi.fn().mockReturnValue({ pageId: "offer" }),
    };
    const pageModel = { agreement: { agreementNumber: "PMF123" } };
    loadApplicantAgreementContext.mockResolvedValue({
      agreement,
      agreementDefinition,
    });
    buildAgreementPageModel.mockResolvedValue(pageModel);

    await expect(
      getCurrentAgreementPageModelUseCase({ agreementNumber: "PMF123" }),
    ).resolves.toEqual({ agreement, pageModel });
    expect(buildAgreementPageModel).toHaveBeenCalledWith({
      agreement,
      agreementDefinition,
      page: "offer",
      mode: "view",
    });
  });

  it("answers an agreement the applicant may not see as not found, without rendering it", async () => {
    loadApplicantAgreementContext.mockRejectedValue(
      Boom.notFound("Agreement not found"),
    );
    buildAgreementPageModel.mockClear();

    await expect(
      getCurrentAgreementPageModelUseCase({ agreementNumber: "PMF123" }),
    ).rejects.toMatchObject({ output: { statusCode: 404 } });
    expect(buildAgreementPageModel).not.toHaveBeenCalled();
  });
});
