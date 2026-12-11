import { Field, SingleSelect } from '@strapi/design-system';
import { render, screen } from '@tests/utils';

import { HOOKS } from '../../constants';
import {
  ReleaseSelectOptions,
  useReleaseSelectGroups,
  type GroupReleasesInSelectArgs,
} from '../ReleaseSelectOptions';

const releases = [
  { id: 1, name: 'France spring', space: 'fr' },
  { id: 2, name: 'Global launch', space: null },
];

const Select = () => {
  const { groups, help, count } = useReleaseSelectGroups(releases);

  return (
    <Field.Root hint={help}>
      <span>{count} releases offered</span>
      <Field.Label>Select a release</Field.Label>
      <SingleSelect onChange={() => {}}>
        <ReleaseSelectOptions groups={groups} />
      </SingleSelect>
      <Field.Hint />
    </Field.Root>
  );
};

const renderSelect = (runHookWaterfall?: (name: string, initialValue: unknown) => unknown) =>
  render(<Select />, { providerOptions: runHookWaterfall ? { runHookWaterfall } : undefined });

describe('ReleaseSelectOptions', () => {
  it('lists every release without a plugin', async () => {
    const { user } = renderSelect();

    await user.click(screen.getByRole('combobox', { name: 'Select a release' }));

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'France spring',
      'Global launch',
    ]);
  });

  it('shows the groups and help line a plugin gives', async () => {
    type Args = GroupReleasesInSelectArgs<(typeof releases)[number]>;
    const run = jest.fn((name: string, initialValue: unknown) => {
      const args = initialValue as Args;

      return name === HOOKS.GROUP_RELEASES_IN_SELECT
        ? {
            ...args,
            groups: [
              {
                label: 'France',
                releases: args.releases.filter((release) => release.space === 'fr'),
              },
              {
                label: { id: 'spaces.project-wide', defaultMessage: 'Project-wide' },
                releases: args.releases.filter((release) => release.space === null),
              },
              { label: 'Empty', releases: [] },
            ],
            help: 'Releases of France and project-wide releases.',
          }
        : args;
    });

    const { user } = renderSelect(run);

    expect(run).toHaveBeenCalledWith(HOOKS.GROUP_RELEASES_IN_SELECT, {
      releases,
      groups: [{ releases }],
    });
    expect(screen.getByText('Releases of France and project-wide releases.')).toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: 'Select a release' }));

    expect(screen.getByText('France')).toBeInTheDocument();
    expect(screen.getByText('Project-wide')).toBeInTheDocument();
    // A group without releases shows no label
    expect(screen.queryByText('Empty')).not.toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });

  it('counts only the releases the groups offer', async () => {
    renderSelect((name, args) =>
      name === HOOKS.GROUP_RELEASES_IN_SELECT ? { ...(args as object), groups: [] } : args
    );

    expect(screen.getByText('0 releases offered')).toBeInTheDocument();
  });

  it("keeps core's list when a handler returns nothing", async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    renderSelect((name, args) => (name === HOOKS.GROUP_RELEASES_IN_SELECT ? undefined : args));

    expect(screen.getByText('2 releases offered')).toBeInTheDocument();
    warn.mockRestore();
  });

  it("keeps core's list when a plugin returns something else", async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const { user } = renderSelect((name, args) =>
      name === HOOKS.GROUP_RELEASES_IN_SELECT ? { groups: [{ label: 'No releases key' }] } : args
    );

    await user.click(screen.getByRole('combobox', { name: 'Select a release' }));

    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
