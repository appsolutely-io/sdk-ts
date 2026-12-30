import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readAliasManifest } from '../scripts/lib/alias.ts';
import { readPublished } from '../scripts/lib/registry.ts';
import { decideRelease } from '../scripts/lib/release.ts';
import { readManifest } from '../scripts/lib/spec.ts';
import { publishChecked } from '../scripts/publish.ts';

const root = mkdtempSync(join(tmpdir(), 'checked-packages-'));
after(() => rmSync(root, { recursive: true, force: true }));
const main = readManifest().name;
const alias = String(readAliasManifest().name);
const files = [join(root, 'main.tgz'), join(root, 'alias', 'alias.tgz')] as const;
mkdirSync(join(root, 'alias'));
writeFileSync(files[0], main);
writeFileSync(files[1], alias);

function registryPackage(url: string): string {
  if (url === 'https://registry.npmjs.org/@appsolutely-io%2fsdk') return main;
  assert.equal(url, 'https://registry.npmjs.org/@asly%2fsdk');
  return alias;
}

const states = ['absent', 'same', 'different', 'error'] as const;
type State = (typeof states)[number];

function metadata(name: string, version: string, state: State, newer: boolean): Response {
  if (state === 'error') return Response.json({ error: 'E404 in diagnostic text' }, { status: 503 });
  if (state === 'absent' && !newer) return Response.json({ error: 'Not found' }, { status: 404 });
  const versions: Record<string, unknown> = {};
  if (newer) versions['0.3.0-alpha'] = { name, version: '0.3.0-alpha' };
  if (state !== 'absent') {
    const bytes = state === 'same' ? name : 'different';
    const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
    versions[version] = { name, version, dist: { integrity } };
  }
  return Response.json({ name, versions });
}

for (const [version, tag] of [
  ['0.2.0-next.0', 'next'],
  ['0.2.0', 'latest'],
] as const) {
  for (const first of states) {
    for (const second of states) {
      for (const newer of ['neither', 'main', 'alias']) {
        test(`publish ${tag}: main=${first}, alias=${second}, newer=${newer}`, async () => {
          const calls: string[][] = [];
          const seen: string[] = [];
          const request = async (url: string, options: RequestInit): Promise<Response> => {
            assert.equal(options.redirect, 'error');
            assert.equal(options.cache, 'no-store');
            assert.ok(options.signal instanceof AbortSignal);
            const name = registryPackage(url);
            seen.push(name);
            return name === main
              ? metadata(name, version, first, newer === 'main')
              : metadata(name, version, second, newer === 'alias');
          };
          if (first === 'error' || second === 'error') {
            await assert.rejects(readPublished(request), /503/);
          } else {
            const [primary, secondary] = await readPublished(request);
            for (const recorded of [false, true]) {
              const decision = decideRelease({
                version,
                manifestVersion: version,
                aioTag: 'v0.7.0',
                pinTag: 'v0.7.0',
                headTags: recorded ? [`v${version}`] : [],
                versionTagged: recorded,
                aioTagContainsPin: true,
                published: [...primary.versions.keys()],
                aliasPublished: [...secondary.versions.keys()],
              });
              const count = Number(first !== 'absent') + Number(second !== 'absent');
              if (newer !== 'neither' || count > Number(recorded)) {
                assert.equal(decision.mode, 'refuse');
              } else {
                assert.deepEqual(decision, { mode: recorded ? 'publish-recorded' : 'release', distTag: tag });
              }
            }
          }
          seen.length = 0;
          const attempt = publishChecked(root, version, tag, request, (args) => calls.push(args));
          if (first === 'error' || second === 'error') {
            await assert.rejects(attempt, /503/);
          } else if (newer !== 'neither') {
            await assert.rejects(attempt, (error: Error) => {
              assert.match(error.message, /published 0\.3\.0-alpha.*choose a higher version/i);
              assert.doesNotMatch(error.message, /Re-run|dispatch/i);
              return true;
            });
          } else if (first === 'different' || second === 'different') {
            await assert.rejects(attempt, (error: Error) => {
              assert.match(error.message, /integrity.*Re-run failed jobs.*original run.*new version\.$/);
              assert.doesNotMatch(error.message, /dispatch/i);
              return true;
            });
          } else {
            await assert.doesNotReject(attempt);
            assert.deepEqual(seen.sort(), [main, alias].sort());
            const missing = files.filter((_, index) => [first, second][index] === 'absent');
            assert.deepEqual(
              calls,
              missing.map((file) => [
                'publish',
                file,
                '--provenance',
                '--access',
                'public',
                '--tag',
                tag,
                '--ignore-scripts',
              ]),
            );
            return;
          }
          assert.deepEqual(calls, []);
        });
      }
    }
  }
}

