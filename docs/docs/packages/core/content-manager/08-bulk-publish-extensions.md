---
title: Bulk publish column and selection label
description: 'The hooks a plugin registers to add a column to the bulk publish modal and to change the "entries selected" label of the list view.'
status: draft
review_notes:
  - New hooks, written with the code; needs a maintainer review.
tags:
  - frontend
  - public-api
---

Two waterfall hooks let a plugin show its own information about the entries an editor selected in the list view: a column in the bulk publish modal, and the label next to the bulk actions ("2 entries selected" in English). With no handler, both are unchanged.

Both hooks are experimental, hence the `unstable_` prefix on their names and on the exported types (`unstable_InjectBulkPublishColumnsArgs`, `unstable_InjectableBulkPublishHeader`, `unstable_MutateSelectionLabelArgs` from `@strapi/content-manager/strapi-admin`). They can change in a minor release.

## Bulk publish modal column

`Admin/CM/pages/ListView/unstable_inject-column-in-bulk-publish` gets `{ displayedHeaders, model }` and returns it, like the list view hook `Admin/CM/pages/ListView/inject-column-in-table`. A header a plugin adds renders its cell with `cellFormatter(row, header, meta)`. `meta` is the list view's `ListCellMeta`, `{ collectionType, model }`, so a formatter that returns a component can serve both tables.

```tsx
import type { unstable_InjectBulkPublishColumnsArgs as InjectBulkPublishColumnsArgs } from '@strapi/content-manager/strapi-admin';

app.registerHook(
  'Admin/CM/pages/ListView/unstable_inject-column-in-bulk-publish',
  ({ displayedHeaders, model }: InjectBulkPublishColumnsArgs) => {
    const index = displayedHeaders.findIndex(({ name }) => name === 'status');
    const space = {
      name: 'my-plugin.space',
      label: { id: 'my-plugin.space', defaultMessage: 'Space' },
      cellFormatter: (row, _header, { model }) => (
        <SpaceCell documentId={row.documentId} model={model} />
      ),
    };

    return {
      model,
      displayedHeaders: [
        ...displayedHeaders.slice(0, index + 1),
        space,
        ...displayedHeaders.slice(index + 1),
      ],
    };
  }
);
```

- The core headers, in order: `documentId`, `name` (the main field, only when it is not `id` or `documentId`), `status`, `publicationStatus`. The edit button column always stays last.
- `label` is a string or a message descriptor.
- Give plugin headers a name no core column uses, for example prefixed with the plugin id.
- The hook returns the whole header list: a handler that drops core headers removes those columns. Keep the core headers and add yours. Each modal gets its own copies of the core headers, so editing one in place only changes that modal.
- Like `inject-column-in-table`, the modal uses what the handlers return without checking it. Each handler gets what the previous one returned, so a handler that returns nothing, or throws, breaks the plugins after it and the modal.
- The row is the document the modal fetched for validation, not the list view row. It has no field a plugin adds on the server unless the plugin adds it to that response. A cell that needs more data loads it in a component, as `SpaceCell` above, and shows a loading state meanwhile.
- Core calls `cellFormatter` as a plain function, in the modal and in the list view. Never call hooks in it: the rows change while the modal is open (they fill in once the validation fetch returns), and a formatter with hooks breaks. Return a component that calls them, as `SpaceCell` above.
- As in the list view, pass the fields the cell needs and never spread the row: read the caution in [Layouts](./02-layouts.md).

## Selection label

`Admin/CM/pages/ListView/unstable_mutate-selection-label` gets `{ label, documents, model }` and returns it. `label` is what the list shows next to the bulk actions, "2 entries selected" unless an earlier handler changed it. It runs only when at least one row is selected.

```tsx
import type { unstable_MutateSelectionLabelArgs as MutateSelectionLabelArgs } from '@strapi/content-manager/strapi-admin';

type SelectedDocuments = MutateSelectionLabelArgs['documents'];

const SelectionLabel = ({ documents, model }: { documents: SelectedDocuments; model: string }) => {
  const documentIds = documents.map(({ documentId }) => documentId);
  const { data, isLoading } = useGetSpacesOfDocumentsQuery({ documentIds, model });

  if (isLoading || !data) {
    return null;
  }

  return <>, in {data.spaces.length} spaces</>;
};

app.registerHook(
  'Admin/CM/pages/ListView/unstable_mutate-selection-label',
  ({ label, documents, model }: MutateSelectionLabelArgs) => ({
    documents,
    model,
    label: (
      <>
        {label}
        <SelectionLabel documents={documents} model={model} />
      </>
    ),
  })
);
```

- `documents` are the selected list view rows. The selection survives pagination and is not refreshed when the list refetches, so it can hold rows from other pages, in the state they had when they were selected. Rely on `id`, `documentId` and `locale` only, and load the rest.
- `label` is a React node. Return the label you were given inside yours so that other plugins and the count still show. A `null` or `undefined` label shows the count again: return an empty fragment to show nothing.
- The list uses what the handlers return without checking it, as for the columns: a label React cannot render breaks the list.
- `model` is typed `UID.ContentType`.
- The handler runs during render: never call hooks in it. Return a component that loads its data with hooks, as above.
- The label renders inside a `Typography` in `Table.ActionBar`. `Table.ActionBar` from `@strapi/admin/strapi-admin` takes the same node as its `label` prop (experimental too), for lists outside the Content Manager.

## Related

- [Layouts](./02-layouts.md): the list view columns and `cellFormatter`.
- [Settings list columns and filters](../admin/list-extensions.md): the same kind of hooks on the Settings lists.
