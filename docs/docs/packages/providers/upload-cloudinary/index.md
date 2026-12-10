---
title: '@strapi/provider-upload-cloudinary'
sidebar_label: 'upload-cloudinary'
description: 'Cloudinary provider for strapi upload'
package: '@strapi/provider-upload-cloudinary'
status: draft
review_notes:
  - Written from the package source on develop; needs a maintainer review.
  - 'Not checked on a real Cloudinary account (the tests mock the SDK): an in-place replace keeps a folder asset in its folder, in fixed and dynamic folder modes.'
  - 'Not checked on a real Cloudinary account: a file of another resource type uploaded under the same public_id, such as a video over an image, becomes a separate asset.'
---

## Purpose

Stores uploaded files in Cloudinary for image and video management, transformations, and CDN delivery. The upload plugin loads this provider when configured with `provider: 'cloudinary'`. Use it when your content includes rich media and you need automatic optimization, transformations, or video processing.

## Key concepts

- Implements the upload provider interface: `init(providerOptions)` returns an object with `upload(file, options)`, `uploadStream(file, options)`, `replace(newFile, oldFile, options)`, `replaceStream(newFile, oldFile, options)`, and `delete(file, options)` methods. The options are Cloudinary upload options (destroy options for `delete`), from the method's `actionOptions` entry.
- Reads `providerOptions`: Cloudinary SDK config options (cloud_name, api_key, api_secret, etc.).
- Selects upload method automatically: regular stream for files under 99 MB (faster), chunked stream for larger files (required by Cloudinary for 100+ MB).
- Stores metadata: `provider_metadata` includes `public_id`, `resource_type` and the delivery `type`. `delete` destroys with the stored `type`; rows stored without it count as `upload`.
- Replaces in place when the old `public_id` is the file's hash or ends with `/<hash>`: it pins the old `public_id` and stored `type`, drops `folder`, and sets `overwrite: true` and `invalidate: true` after the caller's options, so the asset stays in its folder. A row stored without `type` uses the caller's `type`, else `upload`. It warns once per key, with `process.emitWarning`, when it overrides a caller's `public_id`, a `folder` other than the asset's, a `type` other than the stored one, `overwrite: false` or `invalidate: false`. It pins the stored `resource_type` when the new file's mime type is of the same kind (`image/*` for `image`, `video/*` or `audio/*` for `video`, anything else for `raw`), so a `raw` PDF stays `raw`. Otherwise `resource_type` stays `auto`, so a file of another kind, such as a video over an image, becomes a separate asset under the same `public_id`. Otherwise it uploads with the caller's options. A `null` options argument counts as no options. It then destroys the old asset, with its stored or assumed `type`, only when its `public_id`, `resource_type` or `type` differs from the new one.
- Known gap: when the old asset is destroyed, it happens before the upload plugin updates the file row, so a failed format replace leaves the row on a destroyed asset.
- Generates preview URLs for videos (sample GIF with configurable resolution).
- Throws `PayloadTooLargeError` when Cloudinary rejects oversized uploads.
- Source: [github.com/strapi/strapi/tree/develop/packages/providers/upload-cloudinary](https://github.com/strapi/strapi/tree/develop/packages/providers/upload-cloudinary)

## Related

- [Upload plugin](../../core/upload/index.md)
- [Upload providers overview](../../core/upload/01-backend/00-providers.md)
- [Local provider](../upload-local/index.md)
- [AWS S3 provider](../upload-aws-s3/index.md)
