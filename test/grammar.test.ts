import assert from 'node:assert/strict';
import { test } from 'node:test';
import { core, event, inert, other, type Form, type Row } from '../scripts/lib/grammar.ts';
import { label, primitives, readModel } from '../scripts/lib/reader.ts';
import { answer, empty, fixture, header, operation, pinned, problem, ref, type Tree } from './support/document.ts';

let pin: ReturnType<typeof readModel> | undefined;
const read = () => (pin ??= readModel(pinned()));

// Names every form of a table the way the reader records the forms it meets.
function declared(scope: string, table: Record<string, Row>): string[] {
  const names = (name: string, form: Form): string[] => {
    const own = `${name} ${label(form)}`;
    if ('list' in form) return [own, ...form.list.flatMap((inner) => names(`${name} list`, inner))];
    if ('map' in form) return [own, ...form.map.flatMap((inner) => names(`${name} map`, inner))];
    if (!('closed' in form)) return [own];
    const at = form.scoped === 'event' ? name.replace('core', 'event') : name;
    return [own, ...Object.entries(form.closed).flatMap(([key, inner]) => names(`${at} ${key}`, inner))];
  };
  return Object.entries(table).flatMap(([kind, row]) =>
    Object.entries(row).flatMap(([key, { forms }]) =>
      Object.hasOwn({ ...core, ...event }[kind as 'Input'] ?? {}, '$ref') && Object.hasOwn(inert, key)
        ? []
        : forms.flatMap((form) => names(`${scope} ${kind}.${key}`, form)),
    ),
  );
}

for (const [scope, table] of Object.entries({ core, event, other })) {
  test(`every form of the ${scope} rows occurs in the pinned document`, () => {
    const forms = declared(scope, table);
    const { occurred } = read();
    assert.ok(forms.length > 0);
    assert.deepEqual(
      forms.filter((name) => !occurred.has(name)),
      [],
    );
  });
}

test('the reader records no form of a versioned path that the core rows do not declare', () => {
  const forms = new Set(declared('core', core));
  assert.deepEqual(
    [...read().occurred].filter((name) => name.startsWith('core ') && !forms.has(name)),
    [],
  );
});

test('no field takes free text beside a fixed string or a reference, which would hide it from the walk', () => {
  const mixed = (forms: readonly Form[]): boolean =>
    (forms.some((form) => 'primitive' in form && form.primitive === 'text') &&
      forms.some((form) => 'pointer' in form || ('is' in form && typeof form.is === 'string'))) ||
    forms.some((form) => ('list' in form && mixed(form.list)) || ('map' in form && mixed(form.map)));
  const found = [core, event].flatMap((table) =>
    Object.entries<Row>(table).flatMap(([kind, row]) =>
      Object.entries(row)
        .filter(([key, { forms }]) => mixed([...forms, ...(other[kind]?.[key]?.forms ?? [])]))
        .map(([key]) => `${kind}.${key}`),
    ),
  );
  assert.deepEqual(found, []);
});

test('the pinned document is read without a report', () => {
  assert.deepEqual(read().reports, []);
});

test('every field names its fact or the reason it is left out', () => {
  for (const row of [inert, ...[core, event, other].flatMap((table) => Object.values<Row>(table))])
    for (const [key, field] of Object.entries<Row[string]>(row)) {
      const use = 'fact' in field ? field.fact : field.irrelevant;
      assert.ok(use.length > 1, key);
      assert.ok('fact' in field || use.includes(' '), key);
    }
});

for (const [name, good, bad] of [
  ['text', ['a', ' a '], ['', ' ', '\n', 1, null, true, undefined, ['a']]],
  ['integer', [0, -1, 1, 2 ** 53 - 1], [0.5, 2 ** 53, Infinity, NaN, '1', null, true]],
  ['fraction', [0.001, 0.5, 0.999], [0, 1, -0.5, 1.5, NaN, Infinity, '0.5', null]],
  ['status', ['100', '299', '305', '599'], ['099', '600', '20', '2000', '2A0', '20A', '2XX', 'default', '', 200]],
] as const) {
  test(`the primitive ${name} at its bounds`, () => {
    for (const value of good) assert.equal(primitives[name](value), true, String(value));
    for (const value of bad) assert.equal(primitives[name](value), false, String(value));
  });
}

