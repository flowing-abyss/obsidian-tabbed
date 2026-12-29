import {
  Component,
  MarkdownRenderChild,
  setIcon,
  type App,
  type MarkdownPostProcessorContext,
  type MarkdownSectionInformation,
} from 'obsidian';
import { formatError, logError } from '../diagnostics.js';
import type { TabbedSettings } from '../settings.js';
import type { SourceMutationAuthority } from '../source/mutation-authority.js';
import { SourceLocator } from '../source/source-locator.js';
import { RecencyOrder } from '../tabs/recency-order.js';
import type { SelectionMemory } from '../tabs/selection-memory.js';
import type { ParsedTabsDocument } from '../tabs/tab-model.js';
import { literalTabsDocument, parseTabsSource } from '../tabs/tab-parser.js';
import { createCommandPair } from './command-button.js';
import { findOwningMarkdownView } from './find-owning-view.js';
import { renderMarkdown, type RenderMarkdown } from './markdown-renderer.js';
import { RenderScope } from './render-scope.js';
import { layoutShowWatcher, type ShowWatcher } from './show-watcher.js';
import { TabBody } from './tab-body.js';

export interface TabsBlockHost {
  register(block: TabsBlock): void;
  unregister(block: TabsBlock): void;
  addTab(block: TabsBlock): void;
  editTab(block: TabsBlock, index: number): void;
  openTabMenu(block: TabsBlock, index: number, event: MouseEvent): void;
}

interface CachedBodyEntry {
  readonly index: number;
  readonly panelEl: HTMLElement;
  body: TabBody | null;
  readonly renderPromise: Promise<void>;
}

interface DeferredCompletion {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

// Elements adopted from a pop-out can retain a different window's prototype.
function isElement(target: EventTarget | null): target is Element {
  return target !== null && 'nodeType' in target && target.nodeType === Node.ELEMENT_NODE;
}

function setTabSelected(tab: HTMLElement, selected: boolean): void {
  tab.toggleClass('is-active', selected);
  const pair = tab.parentElement;
  if (pair?.hasClass('tabbed__pair') === true) pair.toggleClass('is-active', selected);
  tab.setAttribute('aria-selected', String(selected));
  tab.setAttribute('tabindex', selected ? '0' : '-1');
}

function createDeferredCompletion(): DeferredCompletion {
  let resolvePromise: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: () => resolvePromise?.() };
}

const positionClasses = ['tabbed--top', 'tabbed--bottom', 'tabbed--left', 'tabbed--right'] as const;
const lineClasses = ['tabbed--one', 'tabbed--multi'] as const;
const borderClasses = [
  'tabbed--border-none',
  'tabbed--border-hover',
  'tabbed--border-always',
] as const;

let nextInstanceId = 0;

export class TabsBlock extends MarkdownRenderChild {
  readonly sourcePath: string;
  private readonly app: App;
  private readonly source: string;
  private readonly context: MarkdownPostProcessorContext;
  private readonly renderer: RenderMarkdown;
  private readonly parser: (source: string, settings: TabbedSettings) => ParsedTabsDocument;
  private readonly showWatcher: ShowWatcher;
  private readonly rootEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly panelsEl: HTMLElement;
  private readonly hostWrapperEl: HTMLElement | null;
  private readonly selectionMemory: SelectionMemory;
  private readonly host: TabsBlockHost;
  private readonly instanceId = ++nextInstanceId;
  private parsedDocument: ParsedTabsDocument;
  private settings: TabbedSettings;
  private selection = 0;
  private selectionKey: string | null = null;
  private sectionLine: number | null = null;
  private locatorValue: SourceLocator | null = null;
  private tabs: HTMLElement[] = [];
  private titleChildren: RenderScope[] = [];
  private readonly bodyCache = new Map<number, CachedBodyEntry>();
  private readonly bodyRecency = new RecencyOrder<number>();
  private readonly disposingBodies = new Set<CachedBodyEntry>();
  private readonly bodyCompletions = new Map<CachedBodyEntry, DeferredCompletion>();
  private readonly startedBodies = new Set<CachedBodyEntry>();
  private bodyEpoch = 0;
  private activationGeneration = 0;
  private isLive = false;
  private mutationInteractions: Component | null = null;
  private locatorGeneration = 0;
  private parserFailed = false;
  private cancelShowWait: (() => void) | null = null;
  private attachChecked = false;

