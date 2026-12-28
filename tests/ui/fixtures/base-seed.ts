import path from 'node:path';

import type { SeedPlan } from '@strapi/tests-shared';

const MEDIA_DIR = path.join(__dirname, 'media');

// Rich text (blocks) of the entries below, as in `with-admin`.
const ARTICLE_FOOTBALL_EN = [
  { type: 'paragraph', children: [{ type: 'text', text: 'Howdy folks!' }] },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: "Let's talk about why I love football—some might call it soccer, and that's okay. Football, to me, is more than a game; it's a universal language that unites people worldwide. Its simplicity is beautiful—just a ball, a patch of grass, and the joy of kicking it around. Unlike American football's stop-and-start action, football's continuous flow, rhythm, and teamwork resonate with my soul.",
      },
    ],
  },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: "The dance on the pitch, the anticipation, and the collective effort of a team make football special. The energy in a football stadium is unparalleled—the chants, the songs, the roar of the crowd—it's electrifying. While I appreciate competition in all sports, football's camaraderie warms my heart. Players from opposing teams exchange jerseys, acknowledging a shared love for the game.",
      },
    ],
  },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: "So, whether it's football or soccer, let's focus on the magic, joy, and connections the game brings. In my book, there's no greater sport, and I wouldn't trade the world of football for anything else.",
      },
    ],
  },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  { type: 'paragraph', children: [{ type: 'text', text: 'Cheers to the beautiful game!' }] },
  {
    type: 'paragraph',
    children: [{ type: 'text', text: 'Yours in football (or soccer, if you prefer),' }],
  },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  { type: 'paragraph', children: [{ type: 'text', text: 'Ted Lasso' }] },
];

const ARTICLE_WEST_HAM_EN = [
  { type: 'paragraph', children: [{ type: 'text', text: 'Howdy,' }] },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: "Coach Beard here. Tough loss against West Ham, no denying that. In football, you face highs and lows. This one stings, but it's a chance to learn and grow. We won't dwell; we'll analyze, regroup, and come back stronger. The road's bumpy, but with resilience and teamwork, we'll navigate it. To the fans, your unwavering support means the world. Stick with us; we're in this together. Next match, we'll be ready to fight. Onward and upward.",
      },
    ],
  },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  { type: 'paragraph', children: [{ type: 'text', text: 'Cheers,' }] },
  { type: 'paragraph', children: [{ type: 'text', text: 'Coach Beard' }] },
];

const ARTICLE_WEST_HAM_FR = [
  { type: 'paragraph', children: [{ type: 'text', text: 'Salut,' }] },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: "Coach Beard ici. Une défaite difficile contre West Ham, il n'y a pas à le nier. En football, on traverse des hauts et des bas. Celle-ci fait mal, mais c'est une occasion d'apprendre et de grandir. Nous ne nous attarderons pas ; nous analyserons, nous regrouperons et reviendrons plus forts. La route est cahoteuse, mais avec résilience et travail d'équipe, nous la naviguerons. Aux supporters, votre soutien indéfectible signifie le monde. Restez avec nous ; nous sommes tous ensemble dans cette épreuve. Au prochain match, nous serons prêts à combattre. En avant et vers le haut.",
      },
    ],
  },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  { type: 'paragraph', children: [{ type: 'text', text: 'Cheers,' }] },
  { type: 'paragraph', children: [{ type: 'text', text: 'Coach Beard' }] },
];

const ARTICLE_FOOTBALL_FR = [
  { type: 'paragraph', children: [{ type: 'text', text: 'Salut tout le monde !' }] },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: "Parlons de pourquoi j'aime le football—certains pourraient l'appeler soccer, et c'est bien. Le football, pour moi, est plus qu'un jeu ; c'est un langage universel qui unit les gens à travers le monde. Sa simplicité est magnifique—juste un ballon, un bout de gazon, et la joie de le faire circuler. Contrairement à l'action stop-and-start du football américain, le flux continu, le rythme et le travail d'équipe du football résonnent avec mon âme.",
      },
    ],
  },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: "La danse sur le terrain, l'anticipation et l'effort collectif d'une équipe font du football quelque chose de spécial. L'énergie dans un stade de football est inégalée—les chants, les chansons, le rugissement de la foule—c'est électrisant. Bien que j'apprécie la compétition dans tous les sports, la camaraderie du football réchauffe mon cœur. Les joueurs des équipes adverses échangent des maillots, reconnaissant un amour partagé pour le jeu.",
      },
    ],
  },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: "Alors, que ce soit du football ou du soccer, concentrons-nous sur la magie, la joie et les liens que le jeu apporte. À mes yeux, il n'y a pas de sport plus grand, et je n'échangerais le monde du football pour rien d'autre.",
      },
    ],
  },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  { type: 'paragraph', children: [{ type: 'text', text: 'À la beauté du jeu !' }] },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  {
    type: 'paragraph',
    children: [
      { type: 'text', text: 'Le vôtre dans le football (ou le soccer, si vous préférez),' },
    ],
  },
  { type: 'paragraph', children: [{ type: 'text', text: '' }] },
  { type: 'paragraph', children: [{ type: 'text', text: 'Ted Lasso' }] },
];

