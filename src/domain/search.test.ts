import { describe, expect, it } from 'vitest';
import fixture from '../../fixtures/family.fixture.json';
import { loadFamilyData } from '../data/load';
import { buildFamilyGraph } from './graph';
import { findDescentPath } from './path';
import { searchPeople } from './search';
import type { FamilyData, Person } from './types';

const people = (...list: Array<Omit<Person, 'id'>>) => {
  const persons = Object.fromEntries(
    list.map((person, index) => [`p${index}`, { ...person, id: `p${index}` }]),
  );
  const data: FamilyData = {
    schemaVersion: 1,
    meta: { title: 'T', rootPersonId: 'p0' },
    persons,
    unions: {},
  };
  return buildFamilyGraph(data);
};
const names = (graph: ReturnType<typeof people>, query: string): string[] =>
  searchPeople(graph, query).map((person) => person.name);

describe('searchPeople', () => {
  const graph = people(
    { name: 'Maria José Lima' },
    { name: 'José Nílton', aliases: ['Zé'] },
    { name: 'Ana Thaís' },
    { name: 'Tomazé Prado' },
  );

  it('ignora acentos, caixa, espaços e ordem das palavras', () => {
    expect(names(graph, '  THAIS ')).toEqual(['Ana Thaís']);
    expect(names(graph, 'lima maria')).toEqual(['Maria José Lima']);
  });

  it('ordena começo do nome, começo de palavra e trecho', () => {
    expect(names(graph, 'jose')).toEqual(['José Nílton', 'Maria José Lima']);
    expect(names(graph, 'ze')).toEqual(['José Nílton', 'Tomazé Prado']);
  });

  it('não devolve nada para busca vazia, só pontuação ou sem correspondência', () => {
    for (const query of ['', '   ', '?!', 'xyz']) expect(names(graph, query)).toEqual([]);
  });

  it('respeita o limite', () => {
    const many = people(...Array.from({ length: 20 }, (_, i) => ({ name: `Ana ${i}` })));
    expect(searchPeople(many, 'ana')).toHaveLength(8);
  });
});

describe('findDescentPath', () => {
  const graph = buildFamilyGraph(loadFamilyData(fixture));

  it('encontra descendentes de uma união anterior e cônjuges', () => {
    expect(findDescentPath(graph, 'p-augusto', 'p-gabriel')).toEqual([
      { personId: 'p-augusto', unionId: 'u-augusto-lucia' },
      { personId: 'p-carlos', unionId: 'u-carlos-renata' },
    ]);
    expect(findDescentPath(graph, 'p-augusto', 'p-sofia')?.at(-1)).toEqual({
      personId: 'p-gabriel',
      unionId: 'u-gabriel-sofia',
    });
  });

  it('distingue a própria raiz de quem está fora da árvore', () => {
    expect(findDescentPath(graph, 'p-augusto', 'p-augusto')).toEqual([]);
    expect(findDescentPath(graph, 'p-augusto', 'p-joana')).toBeNull();
  });
});
