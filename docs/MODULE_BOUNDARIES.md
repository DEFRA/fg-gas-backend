# Module Boundaries

## Bounded Contexts

| Module           | Path                  | Description                                                                                     |
| ---------------- | --------------------- | ----------------------------------------------------------------------------------------------- |
| `grants`         | `src/grants/`         | Grants and Application sub-domain (grant lifecycle, applications)                               |
| `agreements`     | `src/agreements/`     | Agreements domain (separate bounded context)                                                    |
| `payments`       | `src/payments/`       | Payments domain (Payments, claim IDs, invoice numbering)                                        |
| `grant-admin`    | `src/grant-admin/`    | Backend-for-frontend (BFF) for `fg-grants-platform-admin`'s admin screens - not a domain module |
| `test-endpoints` | `src/test-endpoints/` | Inbound QA adapter for the feature-flagged `/api/test` routes                                   |
| `auth`           | `src/auth/`           | Authentication and authorisation                                                                |
| `common`         | `src/common/`         | Shared infrastructure and context-neutral mapping utilities                                     |
| `events`         | `src/events/`         | Shared event domain: what an inbox/outbox event IS and means                                    |

## Forbidden Imports

`agreements`, `grants` and `payments` must not directly import each other's internals (models, repositories, use-cases, services, routes, schemas, etc.). The boundary is enforced in both directions, except for explicitly documented reviewed seams below. Direct cross-module imports create hidden coupling that prevents either context from evolving independently.

