import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { OpenAPI3 } from 'openapi-typescript';
import { parseSpec } from '../scripts/lib/parse.ts';
import { validateRoutes } from '../scripts/lib/route-shape.ts';
import { routeIndex } from '../scripts/lib/routes.ts';
import { SPEC_FILE } from '../scripts/lib/spec.ts';

type Node = Record<string, unknown>;
type Site = { kind: string; key: string; node: Node; path: string; parent: Node; slot: string };

// Discover sites independently of the checks, including a shared schema reached in different roles.
function examples(doc: OpenAPI3): Map<string, Site> {
  const sites = new Map<string, Site>();
  const visited = new Map<object, Set<string>>();
  function walk(kind: string, parent: Node, slot: string, path: string, role = kind, edge = ''): void {
    const value = parent[slot];
    if (!value || typeof value !== 'object') return;
    const node = value as Node;
    if (kind === 'parameter') role = `parameter:${node.in}`;
    const context = [role, edge, kind + (Object.hasOwn(node, '$ref') ? 'Ref' : '')].filter(Boolean).join('/');
    const seen = visited.get(node) ?? new Set<string>();
    if (seen.has(context)) return;
    seen.add(context);
    visited.set(node, seen);
    for (const [key, child] of Object.entries(node)) {
      const label = `${context}.${key}`;
      if (!sites.has(label)) sites.set(label, { kind, key, node, path, parent, slot });
      const children = (name: string, usage = name): void => {
        for (const field of Object.keys(child as Node)) walk(name, child as Node, field, path, usage, key);
      };
      if (key === '$ref') {
        const parts = String(child).slice(2).split('/');
        const name = parts.pop()!;
        const target = parts.reduce<unknown>((obj, segment) => (obj as Node)[segment], doc);
        walk(kind, target as Node, name, path, role, '$ref');
      } else if (kind === 'document') {
        if (key === 'servers') children('server');
        if (key === 'tags') children('tag');
        if (key === 'info' || key === 'components') walk(key, node, key, path);
      } else if (key === 'securitySchemes') {
        for (const name of Object.keys(child as Node)) walk('scheme', child as Node, name, path, name);
      } else if (key === 'flows' || key === 'clientCredentials' || key === 'restart') walk(key, node, key, path);
      else if (kind === 'components') continue;
      else if (key === 'parameters') children('parameter');
      else if (kind === 'path') walk('operation', node, key, path);
      else if (key === 'security') children('security');
      else if (key === 'requestBody') walk('body', node, key, path);
      else if (key === 'content') children('media', kind);
      else if (key === 'responses') children('response');
      else if (key === 'headers') children('header');
      else if (['schema', 'items', 'additionalProperties', 'not'].includes(key))
        walk('schema', node, key, path, role, key);
      else if (['properties', 'allOf', 'oneOf', 'anyOf'].includes(key)) children('schema', role);
      else if (kind === 'operation' && key.startsWith('x-')) walk(key, node, key, path);
    }
  }
  walk('document', { doc }, 'doc', '');
  for (const path of Object.keys(doc.paths!)) if (/^\/api\/v1(?:\/|$)/.test(path)) walk('path', doc.paths!, path, path);
  return sites;
}

const required: Record<string, string[]> = {
  document: ['openapi', 'info', 'servers', 'paths'],
  info: ['title', 'version'],
  server: ['url'],
  tag: ['name'],
  scheme: ['type', 'scheme', 'flows'],
  flows: ['clientCredentials'],
  clientCredentials: ['tokenUrl', 'scopes'],
  operation: ['operationId', 'responses'],
  parameter: ['name', 'in', 'schema'],
  body: ['content'],
  response: ['description'],
  media: ['schema'],
  header: ['schema'],
};

function mandatory({ kind, key, node }: Site): boolean {
  return (
    (key === '$ref' && !(kind === 'schema' && Object.hasOwn(node, 'description'))) ||
    kind.startsWith('x-') ||
    kind === 'restart' ||
    required[kind]?.includes(key) === true ||
    (kind === 'parameter' && node.in === 'path' && key === 'required') ||
    (kind === 'schema' && key === 'items' && [node.type].flat().includes('array'))
  );
}

