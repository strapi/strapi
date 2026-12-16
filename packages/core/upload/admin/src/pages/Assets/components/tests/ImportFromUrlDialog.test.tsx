import { fireEvent, render, screen } from '@tests/utils';
import { ReactIntlErrorCode, IntlProvider } from 'react-intl';

import adminJa from '../../../../../../../admin/admin/src/translations/ja.json';
import { prefixPluginTranslations } from '../../../../legacy/utils/prefixPluginTranslations';
import ja from '../../../../translations/ja.json';
import { ImportFromUrlDialog } from '../ImportFromUrlDialog';

describe('ImportFromUrlDialog', () => {
  it('shows an invalid URL error in the admin locale', async () => {
    const onUpload = jest.fn();
    const { user } = render(
      <IntlProvider
        locale="ja"
        messages={{ ...adminJa, ...prefixPluginTranslations(ja, 'upload') }}
        onError={(error) => {
          if (error.code !== ReactIntlErrorCode.MISSING_TRANSLATION) throw error;
        }}
      >
        <ImportFromUrlDialog open onClose={jest.fn()} onUpload={onUpload} />
      </IntlProvider>
    );

    await user.type(screen.getByRole('textbox'), 'not a URL');
    const submitButton = screen.getByRole<HTMLButtonElement>('button', {
      name: /^(Upload|アップロード)$/,
    });
    if (!submitButton.form) {
      throw new Error('The upload button must belong to the URL form');
    }
    fireEvent.submit(submitButton.form);

    expect(await screen.findByText('無効なURLです。「not a URL」')).toBeInTheDocument();
    expect(onUpload).not.toHaveBeenCalled();
  });
});
