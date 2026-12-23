import { getParentUnions, parentsOf, spousesOf, type FamilyGraph } from '../domain/graph';
import { findDescentPath } from '../domain/path';
import { searchPeople } from '../domain/search';
import type { PersonId, Union } from '../domain/types';
import {
  buildTreeLayout,
  type LayoutEdge,
  type LayoutCard,
  type LayoutNode,
  type LayoutPartner,
  type LayoutSwitcher,
  type LayoutUnion,
  type TreeLayout,
  type TreeViewMode,
} from '../layout/tree';
import { childCountLabel, firstName, initials, lifespan, unionMeta, unionStatusLabel } from './format';
import {
  edgeInRect,
  nodeInRect,
  unionRect,
  viewportRect,
  type WorldRect,
} from './culling';
import { createSearchBox, type SearchResult } from './search-box';
import { findDirectionalNode, type NavigationDirection } from './navigation';

const SVG_NS = 'http://www.w3.org/2000/svg';

const MIN_ZOOM = 0.16;
const MAX_ZOOM = 2.6;
const FIT_MAX_ZOOM = 1.35;
const COMPACT_MAX = 0.62;
const MEDIUM_MAX = 0.95;

/** Acima disso, só os cartões próximos da viewport viram DOM. */
const CULL_THRESHOLD = 120;
/** Margem de tela mantida renderizada além da borda. */
const CULL_MARGIN = 420;
const WHEEL_SETTLE_MS = 180;
const FOUND_HIGHLIGHT_MS = 2600;
const PERF_ENABLED = new URLSearchParams(window.location.search).has('debug');

export type GenerationsSetting = number | 'all';
export type { TreeViewMode };

export interface TreeViewState {
  rootId: PersonId;
  generations: GenerationsSetting;
  viewMode: TreeViewMode;
}

export interface TreeViewOptions {
  rootId?: PersonId;
  generations?: GenerationsSetting;
  viewMode?: TreeViewMode;
  /** Chamado quando o usuário reenraíza, muda as gerações ou o modo de visualização. */
  onStateChange?: (state: TreeViewState) => void;
  /** Endereço que abre a árvore já na pessoa; sem ele, não há botão de copiar. */
  linkTo?: (rootId: PersonId) => string;
  /** Abre/fecha o editor pelo botão do HUD, recebendo a raiz atual. */
  onToggleEditor?: (rootId: PersonId) => void;
  /** Clique num cartão enquanto o modo de edição está ativo. */
  onEditPerson?: (personId: PersonId) => void;
  /** Clique numa barra de união enquanto o modo de edição está ativo. */
  onEditUnion?: (unionId: string) => void;
}

export interface TreeView {
  setRoot(personId: PersonId): void;
  setGenerations(value: GenerationsSetting): void;
  setEditing(editing: boolean): void;
  updateGraph(graph: FamilyGraph): void;
  getState(): TreeViewState;
  focusEditButton(): void;
  home(): void;
  fit(): void;
  zoomBy(factor: number): void;
  destroy(): void;
}

interface Camera {
  x: number;
  y: number;
  z: number;
}

interface Flight {
  from: Camera;
  to: Camera;
  start: number;
  duration: number;
}

