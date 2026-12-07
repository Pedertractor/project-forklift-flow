import { useEffect } from 'react';

/** Intervalo entre os toques enquanto o alerta está ativo. */
const ALERT_REPEAT_MS = 4_000;

/**
 * Toca `src` repetidamente enquanto `active` for verdadeiro.
 * Se o navegador bloquear o autoplay (sem interação prévia), tenta de novo
 * no primeiro toque/clique/tecla do usuário.
 */
export function useLoopingAlertSound(src: string, active: boolean): void {
  useEffect(() => {
    if (!active || typeof Audio === 'undefined') {
      return;
    }

    const audio = new Audio(src);
    audio.preload = 'auto';
    let stopped = false;
    let waitingGesture = false;

    const onGesture = () => {
      waitingGesture = false;
      removeGestureListeners();
      play();
    };
    const removeGestureListeners = () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
    };

    function play() {
      if (stopped) return;
      audio.currentTime = 0;
      void audio.play().catch(() => {
        if (stopped || waitingGesture) return;
        waitingGesture = true;
        window.addEventListener('pointerdown', onGesture, { once: true });
        window.addEventListener('keydown', onGesture, { once: true });
      });
    }

    play();
    const timer = window.setInterval(play, ALERT_REPEAT_MS);

    return () => {
      stopped = true;
      window.clearInterval(timer);
      removeGestureListeners();
      audio.pause();
      audio.src = '';
    };
  }, [src, active]);
}
