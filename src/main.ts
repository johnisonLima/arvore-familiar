import './style.css';
import fixtureJson from '../fixtures/family.fixture.json';
import familyJson from './data/family.json';
import type { FamilyData } from './domain/types';
import { resolvePersonId, upgradeFormerIds } from './data/former-ids';
import { loadFamilyData } from './data/load';
import { buildFamilyGraph, type FamilyGraph } from './domain/graph';
import { createDataPanel, type DataAction, type DataStatus } from './view/data-panel';
import {
  createTreeView,
  type GenerationsSetting,
  type TreeViewMode,
  type TreeView,
} from './view/tree-view';
import { backupState, createExportLog, type BackupState } from './storage/backup-state';
import { createFamilyDocumentStore, DOCUMENT_STORAGE_KEY } from './storage/document-store';
import { browserLocalStorage, resolveBrowserStorage } from './storage/key-value';
import { createViewStore } from './storage/view-store';
import { downloadText } from './storage/download';
import { toPublicDocument } from './domain/privacy';
import { validateFamilyData } from './domain/validate';
import { createEditorPanel, type EditorFocus } from './view/editor-panel';
import {
  exportFileName,
  FamilyImportError,
  readFamilyFile,
  serializeFamilyData,
} from './storage/transfer';

const appElement = document.querySelector<HTMLDivElement>('#app');
if (!appElement) throw new Error('Elemento #app não encontrado.');
const app: HTMLDivElement = appElement;

/** O site publicado contém só a cópia pública (ver scripts/public-data-plugin.ts). */
const PUBLIC_COPY_STATUS: DataStatus = {
  tone: 'session',
  title: 'Cópia pública, sem dados privados',
  detail:
    'Para editar a árvore completa, use o projeto local (npm run dev) ou importe o JSON completo.',
};

let fixtureMode = new URLSearchParams(window.location.search).get('familia') === 'fixture';
// GitHub Pages não tem autorização no servidor. Este parâmetro só oculta os controles
// na visualização compartilhada; não deve ser tratado como controle de acesso real.
const adminMode = new URLSearchParams(window.location.search).get('admin') === '1';
const resolvedStorage = resolveBrowserStorage(browserLocalStorage());
const documentStore = createFamilyDocumentStore(
  resolvedStorage.storage,
  resolvedStorage.persistent,
);
const viewStore = createViewStore(resolvedStorage.storage, resolvedStorage.persistent);

let current: FamilyData | null = null;
let view: TreeView | null = null;
let importing = false;
/** A última gravação falhou: recarregar perderia alterações. */
let unsaved = false;
/** Outra aba gravou o documento; salvar daqui apagaria o trabalho dela. */
let changedElsewhere = false;

const exportLog = createExportLog(resolvedStorage.storage);
/** `family.json` embutido; só é comparado no modo de administração. */
let project: FamilyData | null = null;

/** Situação da cópia local; `null` quando não se aplica (visitante ou fixture). */
function currentBackup(): BackupState | null {
  if (!adminMode || fixtureMode || !current) return null;
  project ??= loadFamilyData(familyJson);
  return backupState(current, project, exportLog.last());
}

function refreshBackup(): void {
  const state = currentBackup();
  if (!state || !project) {
    panel.setBackup(null);
    return;
  }
  if (state.projectNewer) {
    panel.setBackup({
      attention: state.pending,
      title: 'O family.json do projeto é mais novo',
      detail: state.pending
        ? 'Você está vendo a cópia deste navegador, que é diferente e não foi exportada. Exporte-a se quiser guardá-la e depois use "Voltar ao original".'
        : 'Você está vendo a cópia deste navegador. Use "Voltar ao original" para abrir a do projeto.',
    });
    return;
  }
  if (state.pending) {
    panel.setBackup({
      attention: true,
      title: 'Há alterações não exportadas',
      detail: project.meta.redacted
        ? 'Elas existem só neste navegador. Exporte o JSON para guardá-las.'
        : 'Elas existem só neste navegador. Exporte o JSON e substitua src/data/family.json.',
    });
    return;
  }
  panel.setBackup({
    attention: false,
    title: state.synced ? 'Igual ao arquivo do projeto' : 'Alterações exportadas',
    detail: state.synced
      ? 'Não há nada a exportar.'
      : 'Falta substituir src/data/family.json pelo arquivo baixado.',
  });
}