interface PointerPosition {
  x: number;
  y: number;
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

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const easeInOutCubic = (value: number): number =>
  value < 0.5 ? 4 * value * value * value : 1 - (-2 * value + 2) ** 3 / 2;

const edgePath = (edge: LayoutEdge): string => {
  const distance = Math.max(1, edge.toY - edge.fromY);
  const firstControl = edge.fromY + Math.max(20, distance * 0.44);
  const secondControl = edge.toY - Math.max(16, distance * 0.32);
  if (edge.trunkY !== undefined) {
    const bend = (edge.trunkY + edge.toY) / 2;
    return `M ${edge.fromX} ${edge.fromY} L ${edge.fromX} ${edge.trunkY} C ${edge.fromX} ${bend}, ${edge.toX} ${bend}, ${edge.toX} ${edge.toY}`;
  }
  return `M ${edge.fromX} ${edge.fromY} C ${edge.fromX} ${firstControl}, ${edge.toX} ${secondControl}, ${edge.toX} ${edge.toY}`;
};

export function createTreeView(
  host: HTMLElement,
  initialGraph: FamilyGraph,
  options: TreeViewOptions = {},
): TreeView {
  let graph = initialGraph;
  let metaRootId = graph.data.meta.rootPersonId;
  let editing = false;
  let rootId =
    options.rootId && graph.persons.has(options.rootId) ? options.rootId : metaRootId;
  let generations: GenerationsSetting = options.generations ?? 'all';
  let layout: TreeLayout;

  const prefersReducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  host.classList.add('tree-app');
  host.replaceChildren();

  const skipLink = element('a', 'skip-link', 'Pular para a árvore');
  skipLink.href = '#tree-stage';

  const stage = element('div', 'tree-stage');
  stage.id = 'tree-stage';
  stage.tabIndex = 0;
  stage.setAttribute('role', 'region');
  stage.setAttribute('aria-label', 'Árvore familiar interativa');

  const dotsNear = element('div', 'tree-dots tree-dots--near');
  const dotsFar = element('div', 'tree-dots tree-dots--far');
  const world = element('div', 'tree-world');
  const vignette = element('div', 'tree-vignette');
  stage.append(dotsNear, dotsFar, world, vignette);

  const hud = element('header', 'hud');
  const eyebrow = element('p', 'hud__eyebrow', graph.data.meta.title);
  const name = element('h1', 'hud__name');
  const meta = element('p', 'hud__meta');
  const stats = element('p', 'hud__stats');
  const actions = element('div', 'hud__actions');
  const moreMenu = element('details', 'hud__more');
  moreMenu.open = !window.matchMedia('(max-width: 640px)').matches;
  const moreSummary = element('summary', 'hud__more-summary', 'Mais');
  const moreActions = element('div', 'hud__more-actions');

  const homeButton = element('button', 'hud__button', '⌂ Início');
  homeButton.type = 'button';
  homeButton.title = 'Voltar à raiz original';

  const parentsWrap = element('span', 'hud__parents');

  const linkButton = element('button', 'hud__button', 'Copiar link');
  linkButton.type = 'button';
  linkButton.title = 'Copiar o link desta pessoa';
  linkButton.hidden = !options.linkTo;

  const searchBox = createSearchBox({ search: searchResults, onSelect: goToPerson });

  const generationsLabel = element('label', 'hud__label', 'Gerações');
  const generationsSelect = element('select', 'hud__select');
  for (const value of [2, 3, 4, 5]) {
    const option = element('option', undefined, String(value));
    option.value = String(value);
    generationsSelect.append(option);
  }
  const allOption = element('option', undefined, 'Todas');
  allOption.value = 'all';
  generationsSelect.append(allOption);
  generationsSelect.value = String(generations);
  generationsLabel.append(generationsSelect);

  const editButton = element('button', 'hud__button hud__button--edit', '✎ Editar');
  editButton.type = 'button';
  editButton.title = 'Editar pessoas, uniões e filhos';
  editButton.setAttribute('aria-pressed', 'false');
  editButton.hidden = !options.onToggleEditor;

  const viewModeLabel = element('label', 'hud__label hud__view-mode', 'Visualização');
  const viewModeSelect = element('select', 'hud__select');
  for (const [value, label] of [['person', 'Pessoa'], ['relationship', 'Relacionamento']]) {
    const option = element('option', undefined, label);
    option.value = value;
    viewModeSelect.append(option);
  }
  viewModeSelect.value = options.viewMode ?? 'person';
  viewModeLabel.append(viewModeSelect);
  const primaryControls = element('div', 'hud__primary-actions');
  primaryControls.append(viewModeLabel);
  moreActions.append(homeButton, parentsWrap, linkButton, editButton, generationsLabel);
  moreMenu.append(moreSummary, moreActions);
  actions.append(primaryControls, moreMenu);
  hud.append(eyebrow, name, meta, stats, searchBox.element, actions);

  const controls = element('div', 'tree-controls');
  const zoomInButton = element('button', 'tree-control', '+');
  zoomInButton.type = 'button';
  zoomInButton.title = 'Aproximar';
  zoomInButton.setAttribute('aria-label', 'Aproximar');
  const zoomOutButton = element('button', 'tree-control', '−');
  zoomOutButton.type = 'button';
  zoomOutButton.title = 'Afastar';
  zoomOutButton.setAttribute('aria-label', 'Afastar');
  const fitButton = element('button', 'tree-control', '⤢');
  fitButton.type = 'button';
  fitButton.title = 'Enquadrar toda a árvore';
  fitButton.setAttribute('aria-label', 'Enquadrar toda a árvore');
  controls.append(zoomInButton, zoomOutButton, fitButton);

  const hint = element(
    'p',
    'tree-hint',
    'Role para aproximar · arraste para mover · setas navegam entre cartões · clique num cartão para reenraizar',
  );
  hint.id = 'tree-hint';
  stage.setAttribute('aria-describedby', hint.id);

  const announcer = element('p', 'sr-only');
  announcer.setAttribute('role', 'status');
  announcer.setAttribute('aria-live', 'polite');
  announcer.setAttribute('aria-atomic', 'true');

  const perf = element('output', 'tree-perf');
  perf.hidden = !PERF_ENABLED;
  perf.setAttribute('aria-hidden', 'true');

  host.append(skipLink, stage, hud, controls, hint, announcer, perf);

  let cam: Camera = { x: 0, y: 0, z: 0.5 };
  let targetZoom = cam.z;
  let anchor: PointerPosition = {
    x: window.innerWidth / 2,
    y: window.innerHeight / 2,
  };
  let flight: Flight | null = null;
  let frameRequest = 0;
  let hasInteracted = false;
  let hiddenHint = false;
  let hintTimer = 0;
  let swapTimer = 0;
  let settleTimer = 0;
  let cullTimer = 0;
  let cameraFrame = 0;
  /** Chave do cartão na ordem de tabulação (o id, para pessoas da linhagem). */
  let navFocusId: string | null = rootId;
  let cameraMoving = false;
  let viewMode: TreeViewMode = options.viewMode ?? 'person';
  const collapsedUnions = new Set<string>();
  /** Escolhas feitas na etiqueta ⇄; valem só até recarregar a página. */
  const activeUnions = new Map<PersonId, string>();
  let relationMenu: HTMLElement | null = null;
  const photoCache = new Map<string, { source: string; photo: HTMLImageElement }>();
  const brokenPhotos = new Set<string>();
  /** Cartão ou união destacados depois de uma busca. */
  let found: { cardKey?: string; unionId?: string } | null = null;
  let foundTimer = 0;
  let linkTimer = 0;
  layout = buildLayout();
  host.classList.toggle('is-relationship-view', viewMode === 'relationship');

  const pointers = new Map<number, PointerPosition>();
  let dragDistance = 0;

  function buildLayout(): TreeLayout {
    return buildTreeLayout(graph, rootId, {
      viewMode,
      activeUnions,
      maxGenerations: generations === 'all' ? undefined : generations,
      collapsedUnions,
    });
  }

  function personOf(personId: PersonId) {
    const person = graph.persons.get(personId);
    if (!person) throw new Error(`Pessoa não encontrada: ${personId}`);
    return person;
  }

  function unionOf(unionId: string): Union {
    const union = graph.unions.get(unionId);
    if (!union) throw new Error(`União não encontrada: ${unionId}`);
    return union;
  }

  function applyCamera(): void {
    world.style.transform = `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.z})`;

    const lod = cam.z < COMPACT_MAX ? 'compact' : cam.z < MEDIUM_MAX ? 'medium' : 'full';
    if (world.dataset.lod !== lod) world.dataset.lod = lod;

    const logarithmic = Math.log2(cam.z);
    const fraction = logarithmic - Math.floor(logarithmic);
    const nearSize = 48 * 2 ** fraction;
    const farSize = nearSize / 2;

    dotsNear.style.backgroundSize = `${nearSize}px ${nearSize}px`;
    dotsNear.style.backgroundPosition = `${cam.x % nearSize}px ${cam.y % nearSize}px`;
    dotsNear.style.opacity = String(1 - fraction);

    dotsFar.style.backgroundSize = `${farSize}px ${farSize}px`;
    dotsFar.style.backgroundPosition = `${cam.x % farSize}px ${cam.y % farSize}px`;
    dotsFar.style.opacity = String(fraction);
  }

  function requestFrame(): void {
    if (frameRequest === 0) frameRequest = window.requestAnimationFrame(tick);
  }

  function tick(now: number): void {
    frameRequest = 0;

    if (flight) {
      const { from, to, start, duration } = flight;
      const progress = duration <= 0 ? 1 : clamp((now - start) / duration, 0, 1);
      const eased = easeInOutCubic(progress);

      cam.z = from.z * (to.z / from.z) ** eased;
      cam.x = from.x + (to.x - from.x) * eased;
      cam.y = from.y + (to.y - from.y) * eased;
      targetZoom = cam.z;

      if (progress >= 1) {
        flight = null;
        cameraMoving = false;
        setMoving(false);
        scheduleCull();
      }
      applyCamera();
      if (flight) requestFrame();
      return;
    }

    const distance = Math.log(targetZoom / cam.z);
    if (Math.abs(distance) > 0.0005) {
      cameraMoving = true;
      const nextZoom = cam.z * Math.exp(distance * 0.22);
      const ratio = nextZoom / cam.z;
      cam.x = anchor.x - (anchor.x - cam.x) * ratio;
      cam.y = anchor.y - (anchor.y - cam.y) * ratio;
      cam.z = nextZoom;
      applyCamera();
      requestFrame();
    } else if (cameraMoving) {
      cameraMoving = false;
      setMoving(false);
      scheduleCull(WHEEL_SETTLE_MS);
    }
  }

  function flyTo(target: Camera, duration = 650): void {
    flight = { from: { ...cam }, to: target, start: performance.now(), duration };
    targetZoom = target.z;
    cameraMoving = true;
    setMoving(true);
    // Em árvores grandes, mantém renderizados os cartões do destino durante o voo.
    if (layout.cards.length > CULL_THRESHOLD) renderWorld();
    requestFrame();
  }

  function computeFit(): Camera {
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const padding = Math.min(110, Math.max(40, Math.min(viewportWidth, viewportHeight) * 0.1));
    const zoom = clamp(
      Math.min(
        (viewportWidth - padding * 2) / layout.width,
        (viewportHeight - padding * 2) / layout.height,
        FIT_MAX_ZOOM,
      ),
      MIN_ZOOM,
      MAX_ZOOM,
    );

    return {
      x: (viewportWidth - layout.width * zoom) / 2,
      y: (viewportHeight - layout.height * zoom) / 2,
      z: zoom,
    };
  }

  function computeFocus(): Camera {
    const rootNode = layout.byId.get(layout.rootId);
    if (!rootNode) return computeFit();

    const spouse = rootNode.unions[0]?.partners[0];
    return frameRect({
      x: rootNode.cardX,
      y: rootNode.cardY,
      width: spouse
        ? Math.max(rootNode.cardWidth, spouse.cardX + spouse.cardWidth - rootNode.cardX)
        : rootNode.cardWidth,
      height: rootNode.cardHeight,
    });
  }

  /** Câmera que mostra o retângulo em zoom de leitura, sem ficar sob o painel. */
  function frameRect(rect: { x: number; y: number; width: number; height: number }): Camera {
    const zoom = clamp(Math.max(computeFit().z, 0.95), MIN_ZOOM, 1.15);
    const halfWidth = (rect.width * zoom) / 2;
    const halfHeight = (rect.height * zoom) / 2;
    let screenX = window.innerWidth / 2;
    let screenY = window.innerHeight * 0.38;

    const margin = 20;
    const panel = hud.getBoundingClientRect();
    const clearLeft = panel.right + margin;
    const clearTop = panel.bottom + margin;
    if (screenX - halfWidth < clearLeft && screenY - halfHeight < clearTop) {
      // Ao lado do painel, se couber antes dos botões de zoom; senão, abaixo.
      const rightLimit = controls.getBoundingClientRect().left - margin;
      if (clearLeft + halfWidth * 2 <= rightLimit) screenX = clearLeft + halfWidth;
      else screenY = clearTop + halfHeight;
    }

    return {
      x: screenX - (rect.x + rect.width / 2) * zoom,
      y: screenY - (rect.y + rect.height / 2) * zoom,
      z: zoom,
    };
  }

  function focusRoot(animate = true): void {
    const target = computeFocus();
    hasInteracted = false;
    anchor = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    if (animate && !prefersReducedMotion) {
      flyTo(target, 650);
    } else {
      flight = null;
      cam = { ...target };
      targetZoom = target.z;
      applyCamera();
      scheduleCull();
    }
  }

  function fit(animate = true): void {
    const target = computeFit();
    hasInteracted = false;
    anchor = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    if (animate && !prefersReducedMotion) {
      flyTo(target, 650);
    } else {
      flight = null;
      cam = { ...target };
      targetZoom = target.z;
      applyCamera();
      scheduleCull();
    }
  }

  function zoomBy(factor: number): void {
    hideHint();
    hasInteracted = true;
    flight = null;
    setMoving(true);
    targetZoom = clamp(targetZoom * factor, MIN_ZOOM, MAX_ZOOM);
    anchor = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    requestFrame();
  }

  function hideHint(): void {
    if (hiddenHint) return;
    hiddenHint = true;
    window.clearTimeout(hintTimer);
    hint.classList.add('is-hidden');
  }

  function swapTo(update: () => void): void {
    window.clearTimeout(swapTimer);
    host.classList.add('is-swapping');
    swapTimer = window.setTimeout(() => {
      update();
      host.classList.remove('is-swapping');
    }, 150);
  }

  /** Sobe de um filho para o genitor, mostrando a união em que o filho nasceu. */
  function goToParent(parentId: PersonId, childId: PersonId): void {
    const [birthUnion] = getParentUnions(graph, childId);
    if (birthUnion) {
      activeUnions.set(parentId, birthUnion.id);
      collapsedUnions.delete(birthUnion.id);
    }
    reRoot(parentId);
  }

  function searchResults(query: string): SearchResult[] {
    return searchPeople(graph, query).map((person) => {
      const parents = parentsOf(graph, person.id).map((parent) => firstName(parent.name));
      const spouses = spousesOf(graph, person.id).map((spouse) => firstName(spouse.name));
      const child = person.sex === 'M' ? 'filho' : person.sex === 'F' ? 'filha' : 'filho(a)';
      const kinship =
        parents.length > 0
          ? `${child} de ${parents.join(' e ')}`
          : spouses.length > 0
            ? `cônjuge de ${spouses.join(' e ')}`
            : '';
      return {
        id: person.id,
        name: person.name,
        context: [person.aliases?.join(', '), lifespan(person), kinship]
          .filter(Boolean)
          .join(' · '),
      };
    });
  }

  /** Onde a pessoa está desenhada: num cartão ou, no modo Pessoa, numa barra. */
  function locate(personId: PersonId) {
    const card =
      layout.cards.find((item) => item.key === personId) ??
      layout.cards.find((item) => item.personId === personId);
    if (card) {
      const { cardX: x, cardY: y, cardWidth: width, cardHeight: height } = card;
      return { cardKey: card.key, rect: { x, y, width, height } };
    }
    for (const node of layout.nodes) {
      const union = node.unions.find((item) => item.partnerIds.includes(personId));
      if (!union) continue;
      const { cardX: x, cardY: y, cardWidth: width } = node;
      return {
        cardKey: node.personId,
        unionId: union.unionId,
        rect: { x, y, width, height: union.barY + union.barHeight - y },
      };
    }
    return null;
  }

  /**
   * Leva até a pessoa sem trocar de árvore quando ela já pertence a esta:
   * abre uniões inativas, ramos recolhidos e gerações ocultas no caminho.
   */
  function goToPerson(personId: PersonId): void {
    hideHint();
    let target = locate(personId);

    if (!target) {
      const path = findDescentPath(graph, rootId, personId);
      if (path) {
        for (const step of path) {
          activeUnions.set(step.personId, step.unionId);
          collapsedUnions.delete(step.unionId);
        }
        layout = buildLayout();
        target = locate(personId);
        if (!target && generations !== 'all') {
          generations = 'all';
          generationsSelect.value = 'all';
          notifyState();
          layout = buildLayout();
          target = locate(personId);
        }
      }
    }

    if (!target) {
      reRoot(personId, true);
      return;
    }

    const { cardKey, unionId, rect } = target;
    markFound(unionId ? { unionId } : { cardKey });
    navFocusId = cardKey;
    const camera = frameRect(rect);
    hasInteracted = true;
    anchor = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    if (prefersReducedMotion) {
      flight = null;
      cam = { ...camera };
      targetZoom = camera.z;
      applyCamera();
    } else {
      flyTo(camera, 650);
    }
    renderWorld();
    updateHud();
    focusPersonCard(cardKey, true);
    announce(`${personOf(personId).name} em destaque na árvore.`);
  }

  function markFound(next: { cardKey?: string; unionId?: string }): void {
    found = next;
    window.clearTimeout(foundTimer);
    foundTimer = window.setTimeout(() => {
      found = null;
      for (const item of world.querySelectorAll('.is-found')) item.classList.remove('is-found');
    }, FOUND_HIGHLIGHT_MS);
  }

  async function copyLink(): Promise<void> {
    const link = options.linkTo?.(rootId);
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      linkButton.textContent = '✓ Link copiado';
      announce('Link copiado.');
      window.clearTimeout(linkTimer);
      linkTimer = window.setTimeout(() => {
        linkButton.textContent = 'Copiar link';
      }, 2000);
    } catch {
      // Sem permissão de área de transferência: o link fica pronto para copiar.
      window.prompt('Copie o link:', link);
    }
  }

