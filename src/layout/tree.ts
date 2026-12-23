import { getUnionsOfPerson, type FamilyGraph } from '../domain/graph';
import type { PersonId, Union, UnionId } from '../domain/types';
import {
  measureCouples,
  pickActiveUnion,
  PILL_WIDTH,
  placeCouple,
  SPOUSE_HEIGHT,
  SPOUSE_WIDTH,
  SWITCHER_HEIGHT,
} from './couple';

/**
 * Layout plano de descendência.
 *
 * Cada pessoa ocupa um bloco vertical: cartão, barras de união e, para cada
 * união, uma linha de filhos. As uniões ficam empilhadas, então segundos
 * casamentos e meios-irmãos nunca se misturam na mesma linha.
 *
 * O bloco de uma pessoa tem a largura do maior grupo de filhos (ou do cartão)
 * e a altura de todos os grupos empilhados. Os filhos são centralizados na
 * largura do bloco do genitor.
 */

const HUE_PALETTE = [34, 342, 205, 153, 262, 18, 300, 110] as const;
const ROOT_HUE = 34;

/** `person`: cônjuge na barra de união. `relationship`: cônjuge com cartão próprio. */
export type TreeViewMode = 'person' | 'relationship';

export interface TreeLayoutOptions {
  viewMode?: TreeViewMode;
  /** Modo Relacionamento: união exibida por pessoa, quando não é a padrão. */
  activeUnions?: ReadonlyMap<PersonId, UnionId>;
  /** Gerações incluindo a raiz. `undefined` mostra todas. */
  maxGenerations?: number;
  cardWidth?: number;
  cardHeight?: number;
  siblingGap?: number;
  groupGap?: number;
  rowGap?: number;
  barHeight?: number;
  /** Uniões cujos filhos estão temporariamente recolhidos na visualização. */
  collapsedUnions?: ReadonlySet<UnionId>;
}

/** Cartão de cônjuge, presente apenas no modo Relacionamento. */
export interface LayoutPartner {
  /** Identifica o cartão: a mesma pessoa pode aparecer em mais de um lugar. */
  key: string;
  personId: PersonId;
  cardX: number;
  cardY: number;
  cardWidth: number;
  cardHeight: number;
  /** A pessoa já tem outro cartão nesta árvore; este é só uma referência. */
  reference: boolean;
}

/** Qualquer cartão posicionado: pessoa da linhagem ou cônjuge. */
export interface LayoutCard {
  key: string;
  personId: PersonId;
  cardX: number;
  cardY: number;
  cardWidth: number;
  cardHeight: number;
}

export interface LayoutUnion {
  unionId: UnionId;
  partnerIds: PersonId[];
  /** Todos os filhos declarados na união, inclusive os não expandidos. */
  childIds: PersonId[];
  /** Filhos efetivamente posicionados nesta árvore. */
  children: PersonId[];
  hiddenChildCount: number;
  expanded: boolean;
  barX: number;
  barY: number;
  barWidth: number;
  barHeight: number;
  rowY: number | null;
  hue: number;
  partners: LayoutPartner[];
  /** Caminho SVG que liga a pessoa ao cônjuge; `null` no modo Pessoa. */
  link: string | null;
  dashed: boolean;
  /** União entre dois descendentes cujos filhos já estão no outro ramo. */
  repeated: boolean;
}

export interface LayoutNode {
  personId: PersonId;
  depth: number;
  hue: number;
  /** Bloco de conteúdo (cartão + grupos), não apenas o cartão. */
  x: number;
  y: number;
  width: number;
  height: number;
  cardX: number;
  cardY: number;
  cardWidth: number;
  cardHeight: number;
  unions: LayoutUnion[];
  /** Etiqueta que troca a união exibida; `null` quando não há outra. */
  switcher?: LayoutSwitcher | null;
}

