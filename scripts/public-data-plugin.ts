import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import sharp from 'sharp';
import type { Plugin } from 'vite';
import { loadFamilyData } from '../src/data/load';
import { isProtected, toPublicDocument } from '../src/domain/privacy';
import type { FamilyData, Person } from '../src/domain/types';

const PHOTO_DIR = 'fotos';
/** Pasta de originais em `public/`; nunca é publicada. */
const ORIGINALS_DIR = 'img';
/** Menor lado: o avatar de 46 px, no zoom máximo, em tela de alta densidade. */
const PHOTO_SIDE = 256;
const PHOTO_QUALITY = 78;

/** Converte o texto de `family.json` na versão que vai para o site. */
export function publicFamilyJson(source: string, today = new Date()): FamilyData {
  const data = loadFamilyData(JSON.parse(source));
  if (data.meta.redacted) {
    throw new Error(
      'src/data/family.json é uma cópia pública, sem os dados privados. ' +
        'Recupere o arquivo completo (por exemplo, com "git checkout src/data/family.json") antes de publicar.',
    );
  }
  return toPublicDocument(data, today);
}

const originalPhoto = (person: Person, publicDir: string): Buffer => {
  const photo = person.photo ?? '';
  const inline = /^\s*data:[^,]*;base64,/i.exec(photo);
  if (inline) return Buffer.from(photo.slice(inline[0].length), 'base64');

  const file = resolve(publicDir, decodeURIComponent(photo).replace(/^\.?\//, ''));
  if (!file.startsWith(publicDir + sep) || !existsSync(file)) {
    throw new Error(`Foto de ${person.name} (${person.id}) não encontrada em public/: ${photo}`);
  }
  return readFileSync(file);
};

/** Reduz e converte para WebP. O `sharp` não copia metadados para a saída. */
export const thumbnail = (image: Buffer): Promise<Buffer> =>
  sharp(image)
    .rotate()
    .resize(PHOTO_SIDE, PHOTO_SIDE, { fit: 'outside', withoutEnlargement: true })
    .webp({ quality: PHOTO_QUALITY })
    .toBuffer();

/** Só em `--mode e2e`: os testes usam a família de exemplo, nunca a real. */
export function testDataPlugin(): Plugin {
  return {
    name: 'arvore-familiar:dados-de-teste',
    apply: (_config, { command, mode }) => command === 'serve' && mode === 'e2e',
    enforce: 'pre',
    transform(_code, id) {
      if (!id.replaceAll('\\', '/').endsWith('/src/data/family.json')) return null;
      const file = new URL('../fixtures/legacy-family.json', import.meta.url);
      return { code: readFileSync(file, 'utf8'), map: null };
    },
  };
}

/**
 * Só no build: troca `family.json` pela cópia pública e publica cada foto como
 * um WebP pequeno em `fotos/`, com nome que não identifica a pessoa.
 */
export function publicDataPlugin(): Plugin {
  let base = '/';
  let publicDir = '';
  let originalsDir = '';

  return {
    name: 'arvore-familiar:dados-publicos',
    apply: 'build',
    enforce: 'pre',
    configResolved(config) {
      base = config.base;
      publicDir = resolve(config.publicDir);
      originalsDir = join(resolve(config.root, config.build.outDir), ORIGINALS_DIR);
    },
    async transform(code, id) {
      if (!id.replaceAll('\\', '/').endsWith('/src/data/family.json')) return null;
      const today = new Date();
      const data = publicFamilyJson(code, today);

      let photoCount = 0;
      let photoBytes = 0;
      for (const person of Object.values(data.persons)) {
        if (!person.photo) continue;
        const image = await thumbnail(originalPhoto(person, publicDir));
        const hash = createHash('sha256').update(image).digest('hex').slice(0, 16);
        const fileName = `${PHOTO_DIR}/${hash}.webp`;
        this.emitFile({ type: 'asset', fileName, source: image });
        person.photo = `${base}${fileName}`;
        photoCount += 1;
        photoBytes += image.length;
      }

      const people = Object.values((JSON.parse(code) as FamilyData).persons);
      this.info(
        `${people.filter((person) => isProtected(person, today)).length} pessoa(s) publicada(s) só com o nome; ` +
          `${people.filter((person) => person.birth?.year === undefined && !person.private).length} sem ano de nascimento (idade não verificada); ` +
          `${photoCount} foto(s), ${Math.round(photoBytes / 1024)} kB no total.`,
      );
      return { code: JSON.stringify(data), map: null };
    },
    closeBundle() {
      rmSync(originalsDir, { recursive: true, force: true });
    },
  };
}
