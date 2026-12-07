import type { CSSProperties } from 'react';
import {
  formatReplenishmentMovementCubeDisplay,
  isPrismaCubeCode,
} from '@/constants/operator-machine-replenishment';
import { CubeValueSvg } from '@/components/operator-moviment/cube-value-svg';
import { cn } from '@/lib/utils';

/**
 * Exibição padrão do prisma/pallet: cubo ilustrado com o código na frente.
 * Quando o valor não é um código (ex.: «A definir (abastecimento)»), mostra texto.
 */
export function PrismaCube({
  value,
  className,
  style,
  textClassName,
}: {
  value: string;
  className?: string;
  style?: CSSProperties;
  textClassName?: string;
}) {
  const display = formatReplenishmentMovementCubeDisplay(value).trim();
  if (!isPrismaCubeCode(display)) {
    return (
      <span className={cn('text-sm font-medium text-zinc-600', textClassName)}>
        {display}
      </span>
    );
  }
  return <CubeValueSvg value={display} className={className} style={style} />;
}