type Edit = (doc: Tree, submit: Tree) => void;
function edited(edit: Edit): Tree {
  const doc = fixture();
  edit(doc, doc.paths['/api/v1/items/{id}'].post);
  return doc;
}
const refuses = (name: string, edit: Edit, reason: RegExp) =>
  test(`refuses ${name}`, () => assert.throws(() => readModel(edited(edit)), reason));
const property =
  (schema: Tree, name = 'Result'): Edit =>
  (doc) =>
    void (doc.components.schemas[name].properties.name = schema);

test('the fixture is read without a report', () => {
  assert.deepEqual(readModel(fixture()).reports, []);
});

test('the model holds every fact of the document and nothing else', () => {
  const doc = edited((doc, submit) => {
    submit['x-aio-requires'] = 'messaging';
    submit.security.push({ backendClient: ['items:read'] });
    submit.responses[401].headers.Plain = header();
    Object.assign(doc.components.schemas.Payload.properties, {
      name: { type: 'string', format: 'date-time', 'x-aio-sensitive': true, description: 'Text' },
      list: { type: 'array', items: { type: 'integer' }, maxItems: 2 },
      free: { type: 'object', additionalProperties: true },
    });
    Object.assign(doc.components.schemas.Result.properties, {
      other: ref('Problem'),
      either: { oneOf: [{ type: 'null' }, { type: 'object', additionalProperties: { type: 'string' } }] },
    });
  });
  const none = {
    description: null,
    target: null,
    format: null,
    sensitive: null,
    properties: null,
    items: null,
    values: null,
    allOf: null,
    oneOf: null,
  };
  const named = { ...none, properties: [['name', none]] };
  const problemNode = { ...none, properties: [['type', none]] };
  const id = ['X-Request-Id', { description: 'Text', schema: none }];
  const result = {
    ...none,
    properties: [
      ['name', none],
      ['other', { ...none, target: { component: 'Problem', schema: problemNode } }],
      ['either', { ...none, oneOf: [none, { ...none, values: none }] }],
    ],
  };
  const payload = {
    ...none,
    properties: [
      ['name', { ...none, description: 'Text', format: 'date-time', sensitive: true }],
      ['list', { ...none, items: none }],
      ['free', { ...none, values: true }],
    ],
  };
  const json = (component: string, schema: unknown) => [
    ['application/json', { schema: { ...none, target: { component, schema } } }],
  ];
  const refusal = { ...none, allOf: [{ ...none, target: { component: 'Problem', schema: problemNode } }, problemNode] };
  assert.deepEqual(readModel(doc).model, {
    paths: ['/api/v1/items/{id}', '/status'],
    operations: [
      {
        scope: 'core',
        method: 'POST',
        path: '/api/v1/items/{id}',
        id: 'submit',
        security: [{ member: [] }, { backend: ['items:read'] }],
        requires: 'messaging',
        parameters: [
          { in: 'path', name: 'id', schema: { ...none, format: 'uuid' } },
          { in: 'query', name: 'filter', schema: none },
          { in: 'header', name: 'Idempotency-Key', required: true, schema: none },
        ],
        body: { content: json('Payload', payload) },
        answers: [
          ['200', { headers: [id], content: json('Result', result) }],
          ['304', { headers: [id], content: null }],
          [
            '401',
            {
              headers: [id, ['Plain', { description: 'Text', schema: none }]],
              content: [['application/problem+json', { schema: refusal }]],
            },
          ],
        ],
      },
      {
        scope: 'other',
        method: 'GET',
        path: '/status',
        id: 'status',
        security: null,
        requires: null,
        parameters: null,
        body: null,
        answers: [['200', { headers: null, content: json('Result', result) }]],
      },
    ],
    events: [{ id: 'onChanged', body: { content: json('Notice', named) } }],
  });
});

