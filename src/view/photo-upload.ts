import { stripPhotoMetadata } from '../domain/image-metadata';

/** Maior lado guardado no documento; sobra para o cartão e para ver ampliado. */
const MAX_SIDE = 640;
/** Fotos menores que isto ficam como foram enviadas. */
const KEEP_BELOW_BYTES = 150 * 1024;
const QUALITY = 0.85;

const readAsDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result)));
    reader.addEventListener('error', () => reject(reader.error));
    reader.readAsDataURL(blob);
  });

const encode = (canvas: HTMLCanvasElement, type: string): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, type, QUALITY));

/**
 * Prepara a foto enviada: reduz as grandes e remove metadados. Devolve uma data
 * URL, ou `null` se o arquivo não for uma imagem legível.
 */
export async function preparePhoto(file: Blob): Promise<string | null> {
  const source = await readAsDataUrl(file).catch(() => null);
  if (source === null) return null;

  // `<img>` já aplica a orientação da câmera e tolera pequenos defeitos.
  const image = new Image();
  image.src = source;
  try {
    await image.decode();
  } catch {
    return null;
  }

  const { naturalWidth: width, naturalHeight: height } = image;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  if (scale === 1 && file.size <= KEEP_BELOW_BYTES) return stripPhotoMetadata(source);

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  let blob = await encode(canvas, 'image/webp');
  if (blob?.type !== 'image/webp') {
    // Navegador sem WebP: JPEG não tem transparência, então pinta o fundo.
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    blob = await encode(canvas, 'image/jpeg');
  }
  return blob ? stripPhotoMetadata(await readAsDataUrl(blob)) : null;
}
