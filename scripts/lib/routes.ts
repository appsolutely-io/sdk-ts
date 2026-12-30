import type {
  HeaderObject,
  MediaTypeObject,
  OpenAPI3,
  OperationObject,
  RequestBodyObject,
  ResponseObject,
  SchemaObject,
} from 'openapi-typescript';
import { inventory } from './addresses.ts';
import { operations, resolve } from './operations.ts';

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

function headerMetadata(document: OpenAPI3, entries: [string, HeaderObject][]) {
  const uriHeaders: string[] = [];
  const sensitiveHeaders: string[] = [];
  for (const [name, header] of entries) {
    const schema = header.schema && resolve<SchemaObject>(document, header.schema);
    if (schema?.format === 'uri' || schema?.format === 'uri-reference') uriHeaders.push(name);
    if (header['x-aio-sensitive'] === true || schema?.['x-aio-sensitive'] === true) sensitiveHeaders.push(name);
  }
  return { uriHeaders, ...(sensitiveHeaders.length ? { sensitiveHeaders } : {}) };
}

function accessFor(document: OpenAPI3, operation: OperationObject): Access {
  const security = operation.security ?? document.security ?? [];
  // Each OpenAPI security alternative requires all of its schemes together.
  if (security.some((requirement) => Object.keys(requirement).length === 1 && Object.hasOwn(requirement, 'bearerAuth')))
    return 'member';
  if (security.length === 0 || security.some((requirement) => Object.keys(requirement).length === 0)) return 'public';
  return 'backend';
}

export function routeIndex(document: OpenAPI3): { routes: Route[]; unclassified: string[] } {
  const routes: Route[] = [];
  const unclassified = new Set<string>();
  const failures = new Set<string>();
  const ids = new Set<string>();
  for (const webhook of [false, true]) {
    const paths = webhook ? document.webhooks : document.paths;
    if (!paths) continue;
    for (const { path, method, operation, parameters } of operations(document, paths)) {
      const versioned = !webhook && (path === '/api/v1' || path.startsWith('/api/v1/'));
      const id = operation.operationId ?? `${method} ${path}`;
      if (versioned && (!operation.operationId || ids.has(id)))
        throw new Error(`Missing or duplicate operationId for ${method} ${path}`);
      if (versioned) ids.add(id);
      const body = operation.requestBody && resolve<RequestBodyObject>(document, operation.requestBody);
      for (const entry of Object.values(body?.content ?? {})) {
        const media = resolve<MediaTypeObject>(document, entry);
        for (const field of inventory(document, media.schema, `${id} input`).unclassified) unclassified.add(field);
      }
      const route: Route = {
        id,
        method,
        path,
        parameters: {},
        query: [],
        media: Object.keys(body?.content ?? {}),
        access: accessFor(document, operation),
        page: false,
        responses: {},
      };
      const requestHeaders: [string, HeaderObject][] = [];
      for (const parameter of parameters.values()) {
        if (parameter.in === 'header') requestHeaders.push([parameter.name, parameter]);
        const input = { properties: { [parameter.name]: parameter.schema ?? {} } };
        for (const field of inventory(document, input, `${id} ${parameter.in}`).unclassified) unclassified.add(field);
        if (parameter.in === 'query') route.query.push(parameter.name);
        if (parameter.in === 'path') {
          const schema = parameter.schema && resolve<SchemaObject>(document, parameter.schema);
          route.parameters[parameter.name] = schema?.format === 'uuid' ? 'uuid' : 'string';
        }
      }
      const { sensitiveHeaders } = headerMetadata(document, requestHeaders);
      if (sensitiveHeaders) route.sensitiveHeaders = sensitiveHeaders;
      const issues: string[] = [];
      for (const [status, value] of Object.entries(operation.responses ?? {})) {
        const response = resolve<ResponseObject>(document, value);
        const headers = Object.keys(response.headers ?? {});
        const metadata = headerMetadata(
          document,
          Object.entries(response.headers ?? {}).map(([name, entry]) => [name, resolve<HeaderObject>(document, entry)]),
        );
        const content = Object.values(response.content ?? {});
        route.responses[status] = { content: content.length > 0, headers, ...metadata };
        for (const entry of content) {
          const location = `${id} ${status}`;
          const fields = inventory(document, resolve<MediaTypeObject>(document, entry).schema, location);
          if (fields.page) route.page = true;
          if (
            route.access !== 'backend' &&
            status.startsWith('2') &&
            operation['x-aio-requires'] === 'realtime' &&
            fields.sensitiveCredential
          )
            route.access = 'push';
          for (const field of fields.unclassified) issues.push(`${location}: ${field}`);
        }
      }
      const eligible = versioned && (route.access === 'member' || route.access === 'public');
      for (const issue of issues) (eligible ? failures : unclassified).add(issue);
      if (versioned) routes.push(route);
    }
  }
  if (failures.size) throw new Error(`Unclassified address fields in responses:\n${[...failures].join('\n')}`);
  return { routes, unclassified: [...unclassified].sort() };
}
