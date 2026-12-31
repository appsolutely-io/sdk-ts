import { isDeepStrictEqual } from 'node:util';
import type { OpenAPI3, ReferenceObject } from 'openapi-typescript';

type Node = Record<string, unknown>;
type Check = (value: unknown, place: string) => void;

const indexedMethods = ['get', 'put', 'post', 'delete', 'patch'] as const;
export const methods = [...indexedMethods, 'options', 'head', 'trace'] as const;
export const versionedPath = (path: string): boolean => /^\/api\/v1(?:\/|$)/.test(path);

function unsupported(place: string, field: string): never {
  throw new Error(
    `${place}: unsupported ${field}. Remove it or teach the generator how to read it before regenerating.`,
  );
}

export function object(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text: Check = (value, place) => {
  if (typeof value !== 'string' || !value.trim()) unsupported(place, 'empty or non-string value');
};
const flag: Check = (value, place) => {
  if (typeof value !== 'boolean') unsupported(place, 'value (expected a boolean)');
};
const integer: Check = (value, place) => {
  if (!Number.isSafeInteger(value)) unsupported(place, 'value (expected an integer)');
};
function choice(...values: string[]): Check {
  return (value, place) => {
    if (typeof value !== 'string' || !values.includes(value))
      unsupported(place, `value (expected ${values.join(', ')})`);
  };
}
function list(check: Check, minimum = 1): Check {
  return (value, place) => {
    if (!Array.isArray(value) || value.length < minimum)
      unsupported(place, `array (expected at least ${minimum} entries)`);
    value.forEach((entry, i) => check(entry, `${place} ${i}`));
  };
}
function unique(check: Check, identity: (entry: unknown, at: string) => unknown = (entry) => entry): Check {
  return (value, place) => {
    const seen: unknown[] = [];
    list((entry, at) => {
      check(entry, at);
      const key = identity(entry, at);
      if (seen.some((other) => isDeepStrictEqual(other, key))) unsupported(at, 'duplicate entry');
      seen.push(key);
    })(value, place);
  };
}

export function parameterKey({ in: location, name }: { in: string; name: string }): string {
  return `${location}-${location === 'header' ? name.toLowerCase() : name}`;
}

function fields(rules: Record<string, Check>, required: string[] = []): Check {
  return (value, place) => {
    if (!object(value)) unsupported(place, 'shape (expected an object)');
    for (const [key, child] of Object.entries(value)) {
      if (!Object.hasOwn(rules, key)) {
        const id = object(child) && typeof child.operationId === 'string' ? ` (${child.operationId})` : '';
        unsupported(place, `${key}${id}`);
      }
    }
    for (const key of required)
      if (!Object.hasOwn(value, key))
        throw new Error(`Missing ${key} for ${place}. Supply ${key} before regenerating.`);
    for (const [key, child] of Object.entries(value)) rules[key]!(child, `${place} ${key}`);
  };
}
function dictionary(check: (value: unknown, place: string, key: string) => void, keyRule: Check = text): Check {
  return (value, place) => {
    if (!object(value) || !Object.keys(value).length) unsupported(place, 'empty or non-object map');
    for (const [key, entry] of Object.entries(value)) {
      keyRule(key, `${place} ${key}`);
      check(entry, `${place} ${key}`, key);
    }
  };
}

export function target(document: OpenAPI3, ref: string, place: string): unknown {
  if (!ref.startsWith('#/')) unsupported(place, `non-local reference ${ref}`);
  let value: unknown = document;
  let pointer: string;
  try {
    pointer = decodeURIComponent(ref.slice(2));
  } catch {
    return unsupported(place, `invalid reference encoding ${ref}`);
  }
  for (const part of pointer.split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key))
      throw new Error(`${place}: Cannot resolve ${ref}. Correct the reference before regenerating.`);
    value = (value as Node)[key];
  }
  return value;
}

const reference = fields({ $ref: text });
const schemaReference = fields({ $ref: text, description: text });

// Check every link, including intermediate references that could otherwise hide siblings.
export function resolve<T extends object>(
  document: OpenAPI3,
  value: T | ReferenceObject,
  place: string,
  schema = false,
): T {
  const seen = new Set<string>();
  let current: unknown = value;
  while (object(current)) {
    if (!Object.hasOwn(current, '$ref')) return current as T;
    (schema ? schemaReference : reference)(current, `${place} $ref sibling`);
    const ref = current.$ref as string;
    if (seen.has(ref)) unsupported(place, `cyclic $ref ${ref}`);
    seen.add(ref);
    current = target(document, ref, place);
  }
  return unsupported(place, 'non-object reference target');
}

