import type { Page } from '@playwright/test';

import { expect } from '../../fixtures';
import { ContentTypeBuilderPage, type RelationKind } from '../../pages';

/**
 * Steps the Content-Type Builder specs share: a field described as data (`FieldSpec`, the
 * legacy `AddAttribute`), added through the builder's dialogs, and the checks the legacy helpers
 * made on the way (`tests/utils/content-types.ts`): a relation's default names, the API IDs of a
 * new type, and each field's row after the save.
 */

interface AdvancedSettings {
  required?: boolean;
  unique?: boolean;
  private?: boolean;
  regexp?: string;
  default?: string;
  minimum?: number;
  maximum?: number;
}

interface ComponentOptions {
  name?: string;
  icon?: string;
  repeatable?: boolean;
  /** A new category, typed in the category box. */
  categoryCreate?: string;
  /** An existing category, picked in the category box. */
  categorySelect?: string;
  attributes?: FieldSpec[];
}

export interface FieldSpec {
  type: string;
  name?: string;
  advanced?: AdvancedSettings;
  number?: { format: 'integer' | 'big integer' | 'decimal' };
  date?: { format: 'date' | 'time' | 'datetime' };
  media?: { multiple: boolean };
  enumeration?: { values: string[] };
  /** `useExisting`: a component already in the schema, by display name. */
  component?: { useExisting?: string; options: ComponentOptions };
  dz?: { components: FieldSpec[] };
  relation?: { type: RelationKind; target: { select: string; name?: string } };
}

/**
 * Per field type: its name in the type picker, and the type its row shows in the list of fields
 * (`date` and a repeatable component show another one than the picker's).
 */
const TYPES: Record<string, { picker: string; row: string }> = {
  text: { picker: 'Text', row: 'Text' },
  boolean: { picker: 'Boolean', row: 'Boolean' },
  blocks: { picker: 'Rich text (Blocks)', row: 'Rich text (Blocks)' },
  json: { picker: 'JSON', row: 'JSON' },
  number: { picker: 'Number', row: 'Number' },
  email: { picker: 'Email', row: 'Email' },
  date_date: { picker: 'Date', row: 'Date' },
  date_time: { picker: 'Date', row: 'Time' },
  date_datetime: { picker: 'Date', row: 'Datetime' },
  password: { picker: 'Password', row: 'Password' },
  media: { picker: 'Media', row: 'Media' },
  enumeration: { picker: 'Enumeration', row: 'Enumeration' },
  relation: { picker: 'Relation', row: 'Relation' },
  markdown: { picker: 'Rich text (Markdown)', row: 'Rich text (Markdown)' },
  component: { picker: 'Component', row: 'Component' },
  component_repeatable: { picker: 'Component', row: 'Repeatable Component' },
  dz: { picker: 'Dynamic zone', row: 'Dynamic Zone' },
};

const typeOf = (field: FieldSpec) => {
  if (field.component?.options.repeatable) return TYPES.component_repeatable;
  if (field.date) return TYPES[`date_${field.date.format}`];
  const type = TYPES[field.type];
  if (!type) throw new Error(`Unknown field type ${field.type}`);
  return type;
};

/** The relation kinds that create a field on the target too, and how they name both. */
const RELATIONS: Record<
  RelationKind,
  { text: string; inverse: boolean; inverted?: boolean; pluralTarget: boolean; plural: boolean }
> = {
  oneWay: { text: 'has one', inverse: false, pluralTarget: false, plural: false },
  oneToOne: { text: 'has and belongs to one', inverse: true, pluralTarget: false, plural: false },
  oneToMany: { text: 'belongs to many', inverse: true, pluralTarget: false, plural: true },
  manyToOne: { text: 'has many', inverse: true, inverted: true, pluralTarget: true, plural: false },
  manyToMany: { text: 'has and belongs to many', inverse: true, pluralTarget: true, plural: true },
  manyWay: { text: 'has many', inverse: false, pluralTarget: true, plural: true },
};

/**
 * The names the builder derives from a display name, for the names these specs use (`Secret
 * Document`, `Article`): words joined by `-` or `_`, plural with an `s`. The admin uses
 * `pluralize`, which agrees on these names.
 */
const words = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .split(/[\s_-]+/);
export const kebab = (name: string) => words(name).join('-');
const snake = (name: string) => words(name).join('_');
const plural = (name: string) => `${name}s`;

interface FieldContext {
  /** The display name of the content type the fields go in, for a relation's default names. */
  contentTypeName?: string;
  /** The fields are the components of a dynamic zone: no type picker before each. */
  fromDz?: boolean;
  /** Clicks `Finish` after the last field when the dialog is still open (default). */
  finish?: boolean;
}

