import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { generatedFiles } from '../scripts/lib/generate.ts';
import { validateDocument } from '../scripts/lib/validate.ts';
import { SPEC_FILE } from '../scripts/lib/spec.ts';

const minimal = (operation: string) => `openapi: 3.1.0
info: { title: t, version: v1 }
paths:
  /api/v1/things:
    get:
      operationId: listThings
${operation}      responses:
        '200': { description: ok }
`;

test('the pinned document passes the OpenAPI 3.1 schema', async () => {
  assert.deepEqual(await validateDocument(readFileSync(SPEC_FILE, 'utf8')), []);
});

test('a minimal 3.1 document passes', async () => {
  assert.deepEqual(await validateDocument(minimal('')), []);
});

test('an empty parameter list written as a map is refused', async () => {
  const errors = await validateDocument(minimal('      parameters: {}\n'));

  assert.notDeepEqual(errors, []);
});

test('a 3.0 document is refused, since the client is generated from 3.1 semantics', async () => {
  const errors = await validateDocument(minimal('').replace('3.1.0', '3.0.3'));

  assert.deepEqual(errors, ['openapi is 3.0.3; this package generates from OpenAPI 3.1 documents only']);
});

test('a document that is not YAML is refused', async () => {
  const errors = await validateDocument('openapi: [unclosed');

  assert.equal(errors.length, 1);
});

for (const key of ['200', 'true', 'null']) {
  test(`validation and generation reject string-equivalent YAML keys (${key}) with a location`, async () => {
    const text = `responses:\n  '${key}': first\n  ${key}: second\n`;
    const duplicate = /unique.*line 3, column 3/s;
    assert.match((await validateDocument(text)).join('\n'), duplicate);
    await assert.rejects(generatedFiles(text), duplicate);
  });
}

for (const [name, source, issue] of [
  ['legacy directive', '%YAML 1.1\n---\nx: yes', /YAML 1.2/],
  ['sequence key', '? [a, b]\n: value', /collection key/],
  ['map key', '? {a: b}\n: value', /collection key/],
  ['null key', 'null: value', /key/],
  ['boolean key', 'false: value', /key/],
  ['noncanonical key', '0x10: value', /key/],
  ['merge key', '<<: {responses: {}}', /merge/],
  ['prototype key', '__proto__: {}', /__proto__/],
  ['anchor', 'x: &copy {}', /anchor/],
  ['alias', 'x: *copy', /Unsupported YAML alias/],
  ['explicit tag', 'x: !!str 200', /tag/],
  ['unknown tag', 'x: !custom value', /Unresolved tag/],
  ['multiple documents', 'x: 1\n---\nx: 2', /multiple documents/i],
  ['non-finite number', 'x: .inf', /number/],
  ['unsafe integer', 'x: 9007199254740993', /number/],
] as const) {
  test(`refuses YAML ${name} before conversion`, async () => {
    assert.match((await validateDocument(source)).join('\n'), issue);
  });
}