  constructor(
    ...[
      app,
      containerEl,
      source,
      context,
      settings,
      selectionMemory,
      host,
      renderer = renderMarkdown,
      parser = parseTabsSource,
      showWatcher = layoutShowWatcher,
    ]: [
      App,
      HTMLElement,
      string,
      MarkdownPostProcessorContext,
      TabbedSettings,
      SelectionMemory,
      TabsBlockHost,
      RenderMarkdown?,
      ((source: string, settings: TabbedSettings) => ParsedTabsDocument)?,
      ShowWatcher?,
    ]
  ) {
    super(containerEl);
    this.app = app;
    this.source = source;
    this.context = context;
    this.sourcePath = context.sourcePath;
    this.renderer = renderer;
    this.parser = parser;
    this.showWatcher = showWatcher;
    this.selectionMemory = selectionMemory;
    this.host = host;
    this.settings = { ...settings };
    this.parsedDocument = this.parseDocument(settings);
    this.rootEl = containerEl.createDiv({ cls: 'tabbed' });
    this.listEl = this.rootEl.createDiv({ cls: 'tabbed__list', attr: { role: 'tablist' } });
    this.panelsEl = this.rootEl.createDiv({ cls: 'tabbed__panels' });
    this.hostWrapperEl =
      containerEl.closest<HTMLElement>('.block-language-tabs') ?? containerEl.parentElement;
  }

  get document(): ParsedTabsDocument {
    return this.parsedDocument;
  }

  get selectedIndex(): number {
    return this.selection;
  }

  get locator(): SourceLocator | null {
    return this.locatorValue;
  }

  get tabElements(): readonly HTMLElement[] {
    return this.tabs;
  }

  editTab(index: number): void {
    this.host.editTab(this, index);
  }

  captureMutationAuthority(): SourceMutationAuthority | null {
    const locator = this.locatorValue;
    if (locator === null) {
      return null;
    }
    const generation = this.locatorGeneration;
    const authority: SourceMutationAuthority = {
      locator,
      isActive: () =>
        this.isLive &&
        generation === this.locatorGeneration &&
        this.locatorValue === locator &&
        this.ownsSourceLocator(locator),
    };
    return authority.isActive() ? authority : null;
  }

  override onload(): void {
    this.isLive = true;
    const section = this.context.getSectionInfo(this.containerEl);
    this.initializeSection(section);
    this.locatorValue = this.parserFailed ? null : this.createLocator(section, this.settings);
    this.restoreSelection();
    this.registerInteractions();
    this.reconcileMutationInteractions();
    this.updateHostMarker();
    this.host.register(this);
    this.renderTitlesAndAction();
    this.arrangeShell();
    this.applyShell();
    this.startActivation(this.selection);
  }

  override unload(): void {
    if (!this.isLive) return;
    this.isLive = false;
    this.clearBodies();
    super.unload();
  }

  override onunload(): void {
    this.isLive = false;
    this.stopWaitingUntilShown();
    this.locatorGeneration += 1;
    this.locatorValue = null;
    this.clearBodies();
    this.mutationInteractions = null;
    this.titleChildren = [];
    this.tabs = [];
    this.hostWrapperEl?.removeClass('tabbed-host');
    this.rootEl.remove();
    this.host.unregister(this);
  }

