import type { FamilyData, Person, PersonId, Union, UnionId } from '../domain/types';
import { slugifyId } from '../editor/ids';

/**
 * IDs herdados da família de exemplo, trocados em 2026-12-22 pelos nomes reais.
 * A lista mantém válidos os links, as preferências e os JSONs antigos.
 */
export const FORMER_PERSON_IDS: ReadonlyMap<PersonId, PersonId> = new Map([
  ['p-antonio-albuquerque', 'p-ana-ferreira-salgado'],
  ['p-dora-albuquerque', 'p-adelina-salgado-santos'],
  ['p-helena-lima', 'p-joao-ferreira-dos-santos'],
  ['p-johnisn-alemida-lima', 'p-johnison-almeida-lima'],
  ['p-julia-teixeira', 'p-terezinha-almeida-santos'],
  ['p-junior', 'p-julio'],
  ['p-manuel-rodrigues', 'p-manoel-rodrigues'],
  ['p-marcio-teixeira', 'p-aguinelo-cesar-almeida'],
  ['p-pedro-costa', 'p-maria-eudes-almeida-lima'],
  ['p-rafael-costa', 'p-joelson-almeida-lima'],
  ['p-sofia-costa', 'p-eudiene-almeida-lima'],
]);

export const FORMER_UNION_IDS: ReadonlyMap<UnionId, UnionId> = new Map([
  ['u-antonio-albuquerque-helena-lima', 'u-ana-ferreira-salgado-joao-ferreira-dos-santos'],
  ['u-dora-albuquerque-marcio-teixeira', 'u-adelina-salgado-santos-aguinelo-cesar-almeida'],
  ['u-eliete-manuel-rodrigues', 'u-eliete-manoel-rodrigues'],
  ['u-flaviane-junior', 'u-flaviane-julio'],
  ['u-julia-teixeira-daniel-costa', 'u-terezinha-almeida-santos-joaquim-dos-santos-lima'],
]);

/** Id existente no documento para um id atual ou antigo; `null` se não houver. */
export function resolvePersonId(data: FamilyData, id: string | null | undefined): PersonId | null {
  if (!id) return null;
  if (Object.hasOwn(data.persons, id)) return id;
  const renamed = FORMER_PERSON_IDS.get(id);
  return renamed !== undefined && Object.hasOwn(data.persons, renamed) ? renamed : null;
}

/** "p-rafael-costa" descreve "Rafael Costa", mas não "Joelson Almeida Lima". */
const describes = (id: PersonId, person: Person): boolean => {
  const firstWord = id.split('-')[1] ?? '';
  return slugifyId(person.name).split('-').includes(firstWord);
};

/**
 * Atualiza um documento gravado ou exportado antes da troca. Quem ainda tem o
 * nome que o id antigo descreve não é da família real e fica como está.
 * Devolve o mesmo objeto quando não há nada a trocar.
 */
export function upgradeFormerIds(data: FamilyData): FamilyData {
  const renames = new Map<PersonId, PersonId>();
  for (const [oldId, newId] of FORMER_PERSON_IDS) {
    const person = Object.hasOwn(data.persons, oldId) ? data.persons[oldId] : undefined;
    if (person && !Object.hasOwn(data.persons, newId) && !describes(oldId, person)) {
      renames.set(oldId, newId);
    }
  }
  if (renames.size === 0) return data;

  const rename = (id: PersonId): PersonId => renames.get(id) ?? id;
  const persons: Record<PersonId, Person> = {};
  for (const person of Object.values(data.persons)) {
    const id = rename(person.id);
    persons[id] = { ...person, id };
  }

  const unions: Record<UnionId, Union> = {};
  for (const union of Object.values(data.unions)) {
    const newId = FORMER_UNION_IDS.get(union.id);
    const renamed = union.partners.some((partnerId) => renames.has(partnerId));
    const id =
      newId !== undefined && renamed && !Object.hasOwn(data.unions, newId) ? newId : union.id;
    unions[id] = {
      ...union,
      id,
      partners: union.partners.map(rename),
      children: union.children.map(rename),
    };
  }

  return {
    ...data,
    meta: { ...data.meta, rootPersonId: rename(data.meta.rootPersonId) },
    persons,
    unions,
  };
}
