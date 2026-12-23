import { expect, test } from '@playwright/test';
import { analyzeAccessibility, collectErrors, openApp } from './helpers';

const mode = '.hud__view-mode select';

test('mostra o cônjuge um degrau abaixo e lembra o modo ao recarregar', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page);
  await expect(page.locator('.person-card--spouse')).toHaveCount(0);

  await page.locator(mode).selectOption('relationship');
  const root = await page.locator('.person-card.is-root').boundingBox();
  const spouse = await page.locator('.person-card--spouse').first().boundingBox();
  expect(spouse?.y).toBeGreaterThan((root?.y ?? 0) + (root?.height ?? 0));
  expect(spouse?.x).toBeGreaterThan(root?.x ?? 0);

  await page.reload();
  await expect(page.locator(mode)).toHaveValue('relationship');
  await expect(page.locator('.person-card--spouse').first()).toBeVisible();

  await page.locator(mode).selectOption('person');
  await expect(page.locator('.person-card--spouse')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('troca o relacionamento pela etiqueta, por mouse e teclado', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page, { fixture: true, admin: false });
  await page.locator(mode).selectOption('relationship');
  await page.getByRole('button', { name: 'Enquadrar toda a árvore' }).click();
  const person = (id: string) => page.locator(`[data-person-id="${id}"]`);
  const tag = page.locator('[data-relations-of="p-carlos"]');

  await expect(person('p-marina')).toHaveCount(1);
  await expect(person('p-renata')).toHaveCount(0);
  await expect(person('p-gabriel')).toHaveCount(0);
  await expect(tag).toContainText('Renata');
  await expect(page.locator('.hud__stats')).toContainText('2 não exibidos');
  expect(await analyzeAccessibility(page)).toEqual([]);

  const before = await person('p-carlos').boundingBox();
  await tag.click();
  await expect(person('p-renata')).toHaveCount(1);
  await expect(person('p-gabriel')).toHaveCount(1);
  await expect(person('p-marina')).toHaveCount(0);
  await expect(person('p-helena')).toHaveCount(0);
  const after = await person('p-carlos').boundingBox();
  expect(after?.x).toBeCloseTo(before?.x ?? -1, 0);
  expect(after?.y).toBeCloseTo(before?.y ?? -1, 0);

  await tag.focus();
  await page.keyboard.press('Enter');
  await expect(person('p-marina')).toHaveCount(1);
  // O redesenho adiado (culling) não pode roubar o foco da etiqueta.
  await page.waitForTimeout(300);
  await expect(tag).toBeFocused();

  await person('p-carlos').focus();
  await page.keyboard.press('ArrowDown');
  await expect(person('p-marina')).toBeFocused();
  await person('p-marina').click();
  await expect(page.locator('.hud__name')).toHaveText(/Marina/);
  expect(errors).toEqual([]);
});

test('com três ou mais uniões, a etiqueta abre uma lista', async ({ page }) => {
  const errors = collectErrors(page);
  const ids = ['a', 'b1', 'b2', 'b3', 'c1'];
  await openApp(page, {
    admin: false,
    document: {
      schemaVersion: 1,
      meta: { title: 'Teste', rootPersonId: 'a' },
      persons: Object.fromEntries(ids.map((id) => [id, { id, name: `Pessoa ${id}` }])),
      unions: {
        u1: { id: 'u1', partners: ['a', 'b1'], children: ['c1'], status: 'divorced' },
        u2: { id: 'u2', partners: ['a', 'b2'], children: [], status: 'separated' },
        u3: { id: 'u3', partners: ['a', 'b3'], children: [], status: 'married' },
      },
    },
  });
  await page.locator(mode).selectOption('relationship');
  const tag = page.locator('[data-relations-of="a"]');
  const menu = page.locator('.relation-menu');

  await tag.click();
  await expect(menu.getByRole('button')).toHaveCount(2);
  expect(await analyzeAccessibility(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(tag).toBeFocused();

  await tag.click();
  await page.mouse.click(700, 650);
  await expect(menu).toHaveCount(0);

  await tag.click();
  await menu.getByRole('button', { name: /b1/ }).click();
  await expect(page.locator('[data-person-id="c1"]')).toHaveCount(1);
  await expect(page.locator('[data-person-id="b3"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('subir a partir de um filho mostra a união em que ele nasceu', async ({ page }) => {
  await openApp(page, { fixture: true, admin: false });
  await page.locator('[data-person-id="p-gabriel"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.hud__name')).toHaveText(/Gabriel/);
  await page.locator(mode).selectOption('relationship');
  await page.getByRole('button', { name: '↑ Carlos' }).click();
  await expect(page.locator('.hud__name')).toHaveText(/Carlos/);
  await expect(page.locator('[data-person-id="p-gabriel"]')).toHaveCount(1);
});

test('no modo de edição, o cartão do cônjuge abre o editor', async ({ page }) => {
  await openApp(page, { fixture: true });
  await page.locator(mode).selectOption('relationship');
  await page.getByRole('button', { name: /Editar/ }).first().click();
  await page.locator('[data-person-id="p-lucia"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.editor input[name="name"]').first()).toHaveValue(/Lúcia/);
});
