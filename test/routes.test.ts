import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { OpenAPI3, SchemaObject, ReferenceObject } from 'openapi-typescript';
import { parse, stringify } from 'yaml';
import { generatedFiles, generateSchema } from '../scripts/lib/generate.ts';
import { routeIndex } from '../scripts/lib/routes.ts';
import { SPEC_FILE } from '../scripts/lib/spec.ts';
import { routes } from '../src/generated/routes.ts';

const document: OpenAPI3 = parse(readFileSync(SPEC_FILE, 'utf8'));

test('the index covers exactly the versioned paths, including the version root and unavailable operations', () => {
  const expected = Object.entries(document.paths ?? {}).flatMap(([path, item]) =>
    /^\/api\/v1(?:\/|$)/.test(path)
      ? Object.entries(item).flatMap(([method, value]) =>
          value.operationId ? [`${method.toUpperCase()} ${path} ${value.operationId}`] : [],
        )
      : [],
  );
  assert.ok(expected.length > 0);
  assert.deepEqual(routes.map(({ method, path, id }) => `${method} ${path} ${id}`).sort(), expected.sort());
  type Entry = (typeof routes)[number];
  const route = <Id extends Entry['id']>(id: Id) => {
    const found = routes.find((entry): entry is Extract<Entry, { id: Id }> => entry.id === id);
    assert.ok(found, id);
    return found;
  };
  assert.equal(route('getProduct').access, 'backend');
  assert.equal(route('listAddressCountries').access, 'member');
  assert.equal(route('getApiVersion').access, 'public');
  assert.deepEqual(
    routes
      .filter((r) => r.access === 'push')
      .map((r) => r.id)
      .sort(),
    ['broadcasting-authMeRealtime', 'hub-tokenMeRealtime'],
  );
  assert.deepEqual(
    routes
      .filter((route) => route.page)
      .map(({ id }) => id)
      .sort(),
    [
      'acceptMeOrganisationTransfer',
      'cancelMeOrganisationRecoveryBinding',
      'cancelMeOrganisationTransfer',
      'cancelMeSubscription',
      'changeMeSubscription',
      'closeMeOrganisationReplacement',
      'completeMeOrganisationReplacement',
      'createCheckoutSession',
      'createMeCheckoutSession',
      'createMeDeletion',
      'createMeOrganisationBinding',
      'createMeOrganisationRecoveryBinding',
      'createMeOrganisationReplacement',
      'createMePortalSession',
      'createMeTrial',
      'createPortalSession',
      'deleteMeSession',
      'dissolveMeOrganisation',
      'end-othersMeSession',
      'getApiVersion',
      'getCheckoutSession',
      'getMeBillingEntry',
      'getMeCheckoutSession',
      'getMeDeletion',
      'getMeOrder',
      'getMeOrganisationBillingOperation',
      'intentsMeStorePurchase',
      'intentsStorePurchase',
      'listAnnouncements',
      'listMeAnnouncements',
      'listMeMessages',
      'listMeOrders',
      'listMeSubscriptions',
      'pullSync.meOrder',
      'reconcileMeOrganisationBinding',
      'reconcileMeOrganisationRecoveryBinding',
      'reconcileMeOrganisationReplacement',
      'resumeMeSubscription',
      'switchMeOrder',
      'takeoverMeOrganisationBilling',
    ],
  );
  const bulk = route('evaluatePublicAppConfigFlags');
  assert.deepEqual(bulk.parameters, { client_id: 'uuid' });
  assert.equal(bulk.responses['304']?.content, false);
  assert.equal(bulk.responses['200']?.content, true);
  assert.ok(route('createMeDeletion').responses['403']?.headers.includes('WWW-Authenticate'));
});

