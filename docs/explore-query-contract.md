# Explore query contract, protocol 1

The wire contract between GAS, which runs Explore, and a service that owns data Explore reads
(an **owner**: Caseworking now, grants-ui-backend next). An owner needs none of GAS's code beyond
the two pinned files under "Previews". How GAS's engine maps its reads onto it is GAS's own:
`docs/explore-owners.md`.

**The split.** An owner keeps, in its own code, an allow list of the collections Explore may read
and the indexes a read may use, and runs checked, capped, read-only reads of them. That is all it
knows. Everything about Explore (sources, boxes, facts, refs, index lines, attached collections,
labels, columns, row links) is defined in GAS's code, an owner's sources beside GAS's own, and
GPA gets all of it from GAS. GAS's definitions and an owner's allow list agree by agreement: a
read naming a collection or index the owner does not allow is refused (`COLLECTION`, `HINT`).

One endpoint: `POST /actuators/explore/query`, one checked read of one collection, streamed raw.

Any change to the request, the allowlist, the framing, the statuses or the preview format is a new
protocol number.

---

## 1. Authentication

Each owner authenticates GAS with its own service scheme, always sent as
`authorization: Bearer <token>`:

- Caseworking: its service token.
- grants-ui-backend: a CDP Web Identity JWT from AWS STS `GetWebIdentityToken`, audience
  `grants-ui-backend`.

Both endpoints accept GAS's identity only (grants-ui-backend: the Web Identity path with service
name `fg-gas-backend`, never its shared token). A failed check is `401`.

---

## 2. The owner's allow list

Not on the wire: the owner's own code, checked by its own tests. For each collection Explore may
read:

| Field     | Meaning                                                                                                    |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| `indexes` | Index keys a read may hint, each built by the owner, in key order. `{ _id: 1 }` is always allowed besides. |
| `scan`    | `true`: the collection may be read without a hint (small collections), within the caps.                    |

Caseworking's, for example:

```js
cases: { indexes: [
  { createdAt: -1, _id: -1 },
  { workflowCode: 1, createdAt: -1, _id: -1 },
  { workflowCode: 1, currentConfigVersion: 1, createdAt: -1, _id: -1 },
  { refs: 1, createdAt: -1, _id: -1 },
] },
config_versions: { scan: true },
workflows: { scan: true },
```

---

## 3. Reads: `POST /actuators/explore/query`

### Headers

| Header                   | Value                                                                      | Owner does                                            |
| ------------------------ | -------------------------------------------------------------------------- | ----------------------------------------------------- |
| `authorization`          | section 1                                                                  | `401` if wrong                                        |
| `content-type`           | `application/json`                                                         |                                                       |
| `x-actor`, `x-actor-id`  | the operator, as GAS forwards them on its other calls                      | Required. Audits under them.                          |
| `x-explore-protocol`     | `1`                                                                        | Required. Any other value is refused `PROTOCOL`.      |
| `x-explore-query-id`     | lowercase UUID, one per operator's Explore query, sent on all of its reads | Required. Audits under it; counts its reads.          |
| `x-explore-time-left-ms` | integer ≥ 1: the time GAS has left for this read                           | Required. Deadline = arrival + min(value, owner cap). |

GAS's own reads (an owner's known values, its `$group` distinct reads) carry GAS's service
actor, never an operator: `x-actor` `fg-gas-backend` and `x-actor-id`
`00000000-0000-4000-8000-000000000001`, with a fresh `x-explore-query-id` each time GAS reads them
again. Owners audit them as GAS.

### Body

Plain JSON. `filter`, `pipeline`, `projection`, `sort` and `hint` are canonical Extended JSON v2
(`EJSON.stringify(value, { relaxed: false })`), so Dates, Int64, Decimal128 and ObjectIds
round-trip exactly; the owner reads each with `EJSON.deserialize(value, { relaxed: false })`.

