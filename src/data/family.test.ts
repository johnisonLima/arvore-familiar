import { describe, expect, it } from 'vitest';
import { publicFamilyJson } from '../../scripts/public-data-plugin';
import { validateFamilyData } from '../domain/validate';
import familyJson from './family.json';

/**
 * Único teste que lê a família real. Verifica só se ela pode ser publicada:
 * acrescentar, renomear ou remover pessoas não deve quebrar a suíte.
 */
describe('family.json', () => {
  it('é um documento válido e completo, pronto para publicar', () => {
    expect(validateFamilyData(familyJson).errors).toEqual([]);
    const result = publicFamilyJson(JSON.stringify(familyJson));
    expect(Object.keys(result.persons)).toEqual(Object.keys(familyJson.persons));
  });
});
