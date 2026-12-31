export type Form =
  | { is: string | boolean | null | undefined }
  | { primitive: 'text' | 'integer' | 'fraction' }
  | { empty: 'list' | 'map' }
  | { list: readonly Form[] }
  | { map: readonly Form[]; key: 'text' | 'status' }
  | { closed: Readonly<Record<string, Form>>; scoped?: 'path' | 'event' }
  | { node: string; key?: string | undefined; value?: string | undefined }
  | { component: 'headers' | 'parameters'; node: string }
  | { pointer: string }
  | { library: string };
export type Field = ({ fact: string } | { irrelevant: string }) & { forms: readonly Form[] };
export type Row = Readonly<Record<string, Field>>;

const absent = { is: undefined } as const;
const text = { primitive: 'text' } as const;
const integer = { primitive: 'integer' } as const;
const fraction = { primitive: 'fraction' } as const;
const none = { empty: 'list' } as const;
const any = <const V extends readonly (string | boolean | null)[]>(...values: V) =>
  values.map((is) => ({ is })) as { [K in keyof V]: { is: V[K] } };
const list = <const F extends readonly Form[]>(...forms: F) => ({ list: forms });
const map = <const F extends readonly Form[]>(key: 'text' | 'status', ...forms: F) => ({ map: forms, key });
const closed = <const C extends Record<string, Form>>(entries: C) => ({ closed: entries });
/** An object read by the named row, told from its siblings by a key it carries or by the value of that key. */
const node = <const N extends string>(name: N, key?: string, value?: string) => ({ node: name, key, value });

/** A field the model carries under this name. */
const fact = <const N extends string, const F extends readonly Form[]>(name: N, ...forms: F) => ({ fact: name, forms });
/** A field that is checked and left out of the model, with the reason. */
const no = (irrelevant: string, ...forms: readonly Form[]) => ({ irrelevant, forms });
const all = (irrelevant: string, fields: Record<string, Form | readonly Form[]>): Row =>
  Object.fromEntries(Object.entries(fields).map(([name, forms]) => [name, no(irrelevant, ...[forms].flat())]));
const prose = 'prose for readers of the document';
const advice = 'advice to clients that schedule their own requests';
const scheme = 'fixes the meaning of the scheme names that access reads';
const delivery = 'an event is delivered to a backend and never forwarded';
const passed = 'the site checks it and a caller passes it on';
const shape = 'decides whether the reader expects items';
const constraint = 'constrains a value without declaring a field';

/** Any schema may carry these, so they need not occur in the pinned document. */
export const inert = {
  description: fact('description', absent, text),
  ...all(constraint, {
    required: [absent, list(text)],
    enum: [absent, list(text, ...any(null))],
    const: [absent, text, integer, ...any(true, false)],
    default: [absent, text, integer, ...any(true, false)],
    pattern: [absent, text],
  }),
  ...all(constraint, { minimum: [absent, integer], maximum: [absent, integer] }),
  ...all(constraint, { minLength: [absent, integer], maxLength: [absent, integer] }),
  ...all(constraint, { minItems: [absent, integer], maxItems: [absent, integer] }),
} satisfies Row;

// Every schema row states every fact, so that a walk over the model needs no case for the role.
const schema = {
  description: inert.description,
  $ref: fact('target', absent),
  format: fact('format', absent),
  'x-aio-sensitive': fact('sensitive', absent),
  properties: fact('properties', absent),
  items: fact('items', absent),
  additionalProperties: fact('values', absent),
  allOf: fact('allOf', absent),
  oneOf: fact('oneOf', absent),
  not: no('names what is absent and declares no field', absent),
};
const operation = node('Operation');