const ref = (name: string) => ({ $ref: `#/components/${name}` });
const json = (schema: SchemaObject | ReferenceObject) => ({ content: { 'application/json': { schema } } });
function fixture(schema: SchemaObject | ReferenceObject): OpenAPI3 {
  return {
    openapi: '3.1.0',
    info: { title: 'Example', version: '1' },
    security: [{ bearerAuth: [] }],
    paths: {
      '/api/v1/{id}': ref('pathItems/Resource'),
      '/api/v10': { get: { operationId: 'outside', responses: {} } },
    },
    components: {
      pathItems: {
        Resource: {
          parameters: [ref('parameters/Id'), { in: 'query', name: 'filter', schema: { type: 'string' } }],
          post: {
            operationId: 'submit',
            parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } }],
            requestBody: ref('requestBodies/Form'),
            responses: { 204: { description: 'Empty' }, 422: ref('responses/Error') },
          },
        },
      },
      parameters: { Id: { name: 'id', in: 'path', required: true, schema: { type: 'string' } } },
      requestBodies: { Form: { content: { 'application/x-www-form-urlencoded': {} } } },
      responses: { Error: { description: 'Error', ...json(schema), headers: { 'X-Next': ref('headers/Next') } } },
      headers: { Next: { schema: { type: 'string', format: 'uri' } } },
    },
  };
}

test('resolves path, parameter, body, response and header references and applies operation overrides', () => {
  assert.deepEqual(routeIndex(fixture({ type: 'string' })).routes, [
    {
      id: 'submit',
      method: 'POST',
      path: '/api/v1/{id}',
      parameters: { id: 'uuid' },
      query: ['filter'],
      media: ['application/x-www-form-urlencoded'],
      access: 'member',
      page: false,
      responses: {
        204: { content: false, headers: [], uriHeaders: [] },
        422: { content: true, headers: ['X-Next'], uriHeaders: ['X-Next'] },
      },
    },
  ]);
});

test('keeps sensitive header declarations for redaction and reports address inputs without blocking the route', () => {
  const doc = fixture({ type: 'string' });
  const resource = doc.components!.pathItems!.Resource!;
  assert.ok('parameters' in resource && resource.parameters);
  resource.parameters.push(
    { in: 'query', name: 'target_uri', schema: { type: 'string' } },
    { in: 'header', name: 'Accept', schema: { type: 'string', 'x-aio-sensitive': true } },
  );
  doc.components!.headers = { Next: { schema: { type: 'string' }, 'x-aio-sensitive': true } };
  const result = routeIndex(doc);
  assert.ok(result.unclassified.some((issue) => issue.includes('target_uri')));
  assert.deepEqual(result.routes[0]?.sensitiveHeaders, ['Accept']);
  assert.deepEqual(result.routes[0]?.responses['422']?.sensitiveHeaders, ['X-Next']);
});

test('a member credential cannot satisfy a backend requirement in the same security alternative', () => {
  const doc = fixture({ type: 'string' });
  doc.security = [{ bearerAuth: [], backendClient: [] }];
  assert.equal(routeIndex(doc).routes[0]?.access, 'backend');
  doc.security.push({ bearerAuth: [] });
  assert.equal(routeIndex(doc).routes[0]?.access, 'member');
});

test('refuses ambiguous or absent identities before emitting an index', () => {
  const doc = fixture({ type: 'string' });
  doc.paths!['/api/v1'] = { get: { operationId: 'submit', responses: {} } };
  assert.throws(() => routeIndex(doc), /duplicate operationId.*GET \/api\/v1/);
  doc.paths!['/api/v1'] = { get: { responses: {} } };
  assert.throws(() => routeIndex(doc), /Missing.*operationId.*GET \/api\/v1/);
});

