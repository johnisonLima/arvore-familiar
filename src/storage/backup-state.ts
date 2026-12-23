import type { FamilyData } from '../domain/types';
import type { KeyValueStorage } from './key-value';

/**
 * Diz se o trabalho feito no navegador já está guardado em outro lugar: no
 * `family.json` do projeto ou num arquivo exportado.
 */

export const EXPORT_STORAGE_KEY = 'arvore-familiar:exported';

const sortKeys = (_key: string, value: unknown): unknown =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value;

/** Identifica o conteúdo, sem depender da ordem das chaves nem de `updatedAt`. */
export function fingerprint(data: FamilyData): string {
  const { updatedAt: _updatedAt, ...meta } = data.meta;
  const text = JSON.stringify({ ...data, meta }, sortKeys);
  // cyrb53: 53 bits bastam para comparar versões; não é uso criptográfico.
  let high = 0xdeadbeef;
  let low = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    high = Math.imul(high ^ code, 2654435761);
    low = Math.imul(low ^ code, 1597334677);
  }
  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
  return `${text.length}-${(4294967296 * (2097151 & low) + (high >>> 0)).toString(36)}`;
}

export interface BackupState {
  /** Conteúdo igual ao `family.json` embutido. */
  synced: boolean;
  /** Existe só neste navegador: apagar a cópia local perde trabalho. */
  pending: boolean;
  /** O `family.json` mudou depois da última edição feita aqui. */
  projectNewer: boolean;
}

const timeOf = (data: FamilyData): number => {
  const time = Date.parse(data.meta.updatedAt ?? '');
  return Number.isNaN(time) ? 0 : time;
};

export function backupState(
  current: FamilyData,
  project: FamilyData,
  exported: string | null,
): BackupState {
  const own = fingerprint(current);
  const synced = own === fingerprint(project);
  return {
    synced,
    pending: !synced && own !== exported,
    // Toda edição atualiza `updatedAt`; datas iguais com conteúdo diferente
    // indicam que quem mudou foi o arquivo. A cópia pública não é comparável.
    projectNewer: !synced && !project.meta.redacted && timeOf(project) >= timeOf(current),
  };
}

export interface ExportLog {
  last(): string | null;
  record(data: FamilyData): void;
}

export function createExportLog(storage: KeyValueStorage): ExportLog {
  // Vale para a sessão mesmo se a gravação falhar.
  let latest: string | null = null;
  try {
    latest = storage.getItem(EXPORT_STORAGE_KEY);
  } catch {
    // Sem registro, o pior caso é um aviso a mais.
  }
  return {
    last: () => latest,
    record(data) {
      latest = fingerprint(data);
      try {
        storage.setItem(EXPORT_STORAGE_KEY, latest);
      } catch {
        // Idem.
      }
    },
  };
}
