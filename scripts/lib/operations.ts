import type {
  Method,
  OpenAPI3,
  OperationObject,
  ParameterObject,
  PathItemObject,
  ReferenceObject,
} from 'openapi-typescript';

export function unsupported(location: string, field: string): never {
  throw new Error(
    `${location}: unsupported ${field}. Remove it or teach the generator how to read it before regenerating.`,
  );
}

export function checkFields(value: object, allowed: readonly string[], location: string): void {
  const entries: [string, unknown][] = Object.entries(value);
  for (const [key, child] of entries) {
    if (allowed.includes(key)) continue;
    const id = child && typeof child === 'object' && 'operationId' in child ? child.operationId : undefined;
    unsupported(location, typeof id === 'string' ? `${key} (${id})` : key);
  }
}

// Follow one pointer at a time so intermediate reference siblings are never skipped.
export function target(document: OpenAPI3, ref: string, location: string): unknown {
  if (!ref.startsWith('#/')) unsupported(location, `non-local reference ${ref}`);
  let value: unknown = document;
  for (const part of decodeURIComponent(ref.slice(2)).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key))
      throw new Error(`${location}: Cannot resolve ${ref}. Correct the reference before regenerating.`);
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

export function resolve<T extends object>(document: OpenAPI3, value: T | ReferenceObject, location: string): T {
  const seen = new Set<string>();
  let current: unknown = value;
  while (current && typeof current === 'object' && !Array.isArray(current)) {
    if (!('$ref' in current)) return current as T;
    checkFields(current, ['$ref'], `${location} $ref sibling`);
    const ref = current.$ref;
    if (typeof ref !== 'string' || seen.has(ref)) unsupported(location, `invalid or cyclic $ref ${ref}`);
    seen.add(ref);
    current = target(document, ref, location);
  }
  return unsupported(location, 'non-object reference target');
}

interface Operation {
  path: string;
  method: string;
  operation: OperationObject;
  parameters: Map<string, ParameterObject>;
}

const methods: Method[] = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const pathFields = [...methods, 'parameters', 'summary', 'description'];
export const headerFields = ['description', 'required', 'schema', 'x-aio-sensitive'];
const parameterFields = [...headerFields, 'name', 'in'];

export function* operations(document: OpenAPI3, paths = document.paths): Generator<Operation> {
  for (const [path, value] of Object.entries(paths ?? {})) {
    const item = resolve<PathItemObject>(document, value, `Path item ${path}`);
    checkFields(item, pathFields, `Path item ${path}`);
    for (const method of methods) {
      const entry = item[method];
      if (entry === undefined) continue;
      const request = `${method.toUpperCase()} ${path}`;
      const operation = resolve<OperationObject>(document, entry, request);
      const parameters = new Map<string, ParameterObject>();
      for (const [index, value] of [...(item.parameters ?? []), ...(operation.parameters ?? [])].entries()) {
        const location = `${operation.operationId ?? request} parameter ${index}`;
        const parameter = resolve<ParameterObject>(document, value, location);
        checkFields(parameter, parameterFields, `${location} (${parameter.name})`);
        parameters.set(`${parameter.in}-${parameter.name}`, parameter);
      }
      yield { path, method: method.toUpperCase(), operation, parameters };
    }
  }
}
