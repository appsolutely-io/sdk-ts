# @appsolutely-io/sdk

A typed TypeScript client for the Appsolutely public API (`/api/v1`). Its types are generated from the OpenAPI 3.1 document an aio release ships, so every path, parameter, request body and response is checked at compile time.

The client addresses one install by its URL. It works the same against a self-hosted install and a hosted one.

## Install

```sh
npm i @appsolutely-io/sdk@next
```

The package is a pre-release, published under the `next` dist-tag. Requires Node.js 20.19 or newer on the 20 line, or 22.12 or newer (or any runtime with `fetch` and JSON module imports), and TypeScript 5.4 or newer for the types.

The same package is also published as [`@asly/sdk`](packages/asly-sdk), an alias that re-exports it unchanged at the same version. Install one or the other, not both.

## Use

```ts
import { createClient, type UserAddress } from '@appsolutely-io/sdk';

const client = createClient({
  baseUrl: 'https://example.com',
  token: memberAccessToken, // the access token the member's sign-in returned
});

const { data, error } = await client.GET('/api/v1/me/addresses', {
  params: { query: { limit: 20 } },
});
if (error) {
  throw new Error(`${error.type}: ${error.detail ?? error.title}`);
}
const addresses: UserAddress[] = data.data;
const next = data.next_cursor; // absent on the last page

const filed = await client.POST('/api/v1/me/addresses', {
  body: { name: 'Ada Lovelace', address: '1 Main St' },
});
```

