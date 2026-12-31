import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { OpenAPI3, SchemaObject, ReferenceObject } from 'openapi-typescript';
import { stringify } from 'yaml';
import { parseSpec } from '../scripts/lib/parse.ts';
import { generatedFiles } from '../scripts/lib/generate.ts';
import { forwardedHeaders } from '../scripts/lib/route-shape.ts';
import { classifications, inventory } from '../scripts/lib/addresses.ts';
import { routeIndex } from '../scripts/lib/routes.ts';
import { SPEC_FILE } from '../scripts/lib/spec.ts';
import { routes } from '../src/generated/routes.ts';

const document: OpenAPI3 = parseSpec(readFileSync(SPEC_FILE, 'utf8'));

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
    servers: structuredClone(document.servers!),
    security: [{ bearerAuth: [] }],
    paths: {
      '/api/v1/{id}': ref('pathItems/Resource'),
      '/api/v10': { get: { operationId: 'outside', responses: { 204: { description: 'Empty' } } } },
    },
    components: {
      securitySchemes: structuredClone(document.components!.securitySchemes!),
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
      requestBodies: { Form: { content: { 'application/x-www-form-urlencoded': { schema: { type: 'object' } } } } },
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
  assert.ok(result.unclassified.some((issue) => /submit.*target_uri/.test(issue)));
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
  doc.paths!['/api/v1'] = { get: { operationId: 'submit', responses: { 204: { description: 'Empty' } } } };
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
        { type: 'object' },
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
  const inputOnly = structuredClone(doc);
  inputOnly.components!.responses = { Error: { description: 'Error' } };
  assert.ok(routeIndex(inputOnly).unclassified.some((issue) => /submit.*Assets.cover_uri/.test(issue)));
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

test('a path item cannot hide a method beside a reference during generation', async () => {
  const doc = fixture({ type: 'string' });
  Object.assign(doc.paths!['/api/v1/{id}']!, { get: { operationId: 'hidden', responses: {} } });
  const problem = /\/api\/v1\/\{id\}.*\$ref.*get.*hidden/;
  assert.throws(() => routeIndex(doc), problem);
  await assert.rejects(generatedFiles(stringify(doc)), problem);
});

test('refuses a reference sibling even in the middle of a parameter chain', async () => {
  const doc = fixture({ type: 'string' });
  const parameters = doc.components!.parameters!;
  parameters.Original = parameters.Id!;
  parameters.Id = { ...ref('parameters/Original'), description: 'Override' };
  await assert.rejects(generatedFiles(stringify(doc)), /submit.*parameter.*\$ref.*description/);
});

test('a schema reference cannot hide a format override and retains its own address description', () => {
  const image = ref('schemas/Image');
  const doc = fixture({ type: 'object', properties: { image } });
  doc.components!.schemas = { Image: { type: 'string' } };
  Object.assign(image, { description: 'Absolute URL of the image' });
  assert.throws(() => routeIndex(doc), /Unclassified.*submit 422.*image/s);
  Object.assign(image, { format: 'uri' });
  assert.throws(() => routeIndex(doc), /submit 422.*image.*\$ref sibling.*format/);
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
  test(`header ${keyword} preserves referenced URIs and sensitivity across branches`, () => {
    const doc = fixture({ type: 'string' });
    doc.components!.schemas = { Next: { type: 'string', format: 'uri' } };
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
    get: { operationId, responses: { 204: { description: 'Empty' } } },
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

function submission() {
  const doc = fixture({ type: 'string' });
  const resource = doc.components!.pathItems!.Resource!;
  assert.ok('post' in resource && resource.post && !('$ref' in resource.post));
  return { doc, operation: resource.post };
}

for (const requires of [['realtime'], 'realtime-hub']) {
  test(`refuses unreadable realtime requirements (${JSON.stringify(requires)})`, () => {
    const { doc, operation } = submission();
    Object.assign(operation, { 'x-aio-requires': requires });
    assert.throws(() => routeIndex(doc), /submit.*x-aio-requires/);
  });
}

test('refuses string sensitivity flags and non-numeric response statuses', () => {
  const { doc, operation } = submission();
  operation['x-aio-requires'] = 'realtime';
  const credential = { type: 'string', 'x-aio-sensitive': 'true' } as const;
  operation.responses!['200'] = { description: 'Credential', ...json(credential) };
  assert.throws(() => routeIndex(doc), /submit 200.*x-aio-sensitive/);
  delete operation.responses!['200'];
  operation.responses!.default = { description: 'Credential', ...json({ type: 'string', 'x-aio-sensitive': true }) };
  assert.throws(() => routeIndex(doc), /submit.*default/);
});

test('a sensitive realtime success header excludes forwarding even without content', () => {
  const { doc, operation } = submission();
  operation['x-aio-requires'] = 'realtime';
  doc.components!.headers = { Next: { schema: { type: 'string' }, 'x-aio-sensitive': true } };
  assert.equal(routeIndex(doc).routes[0]?.access, 'member');
  operation.responses!['204'] = { description: 'Empty', headers: { 'X-Key': ref('headers/Next') } };
  assert.equal(routeIndex(doc).routes[0]?.access, 'push');
});

for (const key of ['x-aio-backend-only', 'servers', 'callbacks']) {
  test(`refuses unsupported operation restrictions in ${key}`, () => {
    const { doc, operation } = submission();
    Object.assign(operation, { [key]: true });
    assert.throws(() => routeIndex(doc), new RegExp(`submit.*${key}`));
  });
}

test('request bodies and media types cannot conceal restrictions or omit the response schema', () => {
  const { doc, operation } = submission();
  operation.requestBody = { ...json(uri), 'x-aio-sensitive': true };
  assert.throws(() => routeIndex(doc), /submit.*requestBody.*x-aio-sensitive/);
  delete operation.requestBody;
  const media = json(uri);
  operation.responses!['200'] = { description: 'Credential', ...media };
  Object.assign(media.content['application/json'], { 'x-aio-sensitive': true });
  assert.throws(() => routeIndex(doc), /submit 200.*application\/json.*x-aio-sensitive/);
  operation.responses!['200'] = { description: 'Empty', content: { 'application/json': {} } };
  assert.throws(() => routeIndex(doc), /Missing schema.*submit 200.*application\/json/);
});

test('boolean property schemas cannot conceal a named address', () => {
  const properties = { cover_url: { type: 'string' } } as const;
  Object.assign(properties, { cover_url: true });
  const doc = fixture({ type: 'object', properties });
  assert.throws(() => routeIndex(doc), /submit 422.*cover_url.*shape \(expected an object\)/);
  doc.paths = { '/outside/{id}': ref('pathItems/Resource') };
  assert.ok(routeIndex(doc).unclassified.some((issue) => /submit 422.*cover_url/.test(issue)));
});

test('an absolute URL in a header needs a declared URI format', () => {
  const doc = fixture({ type: 'string' });
  doc.components!.headers = { Next: { schema: { type: 'string', description: 'Absolute URL of the next page' } } };
  assert.throws(() => routeIndex(doc), /submit 422.*X-Next.*format: uri/);
  doc.components!.headers.Next = { description: 'Absolute URL of the next page', schema: { type: 'string' } };
  assert.throws(() => routeIndex(doc), /submit 422.*X-Next.*format: uri/);
});

test('a recursive address is classified again under its new property name', () => {
  const node = ref('schemas/Node');
  const doc = fixture(node);
  doc.components!.schemas = {};
  Object.assign(doc.components!.schemas, { Node: { anyOf: [uri, { type: 'object', properties: { thumb: node } }] } });
  assert.throws(() => routeIndex(doc), /submit 422.*Node.thumb/);
});

for (const segment of ['{x}.json', '{x', 'x}', '%6De', '/me', 'me/']) {
  test(`refuses noncanonical path segment ${segment}`, () => {
    const doc = fixture({ type: 'string' });
    doc.paths = { [`/api/v1/${segment}`]: pathItem('lookup', 'x') };
    assert.throws(() => routeIndex(doc), /lookup.*segment/);
  });
}

for (const schema of [
  { allOf: [{ type: 'string', format: 'uuid' }] },
  { type: 'string', format: 'UUID' },
  { type: 'integer' },
]) {
  test(`does not downgrade path validation for ${JSON.stringify(schema)}`, () => {
    const { doc, operation } = submission();
    Object.assign(operation.parameters![0]!, { schema });
    assert.throws(() => routeIndex(doc), /submit.*parameter.*schema/);
  });
}

for (const location of ['cookie', 'header'] as const) {
  test(`refuses a required ${location} the server cannot forward`, () => {
    const { doc, operation } = submission();
    operation.parameters!.push({ in: location, name: 'X-Shop', required: true, schema: { type: 'string' } });
    assert.throws(() => routeIndex(doc), /submit.*X-Shop/);
  });
}

test('optional cookies are also unsupported, while required forwarding headers are case insensitive', () => {
  const { doc, operation } = submission();
  operation.parameters!.push({ in: 'cookie', name: 'sid', required: false, schema: { type: 'string' } });
  assert.throws(() => routeIndex(doc), /submit.*sid/);
  operation.parameters!.pop();
  operation.parameters!.push({ in: 'header', name: 'IF-MATCH', required: true, schema: { type: 'string' } });
  assert.equal(routeIndex(doc).routes[0]?.id, 'submit');
});

test('rejects unknown address formats and follows negated schemas', () => {
  assert.throws(() => routeIndex(fixture({ type: 'string', format: 'iri' })), /submit 422.*format/);
  assert.throws(
    () => routeIndex(fixture(Object.assign({ type: 'object' } as const, { not: { properties: { picture: uri } } }))),
    /Unclassified.*picture/s,
  );
});

test('rejects reference-only cycles and external references', () => {
  const doc = fixture(ref('schemas/A'));
  doc.components!.schemas = {};
  Object.assign(doc.components!.schemas, { A: ref('schemas/B'), B: ref('schemas/A') });
  assert.throws(() => routeIndex(doc), /submit 422.*cyclic/);
  assert.throws(() => routeIndex(fixture({ $ref: 'other.yaml#/Image' })), /submit 422.*non-local/);
});

for (const scope of ['path', 'operation']) {
  for (const [first, second] of [
    ['id', 'id'],
    ['If-Match', 'if-match'],
    ['filter', 'filter'],
  ] as const) {
    test(`refuses duplicate ${scope} parameters for ${first}`, () => {
      const { doc, operation } = submission();
      const item = doc.components!.pathItems!.Resource!;
      assert.ok('parameters' in item && item.parameters);
      const parameters = scope === 'path' ? item.parameters : operation.parameters!;
      const schema = { type: 'string' } as const;
      if (first === 'If-Match') {
        parameters.push(
          { in: 'header', name: first, schema, 'x-aio-sensitive': true },
          { in: 'header', name: second, schema },
        );
      } else if (first === 'id') {
        parameters.push(ref('parameters/Id'));
      } else {
        if (scope === 'operation') parameters.push({ in: 'query', name: first, schema });
        parameters.push({ in: 'query', name: second, schema });
      }
      assert.throws(() => routeIndex(doc), /parameters.*duplicate/);
    });
  }
}

test('header overrides ignore case across lists and query names retain case', () => {
  const { doc, operation } = submission();
  const item = doc.components!.pathItems!.Resource!;
  assert.ok('parameters' in item && item.parameters);
  const schema = { type: 'string' } as const;
  item.parameters.push({ in: 'header', name: 'If-Match', schema, 'x-aio-sensitive': true });
  operation.parameters!.push({ in: 'header', name: 'if-match', schema }, { in: 'query', name: 'Filter', schema });
  const route = routeIndex(doc).routes[0]!;
  assert.equal(route.sensitiveHeaders, undefined);
  assert.deepEqual(route.query, ['filter', 'Filter']);
});

for (const [key, value] of Object.entries({
  type: 'apiKey',
  scheme: 'basic',
  'x-aio-backend-only': true,
})) {
  test(`checks bearerAuth ${key} before deriving member access`, () => {
    const { doc } = submission();
    Object.assign(doc.components!.securitySchemes!.bearerAuth!, { [key]: value });
    assert.throws(() => routeIndex(doc), new RegExp(`bearerAuth.*${key}`));
  });
}

test('requires an OAuth backend definition', () => {
  const { doc } = submission();
  Object.assign(doc.components!.securitySchemes!.backendClient!, { type: 'http' });
  assert.throws(() => routeIndex(doc), /backendClient.*type/);
});

for (const scope of ['document', 'operation', 'outside']) {
  test(`checks schemes named by ${scope} security`, () => {
    const { doc, operation } = submission();
    delete doc.components!.securitySchemes!.bearerAuth;
    if (scope !== 'document') delete doc.security;
    if (scope === 'operation') operation.security = [{ bearerAuth: [] }];
    if (scope === 'outside') doc.paths!['/other'] = { get: { security: [{ bearerAuth: [] }], responses: {} } };
    assert.throws(() => routeIndex(doc), /undefined security scheme bearerAuth/);
  });
}

for (const scope of ['document', 'operation']) {
  for (const [name, security] of Object.entries({
    anonymous: [{ bearerAuth: [] }, {}],
    scopes: [{ bearerAuth: ['read'] }],
    unknown: [{ other: [] }],
  })) {
    test(`rejects ${name} in ${scope} security`, () => {
      const { doc, operation } = submission();
      Object.assign(scope === 'document' ? doc : operation, { security });
      assert.throws(() => routeIndex(doc), /security.*unsupported/i);
    });
  }
}

test('repeated security alternatives do not change access and absent security is public', () => {
  const { doc, operation } = submission();
  delete doc.security;
  assert.equal(routeIndex(doc).routes[0]?.access, 'public');
  operation.security = [{ bearerAuth: [] }, { bearerAuth: [] }];
  assert.equal(routeIndex(doc).routes[0]?.access, 'member');
});

for (const path of [
  '/api/v1/../x',
  '/api/v1/./me',
  '/api/v1/me?x=1',
  '/api/v1/me#x',
  '/api/v1/a\\b',
  '/api/v1/q/{x}/{x}',
  '/api/V1/me',
  '/API/v1/me',
  '/api//v1/me',
  '/api/{version}/me',
  '/{api}/v1/me',
  'api/v1/me',
]) {
  test(`rejects ambiguous path key ${path}`, () => {
    const { doc } = submission();
    doc.paths = { [path]: path.includes('{x}') ? pathItem('lookup', 'x') : { get: pathItem('lookup', 'x').get } };
    assert.throws(() => routeIndex(doc), /unsupported.*(?:segment|prefix|placeholder|leading slash)/);
  });
}

for (const servers of [[], [{ url: '/other' }], [{ url: '/' }, { url: '/' }], [{ url: '/', variables: {} }]]) {
  test(`requires the sole root server instead of ${JSON.stringify(servers)}`, () => {
    const { doc } = submission();
    Object.assign(doc, { servers });
    assert.throws(() => routeIndex(doc), /servers/);
  });
}

test('refuses unrecognized document fields and empty path items', () => {
  const { doc } = submission();
  assert.throws(() => routeIndex({ ...doc, 'x-unknown': true }), /Document.*x-unknown/);
  doc.paths!['/api/v1/empty'] = {};
  assert.throws(() => routeIndex(doc), /path without an operation/);
});

for (const scope of ['request', 'response']) {
  test(`rejects unsupported ${scope} media keys`, () => {
    const { doc, operation } = submission();
    const content = { 'text/html': { schema: { type: 'string' } as const } };
    if (scope === 'request') operation.requestBody = { content };
    else operation.responses!['200'] = { description: 'HTML', content };
    assert.throws(() => routeIndex(doc), /text\/html.*unsupported/);
  });
}

for (const code of ['204', '205', '304']) {
  test(`refuses content on a referenced ${code} response`, () => {
    const { doc, operation } = submission();
    operation.responses![code] = ref('responses/Error');
    assert.throws(() => routeIndex(doc), new RegExp(`${code}.*unsupported.*content`));
  });
}

test('nullable arrays need items', () => {
  assert.throws(() => routeIndex(fixture({ type: ['array', 'null'] })), /array without items/);
});

for (const [name, value] of Object.entries({
  required: ['id', 'id'],
  enum: ['a', 'a'],
  type: ['string', 'string'],
  oneOf: [
    { type: 'string', minLength: 1 },
    { minLength: 1, type: 'string' },
  ],
})) {
  test(`rejects duplicate entries in schema ${name}`, () => {
    assert.throws(
      () => routeIndex(fixture(Object.assign({ type: 'string' } as const, { [name]: value }))),
      /duplicate entry/,
    );
  });
}

test('repeated alternatives and required-only names introduce no address declarations', () => {
  const branch: SchemaObject = { type: 'object', required: ['destination_url'] };
  const doc = fixture({ type: 'object', anyOf: [branch, branch] });
  assert.equal(routeIndex(doc).routes[0]?.page, false);
});

test('rejects duplicate document and operation tags', () => {
  const { doc, operation } = submission();
  doc.tags = [{ name: 'items' }, { name: 'items' }];
  assert.throws(() => routeIndex(doc), /tags.*duplicate/);
  delete doc.tags;
  operation.tags = ['items', 'items'];
  assert.throws(() => routeIndex(doc), /tags.*duplicate/);
});

test('a hyphenated address header needs an absolute URI declaration', () => {
  const { doc, operation } = submission();
  const header = { schema: { type: 'string' } as const };
  operation.responses!['204'] = { description: 'Empty', headers: { 'X-Next-Url': header } };
  assert.throws(() => routeIndex(doc), /X-Next-Url.*format: uri/);
  Object.assign(header.schema, { format: 'uri-reference' });
  assert.throws(() => routeIndex(doc), /X-Next-Url.*format: uri/);
  Object.assign(header.schema, { format: 'uri' });
  assert.deepEqual(routeIndex(doc).routes[0]?.responses['204']?.uriHeaders, ['X-Next-Url']);
});

test('reports unsupported schemas on methods outside the index', () => {
  const { doc } = submission();
  const schema = Object.assign({ type: 'object' } as const, { patternProperties: { '^next': uri } });
  doc.paths!['/other'] = { head: { operationId: 'probe', responses: { 200: { description: 'OK', ...json(schema) } } } };
  assert.ok(routeIndex(doc).unclassified.some((issue) => /probe.*patternProperties/.test(issue)));
});

for (const field of ['Order.payment_url', 'CheckoutSession.cancel_url']) {
  test(`manual classification ${field} cannot substitute for header metadata`, () => {
    for (const schema of [uri, { type: 'string', description: 'Absolute URL' }]) {
      const result = inventory(document, schema, field, new Set([field]), { name: 'X-Next', description: undefined });
      assert.match(result.unclassified.join('\n'), /metadata.*manual/);
    }
  });
}

for (const [label, schema, reason] of [
  ['unknown scalar type', { type: 'unknown' }, /expected string/],
  ['empty schema', {}, /empty schema/],
  ['single allOf branch', { allOf: [{ type: 'string' }] }, /at least 2/],
  ['empty properties', { properties: {} }, /empty or non-object map/],
  ['blank property', { properties: { ' ': { type: 'string' } } }, /empty or non-string/],
  ['fractional maximum', { maximum: 0.5 }, /integer/],
  ['empty required list', { required: [] }, /at least 1/],
  ['non-string enum', { enum: [1] }, /empty or non-string/],
  ['malformed reference', { $ref: '#/%GG' }, /invalid reference encoding/],
  ['unresolved reference', ref('schemas/Absent'), /Cannot resolve/],
  ['non-object reference', { $ref: '#/info/version' }, /non-object reference target/],
] as const) {
  test(`rejects ${label}`, () => {
    const doc = fixture({ type: 'string' });
    Object.assign(doc.components!.responses!.Error!, { content: { 'application/json': { schema } } });
    assert.throws(() => routeIndex(doc), reason);
  });
}

test('path parameters require a type and required true', () => {
  const { doc, operation } = submission();
  const parameter = operation.parameters![0]!;
  Object.assign(parameter, { schema: { format: 'uuid' } });
  assert.throws(() => routeIndex(doc), /Missing type/);
  Object.assign(parameter, { required: false, schema: { type: 'string' } });
  assert.throws(() => routeIndex(doc), /required: true/);
});

test('both operation identity and responses are mandatory', () => {
  const { doc, operation } = submission();
  delete operation.responses;
  assert.throws(() => routeIndex(doc), /Missing responses/);
});

test('reports unsupported inherited parameters and path fields outside the index', () => {
  const { doc } = submission();
  doc.paths!['/other'] = {
    summary: 'Other',
    parameters: [{ name: 'id', in: 'cookie', schema: { type: 'string' } }],
    get: { operationId: 'read', responses: {} },
  };
  const issues = routeIndex(doc).unclassified.join('\n');
  assert.match(issues, /other.*parameters/);
  assert.match(issues, /other.*summary/);
});

test('standard redirect headers require a URI even without a description', () => {
  const { doc, operation } = submission();
  operation.responses!['302'] = { description: 'Redirect', headers: { Location: { schema: { type: 'string' } } } };
  assert.throws(() => routeIndex(doc), /Location.*format: uri/);
});

test('reports unknown fields on outside operations', () => {
  const { doc } = submission();
  doc.paths!['/other'] = { get: { operationId: 'readOther', responses: {}, 'x-unknown': true } };
  assert.ok(routeIndex(doc).unclassified.some((issue) => /readOther.*x-unknown/.test(issue)));
});

test('empty and unsupported alternatives cannot change a response shape silently', () => {
  const doc = fixture({ type: 'object', anyOf: [] });
  assert.throws(() => routeIndex(doc), /anyOf.*at least 1/);
  const nested = Object.assign({ type: 'string' } as const, { unknown: true });
  assert.throws(
    () => routeIndex(fixture({ type: 'object', additionalProperties: nested })),
    /additionalProperties.*unknown/,
  );
});

test('discovery credentials are not valid versioned security schemes', () => {
  const { doc, operation } = submission();
  operation.security = [{ OAuthMemberBearer: [] }];
  assert.throws(() => routeIndex(doc), /security.*unsupported OAuthMemberBearer/);
});

for (const location of ['query', 'header']) {
  for (const [kind, collection] of Object.entries({
    object: { type: 'object', properties: { status: { type: 'string' } } },
    array: array({ type: 'string' }),
    nullable: { type: ['null', 'object'] },
    unconstrained: { description: 'Any value' },
    implicit: { properties: { status: { type: 'string' } } },
  })) {
    for (const composition of ['direct', 'oneOf', 'anyOf', 'allOf']) {
      test(`rejects ${location} ${kind} through ${composition}`, () => {
        const { doc, operation } = submission();
        Object.assign(doc.components!, { schemas: { Wrapped: collection } });
        const sibling = composition === 'allOf' ? { description: 'Choice' } : { type: 'null' };
        const schema = composition === 'direct' ? collection : { [composition]: [sibling, ref('schemas/Wrapped')] };
        Object.assign(operation, { parameters: [...operation.parameters!, { in: location, name: 'choice', schema }] });
        assert.throws(() => routeIndex(doc), /submit.*choice.*scalar.*object.*array/i);
      });
    }
  }
  for (const type of ['string', 'boolean', 'integer', 'number']) {
    test(`accepts nullable ${location} ${type} parameters`, () => {
      const { doc, operation } = submission();
      const parameters = [
        { type },
        { type: [type, 'null'] },
        { oneOf: [{ type }, { type: 'null' }] },
        { anyOf: [{ type: 'null' }, { type }] },
        { allOf: [{ type }, { description: 'Scalar' }] },
      ];
      Object.assign(operation, {
        parameters: [
          ...operation.parameters!,
          ...parameters.map((schema, i) => ({ in: location, name: `value${i}`, schema })),
        ],
      });
      assert.doesNotThrow(() => routeIndex(doc));
    });
  }
}

test('a shared response schema is checked again as a parameter', () => {
  const { doc, operation } = submission();
  const shared = ref('schemas/Value');
  doc.components!.schemas = { Value: { type: 'object' } };
  doc.paths!['/api/v1/first'] = {
    get: { operationId: 'first', responses: { 200: { description: 'OK', ...json(shared) } } },
  };
  doc.paths = Object.fromEntries(Object.entries(doc.paths!).reverse());
  Object.assign(operation, { parameters: [...operation.parameters!, { in: 'query', name: 'filter', schema: shared }] });
  assert.throws(() => routeIndex(doc), /filter.*scalar/);
});

for (const [name, schema, repair] of [
  ['X-Next', { type: 'string', format: 'uri-reference' }, /X-Next.*uri-reference/],
  ['Content-Location', { type: 'string' }, /Content-Location.*format: uri/],
  ['Location', { type: 'string', format: 'uri-reference' }, /Location.*relative.*absolute/],
  ['Link', { type: 'string' }, /Link.*RFC 8288/],
] as const) {
  test(`address header ${name} gives the repair for ${'format' in schema ? schema.format : 'plain text'}`, () => {
    const { doc, operation } = submission();
    operation.responses!['302'] = { description: 'Redirect', headers: { [name]: { schema } } };
    assert.throws(() => routeIndex(doc), repair);
  });
}
for (const edge of ['not', 'items', 'additionalProperties', 'properties']) {
  test(`a URI under ${edge} does not describe the header itself`, () => {
    const { doc } = submission();
    const nested = edge === 'properties' ? { value: uri } : uri;
    doc.components!.headers = { Next: { schema: { type: 'string', [edge]: nested } } };
    const response = routeIndex(doc).routes[0]!.responses['422']!;
    assert.deepEqual(response.uriHeaders, []);
  });
}
for (const scope of ['backend', 'push', 'outside', 'webhook', 'member', 'public']) {
  test(`unclassified header on ${scope} operation follows final eligibility`, () => {
    const { doc, operation } = submission();
    const header = { description: 'Absolute URL', schema: { type: 'string' } as const };
    operation.responses!['200'] = { description: 'OK', headers: { 'X-Target': header } };
    if (scope === 'backend') operation.security = [{ backendClient: [] }];
    if (scope === 'public') operation.security = [];
    if (scope === 'push') {
      operation['x-aio-requires'] = 'realtime';
      operation.responses!['201'] = { description: 'Created', ...json({ type: 'string', 'x-aio-sensitive': true }) };
    }
    if (scope === 'outside') doc.paths = { '/other': { post: operation } };
    if (scope === 'webhook') {
      doc.webhooks = { event: { post: operation } };
      doc.paths = {};
    }
    const issue = /submit 200 header X-Target.*format: uri/;
    if (scope === 'member' || scope === 'public') assert.throws(() => routeIndex(doc), issue);
    else assert.match(routeIndex(doc).unclassified.join('\n'), issue);
  });
}
for (const section of ['paths', 'webhooks'] as const) {
  test(`reports unsupported ${section} shapes beyond the version prefix`, () => {
    const { doc } = submission();
    doc[section] = {
      '/other': {
        post: {
          operationId: 'notify',
          responses: {
            200: { description: 'OK', ...json(Object.assign({ type: 'string' } as const, { unknown: true })) },
          },
        },
      },
    };
    assert.match(routeIndex(doc).unclassified.join('\n'), /notify 200.*unknown/);
  });
  for (const field of ['operationId', 'responses']) {
    test(`reports missing ${field} in outside ${section}`, () => {
      const { doc } = submission();
      doc[section] = { '/other': { get: {} } };
      assert.match(routeIndex(doc).unclassified.join('\n'), new RegExp(`Missing ${field}.*get /other`));
    });
  }
  for (const [label, entry, issue] of [
    ['security requirement', { get: { security: [null] } }, /other.*security 0.*map/],
    ['path', null, /other.*object/],
    ['operation', { get: null }, /get .*other.*object/],
    ['parameter', { parameters: [null], get: {} }, /other.*parameters 0.*object/],
    ['response', { get: { responses: { 200: null } } }, /other.*200.*object/],
    [
      'header',
      { get: { responses: { 200: { description: 'OK', headers: { 'X-A': null } } } } },
      /other.*200.*X-A.*object/,
    ],
    [
      'media',
      { get: { responses: { 200: { description: 'OK', content: { 'application/json': null } } } } },
      /other.*200.*application\/json.*object/,
    ],
    [
      'property',
      {
        get: {
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: { properties: { a: null } } } } },
          },
        },
      },
      /other.*200.*properties a.*object/,
    ],
  ] as const) {
    test(`reports a null ${label} in outside ${section}`, () => {
      const { doc } = submission();
      Object.assign(doc, { [section]: { '/other': entry } });
      assert.match(routeIndex(doc).unclassified.join('\n'), issue);
    });
  }
}

const expectedHeaders = [
  'accept',
  'accept-language',
  'content-type',
  'if-none-match',
  'if-modified-since',
  'if-match',
  'if-unmodified-since',
  'idempotency-key',
];
test('the complete forwarding allowlist contains no extra header', () => {
  assert.deepEqual(forwardedHeaders, new Set(expectedHeaders));
});
for (const name of expectedHeaders) {
  test(`accepts required forwarding header ${name}`, () => {
    const { doc, operation } = submission();
    operation.parameters!.push({ in: 'header', name: name.toUpperCase(), required: true, schema: { type: 'string' } });
    assert.doesNotThrow(() => routeIndex(doc));
  });
}
for (const kind of ['literal', 'placeholder']) {
  test(`only unreserved path characters in a ${kind}`, () => {
    const allowed = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
    const { doc } = submission();
    for (let code = 0; code <= 255; code++) {
      const char = String.fromCharCode(code);
      const name = `a${char}b`;
      if (char === '/' && kind === 'literal') continue;
      const item = pathItem('lookup', name);
      doc.paths = kind === 'literal' ? { [`/api/v1/${name}`]: { get: item.get } } : { [`/api/v1/{${name}}`]: item };
      if (allowed.includes(char)) assert.doesNotThrow(() => routeIndex(doc), `code ${code}`);
      else assert.throws(() => routeIndex(doc), /segment/, `code ${code}`);
    }
  });
}

test('one declaration cannot substitute a different placeholder', () => {
  const { doc } = submission();
  doc.paths = { '/api/v1/{x}': pathItem('lookup', 'y') };
  assert.throws(() => routeIndex(doc), /path parameters/);
});
for (const edge of ['oneOf', 'anyOf', 'allOf', 'not', 'items', 'additionalProperties']) {
  test(`sensitive request header schema under ${edge} stays visible`, () => {
    const { doc, operation } = submission();
    const marker = { 'x-aio-sensitive': true };
    const child = ['oneOf', 'anyOf', 'allOf'].includes(edge) ? [{ type: 'string' }, marker] : marker;
    const header = { in: 'header', name: 'Accept', schema: { type: 'string', [edge]: child } } as const;
    operation.parameters!.push(header);
    assert.deepEqual(routeIndex(doc).routes[0]?.sensitiveHeaders, ['Accept']);
  });
}

test('invalid outside nodes give a document location when client generation cannot continue', async () => {
  const doc = structuredClone(document);
  Object.assign(doc.paths!, { '/other': { get: null } });
  await assert.rejects(generatedFiles(stringify(doc)), (error: Error) => {
    assert.equal(error.constructor, Error);
    assert.match(error.message, /get \/other.*object/);
    return true;
  });
});

for (const [name, schema] of Object.entries({
  constant: { const: 'one' },
  enumeration: { enum: ['one', null] },
  referenced: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
})) {
  test(`parameter scalar domain from ${name}`, () => {
    const { doc, operation } = submission();
    Object.assign(doc.components!, { schemas: { Value: schema } });
    Object.assign(operation, {
      parameters: [...operation.parameters!, { name: 'value', in: 'query', schema: ref('schemas/Value') }],
    });
    assert.doesNotThrow(() => routeIndex(doc));
  });
}

test('a recursive parameter cannot establish a scalar domain', () => {
  const { doc, operation } = submission();
  const shared = ref('schemas/Recursive');
  doc.components!.schemas = { Recursive: { type: 'number', oneOf: [shared, { type: 'number' }] } };
  Object.assign(operation, { parameters: [...operation.parameters!, { name: 'choice', in: 'query', schema: shared }] });
  assert.throws(() => routeIndex(doc), /choice.*recursive parameter/);
});

for (const method of ['get', 'post', 'delete', 'patch', 'put', 'options', 'head', 'trace']) {
  test(`recognizes the ${method} method outside the version prefix`, () => {
    const { doc } = submission();
    doc.paths = {
      '/other': { [method]: { operationId: 'read', responses: { 200: { description: 'OK', ...json(uri) } } } },
    };
    const issues = routeIndex(doc).unclassified;
    assert.deepEqual(issues, ['read 200: read 200']);
  });
}
for (const name of [
  'analytics',
  'messaging',
  'app-config',
  'app-strings',
  'analytics-relay',
  'member-accounts',
  'realtime',
  'member-sessions',
]) {
  test(`accepts requirement ${name}`, () => {
    const { doc, operation } = submission();
    operation['x-aio-requires'] = name;
    assert.doesNotThrow(() => routeIndex(doc));
  });
}
for (const value of ['string', 'integer', 'boolean', 'object', 'array', 'number', 'null']) {
  test(`accepts schema type ${value}`, () => {
    const doc = fixture({ type: 'string' });
    const schema = value === 'array' ? { type: value, items: { type: 'number' } } : { type: value };
    Object.assign(doc.components!.responses!.Error!, { content: { 'application/json': { schema } } });
    assert.doesNotThrow(() => routeIndex(doc));
  });
}
for (const format of ['date-time', 'uri', 'uri-reference', 'uuid']) {
  test(`recognizes schema format ${format}`, () => {
    const doc = fixture({ type: 'string', format });
    doc.security = [{ backendClient: [] }];
    const result = routeIndex(doc);
    assert.equal(
      result.unclassified.some((issue) => issue.startsWith('submit 422:')),
      format === 'uri' || format === 'uri-reference',
    );
  });
}
for (const media of ['application/json', 'application/problem+json', 'application/x-www-form-urlencoded']) {
  test(`accepts media type ${media}`, () => {
    const { doc, operation } = submission();
    operation.requestBody = { content: { [media]: { schema: { type: 'string' } } } };
    assert.deepEqual(routeIndex(doc).routes[0]?.media, [media]);
  });
}
for (const [input, reason] of [
  [null, /scopes/],
  ['scope', /scopes/],
] as const) {
  test(`bearer scopes must be a list for ${input}`, () => {
    const { doc } = submission();
    Object.assign(doc, { security: [{ bearerAuth: input }] });
    assert.throws(() => routeIndex(doc), reason);
  });
}
for (const [code, valid] of Object.entries({
  '100': true,
  '299': true,
  '305': true,
  '400': true,
  '599': true,
  '099': false,
  '600': false,
  '20': false,
  '2000': false,
  '2A0': false,
  '20A': false,
})) {
  test(`status syntax for ${code}`, () => {
    const { doc, operation } = submission();
    operation.responses = { [code]: { description: 'Answer' } };
    if (valid) assert.doesNotThrow(() => routeIndex(doc));
    else assert.throws(() => routeIndex(doc), /HTTP status/);
  });
}

test('the address classification inventory matches the reviewed destinations', () => {
  const nonPages = [
    'CheckoutSession.success_url',
    'CheckoutSession.cancel_url',
    'PortalSession.return_url',
    'Problem.type',
    'RealtimePollingConnection.events_url',
    'RealtimeHubConnection.url',
    'RealtimeHubToken.url',
    'OfrepEventStream.url',
    'OfrepEventStream.endpoint.origin',
  ];
  const pages = [
    'Order.payment_url',
    'CheckoutSession.url',
    'BillingEntry.url',
    'PortalSession.url',
    'OrganisationBillingOperation.confirmation_url',
    'MemberSubscription.manage_url',
    'SubscriptionSource.manage_url',
    'MemberDeletionStatus.cancel_url',
    'MemberDeletionAccepted.cancel_url',
    'DeletionBlocker.resolve_url',
    'Announcement.link',
    'InboxMessage.link',
    'ApiVersion.documentation',
    'ApiVersion.successor',
    'createMeCheckoutSession 409.payment_url',
    'createMeCheckoutSession 409.manage_url',
    'intentsMeStorePurchase 409.payment_url',
    'createMeDeletion 403.verify_url',
    'createMeTrial 403.verify_url',
    'deleteMeSession 403.verify_url',
    'end-othersMeSession 403.verify_url',
    'changeMeSubscription 403.verify_url',
    'resumeMeSubscription 403.verify_url',
  ];
  const reviewed = [...pages, ...nonPages];
  assert.deepEqual(classifications(), new Set(reviewed));
  for (const location of reviewed) {
    const result = inventory(document, uri, location, new Set());
    assert.deepEqual(result.unclassified, [], location);
    assert.equal(result.page, !nonPages.includes(location), location);
  }
});

for (const [key, pointer] of [
  ['item/name', 'item~1name'],
  ['item~name', 'item~0name'],
  ['item name', 'item%20name'],
] as const) {
  test(`resolves the encoded reference ${pointer}`, () => {
    const doc = fixture(ref(`schemas/${pointer}`));
    doc.components!.schemas = { [key]: { type: 'string' } };
    assert.doesNotThrow(() => routeIndex(doc));
  });
}
for (const [name, scheme] of Object.entries({
  formEntryBearer: 'bearer',
  OAuthClientBasic: 'basic',
  OAuthMemberBearer: 'bearer',
})) {
  test(`requires the declared scheme for ${name}`, () => {
    const { doc } = submission();
    Object.assign(doc.components!.securitySchemes![name]!, { scheme: scheme === 'basic' ? 'bearer' : 'basic' });
    assert.throws(() => routeIndex(doc), new RegExp(`${name}.*scheme`));
  });
}
for (const kind of ['page', 'sequence']) {
  test(`accepts ${kind} cursor metadata`, () => {
    const { doc, operation } = submission();
    operation['x-aio-cursor'] = {
      kind,
      request: 'q',
      response: 'page',
      end: 'empty',
      restart: { status: 409, type: 'restart' },
    };
    assert.doesNotThrow(() => routeIndex(doc));
  });
}
for (const method of ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace']) {
  test(`versioned method policy for ${method}`, () => {
    const { doc } = submission();
    doc.paths = { '/api/v1': { [method]: { operationId: 'read', responses: { 200: { description: 'OK' } } } } };
    if (['options', 'head', 'trace'].includes(method))
      assert.throws(() => routeIndex(doc), new RegExp(`unsupported ${method}`));
    else
      assert.deepEqual(
        routeIndex(doc).routes.map((r) => r.method),
        [method.toUpperCase()],
      );
  });
}
for (const scope of ['body', 'header']) {
  test(`a sensitive realtime ${scope} does not turn a backend operation into push`, () => {
    const { doc, operation } = submission();
    operation.security = [{ backendClient: [] }];
    operation['x-aio-requires'] = 'realtime';
    const schema = { type: 'string', 'x-aio-sensitive': true } as const;
    operation.responses!['200'] = {
      description: 'OK',
      ...(scope === 'body' ? json(schema) : { headers: { 'X-Next': { schema } } }),
    };
    assert.equal(routeIndex(doc).routes[0]?.access, 'backend');
  });
}
test('a sensitive field outside realtime preserves member access', () => {
  const { doc, operation } = submission();
  operation.responses!['200'] = { description: 'OK', ...json({ type: 'string', 'x-aio-sensitive': true }) };
  assert.equal(routeIndex(doc).routes[0]?.access, 'member');
});
test('a sensitive parameter declaration marks a plain header', () => {
  const { doc, operation } = submission();
  operation.parameters!.push({ in: 'header', name: 'Accept', schema: { type: 'string' }, 'x-aio-sensitive': true });
  assert.deepEqual(routeIndex(doc).routes[0]?.sensitiveHeaders, ['Accept']);
});
test('a value with a nested URI reference still has no header URI format', () => {
  const { doc } = submission();
  doc.components!.schemas = { Address: uri };
  doc.components!.headers = { Next: { schema: array({ type: 'string', anyOf: [ref('schemas/Address')] }) } };
  assert.deepEqual(routeIndex(doc).routes[0]?.responses['422']?.uriHeaders, []);
});
test('an empty placeholder has no parameter name', () => {
  const { doc } = submission();
  doc.paths = { '/api/v1/{}': { get: pathItem('lookup', 'x').get } };
  assert.throws(() => routeIndex(doc), /placeholder segment/);
});
