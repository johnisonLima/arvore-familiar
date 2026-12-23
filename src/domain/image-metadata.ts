/**
 * Remove metadados de fotos (GPS, câmera, data, comentários, miniaturas) sem
 * recomprimir: os pixels continuam idênticos. Roda no navegador e no build.
 */

const ascii = (bytes: Uint8Array, start: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(start, start + length));

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
};

const viewOf = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Lê a orientação (1–8) de um bloco TIFF; 1 quando ausente ou ilegível. */
const readOrientation = (tiff: Uint8Array): number => {
  if (tiff.length < 14) return 1;
  const little = ascii(tiff, 0, 2) === 'II';
  const view = viewOf(tiff);
  const directory = view.getUint32(4, little);
  if (directory + 2 > tiff.length) return 1;
  const count = view.getUint16(directory, little);
  for (let index = 0; index < count; index += 1) {
    const entry = directory + 2 + index * 12;
    if (entry + 12 > tiff.length) return 1;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    const value = view.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
};

/** Bloco EXIF mínimo: sem a orientação, fotos de celular apareceriam deitadas. */
const orientationSegment = (orientation: number): Uint8Array =>
  new Uint8Array([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00,
    0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00,
    orientation, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);

const stripJpeg = (bytes: Uint8Array): Uint8Array | null => {
  const head: Uint8Array[] = [bytes.subarray(0, 2)];
  const body: Uint8Array[] = [];
  let orientation = 1;
  let sawScan = false;
  let offset = 2;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (bytes[offset + 1] === 0xff) offset += 1;
    const marker = bytes[offset + 1];
    if (marker === undefined) break;
    // Fim da imagem: o que vier depois (vídeo de "foto viva" etc.) é descartado.
    if (marker === 0xd9) break;
    if (offset + 4 > bytes.length) return null;

    const length = viewOf(bytes).getUint16(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    const segment = bytes.subarray(offset, end);
    const isApp = marker >= 0xe0 && marker <= 0xef;

    if (marker === 0xe0 && ascii(segment, 4, 5) === 'JFIF\0') head.push(segment);
    else if (marker === 0xe1 && ascii(segment, 4, 6) === 'Exif\0\0') {
      orientation = readOrientation(segment.subarray(10));
    } else if (
      (marker === 0xe2 && ascii(segment, 4, 12) === 'ICC_PROFILE\0') ||
      (marker === 0xee && ascii(segment, 4, 5) === 'Adobe') ||
      (!isApp && marker !== 0xfe)
    ) {
      body.push(segment);
    }
    offset = end;

    if (marker === 0xda) {
      sawScan = true;
      const start = offset;
      while (offset < bytes.length) {
        const next = bytes[offset + 1];
        const escaped = next === 0x00 || (next !== undefined && next >= 0xd0 && next <= 0xd7);
        if (bytes[offset] === 0xff && !escaped) break;
        offset += 1;
      }
      body.push(bytes.subarray(start, offset));
    }
  }

  if (!sawScan) return null;
  if (orientation !== 1) head.push(orientationSegment(orientation));
  return concat([...head, ...body, new Uint8Array([0xff, 0xd9])]);
};

const PNG_OPTIONAL = new Set([
  'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'sBIT', 'tRNS', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT',
]);

const stripPng = (bytes: Uint8Array): Uint8Array | null => {
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const end = offset + 12 + viewOf(bytes).getUint32(offset);
    if (end > bytes.length) return null;
    const type = ascii(bytes, offset + 4, 4);
    // Inicial maiúscula marca os blocos essenciais do formato.
    if (/^[A-Z]/.test(type) || PNG_OPTIONAL.has(type)) parts.push(bytes.subarray(offset, end));
    if (type === 'IEND') return concat(parts);
    offset = end;
  }
  return null;
};

const WEBP_KEPT = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

const stripWebp = (bytes: Uint8Array): Uint8Array | null => {
  const parts: Uint8Array[] = [bytes.slice(0, 12)];
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const size = viewOf(bytes).getUint32(offset + 4, true);
    if (offset + 8 + size > bytes.length) return null;
    const end = Math.min(bytes.length, offset + 8 + size + (size % 2));
    const type = ascii(bytes, offset, 4);
    if (WEBP_KEPT.has(type)) {
      const chunk = bytes.slice(offset, end);
      // Desliga os avisos "tem EXIF" e "tem XMP" do cabeçalho.
      if (type === 'VP8X' && chunk[8] !== undefined) chunk[8] &= ~0x0c;
      parts.push(chunk);
    }
    offset = end;
  }
  if (parts.length < 2) return null;
  const result = concat(parts);
  viewOf(result).setUint32(4, result.length - 8, true);
  return result;
};

/** `null` quando o arquivo não é um JPEG, PNG ou WebP íntegro. */
export function stripImageMetadata(bytes: Uint8Array): Uint8Array | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return stripJpeg(bytes);
  if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return stripPng(bytes);
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return stripWebp(bytes);
  return null;
}

/** Versão para data URL. Caminhos de arquivo voltam como estão. */
export function stripPhotoMetadata(photo: string): string | null {
  const match = /^\s*data:(image\/[a-z0-9.+-]+);base64,/i.exec(photo);
  if (!match) return /^\s*data:/i.test(photo) ? null : photo;

  let binary: string;
  try {
    binary = atob(photo.slice(match[0].length));
  } catch {
    return null;
  }
  const clean = stripImageMetadata(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  if (!clean) return null;

  let output = '';
  for (let offset = 0; offset < clean.length; offset += 0x8000) {
    output += String.fromCharCode(...clean.subarray(offset, offset + 0x8000));
  }
  return `data:${match[1]};base64,${btoa(output)}`;
}
