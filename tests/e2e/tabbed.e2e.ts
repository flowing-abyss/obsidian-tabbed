import { browser, expect } from '@wdio/globals';
import { afterEach, beforeEach, describe, it } from 'mocha';
import type { Plugin } from 'obsidian';
import { obsidianPage } from 'wdio-obsidian-service';
import { Key } from 'webdriverio';

const FIXTURE = 'Tabbed E2E.md';

interface CacheTestWindow extends Window {
  __tabbedCache?: {
    panels: HTMLElement[];
    base: HTMLElement;
    scrollOwner?: HTMLElement | undefined;
  };
  __tabbedErrors?: string[];
  __tabbedRestoreConsole?: () => void;
  __tabbedLimitCache?: Record<number, HTMLElement>;
}

async function openFixture(): Promise<void> {
  await obsidianPage.resetVault();
  await obsidianPage.openFile(FIXTURE);
  const mode = await browser.executeObsidian(({ app, obsidian }) =>
    app.workspace.getActiveViewOfType(obsidian.MarkdownView)?.getMode(),
  );
  if (mode === 'preview') {
    await browser.executeObsidianCommand('markdown:toggle-preview');
  }
  await browser.executeObsidian(({ app, obsidian }) => {
    app.workspace.getActiveViewOfType(obsidian.MarkdownView)?.editor.setCursor({ line: 0, ch: 0 });
  });
  await browser.waitUntil(async () => (await visibleElements('.tabbed')).length > 0);
}

async function visibleElements(selector: string): Promise<WebdriverIO.Element[]> {
  return browser.$$(selector).filter((element) => element.isDisplayed());
}

async function rootAt(index: number): Promise<WebdriverIO.Element> {
  const roots = await visibleElements('.tabbed');
  const root = roots[index];
  if (root === undefined) {
    throw new Error(`Expected rendered Tabbed root ${index}; found ${roots.length}`);
  }
  return root;
}

async function directTabs(root: WebdriverIO.Element): Promise<WebdriverIO.ElementArray> {
  return root.$$(':scope > .tabbed__list > .tabbed__tab').getElements();
}

async function panels(root: WebdriverIO.Element): Promise<WebdriverIO.ElementArray> {
  return root.$$(':scope > .tabbed__panels > .tabbed__panel').getElements();
}

async function activePanel(root: WebdriverIO.Element): Promise<WebdriverIO.Element> {
  const active = await root.$$(':scope > .tabbed__panels > .tabbed__panel.is-active').getElements();
  expect(active).toHaveLength(1);
  const panel = active[0];
  if (panel === undefined) {
    throw new Error('Expected one direct active panel');
  }
  return panel;
}

async function expectOneActivePanelPerRoot(): Promise<void> {
  const roots = await visibleElements('.tabbed');
  expect(roots.length).toBeGreaterThan(0);
  for (const root of roots) {
    await expect(await activePanel(root)).toBeDisplayed();
  }
  expect((await visibleElements('.tabbed > .tabbed__panels > .tabbed__panel')).length).toEqual(
    roots.length,
  );
}

async function clickTab(root: WebdriverIO.Element, index: number): Promise<void> {
  const tabs = await directTabs(root);
  const tab = tabs[index];
  if (tab === undefined) {
    throw new Error(`Expected direct tab ${index}; found ${tabs.length}`);
  }
  await tab.click();
}

async function replaceActiveNote(path: string): Promise<void> {
  await browser.executeObsidian(async ({ app, obsidian }, notePath) => {
    const leaf = app.workspace.getActiveViewOfType(obsidian.MarkdownView)?.leaf;
    const file = app.vault.getFileByPath(notePath);
    if (leaf === undefined || file === null) throw new Error('Missing active note or target file');
    await leaf.openFile(file);
  }, path);
}

