import { pathsOfQuery } from "./fields.js";
import { pathProblem } from "./paths.js";

// How many of the paths a Query reads are malformed, each once: GAS's
// reader makes none, so only a forged Query has any.
export const refusedPathsOf = (query) =>
  [...new Set(pathsOfQuery(query))].filter((path) => pathProblem(path) !== null)
    .length;
