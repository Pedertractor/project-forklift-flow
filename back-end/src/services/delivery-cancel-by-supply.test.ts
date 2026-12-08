import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))

function cancelBlock(): string {
  const src = readFileSync(join(here, 'delivery-task.service.ts'), 'utf8')
  return src.slice(
    src.indexOf('export async function cancelDeliveryTaskBySupply'),
    src.indexOf('export async function getDeliveryTaskById'),
  )
}

test('cancel pelo abastecimento: so antes do aceite do transporte, com a condicao no proprio UPDATE', () => {
  const block = cancelBlock()
  assert.match(block, /tx\.deliveryTask\.updateMany\(\{\s*where: \{\s*id: taskId,\s*status: MachineTaskStatus\.CREATED,\s*assignedOperatorId: null,/)
  assert.match(block, /DeliveryTaskCannotBeCanceledBySupplyError/)
})

test('cancel pelo abastecimento: cancela o pedido do operador e solta a retirada amarrada', () => {
  const block = cancelBlock()
  assert.match(block, /status: OperatorMachineSupplyRequestStatus\.CANCELLED/)
  assert.match(block, /data: \{ linkedSupplyRequestId: null \}/)
  assert.match(block, /MovimentPalletTripSuggestionStatus\.EXPIRED/)
})

test('cancel pelo abastecimento: avisa operador da maquina, transporte e abastecimento', () => {
  const block = cancelBlock()
  assert.match(block, /operatorMovimentPalletWsNotifyDeliveryTaskChange/)
  assert.match(block, /operatorMovimentPalletWsNotifyPickupTaskChange/)
  assert.match(block, /operatorMovimentPalletWsBroadcastOperatorSupplyRequestCanceled/)
  assert.match(block, /operatorMovimentPalletWsBroadcastTripSuggestionsUpdated/)
})

test('rota de cancelamento exige papel de escrita do abastecimento', () => {
  const src = readFileSync(join(here, '../routes/delivery-task.routes.ts'), 'utf8')
  const block = src.slice(src.indexOf("'/:taskId/cancel'"))
  assert.match(block, /requireMachineReplenishmentRequestRoles\(\)/)
  assert.match(block, /postCancelDeliveryTaskBySupply/)
})
