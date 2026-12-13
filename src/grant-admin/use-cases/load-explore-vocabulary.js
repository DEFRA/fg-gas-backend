import { randomUUID } from "node:crypto";
import {
  describeSource,
  knownValuesOf,
} from "../../common/explore/describe.js";
import { logger } from "../../common/logger.js";
import { parsePath } from "../../common/explore/paths.js";
import { engineSourceOf } from "../explore/descriptors.js";
import { questionPaths } from "../explore/question-paths.js";
import { remoteStore } from "../explore/remote-store.js";
import { EXPLORE_SERVICE_ACTOR } from "../explore/service-actor.js";
import { ownSources, qualifiedNameOf } from "../explore/sources.js";
import { readOwnerValues } from "../explore/owner-values.js";
import { buildVocabulary } from "../explore/vocabulary.js";
import { findGrantQuestionSchemas } from "../../grants/services/config-version.service.js";
import { EXPLORE_OWNERS } from "./explore-owners.js";

const MINUTE_MS = 60 * 1000;
const ANSWERS_MINUTES = 5;
const ANSWERS_TTL_MS = ANSWERS_MINUTES * MINUTE_MS;

let answers = null;
let values = null;
let ownerValues = null;

const isFresh = (cached, ttl) =>
  cached !== null && Date.now() - cached.at < ttl;

const ANSWERS = "answers.";

const relative = (path) => path.slice(ANSWERS.length).replaceAll("[*]", "");

// Every answer path the grants' stored question schemas name, relative to
// the answers, once each, with the type the first schema gives it.
const answerPathsOf = (schemas) => {
  const paths = new Map();

  schemas.flatMap(questionPaths).forEach(({ path, type }) => {
    const answer = relative(path);

    if (parsePath(answer) && !paths.has(answer)) {
      paths.set(answer, { path: answer, ...(type && { type }) });
    }
  });

  return [...paths.values()];
};

const OUT_OF_TIME = Symbol("out of time");

// A read that outlasts `timeLeftMs` is answered as out of time; it goes on,
// and is kept when it ends. Its value or error, never a rejection.
const settledOf = (promise) =>
  promise.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );

const within = (reading, timeLeftMs) => {
  if (!Number.isFinite(timeLeftMs)) {
    return settledOf(reading);
  }

  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, Math.max(0, timeLeftMs), OUT_OF_TIME);
  });

  return settledOf(Promise.race([reading, late])).finally(() =>
    clearTimeout(timer),
  );
};

// One read at a time, shared by the requests that arrive while it runs.
const shared = (read) => {
  let reading = null;

  const start = () => {
    reading ??= read().finally(() => {
      reading = null;
    });

    return reading;
  };

  start.forget = () => {
    reading = null;
  };

  return start;
};

const readingAnswers = shared(async () => {
  const paths = answerPathsOf(await findGrantQuestionSchemas());

  answers = { at: Date.now(), paths };

  return paths;
});

const answerPathsFrom = ({ value, error }) => {
  if (error) {
    logger.warn("Explore answer paths not read");

    return [];
  }

  return value === OUT_OF_TIME ? [] : value;
};

// Answer paths are suggestions, not what may be read: without them a query
// still reads, and a failure is never kept.
const loadAnswers = async (timeLeftMs) =>
  isFresh(answers, ANSWERS_TTL_MS)
    ? answers.paths
    : answerPathsFrom(await within(readingAnswers(), timeLeftMs));

// Each owner's sources, as GAS defines them (explore/owners/), described
// as GAS's own are and as GAS's engine reads them (`engine`): built once, on
// first use, never at start-up.
let ownerParts = null;

export const ownerSourceOf = (owner) => (declared) => {
  const engine = engineSourceOf(owner, declared);

  return { ...describeSource(engine), engine };
};

const ownerSources = () => {
  ownerParts ??= EXPLORE_OWNERS.map((owner) => ({
    owner,
    sources: owner.sources.map(ownerSourceOf(owner)),
  }));

  return ownerParts;
};