  async activate(index: number): Promise<void> {
    if (!this.isLive) return;
    const generation = ++this.activationGeneration;
    const selected = this.clampIndex(index);
    this.selection = selected;
    this.rememberSelection();
    if (this.deferUntilShown(selected)) return;
    const entry = this.prepareBody(selected);
    if (entry === null) {
      this.updateTabState(null);
      return;
    }
    this.bodyRecency.touch(entry.index);
    if (!this.setActiveBody(entry, generation)) return;
    this.enforceBodyLimit();
    // Eviction cleanup can synchronously activate another tab, refresh, or unload the block.
    // If it does, this bails before rendering: the freshly created, still-unrendered entry
    // is intentionally left cached, to be rendered by the next `activate` of that index.
    if (!this.isCurrentActivation(entry, generation)) return;
    this.startBodyRender(entry);
    await entry.renderPromise;
    if (this.isCurrentActivation(entry, generation)) {
      this.reconcileLocatorAfterRender();
    }
  }

  async refreshActiveBody(): Promise<void> {
    if (!this.isLive) return;
    const epoch = this.bodyEpoch + 1;
    this.clearBodies();
    if (!this.isCurrentBodyEpoch(epoch)) return;
    this.arrangeShell();
    await this.activate(this.selection);
  }

  async applySettings(settings: TabbedSettings): Promise<void> {
    if (!this.isLive) return;
    const syntaxChanged = this.syntaxSettingsChanged(settings);
    this.settings = { ...settings };
    this.updateHostMarker();

    if (!syntaxChanged) {
      this.applyShell();
      this.enforceBodyLimit();
      return;
    }

    this.parsedDocument = this.parseDocument(settings);
    const epoch = this.bodyEpoch + 1;
    this.clearBodies();
    if (!this.isCurrentBodyEpoch(epoch)) return;
    this.locatorGeneration += 1;
    this.locatorValue = this.parserFailed
      ? null
      : this.createLocator(this.context.getSectionInfo(this.containerEl), settings);
    this.reconcileMutationInteractions();
    this.selection = this.clampIndex(this.selection);
    this.disposeTitles();
    if (!this.isCurrentBodyEpoch(epoch)) return;
    this.renderTitlesAndAction();
    this.arrangeShell();
    this.applyShell();
    await this.activate(this.selection);
  }

  private initializeSection(section: MarkdownSectionInformation | null): void {
    if (section === null) {
      return;
    }
    this.sectionLine = section.lineStart;
    this.selectionKey = `${this.sourcePath}:${section.lineStart}`;
  }

  private parseDocument(settings: TabbedSettings): ParsedTabsDocument {
    try {
      const document = this.parser(this.source, settings);
      this.parserFailed = false;
      return document;
    } catch (error) {
      this.parserFailed = true;
      const section = this.context.getSectionInfo(this.containerEl);
      logError('Could not parse tabs block', {
        path: this.sourcePath,
        ...(section === null
          ? {}
          : { section: { lineStart: section.lineStart, lineEnd: section.lineEnd } }),
        cause: formatError(error),
      });
      return literalTabsDocument(this.source, settings);
    }
  }

  private createLocator(
    section: MarkdownSectionInformation | null,
    settings: TabbedSettings,
  ): SourceLocator | null {
    if (section === null) {
      return null;
    }
    const view = findOwningMarkdownView(this.app, this.containerEl);
    if (view?.getMode() !== 'source') {
      return null;
    }
    return SourceLocator.fromSection(view.editor, section, settings);
  }

  private ownsSourceLocator(locator: SourceLocator): boolean {
    const view = findOwningMarkdownView(this.app, this.containerEl);
    return view?.getMode() === 'source' && view.editor === locator.editor;
  }

  private reconcileLocatorAfterRender(): void {
    if (this.parserFailed || this.locatorValue !== null) {
      return;
    }
    const section = this.context.getSectionInfo(this.containerEl);
    const locator = this.createLocator(section, this.settings);
    if (locator === null) {
      return;
    }
    this.initializeSection(section);
    this.locatorGeneration += 1;
    this.locatorValue = locator;
    this.reconcileMutationInteractions();
    this.renderAction();
    this.host.register(this);
  }

