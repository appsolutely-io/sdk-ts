import { packageDistTag } from './release.ts';
import { PIN_COMMAND, RELEASE_TAG, pinMismatch, type SpecPin } from './spec.ts';

/**
 * Why the pin cannot be published. A final package version names the final aio release it was
 * generated from; a pre-release may pin a commit on aio's default branch, since the pin tool only
 * accepts such a commit and aio may have no release that contains it yet.
 */
export function pinProblems(pin: SpecPin, document: string, version: string): string[] {
  const problems: string[] = [];
  const released = pin.tag !== null && RELEASE_TAG.test(pin.tag);
  const distTag = packageDistTag(version);
  if (distTag === null) {
    problems.push(`Invalid package version: ${version}.`);
  } else if (!released && distTag !== 'next') {
    problems.push(
      `The spec pin (aio ${pin.commit}) has no final aio release tag; repin at one with ${PIN_COMMAND} before publishing ${version}.`,
    );
  }
  const mismatch = pinMismatch(pin, document);
  if (mismatch !== null) {
    problems.push(mismatch);
  }
  return problems;
}
