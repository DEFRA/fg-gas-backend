import Boom from "@hapi/boom";
import { randomBytes } from "node:crypto";

export const MAX_NAME_LENGTH = 100;

const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00(?:\.000)?Z$/;
const CONTROL_CHARACTERS = /\p{Cc}/u;
const WHITESPACE_RUNS = /\s+/g;

export const cleanWindowName = (name) =>
  name.replace(WHITESPACE_RUNS, " ").trim().normalize("NFC");

const lengthOf = (text) => Array.from(text).length;

// A window is from a whole minute in UTC. Anything else, including a real
// instant written with an offset, is not accepted.
export const parseInstant = (value) => {
  const parts = INSTANT.exec(value);
  if (!parts) {
    return null;
  }
  const [year, month, day, hour, minute] = parts.slice(1).map(Number);
  const instant = new Date(Date.UTC(year, month - 1, day, hour, minute));
  const isReal =
    instant.getUTCFullYear() === year &&
    instant.getUTCMonth() === month - 1 &&
    instant.getUTCDate() === day &&
    instant.getUTCHours() === hour &&
    instant.getUTCMinutes() === minute;
  return isReal ? instant : null;
};

const isBlank = (value) =>
  value === undefined || value === null || value === "";

const checkName = (name) => {
  if (isBlank(name) || cleanWindowName(name) === "") {
    return { problem: "NAME_REQUIRED" };
  }
  const cleaned = cleanWindowName(name);
  if (CONTROL_CHARACTERS.test(cleaned)) {
    return { problem: "NAME_INVALID_CHARACTERS" };
  }
  if (lengthOf(cleaned) > MAX_NAME_LENGTH) {
    return { problem: "NAME_TOO_LONG" };
  }
  return { cleaned };
};

const checkInstant = (value, field) => {
  if (isBlank(value)) {
    return { problem: `${field}_REQUIRED` };
  }
  const instant = parseInstant(value);
  return instant ? { instant } : { problem: `${field}_INVALID` };
};

// Windows overlap when each opens before the other closes, so windows that
// touch do not. Comparing instants keeps this right across clock changes.
const overlapKind = (candidate, existing) => {
  const overlaps =
    candidate.opensAt < existing.closesAt &&
    existing.opensAt < candidate.closesAt;
  if (!overlaps) {
    return null;
  }
  if (candidate.opensAt >= existing.opensAt) {
    return "OPENS_INSIDE";
  }
  return candidate.closesAt <= existing.closesAt ? "CLOSES_INSIDE" : "COVERS";
};

const findOverlaps = (candidate, existingWindows) =>
  existingWindows.flatMap((existing) => {
    const overlap = overlapKind(candidate, existing);
    return overlap
      ? [
          {
            windowId: existing.id,
            name: existing.name,
            opensAt: existing.opensAt.toISOString(),
            closesAt: existing.closesAt.toISOString(),
            overlap,
          },
        ]
      : [];
  });

const refusal = (details) => {
  const error = Boom.badRequest("Grant window is not valid");
  error.output.payload.errorCode = "GRANT_WINDOW_VALIDATION_FAILED";
  error.output.payload.details = details;
  return error;
};

/**
 * Checks every rule for a new window and reports every problem at once, or
 * answers with the cleaned window.
 */
const timingProblems = (opens, closes, existing) => {
  if (!opens.instant || !closes.instant) {
    return {};
  }
  if (closes.instant <= opens.instant) {
    return { closesAt: ["CLOSES_AT_NOT_AFTER_OPENS_AT"] };
  }
  const overlaps = findOverlaps(
    { opensAt: opens.instant, closesAt: closes.instant },
    existing,
  );
  return overlaps.length > 0 ? { overlaps } : {};
};

export const validateNewWindow = ({ name, opensAt, closesAt }, existing) => {
  const nameCheck = checkName(name);
  const opens = checkInstant(opensAt, "OPENS_AT");
  const closes = checkInstant(closesAt, "CLOSES_AT");
  const details = {
    ...(nameCheck.problem && { name: [nameCheck.problem] }),
    ...(opens.problem && { opensAt: [opens.problem] }),
    ...(closes.problem && { closesAt: [closes.problem] }),
    ...timingProblems(opens, closes, existing),
  };

  if (Object.keys(details).length > 0) {
    throw refusal(details);
  }
  return {
    name: nameCheck.cleaned,
    opensAt: opens.instant,
    closesAt: closes.instant,
  };
};

export const newWindowId = (existing) => {
  const taken = new Set(existing.map((window) => window.id));
  let candidate;
  do {
    candidate = randomBytes(2).toString("hex");
  } while (taken.has(candidate));
  return candidate;
};

export const windowStatus = ({ opensAt, closesAt }, now) => {
  if (now < opensAt) {
    return "upcoming";
  }
  return now < closesAt ? "open" : "ended";
};

const isInstant = (value) =>
  value instanceof Date && !Number.isNaN(value.getTime());

const isText = (value) => typeof value === "string" && value !== "";

export const isStoredWindow = (stored) =>
  Boolean(stored) &&
  isText(stored.id) &&
  typeof stored.name === "string" &&
  isInstant(stored.opensAt) &&
  isInstant(stored.closesAt);

export const byOpeningTime = (a, b) => a.opensAt - b.opensAt;