```
{
  "collection": "cases",                      required: a listed collection
  "op":         "find" | "countDocuments" | "estimatedDocumentCount" | "aggregate",
  "filter":     { EJSON },                    find, countDocuments: required ({} allowed)
  "pipeline":   [ EJSON stage, ... ],         aggregate: required, 1 to 20 stages
  "projection": { EJSON },                    find: optional
  "sort":       { EJSON },                    find: optional
  "hint":       { EJSON },                    find, countDocuments, aggregate (rule 3)
  "skip":       0..4999,                      find: optional
  "limit":      1..20001,                     find, countDocuments, aggregate: required
  "preview":    true | { "field": "<name>" }  find: true; aggregate: { field }. Optional.
}
```

Any other field, or a field on an op that does not take it, is refused. At most 4 MiB.

### What the owner checks, whatever GAS sends

1. **Protocol.** `x-explore-protocol` is `1`.
2. **Collection.** On the allow list (section 2).
3. **Op.** One of the four, called through the driver's own method.
4. **Hint.** On `find`, `countDocuments` and `aggregate`: `{ _id: 1 }` or one of the
   collection's allowed indexes, compared as ordered keys with numeric directions. May be absent only
   on a `scan` collection. `estimatedDocumentCount` takes none and is allowed only on a `scan`
   collection.
5. **Sort.** `find` only. Absent, or the last keys of the hint, in its order, with every
   direction as in the index or every direction reversed (`{ createdAt: -1, _id: -1 }` or
   `{ createdAt: 1, _id: 1 }` with the hints above). No sort without a hint.
6. **Caps.** `limit` 1 to 20,001; `skip` at most 4,999. On `aggregate` the owner appends
   `{ $limit: limit }` as the last stage.
7. **Allowlist** (below), at every depth of `filter`, `projection` and `pipeline`. A `$$`
   string is exactly `$$ROOT`. No BSON regular expression or JavaScript code value anywhere.
   Nesting at most 32 deep.
8. **Options the owner sets itself**, none from the body: `maxTimeMS` (section 4),
   `readPreference` (its choice), `allowDiskUse: false` and `raw: true` on `find` and
   `aggregate`, `batchSize` (its choice).

A failed check is `400` (section 5): nothing read, nothing audited, no request value echoed.

### The allowlist, 18 operators

| Place                                          | Operators                                                                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Filter (`filter`, and a `$match` stage's body) | `$and` `$or` `$nor` `$in` `$lt` `$lte` `$gte`                                                                 |
| Pipeline stage                                 | `$match` `$replaceWith` `$project` `$unwind` (keys `path`, `includeArrayIndex`, `preserveNullAndEmptyArrays`) |
| Pipeline stage, only as a pipeline's one stage | `$group`, exactly `{ _id: "$<path>" }` (distinct values of one path)                                          |
| Expression, in `$replaceWith` and `$project`   | `$size` `$sum` `$min` `$max` `$literal`                                                                       |
| Expression, in a `find` projection             | `$bsonSize`, only as `{ $bsonSize: "$$ROOT" }`                                                                |

Everything else is refused: `$exists`, `$expr`, `$regex`, `$where`, `$function`, `$accumulator`,
`$lookup`, `$unionWith`, `$graphLookup`, `$out`, `$merge` and any other `$group` among them.

---

## 4. Answers

### Counts: `countDocuments`, `estimatedDocumentCount`

`200 application/json`, one of:

```json
{ "status": "done", "count": 1234 }
{ "status": "timeout" }
{ "status": "mongoError", "code": 2, "codeName": "BadValue" }
{ "status": "ownerError" }
```

`countDocuments` counts at most `limit`.

### Records: `find`, `aggregate`

`200 application/octet-stream`, `cache-control: no-store`, chunked. Frames, each
a tag byte then one BSON document:

| Tag    | Document                                                                                  |
| ------ | ----------------------------------------------------------------------------------------- |
| `0x01` | A record: the bytes mongod returned, never decoded; or, with `preview`, as in "Previews". |
| `0x02` | The status. Exactly one, last.                                                            |

| `status`       | Meaning                                                             | Fields                                               |
| -------------- | ------------------------------------------------------------------- | ---------------------------------------------------- |
| `"done"`       | The cursor ended before `limit`.                                    | `sent`                                               |
| `"limit"`      | `sent` reached `limit`; there may be more.                          | `sent`                                               |
| `"tooBig"`     | The next record would take the answer past 32 MiB; it was not sent. | `sent`                                               |
| `"timeout"`    | The deadline passed, or mongod answered 50 (MaxTimeMSExpired).      | `sent`                                               |
| `"mongoError"` | mongod failed.                                                      | `sent`, `code` (Int32), `codeName`, maybe `sizeType` |
| `"ownerError"` | The owner failed.                                                   | `sent`                                               |

`sent` (Int32) is the number of record frames sent; each is whole. A stream with no status frame
is a failed read. `code`/`codeName` are mongod's, never its message. For code 17124 (`$size` of a
non-array) the owner may add `sizeType`, the type name from mongod's message, matching
`^[A-Za-z]{1,24}$`.

