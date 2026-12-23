import { describe, expect, it } from 'vitest';
import fixture from '../../fixtures/family.fixture.json';
import { loadFamilyData } from '../data/load';
import { buildFamilyGraph } from '../domain/graph';
import type { FamilyData, Union } from '../domain/types';
import { buildTreeLayout, type TreeLayout, type TreeLayoutOptions } from './tree';

type UnionInput = Pick<Union, 'partners' | 'children'> & Partial<Union>;

/** Monta um documento mínimo; as pessoas são criadas a partir das uniões. */
const family = (rootPersonId: string, unions: UnionInput[]): FamilyData => {
  const ids = new Set([rootPersonId, ...unions.flatMap((u) => [...u.partners, ...u.children])]);
  return {
    schemaVersion: 1,
    meta: { title: 'Teste', rootPersonId },
    persons: Object.fromEntries([...ids].map((id) => [id, { id, name: id }])),
    unions: Object.fromEntries(
      unions.map((union, index) => {
        const id = union.id ?? `u${index}`;
        return [id, { ...union, id }];
      }),
    ),
  };
};

const layoutOf = (data: FamilyData, options: TreeLayoutOptions = {}): TreeLayout =>
  buildTreeLayout(buildFamilyGraph(data), data.meta.rootPersonId, {
    viewMode: 'relationship',
    ...options,
  });

const cardX = (layout: TreeLayout, personId: string): number => {
  const card = layout.cards.find((item) => item.personId === personId);
  if (!card) throw new Error(`sem cartão: ${personId}`);
  return card.cardX;
};

/** Cartões, corações e etiquetas não se sobrepõem, ficam nos limites e têm chave única. */
const expectSound = (layout: TreeLayout): void => {
  const boxes = [
    ...layout.cards.map((c) => ({ x: c.cardX, y: c.cardY, w: c.cardWidth, h: c.cardHeight })),
    ...layout.nodes.flatMap((node) =>
      node.unions.map((u) => ({ x: u.barX, y: u.barY, w: u.barWidth, h: u.barHeight })),
    ),
    ...layout.nodes.flatMap(({ switcher: s }) =>
      s ? [{ x: s.x, y: s.y, w: s.width, h: s.height }] : [],
    ),
  ];
  const e = 0.001;
  boxes.forEach((a, i) => {
    expect(Number.isFinite(a.x) && Number.isFinite(a.y)).toBe(true);
    expect(a.x).toBeGreaterThanOrEqual(-e);
    expect(a.y).toBeGreaterThanOrEqual(-e);
    expect(a.x + a.w).toBeLessThanOrEqual(layout.width + e);
    expect(a.y + a.h).toBeLessThanOrEqual(layout.height + e);
    for (const b of boxes.slice(i + 1)) {
      const hit =
        a.x < b.x + b.w - e && a.x + a.w > b.x + e && a.y < b.y + b.h - e && a.y + a.h > b.y + e;
      expect(hit).toBe(false);
    }
  });
  expect(new Set(layout.cards.map((card) => card.key)).size).toBe(layout.cards.length);
};