const status: Check = (value, place) => {
  if (typeof value !== 'string' || !/^[1-5][0-9]{2}$/.test(value)) unsupported(place, 'HTTP status');
};
const http = (scheme: string): Check =>
  fields({ type: choice('http'), scheme: choice(scheme), description: text }, ['type', 'scheme']);
const bearer = http('bearer');
const credentials = fields({ tokenUrl: text, scopes: dictionary(text) }, ['tokenUrl', 'scopes']);
const schemes = fields({
  bearerAuth: bearer,
  backendClient: fields(
    {
      type: choice('oauth2'),
      description: text,
      flows: fields({ clientCredentials: credentials }, ['clientCredentials']),
    },
    ['type', 'flows'],
  ),
  formEntryBearer: bearer,
  OAuthClientBasic: http('basic'),
  OAuthMemberBearer: bearer,
});

const map: Check = (value, place) => {
  if (!object(value)) unsupported(place, 'shape (expected a map)');
};
const rootServer = fields({ url: choice('/') }, ['url']);
const documentFields = (security: Check): Check =>
  fields(
    {
      openapi: choice('3.1.0'),
      info: fields({ title: text, version: text, description: text }, ['title', 'version']),
      servers(value, place) {
        if (!Array.isArray(value) || value.length !== 1) unsupported(place, 'server list (expected one root URL)');
        rootServer(value[0], place);
      },
      tags: unique(fields({ name: text }, ['name']), (entry) => (entry as Node).name),
      // Transport timing does not affect route selection or response metadata.
      'x-aio-client': map,
      components: fields({
        securitySchemes: schemes,
        schemas: map,
        parameters: map,
        headers: map,
        responses: map,
        requestBodies: map,
        pathItems: map,
      }),
      paths: map,
      webhooks: map,
      security,
    },
    ['openapi', 'info', 'servers', 'paths'],
  );

const unreserved = /^[A-Za-z0-9._~-]+$/;

function checkPath(path: string, label: string): void {
  const segments = path.split('/');
  if (segments.shift() !== '') unsupported(label, 'path without a leading slash');
  const names = new Set<string>();
  for (const segment of segments) {
    if (segment.startsWith('{') && segment.endsWith('}')) {
      const name = segment.slice(1, -1);
      if (!unreserved.test(name)) unsupported(label, `placeholder segment "${segment}"`);
      if (names.has(name)) unsupported(label, `duplicate placeholder ${name}`);
      names.add(name);
    } else if (!unreserved.test(segment) || segment === '.' || segment === '..') {
      unsupported(label, `path segment "${segment}"`);
    }
  }
  const [root, version] = segments;
  if (
    !versionedPath(path) &&
    (root?.toLowerCase() === 'api' || root?.startsWith('{')) &&
    (version?.toLowerCase() === 'v1' || version?.startsWith('{'))
  )
    unsupported(label, 'ambiguous version prefix');
}

const retry = fields(
  {
    retry_on: list(integer),
    honour_retry_after: flag,
    same_key: flag,
    problem_types: dictionary(list(text), status),
  },
  ['retry_on', 'honour_retry_after', 'same_key', 'problem_types'],
);
const cursor = fields(
  {
    kind: choice('page', 'sequence'),
    request: text,
    response: text,
    end: text,
    restart: fields({ status: integer, type: text }, ['status', 'type']),
  },
  ['kind', 'request', 'response', 'end', 'restart'],
);
const idempotency = fields({ header: text, replayed_header: text, retention_hours: integer, max_length: integer }, [
  'header',
  'replayed_header',
  'retention_hours',
  'max_length',
]);
const conditional = fields({ validator: text, request_header: text, cache: text }, [
  'validator',
  'request_header',
  'cache',
]);
const requires = choice(
  'analytics',
  'messaging',
  'app-config',
  'app-strings',
  'analytics-relay',
  'member-accounts',
  'realtime',
  'member-sessions',
);
export const forwardedHeaders: ReadonlySet<string> = new Set([
  'accept',
  'accept-language',
  'content-type',
  'if-none-match',
  'if-modified-since',
  'if-match',
  'if-unmodified-since',
  'idempotency-key',
]);
const schemaType = choice('string', 'integer', 'array', 'boolean', 'object', 'number', 'null');
const pathSchema = fields({ type: choice('string'), format: choice('uuid') }, ['type']);

