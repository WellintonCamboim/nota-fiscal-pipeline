#!/usr/bin/env bash
# Teste de fumaça do docker compose: com a stack no ar, cria uma nota de cada cenário
# do provedor simulado e confere os desfechos, só pelo HTTP (usa curl e node).
#
# Uso:   docker compose up --build -d --wait && npm run smoke
# Porta: API_HOST_PORT (padrão 3000). Espera máxima por decisão: SMOKE_TIMEOUT (padrão 30 s).
set -uo pipefail

API="http://localhost:${API_HOST_PORT:-3000}"
TIMEOUT="${SMOKE_TIMEOUT:-30}"
failures=0

ok()   { printf '  ok      %s\n' "$1"; }
fail() { printf '  FALHOU  %s\n' "$1"; failures=$((failures + 1)); }

# Lê um campo de um JSON da entrada padrão. Ex.: echo "$json" | field status
field() {
  node -e "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); const v=j[process.argv[1]]; process.stdout.write(v==null?'':String(v))" "$1"
}

post() {
  curl -s -X POST "$API/invoices" -H 'content-type: application/json' -d "{\"accessKey\":\"$1\"}"
}

# Espera a nota sair de ANALISE (até TIMEOUT segundos) e imprime o corpo final.
wait_decided() {
  local id=$1 i=0 body status
  while [ "$i" -lt "$TIMEOUT" ]; do
    body=$(curl -s "$API/invoices/$id")
    status=$(printf '%s' "$body" | field status)
    if [ "$status" != "ANALISE" ]; then printf '%s' "$body"; return; fi
    sleep 1
    i=$((i + 1))
  done
  printf '%s' "$body"
}

# check <nome> <chave> <status esperado> <trecho esperado do motivo ou vazio>
check() {
  local name=$1 key=$2 want_status=$3 want_reason=$4 created id body status reason
  created=$(post "$key")
  id=$(printf '%s' "$created" | field id)
  if [ -z "$id" ]; then fail "$name: o POST não devolveu uma nota ($created)"; return; fi
  if [ "$want_status" = "ANALISE" ]; then
    sleep 4 # dá tempo ao provedor simulado, que aqui não responde
    body=$(curl -s "$API/invoices/$id")
  else
    body=$(wait_decided "$id")
  fi
  status=$(printf '%s' "$body" | field status)
  reason=$(printf '%s' "$body" | field rejectionReason)
  if [ "$status" != "$want_status" ]; then
    fail "$name: esperava $want_status e veio '$status'"
  elif [ -n "$want_reason" ] && [[ "$reason" != *"$want_reason"* ]]; then
    fail "$name: motivo esperado '$want_reason' e veio '$reason'"
  else
    ok "$name -> $status${reason:+ ($reason)}"
  fi
}

echo "Teste de fumaça em $API"

# 1. A API está de pé? (espera até TIMEOUT)
i=0
until [ "$(curl -s -o /dev/null -w '%{http_code}' "$API/health")" = "200" ]; do
  i=$((i + 1))
  if [ "$i" -ge "$TIMEOUT" ]; then fail "GET /health não respondeu 200 em ${TIMEOUT}s"; echo; echo "$failures falha(s)"; exit 1; fi
  sleep 1
done
ok "GET /health -> 200"

# 2. Os cinco cenários do provedor simulado (o último dígito do código da chave escolhe o cenário).
check "aprovada"   35241112345678000195550010000001011000000017 APROVADA  ""
check "duplicada"  35241112345678000195550010000001061000000064 APROVADA  ""
check "cancelada"  35241112345678000195550010000001071000000070 REJEITADA "Nota cancelada"
check "incompleta" 35241112345678000195550010000001081000000085 REJEITADA "campo 'cnpj' ausente"
check "silenciosa" 35241112345678000195550010000001091000000090 ANALISE   ""

# 3. Idempotência do POST: a mesma chave devolve 200 e a mesma nota.
first=$(post 35241112345678000195550010000001011000000017 | field id)
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/invoices" -H 'content-type: application/json' \
  -d '{"accessKey":"35241112345678000195550010000001011000000017"}')
again=$(post 35241112345678000195550010000001011000000017 | field id)
if [ "$code" = "200" ] && [ -n "$first" ] && [ "$first" = "$again" ]; then ok "POST repetido -> 200, mesma nota"; else fail "POST repetido: código $code, ids '$first' e '$again'"; fi

# 4. Entradas inválidas.
bad=$(curl -s -X POST "$API/invoices" -H 'content-type: application/json' -d '{"accessKey":"35241112345678000195550010000001011000000018"}')
if [ "$(printf '%s' "$bad" | field code)" = "access_key_invalid_check_digit" ]; then ok "DV errado -> 400 access_key_invalid_check_digit"; else fail "DV errado: $bad"; fi
code=$(curl -s -o /dev/null -w '%{http_code}' "$API/invoices/00000000-0000-4000-8000-000000000000")
if [ "$code" = "404" ]; then ok "nota inexistente -> 404"; else fail "nota inexistente: código $code"; fi

# 5. Segurança da borda HTTP, pelo main.ts real (os testes e2e usam configureApp; só aqui se
#    prova que o main.ts o chama).
headers=$(curl -s -D - -o /dev/null "$API/health" | tr -d '\r' | tr 'A-Z' 'a-z')
if printf '%s' "$headers" | grep -q '^x-powered-by:'; then fail "a resposta revela o framework (X-Powered-By)"; else ok "sem X-Powered-By"; fi
if printf '%s' "$headers" | grep -q '^x-content-type-options: nosniff'; then ok "X-Content-Type-Options: nosniff"; else fail "falta X-Content-Type-Options: nosniff"; fi
if printf '%s' "$headers" | grep -q '^cache-control: no-store'; then ok "Cache-Control: no-store"; else fail "falta Cache-Control: no-store"; fi
code=$(curl -s "$API/rota-que-nao-existe" | field code)
if [ "$code" = "not_found" ]; then ok "erro de framework no contrato único (not_found)"; else fail "404 de rota: code '$code'"; fi
code=$(curl -s "$API/invoices/abc" | field code)
if [ "$code" = "invalid_invoice_id" ]; then ok "id inválido -> invalid_invoice_id"; else fail "id inválido: code '$code'"; fi
big=$(printf '{"accessKey":"%s"}' "$(head -c 11000 /dev/zero | tr '\0' 1)")
resp=$(curl -s -w '\n%{http_code}' -X POST "$API/invoices" -H 'content-type: application/json' -d "$big")
if [ "$(printf '%s' "$resp" | tail -1)" = "413" ] && [ "$(printf '%s' "$resp" | head -1 | field code)" = "payload_too_large" ]; then ok "corpo de 11 KB -> 413 payload_too_large"; else fail "corpo grande: $(printf '%s' "$resp" | tail -1)"; fi

# 6. Documentação interativa (o compose liga DOCS_ENABLED=true).
code=$(curl -s -o /dev/null -w '%{http_code}' "$API/docs")
if [ "$code" = "200" ]; then ok "GET /docs (Swagger UI) -> 200"; else fail "GET /docs: código $code"; fi
paths=$(curl -s "$API/docs/openapi.json" | node -e "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); process.stdout.write(Object.keys(j.paths).sort().join(','))" 2>/dev/null)
if [ "$paths" = "/health,/invoices,/invoices/{id}" ]; then ok "GET /docs/openapi.json documenta /health, /invoices e /invoices/{id}"; else fail "especificação servida: caminhos '$paths'"; fi

echo
if [ "$failures" -eq 0 ]; then echo "Tudo certo."; else echo "$failures falha(s)."; exit 1; fi