const PRODUCT_AWAY_JERSEY = [
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: 'Digitized green graphics add a modern look to a 90s classic with the AFC Richmond Nike Mens 23/24 Away Match Jersey.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: 'Our stadium range is inspired by what the players wear on the pitch.',
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: "Taking inspiration from AFC Richmond's iconic 95/96 Away Shirt, an all time fan favourite, Nikes innovative design breathes new life into the latest version for the memories in store for the 23/24 season.",
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        type: 'text',
        text: 'Our Stadium collection pairs design details with sweat-wicking technology to give you a match-day look inspired by the AFC Richmond Away Jersey. Nike Dri-FIT technology moves sweat away from your skin for quicker evaporation, helping you stay dry and comfortable.',
      },
    ],
  },
  { type: 'paragraph', children: [{ type: 'text', text: 'Product Details:', bold: true }] },
  {
    type: 'list',
    format: 'unordered',
    children: [
      {
        type: 'list-item',
        children: [
          {
            type: 'text',
            text: 'White shirt with digitized Green graphic details complete with Liverpool FC insignia and official match sponsors.',
          },
        ],
      },
      {
        type: 'list-item',
        children: [{ type: 'text', text: 'White accents to collar and sleeves.' }],
      },
      { type: 'list-item', children: [{ type: 'text', text: '100% polyester.' }] },
      { type: 'list-item', children: [{ type: 'text', text: 'Machine wash.' }] },
    ],
  },
];

/** The `en` UK Shop of the base seed and its dynamic zone, a draft. */
export const BASE_SHOP = {
  uid: 'api::shop.shop',
  ref: 'shop',
  locale: 'en',
  data: {
    title: 'UK Shop',
    content: [
      { __component: 'page-blocks.product-carousel', title: '23/24 kits' },
      {
        __component: 'page-blocks.content-and-image',
        content: [
          {
            type: 'paragraph',
            children: [
              {
                type: 'text',
                text: "Introducing AFC Richmond's latest footballs: precision-crafted for performance. Designed with durability and aerodynamics in mind, these footballs ensure consistent flight and optimal grip. Whether you're a seasoned pro or just starting, our range offers options for every player. With eye-catching designs and vibrant colors, stand out on the pitch while dominating the game. Elevate your play with AFC Richmond's new footballs – the perfect blend of style and performance.",
              },
            ],
          },
        ],
        content_is_left: true,
      },
      { __component: 'page-blocks.product-carousel', title: null },
    ],
    seo: { title: 'Shop - UK', description: null, indexable: true },
  },
};

/**
 * The base seed: the entries of the legacy `with-admin` data (tests/e2e/data/with-admin) that
 * the CE specs rely on, rebuilt on the content types of setup/schema.ts. A file opts in with
 * `test.use({ seedPlan: BASE_SEED })`, or adds its own data on top:
 * `test.use({ seedPlan: { ...BASE_SEED, adminRoles: [...] } })`. A file that doesn't opt in
 * starts from an empty database (the role users only). Seeding it takes about 2 s (9 uploads).
 *
 * Like in `with-admin`, every entry is a draft, and the French articles are documents of their
 * own, not localized versions of the English ones. Read what was created from `seeded`, by
 * `ref`: `seeded.entries.find(({ ref }) => ref === "article-west-ham")`.
 *
 * Not rebuilt: the admin users, roles and API tokens of `with-admin` (the ui app has its own,
 * see "Roles" in the README), its releases and review workflows (EE), its media folders, and its
 * Content Manager view configuration (the ui app uses the default layouts).
 */
