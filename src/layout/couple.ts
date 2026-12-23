import type { Union } from '../domain/types';
import type { RawNode, RawUnion, ResolvedOptions } from './tree';

/**
 * Posicionamento do modo Relacionamento: cônjuge em degrau.
 *
 *   [Pessoa]            ← só irmãos dividem esta linha
 *     └♥ [Cônjuge]      ← cartão menor, um degrau abaixo
 *        ⇄ outra união  ← troca a união exibida
 *         │
 *       filhos
 *
 * Só uma união por pessoa é desenhada; `pickActiveUnion` decide qual. A linha
 * dos filhos desce no eixo do cartão da pessoa, e os filhos de uma mesma
 * geração começam todos na mesma altura.
 *
 * `measureCouples` calcula deslocamentos relativos ao bloco de cada pessoa e
 * `placeCouple` soma a posição absoluta.
 */

export const PILL_WIDTH = 58;
export const SPOUSE_WIDTH = 204;
export const SPOUSE_HEIGHT = 80;
const SPOUSE_INDENT = PILL_WIDTH + 8;
const STEP_GAP = 16;
/** Espaço entre parceiros de uma mesma união com mais de dois parceiros. */
const PARTNER_GAP = 8;
const SWITCHER_GAP = 8;
export const SWITCHER_HEIGHT = 28;
const ROW_GAP = 60;

const ENDED = new Set(['divorced', 'separated', 'widowed']);

const isEnded = (union: Union): boolean =>
  union.end !== undefined || (union.status !== undefined && ENDED.has(union.status));

/**
 * União exibida por padrão: a mais recente ainda em curso; sem nenhuma, a
 * última encerrada; por fim, filhos sem outro genitor informado.
 * `unions` deve estar em ordem cronológica.
 */
export function pickActiveUnion(
  unions: readonly Union[],
  chosenId: string | undefined,
): Union | undefined {
  const chosen = unions.find((union) => union.id === chosenId);
  if (chosen) return chosen;
  const paired = unions.filter((union) => union.partners.length > 1);
  const current = paired.filter((union) => !isEnded(union));
  return current[current.length - 1] ?? paired[paired.length - 1] ?? unions[unions.length - 1];
}

/** Posiciona cônjuge, ♥ e etiqueta; devolve a altura ocupada até ali. */
const stackCouple = (node: RawNode, options: ResolvedOptions): number => {
  const { cardWidth, cardHeight, barHeight } = options;
  const [union] = node.unions;
  if (!union) return cardHeight;

  let bottom: number;
  if (union.partnerIds.length > 0) {
    const top = cardHeight + STEP_GAP;
    union.partnerBoxes = union.partnerIds.map((_, index) => ({
      x: SPOUSE_INDENT,
      y: top + index * (SPOUSE_HEIGHT + PARTNER_GAP),
    }));
    union.barX = 0;
    union.barY = top + (SPOUSE_HEIGHT - barHeight) / 2;
    bottom =
      top + union.partnerIds.length * (SPOUSE_HEIGHT + PARTNER_GAP) - PARTNER_GAP;
  } else {
    union.barX = (cardWidth - PILL_WIDTH) / 2;
    union.barY = cardHeight + STEP_GAP;
    bottom = union.barY + barHeight;
  }
  union.trunkStart = bottom;

  if (node.alternatives.length > 0) {
    node.switcher = {
      x: union.partnerIds.length > 0 ? SPOUSE_INDENT : (cardWidth - SPOUSE_WIDTH) / 2,
      y: bottom + SWITCHER_GAP,
    };
    bottom += SWITCHER_GAP + SWITCHER_HEIGHT;
  }
  return bottom;
};

const childrenOf = (node: RawNode): RawNode[] => node.unions[0]?.childNodes ?? [];

export function measureCouples(root: RawNode, options: ResolvedOptions): void {
  const { cardWidth, siblingGap } = options;
  const heights = new Map<RawNode, number>();
  const rowOffsets: number[] = [];

  const stack = (node: RawNode): void => {
    const height = stackCouple(node, options);
    heights.set(node, height);
    const children = childrenOf(node);
    if (children.length > 0) {
      rowOffsets[node.depth] = Math.max(rowOffsets[node.depth] ?? 0, height + ROW_GAP);
    }
    children.forEach(stack);
  };

  const measure = (node: RawNode): void => {
    const children = childrenOf(node);
    children.forEach(measure);
    const [union] = node.unions;

    // Coordenadas com o cartão da pessoa começando em x = 0.
    let minX = 0;
    let maxX = Math.max(
      cardWidth,
      union && union.partnerIds.length > 0 ? SPOUSE_INDENT + SPOUSE_WIDTH : 0,
    );
    node.height = heights.get(node) ?? options.cardHeight;

    const first = children[0];
    const last = children[children.length - 1];
    if (union && first && last) {
      const width =
        children.reduce((total, child) => total + child.width, 0) +
        siblingGap * (children.length - 1);
      // Centraliza pelos cartões dos filhos, não pelos blocos: o degrau do
      // cônjuge e os netos não puxam a linha para o lado.
      const firstCard = first.cardX;
      const lastCard = width - last.width + last.cardX;
      union.rowX = -(firstCard + lastCard) / 2;
      union.rowY = rowOffsets[node.depth] ?? node.height + ROW_GAP;
      minX = Math.min(minX, union.rowX);
      maxX = Math.max(maxX, union.rowX + width);
      node.height = union.rowY + Math.max(...children.map((child) => child.height));
    }

    node.cardX = -minX;
    node.width = maxX - minX;
  };

  stack(root);
  measure(root);
}

const linkPath = (node: RawNode, union: RawUnion, options: ResolvedOptions): string => {
  const pillCenter = union.barX + PILL_WIDTH / 2;
  const drop = `M ${pillCenter} ${node.cardY + options.cardHeight} L ${pillCenter} ${union.barY}`;
  const joins = union.partnerBoxes.map((box, index) => {
    const middle = box.y + SPOUSE_HEIGHT / 2;
    return index === 0
      ? ` M ${union.barX + PILL_WIDTH} ${middle} L ${box.x} ${middle}`
      : ` M ${pillCenter} ${union.barY + options.barHeight} L ${pillCenter} ${middle} L ${box.x} ${middle}`;
  });
  return drop + joins.join('');
};

/** Converte os deslocamentos de `measureCouples` em posições do mundo. */
export function placeCouple(node: RawNode, x: number, y: number, options: ResolvedOptions): void {
  node.x = x;
  node.y = y;
  const originX = x + node.cardX;
  node.cardX = originX;
  node.cardY = y;
  if (node.switcher) {
    node.switcher = { x: node.switcher.x + originX, y: node.switcher.y + y };
  }

  const [union] = node.unions;
  if (!union) return;
  union.barX += originX;
  union.barY += y;
  union.trunkStart += y;
  union.partnerBoxes = union.partnerBoxes.map((box) => ({ x: box.x + originX, y: box.y + y }));
  union.link = linkPath(node, union, options);

  if (union.rowY === null) return;
  union.rowY += y;
  let childX = union.rowX + originX;
  for (const child of union.childNodes) {
    placeCouple(child, childX, union.rowY, options);
    childX += child.width + options.siblingGap;
  }
}
