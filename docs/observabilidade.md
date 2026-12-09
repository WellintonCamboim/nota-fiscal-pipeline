# Observabilidade

**Português** · [English](observability.md)

← [Voltar ao README](../README.md#observabilidade)

O enunciado deixa a ferramenta de observabilidade de fora; este documento descreve os sinais que o sistema **já emite** e como usá-los para responder "o que aconteceu com esta nota?". São três fontes: os **logs**, o **estado no banco** (que funciona como trilha de auditoria) e o **`/health`**.

## Logs

Uma linha de JSON por evento, na saída do container (`level`, `timestamp`, `context` e `message`, que traz o campo `event` com um nome estável). `LOG_FORMAT=pretty` dá um formato legível no terminal. O `docker compose` rotaciona os logs (10 MB por arquivo, 3 arquivos por serviço); sem isso o Docker os guardaria sem limite. Os nomes dos eventos vivem num catálogo único no código (`src/application/log-events.ts`), e um teste falha se este quadro divergir dele.

| Evento | Nível | Quando | Campos (além de `event`) |
|---|---|---|---|
| `invoice.created` | log | nota criada | `invoiceId` |
| `invoice.post.idempotent_hit` | log | `POST` repetido com uma chave que já existia | `invoiceId` |
| `invoice.approved` | log | nota aprovada | `invoiceId`, `messageId` |
| `invoice.rejected` | log | nota rejeitada | `invoiceId`, `messageId` |
| `invoice.result.duplicate` | debug | a mesma mensagem de volta, entregue de novo (inbox) | `invoiceId`, `messageId` |
| `invoice.result.already_decided` | warn | mensagem **diferente** para uma nota já decidida (ignorada) | `invoiceId`, `messageId` |
| `invoice.result.unknown_key` | warn | a chave da volta não existe (nada é gravado) | `messageId`, `accessKey` (mascarada) |
| `invoice.result.malformed` | error | envelope inválido (vai para a fila morta) | `reason` |
| `invoice.result.processing_failed` | warn | erro ao aplicar o resultado (será reentregue) | `queueMessageId`, `attempts`, `error` |
| `outbox.publish_failed` | warn | falha ao publicar (nova tentativa agendada) | `messageId`, `attempts`, `retryInMs` |
| `provider.replied` | log | o provedor simulado respondeu | `messageId`, `scenario`, `accessKey` (mascarada) |
| `provider.request.ignored` | log | o provedor simulado não respondeu (cenário silencioso) | `scenario`, `accessKey` (mascarada) |
| `provider.request.malformed` | error | requisição inválida para o provedor (fila morta) | `reason` |
| `provider.request.failed` | warn | erro ao responder (será reentregue) | `queueMessageId`, `error` |
| `http.unhandled_error` | error | erro inesperado numa requisição (o cliente recebe `500` genérico) | `error`, `stack` |
| `health.database_unreachable` | error | o `/health` não alcançou o banco | `error` |
| `outbox-relay.failed`, `result-consumer.failed`, `simulated-provider.failed` | error | uma rodada do worker lançou um erro (o laço continua) | `error` |

## O que NÃO é registrado

Nem nos logs nem no `last_error` do banco:
- CNPJ, valor, data de emissão, corpo de requisição e respostas do provedor **nunca** são logados.
- A chave de acesso **inteira** nunca é logada. Quando aparece, vem mascarada: `…` mais os 8 últimos dígitos, que **não incluem o CNPJ** (ele está nos dígitos 7 a 20).
- Todo texto de erro passa por `describeError`: chave e CNPJ viram `[chave-omitida]` e `[cnpj-omitido]`; a linha de tabela que o PostgreSQL pode anexar a uma violação de restrição é ocultada; caminhos de arquivo e trechos de código dos erros do Prisma são removidos (esse texto também é gravado no banco, em `last_error`).
- Motivos de mensagens malformadas, que vêm de fora, são cortados em 60 caracteres e sem dados.
- A *stack* de um erro `500` vai **só para o log**, nunca para o cliente; ela mantém caminhos de arquivo (servem ao diagnóstico), mas também sai sem chave e sem CNPJ.
- Prova: `test/log-privacy.e2e-spec.ts` exercita **todos** os eventos, mais uma violação real de restrição do banco, e falha se qualquer dado sensível aparecer no log ou no `last_error`; as proteções foram removidas de propósito, uma a uma, para provar que o teste as pega.
- **Limite conhecido:** um valor monetário solto num texto de erro livre não tem um padrão detectável, e por isso não é redigido; a garantia é que o código nunca o interpola numa mensagem.

## O banco como trilha de auditoria

Cada tabela guarda o rastro do que aconteceu:

| Tabela | O que registra |
|---|---|
| `invoices` | estado atual, `created_at`, `approved_at` ou `rejected_at`, motivo da rejeição |
| `outbox` | a mensagem de ida: `status`, `attempts`, `last_error`, `next_attempt_at`, `published_at` |
| `queue_messages` | cada mensagem da fila: `status` (inclusive `DEAD`), `attempts`, `last_error`, `locked_until` |
| `processed_messages` | a inbox: qual mensagem foi aplicada a qual nota e quando |

## Roteiro operacional

Consultas prontas (nenhuma seleciona CNPJ, valor nem chave). Rode com `docker compose exec db psql -U nota -d nota_fiscal -c "<consulta>"`. Elas são executadas por um teste (`test/runbook.e2e-spec.ts`) contra o esquema real, então não ficam desatualizadas.

Quantas notas há em cada estado:

```sql
SELECT status, count(*) FROM invoices GROUP BY status ORDER BY status;
```

Notas paradas em análise há mais de 5 minutos, com o que aconteceu com a mensagem de ida:

```sql
SELECT i.id, i.created_at, o.status AS outbox, o.attempts, o.last_error
FROM invoices i
LEFT JOIN outbox o ON o.invoice_id = i.id
WHERE i.status = 'ANALISE' AND i.created_at < now() - interval '5 minutes'
ORDER BY i.created_at
LIMIT 50;
```

Mensagens na fila morta, com o motivo (o que nunca poderá ser processado):

```sql
SELECT id, topic, attempts, last_error, created_at
FROM queue_messages
WHERE status = 'DEAD'
ORDER BY created_at DESC
LIMIT 50;
```

Situação do outbox (acúmulo de mensagens a publicar):

```sql
SELECT status, count(*) AS total, max(attempts) AS max_attempts, min(next_attempt_at) AS next_attempt
FROM outbox
GROUP BY status;
```

Mensagens do outbox que falharam ao publicar e aguardam nova tentativa:

```sql
SELECT id, attempts, last_error, next_attempt_at
FROM outbox
WHERE status = 'PENDING' AND attempts > 0
ORDER BY next_attempt_at
LIMIT 50;
```

Mensagens da fila com a trava vencida (um consumidor que pode ter morrido; elas serão reentregues):

```sql
SELECT id, topic, attempts, locked_until
FROM queue_messages
WHERE status = 'PROCESSING' AND locked_until < now()
ORDER BY locked_until
LIMIT 50;
```

Por que as notas foram rejeitadas:

```sql
SELECT rejection_reason, count(*)
FROM invoices
WHERE status = 'REJEITADA'
GROUP BY rejection_reason
ORDER BY count(*) DESC;
```

Linha do tempo de uma nota (troque o UUID pelo `id` da nota):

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

## Saúde

`GET /health` responde `200` com o banco ativo e `503` (`database_unavailable`) sem ele; o `healthcheck` do Docker o usa e o `restart` reinicia o container se o processo cair.

## O que não há (e por quê)


- Métricas, *tracing* e painéis: fora do escopo do enunciado. Os nomes de evento acima já são contadores em potencial.
- *Access log* (uma linha por requisição) e `request-id`: a correlação entre o HTTP e o processamento assíncrono é por `invoiceId` e `messageId`.
- Uma **trilha de eventos por nota** (uma tabela `invoice_events`, só de inserção, gravada na mesma transação): hoje há o estado atual e os carimbos de data, e a última consulta acima reconstrói o essencial. A tabela daria o histórico completo (inclusive resultados duplicados e ignorados, que hoje só existem no log), ao custo de uma escrita extra por nota e de uma política de retenção; ficou como próximo passo.
- Logs numa **tabela do banco**: descartado de propósito. Eles se perderiam justamente quando o banco cai, que é quando mais fazem falta.