/**
 * Antes de descartar a cópia atual. Devolve `false` se a pessoa desistir ou se
 * o download pedido falhar.
 */
async function confirmDiscard(action: string, extra: string[] = []): Promise<boolean> {
  const pending = currentBackup()?.pending === true;
  if (!pending && extra.length === 0) return true;
  const choice = await panel.ask({
    title: `${action}?`,
    details: [
      ...extra,
      ...(pending ? ['As alterações deste navegador não foram exportadas e serão perdidas.'] : []),
    ],
    choices: [
      { value: 'download', label: 'Baixar cópia e continuar' },
      { value: 'discard', label: 'Continuar sem cópia', danger: true },
      { value: 'cancel', label: 'Cancelar' },
    ],
  });
  if (choice === 'download') return exportDocument(false);
  return choice === 'discard';
}

const editor = createEditorPanel({
  onApply: (data, focus) => applyDocument(data, focus),
  onOpenChange: (open) => {
    view?.setEditing(open);
    app.classList.toggle('is-editor-open', open);
    document.body.classList.toggle('is-editor-open', open);
    if (!open) view?.focusEditButton();
  },
});

const panel = createDataPanel({
  enabled: adminMode,
  onAction: (action, file) => {
    void handleAction(action, file);
  },
});

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const formatMoment = (iso: string | null): string => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(date);
};

/** Parâmetro da URL com a pessoa em foco: `?pessoa=<id>`. */
const PERSON_PARAM = 'pessoa';
const APP_TITLE = document.title;

const personFromUrl = (): string | null =>
  new URLSearchParams(window.location.search).get(PERSON_PARAM);

/** Mantém URL e título na pessoa em foco; `push` permite voltar pelo navegador. */
function syncLocation(rootId: string, mode: 'push' | 'replace'): void {
  if (!current) return;
  const name = current.persons[rootId]?.name;
  document.title = name ? `${name} · ${APP_TITLE}` : APP_TITLE;

  const params = new URLSearchParams(window.location.search);
  const next = rootId === current.meta.rootPersonId ? null : rootId;
  if (params.get(PERSON_PARAM) === next) return;
  if (next === null) params.delete(PERSON_PARAM);
  else params.set(PERSON_PARAM, next);
  const search = params.toString();
  const url = `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`;
  if (mode === 'push') window.history.pushState(null, '', url);
  else window.history.replaceState(null, '', url);
}

/** Link para compartilhar: nunca leva o modo de administração. */
function shareLink(rootId: string): string {
  const url = new URL(window.location.pathname, window.location.origin);
  if (fixtureMode) url.searchParams.set('familia', 'fixture');
  url.searchParams.set(PERSON_PARAM, rootId);
  return url.toString();
}

interface RenderOptions {
  rootId?: string;
  generations?: GenerationsSetting;
  viewMode?: TreeViewMode;
  trackView?: boolean;
}

