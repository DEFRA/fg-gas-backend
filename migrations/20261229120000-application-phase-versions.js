import { logger } from "../src/common/logger.js";

// FGP-1739: each phase's answers become its v1, so a phase can hold more than
// one version. Values are written as literals, not imported from the model,
// so a later change to the model cannot change what this migration writes.
//
// Every application is checked before anything is written. One that cannot
// be converted stops the migration, and so GAS, naming it: migrations run
// before the server starts.

const BATCH_SIZE = 500;

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isConverted = (phase) =>
  isPlainObject(phase) &&
  Array.isArray(phase.versions) &&
  !("answers" in phase);

const isLegacy = (phase) =>
  isPlainObject(phase) &&
  typeof phase.code === "string" &&
  isPlainObject(phase.answers) &&
  !("versions" in phase);

const submittedAtOf = (application) =>
  application.submittedAt ?? application.createdAt;

const configVersionOf = (application) =>
  application.originalConfigVersion ?? application.configVersion;

// "convert", "skip", or the reason it cannot be converted.
const classify = (application) => {
  const { phases } = application;

  if (!Array.isArray(phases)) {
    return "phases is not an array";
  }

  if (phases.every(isConverted)) {
    return "skip";
  }

  if (!phases.every(isLegacy)) {
    return "a phase has no code or answers, or mixes answers and versions";
  }

  if (!submittedAtOf(application)) {
    return "no submittedAt or createdAt";
  }

  if (typeof configVersionOf(application) !== "string") {
    return "no config version";
  }

  return "convert";
};

const toVersionedPhase = (application) => {
  const submittedAt = submittedAtOf(application);
  const configVersion = configVersionOf(application);

  return ({ answers, ...phase }) => ({
    ...phase,
    versions: [
      {
        version: 1,
        source: "CUSTOMER",
        submittedAt,
        configVersion,
        answers,
      },
    ],
  });
};

const projection = {
  clientRef: 1,
  code: 1,
  phases: 1,
  submittedAt: 1,
  createdAt: 1,
  originalConfigVersion: 1,
  configVersion: 1,
};

const checkAll = async (applications) => {
  const problems = [];
  let toConvert = 0;
  let skipped = 0;

  for await (const application of applications.find({}, { projection })) {
    const result = classify(application);

    if (result === "convert") {
      toConvert += 1;
    } else if (result === "skip") {
      skipped += 1;
    } else {
      problems.push(`${application.code}/${application.clientRef}: ${result}`);
    }
  }

  return { problems, toConvert, skipped };
};

const writeBatch = async (applications, batch) => {
  if (batch.length === 0) {
    return;
  }

  const { matchedCount } = await applications.bulkWrite(
    batch.map(({ _id, phases, versioned }) => ({
      updateOne: {
        // The old phases too, so a document changed since it was read is not
        // overwritten.
        filter: { _id, phases },
        update: { $set: { phases: versioned } },
      },
    })),
    { ordered: false },
  );

  if (matchedCount !== batch.length) {
    throw new Error(
      `${batch.length - matchedCount} applications changed while their phases were being converted`,
    );
  }
};

export const up = async (db) => {
  const startedAt = performance.now();
  const applications = db.collection("applications");

  const { problems, toConvert, skipped } = await checkAll(applications);

  if (problems.length > 0) {
    throw new Error(
      `${problems.length} applications cannot be converted to phase versions, so none were: ${problems.join("; ")}`,
    );
  }

  let batch = [];
  let converted = 0;

  for await (const application of applications.find({}, { projection })) {
    if (classify(application) !== "convert") {
      continue;
    }

    batch.push({
      _id: application._id,
      phases: application.phases,
      versioned: application.phases.map(toVersionedPhase(application)),
    });

    if (batch.length === BATCH_SIZE) {
      await writeBatch(applications, batch);
      converted += batch.length;
      batch = [];
    }
  }

  await writeBatch(applications, batch);
  converted += batch.length;

  logger.info(
    `Converted ${converted} of ${toConvert} applications to phase versions; ${skipped} were already converted; took ${Math.round(performance.now() - startedAt)} ms`,
  );
};
