import { expect, test, type Page } from '@playwright/test';
import type { FamilyData } from '../src/domain/types';
import { analyzeAccessibility, collectErrors, DOCUMENT_KEY, openApp, seed, storedDocument } from './helpers';

const rootId = seed.meta.rootPersonId;
const rootName = seed.persons[rootId].name;
const toggle = (page: Page) => page.locator('.data-panel__toggle');
const panel = (page: Page) => page.locator('.data-panel');
const button = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true });

const rename = async (page: Page, name: string): Promise<void> => {
  const editor = page.locator('.editor');
  if (!(await editor.isVisible())) await page.locator('.hud__button--edit').click();
  await editor.locator('input[name="name"]').first().fill(name);
  await editor.getByRole('button', { name: 'Salvar pessoa' }).click();
};
const closeEditor = (page: Page) => page.keyboard.press('Escape');

const other: FamilyData = {
  schemaVersion: 1,
  meta: { title: 'Outra', rootPersonId: 'x' },
  persons: { x: { id: 'x', name: 'Xavier' } },
  unions: {},
};
const importFile = (page: Page, data: FamilyData) =>
  page.locator('.data-panel input[type="file"]').setInputFiles({
    name: 'outra.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  });

test('avisa sobre alterações não exportadas até exportar', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  await expect(toggle(page)).not.toContainText('não exportado');
  await rename(page, 'Nome Novo');
  await closeEditor(page);
  await expect(toggle(page)).toContainText('não exportado');

  await page.reload();
  await expect(toggle(page)).toContainText('não exportado');
  await toggle(page).click();
  await expect(panel(page)).toContainText('Há alterações não exportadas');
  expect(await analyzeAccessibility(page)).toEqual([]);

  const download = page.waitForEvent('download');
  await button(page, 'Exportar JSON').click();
  await download;
  await expect(toggle(page)).not.toContainText('não exportado');
  await expect(panel(page)).toContainText('Falta substituir');

  await page.reload();
  await expect(toggle(page)).not.toContainText('não exportado');
  expect(errors).toEqual([]);
});

test('voltar ao original pede confirmação e oferece cópia', async ({ page }) => {
  await openApp(page);
  await rename(page, 'Nome Novo');
  await closeEditor(page);
  await toggle(page).click();

  await button(page, 'Voltar ao original').click();
  await expect(button(page, 'Baixar cópia e continuar')).toBeFocused();
  expect(await analyzeAccessibility(page)).toEqual([]);
  await button(page, 'Cancelar').click();
  await expect(page.locator('.hud__name')).toHaveText('Nome Novo');

  await button(page, 'Voltar ao original').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.hud__name')).toHaveText('Nome Novo');

  await toggle(page).click();
  await button(page, 'Voltar ao original').click();
  const download = page.waitForEvent('download');
  await button(page, 'Baixar cópia e continuar').click();
  await download;
  await expect(page.locator('.hud__name')).toHaveText(rootName);
  expect(await storedDocument(page)).toBeNull();
});

test('importar confirma só quando algo se perderia', async ({ page }) => {
  await openApp(page);
  await toggle(page).click();
  await importFile(page, other);
  await expect(page.locator('.hud__name')).toHaveText('Xavier');

  await toggle(page).click();
  await importFile(page, { ...other, persons: { x: { id: 'x', name: 'Ximena' } } });
  await button(page, 'Cancelar').click();
  await expect(page.locator('.hud__name')).toHaveText('Xavier');
  await importFile(page, { ...other, persons: { x: { id: 'x', name: 'Ximena' } } });
  await button(page, 'Continuar sem cópia').click();
  await expect(page.locator('.hud__name')).toHaveText('Ximena');
});

test('importar uma cópia pública avisa que faltam os dados privados', async ({ page }) => {
  await openApp(page);
  await toggle(page).click();
  await importFile(page, { ...other, meta: { ...other.meta, redacted: true } });
  await expect(panel(page)).toContainText('sem os dados privados');
  await button(page, 'Cancelar').click();
  await expect(page.locator('.hud__name')).toHaveText(rootName);
});

test('uma aba não apaga o que foi feito em outra', async ({ page, context }) => {
  await openApp(page);
  await page.locator('.hud__button--edit').click();
  const second = await context.newPage();
  await second.goto('/?admin=1');
  await second.waitForSelector('.person-card');
  await rename(second, 'Feito na outra aba');
  await expect(second.locator('.hud__name')).toHaveText('Feito na outra aba');

  await expect(panel(page)).toContainText('alterada em outra aba');
  await rename(page, 'Sobrescreveria');
  await expect(page.locator('.editor')).toContainText('alterada em outra aba');
  expect((await storedDocument(page))?.persons[rootId]?.name).toBe('Feito na outra aba');
});

test('avisa quando o arquivo do projeto é mais novo que a cópia local', async ({ page }) => {
  await openApp(page, { document: { ...other, meta: { ...other.meta, updatedAt: '2020-01-01T00:00:00.000Z' } } });
  await toggle(page).click();
  await expect(panel(page)).toContainText('family.json do projeto é mais novo');
});

test('oferece baixar uma cópia local ilegível antes de ela ser substituída', async ({ page }) => {
  await openApp(page);
  await page.evaluate((key) => localStorage.setItem(key, '{ quebrado'), DOCUMENT_KEY);
  await page.reload();
  const download = page.waitForEvent('download');
  await button(page, 'Baixar cópia').click();
  expect((await download).suggestedFilename()).toContain('danificada');
});

test('visitante não vê avisos nem importa arrastando', async ({ page }) => {
  await openApp(page, { admin: false, document: other });
  await expect(panel(page)).toBeHidden();
  await page.evaluate((text) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], 'x.json', { type: 'application/json' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, JSON.stringify(seed));
  await page.waitForTimeout(400);
  await expect(page.locator('.hud__name')).toHaveText('Xavier');
});
