import type { Operation } from './reader.ts';

/** Request headers an app's backend passes on. Another required header would make every forwarded call fail. */
export const forwardedHeaders: ReadonlySet<string> = new Set([
  'accept',
  'accept-language',
  'content-type',
  'if-none-match',
  'if-modified-since',
  'if-match',
  'if-unmodified-since',
  'idempotency-key',
]);

export const versionedPath = (path: string): boolean => /^\/api\/v1(?:\/|$)/.test(path);

const placeholder = /^\{([A-Za-z0-9._~-]+)\}$/;

/** Rules on the text of a path, which a table of fields cannot express. */
export function pathProblems(paths: string[]): string[] {
  return paths.flatMap((path) => {
    const [lead, ...segments] = path.split('/');
    const names = segments.flatMap((segment) => placeholder.exec(segment)?.[1] ?? []);
    const problems = segments
      .filter((segment) => !placeholder.test(segment) && !/^(?!\.{1,2}$)[A-Za-z0-9._~-]+$/.test(segment))
      .map((segment) => `unsupported path segment "${segment}"`);
    if (lead !== '') problems.push('path without a leading slash');
    if (new Set(names).size < names.length) problems.push('repeated placeholder');
    // A later version, another spelling or a placeholder must not leave the index without anyone noticing.
    const [root = '', version = ''] = segments;
    if (!versionedPath(path) && /^(?:api$|\{)/i.test(root) && /^(?:v\d|\{)/i.test(version))
      problems.push('ambiguous version prefix, expected /api/v1');
    return problems.map((problem) => `${path}: ${problem}`);
  });
}

/** Rules that join several facts of one versioned operation, or several operations. */
export function operationProblems(operations: Operation[]): string[] {
  const problems: string[] = [];
  const identities = new Set<string | null>();
  const templates = new Map<string, string | null>();
  for (const { id, method, path, security, requires, parameters, answers } of operations) {
    const refuse = (problem: string) => problems.push(`${id} ${method} ${path}: ${problem}`);
    if (identities.has(id)) refuse('duplicate operationId');
    identities.add(id);

    const segments = path.split('/');
    const template = `${method} ${segments.map((segment) => (placeholder.test(segment) ? '{}' : segment)).join('/')}`;
    const twin = templates.get(template);
    if (twin !== undefined) refuse(`same template as ${twin}`);
    templates.set(template, id);

    const placeholders = segments.filter((segment) => placeholder.test(segment));
    const declared = (parameters ?? []).filter((entry) => entry.in === 'path').map(({ name }) => `{${name}}`);
    for (const name of placeholders) if (!declared.includes(name)) refuse(`undeclared path parameter ${name}`);
    for (const name of declared) if (!placeholders.includes(name)) refuse(`path parameter ${name} has no placeholder`);

    const keys = new Set<string>();
    for (const entry of parameters ?? []) {
      // Header names ignore case, the names in a path or a query do not.
      const name = entry.in === 'header' ? entry.name?.toLowerCase() : entry.name;
      if (keys.has(`${entry.in} ${name}`)) refuse(`duplicate ${entry.in} parameter ${entry.name}`);
      keys.add(`${entry.in} ${name}`);
      if (entry.in === 'header' && entry.required && !forwardedHeaders.has(name ?? ''))
        refuse(`required header ${entry.name} is not forwarded`);
    }

    const statuses = (answers ?? []).map(([status]) => status);
    if (!security && statuses.includes('401')) refuse('declares 401 without security');
    if (security && !statuses.includes('401')) refuse('declares security without 401');
    if (segments.includes('realtime') !== (requires === 'realtime'))
      refuse('a realtime path segment and x-aio-requires: realtime belong together');

    for (const [status, { headers, content }] of answers ?? []) {
      const names = (headers ?? []).map(([name]) => name.toLowerCase());
      if (new Set(names).size < names.length) refuse(`${status} has a duplicate header`);
      if (['204', '205', '304'].includes(status) && content) refuse(`${status} cannot carry content`);
    }
  }
  return problems;
}