test('the publisher names the highest version across both packages before writing', async () => {
  const request = async (url: string): Promise<Response> => {
    const name = registryPackage(url);
    return metadata(name, name === main ? '0.2.1' : '0.3.0', 'same', false);
  };
  const calls: string[][] = [];
  const attempt = publishChecked(root, '0.2.0', 'latest', request, (args) => calls.push(args));
  await assert.rejects(attempt, {
    message: '0.2.0 is not newer than the published 0.3.0. Choose a higher version.',
  });
  assert.deepEqual(calls, []);
});

test('a failed alias write resumes from fresh metadata without repeating the main write', async () => {
  const version = '0.2.0';
  const calls: string[] = [];
  const request = async (url: string): Promise<Response> => {
    const name = registryPackage(url);
    if (name === main && calls.length > 0) return metadata(main, version, 'same', false);
    return Response.json({ name, versions: { '0.1.0': { name, version: '0.1.0' } } });
  };
  const attempt = () =>
    publishChecked(root, version, 'latest', request, (args) => {
      calls.push(args[1]!);
      if (calls.length === 2) throw new Error('alias write failed');
    });
  await assert.rejects(attempt(), /alias write failed/);
  await attempt();
  assert.deepEqual(calls, [files[0], files[1], files[1]]);
});

test('registry metadata distinguishes invalid shapes from an absent or unverified version', async () => {
  const version = '0.2.0';
  for (const [body, error] of [
    [null, /Invalid npm metadata/],
    [{ name: main, versions: null }, /Invalid npm metadata/],
    [{ name: main, versions: 'invalid' }, /Invalid npm metadata/],
    [{ name: main, versions: { [version]: null } }, /Invalid npm version metadata/],
    [
      { name: main, versions: { '0.1.0+build': { name: main, version: '0.1.0+build' } } },
      /Invalid npm version metadata/,
    ],
  ] as const) {
    await assert.rejects(
      readPublished(async (url) =>
        registryPackage(url) === main ? Response.json(body) : metadata(alias, version, 'absent', false),
      ),
      error,
    );
  }
  await assert.rejects(
    readPublished(async () => Response.json(null, { status: 404 })),
    /HTTP 404/,
  );
  const signals: AbortSignal[] = [];
  const packages = await readPublished(async (url, options) => {
    assert.ok(options.signal);
    signals.push(options.signal);
    const name = registryPackage(url);
    const entry = { name, version, dist: { integrity: 42 } };
    return Response.json({ name, versions: { [version]: entry } });
  });
  assert.equal(signals.length, 2);
  assert.ok(signals.every((signal) => signal.aborted));
  for (const pkg of packages) assert.deepEqual([...pkg.versions], [[version, undefined]]);
});

test('uncertain registry answers never authorize a write', async () => {
  const version = '0.2.0';
  for (const response of [
    new Response('not JSON'),
    Response.json({ error: 'Unauthorized' }, { status: 401 }),
    Response.json({ error: 'Not found' }),
    Response.json({ error: 'Unexpected response' }, { status: 404 }),
    Response.json(null),
    Response.json({ name: main, versions: { '0.1.0': null } }),
    Response.json({ name: main, versions: { '0.1.0': { name: main, version: '0.1.1' } } }),
    Response.json({ name: main, versions: { '0.1.0': { name: alias, version: '0.1.0' } } }),
    Response.json({ name: main, versions: null }),
    Response.json({ name: main, versions: [] }),
    Response.json({ name: alias, versions: {} }),
    Response.json({ name: main, versions: { [version]: { name: main, version } } }),
  ]) {
    const calls: string[][] = [];
    const request = async (url: string) =>
      registryPackage(url) === main ? response : metadata(alias, version, 'absent', false);
    await assert.rejects(publishChecked(root, version, 'latest', request, (args) => calls.push(args)));
    assert.deepEqual(calls, []);
  }
});

test('the publish job refuses a missing or mismatched tag and a missing or extra tarball before either write', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'incomplete-'));
  try {
    const request = async () => Response.json({ error: 'Not found' }, { status: 404 });
    const calls: string[][] = [];
    const attempt = (cwd: string, tag: string) =>
      publishChecked(cwd, '0.2.0', tag, request, (args) => calls.push(args));
    for (const tag of ['', 'next', 'other']) await assert.rejects(attempt(root, tag), /dist-tag/);
    writeFileSync(join(directory, 'main.tgz'), main);
    mkdirSync(join(directory, 'alias'));
    await assert.rejects(attempt(directory, 'latest'), /one tarball/);
    for (const file of ['a.tgz', 'b.tgz']) writeFileSync(join(directory, 'alias', file), alias);
    await assert.rejects(attempt(directory, 'latest'), /one tarball/);
    assert.deepEqual(calls, []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
