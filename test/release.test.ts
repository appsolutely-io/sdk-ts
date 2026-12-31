import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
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
  const first = state({ version: '0.1.0', pinTag: null, published: [], aliasPublished: [] });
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

test('a stale release names the highest version published under either package name', () => {
  for (const packages of [
    { published: ['0.2.9', '0.2.10'], aliasPublished: [] },
    { published: ['0.2.9'], aliasPublished: ['0.2.10'] },
    { published: ['0.2.10'], aliasPublished: ['0.2.9'] },
  ]) {
    const result = decideRelease(state(packages));
    assert.equal(result.mode, 'refuse');
    assert.match(result.reason, /published 0\.2\.10\. Choose a higher version$/);
  }
});

test('a version already tagged at another commit is refused, not regenerated', () => {
  const movedOn = state({ aioTag: 'v0.6.0', version: '0.1.5', manifestVersion: '0.1.5', versionTagged: true });

  const result = decideRelease(movedOn);
  assert.equal(result.mode, 'refuse');
  assert.match(result.reason, /already tagged at another commit.*Re-run failed jobs.*original run.*new version/);
  assert.match(
    result.reason,
    /dispatch again with the same inputs.*recorded commit.*tip of the default branch.*package is missing/i,
  );
});

test('a stale run cannot resume a superseded or complete publication by dispatching again', () => {
  const tagged = state({ versionTagged: true, published: ['0.2.0'] });
  for (const partial of [tagged, { ...tagged, published: [], aliasPublished: tagged.published }]) {
    const result = decideRelease(partial);
    assert.equal(result.mode, 'refuse');
    assert.match(result.reason, /dispatch again with the same inputs/i);
  }
  const complete = decideRelease({ ...tagged, aliasPublished: ['0.2.0'] });
  assert.equal(complete.mode, 'refuse');
  assert.match(complete.reason, /already on npm/);
  assert.doesNotMatch(complete.reason, /Re-run|dispatch/i);
  const stale = decideRelease({ ...tagged, aliasPublished: ['0.2.1'] });
  assert.equal(stale.mode, 'refuse');
  assert.match(stale.reason, /published 0\.2\.1.*choose a higher version/i);
  assert.doesNotMatch(stale.reason, /Re-run|dispatch/i);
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
    const first = state({ version, manifestVersion: version, pinTag: null, published: [], aliasPublished: [] });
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
  assert.equal(decideRelease({ ...recorded, manifestVersion: '0.1.0' }).mode, 'refuse');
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
    function registry(main: string): void {
      writeFileSync(
        join(cwd, 'scripts/lib/registry.ts'),
        `export async function readPublished() {
          return [{ versions: new Map([['${main}', {}]]) }, { versions: new Map([['0.2.0-next.0', {}]]) }];
        }`,
      );
    }
    registry('0.1.0');
    writeFileSync(
      join(cwd, 'git'),
      `#!/bin/sh
case "$2" in
  --points-at) echo v0.2.0-next.0 ;;
  --list) if [ "$3" = v0.2.1 ]; then echo "$3"; fi ;;
  missing) exit 1 ;;
esac
`,
      { mode: 0o755 },
    );
    const older = ['scripts/release-decide.ts', '--aio', '.', '--aio-tag', spec.tag, '--version', '0.1.9'];
    for (const index of [1, 3, 5]) {
      const incomplete = older.filter((_, i) => i !== index && i !== index + 1);
      const result = spawnSync(process.execPath, incomplete, { cwd, env: { PATH: cwd }, encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Usage: pnpm release:decide/);
    }
    for (const [checkout, version, reason] of [
      ['.', '0.1.9', /published 0\.2\.0-next\.0.*choose a higher version/i],
      ['.', '0.2.1', /already tagged/],
      ['missing', '0.2.0', /does not contain the pinned commit/],
    ] as const) {
      const args = ['scripts/release-decide.ts', '--aio', checkout, '--aio-tag', spec.tag, '--version', version];
      const refusal = spawnSync(process.execPath, args, { cwd, env: { PATH: cwd }, encoding: 'utf8' });
      assert.equal(refusal.status, 1);
      assert.match(refusal.stderr, reason);
      assert.doesNotMatch(refusal.stderr, /\.\./);
      assert.ok(refusal.stderr.trimEnd().endsWith('.'));
    }
    for (const [version, mode, tag] of [
      ['0.2.0-next.0', 'publish-recorded', 'next'],
      ['0.2.0-next.1', 'release', 'next'],
      ['0.2.0', 'release', 'latest'],
    ] as const) {
      const output = join(cwd, version);
      const args = ['scripts/release-decide.ts', '--aio', '.', '--aio-tag', spec.tag, '--version', version];
      if (mode === 'publish-recorded') {
        const local = spawnSync(process.execPath, args, { cwd, env: { PATH: cwd }, encoding: 'utf8' });
        assert.equal(local.status, 0, local.stderr);
        assert.match(local.stdout, /Release mode: publish-recorded/);
      }
      const result = spawnSync(process.execPath, args, {
        cwd,
        env: { PATH: cwd, GITHUB_OUTPUT: output },
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(output, 'utf8'), `mode=${mode}\ndist_tag=${tag}\n`);
    }
    registry('0.3.0');
    const args = ['scripts/release-decide.ts', '--aio', '.', '--aio-tag', spec.tag, '--version', '0.2.0'];
    const newerMain = spawnSync(process.execPath, args, { cwd, env: { PATH: cwd }, encoding: 'utf8' });
    assert.equal(newerMain.status, 1, 'A newer main package must block release');
    assert.match(newerMain.stderr, /published 0\.3\.0.*choose a higher version/i);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

interface Step {
  id?: string;
  shell?: string;
  if?: string;
  'continue-on-error'?: boolean;
  run?: string;
  uses?: string;
  with?: { name: string; path: string; 'include-hidden-files'?: boolean; 'if-no-files-found'?: string };
  env?: Record<string, string>;
}

const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8')) as {
  concurrency: { group: string; 'cancel-in-progress': boolean };
  jobs: {
    release: { if: string; outputs: { dist_tag: string }; steps: Step[] };
    publish: { needs: string; 'runs-on': string; permissions: Record<string, string>; steps: Step[] };
  };
};
const { release, publish } = workflow.jobs;
const upload = release.steps.find((step) => step.uses?.startsWith('actions/upload-artifact'))?.with;

test('only the default branch can upload packages after all release checks pass', () => {
  assert.equal(release.if, "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)");
  assert.ok(upload);
  const beforeUpload = release.steps.slice(
    0,
    release.steps.findIndex((step) => step.with === upload),
  );
  const checks = beforeUpload.map((step) =>
    step.if === undefined && !step['continue-on-error'] ? (step.run?.split(' && ') ?? []) : [],
  );
  const verify = checks.findIndex((commands) => commands.includes('pnpm verify'));
  assert.ok(verify >= 0, 'Missing required check before upload: pnpm verify');
  for (const command of ['pnpm generate', 'pnpm set-version "$VERSION"']) {
    const index = beforeUpload.findIndex(({ run }) => run?.split('\n').includes(command));
    assert.ok(index >= 0 && index < verify, `Expected ${command} before pnpm verify`);
  }
  for (const check of ['pnpm check:publishable --aio-tag "$AIO_TAG"', 'node scripts/check-alias.ts']) {
    assert.ok(
      checks.some((commands) => commands.includes(check)),
      `Missing required check before upload: ${check}`,
    );
  }
});

test('the release records every generated output for a clean publish-recorded retry', () => {
  const step = release.steps.find(({ run }) => run?.includes('git add '));
  assert.equal(step?.if, "steps.decide.outputs.mode == 'release'");
  const files = step?.run?.match(/^git add (.+)$/m)?.[1]?.split(/\s+/);
  assert.ok(files);
  const cwd = mkdtempSync(join(tmpdir(), 'sdk-record-'));
  try {
    const env = { HOME: cwd, PATH: '/usr/bin:/bin' };
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd, env });
    };
    git('init', '-q');
    for (const file of ['scripts', 'package.json', 'packages/asly-sdk/package.json', 'spec/openapi.yaml']) {
      cpSync(file, join(cwd, file), { recursive: true });
    }
    symlinkSync(join(process.cwd(), 'node_modules'), join(cwd, 'node_modules'), 'dir');
    const generate = (directory: string, ...args: string[]) =>
      spawnSync(process.execPath, ['scripts/generate.ts', ...args], { cwd: directory, env, encoding: 'utf8' });
    const contents = (): string[] =>
      readdirSync(cwd, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(cwd, join(entry.parentPath, entry.name)));
    const inputs = new Set(contents());
    const result = generate(cwd);
    assert.equal(result.status, 0, result.stderr);
    const outputs = contents().filter((file) => !inputs.has(file));
    assert.ok(outputs.includes('src/generated/routes.ts'));
    assert.deepEqual(
      [...files].sort(),
      ['package.json', 'packages/asly-sdk/package.json', 'spec/openapi.yaml', ...outputs].sort(),
    );
    git('add', 'scripts', ...files);
    const retry = join(cwd, 'retry');
    git('checkout-index', '--all', '--prefix=retry/');
    const check = generate(retry, '--check');
    assert.equal(check.status, 0, check.stderr);
    for (const file of outputs) {
      const output = join(retry, file);
      const original = readFileSync(output);
      writeFileSync(output, 'stale');
      const drift = generate(retry, '--check');
      assert.equal(drift.status, 1);
      assert.ok(drift.stderr.includes(file), drift.stderr);
      writeFileSync(output, original);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('release artifacts are visible to the uploader and required before recording', () => {
  assert.ok(upload);
  const index = release.steps.findIndex((step) => step.with === upload);
  const verify = release.steps.findIndex(({ run }) => run === 'pnpm verify');
  assert.ok(verify >= 0);
  const stage = release.steps.findIndex((step) => step.id === 'stage');
  assert.ok(stage > verify && stage < index, 'Expected staging after verification and before upload');
  assert.ok(index < release.steps.findIndex((step) => step.run?.includes('git push --atomic')));
  assert.equal(upload['if-no-files-found'], 'error');
  assert.ok(upload['include-hidden-files'] || !upload.path.split('/').some((part) => part.startsWith('.')));
  assert.equal(upload.name, 'package');
  assert.equal(upload.path, 'release-packages/');
  const directory = upload.path.replace(/\/$/, '');
  for (const command of [
    `pnpm pack --pack-destination ${directory} &&`,
    `npm pack --ignore-scripts --pack-destination ../../${directory}/alias)`,
  ]) {
    const pack = release.steps.findIndex(({ run }) => run?.includes(command));
    assert.ok(pack > verify && pack < stage, `Expected ${command} after verification and before staging`);
  }
});

test('the serialized publish job uses the checked helper and the selected dist-tag without installing dependencies', () => {
  assert.deepEqual(workflow.concurrency, { group: 'release', 'cancel-in-progress': false });
  assert.match(release.steps.find((step) => step.id === 'decide')?.run ?? '', /pnpm release:decide/);
  assert.equal(release.outputs.dist_tag, '${{ steps.decide.outputs.dist_tag }}');
  assert.equal(publish.needs, 'release');
  assert.equal(publish['runs-on'], 'ubuntu-latest');
  assert.deepEqual(publish.permissions, { contents: 'read', 'id-token': 'write' });
  assert.ok(upload);
  const [checkout, setup, download, prepare, entry] = publish.steps;
  assert.equal(publish.steps.length, 5);
  assert.deepEqual(checkout, {
    uses: 'actions/checkout@v6',
    with: { ref: '${{ github.sha }}', 'persist-credentials': false },
  });
  assert.deepEqual(setup, {
    uses: 'actions/setup-node@v6',
    with: { 'node-version': 24, 'registry-url': 'https://registry.npmjs.org' },
  });
  assert.deepEqual(download, {
    uses: 'actions/download-artifact@v7',
    with: { name: upload.name, path: 'release-packages' },
  });
  assert.ok(prepare && prepare.run?.includes('git archive "$GITHUB_SHA"'));
  assert.deepEqual(prepare, { shell: 'bash', run: prepare.run });
  assert.deepEqual(entry, {
    run: 'node publisher/scripts/publish.ts',
    env: {
      VERSION: '${{ inputs.version }}',
      DIST_TAG: '${{ needs.release.outputs.dist_tag }}',
      NODE_AUTH_TOKEN: '${{ secrets.NPM_TOKEN }}',
    },
  });
});

test('the workflow prepares and runs the publisher from git with only checked packages and no dependencies', () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-publish-')));
  try {
    const build = join(cwd, 'build');
    const env = { HOME: cwd, PATH: '/usr/bin:/bin' };
    const git = (...args: string[]): string => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
    git('init', '-q');
    cpSync('scripts', join(cwd, 'scripts'), { recursive: true });
    git('add', 'scripts');
    const tree = git('write-tree');
    rmSync(join(cwd, 'scripts'), { recursive: true });
    const stage = release.steps.find((step) => step.id === 'stage');
    const [, , download, prepare, entry] = publish.steps;
    assert.ok(stage && upload && download?.with && prepare && entry?.run);
    const version = '1.2.3-next.4';
    const prepareFiles = (step: Step, directory: string): void => {
      assert.ok(step.run);
      const flags = step.shell === 'bash' ? ['--noprofile', '--norc', '-eo', 'pipefail'] : ['-e'];
      const result = spawnSync(step.shell ?? 'bash', [...flags, '-c', step.run], {
        cwd: directory,
        env: { ...env, GITHUB_SHA: tree },
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
    };
    const manifests = ['package.json', 'packages/asly-sdk/package.json'];
    const source = join(build, upload.path);
    mkdirSync(join(source, 'alias'), { recursive: true });
    writeFileSync(join(source, 'main.tgz'), 'main');
    writeFileSync(join(source, 'alias/alias.tgz'), 'alias');
    mkdirSync(join(build, 'packages/asly-sdk'), { recursive: true });
    const destination = download.with.path;
    const artifact = join(cwd, destination);
    const [command, ...args] = entry.run.split(' ');
    assert.equal(command, 'node');
    const log = join(cwd, 'writes');
    writeFileSync(
      join(cwd, 'npm'),
      `#!/bin/sh
case "$2" in
  /*) [ -f "$2" ] || exit 1 ;;
  *) exit 1 ;;
esac
echo "$@" >> writes
`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(cwd, 'registry.mjs'),
      `globalThis.fetch = async () => Response.json({ error: 'Not found' }, { status: 404 });`,
    );
    const run = (
      requested: string,
      tag: string | undefined,
    ): { status: number | null; stderr: string; writes: string } => {
      writeFileSync(log, '');
      const result = spawnSync(process.execPath, ['--import', './registry.mjs', ...args], {
        cwd,
        encoding: 'utf8',
        env: { PATH: cwd, VERSION: requested, DIST_TAG: tag },
      });
      return { status: result.status, stderr: result.stderr, writes: readFileSync(log, 'utf8') };
    };
    const refuse = (requested: string, tag: string | undefined, reason: RegExp): void => {
      const result = run(requested, tag);
      assert.equal(result.status, 1);
      assert.match(result.stderr, reason);
      assert.equal(result.writes, '');
    };
    for (const mismatch of [undefined, ...manifests]) {
      for (const file of manifests) {
        const manifest: Record<string, unknown> = JSON.parse(readFileSync(file, 'utf8'));
        writeFileSync(
          join(build, file),
          JSON.stringify({ ...manifest, version: file === mismatch ? '1.2.2' : version }),
        );
      }
      prepareFiles(stage, build);
      assert.deepEqual(readdirSync(source, { recursive: true }).sort(), [
        'alias',
        'alias/alias.tgz',
        'alias/package.json',
        'main.tgz',
        'package.json',
      ]);
      cpSync(source, artifact, { recursive: true });
      prepareFiles(prepare, cwd);
      if (mismatch) {
        refuse(version, 'next', /do not match the requested version/);
      } else {
        const result = run(version, 'next');
        assert.equal(result.status, 0, result.stderr);
        assert.equal(
          result.writes,
          ['main.tgz', 'alias/alias.tgz']
            .map((file) => `publish ${join(artifact, file)} --provenance --access public --tag next --ignore-scripts\n`)
            .join(''),
        );
        refuse(version, undefined, /dist-tag/);
        const checkedMain = join(cwd, 'publisher/package.json');
        const checkedAlias = join(cwd, 'publisher/packages/asly-sdk/package.json');
        const name = 'fixture';
        writeFileSync(checkedMain, JSON.stringify({ name, version }));
        for (const invalid of [name, '', 123]) {
          writeFileSync(checkedAlias, JSON.stringify({ name: invalid, version }));
          refuse(version, 'next', /distinct alias/);
        }
        for (const file of [checkedMain, checkedAlias]) writeFileSync(file, JSON.stringify({ version: '' }));
        refuse('', 'next', /do not match the requested version/);
      }
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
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
  assert.equal(watchVerdict(['v0.6.0'], 'v0.6.0', never).ok, true);
});
