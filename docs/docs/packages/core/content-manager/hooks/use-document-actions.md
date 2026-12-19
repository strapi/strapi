---
title: useDocumentActions
description: API reference for the useDocumentActions hook from Strapi's Content Manager
tags:
  - hooks
  - public-api
---

:::warning
This hook is considered unstable and may change in a future release.
:::

Contains all the operations that can be performed on a single document. Designed to be able to be
used anywhere within a Strapi app. The hooks will handle notifications should the operation fail,
however the response is always returned in case the user needs to handle side-effects.

The hook's `isLoading` flag includes pending unpublish requests. `UnpublishAction` passes it to
the confirmation dialog so its Confirm button shows the existing loading state while the request
is pending. Document action confirmation dialogs also use a synchronous guard to ignore repeated
confirmations before React renders the loading state. A successful confirmation stays locked until
the dialog closes. Rejected confirmations release the guard and propagate the error to the caller.
While a confirmation is pending, the Confirm button shows the loading state even when the action
doesn't pass `loading`. This includes a dialog that is cancelled and opened again before the
action finishes.

## Usage

```tsx
import { Form } from '@strapi/admin/admin';

const { id, model, collectionType } = useParams<{
  id: string;
  model: string;
  collectionType: string;
}>();
const { update } = useDocumentActions();

const handleSubmit = async (data) => {
  await update({ collectionType, model, documentId: id }, data);
};

return <Form method="PUT" onSubmit={handleSubmit} />;
```

## Typescript

```ts
type OperationResponse<TResponse extends { data: any; meta: any; error?: any }> =
  Pick<TResponse, 'data' | 'meta'> | { error: BaseQueryError | SerializedError };

type UseDocumentActions = () => {
  /** True while a publish, unpublish, update, discard or delete request is pending. */
  isLoading: boolean;
  clone: (
    args: {
      model: string;
      documentId: string;
      params: object;
    },
    document: Omit<Document, 'documentId'>,
    trackerProperty?: Extract<
      TrackingEvent,
      { name: 'willCreateEntry' | 'didCreateEntry' | 'didNotCreateEntry' }
    >['properties']
  ) => Promise<OperationResponse<Contracts.CollectionTypes.Clone.Response>>;
  create: (
    args: {
      model: string;
      params?: object;
    },
    document: Omit<Document, 'documentId'>,
    trackerProperty?: Extract<
      TrackingEvent,
      { name: 'willCreateEntry' | 'didCreateEntry' | 'didNotCreateEntry' }
    >['properties']
  ) => Promise<OperationResponse<Contracts.CollectionTypes.Create.Response>>;
  delete: (
    args: {
      collectionType: string;
      model: string;
      documentId: string;
    },
    trackerProperty?: Extract<
      TrackingEvent,
      { name: 'willDeleteEntry' | 'didDeleteEntry' | 'didNotDeleteEntry' }
    >['properties']
  ) => Promise<OperationResponse<Contracts.CollectionTypes.Delete.Response>>;
  getDocument: (args: {
    collectionType: string;
    model: string;
    documentId?: string;
    params?: object;
  }) => Promise<Contracts.CollectionTypes.FindOne.Response | undefined>;
  publish: (args: {
    collectionType: string;
    model: string;
    documentId: string;
  }) => Promise<OperationResponse<Contracts.CollectionTypes.Publish.Response>>;
  update: (
    args: {
      collectionType: string;
      model: string;
      documentId: string;
      params: object;
    },
    document: Document,
    trackerProperty?: Extract<
      TrackingEvent,
      { name: 'willEditEntry' | 'didEditEntry' | 'didNotEditEntry' }
    >['properties']
  ) => Promise<OperationResponse<Contracts.CollectionTypes.Update.Response>>;
  unpublish: (args: {
    collectionType: string;
    model: string;
    documentId: string;
  }) => Promise<OperationResponse<Contracts.CollectionTypes.Unpublish.Response>>;
};
```
