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

// Any other name is invalid in HTTP (RFC 9110, section 5.6.2) and could hide an address header from the search.
const token = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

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
    // As a key of the generated object literal it would set the prototype and vanish.
    if (names.includes('__proto__')) problems.push('unsupported placeholder {__proto__}');
    // A later version, another spelling or a placeholder must not leave the index without anyone noticing.
    const [root = '', version = ''] = segments;
    if (!versionedPath(path) && /^(?:api$|\{)/i.test(root) && /^(?:v\d|\{)/i.test(version))
      problems.push('ambiguous version prefix, expected /api/v1');
    return problems.map((problem) => `${path}: ${problem}`);
  });
}

/** Rules on the headers, parameters and content of one operation, whatever its path. */
export function messageProblems({ id, method, path, parameters, answers }: Operation): string[] {
  const problems: string[] = [];
  const names = (headers: string[]) => {
    for (const name of headers) if (!token.test(name)) problems.push(`unsupported header name "${name}"`);
  };
  const keys = new Set<string>();
  for (const entry of parameters ?? []) {
    // Header names ignore case, the names in a path or a query do not.
    const name = entry.in === 'header' ? entry.name?.toLowerCase() : entry.name;
    if (keys.has(`${entry.in} ${name}`)) problems.push(`duplicate ${entry.in} parameter ${entry.name}`);
    keys.add(`${entry.in} ${name}`);
    if (entry.in === 'header' && entry.name !== null) names([entry.name]);
  }
  for (const [status, { headers, content }] of answers ?? []) {
    const declared = (headers ?? []).map(([name]) => name);
    names(declared);
    if (new Set(declared.map((name) => name.toLowerCase())).size < declared.length)
      problems.push(`${status} has a duplicate header`);
    if (['204', '205', '304'].includes(status) && content) problems.push(`${status} cannot carry content`);
  }
  return problems.map((problem) => `${id === null ? '' : `${id} `}${method} ${path}: ${problem}`);
}

/** Rules that join several facts of one versioned operation, or several operations. */
export function operationProblems(operations: Operation[]): string[] {
  const problems: string[] = [];
  const identities = new Map<string | null, string>();
  const templates = new Map<string, string | null>();
  for (const { id, method, path, security, requires, parameters, answers } of operations) {
    const refuse = (problem: string) => problems.push(`${id} ${method} ${path}: ${problem}`);
    const earlier = identities.get(id);
    if (earlier) refuse(`duplicate operationId, first used by ${earlier}. Give each operation its own.`);
    else identities.set(id, `${method} ${path}`);

    const segments = path.split('/');
    const template = `${method} ${segments.map((segment) => (placeholder.test(segment) ? '{}' : segment)).join('/')}`;
    const twin = templates.get(template);
    if (twin !== undefined) refuse(`same template as ${twin}`);
    templates.set(template, id);

    const placeholders = segments.filter((segment) => placeholder.test(segment));
    const declared = (parameters ?? []).filter((entry) => entry.in === 'path').map(({ name }) => `{${name}}`);
    for (const name of placeholders) if (!declared.includes(name)) refuse(`undeclared path parameter ${name}`);
    for (const name of declared) if (!placeholders.includes(name)) refuse(`path parameter ${name} has no placeholder`);

    for (const entry of parameters ?? [])
      if (entry.in === 'header' && entry.required && !forwardedHeaders.has(entry.name?.toLowerCase() ?? ''))
        refuse(`required header ${entry.name} is not forwarded`);

    const statuses = (answers ?? []).map(([status]) => status);
    if (!security && statuses.includes('401')) refuse('declares 401 without security');
    if (security && !statuses.includes('401')) refuse('declares security without 401');
    if (segments.includes('realtime') !== (requires === 'realtime'))
      refuse('a realtime path segment and x-aio-requires: realtime belong together');
  }
  return [...problems, ...operations.flatMap(messageProblems)];
}
