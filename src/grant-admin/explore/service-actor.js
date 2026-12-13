// The actor GAS's own Explore reads of an owner are made under: an
// owner source's known values, its `$group` reads of distinct values.
// They are GAS's reads, not an operator's, so whoever's request happens to
// set them off the owner audits them as GAS. `actorId` is fixed, not any
// operator's Entra object id: a version 4 UUID, as Caseworking's "x-actor-id"
// must be, that names no person. Operator queries go on naming the operator.
export const EXPLORE_SERVICE_ACTOR = Object.freeze({
  actor: "fg-gas-backend",
  actorId: "00000000-0000-4000-8000-000000000001",
});
