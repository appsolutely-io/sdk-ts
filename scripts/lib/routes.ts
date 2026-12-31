import type {
  HeaderObject,
  MediaTypeObject,
  OpenAPI3,
  OperationObject,
  RequestBodyObject,
  ResponseObject,
  SchemaObject,
} from 'openapi-typescript';
import { classifications, inventory } from './addresses.ts';
import { operations } from './operations.ts';
import { object, resolve, validateRoutes, versionedPath } from './route-shape.ts';

type Access = 'backend' | 'push' | 'member' | 'public';
interface Route {
  id: string;
  method: string;
  path: string;
  parameters: Record<string, 'uuid' | 'string'>;
  query: string[];
  media: string[];
  access: Access;
  page: boolean;
  sensitiveHeaders?: string[];
  responses: Record<string, { content: boolean; headers: string[]; uriHeaders: string[]; sensitiveHeaders?: string[] }>;
}

function checkTemplate(route: Route, templates: Map<string, string>): void {
  const names = new Set<string>();
  const template = route.path.replace(/\{([^{}]+)\}/g, (_, name: string) => {
    names.add(name);
    return '{}';
  });
  const label = `${route.id} ${route.method} ${route.path}`;
  const declared = Object.keys(route.parameters);
  if (names.size !== declared.length || declared.some((name) => !names.has(name)))
    throw new Error(`${label}: match path parameters [${declared}] to the placeholders [${[...names]}].`);
  const key = `${route.method} ${template}`;
  const other = templates.get(key);
  if (other) throw new Error(`${label}: same template as ${other}. Change the method or a literal segment.`);
  templates.set(key, route.id);
}

function headerMetadata(
  document: OpenAPI3,
  response: ResponseObject,
  location: string,
  unused: Set<string>,
  issues: string[],
) {
  const uriHeaders: string[] = [];
  const sensitiveHeaders: string[] = [];
  for (const [name, value] of Object.entries(response.headers ?? {})) {
    if (!object(value)) continue;
    const place = `${location} header ${name}`;
    const header = resolve<HeaderObject>(document, value, place);
    const fields = inventory(document, header.schema, place, unused, { name, description: header.description });
    issues.push(...fields.unclassified);
    if (fields.uri) uriHeaders.push(name);
    if (header['x-aio-sensitive'] === true || fields.sensitive) sensitiveHeaders.push(name);
  }
  return { uriHeaders, ...(sensitiveHeaders.length ? { sensitiveHeaders } : {}) };
}

function accessFor(document: OpenAPI3, operation: OperationObject): Access {
  const security = operation.security ?? document.security ?? [];
  // Each OpenAPI security alternative requires all of its schemes together.
  if (security.some((requirement) => Object.keys(requirement).length === 1 && Object.hasOwn(requirement, 'bearerAuth')))
    return 'member';
  if (security.length === 0) return 'public';
  return 'backend';
}

export function routeIndex(document: OpenAPI3): { routes: Route[]; unclassified: string[]; unused: string[] } {
  const unclassified = validateRoutes(document);
  const routes: Route[] = [];
  const failures = new Set<string>();
  const ids = new Set<string>();
  const templates = new Map<string, string>();
  const unused = classifications();
  for (const webhook of [false, true]) {
    const paths = webhook ? document.webhooks : document.paths;
    if (!paths) continue;
    for (const { path, method, operation, parameters } of operations(document, paths)) {
      const versioned = !webhook && versionedPath(path);
      const id = operation.operationId ?? `${method} ${path}`;
      if (versioned && ids.has(id))
        throw new Error(`Refusing duplicate operationId for ${method} ${path}. Give ${id} a unique name.`);
      if (versioned) ids.add(id);
      const body = object(operation.requestBody)
        ? resolve<RequestBodyObject>(document, operation.requestBody, `${id} request body`)
        : undefined;
      for (const entry of Object.values(body?.content ?? {})) {
        if (!object(entry)) continue;
        const media = resolve<MediaTypeObject>(document, entry, `${id} input`);
        for (const field of inventory(document, media.schema, `${id} input`, unused).unclassified)
          unclassified.add(`${id} input: ${field}`);
      }
      const route: Route = {
        id,
        method,
        path,
        parameters: {},
        query: [],
        media: Object.keys(body?.content ?? {}),
        access: versioned ? accessFor(document, operation) : 'backend',
        page: false,
        responses: {},
      };
      for (const parameter of parameters.values()) {
        const location = `${id} ${parameter.in}`;
        const input = { properties: { [parameter.name]: parameter.schema ?? {} } };
        const fields = inventory(document, input, location, unused);
        for (const field of fields.unclassified) unclassified.add(`${location}: ${field}`);
        if (parameter.in === 'header' && (parameter['x-aio-sensitive'] === true || fields.sensitive))
          (route.sensitiveHeaders ??= []).push(parameter.name);
        if (parameter.in === 'query') route.query.push(parameter.name);
        if (parameter.in === 'path') {
          const schema =
            parameter.schema && resolve<SchemaObject>(document, parameter.schema, `${location} ${parameter.name}`);
          route.parameters[parameter.name] = schema?.format === 'uuid' ? 'uuid' : 'string';
        }
      }
      if (versioned) checkTemplate(route, templates);
      const issues: string[] = [];
      for (const [status, value] of Object.entries(operation.responses ?? {})) {
        const location = `${id} ${status}`;
        if (!object(value)) continue;
        const response = resolve<ResponseObject>(document, value, location);
        const headers = Object.keys(response.headers ?? {});
        const metadata = headerMetadata(document, response, location, unused, issues);
        let sensitive = Boolean(metadata.sensitiveHeaders?.length);
        const content = Object.values(response.content ?? {});
        route.responses[status] = { content: content.length > 0, headers, ...metadata };
        for (const entry of content) {
          if (!object(entry)) continue;
          const fields = inventory(
            document,
            resolve<MediaTypeObject>(document, entry, location).schema,
            location,
            unused,
          );
          if (fields.page) route.page = true;
          if (fields.sensitive) sensitive = true;
          for (const field of fields.unclassified) issues.push(`${location}: ${field}`);
        }
        if (
          route.access !== 'backend' &&
          status.startsWith('2') &&
          operation['x-aio-requires'] === 'realtime' &&
          sensitive
        )
          route.access = 'push';
      }
      const eligible = versioned && (route.access === 'member' || route.access === 'public');
      for (const issue of issues) (eligible ? failures : unclassified).add(issue);
      if (versioned) routes.push(route);
    }
  }
  if (failures.size)
    throw new Error(
      `Unclassified address fields in responses. For body fields in scripts/lib/addresses.ts use pages for page destinations and nonPages for other addresses:\n${[...failures].join('\n')}`,
    );
  return { routes, unclassified: [...unclassified].sort(), unused: [...unused].sort() };
}
