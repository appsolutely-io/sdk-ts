import type { OpenAPI3, ReferenceObject } from 'openapi-typescript';

type Node = Record<string, unknown>;
type Check = (value: unknown, place: string) => void;

export const methods = ['get', 'put', 'post', 'delete', 'patch'] as const;
export const versionedPath = (path: string): boolean => /^\/api\/v1(?:\/|$)/.test(path);

function unsupported(place: string, field: string): never {
  throw new Error(
    `${place}: unsupported ${field}. Remove it or teach the generator how to read it before regenerating.`,
  );
}

function object(value: unknown): value is Node {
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
function dictionary(check: Check, keyRule: Check = text): Check {
  return (value, place) => {
    if (!object(value) || !Object.keys(value).length) unsupported(place, 'empty or non-object map');
    for (const [key, entry] of Object.entries(value)) {
      keyRule(key, `${place} ${key}`);
      check(entry, `${place} ${key}`);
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
const security = list(
  fields({
    bearerAuth(value, place) {
      if (!Array.isArray(value) || value.length) unsupported(place, 'bearer scopes (expected [])');
    },
    backendClient: list(text, 0),
  }),
  0,
);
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
const forwardedHeaders = new Set([
  'accept',
  'accept-language',
  'content-type',
  'if-none-match',
  'if-modified-since',
  'if-match',
  'if-unmodified-since',
  'idempotency-key',
]);
const scalar = choice('string', 'integer', 'array', 'boolean', 'object', 'number', 'null');
const pathSchema = fields({ type: choice('string'), format: choice('uuid') }, ['type']);

export function validateRoutes(document: OpenAPI3): void {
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
    if (node.type === 'array' && !Object.hasOwn(node, 'items')) unsupported(place, 'array without items');
    schemaFields(node, place);
  }
  const schemaFields = fields({
    type: (value, place) => (Array.isArray(value) ? list(scalar) : scalar)(value, place),
    format: choice('date-time', 'uri', 'uri-reference', 'uuid'),
    description: text,
    'x-aio-sensitive': flag,
    required: list(text),
    enum: list((entry, place) => {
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
    oneOf: list(schema),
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
      headers: dictionary((entry, place) => header(resolved(entry, place), place)),
    },
    ['description'],
  );
  const responses = dictionary((value, place) => response(resolved(value, place), place), status);
  const parameters = list((entry, location) => {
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
        schema: path ? (value, at) => pathSchema(resolved(value, at), at) : schema,
      },
      ['name', 'in', 'schema'],
    )(node, place);
    if (path && node.required !== true) unsupported(place, 'path parameter without required: true');
    if (node.in === 'header' && node.required && !forwardedHeaders.has(String(node.name).toLowerCase()))
      unsupported(place, 'required header outside the forwarding allowlist');
  });
  const operation = (id: string): Check =>
    fields(
      {
        operationId: text,
        tags: list(text),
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
      },
      ['operationId', 'responses'],
    );
  if (document.security !== undefined) security(document.security, 'Document security');
  for (const [path, entry] of Object.entries(document.paths ?? {})) {
    if (!versionedPath(path)) continue;
    const item = resolved(entry, `Path item ${path}`);
    const names = Object.values(item).flatMap((op) =>
      object(op) && typeof op.operationId === 'string' ? [op.operationId] : [],
    );
    const label = `${names.join(', ')} Path item ${path}`;
    for (const segment of path.slice(1).split('/')) {
      if (!/^(?:\{[^{}%]+\}|[^{}%]+)$/.test(segment)) unsupported(label, `path segment "${segment}"`);
    }
    const rules: Record<string, Check> = { parameters };
    for (const method of methods) {
      rules[method] = (value) => {
        const request = `${method.toUpperCase()} ${path}`;
        const node = resolved(value, request);
        const id = typeof node.operationId === 'string' && node.operationId.trim() ? node.operationId : request;
        operation(id)(node, id);
      };
    }
    fields(rules)(item, label);
    if (!methods.some((method) => Object.hasOwn(item, method))) unsupported(label, 'path without an operation');
  }
}
