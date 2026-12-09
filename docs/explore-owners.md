# Explore owners, GAS's side

How GAS defines and reads an owner's Explore sources: where they live, and every read GAS's
engine sends to an owner. The wire contract itself is `docs/explore-query-contract.md`; owners need
only that. Read this when adding an owner: its allow list must cover the collections and index
keys these reads name.

## How a query reaches an owner

GPA sends the operator's query to GAS. GAS plans it from its own definition of the owner's
source, then sends each read the plan needs to the owner's query endpoint. The owner checks each
read against its allow list, runs it, and streams the records back. GAS evaluates them and answers
GPA with rows.

```mermaid
sequenceDiagram
    participant GPA
    participant GAS
    participant CW as Caseworking (owner)
    GPA->>GAS: db.cw.cases.find(...)
    GAS->>GAS: plan from owners/cw.sources.js
    loop each read the plan needs
        GAS->>CW: POST /actuators/explore/query
        CW->>CW: check against its allow list, run the read
        CW-->>GAS: raw BSON frames + status
    end
    GAS-->>GPA: rows
```

## Where an owner's sources live

An owner's sources are GAS's own definitions, checked-in data beside GAS's own sources:
Caseworking's `cases`, `workflows` and `events` in `src/grant-admin/explore/owners/cw.sources.js`,
frozen on the owner's entry (`sources`) in `src/grant-admin/use-cases/explore-owners.js`, in the descriptor shape
`src/grant-admin/explore/descriptors.js` validates (`ownerSourcesSchema`) and builds GAS's
engine sources from (`engineSourceOf`). `src/grant-admin/explore/owners/owners.test.js` validates
every owner's definitions and pins the index keys each collection is hinted by, which must match
the owner's allow list; nothing is validated at start-up. The owners themselves (id, label,
service code, sources, query call, operator headers, failure) are
`src/grant-admin/use-cases/explore-owners.js`; Caseworking's client is
`src/grant-admin/repositories/cw-explore.repository.js`.

The vocabulary lists every owner source statically: whether an owner answers shows only when
a query reads its source (`UNREACHABLE`, `TIMED_OUT`, `ERRORED`).

GAS's engine reads every source through the source's store (`src/common/explore/store.js`): GAS's
own through the local store, in process, and an owner's through the remote store
(`src/grant-admin/explore/remote-store.js`), which sends each read as one request to the owner's
query endpoint. A big source's box declares its index lines as a bucket does; the keys GAS hints are
`src/common/buckets/bucket.js` `keyOf`/`indexKeysOf`:

```
{ <lead...>: 1, <line...>: 1, <time.field>: -1, _id: -1 }   one per line in [[]] + indexes
{ <lead...>: 1, refs: 1,     <time.field>: -1, _id: -1 }
```

plus `{ _id: 1 }`. A small source's collection, and every attached collection, is read whole,
never hinted: the owner lists it `scan`.

## Every read the engine makes, as a request

"box" means the box's collection; "line" the declared key the plan chose. Every read but an
estimate carries an explicit `limit`. Functions are in `src/common/explore/` unless named
otherwise. No read names a source: only the collection.