  private restoreSelection(): void {
    if (this.selectionKey === null) {
      return;
    }
    const remembered = this.selectionMemory.get(this.selectionKey);
    if (remembered !== undefined && Number.isInteger(remembered) && Number.isFinite(remembered)) {
      this.selection = this.clampIndex(remembered);
    }
  }

  private rememberSelection(): void {
    if (this.selectionKey !== null) {
      this.selectionMemory.set(this.selectionKey, this.selection);
    }
  }

  private clampIndex(index: number): number {
    const lastIndex = this.parsedDocument.tabs.length - 1;
    const current = Math.max(0, Math.min(this.selection, lastIndex));
    if (!Number.isFinite(index) || !Number.isInteger(index)) {
      return current;
    }
    return Math.max(0, Math.min(index, lastIndex));
  }

  private renderTitlesAndAction(): void {
    this.tabs = this.parsedDocument.tabs.map((tab, index) => {
      const child = this.addChild(new RenderScope());
      this.titleChildren.push(child);
      const parent =
        tab.button !== undefined
          ? createCommandPair(this.listEl, tab.button, tab.title, { app: this.app, scope: child })
          : this.listEl;
      const button = parent.createEl('button', {
        cls: 'tabbed__tab',
        attr: {
          id: `tabbed-${this.instanceId}-tab-${index}`,
          role: 'tab',
          type: 'button',
          'data-tab-index': String(index),
        },
      });
      const title = button.createSpan({ cls: 'tabbed__title' });

      this.renderTitle(tab.title, title, child, index).catch((error: unknown) => {
        logError('Could not finish rendering tab title', this.errorContext(index, error));
      });
      return button;
    });
    this.renderAction();
    this.updateTabState(this.bodyCache.get(this.selection)?.panelEl ?? null);
  }

  private renderAction(): void {
    if (this.locatorValue === null || this.parsedDocument.options.action === 'none') {
      return;
    }
    const action = this.parsedDocument.options.action;
    const actionEl = this.listEl.createEl('button', {
      cls: 'tabbed__action',
      attr: {
        type: 'button',
        'aria-label': action === 'add' ? 'Add tab' : 'Edit tab',
        'data-tab-action': action,
      },
    });
    setIcon(actionEl, action === 'add' ? 'plus' : 'pencil');
  }

  private disposeTitles(): void {
    for (const child of this.titleChildren) {
      this.removeChild(child);
    }
    this.titleChildren = [];
    this.tabs = [];
    this.listEl.empty();
  }

  private async renderTitle(
    markdown: string,
    titleEl: HTMLElement,
    child: RenderScope,
    index: number,
  ): Promise<void> {
    try {
      await this.renderer(this.app, markdown, titleEl, this.sourcePath, child);
    } catch (error) {
      logError('Could not render tab title', this.errorContext(index, error));
    }
  }

  private registerInteractions(): void {
    this.registerDomEvent(this.listEl, 'click', (event) => {
      const action = this.actionFromEvent(event);
      if (action === 'add') {
        this.host.addTab(this);
        return;
      }
      if (action === 'edit') {
        this.editTab(this.selection);
        return;
      }
      const index = this.tabIndexFromEvent(event);
      if (index !== null) {
        this.startActivation(index);
      }
    });

    this.registerDomEvent(this.listEl, 'keydown', (event) => {
      const index = this.tabIndexFromEvent(event);
      if (index === null) {
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.startActivation(index);
        return;
      }
      const focusIndex = this.focusIndexForKey(index, event.key);
      if (focusIndex !== null) {
        event.preventDefault();
        this.tabs[focusIndex]?.focus();
      }
    });
  }

