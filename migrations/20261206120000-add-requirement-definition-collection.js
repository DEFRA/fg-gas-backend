export const up = async (db) => {
  await db
    .collection("agreements__requirement_definitions")
    .createIndex({ code: 1, version: 1 }, { unique: true });
};
