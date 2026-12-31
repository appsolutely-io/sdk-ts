# Changelog

All notable changes to this package are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this package adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- The Release workflow now publishes both packages under `next` for pre-releases and `latest` for final versions. It checks numeric pre-release ordering even when retrying a recorded version.
- Update the untagged aio development pin to `73315f8e6`. The client retains all 132 operations from `0.1.0-next.0` and adds 40 for announcements, account deletion, member inbox and changes, message preferences, realtime transport metadata, order payment-method switching, backend member-message delivery, address reference data, form entries, analytics and consent, public and member flag evaluation, distribution strings and member sessions. New operations with a required `Idempotency-Key` receive automatic keys. Conditional reads with a documented 304 return a bodyless response.
- Opt-in conditional reads through documented `If-None-Match` headers. Every method shortcut and `request` preserve a documented 304 with the original Response and neither data nor error. This includes bulk flag evaluation via `POST`. Callers retain their saved representation and inspect the status.

### Fixed

- Release retries can finish a partially published pair on `next` or `latest`. Use **Re-run failed jobs** or dispatch the same inputs at the recorded commit. A new dispatch refuses a complete pair or an unrecorded publication; choose a new version if the default branch has moved. Before publishing, the job checks both names again and skips only tarballs matching npm integrity. A lookup failure, different content or a newer version visible in registry metadata stops publication. After a higher pre-release, ship fixes in the next pre-release or its final version.

### Compatibility

Changes to operations and types available in `0.1.0-next.0`:

- `getMe`, `listMeEntitlements` and `listMeOrganisations` accept `If-None-Match`, expose `ETag` and `Cache-Control` on 200 and add a bodyless 304. For conditional reads, check `data !== undefined` before using the resource. On 304, reuse the saved representation.
- A 304 with an empty body that the operation does not document is passed on as it is: `error` is the empty string on every request method. With `Content-Length: 0`, `error` was `undefined` before; without that header it already was the empty string, except on `HEAD`, where it was `undefined` too.
- `listMeOrders` accepts an optional `status` query parameter (`cancelled`, `completed`, `expired`, `paid`, `pending`, `shipped` or `unpaid`). `Order` requires `attempts` and adds optional `payment_methods` and nullable `current_payment`. Include `attempts` in order fixtures. `UserAddress` adds optional nullable `region_code` and `entry_mode`.
- `MagicLinkPayload.abilities` adds `me-app-config:read`, `me-messages:read`, `me-messages:write`, `me-realtime:read`, `me-sessions:read`, `me-sessions:write` and `reference-data:read-retired`. `MagicLinkTokenPayload` adds an optional nullable `factor`.
- The 403 responses of `changeMeSubscription` and `resumeMeSubscription` add `email-verification-required`. Both operations and `createMeTrial` can return a nullable `verify_url` on 403.
- The 403 types of `disableWebhookEndpoint`, `enableWebhookEndpoint`, `startWebhookEndpoints.secretRotation`, `cancelWebhookEndpoints.secretRotation`, `completeWebhookEndpoints.secretRotation` and `test-deliveriesWebhookEndpoint` drop `forbidden`. The start operation also drops the 403 `Idempotent-Replayed` header. Update exhaustive error handling accordingly.
- `getOpenIdConfiguration`, `getOpenIdSigningKeys`, `getOAuthUserInfo`, `requestDeviceAuthorization`, `exchangeOAuthToken` and `revokeOAuthToken` declare a bodyless 404 when OpenID Connect is off. The last three also declare 405.
- `StoreBackendWebhookEndpointPayload.event_types` adds `order.payment_method_switched`. `OrderCancelledEvent`, `OrderCompletedEvent`, `OrderExpiredEvent`, `OrderPaymentArrivedLateEvent`, `OrderRevivedEvent`, `OrderShippedEvent` and `OrderStatusUpdatedEvent` now use dedicated data types. These types and `OrderPaidEventData`, `OrderRefundedEventData`, `PaymentRefundedEventData` and `PaymentReversedEventData` add an optional `owner_erased` flag.

## [0.1.0-next.0] - 2026-11-06

A pre-release, published under the `next` dist-tag. It describes the API document at aio commit `074e28bce` on aio's default branch, which no aio release contains yet. Use an install running that commit or a newer one.

### Added

- `createClient`, an [openapi-fetch](https://openapi-ts.dev/openapi-fetch/) client typed from the pinned OpenAPI 3.1 document, with every schema exported from the package root under its own name. A success's `data` is the resource itself, or `{ data, next_cursor }` for a list. A refusal resolves as the RFC 9457 problem document in `error`, with `type` typed to the problem URIs each operation documents.
- The operations a member's access token reaches (`/api/v1/me/...`: profile, addresses, entitlements, orders, subscriptions, checkout and portal sessions, store purchases, trials, referrals, push devices, organisations with their members, seats, roles, invitations, transfers, billing and dissolution), the backend client's operations (catalogue, entitlements, seats, roles, checkout, portal and store purchases, webhook endpoints and deliveries, return targets, test clocks), and the sign-in, discovery and OAuth endpoints.
- A bearer credential sent as `Authorization: Bearer`. A token that is not a single run of visible ASCII is refused when the client is created, and `baseUrl` must be an absolute `http` or `https` URL with no query or fragment.
- A generated `Idempotency-Key` on every create the document keys, one per call, unless the caller passes its own. A `fetch` that retries the `Request` it is given repeats its key.
- `billingEntry(client, query)` asks whether the app shows "Manage billing" here: `entry` is the platform's answer when the entry appears, `null` when it does not, and a refusal is the problem document in `error`.
- Mock mode, off by default: `createClient({ mock: true })` answers from bundled sample data (`aio.json`) and sends nothing over the network. `client.mock` reports it, creation logs one notice, and every answer carries the `x-appsolutely-mock: 1` header (`MOCK_HEADER`). A `baseUrl` passed alongside is ignored, and the notice says so. With mock mode off, a missing or unusable `baseUrl` is a `TypeError` that names the fix. `mock.operations` layers answers per operation, typed by what each operation documents, and `bundled: false` drops the bundled ones. `mockOperations` exports the bundled answers, frozen.
- `@asly/sdk`, an alias that re-exports this package unchanged at the same version, so every value is the same object under either name.
- `package.json` records the aio document the client was generated from (`appsolutely.spec`: tag, commit and sha256).

### Security

- A path parameter that is empty, `.` or `..` is refused with a `TypeError` before anything is sent, since the URL would resolve to another route.
