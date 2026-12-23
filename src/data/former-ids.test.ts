import { describe, expect, it } from 'vitest';
import legacyJson from '../../fixtures/legacy-family.json';
import type { FamilyData } from '../domain/types';
import { validateFamilyData } from '../domain/validate';
import { resolvePersonId, upgradeFormerIds } from './former-ids';
import { loadFamilyData } from './load';

const legacy = loadFamilyData(legacyJson);

/** Documento com ids antigos, mas já com os nomes reais. */
const old = (): FamilyData => ({
  schemaVersion: 1,
  meta: { title: 'T', rootPersonId: 'p-julia-teixeira' },
  persons: {
    'p-julia-teixeira': { id: 'p-julia-teixeira', name: 'Terezinha' },
    'p-joaquim': { id: 'p-joaquim', name: 'Joaquim' },
    'p-rafael-costa': { id: 'p-rafael-costa', name: 'Joelson', bio: 'fica' },
  },
  unions: {
    'u-julia-teixeira-daniel-costa': {
      id: 'u-julia-teixeira-daniel-costa',
      partners: ['p-julia-teixeira', 'p-joaquim'],
      children: ['p-rafael-costa'],
      status: 'married',
    },
  },
});

describe('upgradeFormerIds', () => {
  it('troca pessoas, uniões, vínculos e raiz sem mudar o resto', () => {
    const source = old();
    const result = upgradeFormerIds(source);
    expect(source).toEqual(old());
    expect(validateFamilyData(result).ok).toBe(true);
    expect(result.meta.rootPersonId).toBe('p-terezinha-almeida-santos');
    expect(result.persons['p-joelson-almeida-lima']).toEqual({
      id: 'p-joelson-almeida-lima', name: 'Joelson', bio: 'fica',
    });
    const unionId = 'u-terezinha-almeida-santos-joaquim-dos-santos-lima';
    expect(result.unions).toEqual({
      [unionId]: {
        id: unionId,
        partners: ['p-terezinha-almeida-santos', 'p-joaquim'],
        children: ['p-joelson-almeida-lima'],
        status: 'married',
      },
    });
    expect(upgradeFormerIds(result)).toBe(result);
  });

  it('não toca na família de exemplo, cujos nomes combinam com os ids', () => {
    expect(upgradeFormerIds(legacy)).toBe(legacy);
  });
});

describe('resolvePersonId', () => {
  it('aceita ids atuais e antigos e recusa os que não existem', () => {
    const data = upgradeFormerIds(old());
    expect(resolvePersonId(data, 'p-joelson-almeida-lima')).toBe('p-joelson-almeida-lima');
    expect(resolvePersonId(data, 'p-rafael-costa')).toBe('p-joelson-almeida-lima');
    for (const id of ['p-sofia-costa', 'nada', 'constructor', '', null]) {
      expect(resolvePersonId(data, id)).toBeNull();
    }
  });
});
