import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readAliasManifest } from './lib/alias.ts';
import { readPublished, type RegistryRequest } from './lib/registry.ts';
import { newerPublication, packageDistTag, RETRY_ADVICE } from './lib/release.ts';
import { readManifest } from './lib/spec.ts';

function checkedTarball(directory: string): { file: string; integrity: string } {
  const files = readdirSync(directory).filter((name) => name.endsWith('.tgz'));
  if (files.length !== 1) throw new Error(`Expected one tarball in ${directory}, found ${files.length}`);
  // npm interprets a relative directory/file pair as a GitHub repository.
  const file = resolve(directory, files[0]!);
  const digest = createHash('sha512').update(readFileSync(file)).digest('base64');
  return { file, integrity: `sha512-${digest}` };
}

export async function publishChecked(
  directory: string,
  version: string,
  tag: string,
  request: RegistryRequest,
  npm: (args: string[]) => void,
): Promise<void> {
  if (packageDistTag(version) !== tag) throw new Error(`Missing or invalid release dist-tag for ${version}`);
  const tarballs = [checkedTarball(directory), checkedTarball(join(directory, 'alias'))];
  // A failed-job retry reuses the original artifacts and skips the release decision.
  const packages = await readPublished(request);
  const refusal = newerPublication(
    version,
    packages.flatMap((pkg) => [...pkg.versions.keys()]),
  );
  if (refusal) throw new Error(`${refusal}.`);

  // Validate both before the first write, including the alias when only the main package is missing.
  const missing = tarballs.filter(({ integrity }, index) => {
    const { name, versions } = packages[index]!;
    if (!versions.has(version)) return true;
    if (versions.get(version) !== integrity) {
      throw new Error(`npm integrity for ${name}@${version} does not match the checked tarball. ${RETRY_ADVICE}.`);
    }
    console.log(`Skipping ${name}@${version}: the checked tarball is already published.`);
    return false;
  });
  for (const { file } of missing) {
    npm(['publish', file, '--provenance', '--access', 'public', '--tag', tag, '--ignore-scripts']);
  }
}

if (import.meta.main) {
  const version = process.env['VERSION'];
  if (!version || readManifest().version !== version || readAliasManifest().version !== version) {
    throw new Error('The checked packages do not match the requested version');
  }
  await publishChecked('release-packages', version, process.env['DIST_TAG'] ?? '', fetch, (args) => {
    execFileSync('npm', args, { stdio: 'inherit' });
  });
}