// Every source a query may name, GAS's own and each owner's, with the
// answer paths; `timeLeftMs` bounds reading those. Nothing is asked of an
// owner: whether it answers shows only when a query reads its source.
export const loadExploreVocabulary = async ({ timeLeftMs = Infinity } = {}) =>
  buildVocabulary({
    own: ownSources(),
    answers: await loadAnswers(timeLeftMs),
    owners: ownerSources(),
  });

// The known values of GAS's own closed paths, by qualified source name then
// path, kept as long as the answer paths.
const loadOwnValues = async () => {
  if (!isFresh(values, ANSWERS_TTL_MS)) {
    const sources = ownSources();
    const known = await Promise.all(
      sources.map((source) => knownValuesOf(source)),
    );

    values = {
      at: Date.now(),
      bySource: new Map(
        sources.map((source, n) => [qualifiedNameOf(source), known[n]]),
      ),
    };
  }

  return values.bySource;
};

// An owner source's known values, its stored facts' read through the
// owner's query endpoint: null when a read failed, which loses only its
// suggestions, logged by source, never a value.
const sourceValuesOf =
  (owner, store) =>
  async ({ name, engine }) => {
    const qualified = `${owner.id}.${name}`;

    try {
      return [
        qualified,
        await knownValuesOf(engine, readOwnerValues(engine, store)),
      ];
    } catch {
      logger.warn(
        `Explore known values of ${qualified} not read from ${owner.label}`,
      );

      return [qualified, null];
    }
  };

// One owner's reads share a query id, a fresh one each time they are
// read, so at most four run there at once. They are GAS's reads, made under
// its service actor whoever's request sets them off, never an operator's.
const readValuesOf = ({ owner, sources }) => {
  const store = remoteStore({
    owner,
    headers: owner.headersOf(EXPLORE_SERVICE_ACTOR),
    queryId: randomUUID(),
  });

  return Promise.all(sources.map(sourceValuesOf(owner, store)));
};

// The known values of every owner's closed paths, by qualified source name
// then path, kept as long as GAS's own when every one was read, never when
// one failed.
const loadOwnerValues = async () => {
  if (isFresh(ownerValues, ANSWERS_TTL_MS)) {
    return { bySource: ownerValues.bySource, failed: false };
  }

  const read = (await Promise.all(ownerSources().map(readValuesOf))).flat();
  const bySource = new Map(read.filter(([, known]) => known !== null));
  const failed = bySource.size < read.length;

  if (!failed) {
    ownerValues = { at: Date.now(), bySource };
  }

  return { bySource, failed };
};

// The known values of every source's closed paths, by qualified source name
// then path; `failed` when an owner's weren't all read.
export const loadExploreValues = async () => {
  const [own, owner] = await Promise.all([loadOwnValues(), loadOwnerValues()]);

  return {
    bySource: new Map([...own, ...owner.bySource]),
    failed: owner.failed,
  };
};

// The editor's vocabulary is kept a minute, one missing an owner's known
// values only FAILED_MS. A kept one is answered at once and built again
// behind it; only the first waits, and requests that arrive while it is
// built share it.
export const VOCABULARY_MS = MINUTE_MS;
export const FAILED_MS = 10_000;

let kept = null;
let building = null;

const keep = ({ vocabulary, failed }) => {
  kept = {
    vocabulary,
    expiresAt: Date.now() + (failed ? FAILED_MS : VOCABULARY_MS),
  };

  return vocabulary;
};

const buildWith = (build) => {
  building ??= build()
    .then(keep)
    .finally(() => {
      building = null;
    });

  return building;
};

// `build` answers `{ vocabulary, failed }`; `failed` keeps it a short while.
export const keptVocabulary = (build) => {
  if (!kept) {
    return buildWith(build);
  }

  if (Date.now() >= kept.expiresAt) {
    buildWith(build).catch(() => {});
  }

  return Promise.resolve(kept.vocabulary);
};

export const forgetExploreVocabulary = () => {
  answers = null;
  values = null;
  ownerValues = null;
  ownerParts = null;
  readingAnswers.forget();
  kept = null;
  building = null;
};
