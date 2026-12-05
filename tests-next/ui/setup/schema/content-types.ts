import type { ContentTypeDefinition } from '@strapi/tests-shared';

/** The content types of tests/app-template the CE domains use, as they are there. */
export const CONTENT_TYPES: ContentTypeDefinition[] = [
  {
    singularName: 'article',
    draftAndPublish: true,
    pluginOptions: {
      i18n: {
        localized: true,
      },
    },
    attributes: {
      title: {
        type: 'string',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      content: {
        type: 'blocks',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      authors: {
        type: 'relation',
        relation: 'manyToMany',
        target: 'api::author.author',
        inversedBy: 'articles',
      },
      slug: {
        type: 'uid',
        targetField: 'title',
      },
      seo: {
        type: 'component',
        repeatable: false,
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        component: 'meta.seo',
      },
      // Not in the legacy app: the conditional-fields spec added it in the Content-Type Builder.
      links: {
        type: 'component',
        repeatable: true,
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        component: 'navigation.link',
      },
    },
  },
  {
    singularName: 'author',
    draftAndPublish: true,
    attributes: {
      name: {
        type: 'string',
      },
      profile: {
        allowedTypes: ['images', 'files', 'videos', 'audios'],
        type: 'media',
        multiple: false,
      },
      articles: {
        type: 'relation',
        relation: 'manyToMany',
        target: 'api::article.article',
        mappedBy: 'authors',
      },
    },
  },
  {
    singularName: 'cat',
    draftAndPublish: true,
    attributes: {
      name: {
        type: 'string',
        required: true,
      },
      age: {
        type: 'integer',
      },
      likesDogs: {
        type: 'boolean',
        default: false,
      },
      personality: {
        type: 'enumeration',
        enum: ['friendly', 'hunter', 'lazy', 'grumpy'],
      },
      dogFriends: {
        type: 'relation',
        relation: 'manyToMany',
        target: 'api::dog.dog',
        mappedBy: 'bestFriendCats',
        conditions: {
          visible: {
            '==': [
              {
                var: 'likesDogs',
              },
              true,
            ],
          },
        },
      },
      huntingSkills: {
        type: 'text',
        conditions: {
          visible: {
            '==': [
              {
                var: 'personality',
              },
              'hunter',
            ],
          },
        },
      },
      favoriteNapSpot: {
        type: 'string',
        conditions: {
          visible: {
            '==': [
              {
                var: 'personality',
              },
              'lazy',
            ],
          },
        },
      },
      favoriteToy: {
        type: 'string',
      },
    },
  },
  {
    singularName: 'category',
    pluralName: 'categories',
    pluginOptions: {
      i18n: {
        localized: true,
      },
    },
    attributes: {
      shorttext: {
        type: 'string',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      complexes: {
        type: 'relation',
        relation: 'manyToMany',
        target: 'api::complex.complex',
        mappedBy: 'categories_m2m',
      },
    },
  },
  {
    singularName: 'complex',
    pluralName: 'complexes',
    displayName: 'Complex Content',
    description: 'Complex content type for testing',
    collectionName: 'complex',
    pluginOptions: {
      i18n: {
        localized: true,
      },
    },
    attributes: {
      morph2many: {
        type: 'relation',
        relation: 'morphToMany',
        configurable: false,
      },
      shorttext: {
        type: 'string',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      longtext: {
        type: 'text',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      boolean: {
        type: 'boolean',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      blocks: {
        type: 'blocks',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      json: {
        type: 'json',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      numberinteger: {
        type: 'integer',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      numberbiginteger: {
        type: 'biginteger',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      numberdecimal: {
        type: 'decimal',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      numberfloat: {
        type: 'float',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      email: {
        type: 'email',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      date: {
        type: 'date',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      datetime: {
        type: 'datetime',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      time: {
        type: 'time',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      password: {
        type: 'password',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      mediamultiple: {
        type: 'media',
        multiple: true,
        required: false,
        allowedTypes: ['images', 'files', 'videos', 'audios'],
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      mediasingle: {
        type: 'media',
        multiple: false,
        required: false,
        allowedTypes: ['images', 'files', 'videos', 'audios'],
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      enum: {
        type: 'enumeration',
        enum: ['first value', 'second value', 'third value', 'fourth value'],
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      uidunattached: {
        type: 'uid',
      },
      uidshorttext: {
        type: 'uid',
        targetField: 'shorttext',
      },
      uidlongtext: {
        type: 'uid',
      },
      component_single: {
        displayName: 'component',
        type: 'component',
        repeatable: false,
        component: 'component-category.component',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      up_user_o2o: {
        type: 'relation',
        relation: 'oneToOne',
        target: 'plugin::users-permissions.user',
      },
      admin_users_o2m: {
        type: 'relation',
        relation: 'oneToMany',
        target: 'admin::user',
      },
      categories_m2m: {
        type: 'relation',
        relation: 'manyToMany',
        target: 'api::category.category',
        inversedBy: 'complexes',
      },
      morph_to_many: {
        type: 'relation',
        relation: 'morphToMany',
      },
      component_two: {
        displayName: 'component_two',
        type: 'component',
        repeatable: true,
        component: 'component-category.component-two',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      dynamic_zone: {
        type: 'dynamiczone',
        components: ['component-category.component', 'component-category.component-two'],
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      private: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'string',
        private: true,
      },
      nonlocal_text: {
        pluginOptions: {
          i18n: {
            localized: false,
          },
        },
        type: 'string',
      },
      required: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'string',
        required: true,
      },
      unique: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'string',
        unique: true,
      },
    },
  },
  {
    singularName: 'country',
    pluralName: 'countries',
    pluginOptions: {
      i18n: {
        localized: true,
      },
    },
    attributes: {
      name: {
        type: 'string',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        minLength: 3,
        required: true,
      },
      code: {
        type: 'string',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        conditions: {
          visible: {
            '==': [
              {
                var: 'visible',
              },
              true,
            ],
          },
        },
        minLength: 2,
        maxLength: 3,
        required: true,
        unique: true,
      },
      visible: {
        type: 'boolean',
      },
      product: {
        type: 'relation',
        relation: 'manyToOne',
        target: 'api::product.product',
        inversedBy: 'countries',
      },
    },
  },
  {
    singularName: 'dog',
    draftAndPublish: true,
    attributes: {
      name: {
        type: 'string',
        required: true,
      },
      age: {
        type: 'integer',
      },
      likesCats: {
        type: 'boolean',
        default: false,
      },
      personality: {
        type: 'enumeration',
        enum: ['playful', 'guard', 'lazy', 'friendly'],
      },
      bestFriendCats: {
        type: 'relation',
        relation: 'manyToMany',
        target: 'api::cat.cat',
        inversedBy: 'dogFriends',
        conditions: {
          visible: {
            '==': [
              {
                var: 'likesCats',
              },
              true,
            ],
          },
        },
      },
      favoriteToy: {
        type: 'string',
        conditions: {
          visible: {
            '==': [
              {
                var: 'personality',
              },
              'playful',
            ],
          },
        },
      },
      guardingSchedule: {
        type: 'text',
        conditions: {
          visible: {
            '==': [
              {
                var: 'personality',
              },
              'guard',
            ],
          },
        },
      },
      preferredCatPersonality: {
        type: 'enumeration',
        enum: ['friendly', 'hunter', 'lazy', 'grumpy'],
        conditions: {
          visible: {
            '==': [
              {
                var: 'likesCats',
              },
              true,
            ],
          },
        },
      },
      favoriteTreat: {
        type: 'string',
      },
      related: {
        type: 'relation',
        relation: 'oneToMany',
        target: 'api::dog.dog',
      },
    },
  },
  {
    singularName: 'homepage',
    kind: 'singleType',
    draftAndPublish: true,
    pluginOptions: {
      i18n: {
        localized: true,
      },
    },
    attributes: {
      title: {
        type: 'string',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      content: {
        type: 'blocks',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      admin_user: {
        type: 'relation',
        relation: 'oneToOne',
        target: 'admin::user',
      },
      seo: {
        type: 'component',
        repeatable: false,
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        component: 'meta.seo',
      },
    },
  },
  {
    singularName: 'match',
    pluralName: 'matches',
    draftAndPublish: true,
    attributes: {
      date: {
        type: 'date',
      },
      kit_man: {
        type: 'string',
      },
      opponent: {
        type: 'string',
        required: true,
        regex: '^(?!.*richmond).*',
      },
      lineup: {
        type: 'component',
        repeatable: true,
        component: 'match.player',
      },
      most_valuable_player: {
        type: 'component',
        repeatable: false,
        component: 'match.player',
      },
      sections: {
        type: 'dynamiczone',
        components: ['match.player', 'product.variations'],
      },
    },
  },
  {
    singularName: 'product',
    displayName: 'Products',
    draftAndPublish: true,
    pluginOptions: {
      i18n: {
        localized: true,
      },
    },
    attributes: {
      name: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'string',
        required: true,
      },
      slug: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'uid',
        targetField: 'name',
        required: true,
      },
      isAvailable: {
        pluginOptions: {
          i18n: {
            localized: false,
          },
        },
        type: 'boolean',
        default: true,
        required: true,
      },
      description: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'blocks',
      },
      images: {
        type: 'media',
        multiple: true,
        required: false,
        allowedTypes: ['images', 'files', 'videos', 'audios'],
        pluginOptions: {
          i18n: {
            localized: false,
          },
        },
      },
      seo: {
        type: 'component',
        repeatable: false,
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        component: 'meta.seo',
      },
      sku: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'integer',
        unique: true,
        conditions: {
          visible: {
            '==': [
              {
                var: 'isAvailable',
              },
              true,
            ],
          },
        },
      },
      variations: {
        type: 'component',
        repeatable: true,
        pluginOptions: {
          i18n: {
            localized: false,
          },
        },
        component: 'product.variations',
      },
      variationBlocks: {
        type: 'dynamiczone',
        components: ['product.variations'],
        pluginOptions: {
          i18n: {
            localized: false,
          },
        },
      },
      type: {
        type: 'enumeration',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        enum: ['standard', 'custom', 'cheap', 'fancy'],
      },
      countries: {
        type: 'relation',
        relation: 'oneToMany',
        target: 'api::country.country',
        mappedBy: 'product',
      },
    },
  },
  {
    singularName: 'relation-lab',
    displayName: 'Relation lab',
    description:
      'Exercises every relation type against relation-target for publish-warning E2E tests',
    draftAndPublish: true,
    attributes: {
      title: {
        type: 'string',
        required: true,
      },
      manyToOne: {
        type: 'relation',
        relation: 'manyToOne',
        target: 'api::relation-target.relation-target',
      },
      oneToOne: {
        type: 'relation',
        relation: 'oneToOne',
        target: 'api::relation-target.relation-target',
      },
      oneToMany: {
        type: 'relation',
        relation: 'oneToMany',
        target: 'api::relation-target.relation-target',
      },
      manyToMany: {
        type: 'relation',
        relation: 'manyToMany',
        target: 'api::relation-target.relation-target',
      },
      manyToManyBi: {
        type: 'relation',
        relation: 'manyToMany',
        target: 'api::relation-target.relation-target',
        inversedBy: 'relationLabs',
      },
    },
  },
  {
    singularName: 'relation-target',
    displayName: 'Relation target',
    description: 'Draft & publish targets for relation-lab E2E tests',
    draftAndPublish: true,
    attributes: {
      name: {
        type: 'string',
        required: true,
      },
      relationLabs: {
        type: 'relation',
        relation: 'manyToMany',
        target: 'api::relation-lab.relation-lab',
        mappedBy: 'manyToManyBi',
      },
    },
  },
  {
    singularName: 'shop',
    kind: 'singleType',
    draftAndPublish: true,
    pluginOptions: {
      i18n: {
        localized: true,
      },
    },
    attributes: {
      title: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'string',
        required: true,
      },
      content: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'dynamiczone',
        components: [
          'page-blocks.product-carousel',
          'page-blocks.hero-image',
          'page-blocks.content-and-image',
        ],
        required: true,
        min: 2,
      },
      seo: {
        type: 'component',
        repeatable: false,
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        component: 'meta.seo',
      },
    },
  },
  {
    singularName: 'team',
    draftAndPublish: true,
    pluginOptions: {
      i18n: {
        localized: true,
      },
    },
    attributes: {
      name: {
        type: 'string',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      founded: {
        type: 'integer',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
    },
  },
  {
    singularName: 'unique',
    collectionName: 'unique',
    draftAndPublish: true,
    pluginOptions: {
      i18n: {
        localized: true,
      },
    },
    attributes: {
      uniqueString: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'string',
        unique: true,
      },
      uniqueNumber: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        unique: true,
        type: 'integer',
      },
      uniqueEmail: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'email',
        unique: true,
      },
      uniqueDate: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        unique: true,
        type: 'date',
      },
      UID: {
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
        type: 'uid',
      },
      identifiers: {
        type: 'component',
        repeatable: false,
        component: 'unique.top-level',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
      repeatableIdentifiers: {
        type: 'component',
        repeatable: true,
        component: 'unique.top-level',
        pluginOptions: {
          i18n: {
            localized: true,
          },
        },
      },
    },
  },
  {
    singularName: 'upcoming-match',
    pluralName: 'upcoming-matches',
    displayName: 'Upcoming Matches',
    kind: 'singleType',
    draftAndPublish: true,
    attributes: {
      title: {
        type: 'string',
      },
      number_of_upcoming_matches: {
        type: 'integer',
      },
      next_match: {
        type: 'date',
      },
    },
  },
  {
    singularName: 'priced-product',
    displayName: 'Priced product',
    description: 'A product with a required name and a required price, for validation E2E tests',
    // No draft & publish: "Save" is then the only action and enforces the required fields.
    draftAndPublish: false,
    attributes: {
      name: {
        type: 'string',
        required: true,
      },
      price: {
        type: 'decimal',
        required: true,
      },
    },
  },
];
