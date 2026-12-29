import { Menu, setIcon, type App } from 'obsidian';
import {
  commandName,
  commandRegistry,
  reportCommandFailure,
  runCommand,
} from '../interactions/command-registry.js';
import type { TabButton } from '../tabs/tab-model.js';
import type { RenderScope } from './render-scope.js';

interface CommandContext {
  readonly app: App;
  readonly scope: RenderScope;
  readonly button: HTMLButtonElement;
  readonly config: TabButton;
}

function populateMenu(menu: Menu, { app, scope, config }: CommandContext): void {
  if (commandRegistry(app) === undefined)
    throw new Error('Obsidian command access is unavailable.');
  for (const { id, label } of config.commands) {
    const name = commandName(app, id);
    menu.addItem((item) => {
      item.setTitle(label === '' ? (name ?? id) : label).setDisabled(name === undefined);
      item.onClick(() => {
        if (!scope.isClosed && name !== undefined) runCommand(app, id);
      });
    });
  }
}

function bindMenu(context: CommandContext): void {
  const { scope, button } = context;
  let current: Menu | null = null;
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  scope.register(() => current?.hide());
  scope.registerDomEvent(button, 'click', () => {
    try {
      current?.hide();
      const menu = new Menu().setUseNativeMenu(false).setNoIcon();
      current = menu;
      menu.onHide(() => {
        if (current === menu) {
          current = null;
          button.setAttribute('aria-expanded', 'false');
        }
      });
      populateMenu(menu, context);
      const { left, bottom } = button.getBoundingClientRect();
      button.setAttribute('aria-expanded', 'true');
      menu.showAtPosition({ x: left, y: bottom }, button.ownerDocument);
    } catch (error) {
      current?.hide();
      reportCommandFailure('Could not open command menu', error);
    }
  });
}

export function createCommandPair(
  parent: HTMLElement,
  config: TabButton,
  title: string,
  context: Pick<CommandContext, 'app' | 'scope'>,
): HTMLElement {
  const { app, scope } = context;
  const pair = parent.createDiv({ cls: 'tabbed__pair', attr: { role: 'presentation' } });
  const button = pair.createEl('button', { cls: 'tabbed__command', attr: { type: 'button' } });
  if (config.label === '') setIcon(button, 'plus');
  else button.setText(config.label);
  const first = config.commands[0];
  let tooltip: string;
  if (config.commands.length === 1 && first !== undefined) {
    const name = commandName(app, first.id) ?? first.id;
    tooltip = first.label === '' ? name : `${first.label} (${name})`;
    scope.registerDomEvent(button, 'click', () => {
      runCommand(app, first.id);
    });
  } else {
    tooltip = `Commands for ${title}`;
    bindMenu({ ...context, button, config });
  }
  // Obsidian shows aria-label on hover. A title would also trigger Chromium's tooltip.
  button.setAttribute('aria-label', tooltip);
  return pair;
}
