# Observability

[Português](observabilidade.md) · **English**

← [Back to the README](../README.en.md#observability)

The challenge leaves observability tooling out; this document describes the signals the system **already emits** and how to use them to answer "what happened to this invoice?". There are three sources: the **logs**, the **state in the database** (which works as an audit trail) and **`/health`**.

## Logs

One JSON line per event, on the container's output (`level`, `timestamp`, `context` and `message`, which carries the `event` field with a stable name). `LOG_FORMAT=pretty` gives a readable format in the terminal. `docker compose` rotates the logs (10 MB per file, 3 files per service); without it Docker would keep them without limit. The event names live in a single catalog in the code (`src/application/log-events.ts`), and a test fails if this table diverges from it.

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

## What is NOT recorded

Neither in the logs nor in the database's `last_error`:
- CNPJ, amount, issue date, request bodies and provider answers are **never** logged.
- The **full** access key is never logged. When it appears, it is masked: `…` plus the last 8 digits, which **do not include the CNPJ** (it sits at digits 7 to 20).
- Every error text goes through `describeError`: the key and CNPJ become `[chave-omitida]` and `[cnpj-omitido]`; the table row that PostgreSQL may attach to a constraint violation is hidden; file paths and code snippets from Prisma errors are removed (that text is also written to the database, in `last_error`).
- Reasons for malformed messages, which come from outside, are cut to 60 characters and carry no data.
- The *stack* of a `500` error goes **only to the log**, never to the client; it keeps file paths (they serve diagnosis) but is also free of the key and the CNPJ.
- Proof: `test/log-privacy.e2e-spec.ts` exercises **every** event, plus a real database constraint violation, and fails if any sensitive data shows up in the log or in `last_error`; the protections were removed on purpose, one by one, to prove the test catches them.
- **Known limit:** a monetary amount loose in free-form error text has no detectable pattern, so it is not redacted; the guarantee is that the code never interpolates it into a message.

## The database as an audit trail

Each table keeps the trace of what happened:

| Table | What it records |
|---|---|
| `invoices` | current state, `created_at`, `approved_at` or `rejected_at`, rejection reason |
| `outbox` | the outbound message: `status`, `attempts`, `last_error`, `next_attempt_at`, `published_at` |
| `queue_messages` | each queue message: `status` (including `DEAD`), `attempts`, `last_error`, `locked_until` |
| `processed_messages` | the inbox: which message was applied to which invoice, and when |

## Operational runbook

Ready-made queries (none selects CNPJ, amount or key). Run them with `docker compose exec db psql -U nota -d nota_fiscal -c "<query>"`. They are executed by a test (`test/runbook.e2e-spec.ts`) against the real schema, so they do not go stale.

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

## Health

`GET /health` answers `200` with the database up and `503` (`database_unavailable`) without it; Docker's `healthcheck` uses it and `restart` restarts the container if the process dies.

## What is not there (and why)


- Metrics, *tracing* and dashboards: outside the challenge's scope. The event names above are already potential counters.
- *Access log* (one line per request) and `request-id`: correlation between HTTP and the asynchronous processing is by `invoiceId` and `messageId`.
- A **per-invoice event trail** (an append-only `invoice_events` table written in the same transaction): today there is the current state and the date stamps, and the last query above reconstructs the essentials. The table would give the full history (including duplicated and ignored results, which today exist only in the log), at the cost of one extra write per invoice and a retention policy; it was left as a next step.
- Logs in a **database table**: dropped on purpose. They would be lost exactly when the database goes down, which is when they are needed most.
