import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { OpenAPI3 } from 'openapi-typescript';
import { parse } from 'yaml';
import { routeIndex } from '../scripts/lib/routes.ts';
import { SPEC_FILE } from '../scripts/lib/spec.ts';

type Node = Record<string, unknown>;
type Site = { kind: string; key: string; node: Node; path: string; parent: Node; slot: string };

// Walk the pin independently so removing a generator rule cannot remove its test inputs.
function examples(doc: OpenAPI3): Map<string, Site> {
  const sites = new Map<string, Site>();
  const visited = new Set<object>();
  function walk(kind: string, parent: Node, slot: string, path: string): void {
    const value = parent[slot];
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    const node = value as Node;
    for (const [key, child] of Object.entries(node)) {
      const label = `${kind}.${key}`;
      const affectsAccess =
        path.endsWith('/realtime/hub-token') && ['x-aio-requires', 'x-aio-sensitive', 'properties'].includes(key);
      const pathConstraint =
        (kind === 'parameter' && node.in === 'path') ||
        (kind === 'schema' && node.format === 'uuid' && path.includes('{') && ['format', 'type'].includes(key));
      const structural =
        (key === 'items' && slot !== 'additionalProperties' && node.type === 'array') ||
        (key === 'oneOf' && Object.keys(node).length === 1) ||
        (key === 'parameters' && path.includes('{'));
      if (!sites.has(label) || affectsAccess || pathConstraint || structural)
        sites.set(label, { kind, key, node, path, parent, slot });
      const children = (name: string): void => {
        for (const field of Object.keys(child as Node)) walk(name, child as Node, field, path);
      };
      if (key === '$ref') {
        const parts = String(child).slice(2).split('/');
        const name = parts.pop()!;
        const target = parts.reduce<unknown>((obj, segment) => (obj as Node)[segment], doc);
        walk(kind, target as Node, name, path);
      } else if (key === 'parameters') children('parameter');
      else if (kind === 'path') walk('operation', node, key, path);
      else if (key === 'security') children('security');
      else if (key === 'requestBody') walk('body', node, key, path);
      else if (key === 'content') children('media');
      else if (key === 'responses') children('response');
      else if (key === 'headers') children('header');
      else if (['schema', 'items', 'additionalProperties', 'not'].includes(key)) walk('schema', node, key, path);
      else if (['properties', 'allOf', 'oneOf', 'anyOf'].includes(key)) children('schema');
    }
  }
  for (const path of Object.keys(doc.paths!)) if (/^\/api\/v1(?:\/|$)/.test(path)) walk('path', doc.paths!, path, path);
  return sites;
}

const harmless = new Map([
  ['security.backendClient', 'Backend-only access is independent of the requested scopes'],
  ['operation.summary', 'Display text'],
  ['operation.description', 'Operation documentation'],
  ['operation.tags', 'Documentation groups'],
  ['operation.x-aio-retry', 'The index does not schedule retries'],
  ['operation.x-aio-idempotency', 'The client derives keys from header parameters'],
  ['operation.x-aio-conditional', 'The client derives conditional reads from status codes'],
  ['operation.x-aio-cursor', 'Pagination policy belongs to the caller'],
  ['parameter.description', 'Parameter documentation'],
  ['body.required', 'The index records supported media, not payload validation'],
  ['response.description', 'Response documentation'],
  ['header.description', 'Header documentation without an address hint'],
  ['schema.description', 'Documentation without an address hint'],
  ['schema.required', 'Payload property presence'],
  ['schema.enum', 'Allowed scalar payload values'],
  ['schema.const', 'Fixed payload value'],
  ['schema.default', 'Payload default'],
  ['schema.pattern', 'Payload string constraint'],
  ['schema.minimum', 'Numeric payload lower bound'],
  ['schema.maximum', 'Numeric payload upper bound'],
  ['schema.minLength', 'Payload string lower bound'],
  ['schema.maxLength', 'Payload string upper bound'],
  ['schema.minItems', 'Payload array lower bound'],
  ['schema.maxItems', 'Payload array upper bound'],
  ['schema.additionalProperties', 'Boolean map constraint without a child schema'],
  ['schema.not', 'Negated required-property constraint without nested fields'],
]);

function unknownValue(value: unknown): unknown {
  if (Array.isArray(value)) return ['unknown'];
  if (typeof value === 'object') return { unknown: true };
  if (typeof value === 'number') return -1;
  return 'unknown';
}

test('every field in the pinned route shapes is checked, indexed or explicitly harmless', () => {
  const doc: OpenAPI3 = parse(readFileSync(SPEC_FILE, 'utf8'));
  const sites = examples(doc);
  const result = { refused: 0, changed: 0, harmless: 0 };
  const missed: string[] = [];
  for (const [label, { kind, key, node, path, parent, slot }] of sites) {
    const index = (): string =>
      JSON.stringify(routeIndex({ ...doc, paths: { [path]: doc.paths![path]! }, webhooks: {} }).routes);
    const original = index();
    const saved = { ...node };
    const without = { ...saved };
    delete without[key];
    const mutations: Record<string, unknown> = {
      remove: without,
      type: { ...saved, [key]: null },
      value: { ...saved, [key]: unknownValue(saved[key]) },
      extra: { ...saved, unsupported: true },
      extension: { ...saved, 'x-aio-unknown': true },
      boolean: true,
      sibling: { $ref: '#/components/schemas/Order', unsupported: true },
    };
    if (kind === 'schema') mutations.wrapper = { allOf: [saved] };
    for (const [change, replacement] of Object.entries(mutations)) {
      parent[slot] = replacement;
      try {
        const changed = index() !== original;
        const missingSchema = change === 'remove' && key === 'schema';
        if (missingSchema || !['remove', 'value'].includes(change)) missed.push(`${label} ${change} at ${path}`);
        else if (changed) result.changed++;
        else if (harmless.has(label)) result.harmless++;
        else missed.push(`${label} ${change} at ${path}`);
      } catch (error) {
        assert.ok(
          error instanceof Error &&
            error.constructor === Error &&
            /unsupported|Correct the reference|path parameters|Unclassified|^Missing /.test(error.message),
          `${label} ${change}: ${String(error)}`,
        );
        result.refused++;
      } finally {
        parent[slot] = node;
      }
    }
  }
  const tried = result.refused + result.changed + result.harmless;
  console.info(
    `Route sweep: ${sites.size} fields, ${tried} mutations, ${result.refused} refused, ${result.changed} changed, ${result.harmless} harmless`,
  );
  assert.deepEqual(missed, []);
  assert.deepEqual([...new Set([...sites.values()].map(({ kind }) => kind))].sort(), [
    'body',
    'header',
    'media',
    'operation',
    'parameter',
    'path',
    'response',
    'schema',
    'security',
  ]);
  assert.ok(tried > 400);
});
