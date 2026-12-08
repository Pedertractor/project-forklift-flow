import { test } from "node:test";
import assert from "node:assert/strict";

import { MachineTaskStatus } from "../generated/prisma/enums.js";
import {
  collectStageSamples,
  type StageDeliveryRow,
  type StagePickupRow,
} from "./operational-dashboard-stages.js";

const base = new Date("2026-12-08T10:00:00.000Z");
const at = (minutes: number) => new Date(base.getTime() + minutes * 60_000);
const min = (ms: number) => ms / 60_000;
const NOW = at(100);

function delivery(partial: Partial<StageDeliveryRow>): StageDeliveryRow {
  return {
    machineId: "m1",
    status: MachineTaskStatus.CREATED,
    createdAt: at(0),
    supplyAcceptedAt: at(0),
    preparedAt: null,
    transportReadyAt: null,
    assignedAt: null,
    operatorSupplyRequest: null,
    ...partial,
  };
}

function pickup(partial: Partial<StagePickupRow>): StagePickupRow {
  return {
    machineId: "m1",
    status: MachineTaskStatus.CREATED,
    createdAt: at(0),
    assignedAt: null,
    linkedSupplyRequest: null,
    ...partial,
  };
}

function collect(input: {
  deliveries?: StageDeliveryRow[];
  pickups?: StagePickupRow[];
  openSupplyRequests?: { machineId: string; createdAt: Date }[];
}) {
  return collectStageSamples(
    {
      deliveries: input.deliveries ?? [],
      pickups: input.pickups ?? [],
      openSupplyRequests: input.openSupplyRequests ?? [],
    },
    NOW,
  );
}

test("etapas: entrega completa mede montagem, liberação e aceite com as mesmas fronteiras da linha do tempo", () => {
  const s = collect({
    deliveries: [
      delivery({
        status: MachineTaskStatus.COMPLETED,
        operatorSupplyRequest: { createdAt: at(0) },
        createdAt: at(5),
        supplyAcceptedAt: at(5),
        preparedAt: at(20),
        transportReadyAt: at(30),
        assignedAt: at(42),
      }),
    ],
  });
  assert.deepEqual(s.assembly.map((x) => min(x.ms)), [20]); // aviso → pronto
  assert.deepEqual(s.awaitingRelease.map((x) => min(x.ms)), [10]); // pronto → ABASTECER
  assert.deepEqual(s.acceptDelivery.map((x) => min(x.ms)), [12]); // liberada → aceite
});

test("etapas: pallet registrado já pronto e sem aviso não entra na montagem (não vira zero)", () => {
  const s = collect({
    deliveries: [
      delivery({ preparedAt: at(0), transportReadyAt: at(0), assignedAt: at(3) }),
    ],
  });
  assert.equal(s.assembly.length, 0);
  assert.deepEqual(s.awaitingRelease.map((x) => min(x.ms)), [0]);
  assert.deepEqual(s.acceptDelivery.map((x) => min(x.ms)), [3]);
});

test("etapas: etapas em andamento contam até agora; aviso sem pallet já conta na montagem", () => {
  const s = collect({
    deliveries: [
      delivery({ createdAt: at(40), supplyAcceptedAt: at(40) }), // montando
      delivery({ preparedAt: at(70) }), // esperando a máquina liberar
      delivery({ preparedAt: at(10), transportReadyAt: at(90) }), // esperando o transporte
    ],
    openSupplyRequests: [{ machineId: "m2", createdAt: at(80) }],
  });
  assert.deepEqual(s.assembly.map((x) => min(x.ms)).sort((a, b) => a - b), [10, 20, 60, 70]);
  assert.deepEqual(s.awaitingRelease.map((x) => min(x.ms)).sort((a, b) => a - b), [30, 80]);
  assert.deepEqual(s.acceptDelivery.map((x) => min(x.ms)), [10]);
});

test("etapas: entrega concluída sem transportReadyAt (legado) é ignorada na liberação e no aceite", () => {
  const s = collect({
    deliveries: [
      delivery({ status: MachineTaskStatus.COMPLETED, preparedAt: at(10), assignedAt: at(20) }),
    ],
  });
  assert.equal(s.awaitingRelease.length, 0);
  assert.equal(s.acceptDelivery.length, 0);
});

test("etapas: retirada vinculada só fica disponível ao transporte quando a entrega do par é liberada", () => {
  const s = collect({
    pickups: [
      pickup({ createdAt: at(0), assignedAt: at(8) }), // avulsa
      pickup({
        createdAt: at(0),
        assignedAt: at(50),
        linkedSupplyRequest: { deliveryTask: { transportReadyAt: at(45) } },
      }),
      pickup({
        createdAt: at(0),
        linkedSupplyRequest: { deliveryTask: null }, // par ainda montando
      }),
    ],
  });
  assert.deepEqual(s.acceptPickup.map((x) => min(x.ms)), [8, 5]);
});
