import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/brand-button';
import { EmptyStateMessage } from '@/components/empty-state-message/empty-state-message';
import AccordionLoader from '@/components/accordionLoader/accordion-loader';
import { ENV } from '@/constants/env';
import { cn } from '@/lib/utils';
import { typeMachineImageSrc } from '@/pages/TypeMachinesPage/useTypeMachinesPage';
import { MachineMetaText } from '@/components/machines/MachineMetaText';
import type { MachineListItem, MachineProductionStatus } from '@/types/machine.types';
import {
  ArrowDownAZ,
  ArrowLeftIcon,
  ArrowUpDown,
  ChevronDown,
  Clock,
  Factory,
  Package,
  Road,
  UserRound,
} from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type {
  MachineSortKey,
  SupplyMachineStatusPageViewModel,
} from './useSupplyMachineStatusPage';

const SORT_OPTIONS: { key: MachineSortKey; label: string; icon: typeof Factory }[] = [
  { key: 'NAME', label: 'Nome (A-Z)', icon: ArrowDownAZ },
  { key: 'NEEDS_SUPPLY', label: 'Abastecer primeiro', icon: Package },
  { key: 'WORKING', label: 'Trabalhando primeiro', icon: Factory },
  { key: 'STREET', label: 'Rua', icon: Road },
  { key: 'OPERATOR', label: 'Operador', icon: UserRound },
  { key: 'RECENT', label: 'Mais recentes', icon: Clock },
];

const statusButtonBase =
  'inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-xl border-2 px-3 text-xs font-semibold uppercase tracking-wide transition-all sm:text-sm';

function statusButtonClass(
  active: boolean,
  variant: MachineProductionStatus,
): string {
  if (!active) {
    return cn(
      statusButtonBase,
      'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50',
    );
  }
  if (variant === 'TRABALHANDO') {
    return cn(
      statusButtonBase,
      'border-emerald-600 bg-emerald-50 text-emerald-800 ring-2 ring-emerald-600/20',
    );
  }
  return cn(
    statusButtonBase,
    'border-amber-500 bg-amber-50 text-amber-900 ring-2 ring-amber-500/20',
  );
}

function MachineStatusButton({
  label,
  icon: Icon,
  status,
  active,
  disabled,
  onClick,
}: {
  label: string;
  icon: typeof Factory;
  status: MachineProductionStatus;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      className={statusButtonClass(active, status)}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {label}
    </Button>
  );
}