  function reRoot(personId: PersonId, highlight = false): void {
    if (!graph.persons.has(personId) || personId === rootId) return;
    hideHint();
    rootId = personId;
    navFocusId = personId;
    if (highlight) markFound({ cardKey: personId });
    notifyState();

    swapTo(() => {
      layout = buildLayout();
      renderWorld();
      updateHud();
      const target = computeFocus();
      flight = null;
      cam = { ...target };
      targetZoom = target.z;
      hasInteracted = false;
      anchor = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      applyCamera();
      scheduleCull();
      if (highlight) focusPersonCard(personId, true);
      announceRoot();
    });
  }

  function setGenerations(value: GenerationsSetting): void {
    if (value === generations) return;
    hideHint();
    generations = value;
    generationsSelect.value = String(value);
    notifyState();
    layout = buildLayout();
    if (navFocusId && !cardOf(navFocusId)) navFocusId = rootId;
    renderWorld();
    updateHud();
    focusRoot(false);
    scheduleCull();
    announceRoot();
  }

  function setViewMode(value: TreeViewMode): void {
    if (value === viewMode) return;
    hideHint();
    viewMode = value;
    viewModeSelect.value = value;
    host.classList.toggle('is-relationship-view', viewMode === 'relationship');
    notifyState();
    layout = buildLayout();
    if (navFocusId && !cardOf(navFocusId)) navFocusId = rootId;
    renderWorld();
    updateHud();
    focusRoot(false);
    announceRoot();
  }

