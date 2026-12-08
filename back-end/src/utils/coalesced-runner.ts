type RunnerState = { running: Promise<void>; queued: Promise<void> | null };

/**
 * Agrupa execuções concorrentes da mesma tarefa (por chave).
 *
 * - Sem execução em andamento: roda agora.
 * - Com execução em andamento: quem chega espera UMA próxima execução,
 *   compartilhada por todos que chegaram enquanto a atual rodava, e que só
 *   começa depois dela. Assim cada chamador recebe uma execução iniciada depois
 *   do seu próprio pedido (nunca um resultado anterior a ele), e N chamadas
 *   simultâneas viram no máximo 2 execuções.
 */
export function createCoalescedRunner() {
  const states = new Map<string, RunnerState>();

  function start(key: string, run: () => Promise<void>): Promise<void> {
    const running: Promise<void> = run().finally(() => {
      const state = states.get(key);
      if (state?.running === running && state.queued === null) {
        states.delete(key);
      }
    });
    states.set(key, { running, queued: null });
    return running;
  }

  return function runCoalesced(
    key: string,
    run: () => Promise<void>,
  ): Promise<void> {
    const state = states.get(key);
    if (!state) {
      return start(key, run);
    }
    if (!state.queued) {
      state.queued = state.running
        .catch(() => undefined)
        .then(() => start(key, run));
    }
    return state.queued;
  };
}