function applyDocument(next: FamilyData, focus?: EditorFocus): boolean {
  if (changedElsewhere) {
    editor.showError('A árvore foi alterada em outra aba', [
      'Esta alteração não foi salva, para não apagar o que foi feito lá. Copie o que digitou e recarregue a página.',
    ]);
    return false;
  }

  const updated: FamilyData = {
    ...next,
    meta: { ...next.meta, updatedAt: new Date().toISOString() },
  };

  const validation = validateFamilyData(updated);
  if (!validation.ok) {
    editor.showError(
      'Documento inválido',
      validation.errors.map((issue) => `${issue.path}: ${issue.message}`),
    );
    return false;
  }

  let graph: FamilyGraph;
  try {
    graph = buildFamilyGraph(updated);
  } catch (error) {
    editor.showError('Não foi possível reconstruir a árvore', [errorMessage(error)]);
    return false;
  }

  current = updated;
  view?.updateGraph(graph);
  editor.setDocument(updated, focus);

  if (fixtureMode) {
    editor.setStatus('Alteração aplicada na fixture. O modo de teste não grava no armazenamento local.', 'warning');
    panel.setStatus({
      tone: 'session',
      title: 'Fixture alterada nesta sessão',
      detail: 'Use ?familia=fixture apenas para testes; nada é salvo.',
    });
    return true;
  }

  const saved = documentStore.save(updated);
  unsaved = !saved.ok || !documentStore.persistent;
  refreshBackup();

  if (saved.ok && documentStore.persistent) {
    const moment = formatMoment(saved.savedAt);
    editor.setStatus(`Alteração salva${moment ? ` em ${moment}` : ''}.`, 'ok');
    panel.setStatus({
      tone: 'local',
      title: 'Alterações salvas',
      detail: moment ? `Atualizado em ${moment}.` : 'Documento salvo neste navegador.',
    });
  } else if (saved.ok) {
    editor.setStatus(
      'Alteração aplicada nesta sessão. O armazenamento local não está disponível; recarregar perde a mudança.',
      'warning',
    );
    panel.setStatus({
      tone: 'session',
      title: 'Alterações apenas nesta sessão',
      detail: 'O armazenamento local não está disponível.',
    });
  } else {
    editor.setStatus(`Alteração aplicada, mas não foi salva: ${saved.message}`, 'warning');
    panel.setStatus({
      tone: 'session',
      title: 'Alteração não salva',
      detail: saved.message,
    });
  }

  return true;
}

function render(data: FamilyData, options: RenderOptions = {}): void {
  const graph = buildFamilyGraph(data);
  current = data;
  // Importar ou restaurar troca o documento, mas não o modo escolhido.
  const viewMode = options.viewMode ?? view?.getState().viewMode;
  view?.destroy();
  view = createTreeView(app, graph, {
    rootId: options.rootId,
    generations: options.generations,
    viewMode,
    linkTo: shareLink,
    onStateChange: (state) => {
      syncLocation(state.rootId, 'push');
      if (options.trackView === false) return;
      viewStore.save({
        rootId: state.rootId,
        generations: state.generations,
        viewMode: state.viewMode,
      });
    },
    onToggleEditor: adminMode ? (rootId) => {
      if (editor.isOpen()) editor.close();
      else editor.open({ personId: rootId });
    } : undefined,
    onEditPerson: adminMode ? (personId) => editor.open({ personId }) : undefined,
    onEditUnion: adminMode ? (unionId) => editor.open({ unionId }) : undefined,
  });

  syncLocation(view.getState().rootId, 'replace');
  editor.setDocument(data, { personId: view.getState().rootId });
  if (editor.isOpen()) view.setEditing(true);
  refreshBackup();
}

function exportDocument(redact: boolean): boolean {
  if (!current) return false;

  try {
    const data = redact ? toPublicDocument(current) : current;
    const isPublic = data.meta.redacted === true;
    const filename = exportFileName(data, isPublic ? { suffix: 'sem-privados' } : {});
    downloadText(filename, serializeFamilyData(data));
    if (!redact && !fixtureMode) {
      exportLog.record(data);
      refreshBackup();
    }
    panel.setStatus({
      tone: 'local',
      title: isPublic ? 'Exportado sem dados privados' : 'Documento exportado',
      detail: isPublic ? `${filename}. Não use para substituir o family.json.` : filename,
    });
    return true;
  } catch (error) {
    panel.showError('Falha ao exportar', [errorMessage(error)]);
    return false;
  }
}