function MachineStatusCard({
  machine,
  disabled,
  onSetStatus,
}: {
  machine: MachineListItem;
  disabled: boolean;
  onSetStatus: (status: MachineProductionStatus) => void;
}) {
  return (
    <li className="min-w-0">
      <Card className="flex h-full flex-col gap-4 border border-zinc-200 p-4 shadow-sm">
        <div className="flex items-start gap-3">
          {machine.typeMachine.urlImage?.trim() ? (
            <img
              src={typeMachineImageSrc(machine.typeMachine.urlImage)}
              alt=""
              className="size-14 shrink-0 rounded-xl border border-zinc-200 object-cover"
              loading="lazy"
            />
          ) : (
            <div
              className="flex size-14 shrink-0 items-center justify-center rounded-xl border border-dashed border-zinc-200 bg-zinc-50 text-xs text-zinc-400"
              aria-hidden
            >
              —
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="m-0 text-base font-bold text-zinc-900">
              {machine.name}
            </p>
            <p className="mt-1 text-sm font-medium text-zinc-600">
              Setor: {machine.sector?.typeSector ?? 'Sem setor'}
            </p>
            {machine.machineStreet ? (
              <p
                className="mt-1 inline-flex max-w-full items-center gap-1.5 text-sm font-semibold"
                style={{ color: machine.machineStreet.machineStreetColor }}
              >
                <Road
                  className="size-4 shrink-0"
                  strokeWidth={2.5}
                  aria-hidden
                />
                <span className="truncate">{machine.machineStreet.name}</span>
              </p>
            ) : (
              <p className="mt-1 text-sm text-zinc-400">Sem rua vinculada</p>
            )}
            <MachineMetaText
              assetNumber={machine.assetNumber}
              pillar={machine.pillar}
              className="mt-1"
            />
            {machine.user ? (
              <p className="mt-2 text-xs text-zinc-500">
                Operador:{' '}
                <span className="font-medium text-zinc-700">
                  {machine.user.name}
                </span>
              </p>
            ) : (
              <p className="mt-2 text-xs text-zinc-400">Sem operador vinculado</p>
            )}
          </div>
        </div>

        <div className="mt-auto flex gap-2">
          <MachineStatusButton
            label="Trabalhando"
            icon={Factory}
            status="TRABALHANDO"
            active={machine.productionStatus === 'TRABALHANDO'}
            disabled={disabled}
            onClick={() => onSetStatus('TRABALHANDO')}
          />
          <MachineStatusButton
            label="Abastecer"
            icon={Package}
            status="ABASTECER"
            active={machine.productionStatus === 'ABASTECER'}
            disabled={disabled}
            onClick={() => onSetStatus('ABASTECER')}
          />
        </div>
      </Card>
    </li>
  );
}

export function SupplyMachineStatusPageView(
  vm: SupplyMachineStatusPageViewModel,
) {
  const {
    apiReady,
    token,
    hasSector,
    machinesQuery,
    machines,
    machinesEmpty,
    setMachineStatus,
    sortKey,
    setSortKey,
  } = vm;

  const navigate = useNavigate();
  const [sortOpen, setSortOpen] = useState(false);

  return (
    <main className="px-4 py-8 max-[800px]:px-3 max-[800px]:py-5">
      <div className="mx-auto w-full max-w-5xl">
        <header className="mb-6 flex flex-col gap-4 border-b border-zinc-200 pb-6 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h1 className="m-0 text-xl font-bold tracking-tight text-zinc-900 sm:text-2xl">
              Status das máquinas de dobra
            </h1>
            <p className="mt-1.5 text-sm text-zinc-600">
              Defina se cada máquina está em produção ou liberada para
              abastecimento
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            className="h-10 w-full gap-2 px-3 text-xs sm:h-9 sm:w-auto"
            onClick={() => navigate('/abastecimento/solicitacoes')}
          >
            <ArrowLeftIcon className="size-4 shrink-0" />
            <span className="sm:hidden">Voltar</span>
            <span className="hidden sm:inline">Voltar para reposição</span>
          </Button>
        </header>

        {!ENV.API_URL ? (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Defina <code className="font-mono">VITE_BASE_URL_API</code> e faça login.
          </p>
        ) : !token ? (
          <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Faça login com a API ativa.
          </p>
        ) : null}

        {!hasSector ? (
          <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            Seu usuário não tem <strong>setor</strong> vinculado. Solicite ao
            administrador o ajuste do cadastro.
          </p>
        ) : null}

        {machinesEmpty ? (
          <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            Não há máquinas cadastradas. Cadastre máquinas em «Máquinas de
            produção» ou verifique o filtro de setor.
          </p>
        ) : null}

        {machinesQuery.isError ? (
          <p className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {machinesQuery.error instanceof Error
              ? machinesQuery.error.message
              : 'Erro ao carregar máquinas.'}
          </p>
        ) : null}

        {!apiReady || !hasSector ? (
          <Card className="mt-6 border border-zinc-200 px-4 py-10 text-center text-sm text-zinc-500 shadow-sm">
            —
          </Card>
        ) : machinesQuery.isLoading ? (
          <Card className="mt-6 flex items-center justify-center border border-zinc-200 px-4 py-10 shadow-sm">
            <AccordionLoader />
          </Card>
        ) : machines.length === 0 ? (
          <Card className="mt-6 border border-zinc-200 px-4 py-10 text-center text-sm text-zinc-500 shadow-sm">
            <EmptyStateMessage title="Nenhuma máquina no setor." />
          </Card>
        ) : (
          <>
          <section
            className="mt-4 rounded-xl border border-zinc-200 bg-white px-2.5 py-2 shadow-sm"
            aria-label="Ordenar máquinas"
          >
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 text-left"
              aria-expanded={sortOpen}
              onClick={() => setSortOpen((open) => !open)}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
                <ArrowUpDown className="size-3.5 shrink-0" aria-hidden />
                Ordenar por
                <span className="truncate normal-case tracking-normal text-zinc-900">
                  · {SORT_OPTIONS.find((o) => o.key === sortKey)?.label}
                </span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-2 text-[11px] text-zinc-500">
                {machines.length} máquina{machines.length === 1 ? '' : 's'}
                <ChevronDown
                  className={cn(
                    'size-4 transition-transform',
                    sortOpen && 'rotate-180',
                  )}
                  aria-hidden
                />
              </span>
            </button>
            {sortOpen ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {SORT_OPTIONS.map(({ key, label, icon: Icon }) => {
                const active = sortKey === key;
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
                    onClick={() => setSortKey(key)}
                  >
                    <Icon className="size-3.5 shrink-0" aria-hidden />
                    {label}
                  </Button>
                );
              })}
            </div>
            ) : null}
          </section>
          <ul
            className="mt-3 m-0 grid list-none gap-4 p-0 sm:grid-cols-2"
            aria-label="Máquinas do setor"
          >
            {machines.map((machine) => (
              <MachineStatusCard
                key={machine.id}
                machine={machine}
                disabled={!apiReady || machinesEmpty}
                onSetStatus={(status) => setMachineStatus(machine, status)}
              />
            ))}
          </ul>
          </>
        )}
      </div>
    </main>
  );
}
