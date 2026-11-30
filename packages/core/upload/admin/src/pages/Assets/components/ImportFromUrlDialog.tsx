import * as React from 'react';

import { UnsavedChangesModal } from '@strapi/admin/strapi-admin';
import { Button, Field, Modal, Textarea } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { validateUrls } from '../../../utils/files';
import { getTranslationKey } from '../../../utils/translations';

interface ImportFromUrlDialogProps {
  open: boolean;
  onClose: () => void;
  onUpload: (urls: string[]) => Promise<void>;
}

export const ImportFromUrlDialog = ({ open, onClose, onUpload }: ImportFromUrlDialogProps) => {
  const { formatMessage } = useIntl();
  const [urls, setUrls] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);

  const handleClose = () => {
    setUrls('');
    setError(null);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Validate URLs
    const { urls: validUrls, error: validationError } = validateUrls(urls);
    if (validationError) {
      setError(formatMessage(validationError.message, validationError.values));
      return;
    }

    setError(null);

    // Close dialog and let the mutation handle fetching and uploading
    handleClose();

    // Pass URLs to mutation which handles fetching and upload progress
    await onUpload(validUrls);
  };

  return (
    <UnsavedChangesModal
      open={open}
      onOpenChange={(isOpen) => !isOpen && handleClose()}
      hasUnsavedChanges={urls.trim() !== ''}
    >
      <Modal.Content>
        <form onSubmit={handleSubmit}>
          <Modal.Header closeLabel={formatMessage({ id: 'global.close', defaultMessage: 'Close' })}>
            <Modal.Title>
              {formatMessage({
                id: getTranslationKey('modal.url.title'),
                defaultMessage: 'Import from URL',
              })}
            </Modal.Title>
          </Modal.Header>

          <Modal.Body>
            <Field.Root
              error={error || undefined}
              hint={formatMessage({
                id: getTranslationKey('input.url.description'),
                defaultMessage: 'Separate your URL links by a carriage return.',
              })}
            >
              <Field.Label>
                {formatMessage({
                  id: getTranslationKey('input.url.label'),
                  defaultMessage: 'URL(s)',
                })}
              </Field.Label>
              <Textarea
                name="urls"
                minHeight="unset"
                rows={Math.min(urls.split('\n').length, 7)}
                maxHeight="10.5rem"
                placeholder={formatMessage({
                  id: getTranslationKey('input.url.placeholder'),
                  defaultMessage: 'Empty',
                })}
                value={urls}
                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
                  setUrls(e.target.value);
                  setError(null);
                }}
              />
              <Field.Hint />
              <Field.Error />
            </Field.Root>
          </Modal.Body>

          <Modal.Footer>
            <Modal.Close>
              <Button variant="tertiary">
                {formatMessage({
                  id: 'app.components.Button.cancel',
                  defaultMessage: 'Cancel',
                })}
              </Button>
            </Modal.Close>
            <Button type="submit">
              {formatMessage({
                id: getTranslationKey('modal.url.upload'),
                defaultMessage: 'Upload',
              })}
            </Button>
          </Modal.Footer>
        </form>
      </Modal.Content>
    </UnsavedChangesModal>
  );
};
