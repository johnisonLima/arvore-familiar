import { expect, test, type Page } from '@playwright/test';
import { analyzeAccessibility, collectErrors, openApp, seed } from './helpers';

const mode = '.hud__view-mode select';
const hudName = (page: Page) => page.locator('.hud__name');
const person = (page: Page, id: string) => page.locator(`[data-person-id="${id}"]`);
const suggestions = (page: Page) => page.locator('.search').getByRole('option');
const search = (page: Page) => page.getByRole('combobox', { name: /Buscar pessoa/ });

test('busca sem acento destaca a pessoa sem trocar de árvore', async ({ page }) => {
  const errors = collectErrors(page);
  await openApp(page, { fixture: true, admin: false });
  await page.keyboard.press('/');
  await expect(search(page)).toBeFocused();
  await page.keyboard.type('otavio');
  await expect(suggestions(page)).toHaveCount(1);
  expect(await analyzeAccessibility(page)).toEqual([]);
  await page.keyboard.press('Enter');

  await expect(person(page, 'p-otavio')).toBeFocused();
  await expect(person(page, 'p-otavio')).toBeInViewport({ ratio: 1 });
  await expect(person(page, 'p-otavio')).toHaveClass(/is-found/);
  await expect(hudName(page)).toHaveText(/Augusto/);
  await expect(person(page, 'p-otavio')).not.toHaveClass(/is-found/, { timeout: 5000 });
  expect(errors).toEqual([]);
});

test('busca abre a união escondida e as gerações necessárias', async ({ page }) => {
  await openApp(page, { fixture: true, admin: false });
  await page.locator(mode).selectOption('relationship');
  await page.locator('.hud__select').last().selectOption('2');
  await expect(person(page, 'p-gabriel')).toHaveCount(0);

  await search(page).fill('gabriel');
  await suggestions(page).first().click();
  await expect(person(page, 'p-gabriel')).toBeFocused();
  await expect(person(page, 'p-renata')).toHaveCount(1);
  await expect(hudName(page)).toHaveText(/Augusto/);
});

test('busca abre a árvore de quem está fora da atual', async ({ page }) => {
  await openApp(page, { fixture: true, admin: false });
  await search(page).fill('joana');
  await page.keyboard.press('Enter');
  await expect(hudName(page)).toHaveText(/Joana/);
  await expect(page).toHaveURL(/pessoa=p-joana/);
});

test('teclas da lista, sem resultado e Escape', async ({ page }) => {
  await openApp(page, { fixture: true, admin: false });
  await search(page).fill('ferreira');
  const options = suggestions(page);
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(options.last()).toHaveAttribute('aria-selected', 'true');
  await search(page).fill('zzz');
  await expect(page.getByText('Nenhuma pessoa encontrada.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(search(page)).toHaveValue('');
});

test('link direto, voltar do navegador e link inválido', async ({ page, context }) => {
  const errors = collectErrors(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openApp(page, { fixture: true });
  await person(page, 'p-carlos').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/pessoa=p-carlos/);
  await expect(page).toHaveTitle(/^Carlos/);

  await page.getByRole('button', { name: 'Copiar link' }).click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toContain('pessoa=p-carlos');
  expect(link).not.toContain('admin');

  await page.goBack();
  await expect(hudName(page)).toHaveText(/Augusto/);
  await page.goForward();
  await expect(hudName(page)).toHaveText(/Carlos/);

  await page.goto(link);
  await expect(hudName(page)).toHaveText(/Carlos/);
  await page.goto(link.replace('p-carlos', 'nao-existe'));
  await expect(hudName(page)).toHaveText(/Augusto/);
  await expect(page).not.toHaveURL(/pessoa=/);
  expect(errors).toEqual([]);
});

test('o link vale mais que a última visita', async ({ page }) => {
  await openApp(page, { admin: false });
  const [first, second] = Object.values(seed.unions).flatMap((union) => union.children);
  await page.goto(`/?pessoa=${first}`);
  await expect(hudName(page)).toHaveText(seed.persons[first].name);
  await page.goto(`/?pessoa=${second}`);
  await expect(hudName(page)).toHaveText(seed.persons[second].name);
});

test('link com id antigo abre a pessoa e corrige o endereço', async ({ page }) => {
  await openApp(page, {
    admin: false,
    document: {
      schemaVersion: 1,
      meta: { title: 'Atual', rootPersonId: 'a' },
      persons: {
        a: { id: 'a', name: 'Ana' },
        'p-joelson-almeida-lima': { id: 'p-joelson-almeida-lima', name: 'Joelson' },
      },
      unions: { u: { id: 'u', partners: ['a'], children: ['p-joelson-almeida-lima'] } },
    },
  });
  await page.goto('/?pessoa=p-rafael-costa');
  await expect(hudName(page)).toHaveText('Joelson');
  await expect(page).toHaveURL(/pessoa=p-joelson-almeida-lima$/);
});

test('cópia local com ids antigos é atualizada ao abrir', async ({ page }) => {
  await openApp(page, {
    document: {
      schemaVersion: 1,
      meta: { title: 'Antiga', rootPersonId: 'p-dora-albuquerque' },
      persons: { 'p-dora-albuquerque': { id: 'p-dora-albuquerque', name: 'Adelina' } },
      unions: {},
    },
  });
  await expect(person(page, 'p-adelina-salgado-santos')).toHaveCount(1);
});

test('chega aos pais do cônjuge nos dois modos', async ({ page }) => {
  await openApp(page, { fixture: true, admin: false });
  await page.locator(mode).selectOption('relationship');
  const link = page.locator('[data-parents-of="p-marina"]');
  await expect(link).toHaveAttribute('aria-label', /Joana/);
  expect(await analyzeAccessibility(page)).toEqual([]);
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(hudName(page)).toHaveText(/Joana/);
  await expect(person(page, 'p-marina')).toHaveCount(1);
  await expect(page.locator('.person-card.is-root')).toBeFocused();

  await page.goto('/?familia=fixture&pessoa=p-carlos');
  await page.getByRole('button', { name: '♥ Marina' }).click();
  await expect(hudName(page)).toHaveText(/Marina/);
  await page.getByRole('button', { name: '↑ Joana' }).click();
  await expect(hudName(page)).toHaveText(/Joana/);
});

test('o painel não cobre o cartão principal em nenhuma largura', async ({ page }) => {
  for (const [width, height] of [[1400, 900], [1000, 700], [760, 800], [390, 800], [360, 640]]) {
    await page.setViewportSize({ width, height });
    await openApp(page, { fixture: true, admin: false });
    for (const value of ['person', 'relationship']) {
      await page.locator(mode).selectOption(value);
      const panel = await page.locator('.hud').boundingBox();
      const card = await page.locator('.person-card.is-root').boundingBox();
      if (!panel || !card) throw new Error('sem painel ou cartão');
      const overlaps = card.x < panel.x + panel.width && card.y < panel.y + panel.height;
      expect(overlaps, `${width}x${height} ${value}`).toBe(false);
      expect(card.x + card.width).toBeLessThanOrEqual(width);
      expect(card.y + card.height).toBeLessThanOrEqual(height);
    }
  }
});
