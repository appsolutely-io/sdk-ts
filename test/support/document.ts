import { readFileSync } from 'node:fs';
import { parseSpec } from '../../scripts/lib/parse.ts';
import { SPEC_FILE } from '../../scripts/lib/spec.ts';

/** A document tests edit freely, including into shapes no type allows. */
export type Tree = any;

const text = readFileSync(SPEC_FILE, 'utf8');
const { paths: _paths, webhooks: _webhooks, components, ...head } = structuredClone(parseSpec(text)) as Tree;

export const pinned = (): Tree => parseSpec(text);
export const ref = (name: string, section = 'schemas') => ({ $ref: `#/components/${section}/${name}` });
export const header = (extra = {}) => ({ description: 'Text', schema: { type: 'string' }, ...extra });
/** An error answer with this schema beside the common problem fields. */
export const problem = (schema: Tree = { properties: { type: { const: 'refused' } } }) => ({
  description: 'Refused',
  headers: { 'X-Request-Id': ref('Id', 'headers') },
  content: { 'application/problem+json': { schema: { allOf: [ref('Problem'), schema] } } },
});
export const answer = (name = 'Result') => ({
  description: 'OK',
  headers: { 'X-Request-Id': ref('Id', 'headers') },
  content: { 'application/json': { schema: ref(name) } },
});
export const empty = () => ({ description: 'Empty', headers: { 'X-Request-Id': ref('Id', 'headers') } });
export const pathParameter = (name: string) => ({ in: 'path', name, required: true, schema: { type: 'string' } });
export const operation = (operationId: string, extra: Tree = {}) => ({
  operationId,
  summary: 'Text',
  tags: ['items'],
  security: [{ bearerAuth: [] }],
  responses: { 204: empty(), 401: problem() },
  'x-aio-retry': { retry_on: [429], honour_retry_after: true, same_key: false, problem_types: { 429: ['slow'] } },
  ...extra,
});

/** A small document in the accepted language, with the head and the security schemes of the pinned one. */
export function fixture(): Tree {
  return structuredClone({
    ...head,
    paths: {
      '/api/v1/items/{id}': {
        post: operation('submit', {
          parameters: [
            { ...pathParameter('id'), schema: { type: 'string', format: 'uuid' } },
            { in: 'query', name: 'filter', required: false, schema: { type: ['string', 'null'] } },
            { in: 'header', name: 'Idempotency-Key', description: 'Text', required: true, schema: { type: 'string' } },
          ],
          requestBody: { required: true, content: { 'application/json': { schema: ref('Payload') } } },
          responses: { 200: answer(), 304: empty(), 401: problem() },
        }),
      },
      '/status': {
        get: {
          operationId: 'status',
          summary: 'Text',
          tags: ['items'],
          responses: { 200: { description: 'OK', content: answer().content } },
        },
      },
    },
    webhooks: {
      changed: {
        post: {
          operationId: 'onChanged',
          summary: 'Text',
          parameters: [ref('EventId', 'parameters')],
          requestBody: { required: true, content: { 'application/json': { schema: ref('Notice') } } },
          responses: { '2XX': { description: 'OK' }, 410: { description: 'Gone' } },
        },
      },
    },
    components: {
      securitySchemes: components.securitySchemes,
      headers: { Id: header() },
      parameters: { EventId: { in: 'header', name: 'event-id', required: true, ...header() } },
      schemas: {
        Payload: { type: 'object', properties: { name: { type: 'string' } } },
        Result: { type: 'object', properties: { name: { type: 'string' } } },
        Problem: { type: 'object', properties: { type: { type: 'string' } } },
        Notice: { type: 'object', properties: { name: { type: 'string' } } },
      },
    },
  });
}
