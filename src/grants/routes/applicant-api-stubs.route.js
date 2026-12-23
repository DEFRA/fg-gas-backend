import Joi from "joi";
import { clientRef } from "../schemas/application/metadata/client-ref.js";
import { code } from "../schemas/grant/code.js";
import {
  applicantQuerySchema,
  stageAnswersRequestSchema,
  withdrawalRequestSchema,
} from "../schemas/requests/applicant-api-stubs-request.schema.js";
import {
  getStubApplications,
  getStubStageAnswers,
  sendStubStageAnswers,
  withdrawStubApplication,
} from "../services/applicant-api-stubs.js";

const created = 201;

const applicationPath = "/grants/{code}/applications/{clientRef}";
const stagePath = `${applicationPath}/stages/{externalStage}`;

const applicationParams = Joi.object({ code, clientRef });
const stageParams = applicationParams.keys({ externalStage: Joi.string() });

const stubGet = ({ path, description, params, respond }) => ({
  method: "GET",
  path,
  options: {
    description,
    tags: ["api"],
    validate: { params, query: applicantQuerySchema },
  },
  handler: (request) => respond({ ...request.params, sbi: request.query.sbi }),
});

const stubPost = ({ path, description, params, payload, respond }) => ({
  method: "POST",
  path,
  options: {
    description,
    tags: ["api"],
    validate: { params, payload },
  },
  handler(request, h) {
    respond({ ...request.params, sbi: request.payload.metadata.sbi });

    return h.response().code(created);
  },
});

// FGP-1737: registered only when APPLICANT_API_STUBS_ENABLED is true.
export const applicantApiStubRoutes = [
  stubGet({
    path: "/grants/{code}/applications",
    description: "Stub: get grant availability and a business's applications",
    params: Joi.object({ code }),
    respond: getStubApplications,
  }),
  stubGet({
    path: `${stagePath}/answers`,
    description: "Stub: get a stage's submitted answers",
    params: stageParams,
    respond: getStubStageAnswers,
  }),
  stubPost({
    path: `${stagePath}/submission`,
    description: "Stub: submit a later stage",
    params: stageParams,
    payload: stageAnswersRequestSchema,
    respond: sendStubStageAnswers,
  }),
  stubPost({
    path: `${stagePath}/update`,
    description: "Stub: update a returned stage",
    params: stageParams,
    payload: stageAnswersRequestSchema,
    respond: sendStubStageAnswers,
  }),
  stubPost({
    path: `${applicationPath}/withdrawal`,
    description: "Stub: withdraw an application",
    params: applicationParams,
    payload: withdrawalRequestSchema,
    respond: withdrawStubApplication,
  }),
];
