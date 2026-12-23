# fg-gas-backend

Grant Application Service defines and manages farming grants and applications. It is the source of truth for all grant applications and their status.

- [Running with other services](#running-with-other-services)
- [User guide](#user-guide)
  - [Configure grant actions](#configure-grant-actions)
  - [Configure claim-approval transitions](#configure-claim-approval-transitions)
- [Developer guide](#developer-guide)
  - [Node.js](#nodejs)
- [Local development](#local-development)
  - [Setup](#setup)
  - [AWS emulation (floci)](#aws-emulation-floci)
  - [Development](#development)
  - [Testing](#testing)
    - [Unit tests](#unit-tests)
    - [Integration tests](#integration-tests)
    - [Contract tests](#contract-tests)
- [Service to service authentication](#service-to-service-authentication)
  - [Minting service access tokens](#minting-service-access-tokens)
- [HTTP client and API examples](#http-client-and-api-examples)
- [Docker](#docker)
- [Licence](#licence)
  - [About the licence](#about-the-licence)

## Synthetic test data

Applicant examples and local test fixtures use invented names, businesses,
addresses and identifiers. The `900000…` SBI/CRN values, `910000…` business
references, `990000…` UPRNs, `AA…` parcel references and `ZZ99 …` postcodes are
locally generated examples; they are not assigned or reserved RPA identifiers.
Agreement references beginning `FPTT900000`, `PMF900000` or `WMP900000` are
also invented examples, not assigned or reserved agreement numbers. No
relationship to an actual customer or business is intended.

Use invented nine-digit SBIs and ten-digit CRNs beginning with `9` in examples
and ordinary test fixtures, such as `900000001` and `9000000001`. Only explicitly
named validation or boundary tests should use other formats or prefixes, for
example to verify preservation of leading zeroes. Never copy real customer SBI
or CRN values into source, tests or documentation.

Contact email addresses use `example.test`. Telephone examples use
[Ofcom's drama ranges](https://www.ofcom.org.uk/phones-and-broadband/phone-numbers/numbers-for-drama).
Keep public fixtures synthetic: use authorised test-environment configuration
for any tool that must address existing accounts, and never commit the resolved
values or bake them into an image. When updating these fixtures, coordinate
matching contract examples with their consumer repositories.

## Running with other services

There are two ways to run gas locally:

- **On its own:** `docker compose up --build --watch` in this repo. It uses this
  repo's `compose.yml`, which runs its own MongoDB and floci, and the integration tests
  use the same file. See [Local development](#local-development).
- **With the rest of Farming Grants:** check out [fg-grants-core](https://github.com/DEFRA/fg-grants-core) alongside this repo and
  run `npm run stack cw` there (add `grants-ui`, `agreements` and so on as
  needed). fg-grants-core runs the shared infrastructure and wires the services
  together.

Both ways use this repo's `compose/compose.gas.yml`, so:

- Container env goes in the `environment:` block of `compose/compose.gas.yml`.
  `.env` is for running node on your machine, so values that differ inside a
  container, such as `MONGO_URI` and other services' hostnames, are set there.
- Values that only make sense in the full stack, such as other services' URLs
  and tokens, stay in fg-grants-core's `compose/compose.override.yml`.
- New queues and topics go in `compose/floci/start.d/10-setup-resources.sh`.
  fg-grants-core mounts that script into its own floci, alongside other repos'
  scripts, so a queue or topic that another repo also creates must keep the
  same attributes.
- Keep the infrastructure versions in `compose.yml` the same as
  fg-grants-core's. `npm run stack` there warns when they differ.

## User guide

### Configure grant actions

As part of the Grant Application Service, you can configure and call actions on grants.

Given a grant definition is stored in GAS as per the following example:

- Note the $areaId and $segmentId in the URL, these are placeholders that will be replaced with actual values when the action is invoked.

```json
{
  "code": "my-grant-code",
  "actions": [
    {
      "name": "land-area-calculation",
      "method": "POST",
      "url": "https://my-other-server.%ENVIRONMENT%.gov.uk/some-path/area-calc/$areaId/$segmentId"
    }
  ]
}
```

Note: The `%ENVIRONMENT%` placeholder will be replaced with the current CDP environment when running in a CDP environment.

This can be called via the following HTTP request:

- Note the areaId and segmentId query parameters, these will be used to replace the placeholders in the URL.
- The anotherParam query parameter is an example of additional parameters will be passed on in the URL query string.

```http request
POST http://gas-server/grants/my-grant-code/actions/land-area-calculation/invoke?areaId=123&segmentId=456&anotherParam=ABC123
Content-Type: application/json

{
  "someKey": "someValue"
}
```

This wil result in the following HTTP request being made to the configured URL:

```http request
POST https://my-other-server/some-path/area-calc/123/456?code=my-grant-code&anotherParam=ABC123
Content-Type: application/json

{
  "someKey": "someValue"
}
```

### Application status reporting

On a new submission GAS queues `APPLICATION_CREATED` followed by
`APPLICATION_STATUS_CHANGED` with the initial GAS status code. Later changes
queue one status event with the resulting GAS status code.
The event is saved in the same transaction as the application change.
The outbox publishes each application's reports in sequence and holds later
reports until the earlier one succeeds or an operator purges it.

Reporting for a replacement application starts at its first subsequent status
change, under the replacement application reference.

Application reports are always delivered in sequence. Workers automatically
release any events left in `STAGED` by the initial rollout. The temporary
`OUTBOX_SEQUENCED_DELIVERY_ENABLED` switch has been removed; existing environment
values are ignored and can be deleted.

Purging a sequenced event permanently skips it and releases its successors.
Redrive a dead letter before purging
when the original event should still be delivered.

### Configure claim-approval transitions

A grant can optionally move an Application when a Claim that does not require
approval consumes the final available claim slot across all of the Application's
entitlements. Configure `claims.onClaimApproval` on the grant with complete
source and target positions:

```json
{
  "claims": {
    "onClaimApproval": {
      "currentPosition": {
        "phase": "PRE_AWARD",
        "stage": "ASSESSMENT",
        "status": "APPLICATION_RECEIVED"
      },
      "targetPosition": {
        "phase": "PRE_AWARD",
        "stage": "ASSESSMENT",
        "status": "AWARD_READY"
      }
    }
  }
}
```

All six position fields are required and must name positions in the grant's
`phases`; the target must also allow a transition from the configured source.
The source position must exactly match the Application's current position. A
Claim that requires approval, any remaining entitlement capacity, an absent
configuration, or a non-matching position does not move the Application. Do not
rely on this transition for a mix of approval and non-approval templates: if an
approval claim consumes the final slot, it deliberately does not trigger the
move. An approval-driven transition is outside FGP-1397.

The block is optional and belongs in the grant definition published through
the config broker. Each version carries its own: omitting `claims` from a new
version removes the claim-approval configuration for it.

The final Claim, Application move, normal application-status event, and
Caseworking status-update command are committed as one transaction. If the
configured move or one of its target-status processes fails, none of those
changes, including the Claim, is committed. Configure a target status only with
processes that can run with the Claim context (`clientRef` and grant `code`);
a process that requires external event data fails the transaction.

## Developer guide

### Node.js

Please install Node Version Manager [nvm](https://github.com/creationix/nvm)

To use the correct version of Node.js for this application, via nvm:

```bash
cd fg-gas-backend
nvm use
```

## Local development

### Setup

Install application dependencies:

```bash
npm install
```

Create a `.env` file in the root of the project. You can use the `.env.example` file as a template.

```bash
cp .env.example .env
```

`VIEW_AGREEMENT_URI` is the Agreements UI base used in accepted Agreement
lifecycle events. Do not include a trailing slash; the Agreement Number is
appended when the event is created.

`GAS__SNS__REPORTING_EVENTS_TOPIC_ARN` is the Grants Reporting SNS topic. GAS
writes Agreement-created and Agreement-status-changed events to its transactional
outbox so they are committed atomically with the corresponding Agreement version.

`AGREEMENTS_JWT_SECRET` (FGP-1307) is the shared HS256 secret GAS uses to verify
the caller token forwarded by Agreements UI on the agreement routes. The token is
read from the `x-user-context` header (FGP-1394), falling back to the older
`x-encrypted-auth` header name when `x-user-context` is absent, so producers can
migrate independently. It must match the secret the producer services sign with
(Caseworking frontend, PDF service and Grants UI). It is supplied per
environment from the platform secret store and must never be committed. It is
optional while verification runs in warn-only mode; when absent the caller token
is reported as unverified but requests are not rejected. The producer issuers
permitted to mint caller tokens (`grants-ui`, `fg-cw-frontend`, `agreements-pdf`)
are a fixed code constant rather than configuration — the same list applies in
every environment, so there is no env var to set and no `cdp-app-config` entry,
and the allowlist can never be misconfigured to an empty "accept any issuer" list.

### AWS emulation (floci)

SQS and SNS are emulated by [floci](https://floci.io) on `localhost:4566`,
replacing LocalStack. The rest of the stack (`fg-grants-core`, `fg-cw-backend`)
uses the same emulator.

Queues, topics and subscriptions are created by init scripts mounted into the
`floci` container. They run in lexical order **by filename**, pooled across every
repo that mounts one in:

| Script                  | Mounted by                                 |
| ----------------------- | ------------------------------------------ |
| `10-setup-resources.sh` | this repo (`compose/floci/start.d/`)       |
| `99-ready.sh`           | this repo — writes the `/tmp/READY` marker |

The container's healthcheck waits on `/tmp/READY` rather than on the gateway
responding, because floci starts serving HTTP before the init scripts have
finished. Services that `depends_on` floci with `condition: service_healthy`
therefore never start before their queues exist. If you add a script, give it a
numeric prefix below `99`.

When gas is pulled into another stack that already runs floci, only
`10-setup-resources.sh` is mounted and the host stack owns the marker.
fg-grants-core mounts it as `ready.d/20-gas-resources.sh`; see also
`compose/ext/compose.gas-ext.example.yml`. The seed data is not mounted there,
so the script skips the S3 seeding step.

State is in-memory: every `compose up` recreates the resources from scratch.

#### Inspecting queues and topics

The compat image ships the AWS CLI, so the quickest route needs nothing
installed on the host:

```bash
docker compose exec floci awslocal sqs list-queues
docker compose exec floci awslocal sns list-topics
docker compose exec floci awslocal sqs receive-message \
  --queue-url $(docker compose exec -T floci awslocal sqs get-queue-url \
    --queue-name gas__sqs__update_status_fifo.fifo --output text)
```

Note that queues dead-letter after a single failed receive by default, so
peeking at a queue can consume the message. Set `MAX_READS=2` in
`compose/aws.env` and recreate the stack if you need headroom.

### Development

To run the application in `development` mode run:

```bash
npm run dev
```

### Testing

#### Unit tests

To run the unit tests:

```bash
npm run test:unit
```

#### Integration tests

To run the integration tests:

```bash
npm run test:integration
```

#### Contract tests

This project uses Pact to verify consumer-provider contracts.

- To run the contract tests against the Pact broker:

```bash
npm run test:contract
```

Note: This is normally used in CI, but if running locally it requires `.env.test` to be populated with the broker details and you must be connected to the Azure VPN.

- To run the contract tests locally against local pact files (helpful when developing without Azure VPN access or iterating quickly), use the provided script which sets `PACT_USE_LOCAL=true`:

```bash
npm run test:contract:local
```

When `PACT_USE_LOCAL=true`, tests will read pact files from `tmp/pacts` (for example `tmp/pacts/grants-ui-fg-gas-backend.json`).

## Grant Admin API

The `/grant-admin` routes answer the Grants Platform Admin alone. Each admin request makes at most one call to GAS, so an answer carries what its page needs:

- **`shell`:** every answer the admin draws a page from, a refusal or failure too, carries `shell: { catalogue: { buckets, sourceErrors } }`, the lists the sidebar shows (`null` when it can't be built). A write the admin redirects after carries it only on a refusal. GAS keeps the catalogue for 60 seconds (`ADMIN_SHELL_CACHE_MS`), one missing Caseworking's lists for 10, answers a kept one at once and reads it again behind it. `GET /grant-admin/shell` answers it alone, for a page that needs nothing else. It is never answered to another client.
- **`POST /grant-admin/lists/query`** reads one list by its admin path (the catalogue entry's `path`) and the URL's params as typed. GAS checks the address (400 `ADDRESS_REFUSED` naming unknown keys, repeated keys and unoffered values), then the range (400 `RANGE_REFUSED`), then reads the first page, or pages 1 to `pages` (at most 50) in turn under one deadline, counting only the first. Each page released is audited as a bucket query, every later one as a repeat; a later page that fails ends the answer as `stopped`, and the rows before it stand. A refused stored search is read again without it and named in `refusedSearch`. `read: false` checks without reading. A list over several buckets, such as `events/gas` over GAS's outbox and inbox, reads each one its address picks (`queue`, none meaning all) side by side and answers them merged newest first, failing whole, with the failed `queue` named, when one read fails. Its `cursor` holds each bucket's own position, and `queues` names the bounded queue that ended a page and the others with rows waiting behind it. A group's members are never lists of their own, and a group that can't be built is logged as an error and not listed. A path neither service lists is 404 `LIST_NOT_FOUND`, a member's old path included. While Caseworking's lists can't be read, a path Caseworking last listed is 503 `CW_UNREACHABLE` instead, and so is every unknown path outside a group's on an instance that hasn't read Caseworking's lists yet. A first page of a list over several buckets that Caseworking can't be reached for is the same 503, with no `queue`.
- **Application and case pages:** the header carries `names: { phases: [{ code, name }], stage, status }`, from the grant definition of the application's version, or passed on from Caseworking's case read; `null` when there is none, and the page shows the codes.
- **Grant and workflow version Overviews** carry `versionEvents`, the version's own events read beside the overview within 1.5 seconds: `read` (with `sourceErrors`), `timed-out` or `failed`.
  - A grant version's `read` adds `pastDeletion`: GAS's inbox, read whole, holds none of the version's events, and `EVENT_RETENTION_DAYS` has run from its `receivedAt`.
- **`GET /grant-admin/workflows/{code}/versions/{version}/phases`** answers the workflow definition with `grantStatusMap`: what GAS does with the statuses the workflow sends, from the grant of the same code and version (`found` with its lifecycle, `no-grant`, `not-stored`, `unreadable` or `unavailable`), audited as a view of that grant's Phases tab.
- **Events:**
  - `GET /grant-admin/events/{service}/{box}/{id}` carries `shell` on every answer, a 404 too.
  - Its `history` is everything that happened to the event, newest first: received, each attempt (numbered from 1 across redrives), dead-lettered, redriven, purged, payload-edited (with `before` and `after`, both null where either payload was not kept) and delivered.
  - `GET …/status` answers `{ status, attemptsSinceRedrive, maxAttempts }` and nothing of the payload, unaudited, for a page watching a redrive.
  - `POST …/payload` takes `redrive: true` to redrive the event once it is saved, in the same transaction and with both audits for a GAS event. The 200 adds `redrive`: `null`, `redriven`, `conflict` (with its status) or `failed`; the save stands in every case. A stale revision is 412 `STALE_REVISION` with `event`, as the event read answers it (null when it can't be read).
  - `POST …/purge` answers 409 `NOT_PURGEABLE` with `status` and `statusLabel` for an event that is not dead-lettered with a deletion date; 404 means only that there is no such event.
- **API client tokens:**
  - `POST /grant-admin/clients/{service}/{clientId}/tokens` creates the client when it has no tokens. With `confirmed: false`, a client with active tokens is refused with 409 `HAS_ACTIVE` (the count in `active`) and nothing is issued; a missing `confirmed` means true, and `newClient` is ignored.
  - Each listed token carries `expiringSoon`: active with under 30 days left, the Overview's `tokensExpiring` rule.
  - Issue and rotate answer 201 `{ service, token, tokens }`.
  - `PUT …/expiry` refuses 400 `EXPIRY_PAST` for an expiry not later than now, and 409 `EXPIRY_UNCHANGED` for an active token's expiry moved within the UK day it already ends on.
  - Every refusal of a token write is `{ code, message, tokens }`. `tokens` is the list as `GET /grant-admin/clients/{service}` answers it, hashes masked, or null when it can't be read.
- **Explore:** `POST /grant-admin/explore/query` carries the editor vocabulary on every answer and refusal (as `GET /grant-admin/explore/vocabulary` answers it), and takes `windows: N` (1 to 50) to read windows 1 to N in turn as one answer, with `windowRows` and `stopped`. `stopped` is null when every window asked was read; otherwise it is the status and code of the window that failed (its rows left out), 413 `TOO_MANY_CELLS` when the next window couldn't fit in one answer, or 408 `QUERY_TOO_SLOW` when too little time was left to read it; neither of these is read or audited. The vocabulary is kept 60 seconds, 10 when an owner's known values couldn't be read; Caseworking's sources are GAS's own definitions, read through Caseworking's `POST /actuators/explore/query` as `docs/explore-query-contract.md` gives it. Each query read is audited as `EXPLORE_QUERY` with the operator, the source, the outcome, the rows returned and whether it was a CSV, never what was asked.

`GET /grant-admin/buckets`, `POST /grant-admin/buckets/{bucketId}/query` and `newClient` stay for the admin's last release, and go in a later release.

## Service to service authentication

The GAS API uses simple bearer tokens for service access. Only each token's SHA‑256 hash is stored, in MongoDB's `access_tokens` collection.

Clients must send the raw token in the `Authorization` header as `Bearer <token>`.

### Issuing a credential to another service

Tokens are issued and revoked in Grant Admin, under Dev Ops -> API clients, one
environment at a time. Grant Admin makes the token, shows it once, and sends GAS
only its hash and last four characters. Give the token to the calling service as
its own secret and redeploy it; the token works as soon as it is issued.

A client may hold several active tokens, so rotate without an outage: issue a
new token, deploy the caller with it, then revoke the old one. Or rotate it,
keeping the old token working for no overlap, 24h or 7d: an overlap runs on to
23:59:59 UK time (GMT or BST) on the day it reaches, so rotating at 23:30 on 25
October with `24h` ends the old token at 23:59:59 on 26 October. Grant Admin
will not revoke the token it is itself calling with.

Neither the token nor its hash belongs in a repository: this repo is public,
and callers' repos may be too.

#### Single Front Door allow-list access

`GET /api/allow-list/grants/{grantCode}/sbi/{sbi}/crn/{crn}` requires a bearer
token, a nine-digit SBI and a ten-digit CRN. Grants UI uses its existing
application-submission token. No configuration version is accepted; GAS resolves
the latest active published definition across all major versions and returns 404
if none exists. Each populated allow list must match; an empty list imposes no
restriction. The response is `{ "allowed": true }` or `{ "allowed": false }`.
All responses use `Cache-Control: no-store`. A server error means eligibility
could not be checked.

SFD gets its own client, issued in Grant Admin as above.

#### Available grants

`GET /api/allow-list/grants/sbi/{sbi}` requires service authentication and a
nine-digit SBI. It returns the available grants, for example:

```json
{
  "grants": [
    {
      "code": "woodland",
      "title": "Woodland Management Plan",
      "description": "Woodland Management Plan"
    }
  ]
}
```

The result is `{ "grants": [] }` when none are available. Each description comes
from `metadata.description` in the selected grant config. The title comes from
optional `metadata.title`, falling back to `metadata.description` when absent.
Titles and descriptions come from the same version; populating config titles
is separate work. URLs are excluded.

GAS considers the latest Active Config Version of each grant across all majors.
A grant must be open and satisfy its populated SBI restriction. This business
access check does not accept or evaluate CRN; the individual grant endpoint
continues to check both SBI and CRN. Missing settings mean closed; missing
allowlists mean unrestricted. Closed grants are
excluded before definition loading. A required definition, database or success
audit failure fails the whole request; results are never partial.

Every request reads current settings and restrictions. Stored definitions are
read in a batch; unstored current definitions use the existing S3 loading path.
Responses use `Cache-Control: no-store` and contain unique grants sorted by code.
The service records `GET_AVAILABLE_GRANTS` audits with the authenticated caller,
business SBI and, on success, the returned codes.

#### Grant settings revision

Each grant's settings carry one integer `revision` (0 when nothing has been
saved) that guards every Grant Ops save: status and the allow list
(`PUT /grant-admin/grants/{code}/settings` and `.../allow-list`). Reads return
it; saves must send it in the body. A missing or non-integer `revision` is a
400 with no `errorCode`. GAS checks the request shape, then access, then the
revision, then the rules. The check is a conditional update on
`grantCode` and `revision` inside the same transaction as the change, the
revision increase and the audit outbox write. A stale save is a 409
`GRANT_SETTINGS_CHANGED` with `details.current`, and nothing is kept.

#### Grant windows

A grant's settings also hold its `windows`: named periods with an opening and
a closing time. They are recorded and shown, but nothing yet uses them to
decide when the grant accepts applications. Reads (`GET /grant-admin/grants/{code}/settings`) return them
sorted by opening time as `{ id, name, opensAt, closesAt, status }`, with the
instants in UTC and `status` one of `upcoming`, `open` or `ended` as at the
read. A window is open from `opensAt` up to, but not including, `closesAt`.

`POST /grant-admin/grants/{code}/windows` adds one. The body is
`{ name, opensAt, closesAt, revision }`, with `opensAt` and `closesAt` as UTC
instants on a whole minute (for example `2027-07-01T08:00:00Z`); GAS never
reads a local time. It answers 201 with the settings. GAS checks the request
shape, then access, then the revision, then the rules, in the same transaction
as the change, the revision increase and the audit outbox write
(`ADD_GRANT_WINDOW`).

The rules are in the grants module. The name is cleaned (surrounding
whitespace removed, inner runs collapsed to one space, NFC) and must be 1 to
100 characters with no control characters. A window must close after it
opens, and must not overlap another window; windows that touch do not
overlap, and past dates are accepted. A refusal is a 400
`GRANT_WINDOW_VALIDATION_FAILED` with every problem in `details`:
`name`, `opensAt` and `closesAt` each list codes (`NAME_REQUIRED`,
`NAME_TOO_LONG`, `NAME_INVALID_CHARACTERS`, `OPENS_AT_REQUIRED`,
`OPENS_AT_INVALID`, `CLOSES_AT_REQUIRED`, `CLOSES_AT_INVALID`,
`CLOSES_AT_NOT_AFTER_OPENS_AT`), and `overlaps` lists
`{ windowId, name, opensAt, closesAt, overlap }` with `overlap` one of
`OPENS_INSIDE`, `CLOSES_INSIDE` or `COVERS`.

`GET /grant-admin/grants/{code}/windows/{windowId}` returns
`{ revision, window }` for one window (404, with no `errorCode`, if it no
longer exists). `POST /grant-admin/grants/{code}/windows/{windowId}/remove`
with `{ revision }` deletes a window whatever its status and answers 200 with
the settings. It checks the request shape, then access, then the revision, in
the same transaction as the deletion and the audit outbox write
(`REMOVE_GRANT_WINDOW`, which keeps the removed window). Removing a window
someone else has already removed is a 409 `GRANT_SETTINGS_CHANGED`, as the
earlier removal moved the revision on.

`PUT /grant-admin/grants/{code}/windows/{windowId}` changes a window whatever
its status. The body is the same as for adding a window,
`{ name, opensAt, closesAt, revision }`, and it answers 200 with the settings.
It checks the request shape, then access, then the revision, then that the
window exists (404, with no `errorCode`), then the same rules as adding, with
the window left out of its own overlap check. The change, the revision increase
and the audit outbox write (`CHANGE_GRANT_WINDOW`, which keeps the window as it
was and as it is now) are in one transaction. A window someone else has removed
is a 409 `GRANT_SETTINGS_CHANGED`, as the removal moved the revision on.

#### Revoke

Revoke a token in Grant Admin. It stops working on the next request, and stays
listed as revoked, by whom and when. Setting a revoked token a new expiry
revives it. A token that can no longer call can be deleted; a client whose last
token is deleted is gone, and its name is free.

#### Verify

Then confirm the raw token is accepted:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  -H "Authorization: Bearer <raw token>" \
  -H "Content-Type: application/json" \
  -d '{}' \
  https://fg-gas-backend.<env>.cdp-int.defra.cloud/grants/woodland/applications
```

A valid token reaches request validation and returns `400`; an invalid token
returns `401`.

### Minting service access tokens

There is a helper script to mint access tokens and optionally write them to MongoDB:

Use `scripts/mint-access-token.js` to mint a token and, if `MONGO_URI` and `MONGO_DATABASE` are set, write the hashed token to Mongo.

Usage:

```bash
# Mint and write hashed token to Mongo, print raw token to console
node --env-file=.env scripts/mint-access-token.js [clientName] [expiresISO]
```

```bash
# Mint and print hashed token and raw token to console
node scripts/mint-access-token.js [clientName] [expiresISO]
```

- `clientName` defaults to `grants-ui`.
- `expiresISO` is optional (e.g. `2099-01-01T00:00:00Z`).

The script prints:

- A confirmation message and details.
- The hashed token if `MONGO_URI` and `MONGO_DATABASE` are not set.
- The raw bearer token on the last line – copy and store it securely. It will not be shown again.

There is also a convenience script to mint and write the raw token to `http-client.private.env.json` to allow for local testing with `api.http`:

```bash
npm run token:local
```

This runs: `node --env-file=.env scripts/write-http-client-token.js local http-client 2099-01-01T00:00:00Z`.

Which uses `scripts/write-http-client-token.js` to mint a token, store in the local MongoDB and write the raw value into `http-client.private.env.json` under the chosen environment key, so `api.http` can use it immediately.

### Run with manual vars:

`MONGO_URI="mongodb://localhost:27017" MONGO_DATABASE=fg-gas-backend node scripts/mint-access-token.js`

### Minting access tokens for fg-grants-core

When using grants core with just the case working and gas dev mode the mongo db is available on localhost and does not use a direct connection.

If you're using grants core with external apps (grants-ui for example) then the db connection is through the docker network and direct connection is
required. The env-file option won't work here. You have to manually add MONGO_URI and MONGO_DATABASE to the command - see "run with manual vars"

General script usage for any environment if needed:

```bash
node --env-file=.env scripts/write-http-client-token.js <envName> [clientName] [expiresISO]
```

Examples:

```bash
# Local environment – also inserts the hash into Mongo (requires MONGO_URI/MONGO_DATABASE)
node --env-file=.env scripts/write-http-client-token.js local http-client 2099-01-01T00:00:00Z
```

```bash
# Non-local environment – only updates http-client.private.env.json
node scripts/write-http-client-token.js dev grants-ui 2026-01-01T00:00:00Z
```

After running, you should see output similar to:

```
Updated http-client.private.env.json -> [local].serviceToken
```

Notes and requirements:

- For local usage, ensure your `.env` provides `MONGO_URI` and `MONGO_DATABASE` so the hashed token can be stored in MongoDB.
- `http-client.private.env.json` is git‑ignored by default. Keep tokens out of source control.

## HTTP client and API examples

This repository includes `api.http` which you can run directly from JetBrains IDEs (HTTP Client) or VS Code (REST Client extension).

- Base URLs are defined in `http-client.env.json` (checked in).
- Private secrets (like the `serviceToken`) are stored in `http-client.private.env.json` (git‑ignored). Do not commit this file.

`api.http` uses these variables:

- `{{base}}` – selected environment base URL (for example `http://localhost:3000`).
- `{{serviceToken}}` – a bearer token used by the API for service‑to‑service auth.

To run the requests:

1. Ensure the API is running locally (see Development section), or pick a non‑local environment.
2. Make sure `http-client.private.env.json` has a `serviceToken` for the environment you want to call. You can generate/populate this token using the scripts above.
3. Open `api.http`, select the desired environment from the drop‑down (e.g. `local`) and send requests.

## Test endpoints (non-production only)

GAS exposes two QA-only endpoints for the agreement journey, accessibility and performance suites:

- `POST /api/test/agreements` — create a GAS-managed Agreement, returns `201` with `agreementData.agreementNumber`.
- `POST /api/test/agreements/{agreementNumber}/status` — apply a `withdrawn`, `cancelled` or `terminated` transition, returns `200` with the updated Agreement.

Both are registered only when `ENABLE_TEST_ENDPOINTS=true` (default `false`), enabled in `dev`, `test`, `ext-test` and `perf-test` and never in production. They call the same agreement command handlers as normal processing and add no queues.

Full request and response schemas, status codes and the QA repositories that must migrate off the legacy Agreements API `queue-message` endpoint are documented in [docs/TEST_ENDPOINTS.md](docs/TEST_ENDPOINTS.md).

## Docker

Launch GAS and dependencies via Docker Compose:

```bash
docker compose up --watch
```

## Project structure

Routes can access use cases and schemas.
Subscriptions can access use cases.
Use cases can access repositories, http clients, domain classes and other use cases.
Use cases should export a single function.
Repositories can access db.

`src/grants/services/` contains stateless helpers, transactional application services and read-model query services. The application services coordinate repositories and domain objects for a complete operation, own their Mongo transaction, and pass its session to every participating repository call. Read-model query services are non-transactional and return plain data, never domain objects. `entitlement.service.js`, `claims.service.js` and `application-read.service.js` are the Grants entry points for the Grant Admin inbound adapter. Services may import domain models when coordinating those operations; domain models must not import services.

Cross-module data is obtained through a documented integration seam. In particular, Grants can use the reviewed Agreements reference-context query, which returns a plain context using the active Mongo session. It must not import an Agreements repository or domain model.

Routes and subscriptions should never respond with a domain object.
Domain objects should never access use cases, repositories or subscriptions.
Repositories should never accept or return db records.

## Logging

This application uses [Pino](https://getpino.io/) for structured logging, configured with ECS (Elastic Common Schema) formatting for better observability and log analysis.

Logging is configured in `src/common/logger.js`.

### Basic Logging

We use paired entry and exit logging patterns for better log correlation.

**Entry logs** indicate the start of an operation:

```javascript
logger.info(
  `Adding agreement ${agreementNumber} for application ${clientRef} with code ${code} on ${date}`,
);
```

**Exit logs** indicate the completion of an operation:

```javascript
logger.info(
  `Finished: Adding agreement ${agreementNumber} for application ${clientRef} with code ${code}`,
);
```

> **Note**: We use consistent entry text to make it easier to correlate logs within OpenSearch.

### Conditional Logging

For operations that have conditional logic between entry and exit logs, use `logger.debug()` or `logger.info()` based on relevance:

```javascript
logger.debug(
  `Application updated with agreement for ${clientRef} with code ${code}`,
);
```

**Example implementation**: See `src/grants/use-cases/add-agreement.use-case.js`

### Log Levels

**Warning logs** for recoverable issues:

**Debug logs** for detailed diagnostic information:

> **Note**: Error logging (`logger.error`) is typically not required in use cases as errors are thrown and will propagate up the call stack where they can be handled and logged by the error handling middleware.

### Best Practices

- Include relevant identifiers (IDs, codes, references) in log messages when they must be searchable in OpenSearch
- CDP only indexes the supported ECS field subset, so unknown context-object properties are not available in OpenSearch
- Use context objects only for supported ECS fields such as `event.*` and `error.*`, or for diagnostics that do not need downstream search
- Keep entry and exit log messages consistent for easier correlation
- Use appropriate log levels based on the importance of the information

## Contributing

Before opening a PR, read [CONTRIBUTING.md](CONTRIBUTING.md) for the sensitive-data review checklist, reviewer guidance, and safe use of AI assistants.

## Licence

THIS INFORMATION IS LICENSED UNDER THE CONDITIONS OF THE OPEN GOVERNMENT LICENCE found at:

<http://www.nationalarchives.gov.uk/doc/open-government-licence/version/3>

The following attribution statement MUST be cited in your products and applications when using this information.

> Contains public sector information licensed under the Open Government license v3

### About the licence

The Open Government Licence (OGL) was developed by the Controller of Her Majesty's Stationery Office (HMSO) to enable
information providers in the public sector to license the use and re-use of their information under a common open
licence.

It is designed to encourage use and re-use of information freely and flexibly, with only a few conditions.
