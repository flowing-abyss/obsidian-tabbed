import { Component, FuzzySuggestModal, setIcon, type App, type Command } from 'obsidian';
import {
  commandName,
  commandRegistry,
  reportCommandFailure,
} from '../interactions/command-registry.js';
import type { ButtonCommand, TabButton } from '../tabs/tab-model.js';

type Choice = Pick<Command, 'id' | 'name'>;

class CommandPicker extends FuzzySuggestModal<Choice> {
  constructor(
    app: App,
    private readonly choices: Choice[],
    private readonly choose: (item: Choice) => void,
  ) {
    super(app);
    this.setPlaceholder('Find a command');
  }
  override getItems(): Choice[] {
    return this.choices;
  }
  override getItemText(item: Choice): string {
    return item.name;
  }
  override onChooseItem(item: Choice): void {
    this.choose(item);
  }
}

interface EditorOptions {
  readonly app: App;
  readonly parent: HTMLElement;
  readonly value: TabButton | undefined;
  readonly change: (value: TabButton) => void;
}

export class ButtonEditor extends Component {
  readonly section: HTMLDetailsElement;
  private readonly commands: ButtonCommand[];
  private readonly label: HTMLInputElement;
  private readonly list: HTMLElement;
  private readonly summary: HTMLElement;
  private rows: Component | null = null;
  private picker: CommandPicker | null = null;
  private closed = false;

  constructor(private readonly options: EditorOptions) {
    super();
    this.commands = [...(options.value?.commands ?? [])];
    const section = options.parent.createEl('details', { cls: 'tabbed-button-editor' });
    this.section = section;
    section.open = this.commands.length > 0;
    this.summary = section.createEl('summary', { cls: 'tabbed-button-editor__summary' });
    const label = section.createEl('label', {
      cls: 'tabbed-button-editor__label',
      text: 'Button label',
    });
    this.label = label.createEl('input', {
      type: 'text',
      placeholder: '+',
      attr: { 'aria-label': 'Button label' },
    });
    this.label.value = options.value?.label ?? '';
    this.list = section.createDiv();
    const add = section.createEl('button', {
      text: 'Add command',
      attr: { type: 'button', 'aria-label': 'Add command' },
    });
    this.registerDomEvent(add, 'click', () => {
      this.openPicker();
    });
    this.registerDomEvent(this.label, 'input', () => {
      this.notify();
    });
    this.register(() => {
      this.closed = true;
      this.picker?.close();
    });
    this.renderRows();
  }

  private notify(): void {
    this.options.change({ label: this.label.value, commands: this.commands });
  }

  private openPicker(): void {
    try {
      const registry = commandRegistry(this.options.app);
      if (registry === undefined) throw new Error('Obsidian command access is unavailable.');
      this.picker = new CommandPicker(this.options.app, registry.listCommands(), ({ id }) => {
        if (this.closed) return;
        this.commands.push({ id, label: '' });
        this.renderRows();
        this.notify();
      });
      this.picker.open();
    } catch (error) {
      reportCommandFailure('Could not open command search', error);
    }
  }

  private renderRows(): void {
    if (this.rows !== null) this.removeChild(this.rows);
    const owner = this.addChild(new Component());
    this.rows = owner;
    this.list.empty();
    this.summary.setText(
      this.commands.length === 0 ? 'Button' : `Button · ${this.commands.length}`,
    );
    this.commands.forEach((command, index) => {
      const row = this.list.createDiv({ cls: 'tabbed-button-editor__row' });
      const name = commandName(this.options.app, command.id) ?? command.id;
      const fields = row.createDiv({ cls: 'tabbed-button-editor__fields' });
      fields.createDiv({ text: name, attr: { title: command.id } });
      const input = fields.createEl('input', {
        type: 'text',
        placeholder: 'Custom label (optional)',
        attr: { 'aria-label': 'Command label' },
      });
      input.value = command.label;
      owner.registerDomEvent(input, 'input', () => {
        this.commands[index] = { id: command.id, label: input.value };
        this.notify();
      });
      this.addControl(owner, row, index, 'Move up');
      this.addControl(owner, row, index, 'Move down');
      this.addControl(owner, row, index, 'Remove command');
    });
  }

  private addControl(
    owner: Component,
    row: HTMLElement,
    index: number,
    action: 'Move up' | 'Move down' | 'Remove command',
  ): void {
    const button = row.createEl('button', {
      cls: 'clickable-icon',
      attr: { type: 'button', 'aria-label': action },
    });
    const remove = action === 'Remove command';
    const offset = action === 'Move up' ? -1 : 1;
    const arrow = offset === 1 ? 'chevron-down' : 'chevron-up';
    setIcon(button, remove ? 'x' : arrow);
    button.disabled = !remove && this.commands[index + offset] === undefined;
    owner.registerDomEvent(button, 'click', () => {
      const [item] = this.commands.splice(index, 1);
      if (!remove && item !== undefined) this.commands.splice(index + offset, 0, item);
      this.renderRows();
      this.notify();
    });
  }
}