test('an edit of the document after reading cannot reach the model', () => {
  const doc = fixture();
  const { model } = readModel(doc);
  const before = structuredClone(model);
  const wipe = (node: Tree): void => {
    for (const key of Object.keys(node)) {
      if (typeof node[key] === 'object' && node[key]) wipe(node[key]);
      if (Array.isArray(node)) node.push('late');
      delete node[key];
    }
  };
  wipe(doc);
  assert.deepEqual(model, before);
});

// Replacing or extending any node of a versioned path has to be noticed, whatever row reads it.
test('no node of a versioned document can change its kind or gain a key in silence', () => {
  const doc = fixture();
  delete doc.paths['/status'];
  let probes = 0;
  const visit = (node: Tree, place: string): void => {
    for (const [key, value] of Object.entries<Tree>(node)) {
      node[key] = { 'x-unknown': 0.5 };
      assert.throws(() => readModel(doc), /Unsupported API document/, `${place} ${key}`);
      node[key] = value;
      probes++;
      if (typeof value === 'object' && value) visit(value, `${place} ${key}`);
    }
    if (Array.isArray(node)) return;
    node['x-unknown'] = 0.5;
    assert.throws(() => readModel(doc), /Unsupported API document/, `${place} x-unknown`);
    delete node['x-unknown'];
  };
  for (const key of ['info', 'servers', 'tags', 'x-aio-client']) visit(doc[key], key);
  visit(doc.paths['/api/v1/items/{id}'], 'path');
  visit(doc.components.securitySchemes, 'securitySchemes');
  for (const name of ['Payload', 'Result', 'Problem']) visit(doc.components.schemas[name], name);
  visit(doc.components.headers.Id, 'header');
  assert.ok(probes > 100, String(probes));
});

// A value the reader takes as free text, or a flag it passes on, may change. Any other has a fixed set of values.
test('only free values of a document can change into another value of their kind', () => {
  const doc = edited((doc, submit) => {
    doc.components.securitySchemes.backendClient.flows.clientCredentials.scopes = { scope: 'Text' };
    submit.description = 'Text';
    submit.security.push({ backendClient: ['items:read'] });
    submit['x-aio-requires'] = 'messaging';
    submit.responses[401].content['application/problem+json'].schema.allOf[1].properties.type = { type: 'string' };
    Object.assign(submit, {
      'x-aio-cursor': {
        kind: 'page',
        request: 'cursor',
        response: 'next',
        end: 'null',
        restart: { status: 410, type: 'gone' },
      },
      'x-aio-conditional': { validator: 'etag', request_header: 'If-None-Match', cache: 'private' },
      'x-aio-idempotency': { header: 'Key', replayed_header: 'Replayed', retention_hours: 24, max_length: 9 },
    });
    Object.assign(doc.components.schemas.Result.properties, {
      name: { type: 'string', format: 'date-time', 'x-aio-sensitive': true },
      free: { type: 'object', additionalProperties: true },
      map: { type: 'object', additionalProperties: { type: 'string' } },
      without: { not: { required: ['a'] } },
    });
    doc.components.schemas.Payload.properties.name = { type: 'string', format: 'uuid', 'x-aio-sensitive': true };
  });
  assert.deepEqual(readModel(doc).reports, []);
  const free = new Set<string>();
  const visit = (node: Tree, name: string): void => {
    for (const [key, value] of Object.entries<Tree>(node)) {
      const own = Array.isArray(node) ? name : `${name.split(' ').at(-1)} ${key}`;
      if (typeof value === 'object') {
        visit(value, own);
        continue;
      }
      node[key] = typeof value === 'string' ? 'other' : typeof value === 'number' ? value / 2 + 0.25 : !value;
      try {
        if (!readModel(doc).reports.length) free.add(own);
      } catch {
        // Refused, so the value is one of a fixed set.
      }
      node[key] = value;
    }
  };
  visit(doc, '');
  assert.deepEqual([...free].sort(), [
    ...['200 description', '2XX description', '304 description', '401 description', '410 description'],
    ...['EventId description', 'EventId name', 'Id description'],
    ...['access_token_renewal from_fraction', 'access_token_renewal to_fraction'],
    ...['backendClient description', 'clientCredentials tokenUrl', 'formEntryBearer description'],
    ...['get operationId', 'get summary', 'get tags', 'info description', 'info title', 'info version'],
    ...['not required', 'parameters description', 'parameters name', 'parameters required'],
    ...['post description', 'post operationId', 'post summary', 'post tags', 'problem_types 429'],
    ...['restart type', 'scopes scope', 'security backendClient', 'tags name'],
    ...['x-aio-conditional cache', 'x-aio-conditional request_header', 'x-aio-conditional validator'],
    ...['x-aio-cursor end', 'x-aio-cursor request', 'x-aio-cursor response'],
    ...['x-aio-idempotency header', 'x-aio-idempotency replayed_header', 'x-aio-retry same_key'],
  ]);
});

