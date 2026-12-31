import { classifications, headerNamesAddress, inventory } from './addresses.ts';
import type { Model, Operation } from './reader.ts';
import { messageProblems, operationProblems, pathProblems } from './rules.ts';

interface Route {
  id: string;
  method: string;
  path: string;
  parameters: Record<string, 'uuid' | 'string'>;
  query: string[];
  media: string[];
  access: 'backend' | 'push' | 'member' | 'public';
  page: boolean;
  responses: Record<string, { content: boolean; headers: string[]; uriHeaders: string[] }>;
}

// Each entry of the list is enough on its own, so one member entry opens the operation to a member.
function accessFor({ security }: Operation): 'backend' | 'member' | 'public' {
  if (!security) return 'public';
  return security.some((entry) => 'member' in entry) ? 'member' : 'backend';
}

/** The client's lists of operations with a required idempotency key and of those that document a 304. */
export function registries({ operations }: Model): { keyed: string[]; notModified: string[] } {
  const names = (list: Operation[]) => list.map(({ method, path }) => `${method} ${path}`).sort();
  return {
    keyed: names(
      operations.filter(({ parameters }) =>
        parameters?.some(
          (entry) => entry.in === 'header' && entry.required && entry.name?.toLowerCase() === 'idempotency-key',
        ),
      ),
    ),
    notModified: names(operations.filter(({ answers }) => answers?.some(([status]) => status === '304'))),
  };
}

export function routeIndex(model: Model): { routes: Route[]; unclassified: string[]; unused: string[] } {
  const versioned = model.operations.filter(({ scope }) => scope === 'core');
  const problems = [...pathProblems(model.paths), ...operationProblems(versioned)];
  if (problems.length)
    throw new Error(
      `Refusing the API document. Correct it, or change the rule in scripts/lib/rules.ts:\n${problems.join('\n')}`,
    );

  const routes: Route[] = [];
  // Versioned operations have passed these rules above.
  const reports = new Set(model.operations.flatMap(messageProblems));
  const failures = new Set<string>();
  const unused = classifications();
  const inputs = (id: string | null, content: NonNullable<Operation['body']>['content']) => {
    for (const [, { schema }] of content ?? [])
      for (const field of inventory(schema, `${id} input`, unused).unclassified) reports.add(`${id} input: ${field}`);
  };
  for (const operation of model.operations) {
    const parameters: [name: string, format: 'uuid' | 'string'][] = [];
    const responses: [status: string, response: Route['responses'][string]][] = [];
    const id = operation.id ?? `${operation.method} ${operation.path}`;
    const route: Route = {
      id,
      method: operation.method,
      path: operation.path,
      parameters: {},
      query: [],
      media: (operation.body?.content ?? []).map(([media]) => media),
      access: accessFor(operation),
      page: false,
      responses: {},
    };
    inputs(id, operation.body?.content ?? null);
    for (const { in: location, name, schema } of operation.parameters ?? []) {
      const field = name ?? '';
      if (inventory(schema, field, new Set(), field).unclassified.length) reports.add(`${id} ${location}: ${field}`);
      if (location === 'path') parameters.push([field, schema?.format ?? 'string']);
      if (location === 'query') route.query.push(field);
    }
    const issues: string[] = [];
    let credential = false;
    for (const [status, { headers, content }] of operation.answers ?? []) {
      const location = `${id} ${status}`;
      for (const [name, header] of headers ?? [])
        if (headerNamesAddress(name, header))
          issues.push(`${location} header ${name}: the index cannot rewrite an address in a header`);
      // No accepted header carries an address, so there is none to rewrite.
      responses.push([status, { content: !!content, headers: (headers ?? []).map(([name]) => name), uriHeaders: [] }]);
      for (const [, { schema }] of content ?? []) {
        const fields = inventory(schema, location, unused);
        if (fields.page) route.page = true;
        if (fields.sensitive && status.startsWith('2')) credential = true;
        for (const field of fields.unclassified) issues.push(`${location}: ${field}`);
      }
    }
    // The names come from the document, and an assignment by one of them could reach a setter.
    route.parameters = Object.fromEntries(parameters);
    route.responses = Object.fromEntries(responses);
    // The credentials of a realtime connection belong to the member's own device.
    if (route.access !== 'backend' && operation.requires === 'realtime' && credential) route.access = 'push';
    const eligible = operation.scope === 'core' && (route.access === 'member' || route.access === 'public');
    for (const issue of issues) (eligible ? failures : reports).add(issue);
    if (operation.scope === 'core') routes.push(route);
  }
  for (const event of model.events) inputs(event.id, event.body?.content ?? null);
  if (failures.size)
    throw new Error(
      `Unclassified address fields in responses. For body fields in scripts/lib/addresses.ts use pages for page destinations and nonPages for other addresses:\n${[...failures].join('\n')}`,
    );
  return { routes, unclassified: [...reports].sort(), unused: [...unused].sort() };
}
