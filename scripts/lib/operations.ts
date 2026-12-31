import type { OpenAPI3, OperationObject, ParameterObject, PathItemObject } from 'openapi-typescript';
import { methods, object, parameterKey, resolve } from './route-shape.ts';

interface Operation {
  path: string;
  method: string;
  operation: OperationObject;
  parameters: Map<string, ParameterObject>;
}

export function* operations(document: OpenAPI3, paths = document.paths): Generator<Operation> {
  for (const [path, value] of Object.entries(paths ?? {})) {
    if (!object(value)) continue;
    const item = resolve<PathItemObject>(document, value, `Path item ${path}`);
    for (const method of methods) {
      const entry = item[method];
      if (!object(entry)) continue;
      const request = `${method.toUpperCase()} ${path}`;
      const operation = resolve<OperationObject>(document, entry, request);
      const parameters = new Map<string, ParameterObject>();
      const entries = [item.parameters, operation.parameters].flatMap((list) => (Array.isArray(list) ? list : []));
      for (const [index, value] of entries.entries()) {
        if (!object(value)) continue;
        const location = `${operation.operationId ?? request} parameter ${index}`;
        const parameter = resolve<ParameterObject>(document, value, location);
        if (typeof parameter.name !== 'string') continue;
        parameters.set(parameterKey(parameter), parameter);
      }
      yield { path, method: method.toUpperCase(), operation, parameters };
    }
  }
}