describe('Tabbed in a real Obsidian vault', () => {
  beforeEach(async () => {
    await browser.execute(() => {
      const target = window as CacheTestWindow;
      const original = console.error;
      target.__tabbedErrors = [];
      console.error = (...args: unknown[]) => {
        target.__tabbedErrors?.push(args.map(String).join(' '));
        original(...args);
      };
      const onError = (event: ErrorEvent) => target.__tabbedErrors?.push(event.message);
      const onRejection = (event: PromiseRejectionEvent) =>
        target.__tabbedErrors?.push(String(event.reason));
      window.addEventListener('error', onError);
      window.addEventListener('unhandledrejection', onRejection);
      target.__tabbedRestoreConsole = () => {
        console.error = original;
        window.removeEventListener('error', onError);
        window.removeEventListener('unhandledrejection', onRejection);
      };
    });
    await openFixture();
  });

  afterEach(async () => {
    const errors = await browser.execute(() => {
      const target = window as CacheTestWindow;
      target.__tabbedRestoreConsole?.();
      const captured = target.__tabbedErrors ?? [];
      delete target.__tabbedCache;
      delete target.__tabbedErrors;
      delete target.__tabbedRestoreConsole;
      delete target.__tabbedLimitCache;
      return captured;
    });
    expect(errors).toEqual([]);
  });

  it('keeps one direct active panel while switching outer and nested tabs', async () => {
    await browser.waitUntil(async () => (await visibleElements('.tabbed')).length === 2);
    await expectOneActivePanelPerRoot();

    const outer = await rootAt(0);
    expect(await panels(outer)).toHaveLength(1);
    expect(await outer.$$('.bases-embed').length).toBe(0);
    const outerList = outer.$(':scope > .tabbed__list');
    await expect(outerList).toHaveAttribute('aria-orientation', 'vertical');
    await expect(await activePanel(outer)).toHaveText(
      expect.stringContaining('Outer overview body.'),
    );

    const nested = await rootAt(1);
    await expect(await activePanel(nested)).toHaveText(
      expect.stringContaining('Nested first body.'),
    );
    if (browser.isMobile) {
      await clickTab(nested, 1);
    } else {
      const first = (await directTabs(nested))[0];
      if (first === undefined) throw new Error('Missing nested first tab');
      await browser.execute(
        (element) => {
          element.focus();
        },
        await first.getElement(),
      );
      await browser.keys('ArrowRight');
      await browser.waitUntil(() =>
        browser.execute(() => document.activeElement?.textContent === 'Nested two'),
      );
      await expect(await activePanel(nested)).toHaveText(
        expect.stringContaining('Nested first body.'),
      );
      await browser.keys('Enter');
    }
    await expect(await activePanel(nested)).toHaveText(
      expect.stringContaining('Nested second body.'),
    );
    await expectOneActivePanelPerRoot();

    if (browser.isMobile) {
      await clickTab(outer, 1);
    } else {
      const first = (await directTabs(outer))[0];
      if (first === undefined) throw new Error('Missing outer first tab');
      await browser.execute(
        (element) => {
          element.focus();
        },
        await first.getElement(),
      );
      await browser.keys('ArrowDown');
      await browser.waitUntil(() =>
        browser.execute(() => document.activeElement?.textContent === 'Items'),
      );
      await expect(await activePanel(outer)).toHaveText(
        expect.stringContaining('Outer overview body.'),
      );
      await browser.keys('Enter');
    }
    await browser.waitUntil(async () => (await visibleElements('.tabbed')).length === 1);
    await expect(await activePanel(outer)).toHaveText(
      expect.stringContaining('Items Base positive control.'),
    );
    await expectOneActivePanelPerRoot();

    await clickTab(outer, 0);
    await browser.waitUntil(async () => (await visibleElements('.tabbed')).length === 2);
    await expect(await activePanel(outer)).toHaveText(
      expect.stringContaining('Outer overview body.'),
    );
    await expectOneActivePanelPerRoot();
  });

  it('reuses the live Base and scroll position after a hidden vault update', async () => {
    const outer = await rootAt(0);
    await clickTab(outer, 0);
    const outerElement = await outer.getElement();
    await browser.execute((element) => {
      element.setCssProps({ '--tabbed-content-max-height': '240px' });
    }, outerElement);
    await clickTab(outer, 1);
    const panel = await activePanel(outer);
    const base = panel.$('.bases-embed');
    await base.waitForExist();
    await expect(base).toHaveText(expect.stringContaining('Item 01'));
    const scrollEvidence = await browser.execute(
      (element) => {
        const root = element.closest('.tabbed');
        if (root === null) throw new Error('Missing Base tab root');
        const cache = {
          panels: Array.from(
            root.querySelectorAll<HTMLElement>(':scope > .tabbed__panels > .tabbed__panel'),
          ),
          base: element,
          scrollOwner: undefined as HTMLElement | undefined,
        };
        (window as CacheTestWindow).__tabbedCache = cache;
        const candidates = new Set(Array.from(element.querySelectorAll<HTMLElement>('*')));
        for (
          let candidate: HTMLElement | null = element;
          candidate !== null;
          candidate = candidate.parentElement
        ) {
          candidates.add(candidate);
        }
        if (document.scrollingElement instanceof HTMLElement) {
          candidates.add(document.scrollingElement);
        }

        for (const candidate of candidates) {
          const originalScrollTop = candidate.scrollTop;
          candidate.scrollTop = 0;
          const before = candidate.scrollTop;
          candidate.scrollTop = candidate.scrollHeight;
          const after = candidate.scrollTop;
          if (after > before) {
            cache.scrollOwner = candidate;
            candidate.dispatchEvent(new Event('scroll', { bubbles: true }));
            return {
              moved: true,
              before,
              after,
            };
          }
          candidate.scrollTop = originalScrollTop;
        }

        return { moved: false, before: 0, after: 0 };
      },
      await base.getElement(),
    );
    expect(scrollEvidence.moved).toBe(true);
    await expect(base).toHaveText(expect.stringContaining('Item 30'));
    const before = await browser.execute(
      () => (window as CacheTestWindow).__tabbedCache?.scrollOwner?.scrollTop,
    );
    expect(before).toBeGreaterThan(0);
    await clickTab(outer, 0);
    await expect(panel).not.toBeDisplayed();
    await expect(base).not.toBeDisplayed();
    expect(
      await browser.execute(() => {
        const cache = (window as CacheTestWindow).__tabbedCache;
        return (
          cache !== undefined &&
          cache.base.isConnected &&
          cache.panels.every((entry) => entry.isConnected)
        );
      }),
    ).toBe(true);

    try {
      await browser.executeObsidian(async ({ app }) => {
        const item = app.vault.getFileByPath('Items/Item 30.md');
        if (item === null) throw new Error('Missing positive-control Item 30');
        await app.fileManager.renameFile(item, 'Items/Item 30 Live Cache Probe.md');
      });
      await browser.waitUntil(
        () =>
          browser.execute(
            () =>
              (window as CacheTestWindow).__tabbedCache?.base.textContent.includes(
                'Item 30 Live Cache Probe',
              ) === true,
          ),
        { timeoutMsg: 'The materialized hidden Base row did not receive the vault rename' },
      );
      const tab = (await directTabs(outer))[1];
      if (tab === undefined) throw new Error('Missing Items tab');
      const revealed = await browser.execute(
        (element) => {
          element.click();
          const cache = (window as CacheTestWindow).__tabbedCache;
          const currentPanel = element
            .closest('.tabbed')
            ?.querySelector(':scope > .tabbed__panels > .tabbed__panel.is-active');
          return {
            samePanel: cache?.panels[1] === currentPanel,
            sameBase: cache?.base === currentPanel?.querySelector('.bases-embed'),
            text: cache?.base.innerText,
            scrollTop: cache?.scrollOwner?.scrollTop,
          };
        },
        await tab.getElement(),
      );
      expect(revealed).toMatchObject({ samePanel: true, sameBase: true, scrollTop: before });
      expect(revealed.text).toContain('Item 30 Live Cache Probe');
      await expect(base).toBeDisplayed();
      expect(await outer.$$('.bases-embed').length).toBe(1);
    } finally {
      await browser.executeObsidian(async ({ app }) => {
        const renamed = app.vault.getFileByPath('Items/Item 30 Live Cache Probe.md');
        if (renamed !== null) await app.fileManager.renameFile(renamed, 'Items/Item 30.md');
      });
    }
  });

  it('rounds only the outside title-strip and active-panel corners for every title side', async () => {
    const outer = await rootAt(0);
    const corners = await browser.execute(
      (element) => {
        element.setCssProps({ '--radius-s': '10px', '--border-width': '2px' });
        const list = element.querySelector(':scope > .tabbed__list');
        const panel = element.querySelector(':scope > .tabbed__panels > .tabbed__panel.is-active');
        if (list === null || panel === null) throw new Error('Missing tab strip or active panel');
        const radii = (target: Element): string[] => {
          const style = getComputedStyle(target);
          return [
            style.borderTopLeftRadius,
            style.borderTopRightRadius,
            style.borderBottomRightRadius,
            style.borderBottomLeftRadius,
          ];
        };
        return ['top', 'bottom', 'left', 'right'].map((position) => {
          element.classList.remove(
            'tabbed--top',
            'tabbed--bottom',
            'tabbed--left',
            'tabbed--right',
          );
          element.classList.add(`tabbed--${position}`);
          return { position, list: radii(list), panel: radii(panel) };
        });
      },
      await outer.getElement(),
    );
    expect(corners).toEqual([
      { position: 'top', list: ['8px', '8px', '0px', '0px'], panel: ['0px', '0px', '8px', '8px'] },
      {
        position: 'bottom',
        list: ['0px', '0px', '8px', '8px'],
        panel: ['8px', '8px', '0px', '0px'],
      },
      { position: 'left', list: ['8px', '0px', '0px', '8px'], panel: ['0px', '8px', '8px', '0px'] },
      {
        position: 'right',
        list: ['0px', '8px', '8px', '0px'],
        panel: ['8px', '0px', '0px', '8px'],
      },
    ]);
  });

  for (const mode of ['preview', 'source'] as const) {
    it(`keeps Base rows populated in the first reveal frames after a short tab in ${mode}`, async () => {
      await replaceActiveNote('Tabbed Cache E2E.md');
      await browser.executeObsidian(async ({ app, obsidian }, targetMode) => {
        const view = app.workspace.getActiveViewOfType(obsidian.MarkdownView);
        if (view === null) throw new Error('Missing Markdown view');
        await view.leaf.setViewState({
          type: 'markdown',
          state: { file: 'Tabbed Cache E2E.md', mode: targetMode, source: false },
        });
      }, mode);
      await browser.waitUntil(async () => (await visibleElements('.tabbed')).length > 0);
      const outer = await rootAt(0);
      // Scroll overflow (not the raw scroll height) is what a leaked hidden panel would
      // change. The raw height also tracks the view height, which moves whenever the
      // tiling window manager on the Linux CI runner re-tiles Obsidian windows mid-test.
      const initialOverflow = await browser.execute(
        (element) => {
          element.setCssProps({ '--tabbed-content-max-height': '420px' });
          element.scrollIntoView({ block: 'start' });
          const scroller = element.closest('.markdown-preview-view, .cm-scroller');
          return scroller === null ? null : scroller.scrollHeight - scroller.clientHeight;
        },
        await outer.getElement(),
      );
      await clickTab(outer, 1);
      const base = (await activePanel(outer)).$('.bases-embed');
      await expect(base).toHaveText(expect.stringContaining('Item 01'));
      const evidence = await browser.execute(
        async (element, expectedOverflow) => {
          const tabs = element.querySelectorAll<HTMLElement>(
            ':scope > .tabbed__list > .tabbed__tab',
          );
          const dashboard = element.querySelector<HTMLElement>('.tabbed__panel.is-active');
          const cachedBase = dashboard?.querySelector('.bases-embed');
          if (dashboard === null || cachedBase === null || cachedBase === undefined) {
            throw new Error('Missing cached dashboard');
          }
          tabs[0]?.click();
          // Allow the real Base virtualizer to respond to the hidden geometry.
          await new Promise<void>((resolve) => window.setTimeout(resolve, 400));
          const hiddenHeight = dashboard.getBoundingClientRect().height;
          tabs[1]?.click();
          const frames: boolean[] = [];
          for (let frame = 0; frame < 3; frame++) {
            await new Promise<void>((resolve) => {
              window.requestAnimationFrame(() => {
                resolve();
              });
            });
            frames.push(cachedBase.textContent.includes('Item 01'));
          }
          element.setCssProps({ '--tabbed-content-max-height': 'none' });
          tabs[0]?.click();
          // Give the Base virtualizer up to two seconds to settle on a slow CI runner
          // instead of a fixed pause; stop as soon as the overflow is back to baseline.
          const settleOverflow = async (): Promise<number | null> => {
            const scroller = element.closest('.markdown-preview-view, .cm-scroller');
            const deadline = performance.now() + 2000;
            let overflow: number | null;
            do {
              await new Promise<void>((resolve) => {
                window.requestAnimationFrame(() => {
                  resolve();
                });
              });
              overflow = scroller === null ? null : scroller.scrollHeight - scroller.clientHeight;
            } while (overflow !== expectedOverflow && performance.now() < deadline);
            return overflow;
          };
          return { hiddenHeight, frames, finalOverflow: await settleOverflow() };
        },
        await outer.getElement(),
        initialOverflow,
      );
      expect(evidence.frames).toEqual([true, true, true]);
      expect(evidence.hiddenHeight).toBe(420);
      expect(initialOverflow).not.toBeNull();
      expect(evidence.finalOverflow).toBe(initialOverflow);
    });
  }

  it('keeps identities during rapid switching and unloads every cached panel on navigation', async () => {
    const outer = await rootAt(0);
    await clickTab(outer, 0);
    await clickTab(outer, 1);
    const base = (await activePanel(outer)).$('.bases-embed');
    await expect(base).toHaveText(expect.stringContaining('Item 01'));
    const evidence = await browser.execute(
      (element) => {
        const tabs = element.querySelectorAll<HTMLElement>(':scope > .tabbed__list > .tabbed__tab');
        const original = Array.from(
          element.querySelectorAll<HTMLElement>(':scope > .tabbed__panels > .tabbed__panel'),
        );
        const originalBase = element.querySelector<HTMLElement>('.bases-embed');
        if (originalBase === null) throw new Error('Missing positive-control Base');
        (window as CacheTestWindow).__tabbedCache = { panels: original, base: originalBase };
        for (const index of [0, 1, 0, 1, 0]) tabs[index]?.click();
        const current = Array.from(
          element.querySelectorAll<HTMLElement>(':scope > .tabbed__panels > .tabbed__panel'),
        );
        return {
          count: current.length,
          active: current.filter((entry) => entry.classList.contains('is-active')).length,
          samePanels: current.every((entry, index) => entry === original[index]),
          sameBase: element.querySelector('.bases-embed') === originalBase,
          bases: element.querySelectorAll('.bases-embed').length,
        };
      },
      await outer.getElement(),
    );
    expect(evidence).toEqual({ count: 2, active: 1, samePanels: true, sameBase: true, bases: 1 });
    await clickTab(outer, 1);
    await replaceActiveNote('Welcome.md');
    await browser.waitUntil(() =>
      browser.execute(() => {
        const cache = (window as CacheTestWindow).__tabbedCache;
        return (
          cache !== undefined &&
          !cache.base.isConnected &&
          cache.panels.every((entry) => !entry.isConnected)
        );
      }),
    );
    await replaceActiveNote(FIXTURE);
    await browser.waitUntil(async () => (await visibleElements('.tabbed')).length === 1);
    const restored = await rootAt(0);
    expect(await panels(restored)).toHaveLength(1);
    await expect(await activePanel(restored)).toHaveText(
      expect.stringContaining('Items Base positive control.'),
    );
    expect(await restored.$$('.tabbed').length).toBe(0);
  });

  it('saves a modal edit, persists the rendered title, and restores it with Undo', async () => {
    // Saving and undoing both replace the tab DOM. Read the visible title in
    // one browser call so no element handle outlives the render it came from.
    const waitForTitle = async (expected: string): Promise<void> => {
      await browser.waitUntil(
        () =>
          browser.execute((title) => {
            const first = Array.from(
              document.querySelectorAll<HTMLElement>('.tabbed__tab[data-tab-index="0"]'),
            ).find((tab) => tab.checkVisibility({ visibilityProperty: true }));
            return first?.innerText.trim() === title;
          }, expected),
        { timeoutMsg: `Expected first visible tab title to be "${expected}"` },
      );
    };

    const outer = await rootAt(0);
    await clickTab(outer, 0);
    const action = outer.$(':scope > .tabbed__list > [data-tab-action="edit"]');
    await action.waitForExist();
    await action.click();
    const modal = browser.$('.tabbed-editor-modal');
    await modal.waitForExist();
    const title = modal.$('.tabbed-editor-modal__title');
    await title.setValue('Overview edited E2E');
    await browser.keys('Escape');
    await modal.waitForExist({ reverse: true });

    await waitForTitle('Overview edited E2E');
    await browser.waitUntil(async () =>
      (await obsidianPage.read(FIXTURE)).includes('tab: Overview edited E2E'),
    );

    if (browser.isMobile) {
      // Android's soft keyboard does not reliably forward Ctrl+Z to CodeMirror.
      await browser.executeObsidian(({ app, obsidian }) => {
        const view = app.workspace.getActiveViewOfType(obsidian.MarkdownView);
        if (view === null) throw new Error('Missing editor for Undo');
        view.editor.undo();
      });
    } else {
      await browser.executeObsidian(({ app, obsidian }) => {
        app.workspace.getActiveViewOfType(obsidian.MarkdownView)?.editor.focus();
      });
      await browser.keys([Key.Ctrl, 'z']);
    }
    await waitForTitle('Overview');
    await browser.waitUntil(async () =>
      (await obsidianPage.read(FIXTURE)).includes('tab: Overview\n'),
    );
  });

  it('unloads the least recently used body past the live tab limit and renders it again on return', async () => {
    const setLimit = async (limit: number): Promise<void> => {
      await browser.executeObsidian(async ({ app }, value) => {
        const plugin = app.plugins.plugins['tabbed'];
        if (plugin === undefined) throw new Error('Tabbed plugin is not loaded');
        await plugin.updateSettings({ ...plugin.settings, maxLiveTabBodies: value });
      }, limit);
    };

    const getLimit = async (): Promise<number> =>
      browser.executeObsidian(({ app }) => {
        const plugin = app.plugins.plugins['tabbed'];
        if (plugin === undefined) throw new Error('Tabbed plugin is not loaded');
        return plugin.settings['maxLiveTabBodies'] as number;
      });

    const connectedIndexes = (root: WebdriverIO.Element): Promise<string[]> =>
      browser.execute(
        (element) =>
          Array.from(
            element.querySelectorAll<HTMLElement>(':scope > .tabbed__panels > .tabbed__panel'),
          ).map((panel) => panel.dataset['tabIndex'] ?? ''),
        root,
      );

    // Cache a panel's live DOM node on `window`, keyed by tab index, the same
    // way `keeps identities during rapid switching…` caches nodes to compare
    // later without ever round-tripping a (possibly stale) element handle
    // back through the WebDriver element-argument protocol.
    const captureLimitPanel = (root: WebdriverIO.Element, index: number): Promise<void> =>
      browser.execute(
        (element, tabIndex) => {
          const target = window as CacheTestWindow;
          target.__tabbedLimitCache ??= {};
          const panel = element.querySelector<HTMLElement>(
            `:scope > .tabbed__panels > .tabbed__panel[data-tab-index="${tabIndex}"]`,
          );
          if (panel === null) throw new Error(`Missing panel for tab ${tabIndex}`);
          target.__tabbedLimitCache[tabIndex] = panel;
        },
        root,
        index,
      );

    const cachedPanelConnected = (index: number): Promise<boolean> =>
      browser.execute((tabIndex) => {
        const cached = (window as CacheTestWindow).__tabbedLimitCache?.[tabIndex];
        return cached?.isConnected === true;
      }, index);

    const cachedPanelIsActive = (root: WebdriverIO.Element, index: number): Promise<boolean> =>
      browser.execute(
        (element, tabIndex) => {
          const cached = (window as CacheTestWindow).__tabbedLimitCache?.[tabIndex];
          const active = element.querySelector<HTMLElement>(
            ':scope > .tabbed__panels > .tabbed__panel.is-active',
          );
          return cached !== undefined && cached === active;
        },
        root,
        index,
      );

    const originalLimit = await getLimit();
    try {
      await setLimit(2);
      await replaceActiveNote('Tabbed Limit E2E.md');
      await browser.waitUntil(async () => (await visibleElements('.tabbed')).length > 0);
      const root = await rootAt(0);
      await expect(await activePanel(root)).toHaveText(expect.stringContaining('Limit body one.'));
      // Capture tab 0's panel before any eviction, so a later check can prove
      // returning to it renders a brand-new element rather than reusing this one.
      await captureLimitPanel(root, 0);

      await clickTab(root, 1);
      await clickTab(root, 2);
      await expect(await activePanel(root)).toHaveText(
        expect.stringContaining('Limit body three.'),
      );
      // Capture tab 2's panel right after it becomes active, before any further
      // switching, so later checks can prove it stays the same element.
      await captureLimitPanel(root, 2);

      // Activating tab 2 pushed the block past the limit (2) and evicted the
      // least recently activated non-active body: tab 0.
      expect(await connectedIndexes(root)).toEqual(['1', '2']);
      expect(await cachedPanelConnected(0)).toBe(false);
      await expectOneActivePanelPerRoot();

      // Capture tab 1's panel too, right before switching away from it, so we
      // can confirm switching within the limit reuses both bodies' elements.
      await captureLimitPanel(root, 1);

      // Re-visiting tabs already within the limit must not evict or recreate
      // their bodies.
      await clickTab(root, 1);
      expect(await cachedPanelIsActive(root, 1)).toBe(true);
      await clickTab(root, 2);
      expect(await cachedPanelIsActive(root, 2)).toBe(true);
      expect(await cachedPanelConnected(1)).toBe(true);
      expect(await connectedIndexes(root)).toEqual(['1', '2']);

      await clickTab(root, 0);
      const returned = await activePanel(root);
      await expect(returned).toHaveText(expect.stringContaining('Limit body one.'));
      // Returning to tab 0 re-renders its body in a brand-new element — the
      // originally captured node stays disconnected — and evicts the now
      // least recently activated non-active body: tab 1.
      expect(await connectedIndexes(root)).toEqual(['0', '2']);
      expect(await cachedPanelIsActive(root, 0)).toBe(false);
      expect(await cachedPanelConnected(0)).toBe(false);

      await setLimit(1);
      // Lowering the limit evicts immediately: only the active body survives.
      expect(await connectedIndexes(root)).toEqual(['0']);
      await expectOneActivePanelPerRoot();
    } finally {
      await setLimit(originalLimit);
    }
  });

  it('leaves the hidden editor copy of a Reading view note unrendered until it is shown', async () => {
    // Panels at every depth and the active texts in each half of the note view.
    const copies = (): Promise<
      Record<'editor' | 'reading', { panels: number; active: string[] }>
    > =>
      browser.executeObsidian(({ app, obsidian }) => {
        const view = app.workspace.getActiveViewOfType(obsidian.MarkdownView);
        if (view === null) throw new Error('Expected an active Markdown view');
        const describe = (scope: string) => {
          const half = view.containerEl.querySelector<HTMLElement>(scope);
          if (half === null) return { panels: -1, active: [] };
          return {
            panels: half.querySelectorAll('.tabbed__panel').length,
            active: Array.from(half.querySelectorAll<HTMLElement>('.tabbed__panel.is-active')).map(
              (panel) => panel.querySelector('p')?.textContent.trim() ?? '',
            ),
          };
        };
        return {
          editor: describe('.markdown-source-view'),
          reading: describe('.markdown-preview-view'),
        };
      });
    const outerAndNested = ['Outer overview body.', 'Nested first body.'];

    // Put the leaf in Reading view on another note, so the fixture loads its editor copy hidden.
    await replaceActiveNote('Tabbed Limit E2E.md');
    await browser.executeObsidianCommand('markdown:toggle-preview');
    await replaceActiveNote(FIXTURE);
    await browser.waitUntil(async () => (await copies()).reading.active.length === 2);
    // Give the hidden copy several frames in which it could have rendered.
    await browser.execute(async () => {
      for (let frame = 0; frame < 5; frame += 1) {
        await new Promise<void>((resolve) => {
          window.requestAnimationFrame(() => {
            resolve();
          });
        });
      }
    });
    expect(await copies()).toMatchObject({
      editor: { panels: 0 },
      reading: { panels: 2, active: outerAndNested },
    });

    await browser.executeObsidianCommand('markdown:toggle-preview');
    await browser.waitUntil(async () => (await copies()).editor.active.length === 2);
    expect((await copies()).editor).toMatchObject({ panels: 2, active: outerAndNested });
  });
});

