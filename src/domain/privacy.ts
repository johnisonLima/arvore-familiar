import { stripPhotoMetadata } from './image-metadata';
import type { FamilyData, Person, Union } from './types';

const ADULT_AGE = 18;

/**
 * Menor de 18 anos na data informada. Com data parcial, vale o aniversário
 * mais tardio possível. Sem ano de nascimento não há como saber: devolve
 * `false`, e a pessoa precisa ser marcada como privada à mão.
 */
export function isMinor(person: Person, today: Date): boolean {
  const { year, month, day } = person.birth ?? {};
  if (year === undefined) return false;
  const lastMonth = month ?? 12;
  const adultOn =
    month !== undefined && day !== undefined
      ? new Date(year + ADULT_AGE, month - 1, day)
      : new Date(year + ADULT_AGE, lastMonth, 0);
  return today < adultOn;
}

/** Pessoa cujos detalhes não saem do ambiente de edição. */
export const isProtected = (person: Person, today: Date): boolean =>
  person.private === true || isMinor(person, today);

export const hasPrivatePeople = (data: FamilyData, today = new Date()): boolean =>
  Object.values(data.persons).some((person) => isProtected(person, today));

/**
 * Cópia que pode ser publicada: de quem é privado ou menor de idade restam id,
 * nome, sexo e os vínculos. Datas, local e notas das uniões dessas pessoas
 * também saem; a situação fica, porque decide a união exibida.
 */
export function redactPrivateData(data: FamilyData, today = new Date()): FamilyData {
  const persons: Record<string, Person> = {};
  for (const [id, person] of Object.entries(data.persons)) {
    persons[id] = isProtected(person, today)
      ? {
          id: person.id,
          name: person.name,
          ...(person.sex ? { sex: person.sex } : {}),
          private: true,
        }
      : { ...person };
  }

  const unions: Record<string, Union> = {};
  for (const [id, union] of Object.entries(data.unions)) {
    const hidden = union.partners.some((partnerId) => persons[partnerId]?.private);
    unions[id] = hidden
      ? {
          id: union.id,
          partners: [...union.partners],
          children: [...union.children],
          ...(union.status ? { status: union.status } : {}),
        }
      : { ...union };
  }

  return { schemaVersion: data.schemaVersion, meta: { ...data.meta }, persons, unions };
}

/** Redige, limpa as fotos e marca o documento como cópia pública. */
export function toPublicDocument(data: FamilyData, today = new Date()): FamilyData {
  const redacted = redactPrivateData(data, today);
  for (const person of Object.values(redacted.persons)) {
    if (!person.photo) continue;
    const photo = stripPhotoMetadata(person.photo);
    if (photo === null) {
      throw new Error(
        `A foto de ${person.name} (${person.id}) não pôde ser lida para remover os metadados. ` +
          'Envie-a de novo em JPEG, PNG ou WebP.',
      );
    }
    person.photo = photo;
  }
  redacted.meta.redacted = true;
  return redacted;
}
