import { act, fireEvent } from '@testing-library/react';
import { render, renderHook, screen, waitFor } from '@tests/utils';
import * as yup from 'yup';

import { clearUnsavedChangesChecks, hasUnsavedChanges } from '../../utils/unsavedChangesRegistry';
import { Blocker, Form, useField, useForm } from '../Form';

const createFormWrapper = (initialErrors: React.ComponentProps<typeof Form>['initialErrors']) =>
  function ({ children }: { children: React.ReactNode }) {
    return (
      <Form method="POST" initialErrors={initialErrors}>
        {children}
      </Form>
    );
  };

describe('useField hook', () => {
  it('formats and returns nested error messages correctly for field constraints', () => {
    const expectedError = 'This attribute must be unique';
    const initialErrors = {
      repeatable: [
        {
          nestedUnique: {
            TextShort: 'Another error message',
          },
        },
        {
          nestedUnique: {
            nestedLevelOne: {
              nestedLevelTwo: {
                Unique: expectedError,
              },
            },
          },
        },
      ],
    };

    const { result } = renderHook(
      () => useField('repeatable.1.nestedUnique.nestedLevelOne.nestedLevelTwo.Unique'),
      {
        wrapper: createFormWrapper(initialErrors),
      }
    );

    expect(result.current.error).toEqual(expectedError);
  });

  it('formats and returns error messages correctly for translation message descriptors', () => {
    const messageDescriptor = {
      id: 'unique.attribute.error',
      defaultMessage: 'This attribute must be unique',
    };
    const initialErrors = {
      nested: {
        uniqueAttribute: messageDescriptor,
      },
    };

    const { result } = renderHook(() => useField('nested.uniqueAttribute'), {
      wrapper: createFormWrapper(initialErrors),
    });

    expect(result.current.error).toEqual('This attribute must be unique');
  });

  it('handles mixed error types correctly', () => {
    const messageDescriptor = {
      id: 'mixed.error',
      defaultMessage: 'Mixed error message',
    };
    const initialErrors = {
      mixed: {
        errorField: messageDescriptor,
        stringError: 'String error message',
        otherError: 123, // Non-string, non-descriptor error
      },
    };

    const { result } = renderHook(() => useField('mixed.otherError'), {
      wrapper: createFormWrapper(initialErrors),
    });

    expect(result.current.error).toBeUndefined();
  });

  it('handles errors associated with array indices', () => {
    const initialErrors = {
      array: [
        {
          field: 'Error on first array item',
        },
        {
          field: 'Error on second array item',
        },
      ],
    };

    const { result } = renderHook(() => useField('array.0.field'), {
      wrapper: createFormWrapper(initialErrors),
    });

    expect(result.current.error).toEqual('Error on first array item');
  });

  it('returns undefined when there are no errors', () => {
    const initialErrors = {};

    const { result } = renderHook(() => useField('no.errors.field'), {
      wrapper: createFormWrapper(initialErrors),
    });

    expect(result.current.error).toBeUndefined();
  });

  it('returns undefined for non-existent error paths', () => {
    const initialErrors = {
      valid: {
        path: 'Error message',
      },
    };

    const { result } = renderHook(() => useField('invalid.path'), {
      wrapper: createFormWrapper(initialErrors),
    });

    expect(result.current.error).toBeUndefined();
  });

  it('handles multi-select change events from input-like targets', () => {
    const { result } = renderHook(() => useField('options'), {
      wrapper: createFormWrapper({}),
    });

    act(() => {
      result.current.onChange({
        target: {
          name: 'options',
          type: 'select-multiple',
          value: '',
          multiple: true,
          options: [
            { selected: true, value: 'first' },
            { selected: false, value: 'second' },
            { selected: true, value: 'third' },
          ],
        },
      } as unknown as React.ChangeEvent<HTMLInputElement>);
    });

    expect(result.current.value).toEqual(['first', 'third']);
  });
});

describe('Form validation', () => {
  const NameField = () => {
    const field = useField<string>('name');

    return (
      <>
        <input aria-label="Name" name="name" value={field.value ?? ''} onChange={field.onChange} />
        {field.error && <span>{field.error}</span>}
      </>
    );
  };

  const ValidationActions = ({ onResult }: { onResult: (result: unknown) => void }) => {
    const validate = useForm('ValidationActions', (state) => state.validate);

    return (
      <>
        <button type="button" onClick={async () => onResult(await validate(true))}>
          Validate with errors
        </button>
        <button type="button" onClick={async () => onResult(await validate(false))}>
          Validate silently
        </button>
      </>
    );
  };

  it('preserves displayed errors when validation does not set errors', async () => {
    const onResult = jest.fn();
    const validationSchema = yup.object({ name: yup.string().required('Name is required') });
    const { user } = render(
      <Form method="POST" initialValues={{ name: '' }} validationSchema={validationSchema}>
        <NameField />
        <ValidationActions onResult={onResult} />
      </Form>
    );

    await user.click(screen.getByRole('button', { name: 'Validate with errors' }));
    expect(await screen.findByText('Name is required')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Validate silently' }));
    expect(onResult).toHaveBeenLastCalledWith({ errors: { name: 'Name is required' } });
    expect(screen.getByText('Name is required')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Ada');
    await user.click(screen.getByRole('button', { name: 'Validate with errors' }));
    await waitFor(() => expect(screen.queryByText('Name is required')).not.toBeInTheDocument());
  });
});

describe('Blocker unsaved-changes registration', () => {
  const NameField = () => {
    const field = useField<string>('name');

    return (
      <input aria-label="name" name="name" value={field.value ?? ''} onChange={field.onChange} />
    );
  };

  const renderForm = (onSubmit: React.ComponentProps<typeof Form>['onSubmit']) =>
    render(
      <Form method="PUT" initialValues={{ name: 'initial' }} onSubmit={onSubmit}>
        <NameField />
        <Blocker />
        <button type="submit">Save</button>
      </Form>
    );

  afterEach(() => {
    clearUnsavedChangesChecks();
  });

  it('reports nothing to lose while the form is untouched', () => {
    renderForm(jest.fn());

    expect(hasUnsavedChanges()).toBe(false);
  });

  it('reports unsaved edits once a field changes', async () => {
    const { user } = renderForm(jest.fn());

    await user.type(screen.getByLabelText('name'), '-edited');

    expect(hasUnsavedChanges()).toBe(true);
  });

  /**
   * A session that dies mid-save must still warn: the submit that would have
   * cleared the edits is the one that just failed.
   */
  it('still reports unsaved edits while a submit is in flight', async () => {
    const neverSettles = jest.fn(() => new Promise<void>(() => {}));
    const { user } = renderForm(neverSettles);

    await user.type(screen.getByLabelText('name'), '-edited');
    // jsdom doesn't submit a form when its submit button is clicked.
    // eslint-disable-next-line testing-library/no-node-access
    fireEvent.submit(screen.getByLabelText('name').closest('form')!);

    await waitFor(() => expect(neverSettles).toHaveBeenCalled());
    expect(hasUnsavedChanges()).toBe(true);
  });
});
