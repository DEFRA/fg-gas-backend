import Boom from "@hapi/boom";
import Wreck from "@hapi/wreck";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { wreck } from "../../common/wreck.js";
import { cwRequest } from "./cw-http.js";
import { withRequestContext } from "../../common/get-request-context.js";
import { EXPLORE_SERVICE_ACTOR } from "../explore/service-actor.js";
import { cwReadHeaders, queryCwExplore } from "./cw-explore.repository.js";

const OPERATOR_ID = "6f1c2b9e-3d4a-4e5f-8a7b-9c0d1e2f3a4b";

const { cwBackend } = vi.hoisted(() => ({
  cwBackend: { url: undefined, token: undefined },
}));

vi.mock("../../common/config.js", () => ({ config: { cwBackend } }));
vi.mock("../../common/logger.js");
vi.mock("../../common/wreck.js", () => ({
  wreck: { get: vi.fn(), post: vi.fn(), request: vi.fn(), read: vi.fn() },
}));

const failure = (promise) => promise.catch((error) => error);

beforeEach(() => {
  cwBackend.url = "http://cw.test";
  cwBackend.token = "cw-token";
  cwBackend.timeoutMs = 3000;
});

describe("queryCwExplore", () => {
  const BODY = JSON.stringify({ collection: "cases", op: "find" });
  const response = () => ({ statusCode: 200, destroy: vi.fn() });
  const pending = (res) =>
    Object.assign(Promise.resolve(res), { req: { destroy: vi.fn() } });

  it("posts one read to Caseworking's query endpoint, its answer unread", async () => {
    const res = response();

    wreck.request.mockReturnValue(pending(res));

    expect(
      await queryCwExplore(BODY, {
        headers: {
          ...cwReadHeaders({ actor: "Jo" }),
          "x-explore-time-left-ms": "4500",
        },
        signal: new AbortController().signal,
      }),
    ).toBe(res);

    const [method, url, options] = wreck.request.mock.calls[0];

    expect([method, url]).toEqual([
      "POST",
      "http://cw.test/actuators/explore/query",
    ]);
    expect(options).toMatchObject({
      payload: BODY,
      timeout: 0,
      headers: {
        authorization: "Bearer cw-token",
        "x-actor": "Jo",
        "x-explore-time-left-ms": "4500",
      },
    });
  });

  it("sends GAS's own read under its service actor, no operator's id from the request context", async () => {
    wreck.request.mockReturnValue(pending(response()));

    await withRequestContext({ user: OPERATOR_ID }, () =>
      queryCwExplore(BODY, {
        headers: cwReadHeaders(EXPLORE_SERVICE_ACTOR),
        signal: new AbortController().signal,
      }),
    );

    const [, , { headers }] = wreck.request.mock.calls[0];

    expect(headers).toMatchObject({
      "x-actor": "fg-gas-backend",
      "x-actor-id": "00000000-0000-4000-8000-000000000001",
    });
    expect(JSON.stringify(headers)).not.toContain(OPERATOR_ID);
  });

  it("sends an operator's read with the operator's id from the request context", async () => {
    wreck.request.mockReturnValue(pending(response()));

    await withRequestContext({ user: OPERATOR_ID }, () =>
      queryCwExplore(BODY, {
        headers: cwReadHeaders({ actor: "Jo" }),
        signal: new AbortController().signal,
      }),
    );

    expect(wreck.request.mock.calls[0][2].headers).toMatchObject({
      "x-actor": "Jo",
      "x-actor-id": OPERATOR_ID,
    });
  });

  describe("with no answer", () => {
    // Failures as wreck itself rejects with them, not stand-ins.
    let server;
    let port;

    beforeAll(async () => {
      server = createServer((req) => {
        if (req.url === "/reset") {
          req.socket.destroy();
        }
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      ({ port } = server.address());
    });

    afterAll(() => {
      server.closeAllConnections();
      server.close();
    });

    const wreckFailure = (path, options = {}) =>
      Wreck.request("POST", `http://127.0.0.1:${path}`, options).then(
        () => {
          throw new Error("answered");
        },
        (error) => error,
      );

    const failed = (error) => {
      wreck.request.mockReturnValue(
        Object.assign(Promise.reject(error), { req: { destroy: vi.fn() } }),
      );

      return failure(
        queryCwExplore(BODY, {
          headers: {},
          signal: new AbortController().signal,
        }),
      );
    };

    it.each([
      ["it is unreachable", () => wreckFailure("1/x"), "UNREACHABLE"],
      [
        "it times out",
        () => wreckFailure(`${port}/slow`, { timeout: 50 }),
        "TIMED_OUT",
      ],
      [
        "it drops the connection",
        () => wreckFailure(`${port}/reset`),
        "ERRORED",
      ],
    ])("says why when %s", async (_, wreckError, reason) => {
      const error = await wreckError();

      expect(error.isBoom).toBe(true);
      expect((await failed(error)).output.payload).toMatchObject({
        statusCode: 502,
        hop: "CW-BE",
        reason,
      });
    });
  });

  it("ends the request, or the answer, when the read stops", async () => {
    const res = response();
    const sent = pending(res);
    const stop = new AbortController();

    wreck.request.mockReturnValue(sent);
    await queryCwExplore(BODY, { headers: {}, signal: stop.signal });
    stop.abort();

    expect(sent.req.destroy).toHaveBeenCalled();
    expect(res.destroy).toHaveBeenCalled();
  });

  it("ends at once a read already stopped", async () => {
    const sent = pending(response());
    const stop = new AbortController();

    stop.abort();
    wreck.request.mockReturnValue(sent);
    await queryCwExplore(BODY, { headers: {}, signal: stop.signal });

    expect(sent.req.destroy).toHaveBeenCalled();
  });

  it("sends nothing when Caseworking isn't configured", async () => {
    cwBackend.url = undefined;

    expect(
      (
        await failure(
          queryCwExplore(BODY, {
            headers: {},
            signal: new AbortController().signal,
          }),
        )
      ).output.payload,
    ).toMatchObject({ hop: "CW-BE", reason: "UNREACHABLE" });
    expect(wreck.request).not.toHaveBeenCalled();
  });
});

describe("cwRequest with maxBytes", () => {
  const pending = (res) =>
    Object.assign(Promise.resolve(res), { req: { destroy: vi.fn() } });
  const failures = {
    tooLarge: () => new Error("too large"),
    otherwise: () => new Error("other"),
  };
  const ask = (options) =>
    failure(
      cwRequest("post", "/x", "x", {
        body: {},
        failures,
        signal: new AbortController().signal,
        ...options,
      }),
    );

  beforeEach(() => {
    wreck.request.mockReturnValue(pending({ statusCode: 200 }));
    wreck.read.mockRejectedValue(Boom.entityTooLarge("too long"));
  });

  it("reads an answer over maxBytes as too large", async () => {
    expect((await ask({ maxBytes: 10 })).message).toBe("too large");
    expect(wreck.read.mock.calls[0][1].maxBytes).toBe(10);
  });

  it("reads a 413 asked no maxBytes as any other failure", async () => {
    expect((await ask({})).message).toBe("other");
  });
});
