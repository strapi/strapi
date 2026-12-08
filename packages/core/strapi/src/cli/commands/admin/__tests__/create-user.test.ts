import { Readable } from 'node:stream';
import inquirer from 'inquirer';
import { action as createAdminCommand } from '../create-user';

const roleId = 1;
const load = jest.fn(() => mock) as any;

const create = jest.fn();
const getSuperAdmin = jest.fn(() => Promise.resolve({ id: roleId }));
const exists = jest.fn();

const adminServices: Record<string, unknown> = {
  user: {
    create,
    exists,
  },
  role: {
    getSuperAdmin,
  },
};

const mock = {
  load,
  service: jest.fn((uid: string) => adminServices[uid.slice('admin::'.length)]),
};

jest.mock('@strapi/core', () => {
  const createStrapi: any = jest.fn(() => mock);
  const compileStrapi = jest.fn();

  return { createStrapi, compileStrapi };
});

describe('admin:create command', () => {
  beforeEach(() => {
    load.mockClear();
    create.mockClear();
    getSuperAdmin.mockClear();
  });

  test('createAdminCommand accepts direct input', async () => {
    const email = 'email@email.fr';
    const password = 'testPasword1234';
    const firstname = 'John';
    const lastname = 'Doe';

    const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});

    await createAdminCommand({ email, password, firstname, lastname });

    expect(mockExit).toHaveBeenCalledWith(0);
    expect(consoleLog).toHaveBeenCalled();
    expect(load).toHaveBeenCalled();
    expect(getSuperAdmin).toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ email, password, firstname, lastname })
    );

    mockExit.mockRestore();
    consoleLog.mockRestore();
  });

  // `--password` accepted a tab before `--password-stdin` existed, and the admin login accepts
  // one too. Only line breaks are refused.
  test('accepts a tab in --password', async () => {
    const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});

    await createAdminCommand({
      email: 'email@email.fr',
      password: 'Secret\t123',
      firstname: 'John',
    });

    expect(create).toHaveBeenCalledWith(expect.objectContaining({ password: 'Secret\t123' }));
    expect(mockExit).toHaveBeenCalledWith(0);

    mockExit.mockRestore();
    consoleLog.mockRestore();
  });

  test.each(['Secret123\n', 'Secret123\r'])('rejects %j in --password', async (password) => {
    const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      createAdminCommand({ email: 'email@email.fr', password, firstname: 'John' })
    ).rejects.toThrow('exit');

    expect(consoleError).toHaveBeenCalledWith('Password must not contain line breaks');
    expect(mockExit).toHaveBeenCalledWith(1);
    expect(create).not.toHaveBeenCalled();

    mockExit.mockRestore();
    consoleError.mockRestore();
  });

  describe('--password-stdin', () => {
    const user = { email: 'email@email.fr', firstname: 'John', lastname: 'Doe' };
    const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin')!;

    const setStdin = (content: string) => {
      Object.defineProperty(process, 'stdin', {
        configurable: true,
        value: Object.assign(Readable.from([Buffer.from(content)]), { isTTY: true }),
      });
    };

    afterEach(() => {
      Object.defineProperty(process, 'stdin', stdinDescriptor);
      delete process.env.STRAPI_INITIAL_ADMIN_PASSWORD;
    });

    test.each([
      ['\n', 'stdinPassword123\n'],
      ['\r\n', 'stdinPassword123\r\n'],
    ])(
      'reads the password from stdin without a final %j, and does not prompt',
      async (_, input) => {
        setStdin(input);

        const mockInquiry = jest.spyOn(inquirer, 'prompt');
        const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
        const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});

        await createAdminCommand({ ...user, passwordStdin: true });

        expect(mockInquiry).not.toHaveBeenCalled();
        expect(create).toHaveBeenCalledWith(
          expect.objectContaining({
            ...user,
            password: 'stdinPassword123',
            registrationToken: null,
          })
        );
        expect(mockExit).toHaveBeenCalledWith(0);

        mockInquiry.mockRestore();
        mockExit.mockRestore();
        consoleLog.mockRestore();
      }
    );

    // One line break is removed. A second one, or a `\r` without its `\n`, stays in the password,
    // and the login form cannot send it.
    test.each(['stdinPassword123\n\n', 'stdinPassword123\r'])(
      'rejects %j, which keeps a line break',
      async (input) => {
        setStdin(input);

        const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
          throw new Error('exit');
        });
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

        await expect(createAdminCommand({ ...user, passwordStdin: true })).rejects.toThrow('exit');

        expect(consoleError).toHaveBeenCalledWith('Password must not contain line breaks');
        expect(mockExit).toHaveBeenCalledWith(1);
        expect(create).not.toHaveBeenCalled();

        mockExit.mockRestore();
        consoleError.mockRestore();
      }
    );

    // An encoding with a byte order mark, for example in a PowerShell pipe or a file saved by
    // Windows PowerShell 5.1, puts U+FEFF before the password.
    test('removes a byte order mark at the start of stdin', async () => {
      setStdin('\uFEFFstdinPassword123\r\n');

      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});

      await createAdminCommand({ ...user, passwordStdin: true });

      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ password: 'stdinPassword123' })
      );
      expect(mockExit).toHaveBeenCalledWith(0);

      mockExit.mockRestore();
      consoleLog.mockRestore();
    });

    test('rejects an empty stdin', async () => {
      setStdin('');

      // throw so the code will stop executing
      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      await expect(createAdminCommand({ ...user, passwordStdin: true })).rejects.toThrow('exit');

      expect(consoleError).toHaveBeenCalledWith('Password must be at least 8 characters long');
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(create).not.toHaveBeenCalled();

      mockExit.mockRestore();
      consoleError.mockRestore();
    });

    // stdin is the password, not the answers of a prompt. At a terminal, an empty stdin and no
    // other option must fail the validation, not open the prompt.
    test('does not prompt at a terminal when stdin is empty and no other option is passed', async () => {
      setStdin('');

      const mockInquiry = jest.spyOn(inquirer, 'prompt').mockResolvedValue({ confirm: false });
      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      await expect(createAdminCommand({ passwordStdin: true })).rejects.toThrow('exit');

      expect(mockInquiry).not.toHaveBeenCalled();
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(create).not.toHaveBeenCalled();

      mockInquiry.mockRestore();
      mockExit.mockRestore();
      consoleError.mockRestore();
    });

    test('rejects --password with --password-stdin', async () => {
      setStdin('stdinPassword123');

      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      await expect(
        createAdminCommand({ ...user, password: 'flagPassword123', passwordStdin: true })
      ).rejects.toThrow('exit');

      expect(consoleError).toHaveBeenCalledWith('Use --password or --password-stdin, not both');
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(create).not.toHaveBeenCalled();

      mockExit.mockRestore();
      consoleError.mockRestore();
    });
  });

  // create-strapi-app reads STRAPI_INITIAL_ADMIN_PASSWORD. admin:create-user must not: with the
  // variable left set, a run without a password would create an active super admin, not an invite.
  test('ignores STRAPI_INITIAL_ADMIN_PASSWORD and creates an invite without --password', async () => {
    process.env.STRAPI_INITIAL_ADMIN_PASSWORD = 'envPassword123';

    const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});

    try {
      await createAdminCommand({ email: 'email@email.fr', firstname: 'John' });

      expect(create).toHaveBeenCalledWith(
        expect.not.objectContaining({ password: expect.anything() })
      );
    } finally {
      delete process.env.STRAPI_INITIAL_ADMIN_PASSWORD;
      mockExit.mockRestore();
      consoleLog.mockRestore();
    }
  });

  test('rejects an empty --password', async () => {
    const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      createAdminCommand({ email: 'email@email.fr', firstname: 'John', password: '' })
    ).rejects.toThrow('exit');

    expect(consoleError).toHaveBeenCalledWith('Password must be at least 8 characters long');
    expect(create).not.toHaveBeenCalled();

    mockExit.mockRestore();
    consoleError.mockRestore();
  });

  describe('Handles prompt input', () => {
    test('Only prompt on TTY', async () => {
      const tmpTTY = process.stdin.isTTY;
      process.stdin.isTTY = false;

      // throw so the code will stop executing
      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });

      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      await createAdminCommand().catch((err) => {
        expect(err).toEqual(new Error('exit'));
      });

      expect(consoleError).toBeCalledWith('First name is required');
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(load).not.toHaveBeenCalled();
      expect(getSuperAdmin).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();

      process.stdin.isTTY = tmpTTY;
      mockExit.mockRestore();
      consoleError.mockRestore();
    });

    test('Stops if not confirmed', async () => {
      process.stdin.isTTY = true;
      const email = 'email@email.fr';
      const password = 'testPasword1234';
      const firstname = 'John';
      const lastname = 'Doe';

      const mockInquiry = jest.spyOn(inquirer, 'prompt').mockResolvedValue({
        email,
        password,
        firstname,
        lastname,
        confirm: false,
      });

      // throw so the code will stop executing
      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });

      await createAdminCommand().catch((err) => {
        expect(err).toEqual(new Error('exit'));
      });

      expect(mockInquiry).toHaveBeenLastCalledWith([
        expect.objectContaining({
          message: expect.any(String),
          name: 'email',
          type: 'input',
        }),
        expect.objectContaining({
          message: expect.any(String),
          name: 'password',
          type: 'password',
        }),
        expect.objectContaining({
          message: expect.any(String),
          name: 'firstname',
          type: 'input',
        }),
        expect.objectContaining({
          message: expect.any(String),
          name: 'lastname',
          type: 'input',
        }),
        expect.objectContaining({
          message: expect.any(String),
          name: 'confirm',
          type: 'confirm',
        }),
      ]);
      expect(mockExit).toHaveBeenCalledWith(0);
      expect(load).not.toHaveBeenCalled();
      expect(getSuperAdmin).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();

      mockExit.mockRestore();
      mockInquiry.mockRestore();
    });

    test('Calls the create method with user input', async () => {
      const email = 'email@email.fr';
      const password = 'testPasword1234';
      const firstname = 'John';
      const lastname = 'Doe';

      const mockInquiry = jest.spyOn(inquirer, 'prompt').mockResolvedValue({
        email,
        password,
        firstname,
        lastname,
        confirm: true,
      });

      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});

      await createAdminCommand();

      expect(mockExit).toHaveBeenCalledWith(0);
      expect(consoleLog).toHaveBeenCalled();
      expect(load).toHaveBeenCalled();
      expect(getSuperAdmin).toHaveBeenCalled();
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ email, password, firstname, lastname })
      );

      mockInquiry.mockRestore();
      mockExit.mockRestore();
      consoleLog.mockRestore();
    });

    test('Creates registration token if password is not passed', async () => {
      const email = 'email@email.fr';
      const firstname = 'John';
      const lastname = 'Doe';

      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
      const mockInquiry = jest.spyOn(inquirer, 'prompt').mockResolvedValue({
        email,
        firstname,
        lastname,
        confirm: true,
      });

      await createAdminCommand();

      expect(getSuperAdmin).toHaveBeenCalled();
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          email,
          firstname,
          lastname,
        })
      );
      expect.not.objectContaining({ password: expect.any(String), registrationToken: null });

      mockInquiry.mockRestore();
      mockExit.mockRestore();
      consoleLog.mockRestore();
    });

    test('Sets registration token to null if password is passed', async () => {
      const email = 'email@email.fr';
      const password = 'testPasword1234';
      const firstname = 'John';
      const lastname = 'Doe';

      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
      const mockInquiry = jest.spyOn(inquirer, 'prompt').mockResolvedValue({
        email,
        password,
        firstname,
        lastname,
        confirm: true,
      });

      await createAdminCommand();

      expect(getSuperAdmin).toHaveBeenCalled();
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ email, password, firstname, lastname, registrationToken: null })
      );

      mockInquiry.mockRestore();
      mockExit.mockRestore();
      consoleLog.mockRestore();
    });

    test('Stops if the user already exists', async () => {
      exists.mockImplementation(() => Promise.resolve(true));

      const email = 'email@email.fr';
      const password = 'testPasword1234';
      const firstname = 'John';
      const lastname = 'Doe';

      const mockInquiry = jest.spyOn(inquirer, 'prompt').mockResolvedValue({
        email,
        password,
        firstname,
        lastname,
        confirm: true,
      });

      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      await createAdminCommand().catch((err) => {
        expect(err).toEqual(new Error('exit'));
      });

      expect(consoleError).toBeCalledWith('User with email "email@email.fr" already exists');
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(exists).toHaveBeenCalledWith(expect.objectContaining({ email }));
      expect(getSuperAdmin).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();

      exists.mockRestore();
      mockExit.mockRestore();
      mockInquiry.mockRestore();
      consoleError.mockRestore();
    });
  });

  describe('Validation', () => {
    test('Handles invalid email', async () => {
      const email = 'email.@email.fr';
      const password = 'testPasword1234';
      const firstname = 'John';
      const lastname = 'Doe';

      const mockInquiry = jest.spyOn(inquirer, 'prompt').mockResolvedValue({
        email,
        password,
        firstname,
        lastname,
        confirm: true,
      });

      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      await createAdminCommand().catch((err) => {
        expect(err).toEqual(new Error('exit'));
      });

      expect(consoleError).toBeCalledWith('Invalid email address');
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(load).not.toHaveBeenCalled();

      exists.mockRestore();
      mockExit.mockRestore();
      mockInquiry.mockRestore();
      consoleError.mockRestore();
    });

    test('Handles short passwords', async () => {
      const email = 'email.@email.fr';
      const password = '123';
      const firstname = 'John';
      const lastname = 'Doe';

      const mockInquiry = jest.spyOn(inquirer, 'prompt').mockReturnValue({
        email,
        password,
        firstname,
        lastname,
        confirm: true,
      } as any);

      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      await createAdminCommand().catch((err) => {
        expect(err).toEqual(new Error('exit'));
      });

      expect(consoleError).toBeCalledWith('Password must be at least 8 characters long');
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(load).not.toHaveBeenCalled();

      exists.mockRestore();
      mockExit.mockRestore();
      mockInquiry.mockRestore();
      consoleError.mockRestore();
    });

    test('Handles passwords without lowercase characters', async () => {
      const email = 'email.@email.fr';
      const password = '12345678';
      const firstname = 'John';
      const lastname = 'Doe';

      const mockInquiry = jest.spyOn(inquirer, 'prompt').mockResolvedValue({
        email,
        password,
        firstname,
        lastname,
        confirm: true,
      });

      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      await createAdminCommand().catch((err) => {
        expect(err).toEqual(new Error('exit'));
      });

      expect(consoleError).toBeCalledWith('Password must contain at least one lowercase character');
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(load).not.toHaveBeenCalled();

      exists.mockRestore();
      mockExit.mockRestore();
      mockInquiry.mockRestore();
      consoleError.mockRestore();
    });

    test('Handles passwords without uppercase characters', async () => {
      const email = 'email.@email.fr';
      const password = '1234567a';
      const firstname = 'John';
      const lastname = 'Doe';

      const mockInquiry = jest.spyOn(inquirer, 'prompt').mockResolvedValue({
        email,
        password,
        firstname,
        lastname,
        confirm: true,
      });

      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      await createAdminCommand().catch((err) => {
        expect(err).toEqual(new Error('exit'));
      });

      expect(consoleError).toBeCalledWith('Password must contain at least one uppercase character');
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(load).not.toHaveBeenCalled();

      exists.mockRestore();
      mockExit.mockRestore();
      mockInquiry.mockRestore();
      consoleError.mockRestore();
    });

    test('Handles passwords without number', async () => {
      const email = 'email.@email.fr';
      const password = 'abcdefgH';
      const firstname = 'John';
      const lastname = 'Doe';

      const mockInquiry = jest.spyOn(inquirer, 'prompt').mockResolvedValue({
        email,
        password,
        firstname,
        lastname,
        confirm: true,
      });

      const mockExit = jest.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('exit');
      });
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

      await createAdminCommand().catch((err) => {
        expect(err).toEqual(new Error('exit'));
      });

      expect(consoleError).toBeCalledWith('Password must contain at least one number');
      expect(mockExit).toHaveBeenCalledWith(1);
      expect(load).not.toHaveBeenCalled();

      exists.mockRestore();
      mockExit.mockRestore();
      mockInquiry.mockRestore();
      consoleError.mockRestore();
    });
  });
});
