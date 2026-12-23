import type { FamilyGraph } from './graph';
import type { Person } from './types';

/** Minúsculas, sem acentos nem pontuação: "Thaís D'Ávila" → "thais d avila". */
export const normalizeText = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const startsWords = (text: string, terms: readonly string[]): boolean => {
  const words = text.split(' ');
  return terms.every((term) => words.some((word) => word.startsWith(term)));
};

/** Quanto menor, melhor; `null` quando a pessoa não corresponde à busca. */
const score = (person: Person, query: string, terms: readonly string[]): number | null => {
  const name = normalizeText(person.name);
  const aliases = (person.aliases ?? []).map(normalizeText);
  const everything = [name, ...aliases].join(' ');

  if (name.startsWith(query)) return 0;
  if (aliases.some((alias) => alias.startsWith(query))) return 1;
  if (startsWords(name, terms)) return 2;
  if (startsWords(everything, terms)) return 3;
  if (terms.every((term) => everything.includes(term))) return 4;
  return null;
};

/** Busca por nome e apelido, ignorando acentos, maiúsculas e a ordem das palavras. */
export function searchPeople(graph: FamilyGraph, input: string, limit = 8): Person[] {
  const query = normalizeText(input);
  if (!query) return [];
  const terms = query.split(' ');

  return [...graph.persons.values()]
    .flatMap((person) => {
      const rank = score(person, query, terms);
      return rank === null ? [] : [{ person, rank }];
    })
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.person.name.localeCompare(b.person.name, 'pt-BR') ||
        a.person.id.localeCompare(b.person.id),
    )
    .slice(0, limit)
    .map(({ person }) => person);
}