function leaveFixtureMode(): void {
  if (!fixtureMode) return;
  fixtureMode = false;
  if (window.location.search) {
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${window.location.hash}`,
    );
  }
}

async function importDocument(file: File): Promise<void> {
  if (importing) return;

  importing = true;
  panel.setBusy(true);

  try {
    const data = upgradeFormerIds(await readFamilyFile(file));
    const losesPrivate = data.meta.redacted === true && !current?.meta.redacted && !fixtureMode;
    const confirmed = await confirmDiscard(
      `Substituir a árvore por ${file.name}`,
      losesPrivate ? ['Este arquivo é uma cópia pública, sem os dados privados e das crianças.'] : [],
    );
    if (!confirmed) return;
    leaveFixtureMode();
    editor.close();
    const saved = documentStore.save(data);
    unsaved = !saved.ok || !documentStore.persistent;
    changedElsewhere = false;
    viewStore.clear();
    render(data, { generations: 'all' });

    if (saved.ok && documentStore.persistent) {
      panel.setStatus({
        tone: 'local',
        title: 'Documento importado',
        detail: `${file.name} · salvo em ${formatMoment(saved.savedAt)}.`,
      });
    } else if (saved.ok) {
      panel.setStatus({
        tone: 'session',
        title: 'Documento importado nesta sessão',
        detail: 'O armazenamento local não está disponível; recarregar a página perde a cópia.',
      });
    } else {
      panel.setStatus({
        tone: 'session',
        title: 'Documento importado nesta sessão',
        detail: `Não foi possível salvar localmente: ${saved.message}`,
      });
    }

    if (data.meta.redacted) panel.setStatus(PUBLIC_COPY_STATUS);
    else panel.close();
  } catch (error) {
    const details =
      error instanceof FamilyImportError && error.issues.length > 0
        ? error.issues.map((issue) => `${issue.path}: ${issue.message}`)
        : [errorMessage(error)];
    panel.showError('Falha ao importar', details.slice(0, 8));
  } finally {
    importing = false;
    panel.setBusy(false);
  }
}

async function resetToOriginal(): Promise<void> {
  if (!(await confirmDiscard('Voltar ao original'))) return;
  try {
    documentStore.clear();
    unsaved = false;
    changedElsewhere = false;
    viewStore.clear();
    editor.close();
    render(loadFamilyData(fixtureMode ? fixtureJson : familyJson), { generations: 'all' });
    panel.setStatus({
      tone: 'session',
      title: fixtureMode ? 'Fixture restaurada' : 'Documento original restaurado',
      detail: documentStore.persistent
        ? 'A cópia local e as preferências de visualização foram removidas.'
        : 'O documento do projeto foi recarregado.',
    });
    panel.close();
  } catch (error) {
    panel.showError('Falha ao voltar ao original', [errorMessage(error)]);
  }
}

async function handleAction(action: DataAction, file?: File): Promise<void> {
  if (action === 'export') {
    exportDocument(false);
    return;
  }
  if (action === 'export-redacted') {
    exportDocument(true);
    return;
  }
  if (action === 'reset') {
    await resetToOriginal();
    return;
  }
  if (action === 'import' && file) {
    await importDocument(file);
  }
}

function readRawDocument(): string | null {
  try {
    return resolvedStorage.storage.getItem(DOCUMENT_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** A cópia ilegível seria sobrescrita na próxima edição; oferece guardá-la antes. */
async function offerDamagedCopy(raw: string): Promise<void> {
  const choice = await panel.ask({
    title: 'Guardar a cópia que não pôde ser aberta?',
    details: ['Ela pode conter alterações suas e talvez seja recuperável.'],
    choices: [
      { value: 'download', label: 'Baixar cópia' },
      { value: 'ignore', label: 'Agora não' },
    ],
  });
  if (choice === 'download') downloadText('arvore-familiar-copia-danificada.json', raw);
}

function boot(): void {
  let storageNotice: string | null = null;
  let damaged: string | null = null;
  let data: FamilyData;
  let rootId: string | undefined;
  let generations: GenerationsSetting = 'all';
  let viewMode: TreeViewMode = 'person';
  let trackView = true;
  let initialStatus: DataStatus;

  if (fixtureMode) {
    data = loadFamilyData(fixtureJson);
    trackView = false;
    initialStatus = {
      tone: 'session',
      title: 'Fixture sintética',
      detail: 'Modo de teste: preferências de visualização não são salvas.',
    };
  } else {
    const stored = documentStore.load();

    if (stored.status === 'ok') {
      data = upgradeFormerIds(stored.document.data);
      initialStatus = {
        tone: 'local',
        title: 'Salvo localmente',
        detail: stored.document.savedAt
          ? `Atualizado em ${formatMoment(stored.document.savedAt)}.`
          : 'Cópia local disponível.',
      };
    } else {
      data = loadFamilyData(familyJson);
      if (stored.status === 'error') {
        storageNotice = stored.message;
        damaged = readRawDocument();
      }
      initialStatus = {
        tone: 'session',
        title: 'Documento original',
        detail: documentStore.persistent
          ? 'Ao editar ou importar um JSON, uma cópia é salva neste navegador.'
          : 'Armazenamento local indisponível; alterações valem só nesta sessão.',
      };
    }

    const storedView = viewStore.load();
    if (storedView.status === 'ok') {
      rootId = resolvePersonId(data, storedView.preferences.rootId) ?? undefined;
      generations = storedView.preferences.generations;
      viewMode = storedView.preferences.viewMode ?? 'person';
    } else if (storedView.status === 'error') {
      console.warn(`Preferências de visualização ignoradas: ${storedView.message}`);
    }
  }

  // Um link compartilhado vale mais que a última visita; id inexistente é ignorado.
  rootId = resolvePersonId(data, personFromUrl()) ?? rootId;

  render(data, { rootId, generations, viewMode, trackView });
  panel.setStatus(data.meta.redacted ? PUBLIC_COPY_STATUS : initialStatus);

  if (storageNotice) {
    panel.showError('Cópia local ignorada', [
      storageNotice,
      'O documento original foi carregado. A cópia será substituída na próxima edição.',
    ]);
    if (adminMode && damaged !== null) void offerDamagedCopy(damaged);
  }
}

function setupDropTarget(): void {
  const onDragOver = (event: DragEvent): void => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    app.classList.add('is-dropping');
  };

  const onDragLeave = (event: DragEvent): void => {
    if (!event.relatedTarget) app.classList.remove('is-dropping');
  };

  const onDrop = (event: DragEvent): void => {
    event.preventDefault();
    app.classList.remove('is-dropping');
    const file = event.dataTransfer?.files?.[0];
    if (file) void importDocument(file);
  };

  const onDragEnd = (): void => {
    app.classList.remove('is-dropping');
  };

  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);
  window.addEventListener('dragend', onDragEnd);
}

try {
  boot();
  if (adminMode) {
    setupDropTarget();
    window.addEventListener('storage', (event) => {
      if (event.key !== DOCUMENT_STORAGE_KEY && event.key !== null) return;
      if (fixtureMode) return;
      changedElsewhere = true;
      panel.showError('A árvore foi alterada em outra aba', [
        'Recarregue esta página antes de continuar editando.',
      ]);
    });
    window.addEventListener('beforeunload', (event) => {
      if (unsaved && currentBackup()?.pending) event.preventDefault();
    });
  }
  window.addEventListener('popstate', () => {
    if (!current) return;
    view?.setRoot(resolvePersonId(current, personFromUrl()) ?? current.meta.rootPersonId);
  });
} catch (error) {
  const pre = document.createElement('pre');
  pre.className = 'load-error';
  pre.textContent = errorMessage(error);
  app.replaceChildren(pre);
  editor.destroy();
  panel.destroy();
}
