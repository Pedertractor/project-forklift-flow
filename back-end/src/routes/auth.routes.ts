import type { FastifyInstance } from 'fastify'
import { getMe, postLogin, postLogout, postPassword } from '../controllers/auth-controller.js'

export async function registerAuthRoutes(fastify: FastifyInstance) {
  await fastify.register(
    async (authRouter) => {
      authRouter.get('/me', { preHandler: [fastify.authenticate] }, getMe)
      authRouter.post('/login', postLogin)
      authRouter.post('/logout', { preHandler: [fastify.authenticate] }, postLogout)
      authRouter.post(
        '/password',
        { preHandler: [fastify.authenticate] },
        postPassword,
      )
    },
    { prefix: '/auth' },
  )
}
