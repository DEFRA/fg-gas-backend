import { MongoClient } from "mongodb";
import { env } from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { wreck } from "../helpers/wreck.js";

const applicationsUrl = "/grants/water-management/applications";
const applicationUrl = `${applicationsUrl}/exg-6tn-r4w`;
const stageUrl = `${applicationUrl}/stages/stage-1`;

const withdrawal = { metadata: { sbi: "800000001", crn: "1234567890" } };
const stageAnswers = {
  metadata: { ...withdrawal.metadata, configVersion: "0.99.3" },
  answers: {},
};

const getApplications = async () => {
  const { res, payload } = await wreck.get(`${applicationsUrl}?sbi=800000001`);
  return { statusCode: res.statusCode, payload };
};

describe("Applicant API stubs", () => {
  let client;
  let applications;

  beforeAll(async () => {
    client = await MongoClient.connect(env.MONGO_URI);
    applications = client.db().collection("applications");
  });

  afterAll(async () => {
    await client?.close();
  });

  it("returns the example applications and answers", async () => {
    const { statusCode, payload } = await getApplications();
    expect(statusCode).toBe(200);
    expect(payload.grant.status).toBe("AVAILABLE");
    expect(payload.applications).toHaveLength(9);

    const answers = await wreck.get(`${stageUrl}/answers?sbi=800000001`);
    expect(answers.res.statusCode).toBe(200);
    expect(answers.payload.externalStage).toBe("stage-1");
  });

  it.each([
    [`${stageUrl}/submission`, stageAnswers],
    [`${stageUrl}/update`, stageAnswers],
    [`${applicationUrl}/withdrawal`, withdrawal],
  ])("accepts POST %s and saves nothing", async (url, payload) => {
    const before = await getApplications();

    const { res } = await wreck.post(url, { payload });

    expect(res.statusCode).toBe(201);
    expect(await getApplications()).toEqual(before);
    expect(await applications.countDocuments()).toBe(0);
  });

  it("returns the error body with its errorCode", async () => {
    const response = await wreck.request(
      "GET",
      `${stageUrl}/answers?sbi=800000404`,
    );

    expect(response.statusCode).toBe(404);
    expect(await wreck.read(response, { json: true })).toMatchObject({
      statusCode: 404,
      errorCode: "APPLICATION_NOT_FOUND",
    });
  });
});
