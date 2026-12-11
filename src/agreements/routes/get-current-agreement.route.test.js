import hapi from "@hapi/hapi";
import { describe, expect, it, vi } from "vitest";
import { getCurrentAgreementPageModelUseCase } from "../use-cases/get-current-agreement-page-model.use-case.js";
import { getCurrentAgreementRoute } from "./get-current-agreement.route.js";

vi.mock("../use-cases/get-current-agreement-page-model.use-case.js");

describe("Current Agreement route", () => {
  it("returns the current page model at the existing external URL", async () => {
    const server = hapi.server();
    server.route(getCurrentAgreementRoute);
    const pageModel = {
      agreement: {
        agreementNumber: "PMF123",
        code: "pigs-might-fly",
        clientRef: "client",
        identifiers: { sbi: "900000012" },
        state: "offered",
        version: 1,
      },
      page: { name: "offered", title: "Review your agreement offer" },
      components: [
        {
          component: "grid-row",
          components: [
            {
              component: "grid-column",
              components: [{ component: "heading", text: "Offer" }],
            },
          ],
        },
      ],
    };
    getCurrentAgreementPageModelUseCase.mockResolvedValue({
      agreement: { agreementNumber: "PMF123", version: 1 },
      pageModel,
      etag: '"PMF123:1:1.2.0"',
    });

    const response = await server.inject({
      method: "GET",
      url: "/agreements/current?mode=print",
      headers: {
        "x-agreement-code": "pigs-might-fly",
        "x-agreement-client-ref": "client",
        "x-agreement-sbi": "900000012",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers.etag).toBe('"PMF123:1:1.2.0"');
    expect(response.result).toEqual(pageModel);
    expect(getCurrentAgreementPageModelUseCase).toHaveBeenCalledWith({
      code: "pigs-might-fly",
      clientRef: "client",
      sbi: "900000012",
      mode: "print",
    });
  });

  it("looks up a farm-payments caller under the frps-private-beta grant code (FGP-1706)", async () => {
    const server = hapi.server();
    server.route(getCurrentAgreementRoute);
    getCurrentAgreementPageModelUseCase.mockResolvedValue({
      agreement: { agreementNumber: "FPTT123", version: 1 },
      pageModel: {
        agreement: {
          agreementNumber: "FPTT123",
          code: "frps-private-beta",
          clientRef: "client",
          identifiers: { sbi: "900000012" },
          state: "offered",
          version: 1,
        },
        page: { name: "offered", title: "Review your agreement offer" },
        components: [],
      },
      etag: '"FPTT123:1:1.0.0"',
    });

    const response = await server.inject({
      method: "GET",
      url: "/agreements/current",
      headers: {
        "x-agreement-code": "farm-payments",
        "x-agreement-client-ref": "client",
        "x-agreement-sbi": "900000012",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(getCurrentAgreementPageModelUseCase).toHaveBeenCalledWith({
      code: "frps-private-beta",
      clientRef: "client",
      sbi: "900000012",
      mode: "view",
    });
  });

  it("requires the Agreement identity headers", async () => {
    const server = hapi.server();
    server.route(getCurrentAgreementRoute);

    const response = await server.inject("/agreements/current");

    expect(response.statusCode).toBe(400);
  });
});
