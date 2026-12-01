---
title: Bulk publish column and selection label
description: 'The hooks a plugin registers to add a column to the bulk publish modal and to change the "rows selected" label of the list view.'
status: draft
review_notes:
  - New hooks, written with the code; needs a maintainer review.
tags:
  - frontend
  - public-api
---

Two waterfall hooks let a plugin show its own information about the entries an editor selected in the list view: a column in the bulk publish modal, and the label next to the bulk actions ("2 rows selected"). With no handler, both are unchanged.

Both hooks are experimental, hence the `unstable_` prefix on their names and on the exported types (`unstable_InjectBulkPublishColumnsArgs`, `unstable_InjectableBulkPublishHeader`, `unstable_MutateSelectionLabelArgs` from `@strapi/content-manager/strapi-admin`). They can change in a minor release.

## Bulk publish modal column

`Admin/CM/pages/ListView/unstable_inject-column-in-bulk-publish` gets `{ displayedHeaders, model }` and returns it, like the list view hook `Admin/CM/pages/ListView/inject-column-in-table`. A header a plugin adds renders its cell with `cellFormatter(row, header, { model })`.

```tsx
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
- A header with a `cellFormatter` renders it, even if it has the name of a core column. Give plugin headers a name no core column uses, for example prefixed with the plugin id.
- The hook returns the whole header list: a handler that drops core headers removes those columns. Keep the core headers and add yours.
- The row is the document the modal fetched for validation, not the list view row. It has no field a plugin adds on the server unless the plugin adds it to that response. A cell that needs more loads it with hooks, and shows a loading state meanwhile.
- As in the list view, pass the fields the cell needs and never spread the row: read the caution in [Layouts](./02-layouts.md).

## Selection label

`Admin/CM/pages/ListView/unstable_mutate-selection-label` gets `{ label, documents, model }` and returns it. `label` is what the list shows next to the bulk actions, "2 rows selected" unless an earlier handler changed it. `documents` are the selected list view rows. It runs only when at least one row is selected.

```tsx
const SelectionLabel = ({ documents, model }: { documents: Document[]; model: string }) => {
  const { data, isLoading } = useGetSpacesOfDocumentsQuery({ documents, model });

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

- `label` is a React node. Return the label you were given inside yours so that other plugins and the count still show. A `null` or `undefined` label shows the count again: return an empty fragment to show nothing.
- `model` is typed `UID.ContentType`, and so is the `model` that `cellFormatter` gets in the modal.
- The handler runs during render: never call hooks in it. Return a component that loads its data with hooks, as above.
- The label renders inside a `Typography` in `Table.ActionBar`. `Table.ActionBar` from `@strapi/admin/strapi-admin` takes the same node as its `label` prop (experimental too), for lists outside the Content Manager.

## Related

- [Layouts](./02-layouts.md): the list view columns and `cellFormatter`.
- [Settings list columns and filters](../admin/list-extensions.md): the same kind of hooks on the Settings lists.