/**
 * Adds fields, one after the other, from the type picker (open when it starts) to the last
 * field. Between two fields, `Add another field` keeps the field and opens the picker again.
 * Relations, new components and dynamic zones close the dialog themselves; the next field then
 * starts from the page's own `Add another field`.
 */
export const addFields = async (page: Page, fields: FieldSpec[], context: FieldContext = {}) => {
  const builder = new ContentTypeBuilderPage(page);
  for (const [index, field] of fields.entries()) {
    await fillField(page, field, context);
    if (index < fields.length - 1) {
      await builder.addAnotherField();
    } else if (context.finish !== false && (await builder.fieldDialog.root.isVisible())) {
      await builder.fieldDialog.finish();
    }
  }
};

const fillField = async (page: Page, field: FieldSpec, context: FieldContext) => {
  const dialog = new ContentTypeBuilderPage(page).fieldDialog;
  if (!context.fromDz) {
    await dialog.pickType(typeOf(field).picker);
  }

  if (field.type === 'component') return addComponent(page, field);
  if (field.type === 'dz') return addDynamicZone(page, field);
  if (field.type === 'relation') return addRelation(page, field, context);

  await dialog.name.fill(field.name!);
  if (field.number) await dialog.select('Number format', field.number.format);
  if (field.date) await dialog.select('Type', field.date.format);
  if (field.media) {
    await dialog.choose(field.media.multiple ? 'Multiple media' : 'Single media');
  }
  if (field.enumeration) {
    await dialog.textbox('Values (one line per value)').fill(field.enumeration.values.join('\n'));
  }

  const { advanced } = field;
  if (advanced) {
    await dialog.tab('Advanced settings').click();
    if (advanced.default !== undefined) {
      await dialog.textbox('Default value').fill(advanced.default);
    }
    if (advanced.regexp !== undefined) {
      await dialog.textbox('RegExp pattern').fill(advanced.regexp);
    }
    if (advanced.required !== undefined) {
      await dialog.checkbox('Required field').setChecked(advanced.required);
    }
    if (advanced.unique !== undefined) {
      await dialog.checkbox('Unique field').setChecked(advanced.unique);
    }
    if (advanced.private !== undefined) {
      await dialog.checkbox('Private field').setChecked(advanced.private);
    }
    if (advanced.maximum !== undefined) {
      await dialog.checkbox('Maximum value').setChecked(true);
      await dialog.textbox('Maximum value').fill(String(advanced.maximum));
    }
    if (advanced.minimum !== undefined) {
      await dialog.checkbox('Minimum value').setChecked(true);
      await dialog.textbox('Minimum value').fill(String(advanced.minimum));
    }
  }
};

/**
 * A relation: its kind, its target, and the names the builder suggests for both sides, which it
 * derives from the target and the content type (singular or plural after the kind). `Finish`
 * closes the dialog.
 */
const addRelation = async (page: Page, field: FieldSpec, context: FieldContext) => {
  const dialog = new ContentTypeBuilderPage(page).fieldDialog;
  const { type, target } = field.relation!;
  const kind = RELATIONS[type];

  await dialog.relationKind(type).click();
  await expect(dialog.relationKind(type)).toHaveAttribute('aria-pressed', 'true');
  await dialog.selectRelationTarget(target.select);

  if (context.contentTypeName) {
    const sentence = kind.inverted
      ? `${target.select} ${kind.text}`
      : `${kind.text} ${target.select}`;
    await expect(dialog.root).toContainText(sentence);
  }

  const name = snake(target.select);
  await expect(dialog.relationName('this')).toHaveValue(kind.plural ? plural(name) : name);
  if (kind.inverse) {
    if (context.contentTypeName) {
      const targetName = snake(context.contentTypeName);
      await expect(dialog.relationName('target')).toHaveValue(
        kind.pluralTarget ? plural(targetName) : targetName
      );
    }
    if (target.name) await dialog.relationName('target').fill(target.name);
  } else {
    await expect(dialog.relationName('target')).toBeDisabled();
  }
  if (field.name) await dialog.relationName('this').fill(field.name);

  await dialog.finish();
};

/**
 * A component field: a new component (its display name is the field's name, as in the legacy
 * helper), set up then given its own fields, or an existing one picked in `Select a component`.
 */
const addComponent = async (page: Page, field: FieldSpec) => {
  const builder = new ContentTypeBuilderPage(page);
  const dialog = builder.fieldDialog;
  const { useExisting, options } = field.component!;

  if (useExisting) {
    await dialog.choose('Use an existing component');
    await dialog.button('Select a component').click();
    await dialog.name.fill(field.name!);
    await dialog.selectComponent(new RegExp(useExisting, 'i'));
  } else {
    await dialog.choose('Create a new component');
    await fillNewComponent(page, { ...options, name: field.name });
    await dialog.button('Configure the component').click();
    await dialog.name.fill(field.name!);
  }
  await dialog.choose(options.repeatable ? 'Repeatable component' : 'Single component');

  if (options.attributes) {
    await dialog.button('Add first field to the component').click();
    await addFields(page, options.attributes, { finish: false });
    await dialog.finish();
  }
};