export interface LayoutSwitcher {
  /** Uniões da pessoa que não estão sendo exibidas, em ordem cronológica. */
  unionIds: UnionId[];
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutEdge {
  unionId: UnionId;
  parentId: PersonId;
  childId: PersonId;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  /** Altura até onde a linha desce reta, antes de curvar até o filho. */
  trunkY?: number;
  hue: number;
  dashed: boolean;
}

export interface TreeLayout {
  rootId: PersonId;
  nodes: LayoutNode[];
  byId: ReadonlyMap<PersonId, LayoutNode>;
  edges: LayoutEdge[];
  cards: LayoutCard[];
  /** Pessoas distintas com cartão, sem contar referências repetidas. */
  peopleCount: number;
  width: number;
  height: number;
  generations: number;
  unionCount: number;
  hiddenPeopleCount: number;
}

export interface ResolvedOptions {
  viewMode: TreeViewMode;
  maxGenerations: number;
  cardWidth: number;
  cardHeight: number;
  siblingGap: number;
  groupGap: number;
  rowGap: number;
  barHeight: number;
  collapsedUnions?: ReadonlySet<UnionId>;
  activeUnions?: ReadonlyMap<PersonId, UnionId>;
}

export interface RawUnion {
  union: Union;
  partnerIds: PersonId[];
  childIds: PersonId[];
  childNodes: RawNode[];
  hiddenChildCount: number;
  expanded: boolean;
  barX: number;
  barY: number;
  rowY: number | null;
  repeated: boolean;
  /** Campos usados só pelo modo Relacionamento (ver `couple.ts`). */
  rowX: number;
  partnerBoxes: Array<{ x: number; y: number }>;
  trunkStart: number;
  link: string | null;
}

export interface RawNode {
  personId: PersonId;
  depth: number;
  hue: number;
  unions: RawUnion[];
  alternatives: Union[];
  switcher: { x: number; y: number } | null;
  width: number;
  height: number;
  x: number;
  y: number;
  cardX: number;
  cardY: number;
}

const DEFAULTS: Omit<ResolvedOptions, 'maxGenerations'> = {
  viewMode: 'person',
  cardWidth: 240,
  cardHeight: 116,
  siblingGap: 32,
  groupGap: 16,
  rowGap: 38,
  barHeight: 30,
};

const resolveOptions = (options: TreeLayoutOptions): ResolvedOptions => {
  const maxGenerations = options.maxGenerations ?? Number.POSITIVE_INFINITY;
  if (maxGenerations < 1) {
    throw new Error('maxGenerations deve ser pelo menos 1 (a própria raiz).');
  }
  return {
    ...DEFAULTS,
    ...options,
    viewMode: options.viewMode ?? DEFAULTS.viewMode,
    maxGenerations,
  };
};

const rowWidthOf = (nodes: RawNode[], siblingGap: number): number =>
  nodes.reduce((total, node, index) => total + node.width + (index > 0 ? siblingGap : 0), 0);

const unionOrder = (graph: FamilyGraph): Map<UnionId, number> => {
  const order = new Map<UnionId, number>();
  let index = 0;
  for (const unionId of graph.unions.keys()) {
    order.set(unionId, index);
    index += 1;
  }
  return order;
};

const byStartThenDocumentOrder =
  (order: Map<UnionId, number>) =>
  (a: Union, b: Union): number => {
    const aYear = a.start?.year ?? Number.POSITIVE_INFINITY;
    const bYear = b.start?.year ?? Number.POSITIVE_INFINITY;
    if (aYear !== bYear) return aYear - bYear;
    return (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
  };

const buildRawTree = (
  graph: FamilyGraph,
  rootId: PersonId,
  options: ResolvedOptions,
): { root: RawNode; hiddenPeopleCount: number; inactiveUnions: Union[] } => {
  const order = unionOrder(graph);
  const compareUnions = byStartThenDocumentOrder(order);
  const depthLimit = options.maxGenerations - 1;
  const visited = new Set<PersonId>([rootId]);
  const displayedUnions = new Set<UnionId>();
  const inactive = new Map<UnionId, Union>();
  let branchHueIndex = 0;
  let hiddenPeopleCount = 0;

  const build = (personId: PersonId, depth: number, hue: number): RawNode => {
    const node: RawNode = {
      personId,
      depth,
      hue,
      unions: [],
      alternatives: [],
      switcher: null,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      cardX: 0,
      cardY: 0,
    };

    let unions = getUnionsOfPerson(graph, personId).slice().sort(compareUnions);
    if (options.viewMode === 'relationship') {
      const active = pickActiveUnion(unions, options.activeUnions?.get(personId));
      node.alternatives = unions.filter((union) => union !== active);
      for (const union of node.alternatives) inactive.set(union.id, union);
      unions = active ? [active] : [];
    }

    for (const union of unions) {
      // Uma união entre dois descendentes apareceria dos dois lados. Mostramos
      // apenas a primeira ocorrência para não posicionar o mesmo ramo duas vezes.
      // No modo Relacionamento o casal ainda aparece junto, mas sem os filhos.
      const repeated = displayedUnions.has(union.id);
      if (repeated && options.viewMode === 'person') continue;
      displayedUnions.add(union.id);

      const raw: RawUnion = {
        union,
        partnerIds: union.partners.filter((partnerId) => partnerId !== personId),
        childIds: [...union.children],
        childNodes: [],
        hiddenChildCount: 0,
        expanded: !repeated && depth < depthLimit && !options.collapsedUnions?.has(union.id),
        barX: 0,
        barY: 0,
        rowY: null,
        repeated,
        rowX: 0,
        partnerBoxes: [],
        trunkStart: 0,
        link: null,
      };

      if (raw.expanded) {
        for (const childId of union.children) {
          if (visited.has(childId)) {
            raw.hiddenChildCount += 1;
            hiddenPeopleCount += 1;
            continue;
          }
          visited.add(childId);
          const childHue =
            depth === 0
              ? HUE_PALETTE[branchHueIndex++ % HUE_PALETTE.length] ?? ROOT_HUE
              : hue;
          raw.childNodes.push(build(childId, depth + 1, childHue));
        }
      } else if (!repeated) {
        raw.hiddenChildCount = union.children.length;
        hiddenPeopleCount += union.children.length;
      }

      node.unions.push(raw);
    }

    return node;
  };

  const root = build(rootId, 0, ROOT_HUE);
  // Uma união inativa aqui pode estar ativa no ramo do outro parceiro.
  const inactiveUnions = [...inactive.values()].filter((union) => !displayedUnions.has(union.id));
  return { root, hiddenPeopleCount, inactiveUnions };
};

const measure = (node: RawNode, options: ResolvedOptions): void => {
  for (const union of node.unions) {
    for (const child of union.childNodes) measure(child, options);
  }

  let width = options.cardWidth;

  for (const union of node.unions) {
    if (union.childNodes.length === 0) continue;
    width = Math.max(width, rowWidthOf(union.childNodes, options.siblingGap));
  }

  node.width = width;

  let y = options.cardHeight;
  for (const union of node.unions) {
    const barTop = y + options.groupGap;
    let bottom = barTop + options.barHeight;
    if (union.childNodes.length > 0) {
      const rowTop = bottom + options.rowGap;
      const rowHeight = Math.max(...union.childNodes.map((child) => child.height));
      bottom = rowTop + rowHeight;
    }
    y = bottom;
  }
  node.height = y;
};

const place = (node: RawNode, x: number, y: number, options: ResolvedOptions): void => {
  node.x = x;
  node.y = y;
  node.cardX = x + (node.width - options.cardWidth) / 2;
  node.cardY = y;

  let cursor = y + options.cardHeight;

  for (const union of node.unions) {
    union.barX = node.cardX;
    union.barY = cursor + options.groupGap;
    let bottom = union.barY + options.barHeight;

    if (union.childNodes.length > 0) {
      const width = rowWidthOf(union.childNodes, options.siblingGap);
      const rowX = x + (node.width - width) / 2;
      const rowY = bottom + options.rowGap;
      union.rowY = rowY;

      let childX = rowX;
      for (const child of union.childNodes) {
        place(child, childX, rowY, options);
        childX += child.width + options.siblingGap;
      }

      bottom = rowY + Math.max(...union.childNodes.map((child) => child.height));
    }

    cursor = bottom;
  }
};

const isDashed = (union: Union): boolean =>
  union.status === 'divorced' || union.status === 'separated';

const flatten = (
  root: RawNode,
  options: ResolvedOptions,
): Pick<TreeLayout, 'nodes' | 'byId' | 'edges' | 'cards' | 'peopleCount' | 'generations' | 'unionCount'> => {
  const nodes: LayoutNode[] = [];
  const byId = new Map<PersonId, LayoutNode>();
  const edges: LayoutEdge[] = [];
  let generations = 0;
  let unionCount = 0;
  const couple = options.viewMode === 'relationship';
  const barWidth = couple ? PILL_WIDTH : options.cardWidth;

  const visit = (raw: RawNode): void => {
    generations = Math.max(generations, raw.depth + 1);
    unionCount += raw.unions.filter((union) => !union.repeated).length;

    const unions: LayoutUnion[] = raw.unions.map((union) => ({
      unionId: union.union.id,
      partnerIds: union.partnerIds,
      childIds: union.childIds,
      children: union.childNodes.map((child) => child.personId),
      hiddenChildCount: union.hiddenChildCount,
      expanded: union.expanded,
      barX: union.barX,
      barY: union.barY,
      barWidth,
      barHeight: options.barHeight,
      rowY: union.rowY,
      hue: raw.hue,
      partners: union.partnerBoxes.flatMap((box, index) => {
        const personId = union.partnerIds[index];
        if (personId === undefined) return [];
        return {
          key: `${raw.personId}|${union.union.id}|${personId}`,
          personId,
          cardX: box.x,
          cardY: box.y,
          cardWidth: SPOUSE_WIDTH,
          cardHeight: SPOUSE_HEIGHT,
          reference: false,
        };
      }),
      link: union.link,
      dashed: isDashed(union.union),
      repeated: union.repeated,
    }));

    const node: LayoutNode = {
      personId: raw.personId,
      depth: raw.depth,
      hue: raw.hue,
      x: raw.x,
      y: raw.y,
      width: raw.width,
      height: raw.height,
      cardX: raw.cardX,
      cardY: raw.cardY,
      cardWidth: options.cardWidth,
      cardHeight: options.cardHeight,
      unions,
      switcher: raw.switcher
        ? {
            unionIds: raw.alternatives.map((union) => union.id),
            ...raw.switcher,
            width: SPOUSE_WIDTH,
            height: SWITCHER_HEIGHT,
          }
        : null,
    };

    nodes.push(node);
    byId.set(node.personId, node);

    for (const union of raw.unions) {
      for (const child of union.childNodes) {
        edges.push({
          unionId: union.union.id,
          parentId: raw.personId,
          childId: child.personId,
          // No modo Relacionamento a linha desce no eixo do cartão da pessoa.
          fromX: couple ? raw.cardX + options.cardWidth / 2 : union.barX + barWidth / 2,
          fromY: couple ? union.trunkStart : union.barY + options.barHeight,
          toX: child.cardX + options.cardWidth / 2,
          toY: child.cardY,
          ...(couple ? { trunkY: child.cardY - 44 } : {}),
          hue: raw.hue,
          dashed: isDashed(union.union),
        });
        visit(child);
      }
    }
  };

  visit(root);

  const { cardWidth, cardHeight } = options;
  const cards: LayoutCard[] = [];
  const shown = new Set<PersonId>(byId.keys());
  for (const node of nodes) {
    cards.push({
      key: node.personId,
      personId: node.personId,
      cardX: node.cardX,
      cardY: node.cardY,
      cardWidth,
      cardHeight,
    });
    for (const union of node.unions) {
      for (const partner of union.partners) {
        partner.reference = shown.has(partner.personId);
        shown.add(partner.personId);
        const { reference: _reference, ...card } = partner;
        cards.push(card);
      }
    }
  }

  return { nodes, byId, edges, cards, peopleCount: shown.size, generations, unionCount };
};

export function buildTreeLayout(
  graph: FamilyGraph,
  rootId: PersonId,
  options: TreeLayoutOptions = {},
): TreeLayout {
  if (!graph.persons.has(rootId)) {
    throw new Error(`Pessoa raiz não encontrada: ${rootId}`);
  }

  const resolved = resolveOptions(options);
  const { root, hiddenPeopleCount, inactiveUnions } = buildRawTree(graph, rootId, resolved);

  if (resolved.viewMode === 'relationship') {
    measureCouples(root, resolved);
    placeCouple(root, 0, 0, resolved);
  } else {
    measure(root, resolved);
    place(root, 0, 0, resolved);
  }

  const flat = flatten(root, resolved);
  const shown = new Set(flat.cards.map((card) => card.personId));
  const inactivePeople = new Set(
    inactiveUnions
      .flatMap((union) => [...union.partners, ...union.children])
      .filter((personId) => !shown.has(personId)),
  );

  return {
    rootId,
    ...flat,
    width: root.width,
    height: root.height,
    hiddenPeopleCount: hiddenPeopleCount + inactivePeople.size,
  };
}