const descriptions: Record<string, string> = {
  'document.tags': 'Documentation groups',
  'document.x-aio-client': 'Timing advice does not control routing',
  'document.webhooks': 'Events have no forwarding routes',
  'info.title': 'Display name',
  'info.version': 'Display version',
  'info.description': 'Display text',
  'scheme.description': 'Scheme documentation',
  'tag.name': 'Documentation grouping',
  'clientCredentials.tokenUrl': 'The index never issues tokens',
  'operation.tags': 'Documentation groups',
  'operation.summary': 'Display text',
  'operation.description': 'Operation documentation',
  'parameter.description': 'Parameter documentation',
  'response.description': 'Response documentation',
  'schema.required': 'Even an address name only in required asserts presence without declaring a field or a URI',
  'schema.enum': 'Allowed payload values',
  'schema.const': 'Fixed payload value',
  'schema.default': 'Payload default',
  'schema.pattern': 'Payload string constraint',
  'schema.minimum': 'Numeric payload lower bound',
  'schema.maximum': 'Numeric payload upper bound',
  'schema.minLength': 'Payload string lower bound',
  'schema.maxLength': 'Payload string upper bound',
  'schema.minItems': 'Payload array lower bound',
  'schema.maxItems': 'Payload array upper bound',
};

// This is consulted only for valid edits with identical routes, inventory and unused classifications.
function harmless({ kind, node, key }: Site, change: string, label: string): string | undefined {
  const field = `${kind}.${key}`;
  if (key === '$ref' && kind === 'schema' && Object.hasOwn(node, 'description') && change === 'remove')
    return 'Description alone is a valid unconstrained schema when the target adds no route metadata';
  if (field === 'x-aio-cursor.kind') return;
  if (Object.hasOwn(descriptions, field)) return descriptions[field];
  if (
    kind.startsWith('x-') ||
    kind === 'restart' ||
    (key.startsWith('x-aio-') && !['x-aio-sensitive', 'x-aio-requires'].includes(key))
  )
    return 'Retry, pagination and client hints do not determine routing';
  if (key === 'description' && !/absolute\s+url/i.test(String(node[key]))) return 'No address hint';
  if (key === 'required' && (kind === 'body' || node.in !== 'path'))
    return 'Payload and non-path presence are not route constraints';
  if (kind === 'schema' && label.startsWith('parameter:path/')) return;
  if (kind === 'schema' && key === 'type' && change === 'remove')
    return 'Non-path scalar types do not constrain routing';
  if (kind === 'schema' && key === 'format' && !['uri', 'uri-reference'].includes(String(node[key])))
    return 'Non-address format outside a path constraint';
  if (
    kind === 'schema' &&
    ['properties', 'additionalProperties', 'items', 'oneOf', 'anyOf', 'allOf', 'not'].includes(key) &&
    change === 'remove'
  )
    return 'No unique address or sensitivity contributed by this branch';
  if (key === 'x-aio-sensitive' && change === 'remove')
    return 'No sensitive header or realtime eligibility depends on this annotation';
  if (key === 'x-aio-requires' && node[key] !== 'realtime')
    return 'Only realtime responses can exclude push credentials';
  if (key === 'parameters' && change === 'remove') return 'No path, query or sensitive header depends on this list';
  if (key === 'security' && Array.isArray(node[key]) && node[key].length === 0) return 'No inherited requirements';
}

