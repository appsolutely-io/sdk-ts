import { readAliasManifest } from './alias.ts';
import { packageDistTag } from './release.ts';
import { readManifest } from './spec.ts';

export type RegistryRequest = (url: string, options: RequestInit) => Promise<Response>;

const LOOKUP_TIMEOUT_MS = 30_000;

interface PublishedPackage {
  name: string;
  versions: Map<string, string | undefined>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function lookup(name: string, request: RegistryRequest, signal: AbortSignal): Promise<PublishedPackage> {
  // Read the package itself: a first pre-release need not have a latest tag.
  const response = await request(`https://registry.npmjs.org/${name.replace('/', '%2f')}`, {
    cache: 'no-store',
    redirect: 'error',
    signal,
  });
  const versions: PublishedPackage['versions'] = new Map();
  if (response.status === 404) {
    const body: unknown = await response.json();
    if (isObject(body) && body.error === 'Not found') return { name, versions };
  }
  if (response.status !== 200) throw new Error(`npm lookup for ${name} returned HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (!isObject(body) || body.name !== name || !isObject(body.versions)) {
    throw new Error(`Invalid npm metadata for ${name}`);
  }
  for (const [version, entry] of Object.entries(body.versions)) {
    if (packageDistTag(version) === null || !isObject(entry) || entry.version !== version || entry.name !== name) {
      throw new Error(`Invalid npm version metadata for ${name}@${version}`);
    }
    const integrity = isObject(entry.dist) ? entry.dist.integrity : undefined;
    versions.set(version, typeof integrity === 'string' ? integrity : undefined);
  }
  return { name, versions };
}

export async function readPublished(request: RegistryRequest = fetch): Promise<[PublishedPackage, PublishedPackage]> {
  const main = readManifest().name;
  const alias = readAliasManifest().name;
  if (typeof alias !== 'string' || !alias || alias === main) throw new Error('Expected a distinct alias package name');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
  try {
    return await Promise.all([lookup(main, request, controller.signal), lookup(alias, request, controller.signal)]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
