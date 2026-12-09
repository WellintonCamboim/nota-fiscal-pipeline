-- CreateEnum
CREATE TYPE "invoice_status" AS ENUM ('ANALISE', 'APROVADA', 'REJEITADA');

-- CreateEnum
CREATE TYPE "outbox_status" AS ENUM ('PENDING', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "queue_status" AS ENUM ('PENDING', 'PROCESSING', 'DONE', 'DEAD');

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "access_key" CHAR(44) NOT NULL,
    "status" "invoice_status" NOT NULL DEFAULT 'ANALISE',
    "cnpj" CHAR(14),
    "amount" DECIMAL(15,2),
    "issue_date" TIMESTAMPTZ(6),
    "cancelled" BOOLEAN,
    "rejection_reason" TEXT,
    "approved_at" TIMESTAMPTZ(6),
    "rejected_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "invoice_id" UUID NOT NULL,
    "topic" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "outbox_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(6),

    CONSTRAINT "outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "queue_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "topic" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "queue_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "queue_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_messages" (
    "message_id" UUID NOT NULL,
    "topic" TEXT NOT NULL,
    "invoice_id" UUID NOT NULL,
    "processed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_messages_pkey" PRIMARY KEY ("message_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "invoices_access_key_key" ON "invoices"("access_key");

-- CreateIndex
CREATE INDEX "outbox_status_next_attempt_at_idx" ON "outbox"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "outbox_invoice_id_idx" ON "outbox"("invoice_id");

-- CreateIndex
CREATE INDEX "queue_messages_topic_status_available_at_idx" ON "queue_messages"("topic", "status", "available_at");

-- CreateIndex
CREATE INDEX "processed_messages_invoice_id_idx" ON "processed_messages"("invoice_id");

-- AddForeignKey
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processed_messages" ADD CONSTRAINT "processed_messages_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Regras que o Prisma não expressa no schema. O banco é a última linha de defesa.

-- A chave de acesso tem sempre 44 dígitos (o DV é validado na borda, em código).
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_access_key_format"
  CHECK ("access_key" ~ '^[0-9]{44}$');

ALTER TABLE "invoices" ADD CONSTRAINT "invoices_cnpj_format"
  CHECK ("cnpj" IS NULL OR "cnpj" ~ '^[0-9]{14}$');

ALTER TABLE "invoices" ADD CONSTRAINT "invoices_amount_positive"
  CHECK ("amount" IS NULL OR "amount" > 0);

-- Coerência entre o estado e os demais campos (R1, R2 e R3):
--   ANALISE   : nada decidido, sem datas de decisão e sem motivo.
--   APROVADA  : exige approved_at, cnpj, amount, issue_date e cancelled = false.
--   REJEITADA : exige rejected_at e o motivo.
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_status_consistent" CHECK (
  CASE "status"
    WHEN 'ANALISE' THEN
      "approved_at" IS NULL AND "rejected_at" IS NULL AND "rejection_reason" IS NULL
    WHEN 'APROVADA' THEN
      "approved_at" IS NOT NULL AND "rejected_at" IS NULL AND "rejection_reason" IS NULL
      AND "cnpj" IS NOT NULL AND "amount" IS NOT NULL
      AND "issue_date" IS NOT NULL AND "cancelled" = false
    WHEN 'REJEITADA' THEN
      "rejected_at" IS NOT NULL AND "approved_at" IS NULL AND "rejection_reason" IS NOT NULL
  END
);

ALTER TABLE "outbox" ADD CONSTRAINT "outbox_attempts_non_negative"
  CHECK ("attempts" >= 0);

ALTER TABLE "queue_messages" ADD CONSTRAINT "queue_messages_attempts_non_negative"
  CHECK ("attempts" >= 0);
