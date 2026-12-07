import type { FastifyInstance } from 'fastify'
import { RoleUser } from '../generated/prisma/enums.js'
import {
  getOperatorCurrentTrajectoryHandler,
  getOperationalDashboardByOperatorHandler,
  getOperationalDashboardSnapshotHandler,
  getOperationalTvMonitorHandler,
} from '../controllers/operational-dashboard-controller.js'
import { requireRoles } from '../middleware/require-roles.js'

const dashboardRoles = [RoleUser.ADMIN, RoleUser.LEADER] as const
/** Trajeto atual (somente leitura): o abastecedor acompanha o fluxo do transporte do setor. */
const trajectoryRoles = [...dashboardRoles, RoleUser.SUPPLY_OPERATOR] as const

export async function registerOperationalDashboardRoutes(fastify: FastifyInstance) {
  await fastify.register(
    async (router) => {
      router.get(
        '/snapshot',
        {
          preHandler: [fastify.authenticate, requireRoles(...dashboardRoles)],
        },
        getOperationalDashboardSnapshotHandler,
      )
      router.get(
        '/by-operator',
        {
          preHandler: [fastify.authenticate, requireRoles(...dashboardRoles)],
        },
        getOperationalDashboardByOperatorHandler,
      )
      router.get(
        '/tv-monitor',
        {
          preHandler: [fastify.authenticate, requireRoles(...dashboardRoles)],
        },
        getOperationalTvMonitorHandler,
      )
      router.get(
        '/operators/:operatorId/current-trajectory',
        {
          preHandler: [fastify.authenticate, requireRoles(...trajectoryRoles)],
        },
        getOperatorCurrentTrajectoryHandler,
      )
    },
    { prefix: '/operational-dashboard' },
  )
}
