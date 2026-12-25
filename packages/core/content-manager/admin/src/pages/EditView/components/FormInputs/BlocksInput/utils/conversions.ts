import { Element, type Location, type Path, Point, Range, Editor, Transforms } from 'slate';

const unhangRange = (editor: Editor, range: Range): Range => {
  const unhung = Editor.unhangRange(editor, range);

  if (Range.isCollapsed(unhung)) {
    return unhung;
  }

  const [start, end] = Range.edges(unhung);
  const endBlockEntry = Editor.above(editor, {
    at: end,
    match: (node) =>
      !Editor.isEditor(node) && Element.isElement(node) && Editor.isBlock(editor, node),
  });

  if (endBlockEntry && Editor.isStart(editor, end, endBlockEntry[1])) {
    const prevPoint = Editor.before(editor, endBlockEntry[1]);
    if (prevPoint && Point.compare(prevPoint, start) >= 0) {
      return Range.isBackward(unhung)
        ? { anchor: prevPoint, focus: start }
        : { anchor: start, focus: prevPoint };
    }
  }

  return unhung;
};

const getConversionLocation = (editor: Editor) => {
  if (editor.selection) {
    return unhangRange(editor, editor.selection);
  }

  const [, lastNodePath] = Editor.last(editor, []);
  return lastNodePath;
};

const countListsAt = (editor: Editor, at: Location) =>
  Array.from(
    Editor.nodes(editor, {
      at,
      match: (node) => !Editor.isEditor(node) && Element.isElement(node) && node.type === 'list',
    })
  ).length;

/**
 * Extracts some logic that is common to most blocks' handleConvert functions.
 * @returns The paths of the converted blocks
 */
const baseHandleConvert = <T extends Element>(
  editor: Editor,
  attributesToSet: Partial<T> & { type: T['type'] }
): void | Path[] => {
  if (attributesToSet.type === 'list-item') {
    // Keep single-level unwrap for list conversions so list shortcuts in nested lists only lift one level
    Transforms.unwrapNodes(editor, {
      match: (node) => !Editor.isEditor(node) && node.type === 'list',
      split: true,
      at: getConversionLocation(editor),
    });
  } else {
    // Repeatedly unwrap list ancestors so nested list items are lifted all the way to the top level
    let previousListCount = Infinity;
    let unwrapLocation = getConversionLocation(editor);
    let listCount = countListsAt(editor, unwrapLocation);

    while (listCount > 0 && listCount < previousListCount) {
      previousListCount = listCount;
      Transforms.unwrapNodes(editor, {
        match: (node) => !Editor.isEditor(node) && node.type === 'list',
        split: true,
        at: unwrapLocation,
      });

      unwrapLocation = getConversionLocation(editor);
      listCount = countListsAt(editor, unwrapLocation);
    }
  }

  // Make sure we get block nodes, not inline nodes, list containers, images, or void elements
  const targetLocation = getConversionLocation(editor);
  const selectedBlocks = Array.from(
    Editor.nodes(editor, {
      mode: 'lowest',
      match: (node): node is Element =>
        !Editor.isEditor(node) &&
        Element.isElement(node) &&
        Editor.isBlock(editor, node) &&
        node.type !== 'link' &&
        node.type !== 'list' &&
        node.type !== 'image' &&
        !Editor.isVoid(editor, node),
      at: targetLocation,
    })
  );

  if (selectedBlocks.length === 0) {
    return;
  }

  const convertedPaths: Path[] = [];

  selectedBlocks.forEach(([element, elementPath]) => {
    Transforms.setNodes(
      editor,
      {
        ...getAttributesToClear(element),
        ...attributesToSet,
      } as Partial<Element>,
      { at: elementPath }
    );

    convertedPaths.push(elementPath);
  });

  return convertedPaths.length > 0 ? convertedPaths : undefined;
};

/**
 * Set all attributes except type and children to null so that Slate deletes them
 */
const getAttributesToClear = (element: Element) => {
  const { children: _children, type: _type, ...extra } = element;

  const attributesToClear = Object.keys(extra).reduce(
    (currentAttributes, key) => ({ ...currentAttributes, [key]: null }),
    {}
  );

  return attributesToClear as Record<string, null>;
};

export { baseHandleConvert, getAttributesToClear, unhangRange };
