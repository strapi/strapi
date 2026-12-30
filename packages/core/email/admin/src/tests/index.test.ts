import admin from '../index';

type SettingsLink = {
  id: string;
  shouldDisplay?: (client: { get: jest.Mock }) => Promise<boolean>;
};

const templatesLink = (): SettingsLink => {
  const links: SettingsLink[] = [];
  const app = {
    addSettingsLink: (_section: unknown, link: SettingsLink) => {
      links.push(link);
    },
    registerPlugin: jest.fn(),
  };

  (admin as { register: (app: never) => void }).register(app as never);

  return links.find((link) => link.id === 'templates') as SettingsLink;
};

const listOf = (items: unknown[]) => ({
  get: jest.fn().mockResolvedValue({ data: { data: items } }),
});

describe('Email settings: the Templates link', () => {
  it('is hidden when no template is registered', async () => {
    const client = listOf([]);

    await expect(templatesLink().shouldDisplay?.(client)).resolves.toBe(false);
    expect(client.get).toHaveBeenCalledWith('/email/templates');
  });

  it('is shown when a template is registered', async () => {
    await expect(templatesLink().shouldDisplay?.(listOf([{ key: 'a.b' }]))).resolves.toBe(true);
  });
});