  function notifyState(): void {
    options.onStateChange?.({ rootId, generations, viewMode });
  }

  function cardOf(key: string): LayoutCard | undefined {
    return layout.cards.find((card) => card.key === key);
  }

  function announceRoot(): void {
    const root = graph.persons.get(rootId);
    if (!root) return;
    const people = layout.peopleCount === 1 ? '1 pessoa' : `${layout.peopleCount} pessoas`;
    const unions = layout.unionCount === 1 ? '1 união' : `${layout.unionCount} uniões`;
    announce(`Raiz: ${root.name}. ${people}, ${unions}.`);
  }

  function setEditing(value: boolean): void {
    if (editing === value) return;
    editing = value;
    host.classList.toggle('is-editing', editing);
    editButton.textContent = editing ? '✓ Editando' : '✎ Editar';
    editButton.setAttribute('aria-pressed', String(editing));
    renderWorld();
    updateHud();
  }

  function updateGraph(nextGraph: FamilyGraph): void {
    const previousRoot = rootId;
    graph = nextGraph;
    metaRootId = graph.data.meta.rootPersonId;

    if (!graph.persons.has(rootId)) {
      const fallback = graph.persons.has(metaRootId)
        ? metaRootId
        : [...graph.persons.keys()].sort()[0];
      if (fallback) rootId = fallback;
    }

    layout = buildLayout();
    if (!navFocusId || !cardOf(navFocusId)) navFocusId = rootId;
    renderWorld();
    updateHud();
    applyCamera();
    scheduleCull();
    notifyState();
    if (rootId !== previousRoot) announceRoot();
  }

  function home(): void {
    if (rootId !== metaRootId) reRoot(metaRootId);
    else focusRoot(true);
  }

  function updateHud(): void {
    const root = personOf(rootId);
    name.textContent = root.name;

    const details = [lifespan(root), root.aliases?.join(', ')].filter(Boolean);
    meta.textContent = details.join(' · ') || 'Sem datas registradas';

    const hiddenCount = layout.hiddenPeopleCount;
    const hidden =
      hiddenCount > 0
        ? ` · ${hiddenCount} não ${hiddenCount === 1 ? 'exibido' : 'exibidos'}`
        : '';
    const peopleLabel = layout.peopleCount === 1 ? '1 pessoa' : `${layout.peopleCount} pessoas`;
    const unionsLabel = layout.unionCount === 1 ? '1 união' : `${layout.unionCount} uniões`;
    const generationsLabelText =
      layout.generations === 1 ? '1 geração' : `${layout.generations} gerações`;
    stats.textContent = `${peopleLabel} · ${unionsLabel} · ${generationsLabelText}${hidden}`;

    parentsWrap.replaceChildren();
    const parents = parentsOf(graph, rootId);
    if (parents.length > 0) {
      const label = element('span', 'hud__parents-label', 'Subir');
      parentsWrap.append(label);
      for (const parent of parents) {
        const button = element('button', 'hud__button', `↑ ${firstName(parent.name)}`);
        button.type = 'button';
        button.title = `Reenraizar em ${parent.name}`;
        button.addEventListener('click', () => goToParent(parent.id, rootId));
        parentsWrap.append(button);
      }
    }

    // No modo Pessoa o cônjuge não tem cartão para clicar.
    const spouses = viewMode === 'person' ? spousesOf(graph, rootId) : [];
    if (spouses.length > 0) {
      parentsWrap.append(
        element('span', 'hud__parents-label', spouses.length === 1 ? 'Cônjuge' : 'Cônjuges'),
      );
      for (const spouse of spouses) {
        const button = element('button', 'hud__button', `♥ ${firstName(spouse.name)}`);
        button.type = 'button';
        button.title = `Reenraizar em ${spouse.name}`;
        button.addEventListener('click', () => reRoot(spouse.id));
        parentsWrap.append(button);
      }
    }
  }

  function renderWorld(): void {
    // A etiqueta que abriu o menu está prestes a ser recriada.
    if (relationMenu && !relationMenu.contains(document.activeElement)) closeRelationMenu();
    const started = PERF_ENABLED ? performance.now() : 0;
    const shouldCull = layout.cards.length > CULL_THRESHOLD;
    const rect = shouldCull ? currentRenderRect() : null;
    const nodes = rect ? layout.nodes.filter((node) => nodeInRect(node, rect)) : layout.nodes;
    const edges = rect ? layout.edges.filter((edge) => edgeInRect(edge, rect)) : layout.edges;

    const active = document.activeElement;
    const previousFocus =
      active instanceof HTMLElement && world.contains(active)
        ? {
            cardKey: active.closest<HTMLElement>('[data-card-key]')?.dataset.cardKey ?? null,
            unionId: active.closest<HTMLElement>('[data-union-id]')?.dataset.unionId ?? null,
            relationsOf:
              active.closest<HTMLElement>('[data-relations-of]')?.dataset.relationsOf ?? null,
            parentsOf: active.closest<HTMLElement>('[data-parents-of]')?.dataset.parentsOf ?? null,
          }
        : null;
    const focusedCardKey = previousFocus?.cardKey ?? null;
    const focusedUnionId = previousFocus?.unionId ?? null;

    const child = document.createDocumentFragment();
    world.replaceChildren();
    world.style.width = `${layout.width}px`;
    world.style.height = `${layout.height}px`;

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.classList.add('tree-edges');
    svg.setAttribute('width', String(layout.width));
    svg.setAttribute('height', String(layout.height));
    svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);
    svg.setAttribute('aria-hidden', 'true');
    child.append(svg);

    for (const node of nodes) {
      for (const union of node.unions) {
        if (union.link) {
          appendPath(svg, union.link, union.hue, union.dashed);
          continue;
        }
        appendPath(
          svg,
          `M ${union.barX + union.barWidth / 2} ${union.barY} L ${union.barX + union.barWidth / 2} ${
            node.cardY + node.cardHeight
          }`,
          union.hue,
          false,
        );
      }
    }

    for (const edge of edges) {
      appendPath(svg, edgePath(edge), edge.hue, edge.dashed);
    }

    const cards = document.createDocumentFragment();
    for (const node of nodes) {
      cards.append(renderCard(node));
      for (const union of node.unions) {
        cards.append(renderUnionBar(union));
        for (const partner of union.partners) {
          cards.append(renderCard(node, { partner, union }));
          if (!partner.reference && parentsOf(graph, partner.personId).length > 0) {
            cards.append(renderParentsLink(partner, node.hue));
          }
        }
      }
      if (node.switcher) cards.append(renderSwitcher(node, node.switcher));
    }
    world.append(child, cards);

    if (focusedCardKey && focusedCardKey !== navFocusId) navFocusId = focusedCardKey;
    if (navFocusId && !cardElement(navFocusId)) {
      const fallback = nodes.find((node) => node.personId === rootId) ?? nodes[0];
      navFocusId = fallback?.personId ?? null;
    }
    updateRovingTabindex();

