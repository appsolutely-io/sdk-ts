import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { generatedFiles, generatedDrift } from '../scripts/lib/generate.ts';
import { spawnSync } from 'node:child_process';
import { transpileModule, ModuleKind } from 'typescript';
import { stringify } from 'yaml';
import { parseSpec } from '../scripts/lib/parse.ts';
import type { OpenAPI3 } from 'openapi-typescript';
import { GENERATED_FILE, RELEASE_TAG, SPEC_FILE, aioRepository, pinMismatch, readPin } from '../scripts/lib/spec.ts';

test('the committed document is the one the pin records', () => {
  assert.equal(pinMismatch(readPin(), readFileSync(SPEC_FILE, 'utf8')), null);
});

test('the pin names a full commit and, when it has one, a final release tag', () => {
  const pin = readPin();

  assert.match(pin.commit, /^[0-9a-f]{40}$/);
  assert.ok(pin.tag === null || RELEASE_TAG.test(pin.tag), `unexpected tag ${String(pin.tag)}`);
});

test('the committed client types are what the committed document generates', async () => {
  assert.equal(await generatedDrift(readFileSync(SPEC_FILE, 'utf8')), null);
});

async function generatedModule(document: OpenAPI3) {
  const generated = (await generatedFiles(stringify(document, { aliasDuplicateObjects: false }))).get(GENERATED_FILE);
  assert.ok(generated);
  const { outputText } = transpileModule(generated, { compilerOptions: { module: ModuleKind.ESNext } });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}

async function registry(
  paths: Record<string, unknown>,
  name: 'keyedOperations' | 'notModifiedOperations',
  parameters: Record<string, unknown> = {},
) {
  const document = parseSpec(readFileSync(SPEC_FILE, 'utf8'));
  Object.assign(document.paths!, paths);
  Object.assign(document.components!.parameters!, parameters);
  const module = await generatedModule(document);
  const entries = Object.entries(module[name]);
  const keys = entries.map(([key]) => key);
  assert.deepEqual(keys, [...keys].sort());
  return Object.fromEntries(entries.filter(([key]) => Object.hasOwn(paths, key.split(' ')[1]!)));
}