`grant-admin` is a backend-for-frontend (BFF) for `fg-grants-platform-admin`, not a peer domain module - it shapes screens, `grants` owns the rules. It validates and maps HTTP/UI concerns only: no access to Grants models, repositories, schemas, use cases or general services. Its only way into Grants is seven reviewed services - `entitlement.service.js`, `claims.service.js`, `application-read.service.js`, `allow-list.service.js`, `config-version.service.js`, `grant-settings.service.js`, `requirements-access.service.js`. `grants` never imports from `grant-admin`, and `grant-admin` enters `agreements` only through `agreement-requirements.service.js`. See [View models vs. services](#view-models-vs-services) for the same split enforced inside `grant-admin` itself.

`payments` knows nothing about the modules that source a Payment: it never imports `agreements` or `grants`, and it takes the identifiers it needs as plain values.

`test-endpoints` is an inbound adapter, not a peer domain module, and is registered only when `ENABLE_TEST_ENDPOINTS` is true. It deliberately reuses the Agreements command handlers so test-created data is identical to normally processed data — see [Test endpoint entry points](#test-endpoint-entry-points). `agreements` never imports from `test-endpoints`.

This is enforced by the `import-x/no-restricted-paths` rule in `eslint.config.js` and runs on every local commit (via lint-staged) and in CI (`npm run lint`).

## Allowed Integration Seams

When Agreements needs to collaborate with Grants, use one of these approved seams:

| Seam                                      | How                                                                                                                                                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HTTP / REST API**                       | Call the Grants HTTP endpoints; do not share route handlers or controllers                                                                                                                                                      |
| **Events**                                | Publish to or consume from SNS/SQS topics; event shapes live in `src/*/events/`                                                                                                                                                 |
| **Commands**                              | Send commands through the internal command target; command shapes live in `src/*/commands/`                                                                                                                                     |
| **Durable publications**                  | Pass producer-owned events or commands to `saveEvents` in the caller's transaction. Direct inbox/outbox collection access belongs to the Events module and the documented Grant Admin seam.                                     |
| **Shared infrastructure**                 | Import from `src/common/` (logger, DB client, messaging helpers)                                                                                                                                                                |
| **Shared event domain**                   | Import from `src/events/` (event type declarations, stamps, audit predicate, status values, redrive, purge, payload edits, retention, last error)                                                                               |
| **Buckets**                               | Declare a list the admin portal can show in the module that owns the collection and register it with `common/buckets/registry.js`. See [Buckets](#buckets).                                                                     |
| **Explore sources**                       | Declare what an admin query may read of a collection in the module that owns it and register it with `common/explore-sources/registry.js`. See [Explore](#explore).                                                             |
| **Grants → Agreements reference context** | `grants` may call the reviewed Agreements query interface for a plain reference-resolution context. The query accepts the active Mongo session; it does not expose an Agreements repository or domain model.                    |
| **Grants → Agreements status event type** | `grants` imports only `agreements/events/agreement-status-updated.event.js` to register its handler against the producer-owned exact CloudEvent type; the event still arrives through SNS/SQS.                                  |
| **Config definition checks**              | When the Config Broker publishes a version, `grants` asks each owning context whether its own definition file is usable, before the version is recorded. See [Config definition entry points](#config-definition-entry-points). |
| **Config definition stores**              | Each owning context registers a store for its own file with `common/config-broker/definition-stores.js`. See [Config definition entry points](#config-definition-entry-points).                                                 |

### Grant Admin entry points

Grant Admin enters the Grants application layer through seven named services,
Agreements through one named service, Payments through two named use cases, and
Auth through one named service. It reads a stored Agreement definition through
the definition-stores registry, and event administration enters the shared event
module directly:

| Caller        | Entry point                                                          | Responsibility                                                                                                                                                                                                                                                    |
| ------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grant-admin` | `grants/services/entitlement.service.js`                             | Claims overview, entitlement creation and update, and who may do them                                                                                                                                                                                             |
| `grant-admin` | `grants/services/claims.service.js`                                  | Claimable-entitlement lookup and submitted-Claim reads                                                                                                                                                                                                            |
| `grant-admin` | `grants/services/application-read.service.js`                        | Read-only application facts, stored documents and series                                                                                                                                                                                                          |
| `grant-admin` | `grants/services/allow-list.service.js`                              | Audited grant allow-list reads and transactional whole-list replacement                                                                                                                                                                                           |
| `grant-admin` | `grants/services/grant-settings.service.js`                          | Audited grant settings reads and transactional availability changes                                                                                                                                                                                               |
| `grant-admin` | `grants/services/config-version.service.js`                          | Config version reads: versions, files, the stored grant, its lifecycle and entitlements, grant version existence, the current grants an operator administers, the audited operator Fetch Definitions, and the question schemas Explore suggests answer paths from |
| `grant-admin` | `grants/services/requirements-access.service.js`                     | The requirements page's banner, the operator's access to an application's agreement requirements, and the application tabs a grant offers                                                                                                                         |
| `grant-admin` | `agreements/services/agreement-requirements.service.js`              | An application's agreement requirements: audited reads, and the audited edit, add, remove, restore and split; and the refusal codes they answer                                                                                                                   |
| `grant-admin` | `common/config-broker/definition-stores.js` (`findStoredDefinition`) | A grant version's stored Agreement definition and its Service Addresses, read-only, for its Agreement tab                                                                                                                                                         |
| `grant-admin` | `payments/use-cases/list-claim-payments.use-case.js`                 | Which of an application's Claims have raised a Payment                                                                                                                                                                                                            |
| `grant-admin` | `payments/use-cases/find-stored-payment-definition.use-case.js`      | A grant version's stored Payment definition, read-only, for its admin pages                                                                                                                                                                                       |
| `grant-admin` | `auth/services/api-client.service.js`                                | API clients: list, issue, revoke, rotate, re-expire and delete GAS access tokens, by hash only                                                                                                                                                                    |
| `grant-admin` | `events/repositories/inbox.repository.js`                            | Event admin: inspect, redrive, purge and edit GAS inbound events                                                                                                                                                                                                  |
| `grant-admin` | `events/repositories/outbox.repository.js`                           | Event admin: inspect, redrive, purge and edit GAS outbound events                                                                                                                                                                                                 |
| `grant-admin` | `common/buckets/registry.js`, `engine.js` and `bins.js`              | Every list: the catalogue and one query route over the declared buckets, and the Overview's dead-letter bins                                                                                                                                                      |
| `grant-admin` | `common/explore-sources/registry.js`                                 | Explore: the sources a query may name, as their modules registered them                                                                                                                                                                                           |
| `grant-admin` | `common/list-groups/registry.js`                                     | Lists over several buckets, such as each service's events, as their modules registered them                                                                                                                                                                       |

Who may see or change a grant's Claims is Grants' rule, not the BFF's. The grant
configures the roles it requires; `grants/models/claims-access.js` turns them
and the operator's roles into full, view-only or hidden access. Grant Admin
holds only how to find the operator's roles (`operator-roles.js`) and hands that
lookup to the Grants entry points, which ask for it only when the grant requires
roles: the Claims overview refuses hidden access and reports the access it
decided, and entitlement creation and update refuse anything short of full
access. Claim submission is not one of these - the applicant-facing Grants UI
calls it, for an applicant rather than a Caseworking operator.

Agreement requirements follow the same split. Grants decides the access from
the grant's `requirements.requiredRoles` (`grants/models/requirements-access.js`).
Agreements owns the requirements and when they may change. A change takes an
`authorise` callback that the BFF builds from the Grants entry point, so that
Agreements audits a refused operator without importing Grants.

What names a client, and which token may be revoked, are Auth's rules, not the
BFF's: `auth/models/` refuses an invalid name, hash, hint or expiry, a taken
name, deleting a token that can still call, and stopping the token the request
itself calls with, by revoke, expiry or rotate. Grant Admin chooses between
GAS's own clients and Caseworking's, forwards `cw` to Caseworking's
`/actuators/clients` routes, which apply Caseworking's own rules, and audits
both. It never reads or answers a hash.

The Claims page is a read-model join across two contexts: Grants resolves a
Claim against the template it was made under, Payments answers whether it has
raised a Payment, and `grant-admin` puts the two together. Neither context
imports the other.

### View models vs. services

`grant-admin` is a BFF (see above) - so its own code has to stay a BFF too, not
quietly grow a second domain layer.

`services/` is a flat catch-all. Some of it prepares data for a view
(`build-banner.js` resolves the banner's references and refuses a grant with
none); some of it does more (`operator-roles.js` asks Caseworking for the
operator's roles and throws Boom when they cannot be determined). Nothing stops
a `services/` file reaching into a repository or a domain service directly -
that split is a naming convention, not a rule.

`view-models/` is the enforced version: `import-x/no-restricted-paths` lets a
file there import only another view-model, nothing else. A route still does
both steps - resolve data via `services/` or a domain entry point, then shape
it via `view-models/` - the same two steps `get-claims.route.js` takes with
`build-banner.js` and `build-claims-view.js`.

This is where we want all of `grant-admin`'s screen-shaping to land, one
screen at a time. `build-allow-list-view.js` is the first, since it was new
work rather than a migration. Claims is the second: `build-claims-view.js` now
lives there and receives the banner already resolved by `build-banner.js`.
Events, cases and applications follow the same path, each its own change.

### Events domain

`src/events/` owns the durable inbox/outbox mechanism shared by every context:
the models, repositories, FIFO locks, pollers, retries, dead-letter handling,
redrive, purge and payload-edit operations, and event audit helpers. It also defines what an
event-store row means: which event types this service sends and receives
(`event-types.js`, declared by each context beside its event class), the facts
and refs a writer stamps on a row at insert (`stamps.js`), which rows are audit
records (`event-audit.js`), the statuses they move through
(`event-status-values.js`), the lists the admin portal can show of them
(`buckets/`), how long a terminal row is kept
(`event-retention.js`), what redriving one means (`event-redrive.js`), what
purging one means (`event-purge.js`), what editing one's payload means
(`event-edit.js`, with `payload-changes.js` for what an edit changed and
`plain-json.js` for whether a payload survives one and `payload-revision.js`
for the counter that refuses a stale one), and the history of what
happened to a row, its failures included (`event-history.js`).

The event-store code previously lived partly in `src/common/` and partly in
`src/grants/`. Neither was a valid owner: `common` is infrastructure with no
business opinion, while the durable stores are used by Grants, Agreements,
Payments and Grant Admin. The shared events module preserves the existing
`inbox`, `outbox` and `fifo_locks` collections and their document shapes.

The rule that keeps it honest, enforced by `import-x/no-restricted-paths`:
**`src/events/` may import `src/common/` and nothing else.** A domain module
that reached into a context would tie every other context to that one, which
is the coupling moving it out of `common` was meant to end. Every module may
enter it; it enters no module.

`src/*/events/` — the per-context folders holding published event shapes — are
a different thing that shares a word. Those are one context's outbound
vocabulary; this is the shared meaning of the stores themselves.

The Grants services return plain DTOs at the adapter boundary. Grant Admin may
compose those DTOs into its banner and view models, but it must not receive or
return Grants domain objects. Event administration receives shared event rows
from `src/events/` and maps them into its own view models.

### Cross-module event contract

Inbox and internally delivered events are dispatched by exact CloudEvent type.
The `AS`, `CW` and `CB` values remain persistence and administration metadata;
they never select a handler. Unknown types fail delivery and follow the same
retry, dead-letter and redrive path as handler failures.

- Use a command for an imperative request with one owning handler. Use an event
  for an immutable fact or durable cross-module request that can be processed
  after the producer transaction commits.
- The producer owns the event contract and declares its CloudEvent type once in
  its own `events/` folder. Consumers register against that exact type; suffix
  and substring matching are forbidden.
- Persist an outbound event in the same Mongo transaction as the state change
  that caused it. Never publish before commit. The shared outbox publishes or
  dispatches it after commit and records completion independently.
- Contracts carry the immutable source snapshot and pinned configuration
  version required by the consumer. A handler must not reconstruct historical
  intent by reloading mutable source records.
- Every event has a generated delivery ID and a stable logical request identity.
  Consumers enforce the logical identity with a database uniqueness boundary so
  redelivery, concurrent delivery and transaction callback retries converge on
  one result.
- `segregationRef` identifies a delivery group. Producers that need strict
  order across retries supply a `deliverySequence` on each publication in
  that group. The outbox claims the lowest unfinished sequence first. Later
  sequenced rows wait until that row completes or is purged. Purging a
  sequenced row is final. Other groups and unsequenced rows can continue.
- A failed delivery remains durable, moves through the existing retry,
  dead-letter and redrive states, and retains its failure history. Redrive
  reuses the original contract rather than rebuilding current state.
- In-process registration has one owner per exact event type. Fan-out belongs
  on SNS/SQS, where each consumer has its own queue and delivery state.
- A new cross-module event requires contract validation, exact registration,
  unknown-type and duplicate-owner checks, transaction-commit verification,
  idempotent redelivery/concurrency verification and retry/dead-letter/redrive
  coverage.

### Event and command ownership

The producing context owns each event or command contract and constructs it from
its domain state. Use cases hand publications to `saveEvents` as
`{ event, target, segregationRef?, deliverySequence? }` values in the caller's
transaction. They do not construct `Outbox` records or call the outbox
repository directly.

The Events module exclusively owns Outbox construction, persistence and default
segregation-reference derivation. A producer may supply `segregationRef` when it
needs a domain-specific processing lane or ordering boundary instead of the
derived default. When order must match committed state changes, the producer
allocates the sequence in the same transaction as the change and publication.

Outbox scheduling uses the stored delivery metadata. Keep event and command
payloads opaque to the scheduler. The scheduler must never infer ordering or
retry policy from a payload field such as `eventData.eventType`, a domain event
name, or a destination topic. For example, Grants supplies the sequence when
it publishes application reports. The shared outbox applies the same rules to
any sequenced publication.

Consumers own their handlers and register against the producer's exact
contract type. Consuming a contract does not transfer ownership of its
vocabulary.

ESLint enforces this persistence boundary throughout the Agreements, Grants and
Payments producer modules. Producer unit tests should mock `events/index.js` and
assert against `saveEvents`, rather than mock an Outbox model or repository that
belongs behind the facade. Integration tests may inspect persisted event rows
when verifying durable behaviour.

### Payment event interface

Agreements and Grants do not import Payments. They commit producer-owned request
events with their own state changes:

| Producer     | Contract                                                 | Payments handler                                          |
| ------------ | -------------------------------------------------------- | --------------------------------------------------------- |
| `agreements` | `agreements/events/agreement-payment-requested.event.js` | `payments/handlers/handle-agreement-payment-requested.js` |
| `grants`     | `grants/events/claim-payment-requested.event.js`         | `payments/handlers/handle-claim-payment-requested.js`     |

Both requests use the explicit `internal:event` outbox target. The outbox
dispatches the exact CloudEvent type after the producer transaction commits;
`internal:message-bus` remains the stored command target for rolling-deploy compatibility. An unknown event type fails
and follows the normal retry, dead-letter and Admin redrive path. It is never
reinterpreted as a command.

The producer event contains a stable request identity, pinned configuration
version and immutable snapshot. Payments resolves its definition, maps the
snapshot, allocates the Payment Hub identifier, writes the Payment and creates
the external Payment Service event in its own transaction. Its uniqueness
indexes make repeated or concurrent delivery converge on one Payment and one
publication.

A Payment definition supplies `originalInvoiceNumber` as a top-level lookup or
literal mapping. It also supplies `deliveryBody` and `marketingYear` at both
Payment and invoice-line levels. Invoice-line values may differ from the
Payment-level values, and Payments preserves them when it builds the Payment.
Payments generates `invoiceNumber`.

No production import may cross from Agreements or Grants into Payments; ESLint
has no exception for a Payment use case, model or helper. Payments likewise
imports neither producer context. The event contract and the handler are the
entire runtime interface.

Grant Admin exposes failed internal request rows with their exact event type,
request payload, last error and attempt history. Redrive changes only delivery
state: it retains that original contract, target and failure evidence, allowing
a corrected mapping or publication dependency to retry safely without
reconstructing producer state.

### Config definition entry points

A Config Broker version carries a definition file for each context that has one: `gas.json`
for Grants, and optionally `agreement.json` and `payment.json`. FGP-1423 checks all of them
when the event arrives, so a definition nothing can use never becomes something a grant,
agreement or payment later resolves to.

Grants runs that check because it owns the config catalogue, but it must not decide what
makes another context's definition valid. Agreements exposes its reviewed definition
check. Payments registers its check with the context-neutral registry in
`common/config-broker/definition-checks.js` when the Payments plugin starts, so Grants
does not import Payments to invoke it.

Both checks are read-only. They fetch nothing, cache nothing, and write no fetch status;
they are given a parsed file and answer whether it is usable. Agreements additionally
knows that an `EndpointServiceUrlError` is a deployment fault rather than a bad published
definition and therefore must not poison the config version.

Grants checks its own `gas.json` through `Grant.fromDefinition`, which needs no seam.
On top of building the `Grant`, it checks the published grant definition schema and builds
the definition's `GrantLifecycle` (phases, stages and statuses with unique codes, each
`validFrom` resolving to a position under the runtime's own rules, and no status with
`validFrom` carrying its own processes, which would never run) and `ExternalStatusMap`
(every `mappedTo` resolving to a position), and checks that every amendable position
exists. It is given the process and questions checks the runtime uses, so every process
must have a handler and each phase's `questions` must compile with the answers validator.
A stored grant is built by the constructor alone and is not held to these rules.
The grant is checked before the other files. When its code is not the event's grant code,
the version was published under another name: the event is skipped with a warning and
nothing is recorded.

The admin's grant version page shows which of a version's files GAS has stored. Grants
answers that for its own `gas.json`; for the others it asks the context-neutral registry in
`common/config-broker/definition-stores.js`, where Agreements and Payments each register a
store for their own file when their plugin starts. A store's `storedVersions` is a read
only: it fetches nothing and writes no fetch status. A store may also offer a read-only
`find` of its stored definition; Agreements does, because Grant Admin may not import
Agreements.

An operator's Fetch Definitions stores the files a version still lacks. Grants decides
which files and in what order, and fetches each from S3; it never writes `config_versions`.
Each owning context registers one `store` operation with the same registry, which holds its
file to the check it met on arrival, stores it as published, counts a file already stored
as stored, and writes no fetch status. Grants calls it for an operator's Fetch Definitions,
never for a broker message. Grants holds its own `gas.json` to its arrival check before it
saves it, and refuses one whose code is not the version's grant.

### Test endpoint entry points

The FGP-1411 QA endpoints reuse the Agreements command handlers rather than reimplementing agreement setup, so that data created by the test suites is indistinguishable from normally processed data:

| Caller           | Entry point             | Why                                                                                                                                         |
| ---------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `test-endpoints` | `agreements/testing.js` | Explicitly exports only Agreement creation, status transition, current lookup and ownership checks needed by the feature-flagged QA adapter |

The adapter adds only HTTP concerns: the feature flag, request and response schemas, the
shared Agreement ownership check, and translating a rejected transition into a 409. It
holds no agreement logic of its own and never touches an Agreements repository or domain
model directly. ESLint permits this one Agreements entry point and rejects every other
production Agreements import made by `test-endpoints`. See [TEST_ENDPOINTS.md](./TEST_ENDPOINTS.md).

### Buckets

A bucket is one list the admin portal can show: one collection, with the facts
a filter or grouping may name, the ref kinds a search may name, a time field
and its index lines. A fact may lead every index key (`lead`). The event
boxes keep one index line per filter shape (none, status, type, type and
status), so each list reads exactly on its own index; audit rows are listed
with the rest. A fact may be `within`
another when its values mean something only for one value of that other fact,
as `gas.applications`' version is within its grant, and then needs an index
line of the two. A bucket is declared once, with `defineBucket`, in the module
that owns the collection, and registered with `registerBucket` when that
module's plugin starts:

| Bucket             | Declared in                             | Registered by     |
| ------------------ | --------------------------------------- | ----------------- |
| `gas.outbox`       | `events/buckets/outbox.bucket.js`       | `events/index.js` |
| `gas.inbox`        | `events/buckets/inbox.bucket.js`        | `events/index.js` |
| `gas.applications` | `grants/buckets/applications.bucket.js` | `grants/index.js` |
| `gas.grants`       | `grants/buckets/grants.bucket.js`       | `grants/index.js` |

`src/common/buckets/` is the engine: it turns any query into one read on one
named index, and says whether that read was exact or bounded. It imports
nothing but `common`, knows no collection and no bucket, and is the same code
in `fg-cw-backend`. `grant-admin` serves every bucket through
`GET /grant-admin/buckets` and `POST /grant-admin/buckets/{bucketId}/query`; it
reads the registry, never a declaration, so a new bucket needs no route and no
`grant-admin` change. A bucket whose id begins `cw.` is forwarded to
Caseworking by that id.

`GET /grant-admin/overview` is the admin's Overview page in one answer: each
service's dead letters of the last 24 hours in two-hour bins (`bins.js`, one
aggregation per box; Caseworking's from `GET /actuators/dead-letters`), added
bar by bar; its top errors among every current dead letter (each box's
`errors` summary, with no window, each linked to its box's group, picked to
that box, or to no list while the shell doesn't list the group); its active versions whose
definition failed; and its tokens expiring within 30 days. `services/overview-reads.js`
reads the eight parts side by side, within one time budget for the call, and
one that cannot be read says who did not answer and why while the rest stand.
`services/overview-cache.js` keeps the answer for 60 seconds on each instance,
and requests that arrive while it is read share that read. A part that failed
is never kept as data: the next request reads it again, within its own budget
and over the kept answer's window, while the parts that answered are served as
kept. `view-models/build-overview-view.js` shapes the answer for the
page. The tokens are never kept, and each service's are released only once
their view is audited as `VIEW_API_CLIENT` through `auditedRead`, as the tokens
page audits it, for each service that lists any; a failed read is audited as
`FAILURE`.

A dead letter always holds an `errorKey`: its last error's key, or
`No error recorded` when it died without one, so Top errors and the Error
filter can ask for exactly those rows.

A new bucket is a declaration, one `registerBucket` line, `refs` built by the
collection's writer, and one migration that backfills `refs` and calls
`ensureIndexes`. A migration imports a bucket factory by path and never reads
the registry, which is empty until the plugins have started.

### List groups

A list group is one list over several buckets, each a value of one fact the
group adds (its `pick`): each service's events are one list over its outbox
and inbox, the box picked as the Queue. A group is registered with
`registerListGroup` by the module that owns its members' vocabulary, and
`grant-admin` reads it only through `common/list-groups/registry.js`:

| Group        | Members                   | Declared in                         | Registered by     |
| ------------ | ------------------------- | ----------------------------------- | ----------------- |
| `gas.events` | `gas.outbox`, `gas.inbox` | `events/lists/event-list-groups.js` | `events/index.js` |
| `cw.events`  | `cw.outbox`, `cw.inbox`   | `events/lists/event-list-groups.js` | `events/index.js` |

GAS's events module declares Caseworking's group too: the queue values must be
the box codes event URLs and Explore already use, which the members' own
labels don't carry, and the events module owns that vocabulary for both
services (`event-boxes.js`), as Explore's events source does. Caseworking's
members are still its own buckets, read from its catalogue. The members stay
registered, so Explore, timelines and the Overview read them by id.

`grant-admin/services/list-groups/` builds and reads a group. `catalogue.js`
joins the members' catalogue entries into the group's when the shell is read,
Caseworking's part at run time, and always hides the members, which are never
lists of their own; the join never throws, so a member missing or two facts
that disagree on their URL key build no group, which is logged as an error and
not listed. `split.js` reads an address
as one per member, leaving out a member that holds none of a value asked;
`page.js` reads them side by side and merges them newest first with Explore's
`mergeWindowed`, so a page shows every member's rows or none; `cursor.js`
holds each member's position.

### Explore

Explore is one of the BFF's read capabilities. `grant-admin/explore/` holds its
language (`language/`), its checks, the answer it shapes and the windows it
reads in turn (`windows.js`, for a CSV and for `windows: N`). Its reading
engine is `src/common/explore/`, GAS's alone, and the service's own read
timeout comes from `common/read-timeout.js`. `grant-admin` serves it through
`POST /grant-admin/explore/query` and `GET /grant-admin/explore/vocabulary`,
and adds what only GAS has: the owners' sources, the rooms, the audit and
the HTTP answer. The answer paths it suggests come from the grants' question
schemas, read through `config-version.service.js`.

A query names its source `db.<namespace>.<name>`: `gas` for GAS's own
sources and an owner's id for that owner's. Each source has one owner,
and a query reads in that service alone: `gas.events` is GAS's outbox and
inbox, `cw.events` Caseworking's, its own source. GAS runs the engine for
every source, its own and an owner's alike; the engine reads through each
source's store (`common/explore/store.js`, which also words how a read
fails), which for GAS's own sources is the read-only view of its database and
for an owner's is `grant-admin/explore/remote-store.js`. A source with no
store is never read. GAS never reads an owner's
database: each read the engine plans of an owner's source is one request
to the owner's `POST /actuators/explore/query`, whose answer streams the
records as BSON frames, and the owner checks each against its operator
allowlist and its allow list of collections and index keys. The contract is
`docs/explore-query-contract.md`; GAS's side is `docs/explore-owners.md`.

An owner is a service GAS fronts that answers those reads.
`grant-admin/use-cases/explore-owners.js` lists them, in code so a missing
setting can't open one up: each with its `id` (the namespace), its `service`
code (what its refusals, its room and its boxes carry), its `label`, its
`sources`, and its client's call for one read, the operator's headers it audits a
read under, and a failure for its hop. Caseworking (`cw`) is the only one.
An owner's sources are GAS's own definitions, checked-in data in
`grant-admin/explore/owners/` (Caseworking's in `cw.sources.js`), never
asked of the owner: `grant-admin/explore/descriptors.js` holds the rules a
definition meets and turns each into a source GAS's engine reads, named in
the owner's namespace (`cw.cases`, its boxes `cw.outbox`) and owned by
that owner. `grant-admin/explore/owners/owners.test.js` checks every
definition and pins the index keys each collection is hinted by, which the
owner's allow list must hold; nothing is checked at start-up. The
vocabulary lists an owner's sources whether or not it answers: a query of
one finds out. A `stored` fact's known values are read by GAS itself, a
distinct-values `$group` through the owner's query endpoint
(`grant-admin/explore/owner-values.js`), for the operator the vocabulary
is read for; a failure loses only those suggestions.

A query sends at most four reads at once to an owner, under one query id
(`x-explore-query-id`, also in GAS's own audit of the query), with
`x-explore-protocol: 1` and the time it has left; a read refused as busy is
the owner's `FULL`, and a read cut at the owner's byte cap ends a
window there or refuses a read that must see every record as too big.
Previews arrive cut by the owner, as `common/explore/start-envelope.js`
describes them.

Only pinned files are shared with fg-cw-backend; everything else under
`src/common/buckets/` and `src/common/raw-bson/` is GAS's alone. The bucket
list pages still run in both services on seven `src/common/buckets/` files
(`bucket.js`, `cursor.js`, `engine.js`, `error-key.js`, `plan.js`, `refs.js`
and `refusal.js`): `src/common/buckets/SHARED.sha256` pins them,
`npm run shared:hash` writes it, and fg-cw-backend keeps the same file.
Caseworking cuts the previews it answers with as GAS cuts its own, so
`src/common/raw-bson/` (`bson-bytes.js` and `document-start.js`, with their
tests) is shared too: `src/common/raw-bson/SHARED.sha256` pins it, and
fg-cw-backend keeps the same files at the same paths. A test checks that each pinned
file imports only pinned files, besides each service's own logger, database
client and read timeout.

To add an owner: give it a client in `grant-admin/repositories/` (its URL
and credential from config, as Caseworking's `cwBackend`), with a query call
and a failure for its hop, add its entry to `explore-owners.js`, and define
its sources in `grant-admin/explore/owners/`. It implements the owner side
of `docs/explore-query-contract.md` (its section 7 is the checklist), its
allow list agreeing with the index keys `owners/owners.test.js` pins.

Three parts of the engine are read outside Explore.
`common/explore/stored-document.js` reads a record as stored, its own bytes
and its stored size, through the same read-only view;
`common/raw-bson/bson-bytes.js` checks a token's row and a Raw tab's bytes;
and `common/explore/query-schema.js`'s one-document allowance bounds a Raw
tab's values. `grants`' application repository reads an application's Raw tab
with the stored-document reader, and `auth`'s access-token repository each
token's row, its hash masked by Mongo. `auth/models/masked-hash.js` checks a
row's bytes with `common/raw-bson/bson-bytes.js`, so no whole hash leaves GAS;
the mask and that check stay `auth`'s. `grant-admin/services/raw-section.js`
decides when a Raw tab's document, an application's or a case's, is too
large to show.

An answer's cell holds its whole value: an object inline as text, every
field of it. With `starts`, each record row of a page also carries its
record's start, the first of its stored bytes cut by
`common/raw-bson/document-start.js` as the record is read; with `documents`
(Show it and Download JSON), its document as stored, mongod's own BSON. Rows
carry only their records' `_id`, unwind positions and size; once the parts
are merged, `grant-admin/explore/documents.js` fetches the shown rows' starts
or documents in their order through `common/explore/document-fetch.js`
(each owner's in one `documents` call a round). A page ends at the first row
whose start wasn't read in time, Keep looking going on from it. Download JSON
streams every document as NDJSON (`stream.js`, written by `services/ndjson.js`). The `EXPLORE_QUERY`
audit records that the operator queried a source, the outcome, the rows
returned and which download it was for, CSV or JSON, if any; never what was
asked or shown.

A source is one collection a query may read, every well-formed path of it:
the paths it suggests, each with its stored type, and how each is read
through an index (`_id` through the `_id` index, by ObjectId). Like a bucket,
it is declared in the module that owns the collection, with its namespace,
and registered with `registerExploreSource` when that module's plugin starts:

| Source             | Declared in                               | Registered by         |
| ------------------ | ----------------------------------------- | --------------------- |
| `gas.applications` | `grants/explore/applications.source.js`   | `grants/index.js`     |
| `gas.grants`       | `grants/explore/grants.source.js`         | `grants/index.js`     |
| `gas.events`       | `events/explore/events.source.js`         | `events/index.js`     |
| `gas.agreements`   | `agreements/explore/agreements.source.js` | `agreements/index.js` |
| `gas.payments`     | `payments/explore/payments.source.js`     | `payments/index.js`   |

The vocabulary lists them in this order (`grant-admin/explore/sources.js`),
then each owner's, in the owners' order and each in the order GAS
defines them.

A source names its collection by its own module's constant, so a renamed
collection is renamed for Explore too. A payment's agreement is attached by
naming the `agreements` source: `grant-admin/explore/sources.js` reads that
source's collection from the registry, so Payments imports nothing of
Agreements. `grant-admin/explore/sources.test.js` lists every registered
source's paths, so a new source or path shows there.

ESLint lets a module's `explore/` folder import only that module and `common`,
lets `grant-admin` reach the sources only through the registry, and keeps
`common` from importing any of them. The registry is empty until the plugins
have started.

## Adding a New Seam

1. Define the event or command shape in the publishing module's `events/` or `commands/` directory.
2. The consuming module subscribes or polls — it does not import the publisher's internals.
3. If a new category of seam is introduced, update this document and the ESLint rule accordingly.
