import {
  resolveRef,
  type Method,
  type OpenAPI3,
  type OperationObject,
  type ParameterObject,
  type PathItemObject,
  type ReferenceObject,
} from 'openapi-typescript';

export function resolve<T>(document: OpenAPI3, value: T | ReferenceObject): T {
  if (value !== null && typeof value === 'object' && '$ref' in value && typeof value.$ref === 'string') {
    const target = resolveRef<T>(document, value.$ref, { silent: true });
    if (target === undefined) throw new Error(`Cannot resolve ${value.$ref} while generating operations.`);
    return target;
  }
  return value as T;
}

interface Operation {
  path: string;
  method: string;
  operation: OperationObject;
  parameters: Map<string, ParameterObject>;
}

const methods: Method[] = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

export function* operations(document: OpenAPI3, paths = document.paths): Generator<Operation> {
  for (const [path, value] of Object.entries(paths ?? {})) {
    const item = resolve<PathItemObject>(document, value);
    for (const method of methods) {
      const entry = item[method];
      if (entry === undefined) continue;
      const operation = resolve<OperationObject>(document, entry);
      const parameters = new Map<string, ParameterObject>();
      for (const value of [...(item.parameters ?? []), ...(operation.parameters ?? [])]) {
        const parameter = resolve<ParameterObject>(document, value);
        parameters.set(`${parameter.in}-${parameter.name}`, parameter);
      }
      yield { path, method: method.toUpperCase(), operation, parameters };
    }
  }
}
