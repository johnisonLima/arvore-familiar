import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { publicFamilyJson, thumbnail } from '../../scripts/public-data-plugin';
import { stripImageMetadata, stripPhotoMetadata } from './image-metadata';
import { isMinor, redactPrivateData, toPublicDocument } from './privacy';
import type { FamilyData, PartialDate } from './types';
import { validateFamilyData } from './validate';

const today = new Date(2026, 11, 22);
const born = (birth?: PartialDate) => ({ id: 'p', name: 'P', ...(birth ? { birth } : {}) });
const bytes = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));
const segment = (marker: number, payload: number[]): number[] => [
  0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload,
];
/** EXIF com orientação (little-endian) e um texto que simula o GPS. */
const exif = (orientation: number): number[] => [
  ...bytes('Exif\0\0II*\0'), 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0,
  0, 0, 0, 0, ...bytes('GPS-SECRETO'),
];
const jpeg = (orientation = 1): Uint8Array =>
  new Uint8Array([
    0xff, 0xd8,
    ...segment(0xe0, bytes('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
    ...segment(0xe1, exif(orientation)),
    ...segment(0xe1, bytes('http://ns.adobe.com/xap/1.0/\0XMP-SECRETO')),
    ...segment(0xed, bytes('Photoshop SECRETO')),
    ...segment(0xfe, bytes('comentario SECRETO')),
    ...segment(0xe2, bytes('ICC_PROFILE\0cores')),
    ...segment(0xdb, [0, 1, 2]),
    ...segment(0xda, [1, 2, 3]), 0x11, 0xff, 0x00, 0xff, 0xd0, 0x22, 0xff, 0xd9,
    ...bytes('video SECRETO'),
  ]);
const text = (data: Uint8Array | null): string => String.fromCharCode(...(data ?? []));
const dataUrl = (data: Uint8Array): string => `data:image/jpeg;base64,${btoa(text(data))}`;

const family = (): FamilyData => ({
  schemaVersion: 1,
  meta: { title: 'T', rootPersonId: 'adulto' },
  persons: {
    adulto: { id: 'adulto', name: 'Adulto', birth: { year: 1980 }, bio: 'fica', photo: dataUrl(jpeg()) },
    reservada: { id: 'reservada', name: 'Reservada', private: true, birthPlace: 'SECRETO', aliases: ['SECRETO'] },
    crianca: { id: 'crianca', name: 'Criança', sex: 'F', birth: { year: 2014 }, photo: 'img/SECRETO.jpg' },
  },
  unions: {
    u: {
      id: 'u', partners: ['adulto', 'reservada'], children: ['crianca'],
      status: 'divorced', start: { year: 2010 }, note: 'SECRETO',
    },
  },
});

describe('isMinor', () => {
  it('usa o aniversário e, com data parcial, a hipótese mais tardia', () => {
    expect(isMinor(born({ year: 2008, month: 12, day: 22 }), today)).toBe(false);
    expect(isMinor(born({ year: 2008, month: 12, day: 23 }), today)).toBe(true);
    expect(isMinor(born({ year: 2008, month: 11 }), today)).toBe(false);
    expect(isMinor(born({ year: 2008 }), today)).toBe(true);
    expect(isMinor(born({ year: 2007 }), today)).toBe(false);
    expect(isMinor(born(), today)).toBe(false);
  });
});

describe('cópia pública', () => {
  it('publica só nome, sexo e vínculos de privados e crianças', () => {
    const source = family();
    const result = toPublicDocument(source, today);
    expect(result.persons.crianca).toEqual({ id: 'crianca', name: 'Criança', sex: 'F', private: true });
    expect(result.persons.reservada).toEqual({ id: 'reservada', name: 'Reservada', private: true });
    expect(result.persons.adulto).toMatchObject({ bio: 'fica', birth: { year: 1980 } });
    expect(result.unions.u).toEqual({
      id: 'u', partners: ['adulto', 'reservada'], children: ['crianca'], status: 'divorced',
    });
    expect(JSON.stringify(result)).not.toContain('SECRETO');
    expect(atob(result.persons.adulto?.photo?.split(',')[1] ?? '')).not.toContain('SECRETO');
    expect(validateFamilyData(result).ok).toBe(true);
    expect(source).toEqual(family());
  });

  it('recusa publicar a partir de uma cópia já reduzida ou de foto ilegível', () => {
    const publicCopy = JSON.stringify(toPublicDocument(family(), today));
    expect(() => publicFamilyJson(publicCopy, today)).toThrow(/cópia pública/);
    const broken = family();
    if (broken.persons.adulto) broken.persons.adulto.photo = 'data:image/jpeg;base64,AAAA';
    expect(() => toPublicDocument(broken, today)).toThrow(/Adulto/);
  });

  it('a redação não marca nem altera quem não é protegido', () => {
    const result = redactPrivateData(family(), today);
    expect(result.persons.adulto).toEqual(family().persons.adulto);
    expect(result.meta).toEqual(family().meta);
  });
});

describe('stripImageMetadata', () => {
  it('limpa o JPEG e preserva imagem, cores e fim de arquivo', () => {
    const clean = stripImageMetadata(jpeg());
    expect(text(clean)).not.toMatch(/SECRETO|Exif/);
    expect(text(clean)).toContain('ICC_PROFILE');
    expect([...(clean ?? [])].slice(-8)).toEqual([0x11, 0xff, 0x00, 0xff, 0xd0, 0x22, 0xff, 0xd9]);
    expect(clean && stripImageMetadata(clean)).toEqual(clean);
  });

  it('mantém só a orientação quando a foto está girada', () => {
    const clean = stripImageMetadata(jpeg(6));
    expect(text(clean)).toContain('Exif');
    expect(text(clean)).not.toContain('SECRETO');
    expect(clean && stripImageMetadata(clean)).toEqual(clean);
  });

  it('limpa PNG e WebP', () => {
    const chunk = (type: string, body: string) => [0, 0, 0, body.length, ...bytes(type + body), 0, 0, 0, 0];
    const png = new Uint8Array([
      ...bytes('\x89PNG\r\n\x1a\n'), ...chunk('IHDR', 'x'), ...chunk('tEXt', 'SECRETO'),
      ...chunk('eXIf', 'SECRETO'), ...chunk('IDAT', 'pixels'), ...chunk('IEND', ''),
    ]);
    expect(text(stripImageMetadata(png))).toMatch(/IHDR.*IDATpixels.*IEND/s);
    expect(text(stripImageMetadata(png))).not.toContain('SECRETO');

    const riff = (type: string, body: number[]) => [
      ...bytes(type), body.length, 0, 0, 0, ...body, ...(body.length % 2 ? [0] : []),
    ];
    const webp = new Uint8Array([
      ...bytes('RIFF'), 0, 0, 0, 0, ...bytes('WEBP'),
      ...riff('VP8X', [0x1c, 0, 0, 0, 0, 0, 0, 0, 0, 0]), ...riff('VP8 ', bytes('pixels')),
      ...riff('EXIF', bytes('SECRETO')), ...riff('XMP ', bytes('SECRETO')),
    ]);
    const clean = stripImageMetadata(webp);
    expect(text(clean)).not.toContain('SECRETO');
    expect(clean?.[20]).toBe(0x10);
    expect(clean?.[4]).toBe((clean?.length ?? 0) - 8);
  });

  it('recusa arquivos truncados ou de outro tipo e ignora caminhos', () => {
    expect(stripImageMetadata(jpeg().slice(0, 40))).toBeNull();
    expect(stripImageMetadata(new Uint8Array(bytes('<svg/>')))).toBeNull();
    expect(stripPhotoMetadata('data:image/svg+xml;base64,PHN2Zy8+')).toBeNull();
    expect(stripPhotoMetadata('data:image/svg+xml,<svg/>')).toBeNull();
    expect(stripPhotoMetadata('img/ana.jpg')).toBe('img/ana.jpg');
  });
});

describe('thumbnail', () => {
  const photo = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: '#a63' } }).jpeg();

  it('reduz, aplica a orientação e não leva metadados', async () => {
    const source = await photo(1200, 800)
      .withExif({ IFD0: { Copyright: 'SECRETO' } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const result = await thumbnail(source);
    const info = await sharp(result).metadata();
    expect(info).toMatchObject({ format: 'webp', width: 256, height: 384 });
    expect(info.exif).toBeUndefined();
  });

  it('não amplia fotos pequenas', async () => {
    const info = await sharp(await thumbnail(await photo(120, 90).toBuffer())).metadata();
    expect(info).toMatchObject({ width: 120, height: 90 });
  });
});
