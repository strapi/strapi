import { act, fireEvent } from '@testing-library/react';
import { render, renderHook, screen, waitFor } from '@tests/utils';
import * as z from 'zod/v4';

import { clearUnsavedChangesChecks, hasUnsavedChanges } from '../../utils/unsavedChangesRegistry';
import { Blocker, Form, useField } from '../Form';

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

describe('Form validationSchema with Zod', () => {
  it('validates values with a Zod schema and surfaces nested field errors', async () => {
    const onSubmit = jest.fn();
    const schema = z.object({
      name: z.string().min(3, 'Name is too short'),
      nested: z.object({
        email: z.string().min(1, 'Email is required'),
      }),
    });

    const Fields = () => {
      const name = useField('name');
      const email = useField('nested.email');
      return (
        <>
          <input
            aria-label="name"
            name="name"
            value={String(name.value ?? '')}
            onChange={(e) => name.onChange('name', e.target.value)}
          />
          {name.error && <span role="alert">{name.error}</span>}
          <input
            aria-label="email"
            name="nested.email"
            value={String(email.value ?? '')}
            onChange={(e) => email.onChange('nested.email', e.target.value)}
          />
          {email.error && <span role="alert">{email.error}</span>}
        </>
      );
    };

    const { user } = render(
      <Form
        method="POST"
        initialValues={{ name: 'a', nested: { email: '' } }}
        validationSchema={schema}
        onSubmit={onSubmit}
      >
        <Fields />
      </Form>
    );

    // eslint-disable-next-line testing-library/no-node-access
    fireEvent.submit(screen.getByLabelText('name').closest('form')!);

    expect(await screen.findByText('Name is too short')).toBeInTheDocument();
    expect(screen.getByText('Email is required')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('name'));
    await user.type(screen.getByLabelText('name'), 'Valid');
    await user.type(screen.getByLabelText('email'), 'a@b.com');

    // eslint-disable-next-line testing-library/no-node-access
    fireEvent.submit(screen.getByLabelText('name').closest('form')!);

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        { name: 'Valid', nested: { email: 'a@b.com' } },
        expect.any(Object)
      );
    });
  });
});
