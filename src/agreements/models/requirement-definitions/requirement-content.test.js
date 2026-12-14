import { describe, expect, it } from "vitest";
import {
  findComponentProblems,
  findPlaceholders,
  flattenComponentsToText,
  interpolate,
} from "./requirement-content.js";

const node = (component, props = {}) => ({ component, ...props });
const paragraph = (text) => node("paragraph", { text });
const text = (value) => node("text", { text: value });
const plain = (value) => ({ text: value });
const inline = (...components) => [node("paragraph", { components })];

describe("flattenComponentsToText", () => {
  it.each([
    {
      name: "separates paragraphs with a blank line",
      components: [paragraph("First."), paragraph("Second.")],
      flat: "First.\n\nSecond.",
    },
    {
      name: "writes an unordered list one item a line",
      components: [
        node("unordered-list", { items: [text("oak"), plain("ash")] }),
      ],
      flat: "- oak\n- ash",
    },
    {
      name: "numbers an ordered list",
      components: [
        node("ordered-list", { items: [plain("Survey"), text("Fence")] }),
      ],
      flat: "1. Survey\n2. Fence",
    },
    {
      name: "writes a link as its text and address",
      components: inline(
        text("See"),
        node("url", { text: "the guidance", href: "https://example.test/g" }),
      ),
      flat: "See the guidance (https://example.test/g)",
    },
    {
      name: "joins table cells with a bar, header first",
      components: [
        node("table", {
          head: [plain("Field"), plain("Area")],
          rows: [
            [plain("North"), "2 ha"],
            [plain("South"), "3 ha"],
          ],
        }),
      ],
      flat: "Field | Area\nNorth | 2 ha\nSouth | 3 ha",
    },
    {
      name: "writes a summary list as key: value",
      components: [
        node("summary-list", {
          rows: [
            { key: plain("Start"), value: plain("1 April") },
            { key: "End", value: "31 March" },
          ],
        }),
      ],
      flat: "Start: 1 April\nEnd: 31 March",
    },
    {
      name: "flattens a heading and nested blocks",
      components: [
        node("heading", { text: "Hedges" }),
        node("container", {
          items: [
            paragraph("Cut in winter."),
            node("unordered-list", { items: [plain("Leave gaps")] }),
          ],
        }),
      ],
      flat: "Hedges\n\nCut in winter.\n\n- Leave gaps",
    },
    {
      name: "writes an accordion's section headings and content",
      components: [
        node("accordion", {
          items: [
            { heading: plain("Grazing"), content: [paragraph("Light only.")] },
          ],
        }),
      ],
      flat: "Grazing\n\nLight only.",
    },
    {
      name: "breaks a line at a line break",
      components: inline(text("One"), node("line-break"), text("Two")),
      flat: "One\nTwo",
    },
    {
      name: "writes rows labelled by label or key, and a value-less row as itself",
      components: [
        node("description-list", {
          rows: [
            { label: "Grazing", value: "Light" },
            { key: "Mowing", text: "After July" },
          ],
        }),
      ],
      flat: "Grazing: Light\nMowing: After July",
    },
    {
      name: "writes a block's summary items before its sections, and a section without content as its heading",
      components: [
        node("details", { title: "More", summaryItems: [plain("Short")] }),
        node("accordion", { items: [{ heading: "Empty" }] }),
        node("line-break"),
      ],
      flat: "More\n\nShort\n\nEmpty",
    },
  ])("$name", ({ components, flat }) => {
    expect(flattenComponentsToText(components)).toBe(flat);
  });
});

describe("findComponentProblems", () => {
  it.each([
    {
      name: "answers none for read-only components",
      components: [
        paragraph("x"),
        node("unordered-list", { items: [plain("y")] }),
        node("url", { text: "z", href: "https://example.test" }),
      ],
      problems: [],
    },
    {
      name: "refuses a top-level node without a component",
      components: [plain("x")],
      problems: ["c[0] must be one of the read-only components"],
    },
    {
      name: "refuses a link without an address",
      components: [node("url", { text: "x" })],
      problems: ["c[0].href must be an address"],
    },
    {
      name: "refuses an interactive component inside an accordion section",
      components: [
        node("accordion", {
          items: [{ heading: plain("h"), content: [node("form")] }],
        }),
      ],
      problems: [
        "c[0].items[0].content[0] must be one of the read-only components",
      ],
    },
    {
      name: "refuses markup and event handlers at any depth",
      components: inline(node("text", { HTML: "<i>", onMouseOver: "x" })),
      problems: [
        "c.0.components.0.HTML is not allowed",
        "c.0.components.0.onMouseOver is not allowed",
      ],
    },
  ])("$name", ({ components, problems }) => {
    expect(findComponentProblems(components, "c")).toEqual(problems);
  });
});

describe("placeholders", () => {
  it("finds every placeholder key at any depth", () => {
    expect(
      findPlaceholders([
        paragraph("{{a}} and {{b}}"),
        node("unordered-list", { items: [plain("{{a}} {{c1}}")] }),
      ]),
    ).toEqual(new Set(["a", "b", "c1"]));
  });

  it("keeps values that are not text, and ignores them when looking for placeholders", () => {
    const table = node("table", { firstCellIsHeader: true, colspan: 2 });

    expect(interpolate(table, {})).toEqual(table);
    expect(findPlaceholders(table)).toEqual(new Set());
  });

  it("leaves a placeholder it has no expansion for", () => {
    expect(interpolate(plain("{{a}} {{b}}"), { a: "A" })).toEqual(
      plain("A {{b}}"),
    );
  });
});
