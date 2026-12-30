import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import {
  compareVersions,
  decideRelease,
  newestRelease,
  watchVerdict,
  type ReleaseState,
} from '../scripts/lib/release.ts';

test('versions compare numerically, not as text', () => {
  assert.ok(compareVersions('v0.10.0', 'v0.9.9') > 0);
  assert.ok(compareVersions('1.0.0', '1.0.0') === 0);
  assert.ok(compareVersions('0.1.0', '0.1.1') < 0);
});

test('the newest final release ignores pre-releases and anything that is not a version tag', () => {
  assert.equal(newestRelease(['v0.9.0', 'v0.10.0', 'v0.11.0-rc.1', 'nightly', 'v0.2.0']), 'v0.10.0');
  assert.equal(newestRelease(['nightly']), null);
});

const state = (overrides: Partial<ReleaseState>): ReleaseState => ({
  aioTag: 'v0.7.0',
  version: '0.2.0',
  manifestVersion: '0.1.0',
  pinTag: 'v0.6.0',
  headTags: [],
  published: ['0.1.0'],
  aliasPublished: ['0.1.0'],
  aioTagContainsPin: true,
  versionTagged: false,
  ...overrides,
});

test('a newer aio release with a higher package version is released', () => {
  assert.deepEqual(decideRelease(state({})), { mode: 'release', distTag: 'latest' });
});

test('the first release publishes the version the manifest already holds, from an untagged pin', () => {
  const first = state({ version: '0.1.0', pinTag: null, published: [] });
  assert.deepEqual(decideRelease(first), { mode: 'release', distTag: 'latest' });
});

test('a run that recorded its release but did not publish it publishes the recorded commit', () => {
  const recorded = state({ manifestVersion: '0.2.0', pinTag: 'v0.7.0', headTags: ['v0.2.0'] });

  assert.deepEqual(decideRelease(recorded), { mode: 'publish-recorded', distTag: 'latest' });
});

test('a version published under both names is refused, recorded or not', () => {
  const published = ['0.1.0', '0.2.0'];

  assert.equal(decideRelease(state({ published, aliasPublished: published })).mode, 'refuse');
  const recorded = state({
    manifestVersion: '0.2.0',
    pinTag: 'v0.7.0',
    headTags: ['v0.2.0'],
    published,
    aliasPublished: published,
  });
  assert.equal(decideRelease(recorded).mode, 'refuse');
});

test('a version already tagged at another commit is refused, not regenerated', () => {
  const movedOn = state({ aioTag: 'v0.6.0', version: '0.1.5', manifestVersion: '0.1.5', versionTagged: true });

  const result = decideRelease(movedOn);
  assert.equal(result.mode, 'refuse');
  assert.match(result.reason, /already tagged at another commit; choose a new version/);
});

test('an aio tag older than the pin is refused', () => {
  assert.equal(decideRelease(state({ aioTag: 'v0.5.0' })).mode, 'refuse');
});

test('the pinned aio tag again releases a fix to the client alone', () => {
  assert.deepEqual(decideRelease(state({ aioTag: 'v0.6.0' })), { mode: 'release', distTag: 'latest' });
});

test('an aio release that does not contain the pinned commit is refused, so a release never loses document fixes', () => {
  assert.equal(decideRelease(state({ pinTag: null, aioTagContainsPin: false })).mode, 'refuse');
});

test('a package version that does not move forward is refused', () => {
  assert.equal(decideRelease(state({ version: '0.0.9' })).mode, 'refuse');
  assert.equal(
    decideRelease(state({ version: '0.1.5', manifestVersion: '0.1.0', published: ['0.1.0', '0.2.0'] })).mode,
    'refuse',
  );
});

test('only final aio tags can supply either kind of package release', () => {
  assert.equal(decideRelease(state({ aioTag: 'v0.7.0-rc.1' })).mode, 'refuse');
  assert.equal(decideRelease(state({ aioTag: '0.7.0' })).mode, 'refuse');
  assert.equal(decideRelease(state({ aioTag: 'v0.7.0-rc.1', version: '0.2.0-next.0' })).mode, 'refuse');
});

test('package precedence follows SemVer before and across final versions', () => {
  const ordered = [
    '0.2.0-1',
    '0.2.0-10',
    '0.2.0-A',
    '0.2.0-alpha',
    '0.2.0-alpha.1',
    '0.2.0-alpha.beta',
    '0.2.0-next.9',
    '0.2.0-next.10',
    '0.2.0-rc-1',
    '0.2.0-rc-10',
    '0.2.0-rc-2',
    '0.2.0',
    '0.2.1-next.0',
  ];
  for (const [i, left] of ordered.entries()) {
    for (const [j, right] of ordered.entries()) {
      assert.equal(Math.sign(compareVersions(left, right)), Math.sign(i - j), `${left} vs ${right}`);
    }
  }
});