    // Nunca deixa o foco cair no <body> quando o elemento focado foi removido.
    if (previousFocus) {
      const restored = focusedCardKey
        ? focusPersonCard(focusedCardKey, true)
        : focusedUnionId
          ? focusUnionBar(focusedUnionId)
          : previousFocus.relationsOf
            ? focusSwitcher(previousFocus.relationsOf)
            : previousFocus.parentsOf
              ? focusParentsLink(previousFocus.parentsOf)
              : false;
      if (!restored) {
        if (navFocusId) focusPersonCard(navFocusId, true);
        else stage.focus({ preventScroll: true });
      }
    }

    const visibleCards = world.querySelectorAll('[data-card-key]').length;
    world.dataset.visibleCards = String(visibleCards);
    world.dataset.totalCards = String(layout.cards.length);

    if (PERF_ENABLED && perf) {
      const elapsed = performance.now() - started;
      perf.textContent = `render ${elapsed.toFixed(1)} ms · ${visibleCards}/${layout.cards.length} cartões · zoom ${cam.z.toFixed(2)}`;
    }
  }

  /** Viewport atual, unida à do destino quando há uma animação de câmera. */
  function currentRenderRect(): WorldRect {
    const current = viewportRect(cam, window.innerWidth, window.innerHeight, CULL_MARGIN);
    if (!flight) return current;
    return unionRect(
      current,
      viewportRect(flight.to, window.innerWidth, window.innerHeight, CULL_MARGIN),
    );
  }

  function scheduleCull(delay = 0): void {
    window.clearTimeout(cullTimer);
    cullTimer = window.setTimeout(() => {
      cullTimer = 0;
      renderWorld();
    }, delay);
  }

  function setMoving(moving: boolean): void {
    host.classList.toggle('is-moving', moving);
  }

  function scheduleCamera(): void {
    if (cameraFrame) return;
    cameraFrame = window.requestAnimationFrame(() => {
      cameraFrame = 0;
      applyCamera();
    });
  }

  function announce(message: string): void {
    announcer.textContent = '';
    window.requestAnimationFrame(() => {
      announcer.textContent = message;
    });
  }

  function cardElement(key: string): HTMLElement | null {
    return world.querySelector<HTMLElement>(`[data-card-key="${CSS.escape(key)}"]`);
  }

  function focusPersonCard(key: string, move: boolean): boolean {
    const card = cardElement(key);
    if (!card) return false;
    if (move) card.focus({ preventScroll: true });
    return true;
  }

  function focusUnionBar(unionId: string): boolean {
    const bar = world.querySelector<HTMLElement>(`[data-union-id="${CSS.escape(unionId)}"]`);
    // Só devolve o foco se a barra continua sendo um controle acionável.
    if (!bar || !bar.hasAttribute('role')) return false;
    bar.focus({ preventScroll: true });
    return true;
  }

  function appendPath(svg: SVGSVGElement, path: string, hue: number, dashed: boolean): void {
    const elementPath = document.createElementNS(SVG_NS, 'path');
    elementPath.setAttribute('d', path);
    elementPath.setAttribute('stroke', `hsl(${hue} 58% 48%)`);
    elementPath.setAttribute('stroke-opacity', '0.42');
    elementPath.setAttribute('stroke-width', '2');
    if (dashed) elementPath.setAttribute('stroke-dasharray', '5 6');
    svg.append(elementPath);
  }

  /**
   * Reaproveita o `<img>` de cada cartão: os cartões são recriados a cada
   * redesenho, e uma imagem nova piscaria enquanto carrega. `null` quando a
   * foto falhou, para manter as iniciais.
   */
  function photoElement(key: string, source: string): HTMLImageElement | null {
    if (brokenPhotos.has(source)) return null;
    const cached = photoCache.get(key);
    if (cached?.source === source) return cached.photo;

    const photo = element('img', 'person-card__photo');
    photo.alt = '';
    photo.decoding = 'async';
    photo.loading = 'lazy';
    photo.addEventListener('error', () => {
      brokenPhotos.add(source);
      photoCache.delete(key);
      const personId = photo.closest<HTMLElement>('[data-person-id]')?.dataset.personId;
      if (personId && graph.persons.has(personId)) {
        photo.replaceWith(initials(personOf(personId).name));
      }
    });
    photo.src = source;
    photoCache.set(key, { source, photo });
    return photo;
  }

  /** Cartão da pessoa do nó ou, no modo Relacionamento, de um cônjuge dela. */
  function renderCard(
    node: LayoutNode,
    spouse?: { partner: LayoutPartner; union: LayoutUnion },
  ): HTMLElement {
    const person = personOf(spouse?.partner.personId ?? node.personId);
    const key = spouse?.partner.key ?? node.personId;
    const isRoot = !spouse && node.depth === 0;
    const years = lifespan(person);
    const aliases = person.aliases?.join(', ');
    const details = [person.name, years, aliases, person.bio]
      .filter(Boolean)
      .join(' · ');

    const card = element('article', 'person-card');
    card.style.left = `${spouse?.partner.cardX ?? node.cardX}px`;
    card.style.top = `${spouse?.partner.cardY ?? node.cardY}px`;
    card.style.width = `${spouse?.partner.cardWidth ?? node.cardWidth}px`;
    card.style.height = `${spouse?.partner.cardHeight ?? node.cardHeight}px`;
    card.style.setProperty('--hue', String(node.hue));
    card.dataset.personId = person.id;
    card.dataset.cardKey = key;
    card.tabIndex = key === navFocusId ? 0 : -1;
    card.title = details;

    const avatar = element('div', 'person-card__avatar', initials(person.name));
    avatar.setAttribute('aria-hidden', 'true');
    if (person.photo) {
      const photo = photoElement(key, person.photo);
      if (photo) avatar.replaceChildren(photo);
    }

    const body = element('div', 'person-card__body');
    body.append(element('h2', 'person-card__name', person.name));

    if (years) body.append(element('p', 'person-card__dates', years));
    if (aliases && !spouse) body.append(element('p', 'person-card__place', aliases));
    const relation = spouse ? unionMeta(unionOf(spouse.union.unionId)) : '';
    if (relation) body.append(element('p', 'person-card__relation', relation));
    card.classList.toggle('is-found', found?.cardKey === key);
    if (person.bio && !spouse) body.append(element('p', 'person-card__bio', person.bio));

    card.append(avatar, body);

    if (spouse) {
      card.classList.add('person-card--spouse');
      if (spouse.partner.reference) {
        card.classList.add('is-reference');
        card.title = `${details} · já aparece em outro ponto da árvore`;
      }
    }

    if (isRoot) {
      card.classList.add('is-root');
      card.setAttribute('aria-current', 'true');
      card.append(element('span', 'person-card__badge', 'raiz'));
    }

    if (editing && options.onEditPerson) {
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', `Editar ${[person.name, years].filter(Boolean).join(', ')}`);
      card.title = `Editar ${person.name}`;
    } else if (isRoot) {
      card.setAttribute(
        'aria-label',
        `${[person.name, years, aliases].filter(Boolean).join(', ')}, raiz da árvore`,
      );
    } else {
      card.setAttribute('role', 'button');
      card.setAttribute(
        'aria-label',
        `Reenraizar a árvore em ${person.name}${years ? `, ${years}` : ''}${
          spouse ? `, cônjuge de ${personOf(node.personId).name}` : ''
        }${relation ? `, ${relation}` : ''}`,
      );
    }

    card.addEventListener('focus', () => {
      navFocusId = key;
      updateRovingTabindex();
    });

    card.addEventListener('keydown', (event) => {
      const direction = arrowDirection(event.key);
      if (direction) {
        event.preventDefault();
        event.stopPropagation();
        moveFocus(direction);
        return;
      }
      if (event.key === 'Home') {
        event.preventDefault();
        event.stopPropagation();
        navFocusId = rootId;
        if (!focusPersonCard(rootId, true)) {
          const first = world.querySelector<HTMLElement>('[data-card-key]');
          if (first?.dataset.cardKey) {
            navFocusId = first.dataset.cardKey;
            focusPersonCard(navFocusId, true);
          }
        }
        updateRovingTabindex();
        ensureCardVisible(navFocusId);
        return;
      }
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (editing && options.onEditPerson) {
        options.onEditPerson(person.id);
      } else if (!isRoot) {
        reRoot(person.id);
      }
    });

    return card;
  }

  /**
   * Atalho para os pais de um cônjuge, que não aparecem nesta árvore. Fica
   * fora do cartão porque um botão não pode conter outro.
   */
  function renderParentsLink(partner: LayoutPartner, hue: number): HTMLElement {
    const person = personOf(partner.personId);
    const parents = parentsOf(graph, partner.personId)
      .map((parent) => parent.name)
      .join(' e ');
    const link = element('div', 'parents-link', '↑ pais');
    link.style.left = `${partner.cardX + partner.cardWidth - 64}px`;
    link.style.top = `${partner.cardY - 13}px`;
    link.style.setProperty('--hue', String(hue));
    link.dataset.parentsOf = partner.personId;
    link.tabIndex = 0;
    link.setAttribute('role', 'button');
    link.setAttribute('aria-label', `Ver os pais de ${person.name}: ${parents}`);
    link.title = `Pais de ${firstName(person.name)}: ${parents}`;
    link.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      goToParentsOf(partner.personId);
    });
    return link;
  }

  function focusParentsLink(personId: PersonId): boolean {
    const link = world.querySelector<HTMLElement>(`[data-parents-of="${CSS.escape(personId)}"]`);
    link?.focus({ preventScroll: true });
    return link !== null;
  }

  function goToParentsOf(personId: PersonId): void {
    const [parent] = parentsOf(graph, personId);
    if (parent) goToParent(parent.id, personId);
  }

  function arrowDirection(key: string): NavigationDirection | null {
    if (key === 'ArrowLeft') return 'left';
    if (key === 'ArrowRight') return 'right';
    if (key === 'ArrowUp') return 'up';
    if (key === 'ArrowDown') return 'down';
    return null;
  }

  function updateRovingTabindex(): void {
    if (!navFocusId) return;
    const cards = world.querySelectorAll<HTMLElement>('[data-card-key]');
    for (const card of cards) {
      card.tabIndex = card.dataset.cardKey === navFocusId ? 0 : -1;
    }
  }

  function moveFocus(direction: NavigationDirection): void {
    if (!navFocusId) return;
    const rendered = new Set(
      [...world.querySelectorAll<HTMLElement>('[data-card-key]')].map(
        (card) => card.dataset.cardKey ?? '',
      ),
    );
    const candidates = layout.cards
      .filter((card) => rendered.has(card.key))
      .map((card) => ({ ...card, personId: card.key }));
    const next = findDirectionalNode(candidates, navFocusId, direction);
    if (!next) return;
    navFocusId = next;
    focusPersonCard(next, true);
    updateRovingTabindex();
    ensureCardVisible(next);
  }

  /** Move a câmera o mínimo necessário para o cartão não ficar sob as bordas. */
  function ensureCardVisible(key: string): void {
    const node = cardOf(key);
    if (!node) return;
    const margin = 72;
    const left = node.cardX * cam.z + cam.x;
    const top = node.cardY * cam.z + cam.y;
    const right = left + node.cardWidth * cam.z;
    const bottom = top + node.cardHeight * cam.z;

    let dx = 0;
    let dy = 0;
    if (left < margin) dx = margin - left;
    else if (right > window.innerWidth - margin) dx = window.innerWidth - margin - right;
    if (top < margin) dy = margin - top;
    else if (bottom > window.innerHeight - margin) dy = window.innerHeight - margin - bottom;

    if (dx === 0 && dy === 0) return;
    cam.x += dx;
    cam.y += dy;
    setMoving(true);
    applyCamera();
    scheduleCull(WHEEL_SETTLE_MS);
  }

  function renderUnionBar(union: LayoutUnion): HTMLElement {
    const unionData = unionOf(union.unionId);
    const bar = element('div', 'union-bar');
    // Entre os dois cartões só cabe o ♥; nomes e situação ficam nos cartões.
    const pill = viewMode === 'relationship';
    bar.classList.toggle('union-bar--pill', pill);
    bar.classList.toggle('is-found', found?.unionId === union.unionId);
    bar.style.left = `${union.barX}px`;
    bar.style.top = `${union.barY}px`;
    bar.style.width = `${union.barWidth}px`;
    bar.style.height = `${union.barHeight}px`;
    bar.style.setProperty('--hue', String(union.hue));
    bar.dataset.unionId = union.unionId;

    const heart = element('span', 'union-bar__heart', '♥');
    heart.setAttribute('aria-hidden', 'true');

    const names = element('span', 'union-bar__names');
    if (union.partnerIds.length > 0) {
      union.partnerIds.forEach((partnerId, index) => {
        if (index > 0) names.append(document.createTextNode(' & '));
        const partner = personOf(partnerId);
        const label = element('span', 'union-bar__partner', partner.name);
        label.title = `Ver a árvore de ${partner.name}`;
        names.append(label);
      });
    } else {
      names.textContent = 'Filhos';
    }

    const onlyPartner = union.partnerIds.length === 1 ? union.partnerIds[0] : undefined;
    if (editing && options.onEditUnion) {
      bar.dataset.editUnion = union.unionId;
      bar.tabIndex = 0;
      bar.setAttribute('role', 'button');
      bar.setAttribute('aria-label', `Editar união de ${names.textContent || 'familiares'}`);
      bar.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        options.onEditUnion?.(union.unionId);
      });
    } else if (!union.repeated && union.childIds.length > 0 && (union.expanded || collapsedUnions.has(union.unionId))) {
      bar.dataset.toggleUnion = union.unionId;
      bar.tabIndex = 0;
      bar.setAttribute('role', 'button');
      const collapsed = collapsedUnions.has(union.unionId) || !union.expanded;
      bar.setAttribute('aria-expanded', String(!collapsed));
      bar.setAttribute('aria-label', `${collapsed ? 'Expandir' : 'Recolher'} ${childCountLabel(union.childIds.length)} de ${names.textContent || 'esta relação'}`);
      bar.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        toggleUnionChildren(union.unionId);
      });
    } else if (onlyPartner) {
      const partner = personOf(onlyPartner);
      bar.dataset.reroot = partner.id;
      bar.tabIndex = 0;
      bar.setAttribute('role', 'button');
      bar.setAttribute('aria-label', `Ver a árvore de ${partner.name}`);
      bar.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        reRoot(partner.id);
      });
    }

    const aside = element('span', 'union-bar__aside');
    const details = unionMeta(unionData);
    if (details && !pill) aside.append(element('span', 'union-bar__meta', details));
    if (union.childIds.length > 0) {
      const count = element('span', 'union-bar__count', String(union.childIds.length));
      count.title = childCountLabel(union.childIds.length);
      count.setAttribute('aria-label', childCountLabel(union.childIds.length));
      aside.append(count);
    }

    const partnerNames = union.partnerIds
      .map((partnerId) => personOf(partnerId).name)
      .join(' & ');
    bar.title = [
      partnerNames || 'Filhos',
      details,
      childCountLabel(union.childIds.length),
      union.hiddenChildCount > 0 && union.expanded
        ? `${union.hiddenChildCount} não exibidos`
        : '',
      union.repeated ? 'filhos exibidos no outro ramo' : '',
      collapsedUnions.has(union.unionId) ? 'Toque para expandir os filhos' : '',
    ]
      .filter(Boolean)
      .join(' · ');

    if (pill) bar.append(heart, aside);
    else bar.append(heart, names, aside);
    return bar;
  }

  /** Descreve uma união não exibida: "Nome · situação · 1 filho". */
  function describeUnion(
    personId: PersonId,
    unionId: string,
  ): { name: string; details: string; status: string; children: string } {
    const union = unionOf(unionId);
    const partners = union.partners.filter((partnerId) => partnerId !== personId);
    const children = union.children.length > 0 ? childCountLabel(union.children.length) : '';
    return {
      name:
        partners.map((partnerId) => personOf(partnerId).name).join(' & ') ||
        'Outro genitor não informado',
      details: [unionMeta(union), children].filter(Boolean).join(' · '),
      status: unionStatusLabel(union.status),
      children,
    };
  }

  /** Etiqueta ⇄: troca direto quando há só outra união; senão abre a lista. */
  function renderSwitcher(node: LayoutNode, switcher: LayoutSwitcher): HTMLElement {
    const tag = element('div', 'relation-switcher');
    tag.style.left = `${switcher.x}px`;
    tag.style.top = `${switcher.y}px`;
    tag.style.width = `${switcher.width}px`;
    tag.style.height = `${switcher.height}px`;
    tag.style.setProperty('--hue', String(node.hue));
    tag.dataset.relationsOf = node.personId;
    tag.tabIndex = 0;
    tag.setAttribute('role', 'button');

    const icon = element('span', 'relation-switcher__icon', '⇄');
    icon.setAttribute('aria-hidden', 'true');
    tag.append(icon);

    const person = personOf(node.personId).name;
    const [only, ...others] = switcher.unionIds;
    if (only !== undefined && others.length === 0) {
      const { name: label, details, status, children } = describeUnion(node.personId, only);
      tag.append(element('span', 'relation-switcher__name', label));
      // Se faltar espaço, a situação é cortada antes do número de filhos.
      if (status) tag.append(element('span', 'relation-switcher__details', status));
      if (children) tag.append(element('span', 'relation-switcher__children', children));
      tag.title = `Mostrar ${[label, details].filter(Boolean).join(' · ')}`;
      tag.setAttribute(
        'aria-label',
        `Mostrar outro relacionamento de ${person}: ${[label, details].filter(Boolean).join(', ')}`,
      );
    } else {
      const label = `+${switcher.unionIds.length} relacionamentos`;
      tag.append(element('span', 'relation-switcher__name', label));
      tag.title = `Ver outros relacionamentos de ${person}`;
      tag.setAttribute('aria-label', `${label} de ${person}`);
      tag.setAttribute('aria-haspopup', 'true');
      tag.setAttribute('aria-expanded', 'false');
    }

    tag.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      useSwitcher(node.personId, true);
    });
    return tag;
  }

  function switcherElement(personId: PersonId): HTMLElement | null {
    return world.querySelector<HTMLElement>(`[data-relations-of="${CSS.escape(personId)}"]`);
  }

  function focusSwitcher(personId: PersonId): boolean {
    const tag = switcherElement(personId);
    tag?.focus({ preventScroll: true });
    return tag !== null;
  }

  function useSwitcher(personId: PersonId, keyboard: boolean): void {
    const unionIds = layout.byId.get(personId)?.switcher?.unionIds ?? [];
    const [only] = unionIds;
    if (only !== undefined && unionIds.length === 1) showUnion(personId, only, keyboard);
    else if (unionIds.length > 1) openRelationMenu(personId, unionIds);
  }

  function showUnion(personId: PersonId, unionId: string, keyboard: boolean): void {
    const before = layout.byId.get(personId);
    activeUnions.set(personId, unionId);
    layout = buildLayout();
    const after = layout.byId.get(personId);

    // A pessoa clicada não sai do lugar na tela; só o entorno se rearranja.
    flight = null;
    targetZoom = cam.z;
    hasInteracted = true;
    if (before && after) {
      cam.x += (before.cardX - after.cardX) * cam.z;
      cam.y += (before.cardY - after.cardY) * cam.z;
    }
    if (navFocusId && !cardOf(navFocusId)) navFocusId = personId;
    applyCamera();
    renderWorld();
    updateHud();
    scheduleCull();
    if (keyboard) focusSwitcher(personId);
    announce(`${personOf(personId).name}: mostrando ${describeUnion(personId, unionId).name}.`);
  }

  /** A lista fica fora do mundo transformado para ser legível em qualquer zoom. */
  function openRelationMenu(personId: PersonId, unionIds: readonly string[]): void {
    closeRelationMenu();
    const trigger = switcherElement(personId);
    if (!trigger) return;
    trigger.setAttribute('aria-expanded', 'true');

    const menu = element('div', 'relation-menu');
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', `Outros relacionamentos de ${personOf(personId).name}`);
    for (const unionId of unionIds) {
      const { name: label, details } = describeUnion(personId, unionId);
      const button = element('button', 'relation-menu__item');
      button.type = 'button';
      button.dataset.showUnion = unionId;
      button.append(element('span', 'relation-menu__name', label));
      if (details) button.append(element('span', 'relation-menu__details', details));
      button.addEventListener('click', () => {
        closeRelationMenu();
        showUnion(personId, unionId, true);
      });
      menu.append(button);
    }
    menu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeRelationMenu();
      focusSwitcher(personId);
    });
    menu.addEventListener('focusout', (event) => {
      if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget)) {
        closeRelationMenu();
      }
    });

    host.append(menu);
    relationMenu = menu;
    const box = trigger.getBoundingClientRect();
    const left = clamp(box.left, 12, Math.max(12, window.innerWidth - menu.offsetWidth - 12));
    const below = box.bottom + 6;
    const top =
      below + menu.offsetHeight > window.innerHeight - 12
        ? Math.max(12, box.top - menu.offsetHeight - 6)
        : below;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.querySelector('button')?.focus({ preventScroll: true });
  }

  function closeRelationMenu(): void {
    const menu = relationMenu;
    if (!menu) return;
    // Zera antes de remover: a remoção dispara `focusout`.
    relationMenu = null;
    menu.remove();
    world
      .querySelector('[data-relations-of][aria-expanded="true"]')
      ?.setAttribute('aria-expanded', 'false');
  }

  function toggleUnionChildren(unionId: string): void {
    if (collapsedUnions.has(unionId)) collapsedUnions.delete(unionId);
    else collapsedUnions.add(unionId);
    layout = buildLayout();
    renderWorld();
    updateHud();
    scheduleCull();
    notifyState();
  }

  function pinch(): { distance: number; x: number; y: number } | null {
    if (pointers.size < 2) return null;
    const [first, second] = [...pointers.values()];
    if (!first || !second) return null;
    return {
      distance: Math.hypot(first.x - second.x, first.y - second.y) || 1,
      x: (first.x + second.x) / 2,
      y: (first.y + second.y) / 2,
    };
  }

  function onPointerDown(event: PointerEvent): void {
    closeRelationMenu();
    stage.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dragDistance = 0;
    flight = null;
    targetZoom = cam.z;
    hasInteracted = true;
    setMoving(true);
    stage.classList.add('is-dragging');
    hideHint();
  }

  function onPointerMove(event: PointerEvent): void {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;

    if (pointers.size >= 2) {
      const before = pinch();
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      const after = pinch();
      if (!before || !after) return;

      const nextZoom = clamp(cam.z * (after.distance / before.distance), MIN_ZOOM, MAX_ZOOM);
      const ratio = nextZoom / cam.z;
      cam.x = after.x - (before.x - cam.x) * ratio;
      cam.y = after.y - (before.y - cam.y) * ratio;
      cam.z = nextZoom;
      targetZoom = nextZoom;
      dragDistance += 100;
      scheduleCamera();
      return;
    }

    const deltaX = event.clientX - pointer.x;
    const deltaY = event.clientY - pointer.y;
    pointer.x = event.clientX;
    pointer.y = event.clientY;

    cam.x += deltaX;
    cam.y += deltaY;
    targetZoom = cam.z;
    dragDistance += Math.abs(deltaX) + Math.abs(deltaY);
    scheduleCamera();
  }

  function onPointerUp(event: PointerEvent): void {
    pointers.delete(event.pointerId);
    if (pointers.size > 0) return;

    stage.classList.remove('is-dragging');
    setMoving(false);
    scheduleCull();
    if (event.type !== 'pointerup' || dragDistance >= 8) return;

    const target = document.elementFromPoint(event.clientX, event.clientY);
    const switcherTarget = target?.closest<HTMLElement>('[data-relations-of]');
    if (switcherTarget?.dataset.relationsOf) {
      useSwitcher(switcherTarget.dataset.relationsOf, false);
      return;
    }
    const parentsTarget = target?.closest<HTMLElement>('[data-parents-of]');
    if (parentsTarget?.dataset.parentsOf) {
      goToParentsOf(parentsTarget.dataset.parentsOf);
      return;
    }
    const editUnionTarget = target?.closest<HTMLElement>('[data-edit-union]');
    const editPersonTarget = target?.closest<HTMLElement>('[data-person-id]');
    if (editing) {
      if (editUnionTarget?.dataset.editUnion) {
        options.onEditUnion?.(editUnionTarget.dataset.editUnion);
      } else if (editPersonTarget?.dataset.personId) {
        options.onEditPerson?.(editPersonTarget.dataset.personId);
      }
      return;
    }

    const rerootTarget = target?.closest<HTMLElement>('[data-reroot]');
    const toggleUnionTarget = target?.closest<HTMLElement>('[data-toggle-union]');
    if (toggleUnionTarget?.dataset.toggleUnion) {
      toggleUnionChildren(toggleUnionTarget.dataset.toggleUnion);
      return;
    }
    const cardTarget = target?.closest<HTMLElement>('[data-person-id]');
    const personId = rerootTarget?.dataset.reroot ?? cardTarget?.dataset.personId;
    if (personId) reRoot(personId);
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault();
    closeRelationMenu();
    hideHint();
    hasInteracted = true;
    flight = null;
    setMoving(true);
    window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      setMoving(false);
      scheduleCull();
    }, WHEEL_SETTLE_MS);

    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    const factor = Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0016));
    targetZoom = clamp(targetZoom * factor, MIN_ZOOM, MAX_ZOOM);
    anchor = { x: event.clientX, y: event.clientY };
    requestFrame();
  }

  /** No palco (após o skip link), as setas entram no primeiro cartão e navegam. */
  function onStageKeyDown(event: KeyboardEvent): void {
    if (event.target !== stage) return;
    const direction = arrowDirection(event.key);
    if (!direction && event.key !== 'Home') return;
    event.preventDefault();
    event.stopPropagation();

    if (event.key === 'Home') navFocusId = rootId;
    if (!navFocusId) navFocusId = layout.nodes[0]?.personId ?? null;
    if (!navFocusId) return;

    if (!focusPersonCard(navFocusId, true)) {
      const first = world.querySelector<HTMLElement>('[data-card-key]');
      if (!first?.dataset.cardKey) return;
      navFocusId = first.dataset.cardKey;
      focusPersonCard(navFocusId, true);
    }
    if (direction) moveFocus(direction);
    else {
      updateRovingTabindex();
      ensureCardVisible(navFocusId);
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest('input, select, textarea, button, .editor, .data-panel')
    ) {
      return;
    }

    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      searchBox.focus();
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomBy(1.4);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomBy(1 / 1.4);
    } else if (event.key === '0' || event.key === 'Home') {
      event.preventDefault();
      home();
    }
  }

  function onResize(): void {
    closeRelationMenu();
    if (hasInteracted) {
      cam.z = clamp(cam.z, MIN_ZOOM, MAX_ZOOM);
      targetZoom = cam.z;
    } else {
      const target = computeFocus();
      cam = { ...target };
      targetZoom = target.z;
    }
    applyCamera();
    scheduleCull();
  }

  homeButton.addEventListener('click', home);
  linkButton.addEventListener('click', () => void copyLink());
  editButton.addEventListener('click', () => options.onToggleEditor?.(rootId));
  zoomInButton.addEventListener('click', () => zoomBy(1.45));
  zoomOutButton.addEventListener('click', () => zoomBy(1 / 1.45));
  fitButton.addEventListener('click', () => fit(true));
  const mobileHudQuery = window.matchMedia('(max-width: 640px)');
  const syncHudMenu = (): void => { moreMenu.open = !mobileHudQuery.matches; };
  mobileHudQuery.addEventListener('change', syncHudMenu);
  viewModeSelect.addEventListener('change', () => {
    setViewMode(viewModeSelect.value === 'relationship' ? 'relationship' : 'person');
  });
  generationsSelect.addEventListener('change', () => {
    const raw = generationsSelect.value;
    setGenerations(raw === 'all' ? 'all' : Number(raw));
  });

  stage.addEventListener('wheel', onWheel, { passive: false });
  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointercancel', onPointerUp);
  stage.addEventListener('keydown', onStageKeyDown);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onResize);

  renderWorld();
  updateHud();

  if (prefersReducedMotion) {
    cam = computeFocus();
    targetZoom = cam.z;
    applyCamera();
    scheduleCull();
  } else {
    const target = computeFocus();
    const ratio = 0.9;
    const startZoom = Math.max(MIN_ZOOM, target.z * ratio);
    const focusX = window.innerWidth / 2;
    const focusY = window.innerHeight * 0.38;
    cam = {
      x: focusX - (focusX - target.x) * (startZoom / target.z),
      y: focusY - (focusY - target.y) * (startZoom / target.z),
      z: startZoom,
    };
    targetZoom = startZoom;
    applyCamera();
    flyTo(target, 750);
  }

  hintTimer = window.setTimeout(hideHint, 9000);

  return {
    setRoot: (personId) => reRoot(personId),
    setGenerations,
    setEditing,
    updateGraph,
    getState: () => ({ rootId, generations, viewMode }),
    focusEditButton: () => editButton.focus({ preventScroll: true }),
    home,
    fit: () => fit(true),
    zoomBy,
    destroy(): void {
      window.clearTimeout(hintTimer);
      window.clearTimeout(swapTimer);
      window.clearTimeout(settleTimer);
      window.clearTimeout(cullTimer);
      window.clearTimeout(foundTimer);
      window.clearTimeout(linkTimer);
      if (frameRequest) window.cancelAnimationFrame(frameRequest);
      if (cameraFrame) window.cancelAnimationFrame(cameraFrame);
      stage.removeEventListener('wheel', onWheel);
      stage.removeEventListener('pointerdown', onPointerDown);
      stage.removeEventListener('pointermove', onPointerMove);
      stage.removeEventListener('pointerup', onPointerUp);
      stage.removeEventListener('pointercancel', onPointerUp);
      stage.removeEventListener('keydown', onStageKeyDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
      mobileHudQuery.removeEventListener('change', syncHudMenu);
      host.replaceChildren();
      host.classList.remove(
        'tree-app',
        'is-swapping',
        'is-editing',
        'is-editor-open',
        'is-moving',
        'is-relationship-view',
      );
    },
  };
}