const kinds: Record<string, Tree> = {
  text: 'a',
  blank: ' ',
  integer: 1,
  fraction: 0.5,
  null: null,
  true: true,
  false: false,
  'empty list': [],
  'empty map': {},
  map: { a: 'b' },
};
const lists = Object.entries(kinds).map(([name, value]) => [`list of ${name}`, [value]]);
const values: Record<string, Tree> = { ...kinds, ...Object.fromEntries(lists), 'nested list': [['a']] };
const flexible = ['text', 'integer', 'true', 'false'];
const kindsOf: Record<string, string[]> = {
  description: ['text'],
  required: ['list of text'],
  enum: ['list of text', 'list of null'],
  const: flexible,
  default: flexible,
  pattern: ['text'],
};
const parameterValue =
  (location: string) =>
  (schema: Tree): Edit =>
  (_, submit) =>
    Object.assign(submit.parameters.find((entry: Tree) => entry.in === location).schema, schema);
const bounds = ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems'];
const roles: Record<string, (schema: Tree) => Edit> = {
  path: parameterValue('path'),
  query: parameterValue('query'),
  'request header': parameterValue('header'),
  'answer header': (schema) => (doc) => Object.assign(doc.components.headers.Id.schema, schema),
  input: (schema) => (doc) => Object.assign(doc.components.schemas.Payload.properties.name, schema),
  answer: (schema) => (doc) => Object.assign(doc.components.schemas.Result.properties.name, schema),
  'map value': (schema) => (doc) =>
    Object.assign(doc.components.schemas.Result.properties, {
      map: { type: 'object', additionalProperties: { type: 'string', ...schema } },
    }),
};
for (const key of ['description', 'required', 'enum', 'const', 'default', 'pattern', ...bounds])
  test(`${key} constrains any schema and is checked for its kind`, () => {
    for (const [role, edit] of Object.entries(roles))
      for (const [kind, value] of Object.entries(values)) {
        const read = () => readModel(edited(edit({ [key]: value })));
        if ((kindsOf[key] ?? ['integer']).includes(kind)) assert.doesNotThrow(read, `${role} ${kind}`);
        else assert.throws(read, new RegExp(`${key}[^:]*: expected`), `${role} ${kind}`);
      }
  });

test('no other field may stand on any schema', () => {
  assert.deepEqual(Object.keys(inert), ['description', 'required', 'enum', 'const', 'default', 'pattern', ...bounds]);
});