export function validateRoutes(document: OpenAPI3): Set<string> {
  const reports = new Set<string>();

  function defined(requirement: Node, place: string): void {
    for (const name of Object.keys(requirement)) {
      if (!Object.hasOwn(document.components?.securitySchemes ?? {}, name))
        unsupported(place, `undefined security scheme ${name}`);
    }
  }
  const requirement = fields({
    bearerAuth(value, place) {
      if (!Array.isArray(value) || value.length) unsupported(place, 'bearer scopes (expected [])');
    },
    backendClient: list(text, 0),
  });
  const security = list((value, place) => {
    requirement(value, place);
    if (!Object.keys(value as Node).length) unsupported(place, 'empty security requirement');
    defined(value as Node, place);
  }, 0);
  function resolved(value: unknown, place: string, schema = false): Node {
    if (!object(value)) unsupported(place, 'shape (expected an object)');
    return resolve<Node>(document, value, place, schema);
  }
  const checked = new WeakSet<Node>();
  function schema(value: unknown, place: string): void {
    const node = resolved(value, place, true);
    if (checked.has(node)) return;
    checked.add(node);
    if (!Object.keys(node).length) unsupported(place, 'empty schema');
    if ([node.type].flat().includes('array') && !Object.hasOwn(node, 'items'))
      unsupported(place, 'array without items');
    schemaFields(node, place);
  }
  const schemaFields = fields({
    type: (value, place) => (Array.isArray(value) ? unique(schemaType) : schemaType)(value, place),
    format: choice('date-time', 'uri', 'uri-reference', 'uuid'),
    description: text,
    'x-aio-sensitive': flag,
    required: unique(text),
    enum: unique((entry, place) => {
      if (entry !== null) text(entry, place);
    }),
    const: text,
    default: integer,
    pattern: text,
    minimum: integer,
    maximum: integer,
    minLength: integer,
    maxLength: integer,
    minItems: integer,
    maxItems: integer,
    properties: dictionary(schema),
    additionalProperties: (entry, place) => {
      if (typeof entry !== 'boolean') schema(entry, place);
    },
    items: schema,
    allOf: list(schema, 2),
    oneOf: unique(schema),
    anyOf: list(schema),
    not: schema,
  });
  const media = fields({ schema }, ['schema']);
  const content = dictionary(
    media,
    choice('application/json', 'application/problem+json', 'application/x-www-form-urlencoded'),
  );
  const body = fields({ required: flag, content }, ['content']);
  const header = fields({ description: text, schema, 'x-aio-sensitive': flag }, ['schema']);
  const response = fields(
    {
      description: text,
      content,
      headers(value, place) {
        const names = new Set<string>();
        dictionary((entry, at, key) => {
          const name = key.toLowerCase();
          if (names.has(name)) unsupported(at, 'duplicate header');
          names.add(name);
          header(resolved(entry, at), at);
        })(value, place);
      },
    },
    ['description'],
  );
  const responses = dictionary((value, place, code) => {
    const node = resolved(value, place);
    response(node, place);
    if (['204', '205', '304'].includes(code) && Object.hasOwn(node, 'content'))
      unsupported(place, `content on a ${code} response`);
  }, status);
  // A parameter can reuse a schema already checked for a body, where collections are legal.
  function scalarParameter(value: unknown, place: string): void {
    const active = new Set<Node>();
    const reason =
      'parameter schema (use scalars with optional null, objects introduce new wire names and arrays are unsupported)';
    function constrained(entry: unknown, at: string): boolean {
      const node = resolved(entry, at, true);
      if (active.has(node)) unsupported(at, 'recursive parameter schema');
      active.add(node);
      if ([node.type].flat().some((type) => type === 'object' || type === 'array')) unsupported(at, reason);
      let bounded = node.type !== undefined || node.const !== undefined || node.enum !== undefined;
      for (const keyword of ['oneOf', 'anyOf', 'allOf']) {
        const branches = node[keyword];
        if (!Array.isArray(branches)) continue;
        const bounds = branches.map((child, i) => constrained(child, `${at} ${keyword} ${i}`));
        if (keyword === 'allOf' ? bounds.some(Boolean) : bounds.every(Boolean)) bounded = true;
      }
      active.delete(node);
      return bounded;
    }
    if (!constrained(value, place)) unsupported(place, reason);
    schema(value, place);
  }
  const parameters = unique(
    (entry, location) => {
      const node = resolved(entry, location);
      const place = `${location} (${typeof node.name === 'string' ? node.name : 'unnamed'})`;
      const path = node.in === 'path';
      fields(
        {
          in: choice('path', 'query', 'header'),
          name: text,
          description: text,
          required: flag,
          'x-aio-sensitive': flag,
          schema: path ? (value, at) => pathSchema(resolved(value, at), at) : scalarParameter,
        },
        ['name', 'in', 'schema'],
      )(node, place);
      if (path && node.required !== true) unsupported(place, 'path parameter without required: true');
      if (node.in === 'header' && node.required && !forwardedHeaders.has(String(node.name).toLowerCase()))
        unsupported(place, 'required header outside the forwarding allowlist');
    },
    (entry, at) => parameterKey(resolved(entry, at) as { in: string; name: string }),
  );
  const operationFields = (id: string): Record<string, Check> => ({
    operationId: text,
    tags: unique(text),
    summary: text,
    description: text,
    security,
    parameters,
    requestBody: (entry, place) => body(resolved(entry, place), place),
    responses: (value) => responses(value, id),
    'x-aio-requires': requires,
    'x-aio-retry': retry,
    'x-aio-idempotency': idempotency,
    'x-aio-conditional': conditional,
    'x-aio-cursor': cursor,
  });
  const requiredOperationFields = ['operationId', 'responses'];
  documentFields(security)(document, 'Document');
  for (const [path, entry] of Object.entries(document.paths!)) {
    if (!versionedPath(path)) {
      checkPath(path, `Path item ${path}`);
      continue;
    }
    const item = resolved(entry, `Path item ${path}`);
    const names = Object.values(item).flatMap((op) =>
      object(op) && typeof op.operationId === 'string' ? [op.operationId] : [],
    );
    const label = `${names.join(', ')} Path item ${path}`;
    checkPath(path, label);
    const rules: Record<string, Check> = { parameters };
    for (const method of indexedMethods) {
      rules[method] = (value) => {
        const request = `${method.toUpperCase()} ${path}`;
        const node = resolved(value, request);
        const id = typeof node.operationId === 'string' && node.operationId.trim() ? node.operationId : request;
        fields(operationFields(id), requiredOperationFields)(node, id);
      };
    }
    fields(rules)(item, label);
    if (!indexedMethods.some((method) => Object.hasOwn(item, method))) unsupported(label, 'path without an operation');
  }
  function report(check: Check, value: unknown, place: string): void {
    try {
      check(value, place);
    } catch (error) {
      if (!(error instanceof Error) || error.constructor !== Error) throw error;
      reports.add(error.message);
    }
  }
  // Other paths and webhooks contribute to the client and inventory, never to forwarding.
  for (const paths of [document.paths, document.webhooks]) {
    for (const [path, entry] of Object.entries(paths ?? {})) {
      if (paths === document.paths && versionedPath(path)) continue;
      if (!object(entry)) {
        reports.add(`${path}: expected a path item object`);
        continue;
      }
      const item = resolved(entry, path);
      for (const [key, value] of Object.entries(item)) {
        if (key === 'parameters') {
          report(parameters, value, `${path} parameters`);
          continue;
        }
        if (!methods.some((method) => method === key)) {
          reports.add(`${path}: unsupported path item field ${key}`);
          continue;
        }
        if (!object(value)) {
          reports.add(`${key} ${path}: expected an operation object`);
          continue;
        }
        const node = resolved(value, `${key} ${path}`);
        const id = String(node.operationId ?? `${key} ${path}`);
        if (node.security !== undefined) {
          report(list(map, 0), node.security, `${id} security`);
          if (Array.isArray(node.security))
            node.security.forEach((entry, i) => {
              if (object(entry)) defined(entry, `${id} security ${i}`);
            });
        }
        for (const field of requiredOperationFields) {
          if (!Object.hasOwn(node, field)) reports.add(`Missing ${field} for ${id} (${key} ${path}).`);
        }
        const checks = operationFields(id);
        for (const [field, child] of Object.entries(node)) {
          if (field === 'security') continue;
          if (Object.hasOwn(checks, field)) report(checks[field]!, child, `${id} ${field}`);
          else reports.add(`${id}: unsupported operation field ${field}`);
        }
      }
    }
  }
  return reports;
}
