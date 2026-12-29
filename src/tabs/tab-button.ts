import { scanLines } from '../source/fenced-lines.js';
import type { ButtonCommand, ButtonSource, LineEnding, TabButton } from './tab-model.js';

export const commandMarker = /^(?: {2,}|\t)- /;

function parseCommand(value: string): ButtonCommand | null {
  if (value.startsWith('| ') || value.endsWith(' |')) return null;
  const split = value.lastIndexOf(' | ');
  const id = (split < 0 ? value : value.slice(split + 3)).trim();
  const label = split < 0 ? '' : value.slice(0, split).trim();
  return id === '' || (split >= 0 && label === '') ? null : { id, label };
}

export function parseButton(content: string): ButtonSource {
  const literal = { body: content, prefix: '', label: '', commands: [] };
  if (!/^button:(?:[ \t]|\r?\n)/.test(content)) return literal;
  const [header, ...lines] = scanLines(content);
  if (header === undefined) return literal;
  const commands: ButtonCommand[] = [];
  let end = header.to;
  for (const line of lines) {
    const text = content.slice(line.from, line.contentTo);
    const marker = commandMarker.exec(text);
    if (marker === null) break;
    const command = parseCommand(text.slice(marker[0].length));
    if (command === null) return literal;
    commands.push(command);
    end = line.to;
  }
  if (commands.length === 0) return literal;
  return {
    label: content.slice('button:'.length, header.contentTo).trim(),
    commands,
    prefix: content.slice(0, end),
    body: content.slice(end),
  };
}

export function formatButton(button: TabButton, ending: LineEnding): string {
  if (button.commands.length === 0) return '';
  const label = button.label.trim();
  const lines = [label === '' ? 'button:' : `button: ${label}`];
  for (const command of button.commands) {
    const alias = command.label.trim();
    lines.push(alias === '' ? `  - ${command.id}` : `  - ${alias} | ${command.id}`);
  }
  return lines.join(ending) + ending;
}