for (const [name, edit] of Object.entries<Edit>({
  'another success status': (_, submit) => (submit.responses[206] = answer()),
  'an optional answer property': (doc) => (doc.components.schemas.Result.properties.note = { type: 'string' }),
  'a new answer header': (_, submit) => (submit.responses[200].headers['X-Count'] = header()),
  'an optional query parameter': (_, submit) =>
    submit.parameters.push({ in: 'query', name: 'sort', required: false, schema: { type: 'string' } }),
  'a described object in an answer': property({
    type: 'object',
    description: 'Text',
    properties: { a: { type: 'string' } },
  }),
  'a described enum in an input': property({ type: 'string', enum: ['a'], description: 'Text' }, 'Payload'),
  'a nullable enum with a description': property({ type: ['string', 'null'], enum: ['a', null], description: 'Text' }),
  'a nullable date in an input': property({ type: ['string', 'null'], format: 'date-time' }, 'Payload'),
  'a list without bounds in an input': property({ type: 'array', items: { type: 'string' } }, 'Payload'),
  'a bounded string in an answer': property({ type: 'string', maxLength: 9 }),
  'a nullable address in an answer': property({ type: ['null', 'string'], format: 'uri' }),
  'an integer with a minimum in an answer': property({ type: 'integer', minimum: 1 }),
  'a query integer with a default': (_, submit) =>
    submit.parameters.push({ in: 'query', name: 'n', required: false, schema: { type: 'integer', default: 5 } }),
}))
  test(`accepts ${name}`, () => assert.deepEqual(readModel(edited(edit)).reports, []));