describe('modo Relacionamento', () => {
  it('não altera o modo Pessoa', () => {
    const graph = buildFamilyGraph(loadFamilyData(fixture));
    const layout = buildTreeLayout(graph, 'p-augusto');
    expect(layout.cards).toHaveLength(layout.nodes.length);
    expect(layout.nodes.flatMap((n) => n.unions).every((u) => u.partners.length === 0)).toBe(true);
  });

  it('põe o cônjuge um degrau abaixo e alinha o filho único com a pessoa', () => {
    const layout = layoutOf(family('a', [{ partners: ['a', 'b'], children: ['c'] }]));
    const a = layout.byId.get('a');
    const partner = a?.unions[0]?.partners[0];
    expect(partner?.cardY).toBeGreaterThanOrEqual((a?.cardY ?? 0) + (a?.cardHeight ?? 0));
    expect(partner?.cardX).toBeGreaterThan(a?.cardX ?? 0);
    expect(cardX(layout, 'c')).toBeCloseTo(cardX(layout, 'a'));
    expect(a?.switcher).toBeNull();
    expectSound(layout);
  });

  it('deixa só irmãos na mesma linha e alinha os primos', () => {
    const layout = layoutOf(
      family('raiz', [
        { partners: ['raiz', 'r2'], children: ['x', 'y', 'z'] },
        { partners: ['x', 'x2'], children: ['c1'] },
        { partners: ['y', 'ex'], children: [], status: 'divorced' },
        { partners: ['y', 'y2'], children: ['c2'] },
      ]),
    );
    const row = (y: number | undefined): string[] =>
      layout.cards.filter((card) => card.cardY === y).map((card) => card.personId).sort();
    expect(row(layout.byId.get('x')?.cardY)).toEqual(['x', 'y', 'z']);
    // y tem etiqueta e x não; ainda assim os filhos ficam na mesma altura.
    expect(row(layout.byId.get('c1')?.cardY)).toEqual(['c1', 'c2']);
    expectSound(layout);
  });

  it('abre na união atual, sem depender da ordem, e troca quando pedido', () => {
    const unions: UnionInput[] = [
      { id: 'atual', partners: ['a', 'b'], children: ['c2'], status: 'married' },
      { id: 'antiga', partners: ['ex', 'a'], children: ['c1'], status: 'divorced' },
    ];
    for (const list of [unions, [...unions].reverse()]) {
      const data = family('a', list);
      const initial = layoutOf(data);
      expect(initial.cards.map((card) => card.personId)).toEqual(['a', 'b', 'c2']);
      expect(initial.byId.get('a')?.switcher?.unionIds).toEqual(['antiga']);
      expect(initial.hiddenPeopleCount).toBe(2);
      expect(initial.unionCount).toBe(1);
      expectSound(initial);

      const swapped = layoutOf(data, { activeUnions: new Map([['a', 'antiga']]) });
      expect(swapped.cards.map((card) => card.personId)).toEqual(['a', 'ex', 'c1']);
      expect(swapped.byId.get('a')?.switcher?.unionIds).toEqual(['atual']);
      expectSound(swapped);
    }
  });

  it('volta ao padrão se a união escolhida deixou de existir', () => {
    const data = family('a', [{ id: 'u', partners: ['a', 'b'], children: [] }]);
    const layout = layoutOf(data, { activeUnions: new Map([['a', 'removida']]) });
    expect(layout.cards.map((card) => card.personId)).toEqual(['a', 'b']);
  });

  it('com várias uniões encerradas, abre na última e lista as demais', () => {
    const layout = layoutOf(
      family('a', [
        { id: 'u3', partners: ['a', 'e3'], children: [], start: { year: 1990 }, status: 'widowed' },
        { id: 'u1', partners: ['a', 'e1'], children: ['c1'], start: { year: 1970 }, status: 'divorced' },
        { id: 'u2', partners: ['a', 'e2'], children: [], start: { year: 1980 }, end: { year: 1985 } },
      ]),
    );
    expect(layout.byId.get('a')?.unions.map((union) => union.unionId)).toEqual(['u3']);
    expect(layout.byId.get('a')?.switcher?.unionIds).toEqual(['u1', 'u2']);
    expectSound(layout);
  });

  it('trata filhos sem outro genitor como mais uma opção da etiqueta', () => {
    const data = family('a', [
      { id: 'casal', partners: ['a', 'b'], children: ['c2'] },
      { id: 'solo', partners: ['a'], children: ['c1'] },
    ]);
    expect(layoutOf(data).byId.get('a')?.switcher?.unionIds).toEqual(['solo']);
    const solo = layoutOf(data, { activeUnions: new Map([['a', 'solo']]) });
    expect(solo.cards.map((card) => card.personId)).toEqual(['a', 'c1']);
    expectSound(solo);
  });

  it('não conta como oculta a união que aparece no ramo do outro parceiro', () => {
    const data = family('raiz', [
      { partners: ['raiz', 'r2'], children: ['x', 'y'] },
      { id: 'primos', partners: ['x', 'y'], children: ['bebe'], status: 'divorced' },
      { id: 'nova', partners: ['x', 'x2'], children: [], status: 'married' },
    ]);
    const layout = layoutOf(data);
    expect(layout.byId.get('x')?.unions[0]?.unionId).toBe('nova');
    expect(layout.byId.get('y')?.unions[0]?.children).toEqual(['bebe']);
    expect(layout.hiddenPeopleCount).toBe(0);
    expectSound(layout);
  });

  it('mostra casal de primos nos dois ramos sem duplicar os filhos', () => {
    const layout = layoutOf(
      family('raiz', [
        { partners: ['raiz', 'r2'], children: ['x', 'y'] },
        { partners: ['x', 'x2'], children: ['primo1'] },
        { partners: ['y', 'y2'], children: ['primo2'] },
        { id: 'primos', partners: ['primo1', 'primo2'], children: ['bebe'] },
      ]),
    );
    expect(layout.cards.filter((card) => card.personId === 'bebe')).toHaveLength(1);
    const primo1 = layout.byId.get('primo1')?.unions[0];
    const primo2 = layout.byId.get('primo2')?.unions[0];
    expect(primo1?.repeated).toBe(false);
    expect(primo2?.repeated).toBe(true);
    expect(primo1?.partners[0]?.reference).toBe(true);
    expect(primo2?.partners[0]?.reference).toBe(true);
    expect(layout.unionCount).toBe(4);
    expect(layout.peopleCount).toBe(9);
    expect(layout.hiddenPeopleCount).toBe(0);
    expectSound(layout);
  });

  it('aceita casar de novo com a mesma pessoa', () => {
    const layout = layoutOf(
      family('a', [
        { id: 'u1', partners: ['a', 'b'], children: ['c'], status: 'divorced' },
        { id: 'u2', partners: ['a', 'b'], children: ['d'], status: 'married' },
      ]),
    );
    expect(layout.cards.map((card) => card.personId)).toEqual(['a', 'b', 'd']);
    expect(layout.hiddenPeopleCount).toBe(1);
    expectSound(layout);
  });

  it('mantém o casal ao recolher filhos ou limitar gerações', () => {
    const data = family('a', [{ id: 'u', partners: ['a', 'b'], children: ['c'] }]);
    for (const options of [{ collapsedUnions: new Set(['u']) }, { maxGenerations: 1 }]) {
      const layout = layoutOf(data, options);
      expect(layout.cards.map((card) => card.personId)).toEqual(['a', 'b']);
      expect(layout.hiddenPeopleCount).toBe(1);
      expectSound(layout);
    }
  });

  it('não sobrepõe nada na fixture nem em famílias aleatórias', () => {
    expectSound(layoutOf(loadFamilyData(fixture)));

    let state = 7;
    const random = (max: number): number => {
      state = (state * 48271) % 2147483647;
      return state % max;
    };
    const statuses = ['married', 'divorced', 'widowed', undefined] as const;
    for (let round = 0; round < 60; round += 1) {
      const unions: UnionInput[] = [];
      let level = ['raiz'];
      let next = 0;
      for (let depth = 0; depth < 4; depth += 1) {
        const children: string[] = [];
        for (const person of level) {
          const total = random(4);
          for (let index = 0; index < total && next < 90; index += 1) {
            const partners = [person];
            const kind = random(8);
            const cousin = level[random(level.length)];
            if (kind === 1 && cousin && cousin !== person) partners.push(cousin);
            else if (kind > 0) partners.push(`p${next++}`);
            const kids = Array.from({ length: random(3) }, () => `p${next++}`);
            children.push(...kids);
            unions.push({ partners, children: kids, status: statuses[random(4)] });
          }
        }
        level = children;
      }
      const data = family('raiz', unions);
      expectSound(layoutOf(data));
      // Troca aleatória: cada pessoa mostra uma das uniões que tem.
      const activeUnions = new Map(
        Object.values(data.unions).flatMap((union) =>
          union.partners.filter(() => random(2) === 0).map((id) => [id, union.id] as const),
        ),
      );
      expectSound(layoutOf(data, { activeUnions }));
    }
  });
});