describe('Tab command buttons', () => {
  const path = 'Tab Buttons E2E.md';
  beforeEach(async () => {
    await obsidianPage.resetVault();
    await browser.executeObsidian(({ app }) => {
      const plugin = app.plugins.plugins['tabbed'] as unknown as Plugin;
      document.body.dataset['tabbedRuns'] = '';
      for (const id of ['button-first', 'button-second']) {
        plugin.addCommand({
          id,
          name: `Test ${id}`,
          callback: () => {
            document.body.dataset['tabbedRuns'] += id;
          },
        });
      }
    });
    await obsidianPage.openFile(path);
    const mode = await browser.executeObsidian(({ app, obsidian }) =>
      app.workspace.getActiveViewOfType(obsidian.MarkdownView)?.getMode(),
    );
    if (mode === 'preview') await browser.executeObsidianCommand('markdown:toggle-preview');
    await browser.executeObsidian(({ app, obsidian }) => {
      app.workspace
        .getActiveViewOfType(obsidian.MarkdownView)
        ?.editor.setCursor({ line: 0, ch: 0 });
    });
    await browser.waitUntil(async () => (await visibleElements('.tabbed__command')).length === 2);
  });

  afterEach(async () => {
    await browser.executeObsidian(({ app }) => {
      const plugin = app.plugins.plugins['tabbed'] as unknown as Plugin;
      plugin.removeCommand('button-first');
      plugin.removeCommand('button-second');
      delete document.body.dataset['tabbedRuns'];
    });
  });

  it('leaves tooltips to Obsidian for both command and menu buttons', async () => {
    const buttons = await visibleElements('.tabbed__command');
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(await button.getAttribute('aria-label')).toBeTruthy();
      expect(await button.getAttribute('title')).toBeNull();
    }
  });

  it('runs one command or a menu choice without changing the selected tab', async () => {
    const root = await rootAt(0);
    const runs = async () => browser.execute(() => document.body.dataset['tabbedRuns']);
    expect(await runs()).toBe('');
    await root.$('.tabbed__command:has(+ [data-tab-index="1"])').click();
    await browser.waitUntil(async () => (await runs()) === 'button-first');
    await root.$('[aria-haspopup="menu"]').click();
    const item = browser.$(
      '//div[contains(@class,"menu-item-title") and normalize-space(.)="Second item"]',
    );
    await item.waitForDisplayed();
    expect(await runs()).toBe('button-first');
    await item.click();
    await browser.waitUntil(async () => (await runs()) === 'button-firstbutton-second');
    await expect(await activePanel(root)).toHaveText('Home panel.');
    expect(await panels(root)).toHaveLength(1);
    await root.$('[role="tab"][data-tab-index="2"]').click();
    await expect(await activePanel(root)).toHaveText('Tools panel.');
    expect(await runs()).toBe('button-firstbutton-second');
  });

  it('adds a button through search and saves the command ID in Markdown', async () => {
    const root = await rootAt(0);
    await root.$('[role="tab"][data-tab-index="0"]').click();
    await root.$('[data-tab-action="edit"]').click();
    const modal = browser.$('.tabbed-editor-modal');
    await modal.waitForDisplayed();
    await modal.$('.tabbed-button-editor__summary').click();
    await modal.$('[aria-label="Button label"]').setValue('Go');
    await modal.$('[aria-label="Add command"]').click();
    await browser.$('.prompt-input').setValue('Test button-second');
    const result = browser.$('.suggestion-item.is-selected');
    await expect(result).toHaveText(expect.stringContaining('Test button-second'));
    await result.click();
    await modal.$('[aria-label="Command label"]').setValue('Choose');
    await browser.keys('Escape');
    await modal.waitForExist({ reverse: true });
    await browser.waitUntil(async () =>
      (await obsidianPage.read(path)).includes(
        'tab: Home\nbutton: Go\n  - Choose | tabbed:button-second\nHome panel.',
      ),
    );
    await browser.waitUntil(async () => (await visibleElements('.tabbed__command')).length === 3);
    await expect((await rootAt(0)).$('.tabbed__command:has(+ [data-tab-index="0"])')).toHaveText(
      'Go',
    );
  });
});