refuses('a type list without names', property({ type: [] }), /type: expected/);
refuses('an internal mixture spelling', property({ type: 'mixed boolean' }), /name type: expected/);
refuses('a nested type list', property({ type: [['boolean'], 'string'] }), /name type: expected/);
refuses('a repeated name in a type list', property({ type: ['string', 'string'] }), /name type: duplicate entry/);
refuses('a repeated null in a type list', property({ type: ['null', 'null'] }), /name type: duplicate entry/);
refuses(
  'a mixture in an input',
  property({ type: ['string', 'boolean'] }, 'Payload'),
  /expected .*found "mixed string"/,
);
refuses('a list in a mixture', property({ type: ['array', 'string'] }), /found "mixed array"/);
refuses('an array without items', property({ type: 'array' }), /Result properties name: array without items/);
refuses('a nullable array without items', property({ type: ['array', 'null'] }), /array without items/);
refuses('an empty schema', property({}), /name: expected Output, found an object with no keys/);
refuses(
  'an unknown schema keyword',
  property({ type: 'string', contentSchema: {} }),
  /name: unsupported contentSchema/,
);
refuses('an unknown format', property({ type: 'string', format: 'uri-reference' }), /name format: expected .*uri/);
refuses('a false sensitivity flag', property({ type: 'string', 'x-aio-sensitive': false }), /sensitive: expected/);
refuses('a boolean property schema', property(true), /name: expected Output, found true/);
refuses('a named exclusion', property({ not: { required: ['a'], properties: {} } }), /not: unsupported properties/);
refuses('a repeated entry', property({ enum: ['a', 'b', 'a'] }), /enum: duplicate entry/);
refuses('repeated tags', (_, submit) => submit.tags.push('items'), /submit tags: duplicate entry/);
refuses(
  'a blank property name',
  (doc) => (doc.components.schemas.Result.properties[' '] = {}),
  /expected text as a key/,
);
refuses('an unresolved reference', property(ref('Absent')), /cannot resolve #\/components\/schemas\/Absent/);
refuses('an inherited component name', property(ref('constructor')), /cannot resolve/);
refuses('an external reference', property({ $ref: 'other.yaml#/Image' }), /cannot resolve other.yaml/);
refuses('a reference to another section', property(ref('Id', 'headers')), /cannot resolve/);
refuses(
  'a reference to another section even when matching and fallback schema names exist',
  (doc, submit) => {
    for (const name of ['', 'undefined', 'Id']) doc.components.schemas[name] = doc.components.schemas.Result;
    submit.responses[200].content['application/json'].schema = ref('Id', 'headers');
  },
  /cannot resolve #\/components\/headers\/Id/,
);
refuses(
  'a percent-encoded component name even when the literal name exists',
  (doc, submit) => {
    doc.components.schemas['Checkout%53ession'] = doc.components.schemas.Result;
    submit.responses[200].content['application/json'].schema = ref('Checkout%53ession');
  },
  /cannot resolve #\/components\/schemas\/Checkout%53ession/,
);
refuses(
  'a pointer escape in a component name even when both names exist',
  (doc, submit) => {
    doc.components.schemas['A~1B'] = doc.components.schemas.Result;
    doc.components.schemas['A/B'] = doc.components.schemas.Result;
    submit.responses[200].content['application/json'].schema = ref('A~1B');
  },
  /cannot resolve #\/components\/schemas\/A~1B/,
);
refuses('a cyclic reference', property(ref('Result')), /cyclic reference/);
test('a schema with an unsupported operationId is identified by its component name', () => {
  const doc = pinned();
  doc.components.schemas.Member.operationId = 'later';
  assert.throws(() => readModel(doc), /Member: unsupported operationId/);
});
refuses(
  'a blank operationId at the path instead of the blank label',
  (_, submit) => (submit.operationId = ' '),
  /items\/\{id\} post operationId: expected some text/,
);
refuses(
  'a reference with an empty component name even when that name exists',
  (doc, submit) => {
    doc.components.schemas[''] = doc.components.schemas.Result;
    submit.responses[200].content['application/json'].schema = ref('');
  },
  /cannot resolve #\/components\/schemas\//,
);
refuses(
  'a type beside a reference',
  property({ ...ref('Problem'), type: 'object' }),
  /name: unsupported type beside \$ref/,
);
refuses(
  'a description beside a header reference',
  (_, submit) => (submit.responses[200].headers.More = { ...ref('Id', 'headers'), description: 'Text' }),
  /More: unsupported description beside \$ref/,
);
refuses(
  'an unresolved header reference',
  (_, submit) => (submit.responses[200].headers.More = ref('Absent', 'headers')),
  /More: cannot resolve/,
);
refuses(
  'a header reference given as a list',
  (_, submit) => (submit.responses[200].headers.More = { $ref: [ref('Id', 'headers').$ref] }),
  /More: cannot resolve/,
);
refuses(
  'an inline body',
  (_, submit) =>
    (submit.requestBody.content['application/json'].schema = { type: 'object', properties: { a: { type: 'string' } } }),
  /schema: expected Input \$ref, found/,
);
refuses(
  'a range of statuses in the retry advice',
  (_, submit) => (submit['x-aio-retry'].problem_types = { '4XX': ['slow'] }),
  /problem_types: expected status as a key, found "4XX"/,
);
refuses(
  'an unknown format in the query',
  (_, submit) => (submit.parameters[1].schema.format = 'time'),
  /schema format: expected absent or date-time, found "time"/,
);
refuses('an exclusion in an input', property({ not: { required: ['a'] } }, 'Payload'), /name: unsupported not/);
refuses('a list in an answer header', (doc) => (doc.components.headers.Id.schema.type = 'array'), /expected string/);
refuses('an address format in a header', (doc) => (doc.components.headers.Id.schema.format = 'uri'), /expected absent/);
refuses('a sensitive header', (doc) => (doc.components.headers.Id['x-aio-sensitive'] = true), /x-aio-sensitive/);
refuses('a cookie parameter', (_, submit) => (submit.parameters[1].in = 'cookie'), /expected Path in path or Query/);
refuses(
  'an optional path parameter',
  (_, submit) => (submit.parameters[0].required = false),
  /required: expected true/,
);
refuses('a parameter without required', (_, submit) => delete submit.parameters[1].required, /found undefined/);
refuses('an object in the query', (_, submit) => (submit.parameters[1].schema = { type: 'object' }), /expected string/);
refuses(
  'a reference in the query',
  (_, submit) => (submit.parameters[1].schema = ref('Result')),
  /\$ref: expected absent/,
);
refuses(
  'path parameters shared by methods',
  (doc) => (doc.paths['/api/v1/items/{id}'].parameters = []),
  /\{id\}: unsupported parameters/,
);
refuses('a head operation', (doc) => (doc.paths['/api/v1/items/{id}'].head = operation('probe')), /unsupported head/);
refuses('an empty path item', (doc) => (doc.paths['/api/v1/none'] = {}), /none: expected/);
refuses(
  'a missing operationId',
  (_, submit) => delete submit.operationId,
  /items\/\{id\} post operationId: expected some text/,
);
refuses('missing responses', (_, submit) => delete submit.responses, /submit responses: expected/);
refuses(
  'a range of statuses',
  (_, submit) => (submit.responses['2XX'] = empty()),
  /expected status as a key, found "2XX"/,
);
refuses(
  'another media type',
  (_, submit) => (submit.responses[200].content['text/html'] = { schema: {} }),
  /content: unsupported text\/html/,
);
refuses(
  'an inline success body with declared properties only',
  (_, submit) =>
    (submit.responses[200].content['application/json'].schema = {
      type: 'object',
      properties: { a: { type: 'string' } },
    }),
  /schema: expected Output \$ref or Output additionalProperties/,
);
refuses(
  'a problem without the common fields',
  (_, submit) => (submit.responses[401].content['application/problem+json'].schema = ref('Problem')),
  /expected Output allOf/,
);
refuses('an optional body', (_, submit) => (submit.requestBody.required = false), /required: expected true/);
refuses('an anonymous alternative', (_, submit) => submit.security.push({}), /security 1: expected Member/);
refuses('an empty security list', (_, submit) => (submit.security = []), /security: expected absent or list/);
refuses('member scopes', (_, submit) => (submit.security[0].bearerAuth = ['read']), /bearerAuth: expected empty list/);
refuses(
  'two schemes in one alternative',
  (_, submit) => (submit.security[0].backendClient = []),
  /security 0: unsupported backendClient/,
);
refuses(
  'a scheme of another path',
  (_, submit) => (submit.security = [{ OAuthMemberBearer: [] }]),
  /security 0: expected Member/,
);
refuses(
  'another member scheme',
  (doc) => (doc.components.securitySchemes.bearerAuth.type = 'apiKey'),
  /bearerAuth type/,
);
refuses('a second server', (doc) => doc.servers.push({ url: '/two' }), /servers 1 url: expected \//);
refuses('security of the whole document', (doc) => (doc.security = []), /Document: unsupported security/);
refuses('a document that is no object', (doc) => (doc.paths = null), /Document paths: expected/);

test('a missing document is refused', () => {
  assert.throws(() => readModel(null), /Document: expected Document, found null/);
});

test('an outside path is reported entry by entry and keeps its valid facts', () => {
  const doc = edited((doc) => {
    Object.assign(doc.paths['/status'].get, {
      parameters: [
        { in: 'cookie', name: 'a' },
        { in: 'header', name: 'b', description: 'Text', required: true },
      ],
      'x-unknown': 1,
    });
    doc.paths['/status'].head = operation('probe');
    doc.paths['/other'] = null;
  });
  const { model, reports } = readModel(doc);
  const messages = reports.join('\n');
  for (const part of [/status parameters 0: expected Path/, /parameters 1 schema/, /status: unsupported x-unknown/])
    assert.match(messages, part);
  assert.match(messages, /\/status: unsupported head/);
  assert.match(messages, /\/other: expected/);
  const status = model.operations.find(({ id }) => id === 'status');
  assert.deepEqual(status?.parameters, [{ in: 'header', name: 'b', required: true, schema: null }]);
  assert.equal(status?.answers?.length, 1);
  assert.deepEqual(model.paths, ['/api/v1/items/{id}', '/status', '/other']);
});

test('an outside path reads what it adds, and a versioned path does not', () => {
  const doc = fixture();
  doc.paths['/status'].get.security = [{}, { OAuthClientBasic: [] }];
  assert.deepEqual(readModel(doc).reports, []);
  doc.paths['/api/v1/status'] = { get: { ...operation('versioned'), security: [{ OAuthClientBasic: [] }] } };
  assert.throws(() => readModel(doc), /versioned security 0: expected Member bearerAuth or Backend backendClient,/);
});

test('a form outside the versioned paths declares its fields in place', () => {
  const doc = fixture();
  const body = (schema: Tree) => ({ required: true, content: { 'application/x-www-form-urlencoded': { schema } } });
  doc.paths['/status'].get.requestBody = body({ type: 'object', properties: { a: { type: 'string' } } });
  assert.deepEqual(readModel(doc).reports, []);
  doc.paths['/status'].get.requestBody = body(ref('Payload'));
  assert.match(readModel(doc).reports.join(), /schema: expected Input properties, found/);
});

test('an event may hold what an input or an answer may hold, and other shapes are reported', () => {
  const doc = fixture();
  const notice = doc.components.schemas.Notice.properties;
  notice.input = { type: 'object', additionalProperties: false };
  notice.output = { oneOf: [{ type: 'null' }, { type: 'object', additionalProperties: false }] };
  assert.deepEqual(readModel(doc).reports, []);
  doc.components.parameters.EventId.schema.maxLength = 9;
  assert.deepEqual(readModel(doc).reports, []);
  notice.name = { type: 'string', format: 'iri' };
  assert.match(
    readModel(doc).reports.join(),
    /Notice properties name format: expected .* \(first used by onChanged requestBody /,
  );
});

test('a component is checked once for every role that reaches it', () => {
  const doc = edited((_, submit) => (submit.requestBody.content['application/json'].schema = ref('Problem')));
  doc.components.schemas.Problem.properties.type = { type: ['string', 'boolean'] };
  delete doc.components.schemas.Payload;
  assert.throws(() => readModel(doc), /expected absent or string or integer or boolean or object or array, found/);
  doc.paths['/api/v1/items/{id}'].post.requestBody.content['application/json'].schema = ref('Result');
  assert.doesNotThrow(() => readModel(doc));
});

for (const [order, status, property, reason] of [
  [
    'a body and then an answer',
    '200',
    { type: 'object', additionalProperties: false },
    /additionalProperties: expected/,
  ],
  ['an answer and then a body', '', { type: ['string', 'boolean'] }, /type: expected .*found "mixed string"/],
] as const)
  test(`a component that is ${order} is refused for its second role`, () => {
    const doc = fixture();
    doc.components.schemas.Shared = { type: 'object', properties: { name: property } };
    const body = { required: true, content: { 'application/json': { schema: ref('Shared') } } };
    const { parameters } = doc.paths['/api/v1/items/{id}'].post;
    const only = status ? { parameters, requestBody: body } : { responses: { 200: answer('Shared'), 401: problem() } };
    doc.paths['/api/v1/first'] = { put: operation('first', only) };
    assert.deepEqual(readModel(doc).reports, [], 'the first role alone');
    const other = status ? { responses: { 200: answer('Shared'), 401: problem() } } : { requestBody: body };
    doc.paths['/api/v1/second'] = { put: operation('second', other) };
    assert.throws(() => readModel(doc), reason);
  });

test('a refusal inside a component names the operation that reaches it first, the place and the remedy', () => {
  const doc = edited((doc) => {
    doc.components.schemas.Result.properties.inner = ref('Notice');
    doc.components.schemas.Notice.properties.name.deprecated = true;
    doc.paths['/api/v1/later'] = { get: operation('later', { responses: { 200: answer(), 401: problem() } }) };
  });
  assert.throws(
    () => readModel(doc),
    (error: Error) => {
      const [title, ...lines] = error.message.split('\n');
      assert.match(title!, /^Unsupported API document\. .*scripts\/lib\/grammar\.ts/);
      const origin = 'first used by submit responses 200 content application/json schema $ref';
      assert.deepEqual(lines, [`Notice properties name: unsupported deprecated (${origin})`]);
      return true;
    },
  );
});

for (const section of ['schemas', 'headers', 'parameters'])
  test(`reports an entry of components ${section} without a reference`, () => {
    const doc = fixture();
    doc.components[section].Left = Object.values(doc.components[section])[0];
    assert.deepEqual(readModel(doc).reports, [`components ${section} Left: nothing refers to it`]);
  });

test('all problems of a document are named at once', () => {
  const doc = edited((_, submit) => {
    submit['x-one'] = 1;
    submit.responses[401] = problem({ 'x-two': 2 });
  });
  assert.throws(() => readModel(doc), /x-one[\s\S]*x-two/);
});