| #   | Engine read                                                                                | op                     | collection       | filter / pipeline                                                                                                                    | projection                  | sort               | hint                                                       | skip  | limit                            | preview          |
| --- | ------------------------------------------------------------------------------------------ | ---------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- | ------------------ | ---------------------------------------------------------- | ----- | -------------------------------- | ---------------- |
| 1   | `countBox`, `run-box.js` (exact count, sort pre-count, group/unwind pre-count in `run.js`) | countDocuments         | box              | match parts, residual facts, recheck                                                                                                 |                             |                    | line                                                       |       | cap + 1: 5,001 / 10,001 / 20,001 |                  |
| 2   | `readEdge`, `run-box.js` (also `settled`, `run.js`)                                        | find                   | box              | as 1, plus `$or` keyset                                                                                                              | `{ <time>: 1, _id: 1 }`     | desc               | line                                                       | 4,999 | 1                                |                  |
| 3   | window, `run-box.js`                                                                       | find                   | box              | as 1, plus `$lte`/`$nor` keyset and `$gte`/`$nor` edge                                                                               | used paths (+ size)         | desc               | line                                                       |       | 5,002                            |                  |
| 4   | `readSorted`, `run-box.js` (after 1)                                                       | find                   | box              | as 1                                                                                                                                 | used paths                  | desc               | line                                                       |       | 5,001                            |                  |
| 5   | `readNewest`, `run-box.js`                                                                 | find                   | box              | as 1                                                                                                                                 | used paths                  | desc or asc        | line                                                       |       | query limit, ≤ 5,000             |                  |
| 6   | `readUnwound`, `run-box.js`; `groupBox`, `run.js`                                          | find                   | box              | as 1                                                                                                                                 | used paths                  | desc or asc / desc | line                                                       |       | 20,001                           |                  |
| 7   | `idDocs`, `run-box.js`                                                                     | find                   | box              | `_id $in` (≤ 50) and the line's filled facts                                                                                         | used paths                  |                    | `{ _id: 1 }`                                               |       | ids, ≤ 50                        |                  |
| 8   | `readLocal`, `run-full.js`                                                                 | estimatedDocumentCount | small box        |                                                                                                                                      |                             |                    |                                                            |       |                                  |                  |
| 9   | `readLocal`, `run-full.js`                                                                 | find                   | small box        | `{}`                                                                                                                                 | local paths (+ size)        |                    | none                                                       |       | 20,001                           |                  |
| 10  | `readAttached`, `run-full.js`                                                              | find                   | attached         | `{ <foreign>: { $in } }` of at most 1,000 keys per read, or `{}` for a join on several keys                                          | attached paths              |                    | none                                                       |       | 20,001                           |                  |
| 11  | `aggregated` via `readAll`, `document-read.js` (documents, previews, `readBare`)           | aggregate              | box or small box | `$match` ids and line, `$replaceWith`, `$project` tests, per unwind `$unwind` + `$match $or`, `$replaceWith` key, `$project` columns |                             |                    | `{ _id: 1 }`                                               |       | rows in the chunk, ≤ 50          | `{ field: "d" }` |
| 12  | `failsOn`, `document-read.js`                                                              | aggregate              | as 11            | as 11, one count column                                                                                                              |                             |                    | `{ _id: 1 }`                                               |       | as 11                            |                  |
| 13  | `testOf`, `document-read.js`                                                               | find                   | as 11            | `_id` and line                                                                                                                       | `f.` test paths, unprefixed |                    | `{ _id: 1 }`                                               |       | 1                                |                  |
| 14  | `readWhole`, `document-read.js`                                                            | find                   | as 11            | `_id` and line                                                                                                                       | none, or `{ _id: 0 }`       |                    | `{ _id: 1 }`                                               |       | 1                                | `true`           |
| 15  | `joinedTestsOf`, `document-joined.js`                                                      | find                   | attached         | `$or` of foreign keys, chunks of 50                                                                                                  | test paths                  |                    | none                                                       |       | 20,001                           |                  |
| 16  | `fetchJoined`, `document-joined.js`                                                        | find                   | attached         | `_id $in` (≤ 50)                                                                                                                     | shown paths, or none        |                    | none, or `{ _id: 1 }`                                      |       | ids in the chunk                 |                  |
| 17  | known values, `src/grant-admin/explore/owner-values.js` `readOwnerValues`                  | aggregate              | box or small box | `[{ $group: { _id: "$<fact>" } }]`, one per `stored` fact                                                                            |                             |                    | big: the key of the first line the fact leads; small: none |       | 101                              |                  |

Read 17 is the vocabulary's, not a query's: sent as GAS's service actor (`fg-gas-backend`), never
an operator, under a fresh query id each time, its read time GAS's read timeout. It drops `null`, sorts by `String(a).localeCompare(String(b))`, and
suggests the values, or none when more than 100 or the read failed
(`src/grant-admin/use-cases/load-explore-vocabulary.js`); a failure loses only those suggestions,
keeps the vocabulary 10 seconds instead of 60, and is logged by source only. GAS's own sources read
the same values in process (`src/common/buckets/engine.js` `readStoredValues`).

Never sent to an owner: `stored-document.js` (service-local), and the bucket list API's reads (the
shared bucket files stay pinned by `src/common/buckets/SHARED.sha256`).

A window read past its edge (records written since) ends with `limit`, and GAS ends the window at
its last record. Read 10 keeps every request well under the 4 MiB body cap; Caseworking's one
attach joins on two keys, so sends `{}`.

Where each operator comes from:

| Operator                             | Sent by                                                                                                                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$and`                               | `buckets/engine.js` `and`, every read                                                                                                                                       |
| `$or`                                | `run-box.js` edge keyset; `plan.js` ref recheck; `document-read.js` positions; `document-joined.js` join keys                                                               |
| `$nor`                               | `buckets/engine.js` window keyset and within edge                                                                                                                           |
| `$in`                                | `buckets/engine.js` asked and filled facts (with `null`) and refs; `plan.js` recheck; `run-box.js` and `document-read.js` ids; `run-full.js` and `document-joined.js` joins |
| `$lt`                                | `run-box.js` edge keyset; `buckets/engine.js` within edge                                                                                                                   |
| `$lte`                               | `buckets/engine.js` time range and window keyset                                                                                                                            |
| `$gte`                               | `buckets/engine.js` time range and within edge                                                                                                                              |
| `$match`, `$replaceWith`, `$project` | `document-read.js`                                                                                                                                                          |
| `$unwind`                            | `document-projection.js`                                                                                                                                                    |
| `$group` (distinct values)           | `src/grant-admin/explore/owner-values.js`, read 17                                                                                                                          |
| `$size`, `$sum`, `$min`, `$max`      | `document-projection.js` count/sum/min/max columns                                                                                                                          |
| `$literal`                           | `document-projection.js` empty document                                                                                                                                     |
| `$bsonSize`                          | `fields.js` record size when documents follow                                                                                                                               |