const expectedFields: Record<string, string> = {
  'OAuthClientBasic/scheme': 'scheme type',
  'OAuthMemberBearer/scheme': 'scheme type',
  'backendClient/scheme': 'description flows type',
  'bearerAuth/scheme': 'scheme type',
  'body/$ref/schema': 'properties required type',
  'body/body': 'content required',
  'body/content/media': 'schema',
  'body/items/schema': 'additionalProperties enum properties required type',
  'body/properties/schema':
    'additionalProperties description enum format items maxItems maxLength maximum minItems minLength minimum pattern properties required type x-aio-sensitive',
  'body/schema/schemaRef': '$ref',
  'clientCredentials/clientCredentials': 'scopes tokenUrl',
  'components/components': 'headers parameters schemas securitySchemes',
  'document/document': 'components info openapi paths servers tags webhooks x-aio-client',
  'flows/flows': 'clientCredentials',
  'formEntryBearer/scheme': 'description scheme type',
  'header/$ref/header': 'description schema',
  'header/headers/header': 'description schema',
  'header/headers/headerRef': '$ref',
  'header/schema/schema': 'type',
  'info/info': 'description title version',
  'operation/operation':
    'description operationId parameters requestBody responses security summary tags x-aio-conditional x-aio-cursor x-aio-idempotency x-aio-requires x-aio-retry',
  'parameter:header/parameters/parameter': 'description in name required schema',
  'parameter:header/schema/schema': 'maxLength minLength type',
  'parameter:path/parameters/parameter': 'description in name required schema',
  'parameter:path/schema/schema': 'format type',
  'parameter:query/parameters/parameter': 'description in name required schema',
  'parameter:query/schema/schema': 'enum format maxLength maximum minLength minimum type',
  'path/path': 'delete get patch post put',
  'response/$ref/schema': 'additionalProperties allOf description not oneOf properties required type',
  'response/additionalProperties/schema': 'items type',
  'response/allOf/schema': 'oneOf properties required type',
  'response/allOf/schemaRef': '$ref',
  'response/content/media': 'schema',
  'response/items/schema': 'enum oneOf type',
  'response/items/schemaRef': '$ref',
  'response/not/schema': 'required',
  'response/oneOf/schema': 'allOf not properties required type',
  'response/oneOf/schemaRef': '$ref',
  'response/properties/schema':
    'additionalProperties const default description enum format items minimum oneOf pattern properties required type x-aio-sensitive',
  'response/properties/schemaRef': '$ref description',
  'response/responses/response': 'content description headers',
  'response/schema/schema': 'additionalProperties allOf type',
  'response/schema/schemaRef': '$ref',
  'restart/restart': 'status type',
  'security/security/security': 'backendClient bearerAuth',
  'server/servers/server': 'url',
  'tag/tags/tag': 'name',
  'x-aio-conditional/x-aio-conditional': 'cache request_header validator',
  'x-aio-cursor/x-aio-cursor': 'end kind request response restart',
  'x-aio-idempotency/x-aio-idempotency': 'header max_length replayed_header retention_hours',
  'x-aio-retry/x-aio-retry': 'honour_retry_after problem_types retry_on same_key',
};

test('every pinned field is checked in each role, indexed or harmless under a stated condition', () => {
  const doc = structuredClone(pin);
  const sites = examples(doc);
  const expected = Object.entries(expectedFields).flatMap(([role, names]) =>
    names.split(' ').map((name) => `${role}.${name}`),
  );
  assert.deepEqual([...sites.keys()].sort(), expected.sort());
  const result = { refused: 0, changed: 0, harmless: 0 };
  const missed: string[] = [];
  for (const [label, site] of sites) {
    const { kind, key, node, path, parent, slot } = site;
    const index = (): string =>
      JSON.stringify(
        routeIndex(
          path
            ? { ...doc, paths: { [path]: doc.paths![path]! }, webhooks: {} }
            : kind === 'document'
              ? (parent[slot] as OpenAPI3)
              : doc,
        ),
      );
    const original = index();
    const without = { ...node };
    delete without[key];
    const mutations: Record<string, unknown> = {
      remove: without,
      type: { ...node, [key]: null },
      value: { ...node, [key]: typeof node[key] === 'number' ? -1 : 'unknown' },
      extra: { ...node, unsupported: true },
      extension: { ...node, 'x-aio-unknown': true },
      boolean: true,
      sibling: { $ref: '#/components/schemas/Order', unsupported: true },
    };
    // Boolean additionalProperties constrains map keys without describing a child field.
    if (slot === 'additionalProperties') delete mutations.boolean;
    if (kind === 'schema') mutations.wrapper = { allOf: [node] };
    for (const [change, replacement] of Object.entries(mutations)) {
      parent[slot] = replacement;
      try {
        const changed = index() !== original;
        if ((change === 'remove' && mandatory(site)) || !['remove', 'value'].includes(change))
          missed.push(`${label} ${change} at ${path}`);
        else if (changed) result.changed++;
        else if (harmless(site, change, label)) result.harmless++;
        else missed.push(`${label} ${change} at ${path}`);
      } catch (error) {
        assert.ok(
          error instanceof Error &&
            error.constructor === Error &&
            /unsupported|Correct the reference|path parameters|Unclassified|^Missing |format: uri/.test(error.message),
          `${label} ${change}: ${String(error)}`,
        );
        result.refused++;
      } finally {
        parent[slot] = node;
      }
    }
  }
  console.info(
    `Route sweep: ${sites.size} sites, ${result.refused} refused, ${result.changed} changed, ${result.harmless} harmless`,
  );
  assert.deepEqual(missed, []);
});