- `baseUrl` is the install's address, including any path it is served under. It must be an absolute `http` or `https` URL. It is required unless [mock mode](#mock-mode) is on.
- `token` is the bearer credential sent as `Authorization: Bearer` on every request: a signed-in member's access token for the member's own routes (`/api/v1/me/...`), or, for the site backend's routes, the token its machine client is granted by the client-credentials grant. Leave it out for the routes that need none. An administrator's work is not in this API: it is done through the install's Administrator API (`/api/admin/v1`), which this client does not describe.
- `headers` adds headers to every request, in any form `new Headers()` accepts; an `Accept` header you set replaces the default, and `token` always sets `Authorization`. `fetch` replaces the fetch implementation.
- Each HTTP method is a client method (`GET`, `POST`, `PATCH`, `DELETE`, ...), typed by path. A success's `data` is the resource itself, or `{ data, next_cursor }` for a list; a `202` or `204` with no body resolves with `data` undefined. `response` is always the raw `Response`.
- A refusal does not throw: it resolves with `error` set to the RFC 9457 problem document (`type`, `title`, `status`, `detail`, and extensions such as `errors` on `validation-failed`) and `data` undefined. Branch on `error.type`, a URI under `https://appsolutely.io/problems/` typed to the ones each operation documents.
- A list is paged by `limit` (1 to 100) and `cursor`: send the previous page's `next_cursor` as `cursor` with the query otherwise unchanged; `next_cursor` is absent on the last page.
- A create the document keys (filing a member address, requesting account deletion, switching an order's payment method, delivering a member message, fulfilling a digital delivery, redelivering a webhook) is sent a generated `Idempotency-Key`, a new one per call. To retry a create safely after a lost answer, pass your own in `params.header` and send the same one again; a `fetch` that retries the `Request` it is given repeats its key. On `409`, `429` or `503` the answer's `Retry-After` says when to send it again.
- A path parameter that is empty, `.` or `..` rejects with a `TypeError` before anything is sent, since the URL would resolve to another route.
- Every schema in the document is exported from the package root under its own name (`Product`, `ProductPage`, `Order`, `UserAddress`, `Fulfilment`, `Problem`, `ValidationProblem`, ...), alongside `paths`, `components` and `operations`.

The client is [openapi-fetch](https://openapi-ts.dev/openapi-fetch/), whose documentation covers middleware, query and body serialisation, and the other request options.

## Inbox, realtime and conditional reads

The generated Site API types include form entries, analytics and consent, flag evaluations, distribution strings, member sessions, public/member announcements, account deletion, inbox messages and changes, message preferences, realtime transport metadata, order payment-method switching and the backend's member-message delivery. Address reference-data reads expose countries, areas, formats and postal codes. The Administrator API remains outside this client.

Pass an inbox change feed's opaque cursor unchanged, and send the observed string `through_sequence` when marking the inbox read. Realtime polling requires `after`; the caller owns polling, reconnection, cursor recovery and refetching resources after hints. Preference writes contain only the choices being changed. A deletion request returns its acceptance receipt; it does not automate the interactive account-deletion flow.

Conditional reads are opt-in on operations documenting `If-None-Match`, including profile, entitlements, organisations, inbox messages, realtime digest and address reference data. Keep the saved representation yourself and inspect `response.status` before using `data`:

```ts
const answer = await client.GET('/api/v1/me/messages', {
  params: { header: { 'If-None-Match': savedEtag } },
});
if (answer.response.status === 304) {
  // The saved representation is still current; data and error are undefined.
} else if (answer.error) {
  throw new Error(answer.error.title);
} else if (answer.data !== undefined) {
  const messages = answer.data;
  const etag = answer.response.headers.get('ETag');
}
```

For operations documenting 304, all method shortcuts (including `POST`) and `request` return the original 304 Response with neither `data` nor `error`, consistent with [RFC 9110 conditional requests](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.2). The public result type includes the bodyless branch for operations documenting 304, so checking only `error` does not narrow `data` to a representation; check `data !== undefined` before reading it. Operations without a documented 304 retain their existing response inference. An undeclared 304 has the transport's empty-string `error` on every request method, including when its headers declare `Content-Length: 0`; it is not a problem document or a cached representation. Other responses retain their existing runtime behavior. Mock mode still covers only its bundled sample operations; these new operations need caller-provided mock answers.

## Mock mode

Mock mode answers every request from sample data bundled with the package (`dist/mock/aio.json`) and sends nothing over the network. An app can then run and render before it is connected to an install.

- **The switch.** Mock mode is off by default. Only the caller turns it on, with `mock: true` or with a `mock` object, as below. Nothing else does: a missing `baseUrl` never falls back to sample data.
- **Without a `baseUrl`.** With mock mode off, a missing, `undefined` or empty `baseUrl`, or one that is not an absolute `http(s)` URL, throws a `TypeError` when the client is created. The message names `baseUrl` and the fix: set baseUrl, or pass mock: true to use the bundled sample data.
- **The marker.** In mock mode, `client.mock` is `true`, creating the client logs one `console.warn` notice, and every answer's `response` carries the header `x-appsolutely-mock: 1` (exported as `MOCK_HEADER`). An app can check `response.headers.get(MOCK_HEADER)` to show that the data is not real.
- **Mock wins.** With both `mock: true` and a `baseUrl`, mock mode applies, the `baseUrl` is ignored, and the notice says so. The `fetch` option is not called either.
- **What is bundled.** One sample member at `example.test`, its entitlements, subscription, orders, address and billing entry, the OAuth userinfo, the backend client info, a catalogue with two plans and a one-off product, and the backend's entitlement reads. Every answer matches the response schema of the pinned API document. `mockOperations` exports them, frozen.
- **Matching.** Answers are keyed by `METHOD /path/{template}`, as the document names the operation (`GET /api/v1/products/{id}`). Any path parameter value matches, the query is ignored, and a literal segment wins over a parameter in the same place. An operation with no answer gets a `501` problem document in `error`.
- **Layering your own data.** `mock.operations` replaces the bundled answer for each operation it names and keeps the rest. Each `body` is typed as what that operation documents. Spread a bundled answer to change one field. `bundled: false` serves only your own answers. A status outside 200 to 599, or a body on a `204`, `205` or `304`, throws when the client is created.

  ```ts
  import { createClient, mockOperations } from '@appsolutely-io/sdk';

  const client = createClient({
    mock: {
      operations: {
        'GET /api/v1/me': { status: 200, body: { ...mockOperations['GET /api/v1/me']?.body!, name: 'Grace' } },
        'GET /api/v1/me/orders': { status: 200, body: { data: [] } },
        'DELETE /api/v1/me/addresses/{id}': { status: 204 },
      },
    },
  });
  ```

- **The recommended app pattern.** Drive the switch from its own setting, never from the absence of the address:

  ```ts
  const client = createClient({ baseUrl: env.API_URL, mock: env.USE_MOCK === '1' });
  ```

  With `USE_MOCK` unset and `API_URL` missing, this throws instead of quietly serving sample data.

## Answers worth checking

A store-purchase transaction answers a required `belongs_to_you` boolean. Check it to decide whether the answer credits the purchase to the caller: a `recorded` outcome with no subscription reference can also describe an unowned ended purchase. Store-purchase problems describe `outcome`, `belongs_to_you` and rejection `refusal` as optional extensions, since the same response status also serves other problem types. A recorded or definitively rejected transaction is final; an unclaimed transaction awaits restore, and an unavailable result can be retried after its cause is resolved.

OAuth token request types require `refresh_token` for the refresh grant, `code`, `redirect_uri` and `code_verifier` for the authorization-code grant, and `device_code` for the device grant. The server also rejects empty required values through the document's `minLength` rules. TypeScript string types do not enforce those runtime length rules.

## Which install it matches

`package.json` records the aio document the client was generated from:

```json
"appsolutely": {
  "spec": {
    "path": "docs/api/openapi.yaml",
    "tag": null,
    "commit": "73315f8e61f0819571fddd9808b87bd13e99aee5",
    "sha256": "d7bdf31cafb42fa50e3a2f8827e4c93061274657ee80dc107378b0b144a780aa"
  }
}
```

This pre-release is a typed client for aio at commit `73315f8e6` on its default branch (`tag` is null); it does not run or claim the aio SDK conformance suite. Use an install running that aio commit or a newer one. It exposes typed HTTP operations; retry scheduling, cursor recovery, sign-in sessions, credential storage and application flows remain the caller's responsibility. While aio is below 1.0.0, minor releases may remove operations or change their shapes, even when the API path stays at v1. Check the release's breaking changes before upgrading an install. The package's own version follows its own semver; the document pin names the contract it matches. A final version requires a pin at a final aio release; a pre-release may pin a commit on aio's default branch.

## Develop

The scripts and tests are TypeScript run directly by Node, which needs Node.js 22.18 or newer.

```sh
pnpm install
pnpm verify
```

| Script                                       | What it does                                                                                                                                                                                                                                                                           |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm verify`                                | Everything below short of the contract test: formatting, the document, the generated files, the type checks, the tests and the consumer check.                                                                                                                                         |
| `pnpm spec:pin --aio <checkout> --ref <tag>` | Copies `docs/api/openapi.yaml` from a local aio checkout at a release tag, or at a commit on aio's `master` (the checkout needs `origin/master`), into `spec/openapi.yaml` and records the pin in `package.json`.                                                                      |
| `pnpm check:spec`                            | Validates the pinned document against the OpenAPI 3.1 schema and checks it is the one the pin records.                                                                                                                                                                                 |
| `pnpm generate` / `pnpm check:generated`     | Writes the client types and runtime registries in `src/generated/schema.ts` and the internal route index in `src/generated/routes.ts` from the pinned document, or checks both outputs for drift.                                                                                      |
| `pnpm typecheck`                             | Type-checks the sources, scripts and tests, including the compile-time assertions in `test/types.test.ts`.                                                                                                                                                                             |
| `pnpm test`                                  | Unit tests.                                                                                                                                                                                                                                                                            |
| `pnpm test:contract`                         | Checks a running install serves every operation the pinned document describes, then round-trips a read and a write. Set `APPSOLUTELY_CONTRACT_BASE_URL` and `APPSOLUTELY_CONTRACT_TOKEN` (a member's access token with `me:read` and `me:write`); it files one address and deletes it. |
| `pnpm check:consumer`                        | Packs the package, installs it into a fresh project, type-checks a consumer under several TypeScript versions and module resolutions, and runs a request through the installed client.                                                                                                 |
| `pnpm check:publishable`                     | Refuses a publish of a final version whose pin names no final aio release, and any publish whose document or generated files are stale, or whose built files carry vocabulary the client must not.                                                                                     |

`src/generated/` is never edited by hand. To follow a new aio document, repin and regenerate. The internal index covers `/api/v1` and its descendants. Generation rejects unclassified address fields reachable in public or member responses and reports those confined to other operations, inputs or webhooks. Classify body addresses in `scripts/lib/addresses.ts` under `pages` for page destinations or `nonPages` for other addresses. Remove classifications that the document no longer uses. A field holds an address when its format is `uri`, when the last word of its name is `url`, `uri`, `link` or `href` (singular or plural, in any case), or when its description contains the word URL. Words are split at characters other than letters and digits, and at the capitals of camelCase (`cover_url`, `nextUrl`, `HTMLUrl`). A name without such a boundary, like `coverurl` or `APIURL`, needs the format or the description. An address in an answer header is refused, because the index cannot rewrite it, and neither list accepts headers. Neither package exports the index.

The generator reads the document once, through the table in `scripts/lib/grammar.ts`. The table is the supported subset of [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0.html): for each field it lists the accepted forms and either the fact that the index, the address checks or the client lists use, or the reason why none of them depends on the field. An unknown field or form in the shared parts of the document or on a versioned path stops generation. On other paths and in webhooks it appears in the generation report. A component counts as part of each path or webhook that refers to it. Constraints such as `enum`, `maxLength` or `default` may stand on any schema. Every other form must occur in the pinned document, so `pnpm test` also fails when a new document stops using one: remove that form from the table.

To accept a new form, add it to its row. A new field takes a new entry there, and `absent` stands beside its forms unless every object of that row has the field. A path operation can add any response status from 100 to 599 without a table entry. For a new webhook response status, add it to the `Event` row. Give the form a fact when forwarding depends on it, and use that fact in `scripts/lib/routes.ts`, `scripts/lib/addresses.ts` or `scripts/lib/rules.ts`, which see only the facts and never the document. Add a member or an address format to a schema row only after checking that `inventory` in `scripts/lib/addresses.ts` still visits every nested schema.

`scripts/lib/rules.ts` holds the rules that join several fields or read the text of a path:

- Paths start with a slash. Literal segments use ASCII letters, digits and `-._~`, excluding `.` and `..`. Each placeholder occupies a whole segment and occurs once. Another version than `/api/v1`, or a prefix that could be mistaken for it, is refused.
- A placeholder is not named `__proto__`, which no key of the generated index can hold.
- An `operationId` and, for each method, a path template occur once. Path parameters match the placeholders. Parameters are unique by location and name (case-insensitive for headers), and a required header must be one that a backend forwards.
- An operation is public when it has no `security`. It must then declare no 401, and an operation with `security` must declare one, so that a lost `security` cannot open an operation.
- A path with a `realtime` segment declares `x-aio-requires: realtime`, and no other path does.
- Header names are [HTTP tokens](https://www.rfc-editor.org/rfc/rfc9110.html#section-5.6.2), so none starts or ends with a space. Answer header names are unique in any case. Responses with status 204, 205 or 304 omit `content`.

The rules on paths stop generation for every path. Of the others, those on header names, repeated parameters and `content` are reported for operations outside `/api/v1`, and the rest do not apply there.

The generator and validator read a single [YAML 1.2](https://yaml.org/spec/1.2.2/) document. Use string keys or canonical decimal integers. Keys must be unique after conversion to strings. Merge keys, anchors, aliases, explicit tags and `__proto__` keys are rejected before conversion to JavaScript objects.

A sensitive body field in a successful realtime response excludes the operation from forwarding. The internal route index is excluded from the published package. `pnpm check:generated` also reports unexpected `.ts` files in `src/generated/`.

## Release

Run **Release** from the default branch with a final aio tag (`v0.7.0`, for example) and a package version. Reuse the pinned tag to ship a client-only fix. Both packages use `next` for a pre-release such as `0.2.0-next.0` and `latest` for a final version such as `0.2.0`. The workflow accepts [SemVer](https://semver.org/spec/v2.0.0.html) without a `v` prefix or build metadata: npm does not distinguish builds of the same version. Numeric identifiers sort numerically, so `next.10` follows `next.9` and both precede the corresponding final version.

The workflow requires a public repository for npm provenance and an aio tag that is no older than the pin and contains its commit. A new version must be at least the manifest version and strictly newer than every version published under either package name. Once `0.2.0-next.0` is out, a fix ships in the next pre-release or the final `0.2.0`, not in `0.1.1`.

The workflow pins that aio tag, validates the document, regenerates the client, runs the checks, then commits and tags the release on the default branch. Point the contract test at an install serving every operation in the pinned document. A separate job checks out the same revision to run the tested publisher without installing dependencies. Only the checked tarballs and their manifests come from the first job. The publisher uses provenance and publishes the main package first.

If publication fails, use **Re-run failed jobs** to retry the checked artifacts. You can also dispatch with the same inputs while the recorded commit is still at the tip of the default branch and at least one package is missing. A fresh dispatch refuses a version already published under both names or published without a matching recording. If the branch has moved, choose a new version for a new dispatch.

Release runs are serialized. Immediately before publishing, even on a job retry, the job checks both packages again against [npm registry metadata](https://github.com/npm/registry/blob/master/docs/responses/package-metadata.md). Once a newer version is visible in registry metadata under either name, the job refuses the older version to avoid moving `next` or `latest` backwards. The job skips an existing version only if its SHA-512 integrity matches the checked tarball. A mismatch or a failed lookup stops both writes; only a missing version or a package not found on npm counts as absent.

Before the first release, verify that a lookup for an unpublished package returns HTTP 404 with `{"error":"Not found"}`; after publication, check where `latest` points for both packages.

The **Watch aio releases** workflow runs daily and fails when aio has a release the pin is behind, naming the tag to release from: for a pin at a release, any newer release; for a pin at an untagged commit, a release that contains it.

The workflows need these repository secrets:

| Secret                          | Used for                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------- |
| `AIO_READ_TOKEN`                | Reading aio's tags and checking out its release (a token with read access to the aio repository). |
| `NPM_TOKEN`                     | Publishing both `@appsolutely-io/sdk` and `@asly/sdk`.                                            |
| `APPSOLUTELY_CONTRACT_BASE_URL` | The address of an install running the aio release being published, or a newer one.                |
| `APPSOLUTELY_CONTRACT_TOKEN`    | A member's access token on that install with `me:read` and `me:write`.                            |

And this repository variable:

| Variable         | Used for                                                        |
| ---------------- | --------------------------------------------------------------- |
| `AIO_REPOSITORY` | The aio repository the releases are read from, as `owner/name`. |

The alias in `packages/asly-sdk` is published after the main package, at the same version; the **Release** workflow publishes both. `pnpm set-version <version>` is the one way to change the version: it writes it into both manifests. Its manifest follows the main one: `pnpm test` and its `prepublishOnly` refuse a version, an exact dependency pin, export subpaths, licence, repository or publish settings that differ, and `pnpm check:consumer` installs both packages and checks the alias hands out the same objects.

## Design decisions

The [decision records](docs/decisions/README.md) explain the implementation choices and their tradeoffs.

## Licence

MIT
