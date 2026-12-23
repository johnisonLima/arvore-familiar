export type DataAction = 'export' | 'export-redacted' | 'import' | 'reset';

export type DataStatusTone = 'local' | 'session' | 'error';

export interface DataStatus {
  tone: DataStatusTone;
  title: string;
  detail?: string;
}

export interface PanelQuestion {
  title: string;
  details: string[];
  /** A primeira opção recebe o foco: deve ser a mais segura. */
  choices: Array<{ value: string; label: string; danger?: boolean }>;
}

export interface BackupNotice {
  title: string;
  detail: string;
  /** Marca o botão "Dados" enquanto houver trabalho guardado só no navegador. */
  attention: boolean;
}

export interface DataPanelOptions {
  onAction(action: DataAction, file?: File): void;
  enabled?: boolean;
}

export interface DataPanel {
  setStatus(status: DataStatus): void;
  showError(title: string, details?: string[]): void;
  setBusy(busy: boolean): void;
  setBackup(notice: BackupNotice | null): void;
  /** Pergunta no próprio painel; fechar o painel responde `null`. */
  ask(question: PanelQuestion): Promise<string | null>;
  close(): void;
  destroy(): void;
}

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

export function createDataPanel(options: DataPanelOptions): DataPanel {
  const panel = element('section', 'data-panel');
  panel.setAttribute('aria-label', 'Documento e dados');

  const body = element('div', 'data-panel__body');
  body.id = 'data-panel-body';
  body.hidden = true;

  const heading = element('p', 'data-panel__heading', 'Documento');
  const statusRow = element('p', 'data-panel__status');
  statusRow.setAttribute('aria-live', 'polite');
  const statusDot = element('span', 'data-panel__dot data-panel__dot--session');
  const statusText = element('span', 'data-panel__status-text', 'Documento original');
  statusRow.append(statusDot, statusText);

  const detail = element('p', 'data-panel__detail');
  detail.hidden = true;

  const actions = element('div', 'data-panel__actions');
  const actionButtons: HTMLButtonElement[] = [];

  const actionButton = (
    label: string,
    action: Exclude<DataAction, 'import'>,
    className?: string,
  ): HTMLButtonElement => {
    const button = element('button', `data-panel__action${className ? ` ${className}` : ''}`, label);
    button.type = 'button';
    button.addEventListener('click', () => options.onAction(action));
    actions.append(button);
    actionButtons.push(button);
    return button;
  };

  actionButton('Exportar JSON', 'export');
  actionButton('Exportar sem privados', 'export-redacted');

  const input = element('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.hidden = true;

  const importButton = element('button', 'data-panel__action', 'Importar JSON');
  importButton.type = 'button';
  importButton.addEventListener('click', () => {
    input.value = '';
    input.click();
  });
  actions.append(importButton);
  actionButtons.push(importButton);

  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) options.onAction('import', file);
    input.value = '';
  });

  actionButton('Voltar ao original', 'reset', 'is-danger');

  const backup = element('div', 'data-panel__backup');
  backup.hidden = true;
  const question = element('div', 'data-panel__question');
  question.hidden = true;
  question.setAttribute('role', 'group');
  let answer: ((value: string | null) => void) | null = null;
  let attention = false;

  const settle = (value: string | null): void => {
    const resolve = answer;
    if (!resolve) return;
    answer = null;
    question.hidden = true;
    question.replaceChildren();
    resolve(value);
  };

  const error = element('div', 'data-panel__error');
  error.hidden = true;
  error.setAttribute('role', 'alert');

  const toggle = element('button', 'data-panel__toggle', '▤ Dados');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', body.id);
  toggle.title = 'Importar, exportar ou restaurar o documento';

  body.append(heading, statusRow, detail, backup, question, actions, error, input);
  panel.append(body, toggle);
  panel.hidden = options.enabled === false;
  document.body.append(panel);

  const renderToggle = (): void => {
    toggle.textContent = `${body.hidden ? '▤' : '▾'} Dados`;
    toggle.classList.toggle('needs-attention', attention);
    if (attention) toggle.append(element('span', 'data-panel__badge', 'não exportado'));
  };

  const setOpen = (open: boolean): void => {
    body.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    panel.classList.toggle('is-open', open);
    renderToggle();
    if (!open) settle(null);
  };

  toggle.addEventListener('click', () => setOpen(body.hidden !== false));

  const onDocumentPointerDown = (event: PointerEvent): void => {
    if (body.hidden) return;
    const target = event.target;
    if (target instanceof Node && panel.contains(target)) return;
    setOpen(false);
  };

  const onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || body.hidden) return;
    setOpen(false);
    toggle.focus();
  };

  document.addEventListener('pointerdown', onDocumentPointerDown);
  document.addEventListener('keydown', onDocumentKeyDown);

  return {
    setStatus(status: DataStatus): void {
      statusDot.className = `data-panel__dot data-panel__dot--${status.tone}`;
      statusText.textContent = status.title;
      detail.textContent = status.detail ?? '';
      detail.hidden = !status.detail;
      if (status.tone !== 'error') {
        error.hidden = true;
        error.replaceChildren();
      }
    },

    showError(title: string, details: string[] = []): void {
      statusDot.className = 'data-panel__dot data-panel__dot--error';
      statusText.textContent = title;
      detail.hidden = true;
      error.hidden = false;
      error.replaceChildren(
        ...details.map((line) => element('p', 'data-panel__error-line', line)),
      );
      setOpen(true);
    },

    setBusy(busy: boolean): void {
      panel.classList.toggle('is-busy', busy);
      panel.setAttribute('aria-busy', String(busy));
      for (const button of actionButtons) button.disabled = busy;
    },

    setBackup(notice: BackupNotice | null): void {
      attention = notice?.attention === true;
      backup.hidden = notice === null;
      backup.classList.toggle('needs-attention', attention);
      backup.replaceChildren(
        ...(notice
          ? [
              element('p', 'data-panel__backup-title', notice.title),
              element('p', 'data-panel__backup-detail', notice.detail),
            ]
          : []),
      );
      renderToggle();
    },

    ask({ title, details, choices }: PanelQuestion): Promise<string | null> {
      settle(null);
      const buttons = choices.map(({ value, label, danger }) => {
        const button = element('button', `data-panel__action${danger ? ' is-danger' : ''}`, label);
        button.type = 'button';
        button.addEventListener('click', () => settle(value));
        return button;
      });
      const row = element('div', 'data-panel__choices');
      row.append(...buttons);
      question.setAttribute('aria-label', title);
      question.replaceChildren(
        element('p', 'data-panel__backup-title', title),
        ...details.map((line) => element('p', 'data-panel__backup-detail', line)),
        row,
      );
      question.hidden = false;
      setOpen(true);
      buttons[0]?.focus();
      return new Promise((resolve) => {
        answer = resolve;
      });
    },

    close(): void {
      setOpen(false);
    },

    destroy(): void {
      settle(null);
      document.removeEventListener('pointerdown', onDocumentPointerDown);
      document.removeEventListener('keydown', onDocumentKeyDown);
      panel.remove();
    },
  };
}