  private reconcileMutationInteractions(): void {
    if (this.locatorValue === null) {
      if (this.mutationInteractions !== null) {
        this.removeChild(this.mutationInteractions);
        this.mutationInteractions = null;
      }
      return;
    }
    if (this.mutationInteractions !== null) {
      return;
    }

    const interactions = this.addChild(new Component());
    this.mutationInteractions = interactions;
    interactions.registerDomEvent(this.listEl, 'contextmenu', (event) => {
      if (this.locatorValue === null) {
        return;
      }
      const index = this.tabIndexFromEvent(event);
      if (index !== null) {
        event.preventDefault();
        this.host.openTabMenu(this, index, event);
      }
    });
    interactions.registerDomEvent(this.rootEl, 'dblclick', (event) => {
      const { target } = event;
      if (
        this.locatorValue !== null &&
        this.settings.doubleClickToEdit &&
        isElement(target) &&
        this.bodyCache.get(this.selection)?.panelEl.contains(target) === true
      ) {
        this.editTab(this.selection);
      }
    });
  }

  private actionFromEvent(event: MouseEvent): 'add' | 'edit' | null {
    const { target } = event;
    if (this.locatorValue === null || !isElement(target)) {
      return null;
    }
    const actionEl = target.closest<HTMLElement>('[data-tab-action]');
    if (actionEl === null || !this.listEl.contains(actionEl)) {
      return null;
    }
    const action = actionEl.dataset['tabAction'];
    return action === 'add' || action === 'edit' ? action : null;
  }

  private tabIndexFromEvent(event: Event): number | null {
    const { target } = event;
    if (!isElement(target)) {
      return null;
    }
    const tab = target.closest<HTMLElement>('.tabbed__tab');
    if (tab === null || !this.listEl.contains(tab)) {
      return null;
    }
    const index = Number(tab.dataset['tabIndex']);
    return Number.isInteger(index) && index >= 0 && index < this.tabs.length ? index : null;
  }

  private focusIndexForKey(index: number, key: string): number | null {
    if (key === 'Home') {
      return 0;
    }
    if (key === 'End') {
      return this.tabs.length - 1;
    }
    const vertical =
      this.parsedDocument.options.position === 'left' ||
      this.parsedDocument.options.position === 'right';
    const previous = vertical ? 'ArrowUp' : 'ArrowLeft';
    const next = vertical ? 'ArrowDown' : 'ArrowRight';
    if (key !== previous && key !== next) {
      return null;
    }
    const delta = key === previous ? -1 : 1;
    return (index + delta + this.tabs.length) % this.tabs.length;
  }

  private prepareBody(index: number): CachedBodyEntry | null {
    const cached = this.bodyCache.get(index);
    if (cached !== undefined) {
      return cached;
    }
    const tab = this.parsedDocument.tabs[index];
    if (tab === undefined) {
      return null;
    }
    const completion = createDeferredCompletion();
    const panelEl = createDiv({
      cls: 'tabbed__panel',
      attr: {
        id: `tabbed-${this.instanceId}-panel-${this.bodyEpoch}-${index}`,
        role: 'tabpanel',
        'data-tab-index': String(index),
      },
    });
    const body = this.addChild(
      new TabBody(
        this.app,
        panelEl,
        tab.button?.body ?? tab.content,
        this.sourcePath,
        this.renderer,
      ),
    );
    const entry: CachedBodyEntry = { index, panelEl, body, renderPromise: completion.promise };
    this.bodyCache.set(index, entry);
    this.bodyCompletions.set(entry, completion);
    const next = [...this.bodyCache.values()]
      .filter((candidate) => candidate.index > index)
      .sort((left, right) => left.index - right.index)[0];
    this.panelsEl.insertBefore(panelEl, next?.panelEl ?? null);
    return entry;
  }

