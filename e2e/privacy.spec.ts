import { expect, test, type Page } from '@playwright/test';
import type { FamilyData } from '../src/domain/types';
import { openApp, storedDocument } from './helpers';

const documentWith = (meta: Partial<FamilyData['meta']> = {}): FamilyData => ({
  schemaVersion: 1,
  meta: { title: 'Teste', rootPersonId: 'a', ...meta },
  persons: {
    a: { id: 'a', name: 'Ana', birth: { year: 1980 }, bio: 'Bio da Ana' },
    b: { id: 'b', name: 'Bia', birth: { year: new Date().getFullYear() - 8 }, bio: 'Bio da Bia' },
    c: { id: 'c', name: 'Caio' },
  },
  unions: { u: { id: 'u', partners: ['a'], children: ['b', 'c'] } },
});

const edit = async (page: Page, id: string): Promise<void> => {
  await page.locator(`[data-person-id="${id}"]`).focus();
  await page.keyboard.press('Enter');
};

test('o editor avisa quem já é privado por idade e quem não tem ano', async ({ page }) => {
  await openApp(page, { document: documentWith() });
  await page.getByRole('button', { name: /Editar/ }).first().click();
  await edit(page, 'b');
  await expect(page.locator('.editor')).toContainText('Menor de 18 anos');
  await edit(page, 'c');
  await expect(page.locator('.editor')).toContainText('Sem o ano de nascimento');
  await edit(page, 'a');
  await expect(page.locator('.editor')).not.toContainText('Menor de 18 anos');
  await expect(page.locator('.editor')).not.toContainText('Sem o ano de nascimento');
});

test('foto enviada perde os metadados antes de ser salva', async ({ page }) => {
  await openApp(page, { document: documentWith() });
  await page.getByRole('button', { name: /Editar/ }).first().click();
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    canvas.getContext('2d')?.fillRect(0, 0, 8, 8);
    return canvas.toDataURL('image/jpeg').split(',')[1] ?? '';
  });
  const image = Buffer.from(jpeg, 'base64');
  const comment = Buffer.from('LOCAL-SECRETO');
  const header = Buffer.from([0xff, 0xfe, 0, comment.length + 2]);
  await page.locator('.editor input[type="file"]').first().setInputFiles({
    name: 'foto.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.concat([image.subarray(0, 2), header, comment, image.subarray(2)]),
  });
  await expect(page.locator('.editor')).toContainText('Selecionada');
  await page.getByRole('button', { name: 'Salvar pessoa' }).click();
  const photo = (await storedDocument(page))?.persons.a?.photo ?? '';
  const saved = Buffer.from(photo.split(',')[1] ?? '', 'base64');
  expect(saved.length).toBeGreaterThan(100);
  expect(saved.includes('SECRETO')).toBe(false);
  await expect(page.locator('.person-card.is-root img')).toHaveJSProperty('naturalWidth', 8);
});

test('foto grande é reduzida no envio e arquivo ilegível é recusado', async ({ page }) => {
  await openApp(page, { document: documentWith() });
  await page.getByRole('button', { name: /Editar/ }).first().click();
  const upload = page.locator('.editor input[type="file"]').first();
  await upload.setInputFiles({
    name: 'ruim.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from('não é imagem'),
  });
  await expect(page.locator('.editor')).toContainText('Não foi possível ler esta imagem');

  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 3000;
    canvas.height = 1500;
    const context = canvas.getContext('2d');
    for (let x = 0; x < 3000; x += 20) {
      if (context) context.fillStyle = `hsl(${x} 70% 50%)`;
      context?.fillRect(x, 0, 20, 1500);
    }
    return canvas.toDataURL('image/jpeg', 1).split(',')[1] ?? '';
  });
  await upload.setInputFiles({
    name: 'grande.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from(jpeg, 'base64'),
  });
  await expect(page.locator('.editor')).toContainText('Selecionada');
  await page.getByRole('button', { name: 'Salvar pessoa' }).click();
  const photo = page.locator('.person-card.is-root img');
  await expect(photo).toHaveJSProperty('naturalWidth', 640);
  await expect(photo).toHaveJSProperty('naturalHeight', 320);
  const saved = (await storedDocument(page))?.persons.a?.photo ?? '';
  expect(saved.length).toBeLessThan(jpeg.length / 4);
});

test('foto que não carrega dá lugar às iniciais', async ({ page }) => {
  const document = documentWith();
  if (document.persons.a) document.persons.a.photo = 'nao-existe.webp';
  await page.route('**/nao-existe.webp', (route) => route.fulfill({ status: 404 }));
  await openApp(page, { document });
  await expect(page.locator('.person-card.is-root .person-card__avatar')).toHaveText('AN');
  await expect(page.locator('.person-card.is-root img')).toHaveCount(0);
});

test('redesenhar a árvore não recria as fotos', async ({ page }) => {
  const document = documentWith();
  if (document.persons.a) {
    document.persons.a.photo =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=';
  }
  await openApp(page, { document });
  const photo = page.locator('.person-card.is-root img');
  await photo.evaluate((node) => node.setAttribute('data-mesma', 'sim'));
  await page.locator('.hud__view-mode select').selectOption('relationship');
  await page.getByRole('button', { name: 'Aproximar' }).click();
  await page.waitForTimeout(500);
  await expect(photo).toHaveAttribute('data-mesma', 'sim');
});

test('exportar sem privados protege crianças e a cópia pública é sinalizada', async ({ page }) => {
  await openApp(page, { document: documentWith() });
  await page.getByRole('button', { name: /Dados/ }).click();
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar sem privados' }).click();
  const chunks: Buffer[] = [];
  for await (const chunk of await (await waiting).createReadStream()) chunks.push(chunk as Buffer);
  const exported = Buffer.concat(chunks).toString();
  expect(exported).toContain('Bio da Ana');
  expect(exported).not.toContain('Bio da Bia');

  await openApp(page, { document: documentWith({ redacted: true }) });
  await page.getByRole('button', { name: /Dados/ }).click();
  await expect(page.locator('.data-panel')).toContainText('Cópia pública');
});
