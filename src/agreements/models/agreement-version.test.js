import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AgreementVersion } from "./agreement-version.js";
import { Agreement } from "./agreement.js";

const readFixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../test/fixtures/requirements/${name}`, import.meta.url),
    ),
  );
const storedAgreementVersion = readFixture("stored-agreement-version.json");

describe("AgreementVersion", () => {
  it("stores an accepted version exactly as it was read", () => {
    const version = AgreementVersion.fromDocument(storedAgreementVersion);

    expect(version.snapshot).toBeInstanceOf(Agreement);
    expect(JSON.stringify(version.toDocument())).toBe(
      JSON.stringify(storedAgreementVersion),
    );
  });

  it("stores a version no action made without an action", () => {
    const { actionExecution, ...stored } = storedAgreementVersion;

    expect(AgreementVersion.fromDocument(stored).toDocument()).toEqual(stored);
    expect(
      AgreementVersion.fromDocument(stored).toDocument(),
    ).not.toHaveProperty("actionExecution");
  });

  it("versions an agreement as it stands", () => {
    const agreement = Agreement.fromDocument(storedAgreementVersion.snapshot);

    expect(
      AgreementVersion.create({
        agreement,
        versionedAt: "2026-12-08T10:00:00.000Z",
      }).toDocument(),
    ).toEqual({
      agreementNumber: agreement.agreementNumber,
      version: agreement.version,
      snapshot: storedAgreementVersion.snapshot,
      versionedAt: "2026-12-08T10:00:00.000Z",
    });
  });
});
