import type { PersonId } from '../domain/types';

export interface SearchResult {
  id: PersonId;
  name: string;
  /** Datas, apelidos ou parentesco: distingue pessoas de mesmo nome. */
  context: string;
}

export interface SearchBoxOptions {
  search: (query: string) => SearchResult[];
  onSelect: (id: PersonId) => void;
}

export interface SearchBox {
  element: HTMLElement;
  focus(): void;
}

/** Campo de busca com lista de sugestões, no padrão ARIA combobox. */
export function createSearchBox(options: SearchBoxOptions): SearchBox {
  const root = document.createElement('div');
  root.className = 'search';

  const input = document.createElement('input');
  input.className = 'search__input';
  input.type = 'search';
  input.placeholder = 'Buscar por nome ou apelido';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-label', 'Buscar pessoa por nome ou apelido');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'search-results');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-keyshortcuts', '/');

  const list = document.createElement('ul');
  list.className = 'search__results';
  list.id = 'search-results';
  list.hidden = true;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Pessoas encontradas');

  const status = document.createElement('p');
  status.className = 'search__status';
  status.setAttribute('role', 'status');
  status.hidden = true;

  root.append(input, list, status);

  let results: SearchResult[] = [];
  let active = 0;

  const highlight = (index: number): void => {
    active = index;
    [...list.children].forEach((item, position) => {
      item.setAttribute('aria-selected', String(position === active));
      if (position === active) {
        input.setAttribute('aria-activedescendant', item.id);
        item.scrollIntoView({ block: 'nearest' });
      }
    });
  };

  const close = (): void => {
    list.hidden = true;
    status.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };

  const choose = (result: SearchResult): void => {
    input.value = '';
    results = [];
    close();
    options.onSelect(result.id);
  };

  const refresh = (): void => {
    const query = input.value;
    results = options.search(query);
    close();
    if (!query.trim()) return;
    if (results.length === 0) {
      status.textContent = 'Nenhuma pessoa encontrada.';
      status.hidden = false;
      return;
    }
    list.replaceChildren(
      ...results.map((result, index) => {
        const item = document.createElement('li');
        item.className = 'search__result';
        item.id = `search-result-${index}`;
        item.setAttribute('role', 'option');
        const name = document.createElement('span');
        name.className = 'search__name';
        name.textContent = result.name;
        item.append(name);
        if (result.context) {
          const context = document.createElement('span');
          context.className = 'search__context';
          context.textContent = result.context;
          item.append(context);
        }
        // Mantém o foco no campo até a escolha terminar.
        item.addEventListener('pointerdown', (event) => event.preventDefault());
        item.addEventListener('click', () => choose(result));
        return item;
      }),
    );
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    highlight(0);
  };

  input.addEventListener('input', refresh);
  input.addEventListener('focus', refresh);
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (input.value) {
        input.value = '';
        refresh();
      } else {
        input.blur();
      }
      return;
    }
    if (list.hidden || results.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      highlight((active + step + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const result = results[active];
      if (result) choose(result);
    }
  });

  return {
    element: root,
    focus: () => {
      input.focus();
      input.select();
    },
  };
}
