import { describe, expect, it } from "vitest";
import { buildRequirementRefusalView } from "./requirement-refusal-view.js";

const BOOM = {
  statusCode: 412,
  error: "Precondition Failed",
  message: "Stale",
};

const PARCELS_PAGE = {
  requirement: { subjectNoun: { one: "parcel", other: "parcels" } },
};

describe("buildRequirementRefusalView", () => {
  it.each([
    [
      "a stale edit with what saving it would say and save, and the page as it stands",
      {
        ...BOOM,
        errorCode: "REQUIREMENT_REVISION_CONFLICT",
        mergedText: "Cut hedges in March.",
        mergedValues: { month: "March" },
        lastModifiedBy: { id: "operator-1", name: "Jo Operator" },
      },
      { requirement: { id: "requirement:1" } },
      {
        ...BOOM,
        errorCode: "REQUIREMENT_REVISION_CONFLICT",
        mergedText: "Cut hedges in March.",
        mergedValues: { month: "March" },
        page: { requirement: { id: "requirement:1" } },
      },
    ],
    [
      "refused fields worded for the page drawn again",
      {
        ...BOOM,
        errorCode: "INVALID_SPLIT_SUBJECTS",
        fieldErrors: [{ field: "subjectRefs", problem: "keepSomeSubjects" }],
      },
      PARCELS_PAGE,
      {
        ...BOOM,
        errorCode: "INVALID_SPLIT_SUBJECTS",
        fieldErrors: [
          {
            field: "subjectRefs",
            message: "Leave at least one parcel on the original requirement",
          },
        ],
        page: PARCELS_PAGE,
      },
    ],
    [
      "a template that can no longer be added with its title, why, and what its subjects are called",
      {
        ...BOOM,
        errorCode: "REQUIREMENT_TEMPLATE_NOT_ADDABLE",
        title: "Diary",
        reason: "all-subjects-covered",
        subjectNoun: { one: "parcel", other: "parcels" },
      },
      undefined,
      {
        ...BOOM,
        errorCode: "REQUIREMENT_TEMPLATE_NOT_ADDABLE",
        template: {
          title: "Diary",
          reason: "all-subjects-covered",
          subjectNoun: { one: "parcel", other: "parcels" },
        },
      },
    ],
    [
      "refused fields with no page to show them on as the refusal alone",
      {
        ...BOOM,
        errorCode: "INVALID_SPLIT_SUBJECTS",
        fieldErrors: [{ field: "subjectRefs", problem: "keepSomeSubjects" }],
      },
      undefined,
      { ...BOOM, errorCode: "INVALID_SPLIT_SUBJECTS" },
    ],
    [
      "a refusal with no page as the refusal alone",
      { ...BOOM, errorCode: "AGREEMENT_NOT_EDITABLE" },
      undefined,
      { ...BOOM, errorCode: "AGREEMENT_NOT_EDITABLE" },
    ],
  ])("answers %s", (_name, refusal, page, expected) => {
    expect(buildRequirementRefusalView(refusal, page)).toEqual(expected);
  });
});
