import { Notice, type App, type Command } from 'obsidian';
import { formatError, logError } from '../diagnostics.js';

type CommandInfo = Pick<Command, 'id' | 'name'>;

// Obsidian's runtime command manager is absent from the public App declarations.
// Keep its shape local and check capabilities before using any of them.
interface CommandRegistry {
  listCommands(): CommandInfo[];
  findCommand(id: string): CommandInfo | undefined;
  executeCommandById(id: string): boolean | Promise<boolean>;
}

export function commandRegistry(app: App): CommandRegistry | undefined {
  const registry = (app as App & { commands?: Partial<CommandRegistry> }).commands;
  if (
    typeof registry?.findCommand !== 'function' ||
    typeof registry.listCommands !== 'function' ||
    typeof registry.executeCommandById !== 'function'
  )
    return undefined;
  return registry as CommandRegistry;
}

export function commandName(app: App, id: string): string | undefined {
  try {
    const command = commandRegistry(app)?.findCommand(id);
    return command?.id === id ? command.name : undefined;
  } catch (error) {
    logError('Could not look up command', { id, error: formatError(error) });
    return undefined;
  }
}

export function reportCommandFailure(message: string, error: unknown): void {
  const reason = formatError(error);
  new Notice(`${message}: ${reason}`);
  logError(message, { error: reason });
}

async function dispatch(app: App, id: string): Promise<void> {
  const registry = commandRegistry(app);
  if (registry === undefined) throw new Error('Obsidian command access is unavailable.');
  if (registry.findCommand(id)?.id !== id)
    throw new Error('Command not found. Check the ID and enabled plugins.');
  if (!(await registry.executeCommandById(id)))
    throw new Error('Command unavailable in this view.');
}

export function runCommand(app: App, id: string): void {
  dispatch(app, id).catch((error: unknown) => {
    reportCommandFailure(`Could not run command “${id}”`, error);
  });
}
