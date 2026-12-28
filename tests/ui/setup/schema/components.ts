import type { ComponentDefinition } from '@strapi/tests-shared';

/** The components of tests/app-template, as they are there. */
export const COMPONENTS: ComponentDefinition[] = [
  {
    uid: 'component-category.component',
    displayName: 'component',
    icon: 'arrowUp',
    attributes: {
      shorttext: {
        type: 'string',
      },
      boolean: {
        type: 'boolean',
      },
      longtext: {
        type: 'text',
      },
      blocks: {
        type: 'blocks',
      },
      json: {
        type: 'json',
      },
      numberinteger: {
        type: 'integer',
      },
      email: {
        type: 'email',
      },
      date: {
        type: 'date',
      },
      password: {
        type: 'password',
      },
      enum: {
        type: 'enumeration',
        enum: ['first comp value', 'second comp value', 'third comp value'],
      },
      markdown: {
        type: 'richtext',
      },
      user: {
        type: 'relation',
        relation: 'oneToOne',
        target: 'admin::user',
      },
    },
  },
  {
    uid: 'component-category.component-two',
    displayName: 'component_two',
    icon: 'arrowUp',
    attributes: {
      shorttext: {
        type: 'string',
      },
      nested_component: {
        type: 'component',
        repeatable: true,
        component: 'component-category.component',
      },
    },
  },
  {
    uid: 'match.player',
    icon: 'moon',
    collectionName: 'components_match_player',
    attributes: {
      full_name: {
        type: 'string',
        required: true,
        regex: '^(?!.*nate).*',
      },
      position: {
        type: 'string',
        required: false,
      },
    },
  },
  {
    uid: 'meta.seo',
    attributes: {
      title: {
        type: 'string',
      },
      description: {
        type: 'text',
        maxLength: 150,
      },
      indexable: {
        type: 'boolean',
        default: false,
        required: true,
      },
      image: {
        type: 'media',
        multiple: true,
        required: false,
        allowedTypes: ['images'],
      },
    },
  },
  {
    uid: 'page-blocks.content-and-image',
    displayName: 'Content and Image',
    attributes: {
      content: {
        type: 'blocks',
      },
      media: {
        allowedTypes: ['images', 'files', 'videos', 'audios'],
        type: 'media',
        multiple: true,
      },
      content_is_left: {
        type: 'boolean',
        default: true,
        required: true,
      },
    },
  },
  {
    uid: 'page-blocks.hero-image',
    attributes: {
      title: {
        type: 'string',
      },
      content: {
        type: 'blocks',
      },
      background_image: {
        allowedTypes: ['images', 'files', 'videos', 'audios'],
        type: 'media',
        multiple: false,
        required: false,
      },
    },
  },
  {
    uid: 'page-blocks.product-carousel',
    displayName: 'Product carousel',
    attributes: {
      title: {
        type: 'string',
        minLength: 5,
        maxLength: 20,
      },
      products: {
        type: 'relation',
        relation: 'oneToMany',
        target: 'api::product.product',
      },
    },
  },
  {
    uid: 'product.variations',
    displayName: 'variations',
    collectionName: 'components_product_variations',
    attributes: {
      name: {
        type: 'string',
      },
      description: {
        type: 'text',
      },
      price: {
        type: 'decimal',
      },
      sku: {
        type: 'integer',
      },
    },
  },
  {
    uid: 'unique.all',
    description: 'Contains all the unique fields types.',
    collectionName: 'components_unique_all',
    attributes: {
      ComponentTextShort: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'string',
        unique: true,
      },
      ComponentTextLong: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'text',
        unique: true,
      },
      ComponentNumberInteger: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'integer',
        unique: true,
      },
      ComponentNumberBigInteger: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'biginteger',
        unique: true,
      },
      ComponentNumberDecimal: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'decimal',
        unique: true,
      },
      ComponentNumberFloat: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'float',
        unique: true,
      },
      ComponentEmail: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'email',
        unique: true,
      },
      ComponentDateDate: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'date',
        unique: true,
      },
      ComponentDateDateTime: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'datetime',
        unique: true,
      },
      ComponentDateTime: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'time',
        unique: true,
      },
    },
  },
  {
    uid: 'unique.top-level',
    description: 'Contains a nested component with all the possible unique field types.',
    collectionName: 'components_unique_top_level',
    attributes: {
      nestedUnique: {
        type: 'component',
        repeatable: false,
        component: 'unique.all',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
    },
  },
];
