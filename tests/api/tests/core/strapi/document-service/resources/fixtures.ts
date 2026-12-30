import type { Fixture } from '../../utils/fixtures';

/** The rows the shared document-service fixtures write, in the old suite's order. */

const categoryId = (categories: Fixture[], name: string) => {
  const categoryID = categories.find((cat) => cat.name === name)?.id;

  if (!categoryID) {
    throw new Error(`Invalid fixture category '${name}': not found`);
  }

  return categoryID;
};

export const category = [
  {
    documentId: 'Cat1',
    name: 'Cat1-EN',
    publishedAt: null,
    locale: 'en',
    createdBy: 1,
    updatedBy: 1,
  },
  {
    documentId: 'Cat1',
    name: 'Cat1-NL',
    publishedAt: null,
    locale: 'nl',
    createdBy: 1,
    updatedBy: 1,
  },
  {
    documentId: 'Cat1',
    name: 'Cat1-IT',
    publishedAt: null,
    locale: 'it',
    createdBy: 1,
    updatedBy: 1,
  },
  {
    documentId: 'Cat2',
    name: 'Cat2-EN',
    publishedAt: null,
    locale: 'en',
    createdBy: 1,
    updatedBy: 1,
  },
];

export const article = (fixtures: Record<string, Fixture[]>) => {
  const cat = (name: string) => categoryId(fixtures.category, name);

  return [
    {
      documentId: 'Article1',
      title: 'Article1-Draft-EN',
      publishedAt: null,
      password: '$2a$10$4EP.Y8crWYRpfk2rVmmoce8raDqGYVwMlcI//GDQdO6z06bO50igu',
      private: 'private',
      locale: 'en',
      categories: [cat('Cat1-EN')],
      createdBy: 1,
      updatedBy: 1,
    },
    {
      documentId: 'Article2',
      title: 'Article2-Draft-EN',
      publishedAt: null,
      password: null,
      private: 'private',
      locale: 'en',
      categories: [],
      createdBy: 1,
      updatedBy: 1,
    },
    {
      documentId: 'Article1',
      title: 'Article1-Draft-NL',
      publishedAt: null,
      password: null,
      private: 'private',
      locale: 'nl',
      categories: [cat('Cat1-NL')],
      createdBy: 1,
      updatedBy: 1,
    },
    {
      documentId: 'Article1',
      title: 'Article1-Draft-IT',
      publishedAt: null,
      password: null,
      private: 'private',
      locale: 'it',
      categories: [cat('Cat1-IT')],
      createdBy: 1,
      updatedBy: 1,
    },
    {
      documentId: 'Article2',
      title: 'Article2-Published-EN',
      publishedAt: '2019-01-01T00:00:00.000Z',
      password: null,
      private: 'private',
      locale: 'en',
      categories: [],
      createdBy: 1,
      updatedBy: 1,
    },
  ];
};

export const author = [
  {
    documentId: 'Author1',
    name: 'Author1-Draft',
    publishedAt: null,
    locale: null,
    createdBy: 1,
    updatedBy: 1,
  },
  {
    documentId: 'Author2',
    name: 'Author2-Draft',
    publishedAt: null,
    locale: null,
    createdBy: 1,
    updatedBy: 1,
  },
];

/** `categoryId` for the fixtures of other resources. */
export { categoryId };
