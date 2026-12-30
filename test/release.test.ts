import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import {
  compareVersions,
  decideRelease,
  newestRelease,
  parsePublishedVersions,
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

test('a version npm already has is refused, recorded or not', () => {
  const published = ['0.1.0', '0.2.0'];

  assert.equal(decideRelease(state({ published })).mode, 'refuse');
  assert.equal(
    decideRelease(state({ manifestVersion: '0.2.0', pinTag: 'v0.7.0', headTags: ['v0.2.0'], published })).mode,
    'refuse',
  );
});

test('a version already tagged at another commit is refused, not regenerated', () => {
  const movedOn = state({ aioTag: 'v0.6.0', version: '0.1.5', manifestVersion: '0.1.5', versionTagged: true });

  assert.match(JSON.stringify(decideRelease(movedOn)), /already tagged/);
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
  assert.equal(decideRelease({ ...recorded, published: [version] }).mode, 'refuse');
  assert.equal(decideRelease({ ...recorded, published: ['0.2.0-next.1'] }).mode, 'refuse');
});

test('the decision CLI writes the mode and dist-tag without a registry or checkout', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'sdk-release-'));
  try {
    cpSync('scripts', join(cwd, 'scripts'), { recursive: true });
    const spec = { tag: 'v0.7.0', commit: 'a'.repeat(40) };
    const manifest = { type: 'module', name: 'fixture', version: '0.2.0-next.0', appsolutely: { spec } };
    writeFileSync(join(cwd, 'package.json'), JSON.stringify(manifest));
    writeFileSync(join(cwd, 'npm'), '#!/bin/sh\n[ "$1" = view ] || exit 1\necho "[]"\n', { mode: 0o755 });
    writeFileSync(join(cwd, 'git'), '#!/bin/sh\nif [ "$2" = --points-at ]; then echo v0.2.0-next.0; fi\n', {
      mode: 0o755,
    });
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

test('both tarballs receive the dist-tag selected by the release decision', () => {
  const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8')) as {
    jobs: {
      release: { outputs?: { dist_tag: string }; steps: { id?: string; run?: string }[] };
      publish: { needs: string; steps: { run?: string; env?: { DIST_TAG: string } }[] };
    };
  };
  const { release, publish } = workflow.jobs;
  assert.match(release.steps.find((step) => step.id === 'decide')?.run ?? '', /pnpm release:decide/);
  assert.equal(release.outputs?.dist_tag, '${{ steps.decide.outputs.dist_tag }}');
  assert.equal(publish.needs, 'release');
  const steps = publish.steps.filter((step) => step.run?.includes('npm publish'));
  assert.equal(steps.length, 1);
  const [step] = steps;
  assert.ok(step?.run);
  assert.equal(step.env?.DIST_TAG, '${{ needs.release.outputs.dist_tag }}');
  assert.match(step.run, /case "\$DIST_TAG" in\s+next\|latest\) ;;\s+\*\).*exit 1 ;;/);
  assert.match(step.run, /for directory in \.release \.release\/alias; do\s+set -- "\$directory"\/\*\.tgz/);
  assert.match(step.run, /npm publish "\$1" --provenance --access public --tag "\$DIST_TAG" --ignore-scripts\s+done/);
});

test('a recorded version whose pin names a different aio release is refused rather than published', () => {
  const mismatched = state({ manifestVersion: '0.2.0', pinTag: 'v0.6.0', headTags: ['v0.2.0'] });

  assert.equal(decideRelease(mismatched).mode, 'refuse');
});

test('npm view output reads as a list whether npm printed one version or several', () => {
  assert.deepEqual(parsePublishedVersions('"0.1.0"'), ['0.1.0']);
  assert.deepEqual(parsePublishedVersions('["0.1.0","0.2.0"]'), ['0.1.0', '0.2.0']);
});

test('the watch is red only for a release the pin is behind', () => {
  const never = () => false;
  const always = () => true;

  assert.equal(watchVerdict([], 'v0.6.0', never).ok, false);
  assert.equal(watchVerdict(['v0.6.0', 'v0.7.0'], 'v0.6.0', never).ok, false);
  assert.equal(watchVerdict(['v0.6.0', 'v0.7.0-rc.1'], 'v0.6.0', never).ok, true);
  assert.equal(watchVerdict(['v0.6.0'], null, never).ok, true);
  assert.equal(watchVerdict(['v0.6.0'], null, always).ok, false);
});
