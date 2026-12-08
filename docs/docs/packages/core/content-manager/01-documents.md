---
title: Documents
description: An introduction to documents in the content-manager
---

At the very core of the CM is the concept of a document. Although the logic for creating a document lives primarily within the `@strapi/core` package, we still need to understand what they are to interact with them. Introduced for the _new_ draft & publish feature in V5 (Q1 2024), documents are essentially a matrix of entries, this matrix grows in complexity based on the amount of dimensions your document has. For example, having Draft & Publish and Internationalisation (with 2 locales) enabled would give you 4 entries within the document – a draft for each locale and a published entry for each locale.

:::note
Draft & Publish is optional on content-types
:::

## Getting Documents

We get documents via the [`useDocument`](./hooks/use-document.md) hook, which requires us to understand which "model" we want – the model is basically which content-type e.g. `api::article.article`, the "kind" of content-type e.g. `single-type` or `collection-type` and the specific `id` of said document. Using these three parameters we can fetch any document, without passing specific parameters e.g. `locale` we get a default version defined by the user's application. However, all dimensions should be queryable to narrow down the point on the document matrix to a specific entry e.g. `published & 'en-GB'`.

## Interacting with Documents

There are universal actions that can be performed on documents, these are:

- `create` – creates a new document
- `update` – updates an existing document
- `delete` – deletes an existing document

Documents that are `collection-types` additionally can be cloned. If a document has draft & published enabled then we can additionally publish & unpublish the document. All of this functionality is exposed via the [`useDocumentActions`](./hooks/use-document-actions.md) hook. Additional actions can be added by plugins via APIs.

## Plugin URL params

A plugin can scope the edit view with its own URL params, as i18n does with `plugins[i18n][locale]=en`. The Content Manager keeps them in its links ("Create new entry" carries the list's `plugins` params to the create page) and sends them flattened, `?locale=en`, with the requests of the edit view (the document, its actions, the relation pickers) and of the list view. [`buildValidParams`](https://github.com/strapi/strapi/blob/develop/packages/core/content-manager/admin/src/utils/api.ts) does the flattening. The `mutate-edit-view-layout` hook gets them unflattened in `query`.

A document opened from a relation, in the relation modal, in a full page or in a new tab, keeps the plugin params of the page it was opened from, so a plugin scope also applies to related documents and to the ones created on the fly. Only the i18n locale follows each related document: its own locale when it has one, otherwise the page locale.

The other params reach every related document, whatever its content type. So a plugin must ignore its params on the content types it does not scope, and must still let a related document outside its scope open: refusing it would break the relation modal and "Go to entry" for that document.

On the server, the content-manager routes accept these keys, leave them to the plugin, and never filter by them: the plugin reads them from the request and enforces its own scope. Limits:

- Flattening puts every plugin key in one namespace with the core query params (`locale`, `status`, `page`, `sort`...): a plugin must pick keys that no core param or other plugin uses.
- The admin fetch client sends query values unencoded, so a value with `&` or `%` does not reach the server intact.
