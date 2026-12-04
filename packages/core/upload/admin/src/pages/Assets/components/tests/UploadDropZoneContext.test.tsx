import * as React from 'react';

import { fireEvent, render, screen } from '@tests/utils';

import { UploadDropZoneProvider, useUploadDropZone } from '../DropZone/UploadDropZoneContext';

describe('UploadDropZoneProvider', () => {
  it('keeps the value stable until dragging changes', () => {
    const renderConsumer = jest.fn();
    const Consumer = React.memo(() => {
      const { isDragging } = useUploadDropZone();

      renderConsumer(isDragging);

      return <span>{String(isDragging)}</span>;
    });
    const onDrop = jest.fn();
    const { rerender } = render(
      <UploadDropZoneProvider onDrop={onDrop}>
        <Consumer />
      </UploadDropZoneProvider>
    );

    expect(screen.getByText('false')).toBeInTheDocument();
    expect(renderConsumer).toHaveBeenCalledTimes(1);

    rerender(
      <UploadDropZoneProvider onDrop={onDrop}>
        <Consumer />
      </UploadDropZoneProvider>
    );

    expect(renderConsumer).toHaveBeenCalledTimes(1);

    fireEvent.dragEnter(screen.getByTestId('assets-dropzone'), {
      dataTransfer: { types: ['Files'] },
    });

    expect(screen.getByText('true')).toBeInTheDocument();
    expect(renderConsumer).toHaveBeenCalledTimes(2);
  });

  const dragOver = () => {
    const dataTransfer = { types: ['Files'], dropEffect: 'move' };
    fireEvent.dragOver(screen.getByTestId('assets-dropzone'), { dataTransfer });

    return dataTransfer.dropEffect;
  };

  const dropFile = () =>
    fireEvent.drop(screen.getByTestId('assets-dropzone'), {
      dataTransfer: { types: ['Files'], files: [new File(['x'], 'a.png')] },
    });

  it('shows a copy cursor and uploads when it is on', () => {
    const onDrop = jest.fn();
    render(<UploadDropZoneProvider onDrop={onDrop}>content</UploadDropZoneProvider>);

    expect(dragOver()).toBe('copy');
    dropFile();
    expect(onDrop).toHaveBeenCalledTimes(1);
  });

  it('says with the cursor that a disabled zone takes nothing', () => {
    const onDrop = jest.fn();
    render(
      <UploadDropZoneProvider onDrop={onDrop} disabled>
        content
      </UploadDropZoneProvider>
    );

    expect(dragOver()).toBe('none');
    dropFile();
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('lets a disabled zone explain a refused drop instead of uploading', () => {
    const onDrop = jest.fn();
    const onRefusedDrop = jest.fn();
    render(
      <UploadDropZoneProvider onDrop={onDrop} disabled onRefusedDrop={onRefusedDrop}>
        content
      </UploadDropZoneProvider>
    );

    // The browser fires no drop on a `none` cursor, so this one stays `copy`
    expect(dragOver()).toBe('copy');
    dropFile();
    expect(onRefusedDrop).toHaveBeenCalledTimes(1);
    expect(onDrop).not.toHaveBeenCalled();
  });
});