test('pre-releases use next even for a client-only change or the first untagged manifest', () => {
  for (const version of ['0.2.0-next.0', '0.2.0-beta.1', '0.2.0-0', '0.2.0-x-y.01a']) {
    const expected = { mode: 'release', distTag: 'next' };
    assert.deepEqual(decideRelease(state({ version, aioTag: 'v0.6.0' })), expected);
    const first = state({ version, manifestVersion: version, pinTag: null, published: [] });
    assert.deepEqual(decideRelease(first), expected);
  }
});

test('package versions must be canonical without a tag prefix or build metadata', () => {
  for (const version of [
    'v0.2.0',
    '00.2.0',
    '0.02.0',
    '0.2.00-next.1',
    '0.2.0-',
    '0.2.0-.1',
    '0.2.0-next.',
    '0.2.0-next..1',
    '0.2.0-next.01',
    '0.2.0-rc_1',
    '0.2.0-next.1+build',
    '0.2.0+build',
    '0.2.0-next.1\n',
  ]) {
    assert.equal(decideRelease(state({ version })).mode, 'refuse', version);
  }
});

test('neither a recorded nor a published pre-release can be rolled back', () => {
  const version = '0.2.0-next.0';
  for (const newer of ['0.2.0-next.1', '0.2.0', '0.3.0-alpha']) {
    assert.equal(decideRelease(state({ version, manifestVersion: newer })).mode, 'refuse');
    assert.equal(decideRelease(state({ version, published: [newer, '0.1.0'] })).mode, 'refuse');
  }
  const prior = '0.2.0-next.9';
  for (const version of ['0.2.0-next.10', '0.2.0']) {
    assert.equal(decideRelease(state({ version, manifestVersion: prior, published: [prior] })).mode, 'release');
  }
});

test('a recorded pre-release retries on next only for the same pin and before newer publications', () => {
  const version = '0.2.0-next.0';
  const recorded = state({
    version,
    manifestVersion: version,
    headTags: [`v${version}`],
    pinTag: 'v0.7.0',
    versionTagged: true,
  });
  assert.deepEqual(decideRelease(recorded), { mode: 'publish-recorded', distTag: 'next' });
  assert.equal(decideRelease({ ...recorded, pinTag: 'v0.6.0' }).mode, 'refuse');
  assert.equal(decideRelease({ ...recorded, headTags: [] }).mode, 'refuse');
  assert.equal(decideRelease({ ...recorded, published: [version], aliasPublished: [version] }).mode, 'refuse');
  assert.equal(decideRelease({ ...recorded, published: ['0.2.0-next.1'] }).mode, 'refuse');
});

