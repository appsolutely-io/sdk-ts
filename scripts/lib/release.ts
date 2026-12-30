import { RELEASE_TAG } from './spec.ts';

const PACKAGE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const NUMERIC = /^\d+$/;

type DistTag = 'next' | 'latest';

export const RETRY_ADVICE = 'Use Re-run failed jobs on the original run or, if that cannot work, choose a new version';

/** Build metadata cannot distinguish two versions on npm. */
export function packageDistTag(version: string): DistTag | null {
  const match = PACKAGE_VERSION.exec(version);
  if (!match) {
    return null;
  }
  const prerelease = match[4];
  if (prerelease === undefined) {
    return 'latest';
  }
  return prerelease.split('.').some((id) => /^0\d+$/.test(id)) ? null : 'next';
}

function parts(version: string): string[] {
  // Only the first hyphen separates the core; others belong to the identifier.
  return version.replace(/^v/, '').replace('-', '.').split('.');
}

/** SemVer precedence for canonical package versions and final upstream tags. */
export function compareVersions(a: string, b: string): number {
  const left = parts(a);
  const right = parts(b);
  for (const [index, x] of left.entries()) {
    const y = right[index];
    if (y === undefined) {
      break;
    }
    if (x === y) {
      continue;
    }
    const xNumeric = NUMERIC.test(x);
    const yNumeric = NUMERIC.test(y);
    if (xNumeric !== yNumeric) {
      return xNumeric ? -1 : 1;
    }
    if (xNumeric && x.length !== y.length) {
      return x.length - y.length;
    }
    return x < y ? -1 : 1;
  }
  // A final outranks its pre-releases; otherwise the longer equal-prefix sequence wins.
  return left.length === 3 || right.length === 3 ? right.length - left.length : left.length - right.length;
}

/** The newest final release tag among the given tags, or null when there is none. */
export function newestRelease(tags: string[]): string | null {
  return (
    tags
      .filter((tag) => RELEASE_TAG.test(tag))
      .sort(compareVersions)
      .at(-1) ?? null
  );
}

export interface ReleaseState {
  /** The aio release the run was asked to generate from. */
  aioTag: string;
  /** The package version the run was asked to publish. */
  version: string;
  /** The version package.json records at the commit the run started from. */
  manifestVersion: string;
  /** The aio release the committed pin names, null when it names none. */
  pinTag: string | null;
  /** This repository's tags pointing at the commit the run started from. */
  headTags: string[];
  published: string[];
  aliasPublished: string[];
  /** Whether the commit the pin names is in the history of `aioTag`, so the release loses nothing the pin had. */
  aioTagContainsPin: boolean;
  /** Whether this repository already has the tag `v<version>`, anywhere. */
  versionTagged: boolean;
}

export type ReleaseDecision =
  { mode: 'release' | 'publish-recorded'; distTag: DistTag } | { mode: 'refuse'; reason: string };

/**
 * What a release run does: generate, record and publish a new version; publish a version an
 * earlier run recorded (committed and tagged) but did not get onto npm; or refuse.
 */
export function decideRelease(state: ReleaseState): ReleaseDecision {
  const refuse = (reason: string): ReleaseDecision => ({ mode: 'refuse', reason });

  if (!RELEASE_TAG.test(state.aioTag)) {
    return refuse(`${state.aioTag} is not a final aio release tag (vX.Y.Z)`);
  }
  const distTag = packageDistTag(state.version);
  if (distTag === null) {
    return refuse(`${state.version} is not a package version (X.Y.Z or X.Y.Z-prerelease)`);
  }
  const recorded = state.manifestVersion === state.version && state.headTags.includes(`v${state.version}`);
  const newer = newerPublication(state.version, [...state.published, ...state.aliasPublished]);
  if (newer) return refuse(newer);
  const main = state.published.includes(state.version);
  const alias = state.aliasPublished.includes(state.version);
  const complete = main && alias;
  if (!recorded && state.versionTagged && !complete) {
    return refuse(
      `v${state.version} is already tagged at another commit. ${RETRY_ADVICE}. ` +
        'You can also dispatch again with the same inputs if the recorded commit is still at the tip of the default branch and at least one package is missing',
    );
  }
  if (complete || (!recorded && (main || alias))) {
    return refuse(`version ${state.version} is already on npm`);
  }
  if (recorded) {
    return state.pinTag === state.aioTag
      ? { mode: 'publish-recorded', distTag }
      : refuse(`v${state.version} was recorded from aio ${String(state.pinTag)}, not ${state.aioTag}`);
  }

  if (compareVersions(state.version, state.manifestVersion) < 0) {
    return refuse(`${state.version} is older than the recorded ${state.manifestVersion}`);
  }
  // The pinned tag itself is allowed, so a fix to the client alone can ship without a new aio release.
  if (state.pinTag !== null && compareVersions(state.aioTag, state.pinTag) < 0) {
    return refuse(`aio ${state.aioTag} is older than the pinned ${state.pinTag}`);
  }
  if (!state.aioTagContainsPin) {
    return refuse(`aio ${state.aioTag} does not contain the pinned commit, so its document may lack what the pin has`);
  }
  return { mode: 'release', distTag };
}

export function newerPublication(version: string, published: string[]): string | null {
  let highest = version;
  for (const candidate of published) {
    if (compareVersions(candidate, highest) > 0) highest = candidate;
  }
  return highest === version ? null : `${version} is not newer than the published ${highest}. Choose a higher version`;
}

export interface WatchVerdict {
  ok: boolean;
  message: string;
}

/**
 * Whether the pin is up to date with aio's releases. A pin at a release is behind any newer release;
 * a pin at an untagged commit is behind only a release that contains that commit, since an older
 * release would lose what the pin has.
 */
export function watchVerdict(
  tags: string[],
  pinTag: string | null,
  containsPin: (tag: string) => boolean,
): WatchVerdict {
  const newest = newestRelease(tags);
  if (newest === null) {
    return { ok: false, message: 'No final aio release tag was listed; the tag listing is probably wrong.' };
  }
  if (pinTag === null && !containsPin(newest)) {
    return {
      ok: true,
      message: `Pinned at an untagged aio commit that no release contains yet; the newest is ${newest}.`,
    };
  }
  if (pinTag === null || compareVersions(newest, pinTag) > 0) {
    return {
      ok: false,
      message: `aio ${newest} is released and this package is pinned at ${pinTag ?? 'an untagged commit'}. Run the Release workflow with aio_tag=${newest}.`,
    };
  }
  return { ok: true, message: `Pinned at aio ${pinTag}, the newest release.` };
}
