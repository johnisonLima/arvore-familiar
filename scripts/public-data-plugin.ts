import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { loadFamilyData } from '../src/data/load';
import { stripImageMetadata } from '../src/domain/image-metadata';
import { isProtected, toPublicDocument } from '../src/domain/privacy';
import type { FamilyData } from '../src/domain/types';

const IMAGE_DIR = 'img';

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

/**
 * Só no build: troca `family.json` pela cópia pública e deixa em `dist/img`
 * apenas as imagens que essa cópia usa, sem metadados.
 */
export function publicDataPlugin(): Plugin {
  let imageDir = '';
  let photos: string[] = [];

  return {
    name: 'arvore-familiar:dados-publicos',
    apply: 'build',
    enforce: 'pre',
    configResolved(config) {
      imageDir = join(resolve(config.root, config.build.outDir), IMAGE_DIR);
    },
    transform(code, id) {
      if (!id.replaceAll('\\', '/').endsWith('/src/data/family.json')) return null;
      const today = new Date();
      const source = JSON.parse(code) as FamilyData;
      const data = publicFamilyJson(code, today);
      const people = Object.values(source.persons);
      photos = Object.values(data.persons).flatMap((person) => person.photo ?? []);
      this.info(
        `${people.filter((person) => isProtected(person, today)).length} pessoa(s) publicada(s) só com o nome; ` +
          `${people.filter((person) => person.birth?.year === undefined && !person.private).length} sem ano de nascimento (idade não verificada).`,
      );
      return { code: JSON.stringify(data), map: null };
    },
    closeBundle() {
      if (!existsSync(imageDir)) return;
      const files = readdirSync(imageDir);
      const used = files.filter((name) =>
        photos.some((photo) => {
          const path = photo.split(/[?#]/)[0] ?? '';
          return path.endsWith(`${IMAGE_DIR}/${name}`) || path.endsWith(`${IMAGE_DIR}/${encodeURI(name)}`);
        }),
      );
      if (used.length === 0) {
        rmSync(imageDir, { recursive: true });
        return;
      }
      for (const name of files) {
        const file = join(imageDir, name);
        const clean = used.includes(name) ? stripImageMetadata(readFileSync(file)) : null;
        if (clean) writeFileSync(file, clean);
        else rmSync(file, { recursive: true });
      }
    },
  };
}