test('the decision CLI writes the mode and dist-tag without a registry or checkout', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'sdk-release-'));
  try {
    cpSync('scripts', join(cwd, 'scripts'), { recursive: true });
    const spec = { tag: 'v0.7.0', commit: 'a'.repeat(40) };
    const manifest = { type: 'module', name: 'fixture', version: '0.2.0-next.0', appsolutely: { spec } };
    writeFileSync(join(cwd, 'package.json'), JSON.stringify(manifest));
    writeFileSync(
      join(cwd, 'scripts/lib/registry.ts'),
      `export async function readPublished() {
        return [{ versions: new Map() }, { versions: new Map([['0.2.0-next.0', {}]]) }];
      }`,
    );
    writeFileSync(join(cwd, 'npm'), '#!/bin/sh\n[ "$1" = view ] || exit 1\necho "[]"\n', { mode: 0o755 });
    writeFileSync(join(cwd, 'git'), '#!/bin/sh\nif [ "$2" = --points-at ]; then echo v0.2.0-next.0; fi\n', {
      mode: 0o755,
    });
    const older = ['scripts/release-decide.ts', '--aio', '.', '--aio-tag', spec.tag, '--version', '0.1.9'];
    const refusal = spawnSync(process.execPath, older, { cwd, env: { PATH: cwd }, encoding: 'utf8' });
    assert.equal(refusal.status, 1);
    assert.match(refusal.stderr, /published 0.2.0-next.0/);
    for (const [version, mode, tag] of [
      ['0.2.0-next.0', 'publish-recorded', 'next'],
      ['0.2.0-next.1', 'release', 'next'],
      ['0.2.0', 'release', 'latest'],
    ] as const) {
      const output = join(cwd, version);
      const args = ['scripts/release-decide.ts', '--aio', '.', '--aio-tag', spec.tag, '--version', version];
      execFileSync(process.execPath, args, { cwd, env: { PATH: cwd, GITHUB_OUTPUT: output } });
      assert.equal(readFileSync(output, 'utf8'), `mode=${mode}\ndist_tag=${tag}\n`);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('the serialized publish job uses the checked helper and the selected dist-tag without installing dependencies', () => {
  type Step = { id?: string; run?: string; uses?: string; env?: { DIST_TAG: string; VERSION: string } };
  const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8')) as {
    concurrency: { group: string; 'cancel-in-progress': boolean };
    jobs: {
      release: { outputs: { dist_tag: string }; steps: Step[] };
      publish: { needs: string; steps: Step[] };
    };
  };
  assert.deepEqual(workflow.concurrency, { group: 'release', 'cancel-in-progress': false });
  const { release, publish } = workflow.jobs;
  assert.match(release.steps.find((step) => step.id === 'decide')?.run ?? '', /pnpm release:decide/);
  assert.equal(release.outputs.dist_tag, '${{ steps.decide.outputs.dist_tag }}');
  assert.equal(publish.needs, 'release');
  const upload = release.steps.findIndex((step) => step.uses?.startsWith('actions/upload-artifact'));
  assert.ok(upload > 0);
  const prepare = release.steps
    .slice(0, upload)
    .map((step) => step.run)
    .join('\n');
  assert.match(prepare, /git archive .*scripts\/publish\.ts.*\| tar -x -C \.release/);
  const commands = publish.steps.filter((step) => step.run);
  assert.deepEqual(
    commands.map((step) => step.run),
    ['node .release/scripts/publish.ts'],
  );
  assert.equal(commands[0]?.env?.DIST_TAG, '${{ needs.release.outputs.dist_tag }}');
  assert.equal(commands[0]?.env?.VERSION, '${{ inputs.version }}');
});

test('a recorded version whose pin names a different aio release is refused rather than published', () => {
  const mismatched = state({ manifestVersion: '0.2.0', pinTag: 'v0.6.0', headTags: ['v0.2.0'] });

  assert.equal(decideRelease(mismatched).mode, 'refuse');
});

test('large numeric identifiers retain their full precision', () => {
  assert.ok(compareVersions('0.2.0-next.10000000000000000', '0.2.0-next.10000000000000001') < 0);
});

test('set-version refuses invalid pre-release numbers without writing either manifest', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'sdk-version-'));
  try {
    cpSync('scripts', join(cwd, 'scripts'), { recursive: true });
    const manifests = ['package.json', 'packages/asly-sdk/package.json'];
    for (const file of manifests) cpSync(file, join(cwd, file));
    const result = spawnSync(process.execPath, ['scripts/set-version.ts', '0.2.0-next.01'], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage: pnpm set-version/);
    for (const file of manifests) assert.deepEqual(readFileSync(join(cwd, file)), readFileSync(file));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const [version, distTag] of [
  ['0.2.0-next.0', 'next'],
  ['0.2.0', 'latest'],
] as const) {
  for (const recorded of [false, true]) {
    for (const main of [false, true]) {
      for (const alias of [false, true]) {
        for (const newer of ['neither', 'main', 'alias']) {
          test(`dispatch ${distTag}: recorded=${recorded}, main=${main}, alias=${alias}, newer=${newer}`, () => {
            const versions = (present: boolean, name: string) => [
              ...(present ? [version] : []),
              ...(newer === name ? ['0.3.0-alpha'] : []),
            ];
            const decision = decideRelease(
              state({
                version,
                manifestVersion: version,
                headTags: recorded ? [`v${version}`] : [],
                versionTagged: recorded,
                pinTag: 'v0.7.0',
                published: versions(main, 'main'),
                aliasPublished: versions(alias, 'alias'),
              }),
            );
            if (newer !== 'neither' || (main && alias) || (!recorded && (main || alias))) {
              assert.equal(decision.mode, 'refuse');
            } else {
              assert.deepEqual(decision, { mode: recorded ? 'publish-recorded' : 'release', distTag });
            }
          });
        }
      }
    }
  }
}

test('the watch is red only for a release the pin is behind', () => {
  const never = () => false;
  const always = () => true;

  assert.equal(watchVerdict([], 'v0.6.0', never).ok, false);
  assert.equal(watchVerdict(['v0.6.0', 'v0.7.0'], 'v0.6.0', never).ok, false);
  assert.equal(watchVerdict(['v0.6.0', 'v0.7.0-rc.1'], 'v0.6.0', never).ok, true);
  assert.equal(watchVerdict(['v0.6.0'], null, never).ok, true);
  assert.equal(watchVerdict(['v0.6.0'], null, always).ok, false);
});