const pin: OpenAPI3 = parseSpec(readFileSync(SPEC_FILE, 'utf8'));
for (const [label, { kind, node, key, path, parent, slot }] of examples(pin)) {
  const pathType = label.startsWith('parameter:path/') && kind === 'schema' && key === 'type';
  if (!pathType && !required[kind]?.includes(key) && !kind.startsWith('x-') && kind !== 'restart') continue;
  test(`requires ${label} before deriving metadata`, () => {
    const changed = { ...node };
    delete changed[key];
    parent[slot] = changed;
    try {
      const doc = kind === 'document' ? (parent[slot] as OpenAPI3) : pin;
      const input = path ? { ...doc, paths: { [path]: doc.paths![path]! }, webhooks: {} } : doc;
      assert.throws(() => validateRoutes(input), { message: new RegExp(`^Missing ${key} for `) });
    } finally {
      parent[slot] = node;
    }
  });
}

function example(): OpenAPI3 {
  return structuredClone({ ...pin, paths: { '/api/v1': pin.paths!['/api/v1']! }, webhooks: {} });
}

for (const [name, mutate, refusal] of [
  [
    'document security',
    (doc) => {
      doc.security = [{ bearerAuth: ['scope'] }];
    },
    /security.*bearer scopes/,
  ],
  [
    'scheme key',
    (doc) => {
      Object.assign(doc.components!.securitySchemes!, { other: { type: 'http', scheme: 'basic' } });
    },
    /securitySchemes.*other/,
  ],
  [
    'referenced scheme',
    (doc) => {
      doc.security = [{ backendClient: [] }];
      delete doc.components!.securitySchemes!.backendClient;
    },
    /undefined security scheme backendClient/,
  ],
  [
    'path key',
    (doc) => {
      doc.paths!['/api/V1'] = doc.paths!['/api/v1']!;
    },
    /version prefix/,
  ],
  [
    'operation key',
    (doc) => {
      Object.assign(doc.paths!['/api/v1']!, { head: {} });
    },
    /unsupported head/,
  ],
  [
    'response key',
    (doc) => {
      Object.assign(doc.paths!['/api/v1']!, {
        post: { operationId: 'write', responses: { '2XX': { description: 'Created' } } },
      });
    },
    /HTTP status/,
  ],
  [
    'header key',
    (doc) => {
      const header = { schema: { type: 'string' } };
      Object.assign(doc.paths!['/api/v1']!, {
        post: {
          operationId: 'write',
          responses: { 204: { description: 'Created', headers: { 'X-ID': header, 'x-id': header } } },
        },
      });
    },
    /duplicate header/,
  ],
  [
    'parameter list',
    (doc) => {
      const parameter = { name: 'sort', in: 'query', schema: { type: 'string' } };
      Object.assign(doc.paths!['/api/v1']!, { parameters: [parameter, parameter] });
    },
    /parameters.*duplicate/,
  ],
  [
    'server list',
    (doc) => {
      doc.servers!.push(doc.servers![0]!);
    },
    /server list/,
  ],
  [
    'tag list',
    (doc) => {
      doc.tags!.push(doc.tags![0]!);
    },
    /tags.*duplicate/,
  ],
  [
    'security list',
    (doc) => {
      doc.security = [{ bearerAuth: [] }, {}];
    },
    /empty security requirement/,
  ],
] satisfies [string, (doc: OpenAPI3) => void, RegExp][]) {
  test(`pinned mutation refuses a changed ${name}`, () => {
    const doc = example();
    mutate(doc);
    assert.throws(() => routeIndex(doc), refusal);
  });
}