/** What a versioned path may use. Every form has to occur there in the pinned document, and nothing else is read. */
export const core = {
  Document: {
    ...all('the reader knows one version and one root', { openapi: any('3.1.0'), servers: list(node('Server')) }),
    ...all(prose, { info: node('Info'), tags: list(node('Tag')) }),
    'x-aio-client': no(advice, node('Timing')),
    components: no('entries are read where a reference uses them', node('Components')),
    paths: fact('paths', {
      scoped: 'path',
      closed: { get: operation, put: operation, post: operation, delete: operation, patch: operation },
    }),
    webhooks: fact('events', { scoped: 'event', closed: { post: node('Event') } }),
  },
  Info: all(prose, { title: text, version: text, description: text }),
  Server: all('the one accepted root', { url: any('/') }),
  Tag: all(prose, { name: text }),
  Timing: all(advice, { backoff: node('Backoff'), access_token_renewal: node('Renewal') }),
  Backoff: all(advice, { base_seconds: integer, cap_seconds: integer, max_attempts: integer, jitter: any('full') }),
  Renewal: all(advice, { from_fraction: fraction, to_fraction: fraction }),
  Components: all('entries are read where a reference uses them', {
    schemas: { library: 'schemas' },
    headers: { library: 'headers' },
    parameters: { library: 'parameters' },
    securitySchemes: node('Schemes'),
  }),
  Schemes: all(scheme, {
    bearerAuth: node('Bearer'),
    backendClient: node('Client grant'),
    formEntryBearer: node('Bearer'),
    OAuthClientBasic: node('Basic'),
    OAuthMemberBearer: node('Bearer'),
  }),
  Bearer: { ...all(scheme, { type: any('http'), scheme: any('bearer') }), description: no(prose, absent, text) },
  Basic: all(scheme, { type: any('http'), scheme: any('basic') }),
  'Client grant': { ...all(scheme, { type: any('oauth2'), flows: node('Flows') }), description: no(prose, text) },
  Flows: all(scheme, { clientCredentials: node('Credentials') }),
  Credentials: all(scheme, { tokenUrl: text, scopes: map('text', text) }),
  Operation: {
    operationId: fact('id', text),
    ...all(prose, { summary: text, description: [absent, text], tags: list(text) }),
    security: fact('security', absent, list(node('Member', 'bearerAuth'), node('Backend', 'backendClient'))),
    parameters: fact(
      'parameters',
      absent,
      list(node('Path', 'in', 'path'), node('Query', 'in', 'query'), node('Head', 'in', 'header')),
    ),
    requestBody: fact('body', absent, node('Body')),
    responses: fact('answers', map('status', node('Answer'))),
    'x-aio-requires': fact(
      'requires',
      absent,
      ...any('analytics', 'messaging', 'app-config', 'app-strings', 'analytics-relay'),
      ...any('member-accounts', 'member-sessions', 'realtime'),
    ),
    'x-aio-retry': no(advice, node('Retry')),
    'x-aio-cursor': no(advice, absent, node('Cursor')),
    'x-aio-conditional': no(advice, absent, node('Conditional')),
    'x-aio-idempotency': no(advice, absent, node('Idempotency')),
  },
  Retry: all(advice, {
    retry_on: list(integer),
    honour_retry_after: any(true),
    same_key: any(true, false),
    problem_types: map('status', list(text)),
  }),
  Cursor: {
    ...all(advice, { kind: any('page', 'sequence'), request: text, response: text, end: text }),
    restart: no(advice, node('Restart')),
  },
  Restart: all(advice, { status: integer, type: text }),
  Conditional: all(advice, { validator: text, request_header: text, cache: text }),
  Idempotency: all(advice, { header: text, replayed_header: text, retention_hours: integer, max_length: integer }),
  Member: { bearerAuth: fact('member', none) },
  Backend: { backendClient: fact('backend', none, list(text)) },
  Path: {
    in: fact('in', ...any('path')),
    name: fact('name', text),
    description: no(prose, absent, text),
    required: no('every placeholder is filled', ...any(true)),
    schema: fact('schema', node('Path value')),
  },
  Query: {
    in: fact('in', ...any('query')),
    name: fact('name', text),
    description: no(prose, absent, text),
    required: no(passed, ...any(true, false)),
    schema: fact('schema', node('Query value')),
  },
  Head: {
    in: fact('in', ...any('header')),
    name: fact('name', text),
    description: no(prose, text),
    required: fact('required', ...any(true, false)),
    schema: fact('schema', node('Header value')),
  },
  Body: {
    required: no(passed, ...any(true)),
    content: fact('content', closed({ 'application/json': node('Input media') })),
  },
  Answer: {
    description: no(prose, text),
    headers: fact('headers', map('text', { component: 'headers', node: 'Header' }, node('Header', 'schema'))),
    content: fact(
      'content',
      absent,
      closed({ 'application/json': node('Output media'), 'application/problem+json': node('Problem media') }),
    ),
  },
  Header: { description: fact('description', text), schema: fact('schema', node('Header value')) },
  'Input media': { schema: fact('schema', node('Input', '$ref')) },
  'Output media': { schema: fact('schema', node('Output', '$ref'), node('Output', 'additionalProperties')) },
  'Problem media': { schema: fact('schema', node('Output', 'allOf')) },
  'Path value': { ...schema, type: no(shape, ...any('string')), format: fact('format', absent, ...any('uuid')) },
  'Query value': {
    ...schema,
    type: no(shape, ...any('string', 'integer', 'boolean')),
    format: fact('format', absent, ...any('date-time')),
  },
  'Header value': { ...schema, type: no(shape, ...any('string')) },
  Input: {
    ...schema,
    type: no(shape, absent, ...any('string', 'integer', 'boolean', 'object', 'array')),
    $ref: fact('target', absent, { pointer: 'Input' }),
    format: fact('format', absent, ...any('uuid', 'date-time')),
    'x-aio-sensitive': fact('sensitive', absent, ...any(true)),
    properties: fact('properties', absent, map('text', node('Input'))),
    items: fact('items', absent, node('Input')),
    additionalProperties: fact('values', absent, ...any(true, false)),
  },
  Output: {
    ...schema,
    type: no(
      shape,
      absent,
      ...any('string', 'integer', 'boolean', 'object', 'array', 'null'),
      // The reader spells a type list with several names besides null this way.
      ...any('mixed boolean', 'mixed number', 'mixed string', 'mixed object'),
    ),
    $ref: fact('target', absent, { pointer: 'Output' }),
    format: fact('format', absent, ...any('uuid', 'date-time', 'uri')),
    'x-aio-sensitive': fact('sensitive', absent, ...any(true)),
    properties: fact('properties', absent, map('text', node('Output'))),
    items: fact('items', absent, node('Output')),
    additionalProperties: fact('values', absent, ...any(true), node('Map value')),
    allOf: fact('allOf', absent, list(node('Output'))),
    oneOf: fact('oneOf', absent, list(node('Output'))),
    not: no('names what is absent and declares no field', absent, node('Exclusion')),
  },
  'Map value': {
    ...schema,
    type: no(shape, ...any('string', 'integer', 'array', 'mixed boolean', 'mixed string', 'mixed number')),
    items: fact('items', absent, node('Output')),
  },
  Exclusion: all(constraint, { required: list(text) }),
} satisfies Record<string, Row>;

