import { MongoClient } from "mongodb";
import { env } from "node:process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { up as addRequirementDefinitionCollection } from "../../migrations/20261206120000-add-requirement-definition-collection.js";

const COLLECTION = "agreements__requirement_definitions";

let client;
let db;

// Its own database, so dropping the collection leaves the running service's alone.
beforeAll(async () => {
  client = await MongoClient.connect(env.MONGO_URI);
  db = client.db("add-requirement-definition-collection-test");
});

beforeEach(async () => {
  await db.dropDatabase();
});

afterAll(async () => {
  await db?.dropDatabase();
  await client?.close();
});

describe("adding the requirement definition collection", () => {
  it("creates a unique index on code and version", async () => {
    await addRequirementDefinitionCollection(db);

    const index = (await db.collection(COLLECTION).indexes()).find(
      ({ key }) => key.code === 1,
    );
    expect(index).toEqual(
      expect.objectContaining({ key: { code: 1, version: 1 }, unique: true }),
    );
  });

  it("has been applied to the service's database", async () => {
    const indexes = await client.db().collection(COLLECTION).indexes();

    expect(indexes).toContainEqual(
      expect.objectContaining({ key: { code: 1, version: 1 }, unique: true }),
    );
  });

  it("can run again", async () => {
    await addRequirementDefinitionCollection(db);
    await addRequirementDefinitionCollection(db);

    expect(await db.collection(COLLECTION).indexes()).toHaveLength(2);
  });
});
