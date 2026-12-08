import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

/** Duração da saída (ver `.activity-card-exit` em `styles/globals.css`) + folga. */
const EXIT_FALLBACK_MS = 520;

type PresenceEntry<T> = { key: string; item: T; leaving: boolean };

/**
 * Junta a lista nova com a anterior: itens que sumiram continuam na posição em
 * que estavam, marcados como `leaving`, até a animação de saída terminar.
 */
function mergeEntries<T>(
  previous: PresenceEntry<T>[],
  items: T[],
  getKey: (item: T) => string,
): PresenceEntry<T>[] {
  const result: PresenceEntry<T>[] = items.map((item) => ({
    key: getKey(item),
    item,
    leaving: false,
  }));
  const present = new Set(result.map((entry) => entry.key));

  previous.forEach((entry, index) => {
    if (present.has(entry.key)) return;
    // Logo depois do vizinho anterior que ainda está na lista.
    let insertAt = 0;
    for (let j = index - 1; j >= 0; j -= 1) {
      const neighbourKey = previous[j]!.key;
      const position = result.findIndex((r) => r.key === neighbourKey);
      if (position >= 0) {
        insertAt = position + 1;
        break;
      }
    }
    result.splice(insertAt, 0, { ...entry, leaving: true });
  });

  return result;
}

function PresenceItem({
  leaving,
  onExited,
  children,
}: {
  leaving: boolean;
  onExited: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  // Recolhe também o `gap` do container (flex/grid), para os vizinhos subirem
  // sem salto no fim da animação.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!leaving || !el?.parentElement) return;
    const gap = getComputedStyle(el.parentElement).rowGap;
    el.style.setProperty(
      '--presence-gap',
      gap && gap !== 'normal' ? gap : '0px',
    );
  }, [leaving]);

  const onExitedRef = useRef(onExited);
  useLayoutEffect(() => {
    onExitedRef.current = onExited;
  });

  // Garantia caso a animação não rode (ex.: aba em segundo plano).
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => onExitedRef.current(), EXIT_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  return (
    <div
      ref={ref}
      // Fora da saída é `display: contents`: não altera o layout dos cards.
      className={leaving ? 'activity-card-exit' : 'contents'}
      aria-hidden={leaving || undefined}
      onAnimationEnd={(event) => {
        if (
          leaving &&
          event.target === event.currentTarget &&
          event.animationName === 'activity-card-exit'
        ) {
          onExitedRef.current();
        }
      }}
    >
      {children}
    </div>
  );
}

/**
 * Lista com animação de saída: o item removido continua visível enquanto some
 * (fade + leve redução, depois a altura recolhe). A entrada fica a cargo do
 * próprio card (`animate-activity-card-enter`). Chaves estáveis (id da tarefa)
 * fazem um refetch não animar nada.
 */
export function PresenceList<T>({
  items,
  getKey,
  renderItem,
  container,
  empty = null,
}: {
  items: T[];
  getKey: (item: T) => string;
  renderItem: (item: T, state: { leaving: boolean }) => ReactNode;
  /** Envolve os itens (só renderizado enquanto houver algum, inclusive saindo). */
  container?: (children: ReactNode) => ReactNode;
  /** Exibido quando não há itens nem saídas em andamento. */
  empty?: ReactNode;
}) {
  const [entries, setEntries] = useState<PresenceEntry<T>[]>(() =>
    mergeEntries([], items, getKey),
  );
  const [previousItems, setPreviousItems] = useState(items);

  // Estado derivado das props (padrão recomendado pelo React): ajusta durante
  // a renderização, sem um ciclo extra de efeito.
  if (items !== previousItems) {
    setPreviousItems(items);
    setEntries((current) => mergeEntries(current, items, getKey));
  }

  const remove = useCallback((key: string) => {
    setEntries((current) =>
      current.filter((entry) => !(entry.key === key && entry.leaving)),
    );
  }, []);

  if (entries.length === 0) {
    return <>{empty}</>;
  }

  const list = entries.map((entry) => (
    <PresenceItem
      key={entry.key}
      leaving={entry.leaving}
      onExited={() => remove(entry.key)}
    >
      {renderItem(entry.item, { leaving: entry.leaving })}
    </PresenceItem>
  ));

  return <>{container ? container(list) : list}</>;
}
