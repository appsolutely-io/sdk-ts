import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import { classifications, headerNamesAddress, inventory, namesAddress } from '../scripts/lib/addresses.ts';
import { generatedFiles } from '../scripts/lib/generate.ts';
import { readModel } from '../scripts/lib/reader.ts';
import { registries, routeIndex } from '../scripts/lib/routes.ts';
import { forwardedHeaders, pathProblems, versionedPath } from '../scripts/lib/rules.ts';
import { routes } from '../src/generated/routes.ts';
import {
  answer,
  empty,
  fixture,
  header,
  operation,
  pathParameter,
  pinned,
  problem,
  ref,
  type Tree,
} from './support/document.ts';

const document = pinned();

test('the index covers exactly the versioned paths, including the version root and unavailable operations', () => {
  const expected = Object.entries(document.paths).flatMap(([path, item]) =>
    /^\/api\/v1(?:\/|$)/.test(path)
      ? Object.entries<Tree>(item as Tree).flatMap(([method, value]) =>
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

type Edit = (doc: Tree, submit: Tree) => void;
function edited(edit: Edit): Tree {
  const doc = fixture();
  edit(doc, doc.paths['/api/v1/items/{id}'].post);
  return doc;
}
const index = (edit: Edit) => routeIndex(readModel(edited(edit)).model);
const submitted = (edit: Edit) => {
  const route = index(edit).routes.find(({ id }) => id === 'submit');
  assert.ok(route);
  return route;
};
const refuses = (name: string, edit: Edit, reason: RegExp) =>
  test(`refuses ${name}`, () => assert.throws(() => index(edit), reason));
const accepts = (name: string, edit: Edit) => test(`accepts ${name}`, () => assert.doesNotThrow(() => index(edit)));
const add =
  (path: string, extra: Tree = {}, method = 'get'): Edit =>
  (doc) =>
    void (doc.paths[path] = { ...doc.paths[path], [method]: operation('added', extra) });
const backend = [{ backendClient: ['items:read'] }];
const open = { responses: { 204: empty() } };

test('a route carries every fact that forwarding reads', () => {
  const { routes, unclassified } = index((doc, submit) => {
    submit.parameters.push(pathParameter('part'), {
      in: 'query',
      name: 'Filter',
      required: true,
      schema: { type: 'integer' },
    });
    doc.paths = { '/api/v1/items/{id}/{part}': doc.paths['/api/v1/items/{id}'], '/status': doc.paths['/status'] };
  });
  assert.deepEqual(unclassified, []);
  assert.deepEqual(routes, [
    {
      id: 'submit',
      method: 'POST',
      path: '/api/v1/items/{id}/{part}',
      parameters: { id: 'uuid', part: 'string' },
      query: ['filter', 'Filter'],
      media: ['application/json'],
      access: 'member',
      page: false,
      responses: {
        200: { content: true, headers: ['X-Request-Id'], uriHeaders: [] },
        304: { content: false, headers: ['X-Request-Id'], uriHeaders: [] },
        401: { content: true, headers: ['X-Request-Id'], uriHeaders: [] },
      },
    },
  ]);
});

test('an operation without a body has no media type', () => {
  assert.deepEqual(submitted((_, submit) => delete submit.requestBody).media, []);
});

for (const [name, security, access] of [
  ['a member', [{ bearerAuth: [] }], 'member'],
  ['a backend', backend, 'backend'],
  ['a backend without a scope', [{ backendClient: [] }], 'backend'],
  ['a member or a backend', [{ bearerAuth: [] }, ...backend], 'member'],
  ['a backend or a member', [...backend, { bearerAuth: [] }], 'member'],
] as const) {
  test(`access for ${name} is ${access}`, () => {
    assert.equal(submitted((_, submit) => (submit.security = security)).access, access);
  });
}

test('access without security is public', () => {
  const edit: Edit = (_, submit) => {
    delete submit.security;
    delete submit.responses[401];
  };
  assert.equal(submitted(edit).access, 'public');
});

refuses(
  'a 401 without security',
  (_, submit) => delete submit.security,
  /submit POST \/api\/v1\/items\/\{id\}: declares 401 without security/,
);
refuses(
  'security without a 401',
  (_, submit) => delete submit.responses[401],
  /submit POST .*: declares security without 401/,
);

const secret = { type: 'object', properties: { key: { type: 'string', 'x-aio-sensitive': true } } };
const realtime =
  (edit: Edit = () => {}): Edit =>
  (doc, submit) => {
    doc.paths['/api/v1/realtime/{id}'] = doc.paths['/api/v1/items/{id}'];
    delete doc.paths['/api/v1/items/{id}'];
    submit['x-aio-requires'] = 'realtime';
    edit(doc, submit);
  };
const push = realtime((doc) => (doc.components.schemas.Result = secret));

refuses(
  'a realtime path without the requirement',
  realtime((_, submit) => delete submit['x-aio-requires']),
  /submit .*realtime path segment and x-aio-requires: realtime belong together/,
);
refuses(
  'a realtime path with another requirement',
  realtime((_, submit) => (submit['x-aio-requires'] = 'messaging')),
  /submit .*belong together/,
);
refuses(
  'the realtime requirement on another path',
  (_, submit) => (submit['x-aio-requires'] = 'realtime'),
  /submit .*belong together/,
);
accepts('a path segment that only contains the word realtime', add('/api/v1/realtime-notes'));

test('a sensitive field in a successful realtime answer makes the operation push', () => {
  assert.equal(submitted(push).access, 'push');
});
test('a sensitive field in any success status makes the operation push', () => {
  for (const status of ['201', '202']) {
    const edit = realtime((doc, submit) => {
      doc.components.schemas.Notice = secret;
      submit.responses[status] = answer('Notice');
    });
    assert.equal(submitted(edit).access, 'push', status);
  }
});
test('a sensitive field behind a renamed property and a reference still makes the operation push', () => {
  const edit = realtime((doc) => {
    doc.components.schemas.Problem.properties.renamed = { type: 'array', items: secret };
    doc.components.schemas.Result.properties.name = ref('Problem');
  });
  assert.equal(submitted(edit).access, 'push');
});
test('a sensitive field elsewhere keeps the operation open to members', () => {
  assert.equal(submitted((doc) => (doc.components.schemas.Result = secret)).access, 'member', 'no realtime');
  assert.equal(submitted(realtime()).access, 'member', 'nothing sensitive');
  const refusal = realtime((_, submit) => (submit.responses[401] = problem(secret)));
  assert.equal(submitted(refusal).access, 'member', 'a refusal');
  assert.equal(submitted(realtime((doc) => (doc.components.schemas.Payload = secret))).access, 'member', 'an input');
});
test('a sensitive realtime answer leaves a backend operation to the backend and closes a public one', () => {
  const own: Edit = (doc, submit) => {
    push(doc, submit);
    submit.security = backend;
  };
  assert.equal(submitted(own).access, 'backend');
  const visitor: Edit = (doc, submit) => {
    push(doc, submit);
    delete submit.security;
    delete submit.responses[401];
  };
  assert.equal(submitted(visitor).access, 'push');
});

// Paths

test('only version one and its descendants belong to the index', () => {
  for (const path of ['/api/v1', '/api/v1/', '/api/v1/me']) assert.equal(versionedPath(path), true, path);
  for (const path of ['/api/v10', '/api/v1.1', '/api', '/other/api/v1', 'api/v1', '/API/v1', '/api/v1x/me'])
    assert.equal(versionedPath(path), false, path);
});

const allowed = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
for (const [kind, path] of [
  ['literal', (text: string) => `/api/v1/a${text}`],
  ['placeholder', (text: string) => `/api/v1/{a${text}}`],
] as const) {
  test(`a ${kind} holds unreserved characters only`, () => {
    for (let code = 0; code < 256; code++) {
      const character = String.fromCharCode(code);
      if (character === '/') continue;
      assert.equal(pathProblems([path(character)]).length === 0, allowed.includes(character), `code ${code}`);
    }
  });
}
for (const segment of ['', '.', '..', '{}', '{x', 'x}', '{x}.json', 'a{x}', '{x}{y}', '%6De'])
  test(`refuses the path segment "${segment}"`, () => {
    assert.deepEqual(pathProblems([`/api/v1/${segment}/b`]), [
      `/api/v1/${segment}/b: unsupported path segment "${segment}"`,
    ]);
  });
test('accepts segments that start with a dot', () => {
  assert.deepEqual(pathProblems(['/.well-known/openid-configuration', '/api/v1/...', '/api/v1/a.b']), []);
});
test('refuses a path without a leading slash', () => {
  assert.deepEqual(pathProblems(['status']), ['status: path without a leading slash']);
});
test('refuses a placeholder that an object literal would take for its prototype', () => {
  const reason = /\/api\/v1\/x\/\{__proto__\}: unsupported placeholder \{__proto__\}/;
  assert.throws(() => index(add('/api/v1/x/{__proto__}', { parameters: [pathParameter('__proto__')] })), reason);
  assert.deepEqual(pathProblems(['/api/v1/__proto__/{proto}']), []);
});
test('refuses a repeated placeholder', () => {
  assert.deepEqual(pathProblems(['/api/v1/{x}/{y}/{x}']), ['/api/v1/{x}/{y}/{x}: repeated placeholder']);
  assert.deepEqual(pathProblems(['/api/v1/{x}/{X}', '/api/v1/a/a']), []);
});
for (const path of [
  '/api/v2/me',
  '/api/v2',
  '/api/v10',
  '/api/v1.1/me',
  '/api/v0/me',
  '/API/v1/me',
  '/api/V1/me',
  '/api/V2/me',
  '/api/{version}/me',
  '/{root}/v1/me',
  '/{root}/{version}',
])
  test(`refuses the version prefix of ${path}`, () => {
    assert.deepEqual(pathProblems([path]), [`${path}: ambiguous version prefix, expected /api/v1`]);
  });
test('accepts paths beside the versions', () => {
  assert.deepEqual(pathProblems(['/api/status', '/api/version', '/apis/v2', '/oauth/v2', '/{root}/me', '/up']), []);
});
test('every path of the document is checked, also one the reader cannot use', () => {
  assert.throws(() => index((doc) => (doc.paths['/api/v2/me'] = null)), /\/api\/v2\/me: ambiguous version prefix/);
  assert.throws(() => index(add('/api/v2/me')), /\/api\/v2\/me: ambiguous version prefix/);
});

// Joins between the parts of an operation

refuses(
  'a repeated operationId',
  add('/api/v1/added', { operationId: 'submit' }),
  /submit GET \/api\/v1\/added: duplicate operationId, first used by POST \/api\/v1\/items\/\{id\}\. Give each operation its own\./,
);
refuses(
  'an operationId used three times under its first operation',
  (doc, submit) => {
    add('/api/v1/added', { operationId: 'submit' })(doc, submit);
    add('/api/v1/more', { operationId: 'submit' })(doc, submit);
  },
  /submit GET \/api\/v1\/more: duplicate operationId, first used by POST \/api\/v1\/items/,
);
refuses(
  'the same template with other placeholder names',
  add('/api/v1/items/{other}', { parameters: [pathParameter('other')] }, 'post'),
  /added POST \/api\/v1\/items\/\{other\}: same template as submit/,
);
accepts('the same template under another method', add('/api/v1/items/{id}', { parameters: [pathParameter('id')] }));
accepts('a literal beside a placeholder', add('/api/v1/items/fixed', {}, 'post'));
refuses(
  'a placeholder without its parameter',
  (_, submit) => submit.parameters.shift(),
  /submit .*: undeclared path parameter \{id\}/,
);
refuses('a placeholder without any parameter', add('/api/v1/added/{x}'), /added .*: undeclared path parameter \{x\}/);
refuses(
  'a path parameter without its placeholder',
  (_, submit) => submit.parameters.push(pathParameter('other')),
  /submit .*: path parameter \{other\} has no placeholder/,
);
refuses(
  'a query parameter in place of a path parameter',
  (_, submit) => (submit.parameters[0] = { ...submit.parameters[1], name: 'id' }),
  /undeclared path parameter \{id\}/,
);
for (const [name, position, extra] of [
  ['path', 0, { description: 'Text' }],
  ['query', 1, { description: 'Text' }],
  ['header', 2, { name: 'idempotency-KEY' }],
] as const)
  refuses(
    `a repeated ${name} parameter`,
    (_, submit) => submit.parameters.push({ ...submit.parameters[position], ...extra }),
    new RegExp(`submit .*: duplicate ${name} parameter`),
  );
accepts('query names that differ in case, and one name in two places', (_, submit) =>
  submit.parameters.push(
    { ...submit.parameters[1], name: 'Filter' },
    { ...submit.parameters[1], name: 'id' },
    { ...submit.parameters[1], name: 'Idempotency-Key' },
  ),
);

const headerParameter = (name: string, required: boolean) => ({ in: 'header', name, required, ...header() });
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
test('the forwarded headers are exactly the reviewed ones', () => {
  assert.deepEqual([...forwardedHeaders].sort(), expectedHeaders.sort());
});
test('a required header is accepted in any case when it is forwarded', () => {
  for (const name of [...expectedHeaders, 'If-Match', 'ACCEPT'])
    assert.doesNotThrow(() => index((_, submit) => (submit.parameters[2] = headerParameter(name, true))), name);
});
refuses(
  'a required header that is not forwarded',
  (_, submit) => submit.parameters.push(headerParameter('X-Shop', true)),
  /submit .*: required header X-Shop is not forwarded/,
);
accepts('an optional header that is not forwarded', (_, submit) =>
  submit.parameters.push(headerParameter('X-Shop', false)),
);

refuses(
  'answer headers that differ only in case',
  (_, submit) => (submit.responses[200].headers['x-request-ID'] = header()),
  /submit .*: 200 has a duplicate header/,
);
test('a header name that is no HTTP token is refused before the search for addresses', () => {
  for (const name of ['Location ', ' Location', 'X Count', 'X-Count:']) {
    const reason = `submit POST /api/v1/items/{id}: unsupported header name "${name}"`;
    const names = (edit: Edit) =>
      assert.throws(
        () => index(edit),
        (error: Error) => error.message.includes(reason),
      );
    names((_, submit) => (submit.responses[200].headers[name] = header()));
    names((_, submit) => submit.parameters.push(headerParameter(name, false)));
  }
});
test('request and answer header names follow the HTTP token alphabet', () => {
  const punctuation = "!#$%&'*+-.^_`|~";
  for (const character of [...Array.from({ length: 128 }, (_, code) => String.fromCharCode(code)), 'é']) {
    const allowed = /[0-9A-Za-z]/.test(character) || punctuation.includes(character);
    const name = allowed ? character : `X${character}`;
    const edits: Edit[] = [
      (_, submit) => (submit.responses[200].headers[name] = header()),
      (_, submit) => submit.parameters.push(headerParameter(name, false)),
    ];
    for (const edit of edits) {
      const context = JSON.stringify(name);
      if (allowed) assert.doesNotThrow(() => index(edit), context);
      else {
        const reason = `submit POST /api/v1/items/{id}: unsupported header name "${name}"`;
        assert.throws(
          () => index(edit),
          (error: Error) => error.message.includes(reason),
          context,
        );
      }
    }
  }
});
accepts('a query name with characters no header name may hold', (_, submit) =>
  submit.parameters.push({ ...submit.parameters[1], name: 'filter[a b]' }),
);
for (const status of ['204', '205', '304'])
  refuses(
    `content with status ${status}`,
    (_, submit) => (submit.responses[status] = answer()),
    new RegExp(`submit .*: ${status} cannot carry content`),
  );
accepts('content with other statuses', (_, submit) => {
  for (const status of ['200', '201', '206', '305', '404']) submit.responses[status] = answer();
});

test('all broken rules of a document are named at once', () => {
  const edit: Edit = (doc, submit) => {
    delete submit.security;
    submit.responses[304] = answer();
    add('/api/v2')(doc, submit);
  };
  assert.throws(
    () => index(edit),
    /ambiguous version prefix[\s\S]*401 without security[\s\S]*304 cannot carry content/,
  );
});

test('rules on headers, parameters and content are reported for other paths', () => {
  const { unclassified, routes } = index((doc) => {
    const { get } = doc.paths['/status'];
    get.parameters = [headerParameter('Idempotency-Key', true), headerParameter('idempotency-key', true)];
    get.responses[200].headers = { 'X-Count': header(), 'x-count': header(), 'Location ': header() };
    get.responses[304] = answer();
    doc.paths['/unnamed'] = { get: { ...get, responses: { 304: answer() }, parameters: [], operationId: undefined } };
  });
  assert.deepEqual(unclassified, [
    'GET /unnamed: 304 cannot carry content',
    'status GET /status: 200 has a duplicate header',
    'status GET /status: 304 cannot carry content',
    'status GET /status: duplicate header parameter idempotency-key',
    'status GET /status: unsupported header name "Location "',
  ]);
  assert.equal(routes.length, 1);
});

test('the other rules on operations leave other paths alone', () => {
  const edit = (doc: Tree) =>
    Object.assign(doc.paths['/status'].get, {
      operationId: 'submit',
      parameters: [pathParameter('none')],
      responses: { ...doc.paths['/status'].get.responses, 304: answer(), 401: problem() },
    });
  assert.deepEqual(
    index(edit).routes.map(({ path }) => path),
    ['/api/v1/items/{id}'],
  );
});

// Addresses

for (const name of [
  ...['url', 'uri', 'link', 'href', 'urls', 'uris', 'links', 'hrefs', 'URL', 'URLs', 'Link'],
  ...['cover_url', 'next_uri', 'magic_link', 'image_href', 'image_urls', 'cover-url', 'x.url', 'cover_2_url'],
  'cover_url_',
  'cover_url ',
  'cover_url_- ',
  ...['nextUrl', 'requestUri', 'shareLink', 'imageUrls', 'nextURL', 'nextURLs', 'image2Url', 'HTMLUrl', 'APIUri'],
])
  test(`the name ${name} says that a field holds an address`, () => assert.equal(namesAddress(name), true));
for (const name of ['curl', 'uric', 'linked', 'link_id', 'urlId', 'url_template', 'blink', 'hrefs_count', 'source', ''])
  test(`the name "${name}" does not say that a field holds an address`, () => assert.equal(namesAddress(name), false));

const property =
  (name: string, schema: Tree): Edit =>
  (doc) =>
    void (doc.components.schemas.Result.properties[name] = schema);
const unclassified = /Unclassified address fields in responses[\s\S]*^submit 200: Result\.(?:nextUrl|cover)$/m;

refuses('an unclassified address by its name', property('nextUrl', { type: 'string' }), unclassified);
refuses('an unclassified address by its format', property('cover', { type: 'string', format: 'uri' }), unclassified);
for (const description of ['The URL to upload to.', 'Absolute urls', 'A list of\nURLs', 'url'])
  refuses(
    `an unclassified address by its description "${description.replace('\n', ' ')}"`,
    property('cover', { type: 'string', description }),
    unclassified,
  );
refuses(
  'an unclassified address described beside a reference',
  property('cover', { ...ref('Problem'), description: 'The URL' }),
  unclassified,
);
accepts(
  'descriptions that only contain the letters',
  property('cover', { type: 'string', description: 'Curl, URLish' }),
);

test('the refusal explains both classification lists', () => {
  assert.throws(
    () => index(property('nextUrl', { type: 'string' })),
    /scripts\/lib\/addresses\.ts use pages for page destinations and nonPages for other addresses/,
  );
});

test('an address behind any kind of nesting belongs to the field that holds it', () => {
  const address = { type: 'string', format: 'uri' };
  for (const [kind, schema] of Object.entries<Tree>({
    'reference chain': ref('Outer'),
    items: { type: 'array', items: address },
    'nested items': { type: 'array', items: { type: 'array', items: address } },
    'map values': { type: 'object', additionalProperties: { type: 'array', items: address } },
    'first branch': { oneOf: [address, { type: 'null' }] },
    'later branch': { oneOf: [{ type: 'null' }, address] },
    conjunction: { allOf: [{ type: 'string' }, address] },
  })) {
    const edit: Edit = (doc) => {
      doc.components.schemas.Outer = { allOf: [ref('Inner')] };
      doc.components.schemas.Inner = address;
      doc.components.schemas.Result.properties.cover = schema;
    };
    assert.throws(() => index(edit), /^submit 200: Result\.cover$/m, kind);
  }
});

test('a nested object names its fields after the path that leads to them', () => {
  const url = { type: 'object', properties: { url: { type: 'string' } } };
  for (const [schema, field] of [
    [url, 'Result.a.url'],
    [{ type: 'array', items: url }, 'Result.a[].url'],
    [{ type: 'object', additionalProperties: { type: 'array', items: url } }, 'Result.a[][].url'],
    [{ oneOf: [url, { type: 'null' }] }, 'Result.a.url'],
    [ref('Notice'), 'Notice.url'],
  ] as [Tree, string][]) {
    const edit: Edit = (doc, submit) => {
      doc.components.schemas.Notice = url;
      property('a', schema)(doc, submit);
    };
    assert.throws(
      () => index(edit),
      (error: Error) => error.message.split('\n').includes(`submit 200: ${field}`),
      field,
    );
  }
});

test('a page field marks every operation that reaches it, and only that field', () => {
  const page: Edit = (doc) => {
    doc.components.schemas.Announcement = { type: 'object', properties: { link: { type: 'string' } } };
    doc.components.schemas.Result.properties.news = { type: 'array', items: ref('Announcement') };
  };
  assert.equal(submitted(page).page, true);
  assert.equal(submitted(() => {}).page, false);
  assert.throws(() => index(property('link', { type: 'string' })), /^submit 200: Result\.link$/m);
});

test('a classified address that is no page destination passes without marking the operation', () => {
  const edit: Edit = (doc) => {
    doc.components.schemas.Problem.properties.type = { type: 'string', format: 'uri' };
  };
  assert.equal(submitted(edit).page, false);
});

test('a page field in an input does not mark the operation', () => {
  const edit: Edit = (doc) => {
    doc.components.schemas.Announcement = { type: 'object', properties: { link: { type: 'string' } } };
    doc.components.schemas.Payload.properties.news = ref('Announcement');
  };
  assert.equal(submitted(edit).page, false);
});

test('a header tells an address by its name, its description or that of its schema', () => {
  const schema = readModel(fixture()).model.operations[0]!.answers![0]![1].headers![0]![1].schema;
  const plain = { description: 'Text', schema };
  for (const name of ['Location', 'content-location', 'Link', 'X-Next-Url', 'X-Target-URI'])
    assert.equal(headerNamesAddress(name, plain), true, name);
  for (const name of ['X-Request-Id', 'X-Location', 'Location-Id', 'Allocation'])
    assert.equal(headerNamesAddress(name, plain), false, name);
  assert.equal(headerNamesAddress('X-Next', { ...plain, description: 'The URL' }), true);
  assert.equal(headerNamesAddress('X-Next', { ...plain, schema: { ...schema!, description: 'The URL' } }), true);
  assert.equal(headerNamesAddress('X-Next', { description: null, schema: null }), false);
});

test('a classification cannot stand in for the ban on address headers', () => {
  const edit: Edit = (_, submit) => (submit.responses[200].headers['Order.payment_url'] = header());
  assert.throws(() => index(edit), /submit 200 header Order\.payment_url: the index cannot rewrite an address/);
});

const eligible: Record<string, Edit> = {
  member: () => {},
  public: (_, submit) => {
    delete submit.security;
    delete submit.responses[401];
  },
};
const ineligible: Record<string, Edit> = {
  backend: (_, submit) => (submit.security = backend),
  push,
  outside: (doc) => {
    doc.paths['/other/{id}'] = doc.paths['/api/v1/items/{id}'];
    delete doc.paths['/api/v1/items/{id}'];
  },
};
const located: Edit = (doc, submit) => {
  doc.components.schemas.Result.properties.nextUrl = { type: 'string' };
  submit.responses[200].headers.Location = header();
};
for (const [scope, edit] of Object.entries({ ...eligible, ...ineligible }))
  test(`unclassified addresses in answers of a ${scope} operation ${scope in eligible ? 'refuse the document' : 'are reported'}`, () => {
    const both: Edit = (doc, submit) => {
      edit(doc, submit);
      located(doc, submit);
      delete doc.paths['/status'];
    };
    const issues = [
      'submit 200 header Location: the index cannot rewrite an address in a header',
      'submit 200: Result.nextUrl',
    ];
    if (scope in eligible)
      assert.throws(
        () => index(both),
        (error: Error) => {
          assert.deepEqual(error.message.split('\n').slice(1), issues);
          return true;
        },
      );
    else assert.deepEqual(index(both).unclassified, issues);
  });

test('addresses in parameters, inputs and events are reported', () => {
  const { unclassified, routes } = index((doc, submit) => {
    submit.parameters.push({ in: 'query', name: 'targetUri', required: false, schema: { type: 'string' } });
    submit.parameters.push({
      in: 'query',
      name: 'target',
      required: false,
      schema: { type: 'string', description: 'The URL' },
    });
    doc.components.schemas.Payload.properties.nextUrl = { type: 'string' };
    doc.components.schemas.Notice.properties.eventUrl = { type: 'string' };
  });
  assert.deepEqual(unclassified, [
    'onChanged input: Notice.eventUrl',
    'submit input: Payload.nextUrl',
    'submit query: target',
    'submit query: targetUri',
  ]);
  assert.equal(routes[0]?.page, false);
});

test('an outside operation without an id is reported under its method and path', () => {
  const { unclassified } = index((doc) => {
    delete doc.paths['/status'].get.operationId;
    doc.paths['/status'].get.responses[200].content['application/json'].schema = ref('Notice');
    doc.components.schemas.Notice.properties.eventUrl = { type: 'string' };
  });
  assert.ok(unclassified.includes('GET /status 200: Notice.eventUrl'));
});

test('a classification counts as used wherever the document declares the field', () => {
  const all = index(() => {}).unused;
  assert.ok(all.includes('Order.payment_url') && all.includes('CheckoutSession.cancel_url'));
  for (const name of ['Result', 'Payload', 'Notice']) {
    const edit: Edit = (doc) => {
      doc.components.schemas.Order = { type: 'object', properties: { payment_url: { type: 'string' } } };
      doc.components.schemas[name].properties.order = ref('Order');
    };
    assert.deepEqual(
      all.filter((field) => !index(edit).unused.includes(field)),
      ['Order.payment_url'],
      name,
    );
  }
});

test('the classification lists hold exactly the reviewed addresses', () => {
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
    'OfrepEventStream.endpoint.requestUri',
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
  assert.deepEqual([...classifications()].sort(), [...pages, ...nonPages].sort());
  const { schema } = readModel(fixture()).model.operations[0]!.parameters![0]!;
  for (const field of [...pages, ...nonPages]) {
    const { page, unclassified } = inventory({ ...schema!, description: 'The URL' }, field, new Set());
    assert.deepEqual({ page, unclassified }, { page: pages.includes(field), unclassified: [] }, field);
  }
});

// The lists the client reads

test('the client lists name required idempotency keys and documented 304 answers on every path', () => {
  const lists = (edit: Edit) => registries(readModel(edited(edit)).model);
  assert.deepEqual(
    lists(() => {}),
    { keyed: ['POST /api/v1/items/{id}'], notModified: ['POST /api/v1/items/{id}'] },
  );
  const edit: Edit = (doc, submit) => {
    submit.parameters[2].required = false;
    delete submit.responses[304];
    add('/api/v1/a', { parameters: [headerParameter('idempotency-key', true)] }, 'put')(doc, submit);
    add('/api/v1/b', { parameters: [headerParameter('If-Match', true)] })(doc, submit);
    add('/api/v1/d', { parameters: [headerParameter('Idempotency-Key', true)] }, 'delete')(doc, submit);
    add('/api/v1/c', {
      parameters: [{ in: 'query', name: 'Idempotency-Key', required: true, schema: { type: 'string' } }],
    })(doc, submit);
    Object.assign(doc.paths['/status'].get, {
      parameters: [headerParameter('Idempotency-Key', true)],
      responses: { ...doc.paths['/status'].get.responses, 304: empty() },
    });
  };
  assert.deepEqual(lists(edit), {
    keyed: ['DELETE /api/v1/d', 'GET /status', 'PUT /api/v1/a'],
    notModified: ['GET /status'],
  });
});

// The whole generation

const generate = (edit: Edit) => {
  const doc = pinned();
  edit(doc, undefined);
  return generatedFiles(JSON.stringify(doc));
};

test('generation refuses a classification that the document no longer uses', async () => {
  const edit: Edit = (doc) => delete doc.components.schemas.PortalSession.properties.return_url;
  await assert.rejects(generate(edit), /Unused address classifications.*addresses\.ts:\nPortalSession\.return_url$/);
});

test('generation refuses an unsupported versioned shape and a broken rule', async () => {
  await assert.rejects(
    generate((doc) => (doc.paths['/api/v1/me'].get['x-unknown'] = true)),
    /Unsupported API document\. [^\n]*\ngetMe: unsupported x-unknown$/,
  );
  await assert.rejects(
    generate((doc) => delete doc.paths['/api/v1/me'].get.security),
    /Refusing the API document\. [^\n]*scripts\/lib\/rules\.ts:\ngetMe GET \/api\/v1\/me: declares 401 without security$/,
  );
});

test('generation names the reported entries when the client types cannot be made', async () => {
  await assert.rejects(
    generate((doc) => (doc.paths['/other'] = { get: null })),
    (error: Error) => {
      assert.match(error.message, /Cannot generate client types[\s\S]*\/other get: expected Operation, found null/);
      assert.ok(error.cause);
      return true;
    },
  );
});

// A second reading of the document would need its own checks, so the derivation sees the model only.
for (const name of ['routes', 'addresses', 'rules'])
  test(`${name}.ts derives from the model alone`, () => {
    const file = new URL(`../scripts/lib/${name}.ts`, import.meta.url);
    const source = ts.createSourceFile(name, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node)) {
        const from = (node.moduleSpecifier as ts.StringLiteral).text;
        const own = ['./routes.ts', './addresses.ts', './rules.ts'].includes(from);
        const types = node.importClause?.isTypeOnly && ['./reader.ts', './grammar.ts'].includes(from);
        if (!own && !types) found.push(node.getText());
      }
      const banned =
        node.kind === ts.SyntaxKind.AnyKeyword ||
        node.kind === ts.SyntaxKind.UnknownKeyword ||
        (node.kind === ts.SyntaxKind.ImportKeyword && !ts.isImportDeclaration(node.parent)) ||
        ts.isImportTypeNode(node) ||
        ts.isAsExpression(node) ||
        ts.isTypeAssertionExpression(node) ||
        ts.isNonNullExpression(node) ||
        (ts.isIdentifier(node) && ['JSON', 'process', 'globalThis', 'require'].includes(node.text));
      if (banned) found.push(node.parent.getText());
      ts.forEachChild(node, visit);
    };
    visit(source);
    assert.deepEqual(found, []);
  });
