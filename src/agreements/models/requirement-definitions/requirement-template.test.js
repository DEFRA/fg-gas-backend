import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RequirementsDefinition } from "./requirements-definition.js";

const fixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../test/fixtures/requirements/${name}`,
        import.meta.url,
      ),
      "utf8",
    ),
  );

const raw = fixture("requirements.json");

// Stored requirements are worded again on every read, so a change to how
// values are worded changes what offered and accepted agreements say. These
// pin the wording of every fixture template.
describe("wording of every fixture template", () => {
  const definition = RequirementsDefinition.fromPublished(
    raw,
    raw.code,
    "1.0.0",
  );
  const golden = fixture("golden-wording.json");

  it("covers every template", () => {
    expect(golden.map(({ templateCode }) => templateCode)).toEqual(
      definition.templates.map(({ code }) => code),
    );
  });

  it.each(golden)(
    "$templateCode renders as pinned",
    ({ templateCode, parameterValues, text, components }) => {
      const template = definition.findTemplate(templateCode);

      expect(template.render(parameterValues)).toEqual({
        status: "complete",
        text,
        components,
      });
      expect(template.word(parameterValues)).toMatchObject({
        parameterValues,
        status: "complete",
        text,
        components,
      });
    },
  );
});

describe("fixture definitions", () => {
  it("still compile with the current checks", () => {
    expect(() =>
      RequirementsDefinition.fromPublished(raw, raw.code, "1.0.0"),
    ).not.toThrow();
  });
});