test('eligibility follows the document even for renamed operations and inherited security', () => {
  const source = structuredClone(document.paths!['/api/v1/me/realtime/hub-token']!);
  assert.ok('post' in source && source.post && !('$ref' in source.post));
  source.post.operationId = 'issue';
  const doc = { ...document, paths: { '/api/v1/issue': source } };
  assert.equal(routeIndex(doc).routes[0]?.access, 'push');
  const credential = structuredClone(document.components!.schemas!.RealtimeHubToken!);
  assert.ok('properties' in credential && credential.properties?.access_token);
  delete credential.properties.access_token['x-aio-sensitive'];
  const components = {
    ...document.components,
    schemas: { ...document.components!.schemas, RealtimeHubToken: credential },
  };
  assert.equal(routeIndex({ ...doc, components }).routes[0]?.access, 'member');
  source.post.security = [{ backendClient: [] }];
  assert.equal(routeIndex(doc).routes[0]?.access, 'backend');
  source.post.security = [];
  delete source.post['x-aio-requires'];
  assert.equal(routeIndex(doc).routes[0]?.access, 'public');
});

for (const [name, field] of Object.entries({
  cover_uri: {},
  cover_URL: {},
  URL: {},
  Link: {},
  cover: { format: 'uri' },
  image: { description: 'An ABSOLUTE url for this image' },
})) {
  test(`unclassified ${name} in a nested shared error fails only when an eligible operation reaches it`, () => {
    const shared = ref('schemas/Shared');
    const doc = fixture({
      type: 'object',
      allOf: [
        { type: 'object', properties: { detail: { type: 'array', items: { type: 'object', oneOf: [shared] } } } },
      ],
    });
    doc.components!.schemas = {
      Shared: { type: 'object', properties: { self: shared, [name]: { type: 'string', ...field } } },
    };
    doc.security = [{ backendClient: [] }];
    assert.ok(routeIndex(doc).unclassified.some((issue) => issue.includes(`Shared.${name}`)));
    doc.security = [];
    assert.throws(
      () => routeIndex(doc),
      (error: Error) => {
        assert.match(error.message, /submit.*422/);
        assert.ok(error.message.includes(`Shared.${name}`));
        return true;
      },
    );
  });
}

test('a URI scalar behind a reference chain still belongs to the referring field', () => {
  const doc = fixture({ type: 'object', properties: { poster: ref('schemas/Image') } });
  doc.components!.schemas = {
    Image: { type: 'string', anyOf: [ref('schemas/Address')] },
    Address: { type: 'string', format: 'uri' },
  };
  assert.throws(() => routeIndex(doc), /submit.*422.*poster/);
});

test('a shared schema used by an input and a backend still fails on a member response', () => {
  const shared = ref('schemas/Assets');
  const doc = fixture(shared);
  doc.components!.schemas = { Assets: { type: 'object', properties: { cover_uri: { type: 'string' } } } };
  doc.components!.requestBodies = { Form: json(shared) };
  doc.paths = {
    '/api/v1/backend': {
      get: {
        operationId: 'adminRead',
        security: [{ backendClient: [] }],
        responses: { 200: { description: 'OK', ...json(shared) } },
      },
    },
    ...doc.paths,
  };
  assert.throws(() => routeIndex(doc), /submit.*422.*Assets.cover_uri/);
});

test('input, webhook and outside-version addresses are reported without imposing a page destination', () => {
  const doc = fixture({ type: 'string' });
  const field = (name: string) => json({ type: 'object', properties: { [name]: { type: 'string' } } });
  doc.components!.requestBodies = { Form: field('cover_uri') };
  doc.webhooks = { changed: { post: { requestBody: field('event_url'), responses: {} } } };
  doc.paths!['/other'] = {
    get: { operationId: 'elsewhere', responses: { 200: { description: 'Read', ...field('other_url') } } },
  };
  const result = routeIndex(doc);
  assert.equal(result.routes[0]?.page, false);
  for (const key of ['cover_uri', 'event_url', 'other_url'])
    assert.ok(
      result.unclassified.some((issue) => issue.includes(key)),
      key,
    );
});

