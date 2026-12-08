import { knownValuesOf } from "../../common/explore/describe.js";
import { logger } from "../../common/logger.js";
import { parsePath } from "../../common/explore/paths.js";
import { engine } from "../explore/engine.js";
import { questionPaths } from "../explore/question-paths.js";
import { ownSources, qualifiedNameOf } from "../explore/sources.js";
import { buildVocabulary } from "../explore/vocabulary.js";
import { findGrantQuestionSchemas } from "../../grants/services/config-version.service.js";
import { EXPLORE_UPSTREAMS } from "./explore-upstreams.js";

const MINUTE_MS = 60 * 1000;
const ANSWERS_MINUTES = 5;
const ANSWERS_TTL_MS = ANSWERS_MINUTES * MINUTE_MS;
const UPSTREAM_TTL_MS = MINUTE_MS;

let answers = null;
let values = null;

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

// Each upstream's last sources answer, by its id, as `{ at, sources, good }`:
// `good` when it runs GAS's engine. It stays after a failure, so the sources
// it named are refused with why rather than unknown.
const lastAnswers = new Map();
const readings = new Map();

const ENGINE_MISMATCH = "ENGINE_MISMATCH";

// An upstream whose engine isn't GAS's can't be asked a query GAS checked:
// its answer is kept only for the sources it names.
const readSources = (upstream) => async () => {
  const answer = await upstream.findSources();
  const good = answer.engine === engine;

  lastAnswers.set(upstream.id, {
    at: Date.now(),
    sources: answer.sources,
    good,
  });

  if (!good) {
    logger.error(
      `Explore sources of ${upstream.label} refused: engine ${answer.engine ?? "missing"}, not ${engine}`,
    );

    throw upstream.failure(ENGINE_MISMATCH);
  }

  return answer.sources;
};

const readingOf = (upstream) => {
  if (!readings.has(upstream.id)) {
    readings.set(upstream.id, shared(readSources(upstream)));
  }

  return readings.get(upstream.id);
};

const knownOf = (upstream) => lastAnswers.get(upstream.id)?.sources ?? [];

const upstreamFrom = (upstream, { value, error }) => {
  if (!error && value !== OUT_OF_TIME) {
    return { upstream, sources: value };
  }

  return {
    upstream,
    failure: error ?? upstream.failure("TIMED_OUT"),
    known: knownOf(upstream),
  };
};

const isGoodAndFresh = (last) =>
  isFresh(last ?? null, UPSTREAM_TTL_MS) && last.good;

// A good answer is kept a minute; a failure never is.
const loadUpstream = async (upstream, timeLeftMs) => {
  const last = lastAnswers.get(upstream.id);

  return isGoodAndFresh(last)
    ? { upstream, sources: last.sources }
    : upstreamFrom(upstream, await within(readingOf(upstream)(), timeLeftMs));
};

const notAsked = (upstream) => ({
  upstream,
  failure: upstream.failure("ERRORED"),
  known: [],
});

const upstreamPartFor = (asked, timeLeftMs) => (upstream) =>
  asked.includes(upstream.id)
    ? loadUpstream(upstream, timeLeftMs)
    : notAsked(upstream);

const ALL_UPSTREAMS = EXPLORE_UPSTREAMS.map(({ id }) => id);

// `upstreams` names, by id, the upstreams whose sources are asked for; the
// others are left unasked, for a query that reads none of theirs.
// `timeLeftMs` bounds every read.
export const loadExploreVocabulary = async ({
  upstreams = ALL_UPSTREAMS,
  timeLeftMs = Infinity,
} = {}) => {
  const [paths, ...answered] = await Promise.all([
    loadAnswers(timeLeftMs),
    ...EXPLORE_UPSTREAMS.map(upstreamPartFor(upstreams, timeLeftMs)),
  ]);

  return buildVocabulary({
    own: ownSources(),
    answers: paths,
    upstreams: answered,
  });
};

// The known values of GAS's own closed paths, by qualified source name then
// path, kept
// as long as the answer paths.
export const loadExploreValues = async () => {
  if (!isFresh(values, ANSWERS_TTL_MS)) {
    const sources = ownSources();
    const known = await Promise.all(sources.map(knownValuesOf));

    values = {
      at: Date.now(),
      bySource: new Map(
        sources.map((source, n) => [qualifiedNameOf(source), known[n]]),
      ),
    };
  }

  return values.bySource;
};

// The editor's vocabulary is kept a minute, one missing a source only
// FAILED_MS. A kept one is answered at once and built again behind it; only
// the first waits, and requests that arrive while it is built share it.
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
  readingAnswers.forget();
  lastAnswers.clear();
  readings.clear();
  kept = null;
  building = null;
};
