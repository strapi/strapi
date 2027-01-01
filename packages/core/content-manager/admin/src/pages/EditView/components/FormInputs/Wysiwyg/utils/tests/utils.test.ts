import { listHandler } from '../utils';

type EditorPosition = { line: number; ch: number };

const createFakeEditor = (initialLines: string[]) => {
  const lines = [...initialLines];

  const doc = {
    somethingSelected: () => true,
    listSelections: () => [{ head: { line: lines.length - 1 }, anchor: { line: 0 } }],
    getLine: (line: number) => lines[line],
    replaceRange: (text: string, from: EditorPosition, to?: EditorPosition) => {
      if (!to) {
        lines[from.line] = `${text}${lines[from.line]}`;
        return;
      }

      const line = lines[from.line];
      lines[from.line] = `${line.slice(0, from.ch)}${text}${line.slice(to.ch)}`;
    },
  };

  const editor = {
    getDoc: () => doc,
    operation: (fn: () => void) => fn(),
    focus: jest.fn(),
  };

  return { editor, lines };
};

const runListHandler = (initialLines: string[], listType: string) => {
  const { editor, lines } = createFakeEditor(initialLines);

  listHandler({ current: editor } as unknown as Parameters<typeof listHandler>[0], listType);

  return lines;
};

describe('listHandler', () => {
  it('removes the whole bullet marker when the numbered list button is clicked on a bulleted selection', () => {
    expect(runListHandler(['- Apples', '- Bananas', '- Cherries'], 'NumberList')).toEqual([
      'Apples',
      'Bananas',
      'Cherries',
    ]);
  });

  it('removes the whole numbered marker when the bulleted list button is clicked on a numbered selection', () => {
    expect(runListHandler(['1. Apples', '2. Bananas'], 'BulletList')).toEqual([
      'Apples',
      'Bananas',
    ]);
  });

  it('removes multi-digit numbered markers in full', () => {
    expect(runListHandler(['10. Ten', '11. Eleven'], 'BulletList')).toEqual(['Ten', 'Eleven']);
  });

  it('adds numbered markers to a plain selection', () => {
    expect(runListHandler(['Apples', 'Bananas'], 'NumberList')).toEqual([
      '1. Apples',
      '2. Bananas',
    ]);
  });
});