test('a shared page field propagates through variants, while the same name elsewhere requires classification', () => {
  const doc = fixture({ type: 'object', anyOf: [ref('schemas/Announcement')] });
  doc.components!.schemas = { Announcement: { type: 'object', properties: { link: { type: 'string' } } } };
  assert.equal(routeIndex(doc).routes[0]?.page, true);
  assert.throws(
    () => routeIndex(fixture({ type: 'object', properties: { link: { type: 'string' } } })),
    /submit.*422.*link/,
  );
  assert.throws(
    () =>
      routeIndex(
        fixture({
          type: 'object',
          properties: { nested: { type: 'object', properties: { verify_url: { type: 'string' } } } },
        }),
      ),
    /nested.verify_url/,
  );
  assert.throws(() => routeIndex(fixture(ref('schemas/Missing'))), /Missing/);
});

const uri = { type: 'string', format: 'uri' } as const;
const array = (items: SchemaObject): SchemaObject => ({ type: 'array', items });
for (const [kind, schema] of Object.entries({
  array: array(uri),
  map: { type: 'object', additionalProperties: uri },
  nested: array(array(uri)),
} satisfies Record<string, SchemaObject>)) {
  test(`URI values retain their enclosing property (${kind})`, () => {
    const doc = fixture({ type: 'object', properties: { images: schema } });
    assert.throws(() => routeIndex(doc), /^submit 422: submit 422\.images$/m);
  });
}

test('a root URI uses its response location and explains both classification lists', () => {
  assert.throws(
    () => routeIndex(fixture(uri)),
    (error: Error) => {
      assert.match(error.message, /submit 422: submit 422\n|submit 422: submit 422$/);
      assert.match(error.message, /scripts\/lib\/addresses\.ts/);
      assert.match(error.message, /pages.*page destinations.*nonPages.*other addresses/);
      return true;
    },
  );
});

test('a path item cannot hide a method beside a reference in either generator', async () => {
  const doc = fixture({ type: 'string' });
  Object.assign(doc.paths!['/api/v1/{id}']!, { get: { operationId: 'hidden', responses: {} } });
  const problem = /\/api\/v1\/\{id\}.*\$ref.*get.*hidden/;
  assert.throws(() => routeIndex(doc), problem);
  await assert.rejects(generateSchema(stringify(doc)), problem);
});

test('refuses a reference sibling even in the middle of a parameter chain', async () => {
  const doc = fixture({ type: 'string' });
  const parameters = doc.components!.parameters!;
  parameters.Original = parameters.Id!;
  parameters.Id = { ...ref('parameters/Original'), description: 'Override' };
  await assert.rejects(generateSchema(stringify(doc)), /submit.*parameter.*\$ref.*description/);
});

test('a schema reads both the reference and its sibling constraints', () => {
  const doc = fixture({ type: 'object', properties: { image: { ...ref('schemas/Image'), format: 'uri' } } });
  doc.components!.schemas = { Image: { type: 'string' } };
  assert.throws(() => routeIndex(doc), /submit 422.*image/);
});

test('refuses unknown path item methods', () => {
  const doc = fixture({ type: 'string' });
  Object.assign(doc.components!.pathItems!.Resource!, { search: { operationId: 'searchItems', responses: {} } });
  assert.throws(() => routeIndex(doc), /\/api\/v1\/\{id\}.*search.*searchItems/);
});

for (const keyword of ['contentSchema', 'unevaluatedItems', 'x-unknown']) {
  test(`refuses unsupported schema keyword ${keyword} with the operation and field`, () => {
    const doc = fixture({ type: 'object', properties: { image: { type: 'string', [keyword]: uri } } });
    assert.throws(() => routeIndex(doc), new RegExp(`submit 422.*image.*${keyword}`));
  });
}

for (const [component, name, field] of [
  ['headers', 'Next', 'content'],
  ['parameters', 'Id', 'content'],
  ['responses', 'Error', 'links'],
] as const) {
  test(`refuses unsupported ${component} field ${field}`, () => {
    const doc = fixture({ type: 'string' });
    const target = doc.components![component]![name]!;
    if ('schema' in target) delete target.schema;
    Object.assign(target, { [field]: field === 'content' ? json(uri).content : {} });
    assert.throws(() => routeIndex(doc), new RegExp(`submit.*${field}`));
  });
}

