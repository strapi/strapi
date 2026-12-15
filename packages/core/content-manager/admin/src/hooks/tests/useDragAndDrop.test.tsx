/* eslint-disable check-file/filename-naming-convention */
import * as React from 'react';

import { useComposedRefs } from '@strapi/design-system';
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';

import { useDragAndDrop } from '../useDragAndDrop';

// jsdom has no layout nor `DragEvent`: item boxes are mocked, drag events get `clientY` by hand.
const ITEM_HEIGHT = 100;

interface ItemProps {
  index: number;
  label: string;
  onMoveItem?: (newIndex: number, currentIndex: number) => void;
  onDropItem: (currentIndex: number, newIndex?: number) => void;
}

const Item = ({ index, label, onMoveItem, onDropItem }: ItemProps) => {
  const [, objectRef, dropRef, dragRef] = useDragAndDrop<number, { index: number }, HTMLLIElement>(
    true,
    { type: 'item', index, onMoveItem, onDropItem }
  );
  const ref = useComposedRefs<HTMLLIElement>(objectRef, dropRef);

  return (
    <li ref={ref} aria-label={label}>
      <button ref={dragRef} type="button">
        Drag {label}
      </button>
    </li>
  );
};

/** A list that moves its items on `onMoveItem`, as a dynamic zone does. */
const List = ({ onMoveItem, onDropItem }: Pick<ItemProps, 'onMoveItem' | 'onDropItem'>) => {
  const [items, setItems] = React.useState(['Hero', 'Carousel', 'Footer']);

  const moveItem = (newIndex: number, currentIndex: number) => {
    onMoveItem?.(newIndex, currentIndex);
    setItems((current) => {
      const next = [...current];
      const [moved] = next.splice(currentIndex, 1);
      next.splice(newIndex, 0, moved);
      return next;
    });
  };

  return (
    <DndProvider backend={HTML5Backend}>
      <ol>
        {items.map((label, index) => (
          <Item
            key={label}
            index={index}
            label={label}
            onMoveItem={onMoveItem ? moveItem : undefined}
            onDropItem={onDropItem}
          />
        ))}
      </ol>
    </DndProvider>
  );
};

const item = (label: string) => screen.getByRole('listitem', { name: label });

const order = () =>
  screen.getAllByRole('listitem').map((listItem) => listItem.getAttribute('aria-label'));

/** The pointer's vertical position at a fraction of an item's height: 0 its top, 1 its bottom. */
const at = (label: string, fraction: number) =>
  item(label).getBoundingClientRect().top + fraction * ITEM_HEIGHT;

const fireDragEvent = (
  name: 'dragStart' | 'dragEnter' | 'dragOver' | 'drop',
  node: Element,
  clientY: number
) => {
  const event = createEvent[name](node);
  Object.defineProperties(event, { clientX: { value: 0 }, clientY: { value: clientY } });
  fireEvent(node, event);
};

const nextFrame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

const startDragging = async (label: string) => {
  fireDragEvent('dragStart', screen.getByRole('button', { name: `Drag ${label}` }), at(label, 0.5));
  await nextFrame();
};

// A hover reads the position of the event before: `dragenter` sets it, `dragover` hovers there.
const dragOver = async (label: string, fraction: number) => {
  const y = at(label, fraction);
  fireDragEvent('dragEnter', item(label), y);
  fireDragEvent('dragOver', item(label), y);
  await nextFrame();
};

const drop = (label: string, fraction: number) => {
  fireDragEvent('drop', item(label), at(label, fraction));
};

describe('useDragAndDrop', () => {
  beforeEach(() => {
    jest
      .spyOn(HTMLLIElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function getBoundingClientRect(this: HTMLLIElement) {
        const top = screen.getAllByRole('listitem').indexOf(this) * ITEM_HEIGHT;
        return {
          x: 0,
          y: top,
          top,
          bottom: top + ITEM_HEIGHT,
          left: 0,
          right: 100,
          width: 100,
          height: ITEM_HEIGHT,
          toJSON: () => ({}),
        };
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('moves an item down once the pointer passes the middle of an item below it', async () => {
    const onMoveItem = jest.fn();
    const onDropItem = jest.fn();
    render(<List onMoveItem={onMoveItem} onDropItem={onDropItem} />);

    await startDragging('Hero');
    await dragOver('Footer', 0.25);
    expect(onMoveItem).not.toHaveBeenCalled();

    await dragOver('Footer', 0.75);
    expect(onMoveItem).toHaveBeenCalledWith(2, 0);
    expect(order()).toEqual(['Carousel', 'Footer', 'Hero']);

    // The item moved under the pointer, which stays where it is.
    await dragOver('Hero', 0.75);
    drop('Hero', 0.75);

    expect(onMoveItem).toHaveBeenCalledTimes(1);
    expect(onDropItem).toHaveBeenCalledWith(2, 2);
    expect(order()).toEqual(['Carousel', 'Footer', 'Hero']);
  });

  it('moves an item up once the pointer passes the middle of an item above it', async () => {
    const onMoveItem = jest.fn();
    const onDropItem = jest.fn();
    render(<List onMoveItem={onMoveItem} onDropItem={onDropItem} />);

    await startDragging('Footer');
    await dragOver('Hero', 0.75);
    expect(onMoveItem).not.toHaveBeenCalled();

    await dragOver('Hero', 0.25);
    expect(onMoveItem).toHaveBeenCalledWith(0, 2);
    expect(order()).toEqual(['Footer', 'Hero', 'Carousel']);

    await dragOver('Footer', 0.25);
    drop('Footer', 0.25);

    expect(onMoveItem).toHaveBeenCalledTimes(1);
    expect(onDropItem).toHaveBeenCalledWith(0, 0);
  });

  it('does not move an item over itself', async () => {
    const onMoveItem = jest.fn();
    const onDropItem = jest.fn();
    render(<List onMoveItem={onMoveItem} onDropItem={onDropItem} />);

    await startDragging('Carousel');
    await dragOver('Carousel', 0.9);
    await dragOver('Carousel', 0.1);
    drop('Carousel', 0.1);

    expect(onMoveItem).not.toHaveBeenCalled();
    expect(onDropItem).toHaveBeenCalledWith(1, 1);
    expect(order()).toEqual(['Hero', 'Carousel', 'Footer']);
  });

  it('gives onDropItem the dragged and target indexes when items move only on drop', async () => {
    const onDropItem = jest.fn();
    render(<List onDropItem={onDropItem} />);

    await startDragging('Hero');
    await dragOver('Footer', 0.75);
    drop('Footer', 0.75);

    expect(onDropItem).toHaveBeenCalledTimes(1);
    expect(onDropItem).toHaveBeenCalledWith(0, 2);
    expect(order()).toEqual(['Hero', 'Carousel', 'Footer']);
  });
});
