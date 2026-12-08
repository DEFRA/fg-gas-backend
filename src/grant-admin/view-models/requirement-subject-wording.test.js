import { describe, expect, it } from "vitest";
import {
  toAppliesTo,
  toShortSubject,
  toSubjectChoices,
  toSubjectPlaces,
} from "./requirement-subject-wording.js";

const PARCELS = { one: "parcel", other: "parcels" };

const subject = (ref, code, location) => ({
  ref,
  code,
  description: `${code} work`,
  label: `${code} (${ref})`,
  location,
});

const SUBJECTS = [
  subject("action:1", "CH1", "SX1 0001"),
  subject("action:2", "CH1", "SX1 0002"),
  subject("action:3", "CH2", "SX1 0003"),
];

describe("requirement subject wording", () => {
  it("names each action by its places when the actions differ", () => {
    const requirement = {
      subjectRefs: ["action:1", "action:2", "action:3"],
      subjectNoun: PARCELS,
    };

    expect(toAppliesTo(requirement, SUBJECTS)).toBe(
      "CH1 (action:1); CH1 (action:2); CH2 (action:3)",
    );
    expect(toShortSubject(requirement, SUBJECTS)).toBe(
      "CH1 on parcels SX1 0001 and SX1 0002; CH2 on parcel SX1 0003",
    );
    expect(toSubjectPlaces(requirement, SUBJECTS)).toBe(
      "CH1 on parcels SX1 0001 and SX1 0002; CH2 on parcel SX1 0003",
    );
  });

  it("names one action across several places, with its description", () => {
    expect(
      toAppliesTo(
        { subjectRefs: ["action:1", "action:2"], subjectNoun: PARCELS },
        SUBJECTS,
      ),
    ).toBe("CH1 CH1 work, parcels SX1 0001 and SX1 0002");
  });

  it("names one action across several places by its code when it has no description", () => {
    const undescribed = SUBJECTS.map((entry) => ({
      ...entry,
      description: null,
    }));

    expect(
      toAppliesTo(
        { subjectRefs: ["action:1", "action:2"], subjectNoun: PARCELS },
        undescribed,
      ),
    ).toBe("CH1, parcels SX1 0001 and SX1 0002");
  });

  it("names subjects by label when the grant gives them no place", () => {
    const unlocated = SUBJECTS.map((entry) => ({ ...entry, location: null }));

    expect(
      toShortSubject(
        { subjectRefs: ["action:1"], subjectNoun: PARCELS },
        unlocated,
      ),
    ).toBe("CH1 (action:1)");
  });

  it.each([
    {
      name: "by place when all share a code",
      subjectRefs: ["action:1", "action:2"],
      texts: ["Parcel SX1 0001", "Parcel SX1 0002"],
    },
    {
      name: "by label when their codes differ",
      subjectRefs: ["action:1", "action:3"],
      texts: ["CH1 (action:1)", "CH2 (action:3)"],
    },
  ])("names each subject to choose $name", ({ subjectRefs, texts }) => {
    expect(
      toSubjectChoices({ subjectRefs, subjectNoun: PARCELS }, SUBJECTS).map(
        ({ text }) => text,
      ),
    ).toEqual(texts);
  });

  it("refuses a subject that is not on the agreement", () => {
    expect(() =>
      toAppliesTo(
        { subjectRefs: ["action:9"], subjectNoun: PARCELS },
        SUBJECTS,
      ),
    ).toThrow("Subject action:9 is not on the agreement");
  });
});
