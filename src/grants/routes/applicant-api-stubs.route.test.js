import hapi from "@hapi/hapi";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applicantApiStubRoutes } from "./applicant-api-stubs.route.js";

const applicationsUrl = "/grants/water-management/applications";
const applicationUrl = `${applicationsUrl}/exg-6tn-r4w`;
const stageUrl = `${applicationUrl}/stages/stage-1`;

const window = {
  windowStart: "2026-08-31T23:00:00.000Z",
  windowEnd: "2027-02-24T00:00:00.000Z",
};
const previousWindow = {
  previousWindowStart: "2025-11-01T00:00:00.000Z",
  previousWindowEnd: "2026-03-01T00:00:00.000Z",
};
const nextWindow = {
  nextWindowStart: "2027-05-31T23:00:00.000Z",
  nextWindowEnd: "2027-08-31T23:00:00.000Z",
};

const view1 = { code: "VIEW_APPLICATION", externalStage: "stage-1" };
const view2 = { code: "VIEW_APPLICATION", externalStage: "stage-2" };
const update = {
  code: "UPDATE_APPLICATION",
  externalStage: "stage-1",
  closesAt: "2027-02-24T00:00:00.000Z",
};
const submit = {
  code: "SUBMIT_APPLICATION",
  externalStage: "stage-2",
  closesAt: "2027-05-14T23:00:00.000Z",
};
const withdraw = { code: "WITHDRAW_APPLICATION" };
const agreement = { code: "VIEW_AGREEMENT" };
const claims = { code: "MANAGE_CLAIMS" };

// The ticket's example 1, one row per application.
const exampleApplications = [
  ["exg-6tn-r4w", "2026-10-02T09:10", 1, "IN_PROGRESS", [view1, withdraw]],
  [
    "exg-8c1-p0d",
    "2026-10-15T13:20",
    1,
    "IN_PROGRESS",
    [view1, update, withdraw],
  ],
  [
    "exg-3hz-k7q",
    "2026-10-02T09:10",
    2,
    "IN_PROGRESS",
    [view1, submit, withdraw],
  ],
  ["exg-7fp-c2s", "2026-09-15T10:00", 1, "UNSUCCESSFUL", [view1]],
  ["exg-2kd-x9f", "2026-09-28T14:00", 1, "WITHDRAWN", [view1]],
  ["exg-4jn-v8b", "2026-09-10T09:30", 2, "EXPIRED", [view1]],
  ["exg-1qy-h5g", "2026-09-12T15:45", 2, "SUCCESSFUL", [view1, view2]],
  [
    "exg-9wb-t7l",
    "2026-09-08T10:30",
    2,
    "SUCCESSFUL",
    [view1, view2, agreement],
  ],
  [
    "exg-5rd-m2x",
    "2026-09-20T11:05",
    2,
    "SUCCESSFUL",
    [view1, view2, agreement, claims],
  ],
].map(([clientRef, submittedAt, stage, externalStatus, actions]) => ({
  clientRef,
  submittedAt: `${submittedAt}:00.000Z`,
  externalStage: `stage-${stage}`,
  externalStatus,
  actions,
}));

const example1 = {
  grant: {
    code: "water-management",
    status: "AVAILABLE",
    statusDetails: window,
  },
  applications: exampleApplications,
};

const stagePayload = (sbi) => ({
  metadata: { sbi, crn: "1234567890", configVersion: "0.99.3" },
  answers: {},
});
const withdrawalPayload = (sbi) => ({ metadata: { sbi, crn: "1234567890" } });

const posts = [
  ["submission", `${stageUrl}/submission`, stagePayload],
  ["update", `${stageUrl}/update`, stagePayload],
  ["withdrawal", `${applicationUrl}/withdrawal`, withdrawalPayload],
];
const stagePosts = posts.slice(0, 2);