  private startBodyRender(entry: CachedBodyEntry): void {
    if (this.startedBodies.has(entry) || entry.body === null) {
      return;
    }
    this.startedBodies.add(entry);
    const completion = this.bodyCompletions.get(entry);
    if (completion === undefined) {
      return;
    }
    const epoch = this.bodyEpoch;
    const isCurrent = (): boolean =>
      this.isCurrentBodyEpoch(epoch) && this.bodyCache.get(entry.index) === entry;
    const handleFailure = (error: unknown): void => {
      this.disposeEntry(entry);
      if (isCurrent()) {
        entry.panelEl.empty();
        logError('Could not render tab body', this.errorContext(entry.index, error));
      }
      completion.resolve();
    };
    let renderResult: unknown;
    try {
      renderResult = (entry.body.render as () => unknown)();
    } catch (error) {
      handleFailure(error);
      return;
    }
    const renderPromise = Promise.resolve(renderResult);
    void renderPromise.then(() => {
      if (isCurrent() && this.selection === entry.index) {
        this.reconcileLocatorAfterRender();
      }
      completion.resolve();
    }, handleFailure);
  }

  private setActiveBody(entry: CachedBodyEntry, generation: number): boolean {
    const focusedPanel = [...this.bodyCache.values()].find(
      (candidate) =>
        candidate !== entry && candidate.panelEl.contains(this.rootEl.ownerDocument.activeElement),
    );
    if (focusedPanel !== undefined) {
      this.tabs[entry.index]?.focus();
    }
    // Focus can synchronously invoke processor blur handlers that activate or unload.
    if (!this.isCurrentActivation(entry, generation)) return false;
    for (const candidate of this.bodyCache.values()) {
      const active = candidate === entry;
      candidate.panelEl.toggleClass('is-active', active);
      candidate.panelEl.inert = !active;
      if (active) {
        candidate.panelEl.removeAttribute('aria-hidden');
      } else {
        candidate.panelEl.setAttribute('aria-hidden', 'true');
      }
    }
    this.updateTabState(entry.panelEl);
    return true;
  }

  private isCurrentActivation(entry: CachedBodyEntry, generation: number): boolean {
    return (
      this.isLive &&
      this.activationGeneration === generation &&
      this.selection === entry.index &&
      this.bodyCache.get(entry.index) === entry
    );
  }

  private isCurrentBodyEpoch(epoch: number): boolean {
    return this.isLive && this.bodyEpoch === epoch;
  }

  private clearBodies(): void {
    this.bodyEpoch += 1;
    for (const entry of this.bodyCache.values()) this.disposingBodies.add(entry);
    this.bodyCache.clear();
    this.bodyCompletions.clear();
    this.startedBodies.clear();
    this.bodyRecency.clear();
    // A cleanup callback may unload the block before this loop reaches its next body.
    // Reentrant clearing must release those pending children before native unload runs.
    for (const entry of this.disposingBodies) {
      this.disposingBodies.delete(entry);
      this.disposeEntry(entry);
      entry.panelEl.remove();
    }
  }

  private enforceBodyLimit(): void {
    const candidates = this.bodyRecency
      .evictionCandidates(this.settings.maxLiveTabBodies, this.selection)
      .map((index) => this.bodyCache.get(index))
      .filter((entry): entry is CachedBodyEntry => entry !== undefined);
    for (const entry of candidates) {
      // A cleanup callback may unload the block, clear the cache, or select a candidate.
      if (!this.isLive) return;
      if (entry.index === this.selection || this.bodyCache.get(entry.index) !== entry) continue;
      this.evictEntry(entry);
    }
  }

  private evictEntry(entry: CachedBodyEntry): void {
    const completion = this.bodyCompletions.get(entry);
    this.bodyCache.delete(entry.index);
    this.bodyCompletions.delete(entry);
    this.startedBodies.delete(entry);
    this.bodyRecency.delete(entry.index);
    this.disposeEntry(entry);
    entry.panelEl.remove();
    // A pending render may never settle once its scope is unloaded; release its awaiters.
    completion?.resolve();
  }

  private disposeEntry(entry: CachedBodyEntry): void {
    const body = entry.body;
    entry.body = null;
    if (body === null) return;
    try {
      this.removeChild(body);
    } catch (error) {
      logError('Could not clean up rendered Markdown', this.errorContext(entry.index, error));
    }
  }

