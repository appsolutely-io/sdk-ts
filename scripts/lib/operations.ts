import type { OpenAPI3, OperationObject, ParameterObject, PathItemObject } from 'openapi-typescript';
import { methods, parameterKey, resolve } from './route-shape.ts';

interface Operation {
  path: string;
  method: string;
  operation: OperationObject;
  parameters: Map<string, ParameterObject>;
}

export function* operations(document: OpenAPI3, paths = document.paths): Generator<Operation> {
  for (const [path, value] of Object.entries(paths ?? {})) {
    const item = resolve<PathItemObject>(document, value, `Path item ${path}`);
    for (const method of methods) {
      const entry = item[method];
      if (entry === undefined) continue;
      const request = `${method.toUpperCase()} ${path}`;
      const operation = resolve<OperationObject>(document, entry, request);
      const parameters = new Map<string, ParameterObject>();
      for (const [index, value] of [...(item.parameters ?? []), ...(operation.parameters ?? [])].entries()) {
        const location = `${operation.operationId ?? request} parameter ${index}`;
        const parameter = resolve<ParameterObject>(document, value, location);
        parameters.set(parameterKey(parameter), parameter);
      }
      yield { path, method: method.toUpperCase(), operation, parameters };
    }
  }
}
