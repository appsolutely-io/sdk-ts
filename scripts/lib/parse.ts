import type { OpenAPI3 } from 'openapi-typescript';
import { isAlias, isScalar, LineCounter, parseDocument, visit } from 'yaml';

export function parseSpec(text: string): OpenAPI3 {
  const lines = new LineCounter();
  const document = parseDocument(text, {
    lineCounter: lines,
    resolveKnownTags: false,
    // A quoted status and its numeric spelling become the same JavaScript property.
    uniqueKeys: (a, b) => isScalar(a) && isScalar(b) && String(a.value) === String(b.value),
  });
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem) throw problem;
  if (document.directives.yaml.version !== '1.2') throw new Error('Use YAML 1.2 for the API document.');
  visit(document, {
    Node(key, node) {
      function refuse(reason: string): never {
        const { line, col } = lines.linePos(node.range![0]);
        throw new Error(`Unsupported YAML ${reason} at line ${line}, column ${col}.`);
      }
      if (isAlias(node)) refuse('alias');
      if (node.anchor) refuse('anchor');
      if (node.tag) refuse('tag');
      if (isScalar(node) && typeof node.value === 'number') {
        if (!Number.isFinite(node.value) || (Number.isInteger(node.value) && !Number.isSafeInteger(node.value)))
          refuse('number outside the supported range');
      }
      if (key !== 'key') return;
      if (!isScalar(node)) refuse('collection key');
      const value = node.value;
      if (value === '<<') refuse('merge key');
      if (value === '__proto__') refuse('__proto__ key');
      if (typeof value !== 'string' && !(Number.isSafeInteger(value) && String(value) === node.source))
        refuse('key (use a string or a canonical decimal integer)');
    },
  });
  return document.toJS() as OpenAPI3;
}
