import { useState } from 'react';
import { ArrowUpDown, ChevronDown, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/brand-button';
import { cn } from '@/lib/utils';

export interface SortOption<K extends string> {
  key: K;
  label: string;
  icon: LucideIcon;
}

/**
 * Caixa «Ordenar por» recolhível (começa fechada): mostra a ordenação atual e
 * o total; aberta, lista os botões com ícone. Padrão das telas do abastecimento.
 */
export function CollapsibleSortBox<K extends string>({
  options,
  value,
  onChange,
  countLabel,
  ariaLabel,
  className,
}: {
  options: SortOption<K>[];
  value: K;
  onChange: (key: K) => void;
  /** Ex.: «12 máquinas». */
  countLabel: string;
  ariaLabel: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <section
      className={cn(
        'rounded-xl border border-zinc-200 bg-white px-2.5 py-2 shadow-sm',
        className,
      )}
      aria-label={ariaLabel}
    >
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 text-left"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
          <ArrowUpDown className="size-3.5 shrink-0" aria-hidden />
          Ordenar por
          <span className="truncate normal-case tracking-normal text-zinc-900">
            · {options.find((option) => option.key === value)?.label}
          </span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-2 text-[11px] text-zinc-500">
          {countLabel}
          <ChevronDown
            className={cn('size-4 transition-transform', open && 'rotate-180')}
            aria-hidden
          />
        </span>
      </button>
      {open ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {options.map(({ key, label, icon: Icon }) => {
            const active = value === key;
            return (
              <Button
                key={key}
                type="button"
                variant="outline"
                aria-pressed={active}
                title={label}
                className={cn(
                  'h-7 gap-1 rounded-lg border px-2 text-[11px] font-semibold transition-all',
                  active
                    ? 'border-zinc-900 bg-zinc-900 text-white hover:bg-zinc-800 hover:text-white'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-zinc-300 hover:bg-white',
                )}
                onClick={() => onChange(key)}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                {label}
              </Button>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