**Byte cap.** 32 MiB of record frames, each counted as 1 + its document's length.

**Time.** `maxTimeMS` is what is left, once the read's audit is written, of
min(`x-explore-time-left-ms`, the owner's cap; Caseworking 10,000). With none left the owner
answers `timeout` unread. It also stops at the deadline between records.

**Ending early.** When GAS closes the connection the owner closes the cursor (killing it on
mongod) and frees its slot. It waits for `drain` when a write returns false.

### Previews

With `preview`, the owner replaces each record before sending it: on `find`, the whole record by
its preview envelope; on `aggregate` with `{ field }`, the value of that top-level embedded
document, in place, by its envelope (a result without it ends the read with `ownerError`).

| Element      | BSON type         | Value                                           |
| ------------ | ----------------- | ----------------------------------------------- |
| `doc`        | embedded document | The start of the document, at most 8,192 bytes. |
| `truncated`  | boolean           | Whether anything was cut.                       |
| `quotedKey`  | boolean           | Whether a cut key had to be quoted.             |
| `size`       | Int32             | The whole document's length in bytes.           |
| `valueCount` | Int32             | The values it holds, at every depth.            |

The cut is normative as GAS's `document-start.js` and `bson-bytes.js`, which owners copy byte for
byte with their tests, pinned by a sha256 file. The byte cap counts envelopes.

---

## 5. Failures

| Status | When                                                                   | Body                                                                     |
| ------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 200    | A read that passed the checks, whatever happened after: see its status | section 4                                                                |
| 400    | A check failed                                                         | `{ "statusCode": 400, "reason": "EXPLORE_QUERY_REFUSED", "refusal": R }` |
| 401    | Authentication                                                         |                                                                          |
| 413    | Body over 4 MiB                                                        |                                                                          |
| 429    | The owner is full, or the query has 4 reads running                    | `{ "statusCode": 429, "reason": "EXPLORE_QUERY_BUSY" }`                  |
| 500    | The owner failed before answering                                      |                                                                          |

`R`: `PROTOCOL`, `INVALID` (headers, body, EJSON, nesting, a value type), `COLLECTION`, `OPERATOR`, `HINT`,
`SORT`, `LIMITS`.

**Concurrency.** At most a fixed number of reads at once per owner instance (Caseworking 8), and at
most 4 per `x-explore-query-id`; beyond either, `429`. GAS sends at most 4 at once per query.

**Audit.** Each owner audits for itself: once per query id and collection, before the first record
or count of the query's first read of that collection leaves; every read of that collection for that
query waits for it. The audit names the query id, the collection and the op of that first read.
Never a filter value. Each read's outcome is logged, not audited.

---

## 6. Owner's data requirements

Not wire format, but what GAS's description of a source may need of the owner's records, agreed
per source before the owner deploys (section 8):

- every index on its allow list built by a migration;
- where GAS offers ref search on a collection, a top-level `refs` array of
  `<kind>:<value trimmed, lower-cased>` strings on every record, and its index.

---

## 7. Owner's checklist

For an implementer in another service (hapi, Joi, `mongodb` driver 7, one or more databases).

**Allow list**

- [ ] Declare the allow list (section 2) in code: each collection Explore may read, the one
      database it lives in (grants-ui-backend: `stateDb` or `configDb`), its index keys in key
      order, and `scan` for a small collection read whole. Agree it with GAS: every index key GAS's
      definition of your sources hints must be on it, and nothing more.
- [ ] Build every listed index key in a migration (section 6); keep every record's `refs` array
      where GAS offers ref search.
- [ ] A unit test checks the allow list: each key well formed, each a migration builds.

**Query endpoint**

- [ ] `POST /actuators/explore/query`, your service authentication accepting GAS's identity only
      (section 1), `payload: { maxBytes: 4 * 1024 * 1024 }`, `cache: { otherwise: "no-store" }`.
- [ ] Joi for the headers (section 3) and the body; unknown fields refused. Each op takes only its
      fields. `x-explore-protocol` other than `1` is `PROTOCOL`.
- [ ] `EJSON.deserialize(field, { relaxed: false })` for `filter`, `pipeline`, `projection`,
      `sort`, `hint`; a throw is `INVALID`.
- [ ] Walk every key and value at every depth: the allowlist per place, `$group` only as a
      pipeline's one stage `{ _id: "$<path>" }`, `$$ROOT` only, no BSONRegExp or Code value, depth
      ≤ 32. Test each operator on the list is accepted in its place and refused elsewhere, and that
      each of `$where`, `$expr`, `$regex` (both forms), `$function`, `$accumulator`, `$lookup`,
      `$unionWith`, `$graphLookup`, `$out`, `$merge`, any other `$group`, `$exists`, `$$NOW` is
      refused at depth 0, inside `$and`, and inside a stage.
- [ ] Collection, hint, sort, `limit`, `skip` and `estimatedDocumentCount` rules (section 3),
      comparing hints and sorts as ordered key lists with numeric directions.
- [ ] Refusals answer `400` with the codes in section 5, write no audit, and log the code only.

**Running the read**

- [ ] Call the driver's `find`, `aggregate`, `countDocuments` or `estimatedDocumentCount` on the
      mapped database, with `maxTimeMS`, your `readPreference`, and on `find`/`aggregate`
      `raw: true`, `allowDiskUse: false`, your `batchSize`. Append `{ $limit }` to a pipeline.
- [ ] Counts: JSON status (section 4). Code 50 is `timeout`; other driver errors with a numeric
      `code` are `mongoError` with `code`/`codeName`; anything else `ownerError`.
- [ ] Records: stream frames from a Node `Readable` as hapi's response,
      `application/octet-stream`. Write each raw record (or its preview envelope)
      with tag `0x01`, honour back-pressure, count records (`sent`) and bytes, stop at `limit`, the
      byte cap or the deadline, and always end with one `0x02` status frame, mid-stream failures
      included.
- [ ] On the client going before the end (response `close` without `writableEnded`), close the
      cursor and free the slot.
- [ ] Never put mongod's message, a filter, or a record value in a response or a log. Logs
      interpolate values into the message; no context objects.

**Previews**

- [ ] Copy `document-start.js` and `bson-bytes.js`, with their tests and `SHARED.sha256`, byte for
      byte. Build the envelope from the raw bytes, never decoding the record.

**Concurrency and audit**

- [ ] A per-instance limit on running reads (8 to start) and 4 per query id; either full is `429`.
- [ ] Audit once per query id and collection, before the first record or count of the query's
      first read of that collection leaves, keeping a small in-memory set of recent query ids and
      collections (bounded, expiring after the query's deadline): actor, `x-explore-query-id`,
      collection and op, never a filter value. A query id seen by two instances may be audited
      twice. Log each read's outcome (status, `sent`) when it ends.

**Tests that matter most**

- [ ] The allowlist walker, exhaustively (above).
- [ ] A stream cut by the byte cap ends with whole records and `tooBig`; a dropped client closes the
      cursor; an expired `maxTimeMS` mid-stream ends with `timeout`.
- [ ] Round trip: an Int64, a Decimal128, an ObjectId and a Date in a filter match exactly the
      records they match in mongosh.
- [ ] The copied preview tests pass unchanged.
- [ ] A distinct-values read (`aggregate`, `[{ $group: { _id: "$<fact>" } }]`, `limit` 101) through
      each listed index a fact leads is accepted.

---

## 8. Implementing an owner

For a team adding its service as an owner. Read sections 1 to 7 first; this section is the order
of work, where to copy from, and what Caseworking learnt doing it.

**Who does what**

| The owner                                                      | GAS                                                                                                       |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `POST /actuators/explore/query`, accepting GAS's identity only | The definition of the owner's sources: fields, time field, labels, columns, the index lines it plans with |
| The allow list of collections and index keys, in its code      | Planning, filtering, paging, documents, downloads                                                         |
| The indexes, built by its migrations                           | Showing the owner's data in GPA                                                                           |
| The checks, caps, rooms and audit of section 7                 | Checking every answer the owner sends                                                                     |

GAS's team writes GAS's side (`docs/explore-owners.md`, "Where an owner's sources live"); the
owner reviews what it says about its data.

**Order of work**

1. Agree with GAS: the owner's service name in queries (`db.<service>.<source>`) and each
   source's name; for each collection, its database, the field that orders it in time and the
   fields operators look records up by (each an index line, section 6); for each of those, the
   BSON type it is stored as, since Explore compares by type as MongoDB does (a number stored in
   some records and text in others is two values); and the owner's caps: its time cap and read
   preference (section 3) and its reads per instance (section 7).
2. The owner builds the endpoint by the checklist (section 7) and the index migrations, and
   deploys. Nothing calls it yet.
3. GAS adds the owner's sources and its entry, and deploys. The owner's data appears in GPA's
   Explore.

**Where to copy from.** Caseworking (fg-cw-backend) is the reference implementation, all of it
about 1,000 lines of code besides tests:

| What                                       | In fg-cw-backend                                                                                                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Allow list and its test                    | `src/actuators/explore/collections.js`                                                                                        |
| Request schema and checks, operator walker | `src/actuators/schemas/explore-query-request.schema.js`, `src/actuators/explore/query-check.js`, `allowlist.js`, `limits.js`  |
| Route and the read                         | `src/actuators/routes/explore-query.route.js`, `src/actuators/use-cases/explore-query.use-case.js`, `src/common/read-only.js` |
| Framed records, counts                     | `src/actuators/explore/record-stream.js`, `query-answers.js`                                                                  |
| Previews                                   | `src/actuators/explore/preview-envelope.js` around the two pinned files in `src/common/raw-bson/`                             |
| Rooms and audit                            | `src/actuators/explore/read-rooms.js`, `audited-queries.js`                                                                   |
| End-to-end tests                           | `test/actuators/explore-query.test.js`                                                                                        |

The pinned files are kept byte-identical by `scripts/shared-files.js` (`npm run shared:hash`
rewrites `SHARED.sha256`, `src/common/shared-files.test.js` checks it); copy the script too, and
leave the pinned files out of the formatter and linter. Their tests are vitest; under jest, drop
the `import … from "vitest"` line and they run as they are.

**What Caseworking learnt**

- Close a cursor exactly once. When the client-abort path and the stream's end both called
  `cursor.close()`, the second ended the session first and the driver dropped the first one's
  `killCursors`: the cursor stayed open on mongod.
- A `Readable`'s `_read` can arrive while the pump is mid-push and be lost, and the stream hangs.
  Drive the pump with a resume promise, not a "reading" flag.
- `EJSON.deserialize(value, { relaxed: false })` turns a top-level `{ $regex }` or `{ $date }`
  into a value, so check for BSONRegExp and Code after deserialising, never on the JSON. A
  malformed `{ "$numberInt": "x" }` comes out as `0`, not an error: check the Extended JSON shapes
  you accept.
- Decimal128 `1.10` equals `1.1` in a query; round-trip tests need values that really differ.
- In tests, `response.once("data")` consumes the first chunk; read the whole body.

---

## 9. Deploy order

GAS and an owner on this protocol deploy together: an older GAS's reads go to a path this owner
does not serve, and this GAS's reads carry a protocol an older owner does not know, so each is
refused, never misread. Streaming through the platform (a chunked binary answer not buffered by the
proxy, and GAS closing the connection reaching the owner promptly) is verified on each environment
after deploy.