/** An event sent to a backend. Its body may hold whatever a versioned path accepts in an input or an answer. */
export const event = {
  Event: {
    operationId: fact('id', text),
    summary: no(prose, text),
    parameters: no(delivery, list({ component: 'parameters', node: 'Event header' })),
    requestBody: fact('body', node('Body')),
    responses: no(delivery, closed({ '2XX': node('Event answer'), '410': node('Event answer') })),
  },
  'Event answer': all(prose, { description: text }),
  'Event header': {
    ...all(delivery, { in: any('header'), name: text, description: text, required: any(true) }),
    ...all(delivery, { schema: node('Event value'), 'x-aio-sensitive': [absent, ...any(true)] }),
  },
  'Event value': { ...schema, type: no(shape, ...any('string', 'integer')) },
} satisfies Record<string, Row>;

/** What the remaining paths use beyond the core rows. They are reported and never forwarded. */
export const other: Record<string, Row> = {
  Operation: {
    security: fact(
      'security',
      none,
      list(
        { empty: 'map' },
        node('Form entry', 'formEntryBearer'),
        node('Client login', 'OAuthClientBasic'),
        node('Member login', 'OAuthMemberBearer'),
      ),
    ),
    'x-aio-requires': fact('requires', ...any('oidc')),
    'x-aio-retry': no(advice, absent),
  },
  Retry: all(advice, { problem_types: { empty: 'map' } }),
  'Form entry': all(scheme, { formEntryBearer: none }),
  'Client login': all(scheme, { OAuthClientBasic: none }),
  'Member login': all(scheme, { OAuthMemberBearer: none }),
  'Query value': { format: fact('format', ...any('date')) },
  Body: { content: fact('content', closed({ 'application/x-www-form-urlencoded': node('Form media') })) },
  'Form media': { schema: fact('schema', node('Input', 'properties')) },
  Input: { oneOf: fact('oneOf', list(node('Input'))) },
  Answer: { headers: fact('headers', absent) },
  Header: { description: fact('description', absent) },
  Output: {
    type: no(shape, ...any('mixed integer', 'mixed array')),
    additionalProperties: fact('values', ...any(false)),
  },
  'Map value': { type: no(shape, ...any('object')), properties: fact('properties', map('text', node('Output'))) },
};

type Rows = typeof core & typeof event;
type Entries<C> = { [K in keyof C]: [name: K, value: Value<C[K]>] }[keyof C][];
/** What the reader makes of a form. The members of this record are tried one by one, only one applies. */
type Value<F> =
  | (F extends { is: infer V } ? Exclude<V, undefined> : never)
  | (F extends { primitive: infer P } ? (P extends 'text' ? string : number) : never)
  | (F extends { list: infer L extends readonly unknown[] } ? Value<L[number]>[] : never)
  | (F extends { map: infer L extends readonly unknown[] } ? [name: string, value: Value<L[number]>][] : never)
  | (F extends { closed: infer C; scoped: string } ? [path: string, methods: Entries<C>][] : never)
  | (F extends { closed: infer C } ? (F extends { scoped: string } ? never : Entries<C>) : never)
  | (F extends { pointer: infer K } ? { component: string; schema: Node<K> } : never)
  | (F extends { node: infer K } ? Node<K> : never);
type Forms<R> = R extends { forms: infer F extends readonly unknown[] } ? F[number] : never;
type FactName<R> = R extends { fact: infer N extends string } ? N : never;

/** The facts of a row. Null stands for an absent field, and outside the versioned paths also for a reported one. */
export type Node<K> = K extends keyof Rows
  ? { [P in keyof Rows[K] as FactName<Rows[K][P]>]: Value<Forms<Rows[K][P]>> | null }
  : never;