test('generation includes only effective required idempotency headers in a stable runtime registry', async () => {
  const key = { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } };
  const responses = { 204: { description: 'Accepted' } };
  const paths = {
    '/inherited/{id}': {
      parameters: [key, { name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      post: { responses },
      delete: { parameters: [{ ...key, name: 'idempotency-key', required: false }], responses },
    },
    '/direct': { patch: { parameters: [key], responses } },
    '/referenced': { put: { parameters: [{ $ref: '#/components/parameters/Key' }], responses } },
    '/optional': { post: { parameters: [{ ...key, required: false }], responses } },
    '/query': { post: { parameters: [{ ...key, in: 'query' }], responses } },
    '/plain': { get: { responses } },
  };
  assert.deepEqual(await registry(paths, 'keyedOperations', { Key: key }), {
    'PATCH /direct': true,
    'POST /inherited/{id}': true,
    'PUT /referenced': true,
  });
});

test('the conditional registry includes every method outside the indexed prefix', async () => {
  const responses = { 200: { description: 'Changed' }, 304: { description: 'Unchanged' } };
  const paths = {
    '/z': { get: { responses }, post: { responses: { 204: { description: 'Accepted' } } } },
    '/plain': { get: { responses: { 200: { description: 'Read' } } } },
    '/a': { head: { responses }, options: { responses }, trace: { responses } },
  };
  assert.deepEqual(await registry(paths, 'notModifiedOperations'), {
    'GET /z': true,
    'HEAD /a': true,
    'OPTIONS /a': true,
    'TRACE /a': true,
  });
});

test('generation preserves empty registries when the pin has no keyed or conditional operations', async () => {
  const document: OpenAPI3 = parseSpec(readFileSync(SPEC_FILE, 'utf8'));
  for (const item of Object.values(document.paths!)) {
    if ('$ref' in item) continue;
    for (const method of ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const) {
      const op = item[method];
      if (!op || '$ref' in op) continue;
      if (op.responses) delete op.responses['304'];
      for (const parameter of op.parameters ?? []) {
        if ('in' in parameter && parameter.in === 'header' && parameter.name === 'Idempotency-Key')
          parameter.required = false;
      }
    }
  }
  const module = await generatedModule(document);
  assert.deepEqual(module.keyedOperations, {});
  assert.deepEqual(module.notModifiedOperations, {});
});

test('a newly documented keyed operation generates a buildable client that supplies its key', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const work = mkdtempSync(join(tmpdir(), 'sdk-generation-'));
  try {
    for (const path of ['src', 'scripts', 'spec', 'package.json', 'tsconfig.json', 'tsconfig.build.json']) {
      cpSync(join(root, path), join(work, path), { recursive: true });
    }
    symlinkSync(join(root, 'node_modules'), join(work, 'node_modules'), 'dir');
    const document = parseSpec(readFileSync(SPEC_FILE, 'utf8'));
    document.paths!['/api/v1/example-writes/{id}'] = {
      post: {
        operationId: 'createExampleWrite',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
        ],
        responses: { 204: { description: 'Accepted' } },
      },
    };
    writeFileSync(join(work, 'spec/openapi.yaml'), stringify(document));
    const stale = join(work, 'src/generated/obsolete.ts');
    for (const args of [
      ['scripts/generate.ts'],
      [join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.build.json'],
      [
        '--input-type=module',
        '-e',
        `import assert from 'node:assert/strict';
import { createClient } from './dist/index.js';
const keys = [];
const client = createClient({ baseUrl: 'https://example.test', fetch: async (request) => {
  keys.push(request.headers.get('Idempotency-Key'));
  return new Response(null, { status: 204 });
} });
await client.POST('/api/v1/example-writes/{id}', { params: { path: { id: 'example' } } });
await client.POST('/api/v1/example-writes/{id}', { params: { path: { id: 'example' }, header: { 'Idempotency-Key': 'own-key' } } });
assert.match(keys[0], /^[0-9a-f-]{36}$/);
assert.equal(keys[1], 'own-key');`,
      ],
    ]) {
      if (args[0] === '--input-type=module') {
        // The browser entry must load without the server route index, even through transitive imports.
        assert.equal(existsSync(join(work, 'dist/generated/routes.js')), false);
      }
      const result = spawnSync(process.execPath, args, { cwd: work, encoding: 'utf8' });
      assert.equal(result.status, 0, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
      if (args[0] === 'scripts/generate.ts') {
        writeFileSync(join(work, 'src/generated/.DS_Store'), 'metadata');
        const clean = spawnSync(process.execPath, ['scripts/generate.ts', '--check'], { cwd: work, encoding: 'utf8' });
        assert.equal(clean.status, 0, clean.stderr);
        writeFileSync(stale, 'export {};\n');
        const check = spawnSync(process.execPath, ['scripts/generate.ts', '--check'], { cwd: work, encoding: 'utf8' });
        assert.equal(check.status, 1);
        assert.match(check.stderr, /obsolete\.ts/);
        rmSync(stale);
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('the aio repository comes from AIO_REPOSITORY, as owner/name', () => {
  assert.equal(aioRepository({ AIO_REPOSITORY: ' example/aio ' }), 'example/aio');
});

test('an unset or malformed AIO_REPOSITORY is refused with what to set', () => {
  assert.throws(() => aioRepository({}), /AIO_REPOSITORY/);
  assert.throws(() => aioRepository({ AIO_REPOSITORY: 'aio' }), /owner\/name/);
  assert.throws(() => aioRepository({ AIO_REPOSITORY: 'a/b/c' }), /owner\/name/);
});

test('no tracked file names the organisation the aio repository is kept in', () => {
  const organisation = ['appsolutely', 'io'].join('');
  // A hook can export git's own variables; drop them so the search reads this checkout.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const search = spawnSync('git', ['grep', '-l', '-i', '-F', organisation], { encoding: 'utf8', env });

  assert.equal(search.status, 1, `named in: ${search.stdout.trim()}`);
});