describe("applicantApiStubRoutes", () => {
  let server;

  const get = async (url) => {
    const response = await server.inject({ method: "GET", url });
    return {
      statusCode: response.statusCode,
      body: JSON.parse(response.payload),
    };
  };
  const post = (url, payload) =>
    server.inject({ method: "POST", url, payload });

  beforeAll(async () => {
    server = hapi.server();
    server.route(applicantApiStubRoutes);
    await server.initialize();
  });

  afterAll(async () => {
    await server.stop();
  });

  describe("success responses", () => {
    // The error SBIs and any unlisted SBI also get example 1.
    it.each(["800000001", "800000400", "800000404", "800000409", "800000999"])(
      "returns example 1 for SBI %s",
      async (sbi) => {
        expect(await get(`${applicationsUrl}?sbi=${sbi}`)).toEqual({
          statusCode: 200,
          body: example1,
        });
      },
    );

    it("echoes the grant code in the path", async () => {
      const { body } = await get("/grants/woodland/applications?sbi=800000001");

      expect(body.grant.code).toBe("woodland");
    });

    it.each(["stage-1", "stage-2"])(
      "returns the answers for the stage in the path, %s",
      async (externalStage) => {
        expect(
          await get(
            `${applicationUrl}/stages/${externalStage}/answers?sbi=800000001`,
          ),
        ).toEqual({
          statusCode: 200,
          body: {
            externalStage,
            submittedAt: "2026-10-02T09:10:00.000Z",
            configVersion: "0.99.3",
            answers: {},
          },
        });
      },
    );

    it.each(posts)(
      "returns 201 with an empty body from %s",
      async (_name, url, payloadFor) => {
        const { statusCode, payload } = await post(
          url,
          payloadFor("800000001"),
        );

        expect(statusCode).toBe(201);
        expect(payload).toBe("");
      },
    );
  });

  describe("grant availability SBIs", () => {
    it("returns an available grant and no applications for 800000103", async () => {
      expect(await get(`${applicationsUrl}?sbi=800000103`)).toEqual({
        statusCode: 200,
        body: { ...example1, applications: [] },
      });
    });

    it.each([
      ["800000104", "grant closed", {}],
      ["800000107", "limit reached", { ...window, sbiApplicationLimit: 6 }],
      ["800000109", "before the first window", nextWindow],
      ["800000111", "not on the allow list", { ...window, allowList: false }],
      ["800000112", "window closed, no later window", previousWindow],
      ["800000113", "between windows", { ...previousWindow, ...nextWindow }],
    ])(
      "returns an unavailable grant for %s, %s",
      async (sbi, _scenario, statusDetails) => {
        expect(await get(`${applicationsUrl}?sbi=${sbi}`)).toEqual({
          statusCode: 200,
          body: {
            grant: {
              code: "water-management",
              status: "UNAVAILABLE",
              statusDetails,
            },
            applications: exampleApplications,
          },
        });
      },
    );
  });

  describe("error SBIs", () => {
    const notFound = {
      statusCode: 404,
      error: "Not Found",
      message:
        "No matching application found for clientRef 'exg-6tn-r4w' and grantCode 'water-management'.",
      errorCode: "APPLICATION_NOT_FOUND",
    };

    it.each(stagePosts)(
      "returns 400 INVALID_ANSWERS from %s for 800000400",
      async (_name, url, payloadFor) => {
        const { statusCode, result } = await post(url, payloadFor("800000400"));

        expect(statusCode).toBe(400);
        expect(result).toEqual({
          statusCode: 400,
          error: "Bad Request",
          message:
            "Application with clientRef 'exg-6tn-r4w' and grantCode 'water-management' has invalid answers.",
          errorCode: "INVALID_ANSWERS",
        });
      },
    );

    it("returns 404 APPLICATION_NOT_FOUND from answers for 800000404", async () => {
      expect(await get(`${stageUrl}/answers?sbi=800000404`)).toEqual({
        statusCode: 404,
        body: notFound,
      });
    });

    it.each(posts)(
      "returns 404 APPLICATION_NOT_FOUND from %s for 800000404",
      async (_name, url, payloadFor) => {
        const { statusCode, result } = await post(url, payloadFor("800000404"));

        expect(statusCode).toBe(404);
        expect(result).toEqual(notFound);
      },
    );

    it.each(posts)(
      "returns 409 NOT_ALLOWED from %s for 800000409",
      async (_name, url, payloadFor) => {
        const { statusCode, result } = await post(url, payloadFor("800000409"));

        expect(statusCode).toBe(409);
        expect(result).toEqual({
          statusCode: 409,
          error: "Conflict",
          message:
            "Action is not allowed for application with clientRef 'exg-6tn-r4w' and grantCode 'water-management'.",
          errorCode: "NOT_ALLOWED",
        });
      },
    );

    it("returns 201 from withdrawal for 800000400, which only fails answers", async () => {
      const { statusCode } = await post(
        `${applicationUrl}/withdrawal`,
        withdrawalPayload("800000400"),
      );

      expect(statusCode).toBe(201);
    });
  });

  it.each(posts)(
    "returns the same applications after %s",
    async (_name, url, payloadFor) => {
      const before = await get(`${applicationsUrl}?sbi=800000001`);

      await post(url, payloadFor("800000001"));

      expect(await get(`${applicationsUrl}?sbi=800000001`)).toEqual(before);
    },
  );

  describe("missing SBI", () => {
    it.each([applicationsUrl, `${stageUrl}/answers`])(
      "returns 400 from GET %s",
      async (url) => {
        expect((await get(url)).statusCode).toBe(400);
      },
    );

    it.each(posts)("returns 400 from %s", async (_name, url, payloadFor) => {
      const { statusCode } = await post(url, payloadFor(undefined));

      expect(statusCode).toBe(400);
    });
  });
});
