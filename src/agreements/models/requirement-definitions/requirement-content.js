const LINE_BREAK = "line-break";

// The read-only agreement components a requirement's clause may be built from.
// Nothing here submits, links to an action or carries markup.
const READ_ONLY_COMPONENTS = new Set([
  "paragraph",
  "text",
  "url",
  "heading",
  "unordered-list",
  "ordered-list",
  "table",
  "summary-list",
  "description-list",
  "details",
  "accordion",
  "warning-text",
  "notification-banner",
  "panel",
  "status",
  "grid-row",
  "grid-column",
  "container",
  LINE_BREAK,
]);

// Keys whose arrays hold child components. An accordion's items are sections,
// each holding its own components under "content". A child without a
// "component" is a run of plain text, as in agreement.json lists.
const CHILD_KEYS = ["items", "components", "content", "summaryItems"];

const PLACEHOLDER = /\{\{([a-zA-Z]\w*)\}\}/g;

const UNSAFE_KEY = /^(html|on[a-z].*)$/i;

const isObject = (value) => value !== null && typeof value === "object";

const stringLeaves = (value) => {
  if (typeof value === "string") {
    return [value];
  }

  return isObject(value) ? Object.values(value).flatMap(stringLeaves) : [];
};

export const findPlaceholders = (value) =>
  new Set(
    stringLeaves(value).flatMap((leaf) =>
      [...leaf.matchAll(PLACEHOLDER)].map(([, key]) => key),
    ),
  );

const findUnsafeKeys = (value, path) => {
  if (!isObject(value)) {
    return [];
  }

  return Object.entries(value).flatMap(([key, item]) => [
    ...(UNSAFE_KEY.test(key) ? [`${path}.${key} is not allowed`] : []),
    ...findUnsafeKeys(item, `${path}.${key}`),
  ]);
};

const childNodesOf = (node, path) =>
  CHILD_KEYS.filter((key) => Array.isArray(node[key])).flatMap((key) =>
    node.component === "accordion" && key === "items"
      ? node.items.flatMap((section, index) =>
          (section?.content ?? []).map((child, childIndex) => ({
            node: child,
            path: `${path}.items[${index}].content[${childIndex}]`,
          })),
        )
      : node[key].map((child, index) => ({
          node: child,
          path: `${path}.${key}[${index}]`,
        })),
  );

const isAllowedNode = (node, isChild) =>
  isObject(node) &&
  (READ_ONLY_COMPONENTS.has(node.component) ||
    (isChild && node.component === undefined));

const findNodeProblems = ({ node, path }, isChild) => {
  if (!isAllowedNode(node, isChild)) {
    return [`${path} must be one of the read-only components`];
  }
  if (node.component === "url" && typeof node.href !== "string") {
    return [`${path}.href must be an address`];
  }

  return childNodesOf(node, path).flatMap((child) =>
    findNodeProblems(child, true),
  );
};

export const findComponentProblems = (components, path) => [
  ...components.flatMap((node, index) =>
    findNodeProblems({ node, path: `${path}[${index}]` }, false),
  ),
  ...findUnsafeKeys(components, path),
];

const normaliseWhitespace = (text) =>
  text
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trim())
    .join("\n");

const interpolateString = (text, expansions) =>
  normaliseWhitespace(
    text.replace(PLACEHOLDER, (token, key) =>
      Object.hasOwn(expansions, key) ? expansions[key] : token,
    ),
  );

// Substitution is literal: a value is never interpolated again.
export const interpolate = (value, expansions) => {
  if (typeof value === "string") {
    return interpolateString(value, expansions);
  }
  if (Array.isArray(value)) {
    return value.map((item) => interpolate(item, expansions));
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        interpolate(item, expansions),
      ]),
    );
  }

  return value;
};

const textOf = (value) => (typeof value === "string" ? value : value?.text);

const INLINE_COMPONENTS = new Set(["text", "url", LINE_BREAK]);

const isInline = (node) =>
  node.component === undefined || INLINE_COMPONENTS.has(node.component);

const inlineText = (node) => {
  if (node.component === LINE_BREAK) {
    return "\n";
  }

  return node.component === "url"
    ? `${node.text} (${node.href})`
    : flattenNode(node);
};

const joinInline = (nodes) =>
  normaliseWhitespace(nodes.map(inlineText).join(" "));

const joinBlocks = (blocks) =>
  blocks.filter((block) => block !== undefined && block !== "").join("\n\n");

const listLines = (node, marker) =>
  node.items
    .map((item, index) => `${marker(index)}${joinInline([item])}`)
    .join("\n");

const tableLines = ({ head, rows = [] }) =>
  [head, ...rows]
    .filter(Array.isArray)
    .map((row) => row.map(textOf).join(" | "))
    .join("\n");

const rowLines = ({ rows = [] }) =>
  rows
    .map(
      (row) => `${textOf(row.label ?? row.key)}: ${textOf(row.value ?? row)}`,
    )
    .join("\n");

const childBlocks = (children) =>
  children.every(isInline) ? [joinInline(children)] : children.map(flattenNode);

const sectionBlocks = (node) =>
  node.component === "accordion"
    ? node.items.flatMap((section) => [
        textOf(section.heading),
        ...(section.content ?? []).map(flattenNode),
      ])
    : CHILD_KEYS.filter(
        (key) => key !== "summaryItems" && Array.isArray(node[key]),
      ).flatMap((key) => childBlocks(node[key]));

const blockText = (node) =>
  joinBlocks([
    textOf(node.title),
    textOf(node.text),
    node.summaryItems && joinInline(node.summaryItems),
    ...sectionBlocks(node),
  ]);

const noText = () => "";

const flatteners = {
  url: inlineText,
  [LINE_BREAK]: noText,
  "unordered-list": (node) => listLines(node, () => "- "),
  "ordered-list": (node) => listLines(node, (index) => `${index + 1}. `),
  table: tableLines,
  "summary-list": rowLines,
  "description-list": rowLines,
};

const flattenNode = (node) => (flatteners[node.component] ?? blockText)(node);

// The plain-text projection of a clause: blocks separated by a blank line,
// list items one a line, links as "text (href)".
export const flattenComponentsToText = (components) =>
  joinBlocks(components.map(flattenNode));