/**
 * A dynamic zone and its components: each is created from `Add components to the zone`, which
 * opens the dialog of a new component, with no type picker.
 */
const addDynamicZone = async (page: Page, field: FieldSpec) => {
  const dialog = new ContentTypeBuilderPage(page).fieldDialog;
  await dialog.name.fill(field.name!);
  await dialog.button('Add components to the zone').click();

  for (const component of field.dz!.components) {
    const { options } = component.component!;
    await dialog.choose('Create a new component');
    await fillNewComponent(page, { ...options, name: component.name });
    await dialog.button('Add first field to the component').click();
    await addFields(page, options.attributes ?? [], { finish: false });
    await dialog.finish();
  }
};

/** The first step of a new component: display name, category and icon. */
export const fillNewComponent = async (page: Page, options: ComponentOptions) => {
  const builder = new ContentTypeBuilderPage(page);
  const dialog = builder.fieldDialog;
  if (options.name) await builder.typeDialog.displayName.fill(options.name);
  if (options.categoryCreate) await dialog.category.fill(options.categoryCreate);
  if (options.categorySelect) await dialog.selectCategory(kebab(options.categorySelect));
  if (options.icon) await dialog.selectIcon(options.icon);
};

/**
 * The list of fields after a save: the type's heading (case-insensitive: the admin capitalizes
 * it), and the row of each field, which names its type.
 */
export const expectFieldsListed = async (page: Page, name: string, fields: FieldSpec[]) => {
  const builder = new ContentTypeBuilderPage(page);
  await expect(builder.heading(new RegExp(`^${name}$`, 'i'))).toBeVisible();
  for (const field of fields) {
    const fieldName = field.name ?? field.component!.options.name!;
    await expect(builder.field(fieldName)).toContainText(typeOf(field).row, { ignoreCase: true });
  }
};

interface NewTypeOptions {
  name: string;
  singularId?: string;
  pluralId?: string;
  folder?: string;
  attributes: FieldSpec[];
  /**
   * `false` leaves the type unsaved, to save it with others in one restart. The builder keeps
   * every change of the session until its Save.
   */
  save?: boolean;
}

/**
 * Creates a content type with its fields and saves it: the API IDs the builder derives from the
 * display name (or the ones given), its folder, then each field, then the list of fields.
 */
export const createContentType = async (
  page: Page,
  kind: 'collection' | 'single',
  options: NewTypeOptions
) => {
  const builder = new ContentTypeBuilderPage(page);
  const dialog = builder.typeDialog;

  await builder.startContentType(kind);
  await expect(
    dialog.title(kind === 'single' ? 'Create a single type' : 'Create a collection type')
  ).toBeVisible();
  await dialog.displayName.fill(options.name);

  await expect(dialog.singularId).toHaveValue(options.singularId ?? kebab(options.name));
  if (options.singularId) await dialog.singularId.fill(options.singularId);
  await expect(dialog.pluralId).toHaveValue(options.pluralId ?? plural(kebab(options.name)));
  if (options.pluralId) await dialog.pluralId.fill(options.pluralId);
  if (options.folder) await dialog.selectFolder(options.folder);

  await dialog.continue();
  await addFirstField(page);
  await addFields(page, options.attributes, { contentTypeName: options.name });
  if (options.save !== false) await builder.save();
  await expectFieldsListed(page, options.name, options.attributes);
};

/** Creates a component with its fields and saves it, as `createContentType`. */
export const createComponent = async (
  page: Page,
  options: ComponentOptions & { name: string; attributes: FieldSpec[]; save?: boolean }
) => {
  const builder = new ContentTypeBuilderPage(page);
  await builder.openHome();
  await builder.startComponent();
  await fillNewComponent(page, options);
  await builder.typeDialog.continue();
  await addFirstField(page);
  await addFields(page, options.attributes, { contentTypeName: options.name });
  if (options.save !== false) await builder.save();
  await expectFieldsListed(page, options.name, options.attributes);
};

/**
 * Opens the type picker of a new content type or component: `Continue` leaves it empty, with
 * `Add new field` in the middle of the page and above its list.
 */
const addFirstField = async (page: Page) => {
  const builder = new ContentTypeBuilderPage(page);
  await builder.addNewField();
};

/**
 * Adds fields to an existing content type, from the `Add another field` button above its
 * fields, and saves the schema.
 */
export const addFieldsToContentType = async (page: Page, name: string, fields: FieldSpec[]) => {
  const builder = new ContentTypeBuilderPage(page);
  await builder.open(name);
  await builder.addAnotherField();
  await addFields(page, fields, { contentTypeName: name });
  await builder.save();
};
