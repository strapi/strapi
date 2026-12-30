/* eslint-disable testing-library/no-node-access */
import { render, screen } from '@testing-library/react';
import { Transforms, createEditor } from 'slate';

import { mockImage } from '../../tests/mock-schema';
import { headingBlocks } from '../Heading';
import { imageBlocks } from '../Image';

import { Wrapper } from './Wrapper';

describe('Heading', () => {
  it('renders a heading block properly', () => {
    render(
      headingBlocks['heading-two'].renderElement({
        children: 'Some heading',
        element: { type: 'heading', level: 2, children: [{ type: 'text', text: 'Some heading' }] },
        attributes: {
          'data-slate-node': 'element',
          ref: null,
        },
      }),
      {
        wrapper: Wrapper,
      }
    );

    const heading = screen.getByRole('heading', { level: 2, name: 'Some heading' });
    expect(heading).toBeInTheDocument();
  });

  it('converts a code block to a heading', () => {
    const baseEditor = createEditor();
    baseEditor.children = [
      {
        type: 'code',
        children: [
          {
            type: 'text',
            text: 'Line of code',
          },
        ],
      },
    ];

    Transforms.select(baseEditor, {
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 0 },
    });

    headingBlocks['heading-six'].handleConvert!(baseEditor);
  });

  it('splits a list when converting a list item to a heading', () => {
    const baseEditor = createEditor();
    baseEditor.children = [
      {
        type: 'list',
        format: 'ordered',
        children: [
          {
            type: 'list-item',
            children: [{ type: 'text', text: 'List item 1' }],
          },
          {
            type: 'list-item',
            children: [{ type: 'text', text: 'List item 2' }],
          },
          {
            type: 'list-item',
            children: [{ type: 'text', text: 'List item 3' }],
          },
        ],
      },
    ];

    Transforms.select(baseEditor, {
      anchor: { path: [0, 1, 0], offset: 0 },
      focus: { path: [0, 1, 0], offset: 0 },
    });

    headingBlocks['heading-one'].handleConvert!(baseEditor);

    expect(baseEditor.children).toEqual([
      {
        type: 'list',
        format: 'ordered',
        children: [
          {
            type: 'list-item',
            children: [{ type: 'text', text: 'List item 1' }],
          },
        ],
      },
      {
        type: 'heading',
        level: 1,
        children: [{ type: 'text', text: 'List item 2' }],
      },
      {
        type: 'list',
        format: 'ordered',
        children: [
          {
            type: 'list-item',
            children: [{ type: 'text', text: 'List item 3' }],
          },
        ],
      },
    ]);
  });

  it('preserves image blocks when converting a selection containing an image to a heading', () => {
    const baseEditor = imageBlocks.image.plugin!(createEditor());
    baseEditor.children = [
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'First' }],
      },
      {
        type: 'image',
        image: mockImage,
        children: [{ type: 'text', text: '' }],
      },
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'Second' }],
      },
    ];

    Transforms.select(baseEditor, {
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [2, 0], offset: 6 },
    });

    headingBlocks['heading-one'].handleConvert!(baseEditor);

    expect(baseEditor.children).toEqual([
      {
        type: 'heading',
        level: 1,
        children: [{ type: 'text', text: 'First' }],
      },
      {
        type: 'image',
        image: mockImage,
        children: [{ type: 'text', text: '' }],
      },
      {
        type: 'heading',
        level: 1,
        children: [{ type: 'text', text: 'Second' }],
      },
    ]);
  });

  it('does not convert the next block when the selection ends at offset 0 of the next block', () => {
    const baseEditor = createEditor();
    baseEditor.children = [
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'First' }],
      },
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'Second' }],
      },
    ];

    Transforms.select(baseEditor, {
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [1, 0], offset: 0 },
    });

    headingBlocks['heading-one'].handleConvert!(baseEditor);

    expect(baseEditor.children).toEqual([
      {
        type: 'heading',
        level: 1,
        children: [{ type: 'text', text: 'First' }],
      },
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'Second' }],
      },
    ]);
  });

  it('does not convert the next block when a mid-line selection ends at offset 0 of the next block', () => {
    const baseEditor = createEditor();
    baseEditor.children = [
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'First' }],
      },
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'Second' }],
      },
    ];

    Transforms.select(baseEditor, {
      anchor: { path: [0, 0], offset: 2 },
      focus: { path: [1, 0], offset: 0 },
    });

    headingBlocks['heading-one'].handleConvert!(baseEditor);

    expect(baseEditor.children).toEqual([
      {
        type: 'heading',
        level: 1,
        children: [{ type: 'text', text: 'First' }],
      },
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'Second' }],
      },
    ]);
  });
});