export const BASE_SEED = {
  // "en" is the default locale of a new app.
  locales: [
    { code: 'fr', name: 'French (fr)' },
    { code: 'de', name: 'German (de)' },
    { code: 'es', name: 'Spanish (es)' },
  ],
  media: [
    { file: path.join(MEDIA_DIR, 'ted_lasso_profile.jpeg'), ref: 'ted-lasso-profile' },
    { file: path.join(MEDIA_DIR, 'coach_beard_profile.jpg'), ref: 'coach-beard-profile' },
    {
      file: path.join(MEDIA_DIR, '395cf788f0c9865a1b561d90287de8a6f3d76981.gif'),
      ref: 'led-tasso-profile',
    },
    { file: path.join(MEDIA_DIR, 'afc-richmond-away-3.jpeg') },
    { file: path.join(MEDIA_DIR, 'afc-richmond-away-1.webp'), ref: 'away-kit' },
    { file: path.join(MEDIA_DIR, 'afc-richmond-away-2.webp') },
    { file: path.join(MEDIA_DIR, 'afc-richmond-home-3.webp') },
    { file: path.join(MEDIA_DIR, 'afc-richmond-home-1.webp') },
    { file: path.join(MEDIA_DIR, 'afc-richmond-home-2.webp') },
  ],
  entries: [
    {
      uid: 'api::author.author',
      ref: 'ted-lasso',
      data: { name: 'Ted Lasso', profile: { $ref: 'ted-lasso-profile' } },
    },
    {
      uid: 'api::author.author',
      ref: 'coach-beard',
      data: { name: 'Coach Beard', profile: { $ref: 'coach-beard-profile' } },
    },
    {
      uid: 'api::author.author',
      ref: 'led-tasso',
      data: { name: 'Led Tasso', profile: { $ref: 'led-tasso-profile' } },
    },
    {
      uid: 'api::article.article',
      ref: 'article-football',
      locale: 'en',
      data: {
        title: 'Why I prefer football over soccer',
        slug: 'why-i-prefer-football-over-soccer',
        content: ARTICLE_FOOTBALL_EN,
      },
    },
    {
      uid: 'api::article.article',
      ref: 'article-west-ham',
      locale: 'en',
      data: {
        title: 'West Ham post match analysis',
        slug: 'west-ham-post-match-analysis',
        content: ARTICLE_WEST_HAM_EN,
        authors: [{ $ref: 'coach-beard' }],
      },
    },
    {
      uid: 'api::article.article',
      ref: 'article-west-ham-fr',
      locale: 'fr',
      data: {
        title: 'Analyse post-match contre West Ham',
        content: ARTICLE_WEST_HAM_FR,
        authors: [{ $ref: 'coach-beard' }],
      },
    },
    {
      uid: 'api::article.article',
      ref: 'article-football-fr',
      locale: 'fr',
      // The leading space is in `with-admin` too.
      data: {
        title: ' Pourquoi je préfère le football au soccer',
        content: ARTICLE_FOOTBALL_FR,
        authors: [{ $ref: 'ted-lasso' }],
      },
    },
    {
      uid: 'api::product.product',
      ref: 'product-away-jersey',
      locale: 'en',
      data: {
        name: 'Nike Mens 23/24 Away Stadium Jersey',
        slug: 'product',
        isAvailable: true,
        description: PRODUCT_AWAY_JERSEY,
        sku: 12345,
        images: [{ $ref: 'away-kit' }],
        seo: {
          title: 'Nike Mens 23/24 Away Stadium Jersey',
          description:
            'Digitized green graphics add a modern look to a 90s classic with the AFC Richmond Nike Mens 23/24 Away Match Jersey.',
          indexable: false,
        },
        variations: [
          { name: 'Small', description: null, price: 60, sku: 12345001 },
          { name: 'Medium', description: null, price: 60, sku: 12345002 },
          { name: 'Large', description: null, price: 60, sku: 12345003 },
        ],
      },
    },
    {
      uid: 'api::product.product',
      ref: 'product-zoom',
      locale: 'en',
      data: { name: 'Nike Zoom Kd Iv Gold C800', slug: 'product-1', isAvailable: true },
    },
    {
      uid: 'api::product.product',
      ref: 'product-t-shirt',
      locale: 'en',
      data: { name: 'T-shirt', slug: 'product-2', isAvailable: false },
    },
    BASE_SHOP,
    {
      uid: 'api::upcoming-match.upcoming-match',
      ref: 'upcoming-match',
      data: { title: 'Upcoming Matches', number_of_upcoming_matches: 12 },
    },
  ],
} satisfies SeedPlan;