  private updateTabState(panel: HTMLElement | null): void {
    for (const [index, tab] of this.tabs.entries()) {
      const selected = index === this.selection;
      setTabSelected(tab, selected);
      if (selected && panel !== null) {
        tab.setAttribute('aria-controls', panel.id);
      } else {
        tab.removeAttribute('aria-controls');
      }
    }
    const selectedTab = this.tabs[this.selection];
    if (panel !== null && selectedTab !== undefined) {
      panel.setAttribute('aria-labelledby', selectedTab.id);
    }
  }

  private applyShell(): void {
    this.rootEl.removeClass(...positionClasses, ...lineClasses, ...borderClasses);
    this.rootEl.addClass(`tabbed--${this.parsedDocument.options.position}`);
    this.rootEl.addClass(`tabbed--${this.parsedDocument.options.lineMode}`);
    this.rootEl.addClass(`tabbed--border-${this.settings.border}`);
    this.rootEl.toggleClass('tabbed--limit-title-width', this.settings.limitTitleWidth);
    this.rootEl.style.setProperty('--tabbed-border-color', this.settings.borderColor);
    this.rootEl.style.setProperty('--tabbed-content-padding', this.settings.contentPadding);
    this.rootEl.style.setProperty('--tabbed-content-max-height', this.settings.contentMaxHeight);
    this.listEl.setAttribute(
      'aria-orientation',
      this.parsedDocument.options.position === 'left' ||
        this.parsedDocument.options.position === 'right'
        ? 'vertical'
        : 'horizontal',
    );
  }

  private arrangeShell(): void {
    const panelFirst =
      this.parsedDocument.options.position === 'bottom' ||
      this.parsedDocument.options.position === 'right';
    this.rootEl.append(
      ...(panelFirst ? [this.panelsEl, this.listEl] : [this.listEl, this.panelsEl]),
    );
  }

  private syntaxSettingsChanged(settings: TabbedSettings): boolean {
    return (
      settings.separator !== this.settings.separator ||
      settings.defaultTitle !== this.settings.defaultTitle ||
      settings.defaultContent !== this.settings.defaultContent ||
      settings.titlePosition !== this.settings.titlePosition ||
      settings.titleLineMode !== this.settings.titleLineMode ||
      settings.action !== this.settings.action
    );
  }

  private errorContext(index: number, error: unknown): Record<string, unknown> {
    return {
      path: this.sourcePath,
      ...(this.sectionLine === null ? {} : { line: this.sectionLine }),
      index,
      cause: formatError(error),
    };
  }

  private updateHostMarker(): void {
    this.hostWrapperEl?.toggleClass('tabbed-host', this.settings.hideNativeEditButton);
  }

  private startActivation(index: number): void {
    this.activate(index).catch((error: unknown) => {
      logError('Could not activate tab', this.errorContext(index, error));
    });
  }

  // The hidden editor copy of a note in Reading view would render Bases, embeds and queries
  // nobody sees. Bodies already rendered stay switchable. Whenever waiting is not safe, the
  // block renders as before.
  private deferUntilShown(index: number): boolean {
    if (this.bodyCache.has(index)) {
      return false;
    }
    if (!this.attachChecked && !this.rootEl.isConnected) {
      // Obsidian attaches a freshly loaded block right after loading it; decide in its place.
      this.attachChecked = true;
      queueMicrotask(() => {
        if (this.isLive) this.startActivation(this.selection);
      });
      return true;
    }
    if (!this.showWatcher.shouldWait(this.rootEl)) {
      return false;
    }
    this.updateTabState(null);
    this.cancelShowWait ??= this.showWatcher.whenShown(this.rootEl, () => {
      this.cancelShowWait = null;
      if (!this.isLive) return;
      // The visible copy may have changed the remembered tab while this one waited.
      this.restoreSelection();
      this.startActivation(this.selection);
    });
    return true;
  }

  private stopWaitingUntilShown(): void {
    const cancel = this.cancelShowWait;
    if (cancel === null) return;
    this.cancelShowWait = null;
    cancel();
  }
}
