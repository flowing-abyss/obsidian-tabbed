import { describe, expect, it } from 'vitest';
import { formatButton, parseButton } from './tab-button.js';

describe('tab button syntax', () => {
  it('keeps command IDs, aliases, and original metadata separate from Markdown', () => {
    const prefix =
      'button: 🗃️ New\r\n  - Create | quickadd:choice:uuid\r\n  - example:has spaces\r\n';
    const result = parseButton(`${prefix}\r\n  - Body`);
    expect(result).toEqual({
      prefix,
      body: '\r\n  - Body',
      label: '🗃️ New',
      commands: [
        { label: 'Create', id: 'quickadd:choice:uuid' },
        { label: '', id: 'example:has spaces' },
      ],
    });
    expect(formatButton(result, '\r\n')).toBe(prefix);
  });
  it('accepts empty labels and a final line without a newline', () => {
    const parsed = parseButton('button:\n  - x');
    expect(parsed.body).toBe('');
    expect(parsed.commands).toEqual([{ id: 'x', label: '' }]);
    expect(formatButton(parsed, '\n')).toBe('button:\n  - x\n');
  });
  it.each([
    'button:',
    'button: Label\n- a',
    'button:x\n  - a',
    '\nbutton:\n  - a',
    'button:\n  - ok\n  - bad | ',
    'button:\n  - ok\n  - bad |',
    'button:\n  - | example:empty-label',
    'button:\n  - ',
    '~~~tabs\ntab: A\nbutton:\n  - a\n~~~',
  ])('keeps literal Markdown %j', (body) => {
    const parsed = parseButton(body);
    expect(parsed).toEqual({ body, prefix: '', commands: [], label: '' });
    expect(formatButton(parsed, '\n')).toBe('');
  });
  it.each(['    ', '\t'])('accepts a command list indented with %j', (indent) => {
    const prefix = `button: Run\n${indent}- A | x:y\n${indent}- z\n`;
    expect(parseButton(`${prefix}Body`)).toEqual({
      prefix,
      body: 'Body',
      label: 'Run',
      commands: [
        { label: 'A', id: 'x:y' },
        { label: '', id: 'z' },
      ],
    });
  });
  it('ends a list at the first other line', () => {
    expect(parseButton('button: Add\n  - x\n- normal\n  - child').body).toBe('- normal\n  - child');
  });
});
