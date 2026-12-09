import { logger } from "../../common/logger.js";
import { publicVocabulary } from "../explore/vocabulary.js";
import {
  keptVocabulary,
  loadExploreValues,
  loadExploreVocabulary,
} from "./load-explore-vocabulary.js";

// `failed` when an owner's known values weren't read: kept a short while.
const build = async () => {
  const [loaded, values] = await Promise.all([
    loadExploreVocabulary(),
    loadExploreValues(),
  ]);

  return {
    vocabulary: publicVocabulary(loaded, values.bySource),
    failed: values.failed,
  };
};

// The sources and paths a query may name, closed paths with their known
// values, for the editor, each by its qualified name. An owner's stored
// values are read under GAS's service actor; without them its paths suggest
// none.
export const exploreVocabularyUseCase = async () => {
  const vocabulary = await keptVocabulary(build);

  logger.info(`Explore vocabulary (${vocabulary.sources.length} sources)`);

  return vocabulary;
};
