# nota-fiscal-pipeline

[Português](README.md) · **English**

[![CI](https://github.com/WellintonCamboim/nota-fiscal-pipeline/actions/workflows/ci.yml/badge.svg)](https://github.com/WellintonCamboim/nota-fiscal-pipeline/actions/workflows/ci.yml)

A service that receives the **access key** of a Brazilian invoice (*nota fiscal*, 44 digits), stores the invoice as incomplete, and asks an **external provider** to enrich it *through messages*. Only after the result comes back is the invoice approved or rejected. Built with the requested stack (Node.js, NestJS, TypeScript, PostgreSQL and Docker) and **Prisma** as the ORM. It is the solution to a technical challenge: an entry and enrichment pipeline.

- The client request **never calls the provider**: it stores the invoice and **records** the outbound message in the **same transaction** (*transactional outbox*); a *relay* publishes it to the queue right after. That is why a publishing failure neither loses the invoice nor approves it.
- The provider's answer may arrive **more than once**: consumption is idempotent (*inbox* + state guard).
- The queue is simulated in a **PostgreSQL table**, with redelivery (proven by a test), exponential backoff and a dead-letter state, behind a port that a real broker could replace.

**Stack:** Node.js 22, NestJS 12, TypeScript, PostgreSQL 17, Docker and Docker Compose (the requested ones) · **Prisma 7** (ORM; explicit SQL where database semantics matter) · Vitest, Testcontainers and supertest (tests).

> The domain vocabulary comes from the challenge: *nota* = `Invoice`, *chave de acesso* = `accessKey`, and the three states stay in Portuguese (`ANALISE`, `APROVADA`, `REJEITADA`) because the challenge defines them. Human-readable texts returned by the API (error `message`, rejection reasons) are in Portuguese; the `code` fields are stable and in English.

## Contents

- [Delivery checklist](#delivery-checklist)
- [How to run](#how-to-run)
- [How to run the tests](#how-to-run-the-tests)
- [The invoice flow](#the-invoice-flow)
- [The contract of the two messages](#the-contract-of-the-two-messages)
- [HTTP API](#http-api)
- [The challenge rules and where they are enforced](#the-challenge-rules-and-where-they-are-enforced)
- [Simulated provider](#simulated-provider)
- [Architecture](#architecture)
- [Security](#security)
- [Observability](#observability)
- [Decisions and trade-offs](#decisions-and-trade-offs)
- [Tests](#tests)
- [What was left out and why](#what-was-left-out-and-why)
- [Configuration](#configuration)
- [AI usage](#ai-usage)
- [Troubleshooting](#troubleshooting)

---

## Delivery checklist

What the challenge asks for and where to find it:

| The challenge asks for | Where |
|---|---|
| README at the root: how to run and how to run the tests | [How to run](#how-to-run), [How to run the tests](#how-to-run-the-tests) |
| The invoice flow | [The invoice flow](#the-invoice-flow) |
| The contract of the two messages | [The contract of the two messages](#the-contract-of-the-two-messages) |
| What was left out and why | [What was left out and why](#what-was-left-out-and-why) |
| What the tool generated and what was corrected | [AI usage](#ai-usage) |
| `docker compose` bringing up the API and PostgreSQL | `docker-compose.yml` and [How to run](#how-to-run) |
| Automated tests of the rules (creation, approval, rejection, same key, same message twice) | [Tests](#tests) and [The challenge rules](#the-challenge-rules-and-where-they-are-enforced) |
| Redelivery exists in a test | [Tests](#tests) (`message-queue.e2e`, `result-consumer.e2e`) |
| Simulated provider, no real vendor | [Simulated provider](#simulated-provider) |
| No secrets, tokens or `.env` with credentials | [Configuration](#configuration): `.env.example` holds local-only values; `.gitignore` blocks `.env` |

---

## How to run

**Requirements:** Docker with Docker Compose. Nothing else.

```bash
docker compose up --build
```

This starts PostgreSQL and the API (migrations are applied on startup) and turns on the **simulated provider**. To start in the background and return the terminal only when everything is healthy: `docker compose up --build -d --wait`. The API is at `http://localhost:3000` and the database at `127.0.0.1:5433` (reachable only from the machine itself).

If a port is taken, change it:

```bash
API_HOST_PORT=3001 DB_HOST_PORT=5434 docker compose up --build
```

Check that it is up:

```bash
curl localhost:3000/health
# {"status":"ok","database":"up"}
```

### Try the whole flow

Create an invoice and read it a few seconds later. Nothing is approved in the request: the `POST` returns `ANALISE`.

```bash
curl -s -X POST localhost:3000/invoices \
  -H 'content-type: application/json' \
  -d '{"accessKey":"35241112345678000195550010000001011000000017"}'
```

```json
{
  "id": "99d0c0be-6e2e-49d9-b762-2f0cb9aa99ac",
  "accessKey": "35241112345678000195550010000001011000000017",
  "status": "ANALISE",
  "cnpj": null, "amount": null, "issueDate": null, "cancelled": null,
  "rejectionReason": null, "approvedAt": null, "rejectedAt": null,
  "createdAt": "2026-12-09T13:51:38.495Z", "updatedAt": "2026-12-09T13:51:38.495Z"
}
```

After a few seconds (use the returned `id`):

```bash
curl -s localhost:3000/invoices/99d0c0be-6e2e-49d9-b762-2f0cb9aa99ac
```

```json
{
  "id": "99d0c0be-6e2e-49d9-b762-2f0cb9aa99ac",
  "accessKey": "35241112345678000195550010000001011000000017",
  "status": "APROVADA",
  "cnpj": "12345678000195",
  "amount": "2.01",
  "issueDate": "2024-11-15T15:00:00.000Z",
  "cancelled": false,
  "rejectionReason": null,
  "approvedAt": "2026-12-09T13:51:39.892Z",
  "rejectedAt": null,
  "createdAt": "2026-12-09T13:51:38.495Z",
  "updatedAt": "2026-12-09T13:51:39.897Z"
}
```

Repeating the `POST` with the same key returns `200` with the **same invoice** (and no new message). For the other outcomes (cancelled, incomplete, duplicated answer, a provider that does not answer), see [Simulated provider](#simulated-provider).

To stop and delete the data: `docker compose down -v`.

---

## How to run the tests

**Requirements:** Node.js 22 and Docker (the e2e tests start a disposable PostgreSQL with Testcontainers).

```bash
npm ci               # installs and generates the Prisma client (postinstall)
npm run test:all     # unit + e2e
```

| Command | What runs |
|---|---|
| `npm test` | unit tests only (fast, **no Docker**) |
| `npm run test:e2e` | e2e tests only, against a real PostgreSQL |
| `npm run test:all` | both |
| `npm run test:cov` / `npm run test:e2e:cov` | coverage (separate reports) |
| `npm run typecheck && npm run lint && npm run build` | types, lint (type-aware) and build |
| `npm run smoke` | with `docker compose` up: creates one invoice per [scenario](#simulated-provider) and checks the outcomes, over HTTP only (uses `curl` and `node`; `API_HOST_PORT` changes the port) |

The e2e tests are quiet; to see the Nest logs: `E2E_LOGS=1 npm run test:e2e`. See also the note about the clock in [Troubleshooting](#troubleshooting).

---

## The invoice flow

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant API as API
    participant DB as PostgreSQL
    participant R as Outbox relay
    participant Q as Queue (table)
    participant P as Provider (simulated)
    participant K as Consumer

    C->>API: POST /invoices { accessKey }
    API->>DB: one transaction: INSERT invoice (ANALISE) + INSERT outbox
    API-->>C: 201 { status: ANALISE }
    R->>DB: reads pending outbox (SKIP LOCKED)
    R->>Q: publishes the outbound message
    R->>DB: marks it published (or schedules a retry)
    P->>Q: consumes the outbound message
    P->>Q: publishes the inbound message
    K->>Q: claim
    K->>DB: one transaction: lock invoice, record in inbox, decide, save
    K->>Q: ack (or nack, and the queue redelivers)
```

```mermaid
stateDiagram-v2
    [*] --> ANALISE: POST /invoices
    ANALISE --> APROVADA: complete result, not cancelled
    ANALISE --> REJEITADA: cancelled, or missing or invalid data
    APROVADA --> [*]
    REJEITADA --> [*]
```

1. **Entry.** The `POST` validates the key (44 digits and modulo-11 check digit), creates the invoice in `ANALISE` with no approval date, and writes the outbound message to the *outbox* **in the same transaction**. It answers `201`. If writing the outbox fails, the invoice is not stored either (no orphan invoice) and the client can simply retry.
2. **Publishing.** The *relay* reads the outbox and publishes to the queue. If publishing fails, the message stays pending and is retried with exponential backoff: **a publishing failure neither loses the invoice nor approves it**.
3. **Enrichment.** The (external) provider consumes the outbound message and publishes the inbound one. Here it is simulated.
4. **Decision.** The consumer applies the inbound message in one transaction: it locks the invoice by key, records the `messageId` in the *inbox*, lets the invoice decide, and saves.
   - Key that does not exist: the message is acknowledged and **nothing is written** (the inbound message never creates an invoice).
   - `messageId` already recorded: it is a redelivery and **nothing changes**.
   - Invoice already decided: the new result is ignored (final states are immutable).
   - Otherwise: `APROVADA` if it brought CNPJ, amount and date and is **not** cancelled (and the `cancelled` field was present); otherwise `REJEITADA`, with the reason stored.

---

## The contract of the two messages

Both travel through the queue (topics `invoice.enrichment.requested` and `invoice.enrichment.completed`) in the same envelope: `messageId` (UUID), `type`, `version` (`1`), `occurredAt` and `data`. Below are real messages from the flow above.

### Outbound: `invoice.enrichment.requested`

Carries the invoice id and the access key.

```json
{
  "messageId": "02404bfa-a3f4-441b-a386-e949ec1ae4dc",
  "type": "invoice.enrichment.requested",
  "version": 1,
  "occurredAt": "2026-12-09T13:51:38.533Z",
  "data": {
    "invoiceId": "99d0c0be-6e2e-49d9-b762-2f0cb9aa99ac",
    "accessKey": "35241112345678000195550010000001011000000017"
  }
}
```

### Inbound: `invoice.enrichment.completed`

Brings the **same key**, the CNPJ, the amount, the date and whether the invoice is cancelled.

```json
{
  "messageId": "e48b890d-a73f-46f4-8239-ee35b2d7a54b",
  "type": "invoice.enrichment.completed",
  "version": 1,
  "occurredAt": "2026-12-09T13:51:38.915Z",
  "data": {
    "accessKey": "35241112345678000195550010000001011000000017",
    "cnpj": "12345678000195",
    "amount": "2.01",
    "issueDate": "2024-11-15T12:00:00-03:00",
    "cancelled": false
  }
}
```

| `data` field | Rule |
|---|---|
| `accessKey` | **Required** in the envelope: it is how the invoice is found. An unknown key ends consumption without writing anything. |
| `cnpj` | 14 digits. Missing or invalid → `REJEITADA`. |
| `amount` | **Decimal text** (`"1500.00"`), never a JSON number: money does not go through floating point. Up to 13 integer digits and 2 decimals, greater than zero. |
| `issueDate` | ISO-8601 **with offset** (`Z` or `±hh:mm`), a real date. |
| `cancelled` | Boolean. **Missing also rejects**: "not cancelled" is never assumed. |

**Idempotency.** The challenge does not define an identifier for the message; `messageId` is the addition that makes "the same message" identifiable. It is the consumer's deduplication key: the same message delivered again (the broker is *at-least-once*) does not change the invoice a second time. If a provider resent the same result with a **new** `messageId`, the second line of defense would act: the invoice is already decided and the result is ignored.

A **malformed message** (no UUID `messageId`, no `data.accessKey`, unexpected `type` or `version`) is different from an incomplete result: it cannot be processed or deduplicated, so it goes straight to the **dead-letter state** (`DEAD`) with the reason in `last_error`, touching no invoice. Missing or invalid `cnpj`, `amount`, `issueDate` or `cancelled`, on the other hand, are an **incomplete result** and reject the invoice.

---

## HTTP API

| Method and route | Response |
|---|---|
| `POST /invoices` with `{ "accessKey": "…44 digits…" }` | `201` invoice created · `200` the key already existed (returns the same invoice, no new message) · `400` invalid key |
| `GET /invoices/:id` | `200` invoice · `404` not found · `400` id is not a UUID |
| `GET /health` | `200` with the database up · `503` with the database down |

**Every API error** has the same shape, `{ "code": …, "message": … }`, and nothing else. Key errors (`400`):

| `code` | When |
|---|---|
| `access_key_missing` | no body, no key, or not text |
| `access_key_invalid_length` | not 44 characters long |
| `access_key_not_numeric` | contains something other than digits |
| `access_key_invalid_check_digit` | the modulo-11 check digit does not match |

Other errors, same shape:

| `code` | Status | When |
|---|---|---|
| `invoice_not_found` | `404` | no invoice with that id |
| `invalid_invoice_id` | `400` | the id is not a UUID |
| `bad_request` | `400` | a request the framework rejects before our code (for example, malformed JSON) |
| `not_found` | `404` | unknown route or method |
| `payload_too_large` | `413` | body above 10 KB |
| `internal_error` | `500` | unexpected error; **never** carries detail, which goes only to the log |
| `database_unavailable` | `503` | `/health` cannot reach the database |

`code` is stable and in English; `message` is human-readable text, in Portuguese. Parser and framework text is never passed on to the client.

---

## The challenge rules and where they are enforced

| Rule | How it is enforced |
|---|---|
| **R1** The invoice is born in `ANALISE`, with no approval date | `CreateInvoice` creates it in `ANALISE`; a database `CHECK` forbids `approved_at` on an invoice under analysis. |
| **R2** Only goes to `APROVADA` with CNPJ, amount and date, and **not** cancelled | `Invoice.apply()` / `evaluateResult()` (pure domain). A database `CHECK` requires those fields and `cancelled = false` for `APROVADA`. |
| **R3** Cancelled or incomplete → `REJEITADA`, with the reason | The same code; reasons accumulate (e.g. `Nota cancelada; Payload incompleto: campo 'amount' ausente`). The database requires `rejection_reason` for `REJEITADA`. |
| **R4** The inbound message does not create an invoice; an unknown key ends without writing | `lockByAccessKey` finds nothing → `ack` without writing (not even the inbox). |
| **R5** The same key cannot generate two invoices | `UNIQUE (access_key)` + `INSERT … ON CONFLICT DO NOTHING`: the database decides who creates it, even with simultaneous requests. |
| **R6** The same inbound message, delivered again, does not change the invoice | *Inbox*: `messageId` as primary key, inserted in the same transaction as the decision. |
| **R7** A publishing failure neither loses the invoice nor approves it in the request | *Transactional outbox*: invoice and message in the same transaction; the request neither publishes nor approves anything; the relay retries with backoff. |

---

## Simulated provider

The challenge asks to **simulate the provider by publishing the inbound message**, without integrating a real vendor. `SimulatedProvider` does it **only through the queue**, as an external process would: it consumes the outbound message and publishes the inbound one. The client request never calls it.

> **Where it runs.** The challenge says the provider *is not part of your process*. Here the simulator is a separate *worker*, but it runs **inside the same container as the API** for simplicity; it communicates only through the queue (the `MessageQueue` port) and no other layer imports it (a rule checked by a test). Moving it to its own container would not require changing the other components' code.

With `docker compose` it is already on (`SIMULATED_PROVIDER=true`); outside it, it is off. The **scenario** is chosen by the **last digit of the key's numeric code** (the digit right before the check digit), and the data comes from the key itself (CNPJ at positions 7 to 20, year and month at 3 to 6, amount derived from the invoice number). No randomness: the same key always gives the same result.

| Key (ready to paste) | Scenario | Expected result |
|---|---|---|
| `35241112345678000195550010000001011000000017` | approved | `APROVADA` |
| `35241112345678000195550010000001061000000064` | approved, answer **delivered twice** | `APROVADA`; the copy is ignored (the inbox records only one) |
| `35241112345678000195550010000001071000000070` | cancelled | `REJEITADA`: `Nota cancelada` |
| `35241112345678000195550010000001081000000085` | incomplete (no CNPJ) | `REJEITADA`: `Payload incompleto: campo 'cnpj' ausente` |
| `35241112345678000195550010000001091000000090` | the provider does not answer | stays in `ANALISE` |

General rule: digit `6` = duplicated, `7` = cancelled, `8` = incomplete, `9` = silent, anything else = approved. To build other keys, change the code (and recompute the check digit).

---

## Architecture

A **modular monolith**, in four layers, with dependencies pointing inward (lean hexagonal):

```
interfaces ──► application ──► domain ◄── infrastructure
(HTTP, workers)  (use cases,     (pure      (port adapters:
                  ports)          rules)     Prisma/SQL, table queue)
```

```
src/
  domain/            Invoice (state machine), evaluateResult, validateAccessKey. Pure.
  application/
    ports/           repositories, unit of work, MessageQueue
    use-cases/       CreateInvoice, GetInvoice, ApplyEnrichmentResult, PublishOutbox
    messages/        the two message contracts and topics
  infrastructure/    persistence/ (Prisma and the SQL), queue/ (table queue), health/
  interfaces/        http/ (controller), workers/ (outbox relay, consumer)
  simulated-provider/  the simulated provider (plays an external system)
  config/            environment variables
```

- **The dependency rule is checked by a test** (`src/architecture.spec.ts`): the domain imports nothing from outside; the application knows neither database nor HTTP; the infrastructure does not know the interfaces; nobody imports the simulated provider. Each violation was proven with a mutation.
- **Why a monolith and not microservices:** the *outbox* only works if the invoice and the message go into the **same transaction of the same database**; splitting the API and the consumer into services with their own databases would break the R7 guarantee. It is a single business context, one team, one database. The real distributed boundary is the **provider**, which only speaks through messages. To scale, the same code runs in two roles by turning `WORKERS_ENABLED` on or off.
- **Why lean hexagonal:** the use case reads like the challenge (lock the invoice, record in the inbox, let the invoice decide, save), with the SQL in adapters behind clearly named methods (`insertIfAbsent`, `lockByAccessKey`, `register`). Ports only where there is a concrete reason: queue, unit of work and repositories. CQRS, full DDD, a generic repository and microservices were left out: they would be over-engineering for two use cases and two workers.
- **Conscious concessions:** the `application` layer uses `@nestjs/common` (`@Injectable` and `Logger`); `config/` is cross-cutting; `/health` sits in `infrastructure` because it queries the database.

---

## Security

The API is the service's edge; this section says what was handled, **where each item is proven**, and what was left out on purpose.

| Threat | How it is handled | Where it is proven |
|---|---|---|
| **SQL injection** | All raw SQL is parameterized (*tagged template*; no concatenated SQL). The key only reaches the database after validation (44 ASCII digits and check digit). | `security.e2e` (8 hostile inputs; the four tables stay intact) |
| **Invalid input** | The key is not "fixed" (extra spaces are rejected); `GET` requires a UUID; wrong types (array, NoSQL-style object, `null`, bare text) and `text/plain` give `400`. | `security.e2e`, `invoices.e2e`, `access-key.spec` |
| **Mass assignment and prototype pollution** | The body only supplies `accessKey`: `status`, `id`, dates and provider data sent by the client are ignored; `__proto__` in the JSON does not affect the process. | `security.e2e` |
| **Resource consumption by large bodies** | Explicit **10 KB** limit (the legitimate payload is ~60 bytes); above it, `413`. | `security.e2e`, `smoke` |
| **Information leakage in errors** | A single contract, `{ code, message }`. Parser and framework text is **never** passed on, and an unexpected error (database, bug) becomes `500 internal_error` with no detail at all; the detail and the *stack* go **only to the log**. | `http-error.filter.spec`, `security.e2e` |
| **Fingerprinting and caching** | `helmet` (no `X-Powered-By`, `nosniff`, HSTS…) and `Cache-Control: no-store` on every response: the invoice data is private. | `security.e2e`, `smoke` |
| **Infrastructure failure** | Database down: `503` on `/health`, a generic `500` elsewhere; when it returns, the API recovers on its own and the workers resume. Whoever handles an error never creates another: `describeError` does not throw on `undefined`, a circular object or a `BigInt` (a real bug, found by a test). | `outbox-relay.e2e`, `invoice-atomicity.e2e`, `describe-error.spec`, `periodic-task.spec` |
| **Container** | Non-root user; **read-only** filesystem (only `/tmp` is writable); `cap_drop: ALL`; `no-new-privileges`; automatic restart; database only on `127.0.0.1`. The image is **self-contained**: the Prisma engine is downloaded at *build* time, and nothing is downloaded or written on startup (the container starts without internet). | `ci.spec` (guards the compose file and the Dockerfile), `smoke` in CI |
| **Dependencies** | `npm audit` documented: one high advisory in production (a ReDoS in the `effect` library, only in the Prisma CLI), verified as unreachable by requests; see [What was left out and why](#what-was-left-out-and-why). | — |
| **Secrets and CI** | No secret in the repository (content and history); local-development credentials only; CI has **read-only** permissions. | `ci.spec` |

Two details of how this is guaranteed, because both would otherwise fail silently: the HTTP configuration (`helmet`, limit, filter) lives in `src/configure-app.ts`, **used by `main.ts` and by the e2e tests**, so what is tested is what runs; and the smoke test (`npm run smoke`) checks the headers and the error contract through the real `main.ts`, since a `main.ts` that forgot to call `configureApp` would leave the e2e tests green and the application unprotected.

**What the API does not do (and why)**
- **Authentication and authorization.** The challenge does not ask for them. The consequence must be stated: since the access key is **not a secret** (it is printed on the invoice), any client that knows one can today register it and read the result (CNPJ and amount). In production the API would sit behind a gateway with authentication and per-client scope.
- **Rate limiting.** Creation is unlimited and, without retention, the tables only grow. It is the gateway's job, together with authentication.
- **TLS.** The API speaks plain HTTP; TLS termination belongs to the gateway or the ingress.
- **Trust in the queue.** Whoever has write access to the table forges provider messages. With a real broker it would be broker authentication, mTLS and message signing.
- **`503` for a transient database failure.** Today it becomes a generic `500`; `503` with `Retry-After` would be more correct.
- **CI supply chain.** The *actions* are pinned by version tag, not by commit SHA.

---

## Observability

The challenge leaves observability tooling out; this section describes the signals the system **already emits** and how to use them to answer "what happened to this invoice?". There are three sources: the **logs**, the **state in the database** (which works as an audit trail) and **`/health`**.

**Logs.** One JSON line per event, on the container's output (`level`, `timestamp`, `context` and `message`, which carries the `event` field with a stable name). `LOG_FORMAT=pretty` gives a readable format in the terminal. `docker compose` rotates the logs (10 MB per file, 3 files per service); without it Docker would keep them without limit. The event names live in a single catalog in the code (`src/application/log-events.ts`), and a test fails if this table diverges from it.

| Event | Level | When | Fields (besides `event`) |
|---|---|---|---|
| `invoice.created` | log | invoice created | `invoiceId` |
| `invoice.post.idempotent_hit` | log | repeated `POST` with a key that already existed | `invoiceId` |
| `invoice.approved` | log | invoice approved | `invoiceId`, `messageId` |
| `invoice.rejected` | log | invoice rejected | `invoiceId`, `messageId` |
| `invoice.result.duplicate` | debug | the same inbound message delivered again (inbox) | `invoiceId`, `messageId` |
| `invoice.result.already_decided` | warn | a **different** message for an already decided invoice (ignored) | `invoiceId`, `messageId` |
| `invoice.result.unknown_key` | warn | the inbound key does not exist (nothing is written) | `messageId`, `accessKey` (masked) |
| `invoice.result.malformed` | error | invalid envelope (goes to the dead-letter state) | `reason` |
| `invoice.result.processing_failed` | warn | error applying the result (it will be redelivered) | `queueMessageId`, `attempts`, `error` |
| `outbox.publish_failed` | warn | publishing failed (a new attempt is scheduled) | `messageId`, `attempts`, `retryInMs` |
| `provider.replied` | log | the simulated provider answered | `messageId`, `scenario`, `accessKey` (masked) |
| `provider.request.ignored` | log | the simulated provider did not answer (silent scenario) | `scenario`, `accessKey` (masked) |
| `provider.request.malformed` | error | invalid request to the provider (dead-letter state) | `reason` |
| `provider.request.failed` | warn | error while answering (it will be redelivered) | `queueMessageId`, `error` |
| `http.unhandled_error` | error | unexpected error in a request (the client gets a generic `500`) | `error`, `stack` |
| `health.database_unreachable` | error | `/health` could not reach the database | `error` |
| `outbox-relay.failed`, `result-consumer.failed`, `simulated-provider.failed` | error | a worker round threw an error (the loop continues) | `error` |

**What is NOT recorded.** Neither in the logs nor in the database's `last_error`:
- CNPJ, amount, issue date, request bodies and provider answers are **never** logged.
- The **full** access key is never logged. When it appears, it is masked: `…` plus the last 8 digits, which **do not include the CNPJ** (it sits at digits 7 to 20).
- Every error text goes through `describeError`: the key and CNPJ become `[chave-omitida]` and `[cnpj-omitido]`; the table row that PostgreSQL may attach to a constraint violation is hidden; file paths and code snippets from Prisma errors are removed (that text is also written to the database, in `last_error`).
- Reasons for malformed messages, which come from outside, are cut to 60 characters and carry no data.
- The *stack* of a `500` error goes **only to the log**, never to the client; it keeps file paths (they serve diagnosis) but is also free of the key and the CNPJ.
- Proof: `test/log-privacy.e2e-spec.ts` exercises **every** event, plus a real database constraint violation, and fails if any sensitive data shows up in the log or in `last_error`; the protections were removed on purpose, one by one, to prove the test catches them.
- **Known limit:** a monetary amount loose in free-form error text has no detectable pattern, so it is not redacted; the guarantee is that the code never interpolates it into a message.

**The database as an audit trail.** Each table keeps the trace of what happened:

| Table | What it records |
|---|---|
| `invoices` | current state, `created_at`, `approved_at` or `rejected_at`, rejection reason |
| `outbox` | the outbound message: `status`, `attempts`, `last_error`, `next_attempt_at`, `published_at` |
| `queue_messages` | each queue message: `status` (including `DEAD`), `attempts`, `last_error`, `locked_until` |
| `processed_messages` | the inbox: which message was applied to which invoice, and when |

**Operational runbook.** Ready-made queries (none selects CNPJ, amount or key). Run them with `docker compose exec db psql -U nota -d nota_fiscal -c "<query>"`. They are executed by a test (`test/runbook.e2e-spec.ts`) against the real schema, so they do not go stale.

How many invoices are in each state:

```sql
SELECT status, count(*) FROM invoices GROUP BY status ORDER BY status;
```

Invoices stuck in analysis for more than 5 minutes, with what happened to the outbound message:

```sql
SELECT i.id, i.created_at, o.status AS outbox, o.attempts, o.last_error
FROM invoices i
LEFT JOIN outbox o ON o.invoice_id = i.id
WHERE i.status = 'ANALISE' AND i.created_at < now() - interval '5 minutes'
ORDER BY i.created_at
LIMIT 50;
```

Messages in the dead-letter state, with the reason (what can never be processed):

```sql
SELECT id, topic, attempts, last_error, created_at
FROM queue_messages
WHERE status = 'DEAD'
ORDER BY created_at DESC
LIMIT 50;
```

Outbox situation (a backlog of messages to publish):

```sql
SELECT status, count(*) AS total, max(attempts) AS max_attempts, min(next_attempt_at) AS next_attempt
FROM outbox
GROUP BY status;
```

Outbox messages that failed to publish and are waiting for a new attempt:

```sql
SELECT id, attempts, last_error, next_attempt_at
FROM outbox
WHERE status = 'PENDING' AND attempts > 0
ORDER BY next_attempt_at
LIMIT 50;
```

Queue messages whose lock has expired (a consumer that may have died; they will be redelivered):

```sql
SELECT id, topic, attempts, locked_until
FROM queue_messages
WHERE status = 'PROCESSING' AND locked_until < now()
ORDER BY locked_until
LIMIT 50;
```

Why invoices were rejected:

```sql
SELECT rejection_reason, count(*)
FROM invoices
WHERE status = 'REJEITADA'
GROUP BY rejection_reason
ORDER BY count(*) DESC;
```

Timeline of an invoice (replace the UUID with the invoice `id`):

```sql
SELECT 'criada' AS evento, i.created_at AS quando, 'ANALISE' AS detalhe
FROM invoices i WHERE i.id = '00000000-0000-4000-8000-000000000000'
UNION ALL
SELECT 'mensagem de ida ' || o.status::text, coalesce(o.published_at, o.created_at), 'tentativas=' || o.attempts
FROM outbox o WHERE o.invoice_id = '00000000-0000-4000-8000-000000000000'
UNION ALL
SELECT 'resultado aplicado', p.processed_at, 'messageId=' || p.message_id
FROM processed_messages p WHERE p.invoice_id = '00000000-0000-4000-8000-000000000000'
UNION ALL
SELECT 'decidida ' || i.status::text, coalesce(i.approved_at, i.rejected_at), coalesce(i.rejection_reason, '')
FROM invoices i WHERE i.id = '00000000-0000-4000-8000-000000000000' AND i.status <> 'ANALISE'
ORDER BY quando;
```

**Health.** `GET /health` answers `200` with the database up and `503` (`database_unavailable`) without it; Docker's `healthcheck` uses it and `restart` restarts the container if the process dies.

**What is not there (and why).**
- Metrics, *tracing* and dashboards: outside the challenge's scope. The event names above are already potential counters.
- *Access log* (one line per request) and `request-id`: correlation between HTTP and the asynchronous processing is by `invoiceId` and `messageId`.
- A **per-invoice event trail** (an append-only `invoice_events` table written in the same transaction): today there is the current state and the date stamps, and the last query above reconstructs the essentials. The table would give the full history (including duplicated and ignored results, which today exist only in the log), at the cost of one extra write per invoice and a retention policy; it was left as a next step.
- Logs in a **database table**: dropped on purpose. They would be lost exactly when the database goes down, which is when they are needed most.

---

## Decisions and trade-offs

| Decision | Why | Rejected alternative |
|---|---|---|
| **Prisma**, with explicit SQL (`$queryRaw`) for `ON CONFLICT` and `FOR UPDATE SKIP LOCKED` | Types and migrations on the common path; where database semantics **are** the product, plain SQL (a `SELECT` + `INSERT` would have a race condition). | TypeORM |
| **Idempotent `POST`:** `201` on creation, `200` with the existing invoice on retry | The key is a natural identifier; a retry after a timeout is the expected case and should not be an error. Symmetric to the consumer's idempotency. The guarantee comes from the database, not from the HTTP code. | `409 Conflict` |
| **Immutable final states** (a later result is ignored, with a `WARN`) | The challenge only describes transitions out of `ANALISE`; silently reverting decisions already communicated is a source of incidents; a late cancellation of an NF-e is its own event, not a lookup result. | Allow `REJEITADA → APROVADA` |
| **Modulo-11 check digit on input** and **missing `cancelled` rejects** | Equal rigor on both edges; the check digit is format, not a business rule; assuming "not cancelled" would approve an invoice of unknown status, the worst error in the domain. | Only 44 digits; `cancelled = false` by default |
| **Transactional outbox + relay** | Solves the *dual write* (writing to the database and publishing are two systems): the message is never lost nor orphaned. | Publish in the request |
| **Table queue behind a port** | Allowed by the challenge; survives restarts; makes redelivery real and testable (visibility timeout, `nack`, dead letter). | In-memory queue (loses messages) |
| **Inbox + `FOR UPDATE` + state guard**, in one transaction | The inbox covers redelivery of the same message; the guard covers *different* messages for the same invoice; the lock serializes concurrent ones. `ack` only after the commit. | State guard only |
| **`amount` as decimal text**, ISO-8601 dates with offset | A JSON `number` is floating point; without an offset a date is ambiguous. | `number` |
| **Database as the last line of defense:** format and state-consistency `CHECK`s | If the code is wrong, inconsistent data still cannot get in. Automated in tests. | Validation in code only |
| **Tests against a real PostgreSQL** (Testcontainers) | R5, R6 and R7 depend on real constraints, transactions and locks; mocking the database proves none of that. | In-memory database / mocks |
| **Simulated provider on in compose** | A reviewer sees the whole flow with just `curl`, without reading the tests. Off by default: no simulation in production by accident. | Simulate only in tests |
| **Structured JSON logs (one line per event) with named events** instead of metrics | Real observability is out of scope; the names (`invoice.approved`, `invoice.result.duplicate`…) can become counters without touching the domain. `LOG_FORMAT=pretty` gives a readable format for development. | Prometheus/OTel |
| **Language:** identifiers, database, API and commits in English; only `ANALISE`/`APROVADA`/`REJEITADA` in Portuguese; human-facing texts and docs in Portuguese | The challenge defines the three states; the rest follows code conventions. | All Portuguese or all English |

Glossary challenge → code: *nota* = `Invoice`/`invoices`, access key = `accessKey`/`access_key`, amount = `amount`, issue date = `issueDate`, cancelled = `cancelled`, reason = `rejectionReason`, approval date = `approvedAt`.

---

## Tests

They cover every rule and every required test, always against a real PostgreSQL in the e2e tests. The e2e files live in `test/*.e2e-spec.ts` (the names below omit the `-spec.ts` suffix) and the unit tests sit next to the code, in `src/**/*.spec.ts`.

| Required by the challenge | Where it is proven |
|---|---|
| Creation in `ANALISE` and the outbound message | `invoices.e2e`, `outbox-relay.e2e` (the message reaches the queue) |
| Approval only after a complete result | `result-consumer.e2e`, `simulated-provider.e2e`, `scheduled-pipeline.e2e` |
| Rejection when cancelled or incomplete | `result-consumer.e2e` (cancelled, each missing field, null, invalid), `simulated-provider.e2e` |
| Two requests with the same key | `invoices.e2e`: in sequence and **10 simultaneous** (1 creates, 9 get the same invoice; 1 invoice, 1 message) |
| The same inbound message delivered twice | `result-consumer.e2e`: two copies; **real redelivery** (processed, the `ack` was lost, the queue delivers again); three simultaneous deliveries |
| **Redelivery** (required) | `message-queue.e2e`: visibility timeout, `nack` with delay, delivery limit and dead letter |
| Publishing failure (R7) | `outbox-relay.e2e` (broker down, backoff, partial batch), `invoice-atomicity.e2e` (a failure writing the outbox undoes the invoice) |
| Database constraints | `database-constraints.e2e` (UNIQUE, CHECKs, foreign keys, inbox primary key) |
| The pipeline running on its own | `scheduled-pipeline.e2e`: workers on; the client only does the `POST` |

- **In the tests, the provider is simulated by publishing the inbound message** to the queue: the consumption tests publish it directly, and the pipeline tests use `SimulatedProvider`. No real vendor is integrated.
- **Mutation tests (manual).** For each important protection (`ON CONFLICT`, `FOR UPDATE`, `SKIP LOCKED`, the inbox, the state guard, the single transaction, the `CHECK`s, the scheduler), the protection was **removed on purpose** and a test had to fail. When one did not, the test was rewritten until it did. This is how we know the tests protect something rather than merely pass.
- **Time is simulated, with no `sleep`:** tests move `locked_until` and `available_at` in the database (a consumer that "dies", a delay that passes) and call the workers' `processBatch()`.
- **Isolation:** each e2e file runs in its own database, cloned from a migrated template.
- **CI (GitHub Actions):** `.github/workflows/ci.yml` runs, on every push to `main` and on every pull request, three parallel jobs: types, lint, build and unit tests; the e2e tests (real PostgreSQL via Testcontainers); and `docker compose up` followed by `npm run smoke`. The workflow permissions are read-only.
- **Architecture and documentation tests:** `src/architecture.spec.ts` (dependency rule) and `src/readme.spec.ts` (both READMEs have the same structure and the example keys are valid and cover the five scenarios).

---

## What was left out and why

**Out of the challenge's scope:** a real broker (RabbitMQ, SQS, Kafka), a real provider, real observability (metrics, tracing) and cloud. The queue is a table behind the `MessageQueue` port; replacing it means writing another adapter.

**Conscious choices:**
- **Authentication, authorization, rate limiting and multi-tenancy:** the challenge does not ask for them and none of it changes the pipeline; in production they would sit at the edge (a gateway or a *guard*).
- **Listing, pagination, OpenAPI/Swagger and versioning:** the exercise is the entry pipeline, not the API surface. Two endpoints (`POST /invoices` and `GET /invoices/:id`, plus `GET /health`) are enough to create an invoice and follow the flow.
- **Reprocessing the dead letters:** it needs an operational tool and a product decision (who authorizes requeueing?). The `DEAD` state and the reason are already stored.
- **Retention and cleanup of `outbox`, `queue_messages` and `processed_messages`:** they depend on a data policy (how long to keep things), which the challenge does not define. Without cleanup the tables only grow.
- **Validating the CNPJ check digit and cross-checking the returned CNPJ against the one embedded in the key:** not asked for, and it would invent a business rule. Today only "14 digits" is checked; it would be a natural improvement.
- **Reopening an invoice rejected for incomplete data:** the challenge only describes transitions out of `ANALISE`. Reopening would need new rules (arrival order, reverting an already communicated decision); an explicit, audited endpoint would be the way.
- **Frontend:** the exercise asks only for the service.

**Known limitations:**
- Migrations are applied when the API container starts (`prisma migrate deploy`): simple for `docker compose`. In production it would be a separate step (a migration *job*), and the Prisma CLI would not need to ship in the final image.
- **`npm audit`:** reports one high-severity advisory in a **production** dependency (a ReDoS in the `effect` library, used only by the Prisma CLI: `prisma` → `@prisma/config` → `effect`). Verified: neither the application code nor the generated client imports it, so it is not on any request path; the fix npm suggests (downgrading to Prisma 6) would be a regression. It stays as something to revisit on the next Prisma release. The other listed vulnerabilities come from development tooling.
- The relay keeps a transaction open while publishing; with a slow external broker, locking row by row would be the right approach. It does not matter for a queue in the same database.
- The outbox retries forever (waiting up to 60 s): losing an invoice's message would be worse. In production, alert on a high `attempts`.
- Concurrency (`SKIP LOCKED`, locks) is proven with concurrent connections and deterministic lock tests, **not** with several real replicas of the application.
- The e2e suite needs Docker. `docker compose up` is covered by a smoke test (`npm run smoke`, also run in CI) that checks the five scenarios, but it does not replace load or infrastructure-failure testing.

---

## Configuration

Application environment variables (all optional; see `.env.example`):

| Variable | Default | Effect |
|---|---|---|
| `DATABASE_URL` | set in compose | PostgreSQL connection |
| `PORT` | `3000` | API port inside the container |
| `WORKERS_ENABLED` | `true` | turns on the relay and the consumer (only `false` turns them off) |
| `SIMULATED_PROVIDER` | `false` (`true` in compose) | turns on the simulated provider (only `true` turns it on) |
| `WORKER_INTERVAL_MS` | `1000` | workers' interval |
| `QUEUE_VISIBILITY_TIMEOUT_MS` | `30000` | how long before an unacknowledged message is redelivered |
| `QUEUE_MAX_ATTEMPTS` | `5` | deliveries before going to the dead-letter state |
| `BACKOFF_BASE_MS` / `BACKOFF_MAX_MS` | `1000` / `60000` | exponential delay between attempts |
| `LOG_FORMAT` | `json` | `json` = one JSON line per event; `pretty` = readable text for development |

In `docker compose`: `API_HOST_PORT` (`3000`), `DB_HOST_PORT` (`5433`) and `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` (`nota` / `nota` / `nota_fiscal`). **These credentials are for local development only**; the database listens only on `127.0.0.1`. No secret is in the repository.

---

## AI usage

This project was built with **Claude Code** (Claude Opus 5.5 and Sonnet 5.5 models). Where the `Co-Authored-By` trailer appears in the history, it indicates the tool's co-authorship.

**How it was used.** First, a written analysis and plan (in a document outside the repository), with open questions answered before any code. Then small phases (infrastructure, domain, persistence, API, queue, consumer, simulated provider, test-suite review). The author reviewed and approved each phase before committing. The working rules for AI agents in this repository (architecture, invariants, conventions and testing rules) are in [`AGENTS.md`](AGENTS.md); `CLAUDE.md` only imports it.

**What the tool generated:** most of the code and tests, the Docker files, the table design, the first version of the documentation and of this README.

**What the author decided:**
- Prisma with explicit SQL; an idempotent `POST` with `200`; immutable final states; a modulo-11 check digit on input and a missing `cancelled` rejecting. The justifications for these four decisions were written by the author with AI support.
- The simulated provider in `docker compose`.
- The language (identifiers in English, only the three states in Portuguese) and commits in English.
- Reviewing the exposure of sensitive data, which led to a scan of the repository and to restricting the database port to `127.0.0.1`.

**How the result was verified, and what the verification found.** Verification did not rest on reading the code. Each phase was reviewed and approved by the author before the commit, and the result was checked with tests against a real PostgreSQL, **mutation tests** (removing a protection on purpose and requiring a test to fail), a **clean-clone** simulation (install, test and start the way a reviewer would) and specific reviews requested by the author: exposure of sensitive data, how well the README matches the challenge statement, and the repository's maturity signals. This found real defects, introduced by the generation and all fixed:
- The justification for the idempotent `POST` described a *rollback* that does not happen with `ON CONFLICT DO NOTHING` (the `INSERT` returns zero rows).
- PostgreSQL's `UPDATE … RETURNING` **does not guarantee order**; an ordering test failed and the query now reorders its result.
- The e2e tests **ran files in parallel** despite the configuration, and one wiped another's data. Fixed with one database per file.
- Tests that **did not detect** the removal of protections (`FOR UPDATE`, `SKIP LOCKED`) were only discovered by breaking the protection on purpose; they were rewritten.
- The workers' scheduler would crash the process on a synchronous exception, and the **first fix was wrong** (it would skip every later round forever); the test kept failing and exposed the mistake.
- Intermittent failures had an **environmental** cause, confirmed by measurement: the VM clock jumping backwards (see *Troubleshooting*).
- On a clean clone, `npm test` **failed**: the Prisma client is generated and is not in git. It is now generated in `postinstall`.
- The README claimed "structured logs", but the logs were multi-line text. They are now JSON, one line per event.
- The README was adjusted to reflect the challenge statement: publishing is done by the relay (the request only records the message), the simulator runs in the same container, `messageId` is a justified addition, and every out-of-scope item now has its reason.

---

## Troubleshooting

- **Port already in use:** `API_HOST_PORT=3001 DB_HOST_PORT=5434 docker compose up --build`.
- **e2e tests fail right at startup:** check that Docker is running (`docker ps`).
- **Intermittent e2e failure on WSL2 or in a virtual machine:** the clock of such machines can **jump backwards**; measured here, ~1.9 s every ~30 s. If the jump falls between writing a message (which stamps `available_at = now()`) and picking it up, the message looks "in the future" for ~2 s. In production this would only be a delay, with no loss or duplication; in the tests it is a small chance of failure (estimated at 2 to 3% per run). It was not hidden with *retry*. Running again usually fixes it; synchronizing the machine clock may help (which adjustment works in your environment was not verified).
- **`EBADENGINE` warnings on `npm ci`:** on Node 22 versions older than 22.22, npm warns that some **development** tools declare a newer Node: `@angular-devkit/*` and `@nestjs/schematics` (from the Nest CLI), `testcontainers` (for the e2e tests) and `undici` (used by `testcontainers`). They are **warnings**, not errors, and none is a production dependency: the project was verified on Node 22.16 (typecheck, lint, build and all tests). Using the latest Node 22 removes the warnings.
- **Generating a new lockfile:** use npm 11 (`npx npm@11 install`); the npm 10 bundled with Node 22 fails to resolve the tree (`Cannot read properties of null (reading 'edgesOut')`). To install from the existing lockfile, `npm ci` is enough.
