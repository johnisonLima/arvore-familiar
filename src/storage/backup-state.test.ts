import { describe, expect, it } from 'vitest';
import type { FamilyData } from '../domain/types';
import { backupState, createExportLog, EXPORT_STORAGE_KEY, fingerprint } from './backup-state';
import { MemoryKeyValueStorage } from './key-value';

const doc = (name: string, updatedAt?: string, meta: Partial<FamilyData['meta']> = {}): FamilyData => ({
  schemaVersion: 1,
  meta: { title: 'T', rootPersonId: 'a', ...(updatedAt ? { updatedAt } : {}), ...meta },
  persons: { a: { id: 'a', name } },
  unions: {},
});

describe('fingerprint', () => {
  it('ignora updatedAt e ordem das chaves, mas percebe mudança de conteúdo', () => {
    const a = doc('Ana', '2026-01-01');
    const reordered = { ...doc('Ana', '2026-02-02'), persons: { a: { name: 'Ana', id: 'a' } } };
    expect(fingerprint(a)).toBe(fingerprint(reordered));
    expect(fingerprint(a)).not.toBe(fingerprint(doc('Bia', '2026-01-01')));
  });

  it('respeita a ordem de filhos', () => {
    const withChildren = (children: string[]) => ({
      ...doc('Ana'),
      unions: { u: { id: 'u', partners: ['a'], children } },
    });
    expect(fingerprint(withChildren(['b', 'c']))).not.toBe(fingerprint(withChildren(['c', 'b'])));
  });
});

describe('backupState', () => {
  const project = doc('Ana', '2026-01-01');

  it('acompanha editar, exportar e substituir o arquivo', () => {
    expect(backupState(project, project, null)).toEqual({ synced: true, pending: false, projectNewer: false });
    const edited = doc('Ana Maria', '2026-01-02');
    expect(backupState(edited, project, null)).toEqual({ synced: false, pending: true, projectNewer: false });
    expect(backupState(edited, project, fingerprint(edited)).pending).toBe(false);
    expect(backupState(edited, edited, null).synced).toBe(true);
  });

  it('volta a ficar pendente ao editar depois de exportar', () => {
    const exported = fingerprint(doc('Ana Maria'));
    expect(backupState(doc('Ana Clara', '2026-01-03'), project, exported).pending).toBe(true);
  });

  it('percebe que o arquivo do projeto mudou depois da cópia local', () => {
    expect(backupState(doc('Antiga', '2025-12-01'), project, null).projectNewer).toBe(true);
    expect(backupState(doc('Mesma data', '2026-01-01'), project, null).projectNewer).toBe(true);
    const publicCopy = doc('Ana', '2026-05-05', { redacted: true });
    expect(backupState(project, publicCopy, null)).toMatchObject({ pending: true, projectNewer: false });
  });
});

describe('createExportLog', () => {
  it('persiste a última exportação e tolera armazenamento bloqueado', () => {
    const storage = new MemoryKeyValueStorage();
    createExportLog(storage).record(doc('Ana'));
    expect(createExportLog(storage).last()).toBe(fingerprint(doc('Ana')));
    expect(storage.getItem(EXPORT_STORAGE_KEY)).not.toBeNull();

    const fail = (): never => {
      throw new Error('bloqueado');
    };
    const log = createExportLog({ getItem: fail, setItem: fail, removeItem: fail });
    log.record(doc('Ana'));
    expect(log.last()).toBe(fingerprint(doc('Ana')));
  });
});
