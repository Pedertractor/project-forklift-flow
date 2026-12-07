-- «Aguardando transporte» só começa quando o pallet está preparado E a máquina
-- de destino está em ABASTECER (a partir daí o transporte pode acatar).
ALTER TABLE "DeliveryTask" ADD COLUMN IF NOT EXISTS "transportReadyAt" TIMESTAMP(3);

-- Histórico: sem registro da troca de status da máquina, usa preparedAt como
-- aproximação para entregas já aceitas/concluídas e para as abertas cuja máquina
-- já está em ABASTECER. Abertas com máquina TRABALHANDO ficam null (bloqueadas).
UPDATE "DeliveryTask" d
SET "transportReadyAt" = d."preparedAt"
FROM "Machine" m
WHERE m."id" = d."machineId"
  AND d."preparedAt" IS NOT NULL
  AND d."transportReadyAt" IS NULL
  AND (d."status" <> 'CREATED' OR m."productionStatus" = 'ABASTECER');
