import Boom from "@hapi/boom";
import {
  applicationNotFound,
  errorCodes,
  withErrorCode,
} from "./entitlement-errors.js";

// FGP-1737: fixed applicant API responses, so Grants UI can build before the
// real logic exists. Delete each part as its real endpoint lands.

// Times are midnight UK time, sent in UTC. Every end time is the first moment
// closed.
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

const view = (externalStage) => ({ code: "VIEW_APPLICATION", externalStage });
const withdraw = { code: "WITHDRAW_APPLICATION" };
const viewAgreement = { code: "VIEW_AGREEMENT" };
const manageClaims = { code: "MANAGE_CLAIMS" };

const stageOneSubmittedAt = "2026-10-02T09:10:00.000Z";

const exampleApplications = [
  // Submitted
  {
    clientRef: "exg-6tn-r4w",
    submittedAt: stageOneSubmittedAt,
    externalStage: "stage-1",
    externalStatus: "IN_PROGRESS",
    actions: [view("stage-1"), withdraw],
  },
  // Returned
  {
    clientRef: "exg-8c1-p0d",
    submittedAt: "2026-10-15T13:20:00.000Z",
    externalStage: "stage-1",
    externalStatus: "IN_PROGRESS",
    actions: [
      view("stage-1"),
      {
        code: "UPDATE_APPLICATION",
        externalStage: "stage-1",
        closesAt: "2027-02-24T00:00:00.000Z",
      },
      withdraw,
    ],
  },
  // Stage 2 open
  {
    clientRef: "exg-3hz-k7q",
    submittedAt: stageOneSubmittedAt,
    externalStage: "stage-2",
    externalStatus: "IN_PROGRESS",
    actions: [
      view("stage-1"),
      {
        code: "SUBMIT_APPLICATION",
        externalStage: "stage-2",
        closesAt: "2027-05-14T23:00:00.000Z",
      },
      withdraw,
    ],
  },
  // Rejected
  {
    clientRef: "exg-7fp-c2s",
    submittedAt: "2026-09-15T10:00:00.000Z",
    externalStage: "stage-1",
    externalStatus: "UNSUCCESSFUL",
    actions: [view("stage-1")],
  },
  // Withdrawn
  {
    clientRef: "exg-2kd-x9f",
    submittedAt: "2026-09-28T14:00:00.000Z",
    externalStage: "stage-1",
    externalStatus: "WITHDRAWN",
    actions: [view("stage-1")],
  },
  // Expired
  {
    clientRef: "exg-4jn-v8b",
    submittedAt: "2026-09-10T09:30:00.000Z",
    externalStage: "stage-2",
    externalStatus: "EXPIRED",
    actions: [view("stage-1")],
  },
  // Successful, no agreement yet
  {
    clientRef: "exg-1qy-h5g",
    submittedAt: "2026-09-12T15:45:00.000Z",
    externalStage: "stage-2",
    externalStatus: "SUCCESSFUL",
    actions: [view("stage-1"), view("stage-2")],
  },
  // Agreement offered
  {
    clientRef: "exg-9wb-t7l",
    submittedAt: "2026-09-08T10:30:00.000Z",
    externalStage: "stage-2",
    externalStatus: "SUCCESSFUL",
    actions: [view("stage-1"), view("stage-2"), viewAgreement],
  },
  // Agreement with claims
  {
    clientRef: "exg-5rd-m2x",
    submittedAt: "2026-09-20T11:05:00.000Z",
    externalStage: "stage-2",
    externalStatus: "SUCCESSFUL",
    actions: [view("stage-1"), view("stage-2"), viewAgreement, manageClaims],
  },
];

const available = {
  status: "AVAILABLE",
  statusDetails: window,
  applications: exampleApplications,
};
const unavailable = (statusDetails) => ({
  status: "UNAVAILABLE",
  statusDetails,
  applications: exampleApplications,
});

const availabilityBySbi = new Map([
  // In a window, no applications yet
  ["800000103", { ...available, applications: [] }],
  // Grant closed
  ["800000104", unavailable({})],
  // Application limit reached
  ["800000107", unavailable({ ...window, sbiApplicationLimit: 6 })],
  // Before the first window
  ["800000109", unavailable(nextWindow)],
  // Not on the allow list
  ["800000111", unavailable({ ...window, allowList: false })],
  // Window closed, no later window
  ["800000112", unavailable(previousWindow)],
  // Between windows
  ["800000113", unavailable({ ...previousWindow, ...nextWindow })],
]);

const errorSbis = {
  invalidAnswers: "800000400",
  notFound: "800000404",
  notAllowed: "800000409",
};

export const getStubApplications = ({ code, sbi }) => {
  const { status, statusDetails, applications } =
    availabilityBySbi.get(sbi) ?? available;

  return { grant: { code, status, statusDetails }, applications };
};

const assertApplicationFound = ({ code, clientRef, sbi }) => {
  if (sbi === errorSbis.notFound) {
    throw applicationNotFound({ code, clientRef });
  }
};

export const getStubStageAnswers = ({
  code,
  clientRef,
  externalStage,
  sbi,
}) => {
  assertApplicationFound({ code, clientRef, sbi });

  return {
    externalStage,
    submittedAt: stageOneSubmittedAt,
    configVersion: "0.99.3",
    answers: {},
  };
};

export const withdrawStubApplication = ({ code, clientRef, sbi }) => {
  assertApplicationFound({ code, clientRef, sbi });

  if (sbi === errorSbis.notAllowed) {
    throw withErrorCode(
      Boom.conflict(
        `Action is not allowed for application with clientRef '${clientRef}' and grantCode '${code}'.`,
      ),
      errorCodes.NOT_ALLOWED,
    );
  }
};

// Submission and update: the withdrawal errors, plus invalid answers.
export const sendStubStageAnswers = ({ code, clientRef, sbi }) => {
  if (sbi === errorSbis.invalidAnswers) {
    throw withErrorCode(
      Boom.badRequest(
        `Application with clientRef '${clientRef}' and grantCode '${code}' has invalid answers.`,
      ),
      errorCodes.INVALID_ANSWERS,
    );
  }

  withdrawStubApplication({ code, clientRef, sbi });
};
