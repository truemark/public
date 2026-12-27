---
"truemark-cdk-lib": minor
---

Add patterns for Qwik applications, single page applications, GraphQL APIs and browser uploads (#416).

- **New `aws-patterns-qwik`**: `QwikFunction` runs a Qwik application on Lambda with a bucket for its static content, and `QwikFunctionEdge` puts CloudFront in front of it. Deploy the function to several regions and each request goes to the nearest one.
- **New `aws-patterns-spa`**: `SpaBucket` uploads a built single page application and `SpaEdge` serves it, with an optional second region to fall back to and an optional `/auth/*` origin.
- **New `aws-patterns-graph`**: `GraphEdge` puts CloudFront in front of a GraphQL API deployed to one or more regions.
- **New `aws-patterns-upload`**: `UploadBucket` takes presigned POST uploads from a browser and `UploadEdge` serves the files.
- **`aws-cloudfront`** gains `BestOriginFunction`, a Lambda@Edge function that picks the nearest origin from latency CNAMEs, `ForwardedHostFunction` and `StandardSecurityHeadersPolicy`.
- **`aws-dynamodb`** gains `LocalStreamArn`, which looks up the stream ARN of a global table's replica in the stack's own region.
- **`BucketDeploymentConfig`** gains `contentType`, and `deploy` on `ExtendedBucket`, `CloudFrontBucketV2` and `WebsiteBucket` now returns the deployments it creates. A subclass that overrides `deploy` must return them too.
- **`RedirectFunction` keeps the query string** when it redirects. It used to drop it, so `www.example.com/a?b=c` went to `example.com/a`. This changes every existing distribution that uses it, including through `DomainRedirect`.
- The documentation for `BucketDeploymentConfig.prune` said the default is `false`. It has always been `true`, and now says so.