for (const keyword of ['anyOf', 'oneOf', 'allOf'] as const) {
  test(`header ${keyword} preserves URI references and sensitivity across branches`, () => {
    const doc = fixture({ type: 'string' });
    doc.components!.schemas = { Next: { type: 'string', format: 'uri-reference' } };
    doc.components!.headers = {
      Next: { schema: { type: 'string', [keyword]: [ref('schemas/Next'), { 'x-aio-sensitive': true }] } },
    };
    const response = routeIndex(doc).routes[0]!.responses['422']!;
    assert.deepEqual(response.uriHeaders, ['X-Next']);
    assert.deepEqual(response.sensitiveHeaders, ['X-Next']);
  });
}

test('a renamed sensitive property in a realtime success still prevents forwarding', () => {
  const doc = structuredClone(document);
  const credential = doc.components!.schemas!.RealtimeHubToken!;
  assert.ok('properties' in credential && credential.properties?.access_token);
  credential.properties.token = credential.properties.access_token;
  delete credential.properties.access_token;
  assert.deepEqual(
    routeIndex(doc)
      .routes.filter(({ access }) => access === 'push')
      .map(({ id }) => id)
      .sort(),
    ['broadcasting-authMeRealtime', 'hub-tokenMeRealtime'],
  );
});

test('only successful realtime answers with sensitive fields prevent forwarding', () => {
  const schema = array({ type: 'object', properties: { credential: { type: 'string', 'x-aio-sensitive': true } } });
  const doc = fixture(schema);
  const item = doc.components!.pathItems!.Resource!;
  assert.ok('post' in item && item.post && !('$ref' in item.post));
  item.post['x-aio-requires'] = 'realtime';
  assert.equal(routeIndex(doc).routes[0]?.access, 'member');
  item.post.responses!['201'] = ref('responses/Error');
  assert.equal(routeIndex(doc).routes[0]?.access, 'push');
});

function pathItem(operationId: string, name: string) {
  return {
    parameters: [{ in: 'path', name, required: true, schema: { type: 'string' } } as const],
    get: { operationId, responses: {} },
  };
}

test('refuses equivalent templates for the same method even with different parameter names', () => {
  const doc = fixture({ type: 'string' });
  doc.paths = { '/api/v1/a/{x}': pathItem('first', 'x'), '/api/v1/a/{y}': pathItem('second', 'y') };
  assert.throws(() => routeIndex(doc), /second.*GET.*\/a\/\{y\}.*first/);
});

test('literal segments distinguish overlapping paths and different methods can share a template', () => {
  const doc = fixture({ type: 'string' });
  doc.paths!['/api/v1/a/{x}/b'] = pathItem('first', 'x');
  doc.paths!['/api/v1/a/c/{y}'] = pathItem('second', 'y');
  doc.paths!['/api/v1/{other}'] = pathItem('third', 'other');
  assert.deepEqual(
    routeIndex(doc).routes.map(({ id }) => id),
    ['submit', 'first', 'second', 'third'],
  );
});

for (const path of ['/api/v1/a/{x}/{y}', '/api/v1/a']) {
  test(`requires exactly the declared path parameters for ${path}`, () => {
    const doc = fixture({ type: 'string' });
    doc.paths = { [path]: pathItem('lookup', 'x') };
    assert.throws(() => routeIndex(doc), /lookup.*GET.*\/api\/v1\/a.*path parameters/);
  });
}

test('generation refuses stale page and non-page classifications', async () => {
  const doc = structuredClone(document);
  const schema = doc.components!.schemas!.PortalSession!;
  assert.ok('properties' in schema && schema.properties?.url && schema.properties.return_url);
  delete schema.properties.url;
  delete schema.properties.return_url;
  await assert.rejects(generatedFiles(stringify(doc)), /Unused.*PortalSession\.return_url.*PortalSession\.url/s);
});
