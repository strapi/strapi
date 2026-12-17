import type { Core } from '@strapi/types';
import type { ProviderCapabilities } from '../../shared/types';
import type { EmailConfig, SendOptions } from './types';
import { subscribeTemplateLifecycles } from './lifecycles';

interface EmailProvider {
  send: (options: SendOptions) => Promise<any>;
  verify?: () => Promise<boolean>;
  isIdle?: () => boolean;
  close?: () => void;
  getCapabilities?: () => ProviderCapabilities;
}

interface EmailProviderModule {
  init: (
    options: EmailConfig['providerOptions'],
    settings: EmailConfig['settings']
  ) => EmailProvider;
  name?: string;
  provider?: string;
}

const createProvider = (emailConfig: EmailConfig) => {
  const providerName = emailConfig.provider.toLowerCase();
  let provider: EmailProviderModule;

  let modulePath: string;
  try {
    modulePath = require.resolve(`@strapi/provider-email-${providerName}`);
  } catch (error) {
    if (
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'MODULE_NOT_FOUND'
    ) {
      modulePath = providerName;
    } else {
      throw error;
    }
  }

  try {
    provider = require(modulePath);
  } catch (err) {
    const newError = new Error(`Could not load email provider "${providerName}".`);
    if (err instanceof Error) {
      newError.stack = err.stack;
    }
    throw newError;
  }

  return provider.init(emailConfig.providerOptions, emailConfig.settings);
};

export const bootstrap = async ({ strapi }: { strapi: Core.Strapi }) => {
  const emailConfig: EmailConfig = strapi.config.get('plugin::email');

  const providerName = emailConfig.provider.toLowerCase();
  const isDevelopment = process.env.NODE_ENV === 'development';
  if (providerName === 'sendmail' && isDevelopment) {
    strapi.log.warn(
      '[email]: The "sendmail" email provider is still supported, but for most production setups that use a dedicated SMTP relay, consider switching to @strapi/provider-email-nodemailer (set `provider` to `"nodemailer"` in your email plugin config). This message is only shown in development.'
    );
  }

  strapi.plugin('email').provider = createProvider(emailConfig);

  subscribeTemplateLifecycles(strapi);

  const { actionProvider } = strapi.service('admin::permission');

  // Add permissions
  await actionProvider.registerMany([
    {
      section: 'settings',
      category: 'email',
      displayName: 'Access the Email Settings page',
      uid: 'settings.read',
      pluginName: 'email',
    },
  ]);

  // The Templates settings link shows for whoever holds the read permission, so the permissions
  // exist only once a template is registered: with none, there is nothing to list and no link
  const templates = strapi.plugin('email').service('templates');
  const registerTemplateActions = () =>
    actionProvider.registerMany([
      {
        section: 'plugins',
        displayName: 'Read email templates',
        uid: 'templates.read',
        subCategory: 'templates',
        pluginName: 'email',
      },
      {
        section: 'plugins',
        displayName: 'Edit, reset and test email templates',
        uid: 'templates.update',
        subCategory: 'templates',
        pluginName: 'email',
      },
    ]);

  if (templates.has()) {
    await registerTemplateActions();
  } else {
    // A plugin that registers its templates in its own bootstrap, after this one
    templates.whenRegistered(() => {
      registerTemplateActions().catch((error: unknown) => {
        strapi.log.error(`[email]: Could not register the email template permissions: ${error}`);
      });
    });
  }
};
