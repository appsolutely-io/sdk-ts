import { isDeepStrictEqual } from 'node:util';
import { core, event, inert, other, type Field, type Form, type Node, type Row } from './grammar.ts';
import { versionedPath } from './rules.ts';

type Scope = 'core' | 'other' | 'event';
type Method = keyof (typeof core.Document.paths.forms)[0]['closed'];
type Raw = Record<string, unknown>;

export interface Operation extends Node<'Operation'> {
  scope: Scope;
  method: string;
  path: string;
}
export interface Model {
  paths: string[];
  operations: Operation[];
  events: Node<'Event'>[];
}

export const methods = Object.keys(core.Document.paths.forms[0].closed) as Method[];

const object = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const filled = (value: unknown): value is Raw => object(value) && Object.keys(value).length > 0;

export const primitives = {
  text: (value: unknown): value is string => typeof value === 'string' && value.trim() !== '',
  integer: Number.isSafeInteger,
  fraction: (value: unknown): boolean => typeof value === 'number' && value > 0 && value < 1,
  status: (value: unknown): boolean => typeof value === 'string' && /^[1-5][0-9]{2}$/.test(value),
};

/** Names a form in messages and in the record of forms that occurred. */
export function label(form: Form): string {
  if ('is' in form) return form.is === undefined ? 'absent' : String(form.is);
  // Told apart from the type names, which a field may list as fixed values.
  if ('primitive' in form) return `some ${form.primitive}`;
  if ('empty' in form) return `empty ${form.empty}`;
  if ('list' in form) return 'list';
  if ('map' in form) return `map by ${form.key}`;
  if ('closed' in form) return `map by ${Object.keys(form.closed).join(', ')}`;
  if ('pointer' in form || 'component' in form) return '$ref';
  if ('library' in form) return 'components by name';
  return [form.node, form.key, form.value].filter(Boolean).join(' ');
}

function fits(form: Form, value: unknown): boolean {
  if ('is' in form) return value === form.is;
  if ('primitive' in form) return primitives[form.primitive](value);
  if ('empty' in form) return isDeepStrictEqual(value, form.empty === 'list' ? [] : {});
  if ('list' in form) return Array.isArray(value) && value.length > 0;
  if ('pointer' in form) return typeof value === 'string';
  if ('component' in form) return object(value) && Object.hasOwn(value, '$ref');
  if (!('node' in form) || !form.key) return filled(value);
  return object(value) && Object.hasOwn(value, form.key) && (!form.value || value[form.key] === form.value);
}

function found(value: unknown): string {
  if (Array.isArray(value)) return `a list of ${value.length}`;
  return object(value) ? `an object with ${Object.keys(value).join(', ') || 'no keys'}` : `${JSON.stringify(value)}`;
}

const repeats = (values: unknown[]): boolean =>
  values.some((entry, i) => values.slice(0, i).some((earlier) => isDeepStrictEqual(earlier, entry)));

/** The rows that apply in a scope. An event body may use what an input or an answer may use. */
function rowsFor(kind: string, scope: Scope): Row[] {
  const table: Record<string, Row> = { ...core, ...event };
  const kinds = scope === 'event' && (kind === 'Input' || kind === 'Output') ? ['Input', 'Output'] : [kind];
  const rows = [...kinds.map((name) => table[name]), scope === 'other' ? other[kind] : undefined];
  return rows.filter((row) => row !== undefined);
}

const mixturePrefix = 'mixed ';

// Null beside one name only constrains the value. Several other names are a mixture.
function typeNames(value: unknown): unknown[] | null {
  const names: unknown[] = Array.isArray(value) ? value : [value];
  if (value === undefined || names.length === 0) return [value];
  if (!names.every((name): name is string => typeof name === 'string' && !name.startsWith(mixturePrefix))) return null;
  const nonNull = names.filter((name) => name !== 'null');
  if (nonNull.length > 1) return nonNull.map((name) => `${mixturePrefix}${name}`);
  return nonNull.length ? nonNull : names;
}

/** Reads the document once. Problems on versioned paths refuse it, problems elsewhere are reported. */
export function readModel(document: unknown): { model: Model; reports: string[]; occurred: Set<string> } {
  const refusals: string[] = [];
  const reports: string[] = [];
  const occurred = new Set<string>();
  const parsed = new Map<string, unknown>();
  const active = new Set<string>();
  // A component is read once, so its problems name the first place outside the components that led there.
  let origin = '';
  const problem = (scope: Scope, message: string) =>
    void (scope === 'core' ? refusals : reports).push(message + origin);

  function read(kind: string, value: Raw, place: string, scope: Scope): Raw {
    const id = value.operationId;
    const at = (kind === 'Operation' || kind === 'Event') && primitives.text(id) ? id : place;
    const rows = rowsFor(kind, scope);
    const isSchema = rows.some((row) => Object.hasOwn(row, '$ref'));
    const types = isSchema ? typeNames(Object.hasOwn(value, 'type') ? value.type : undefined) : [];
    const open: Row = isSchema ? inert : {};
    const known = new Set([...rows, open].flatMap((row) => Object.keys(row)));
    const reference = isSchema && Object.hasOwn(value, '$ref');
    for (const key of Object.keys(value))
      if (!known.has(key) || (reference && key !== '$ref' && key !== 'description'))
        problem(scope, `${at}: unsupported ${key}${known.has(key) ? ' beside $ref' : ''}`);
    const facts: Raw = {};
    for (const key of known) {
      const fields: Field[] = (open[key] ? [open] : rows).flatMap((row) => row[key] ?? []);
      const forms = fields.flatMap((field) => field.forms);
      const raw = Object.hasOwn(value, key) ? value[key] : undefined;
      const name = open[key] ? '' : `${scope} ${kind}.${key}`;
      let fact: unknown = null;
      if (isSchema && key === 'type' && Array.isArray(raw) && repeats(raw))
        problem(scope, `${at} type: duplicate entry`);
      if (!reference || raw !== undefined) {
        const parts = isSchema && key === 'type' ? types : [raw];
        if (parts === null) problem(scope, `${at} ${key}: expected type names, found ${found(raw)}`);
        else for (const part of parts) fact = pick(forms, part, `${at} ${key}`, name, scope);
      }
      for (const field of fields) if ('fact' in field) facts[field.fact] = fact;
    }
    if (types?.includes('array') && !Object.hasOwn(value, 'items')) problem(scope, `${at}: array without items`);
    return facts;
  }

  function follow(section: string, kind: string, ref: unknown, at: string, scope: Scope) {
    if (typeof ref !== 'string') return problem(scope, `${at}: cannot resolve ${found(ref)}`);
    const name = new RegExp(`^#/components/${section}/([A-Za-z0-9._-]+)$`).exec(ref)?.[1];
    if (name === undefined) return problem(scope, `${at}: cannot resolve ${ref}`);
    let target: unknown = document;
    for (const step of ['components', section, name]) target = object(target) ? target[step] : undefined;
    const key = `${scope} ${kind} ${name}`;
    if (!filled(target) || active.has(key))
      return void problem(scope, `${at}: ${active.has(key) ? 'cyclic reference' : 'cannot resolve'} ${ref}`);
    if (!parsed.has(key)) {
      const outer = origin;
      origin ||= ` (first used by ${at})`;
      active.add(key);
      parsed.set(key, read(kind, target, name, scope));
      active.delete(key);
      origin = outer;
    }
    occurred.add(`${section}/${name}`);
    return { component: name, schema: parsed.get(key) };
  }

  function pick(forms: readonly Form[], value: unknown, at: string, name: string, scope: Scope): unknown {
    const fitting = forms.filter((form) => fits(form, value));
    const [form] = fitting;
    if (name) for (const entry of fitting) occurred.add(`${name} ${label(entry)}`);
    if (!form) return problem(scope, `${at}: expected ${forms.map(label).join(' or ')}, found ${found(value)}`) ?? null;
    if ('list' in form) {
      const values = value as unknown[];
      if (repeats(values)) problem(scope, `${at}: duplicate entry`);
      const inner = fitting.flatMap((entry) => ('list' in entry ? entry.list : []));
      return values
        .map((entry, i) => pick(inner, entry, `${at} ${i}`, name && `${name} list`, scope))
        .filter((entry) => entry !== null);
    }
    if ('map' in form || 'closed' in form) {
      const entries = Object.entries(value as Raw).map(([key, entry]) => {
        if ('map' in form) {
          if (!primitives[form.key](key)) problem(scope, `${at}: expected ${form.key} as a key, found "${key}"`);
          return [key, pick(form.map, entry, `${at} ${key}`, name && `${name} map`, scope)];
        }
        if (form.scoped) {
          const next = form.scoped === 'event' ? 'event' : versionedPath(key) ? 'core' : 'other';
          return [key, pick([{ closed: form.closed }], entry, `${at} ${key}`, name.replace(scope, next), next)];
        }
        const inner = fitting.flatMap((each) =>
          'closed' in each && Object.hasOwn(each.closed, key) ? each.closed[key]! : [],
        );
        if (!inner.length) return [problem(scope, `${at}: unsupported ${key}`), null];
        return [key, pick(inner, entry, `${at} ${key}`, name && `${name} ${key}`, scope)];
      });
      return entries.filter(([, entry]) => entry !== null);
    }
    if ('pointer' in form) return follow('schemas', form.pointer, value, at, scope) ?? null;
    if ('component' in form) {
      const { $ref, ...beside } = value as Raw;
      if (filled(beside)) problem(scope, `${at}: unsupported ${Object.keys(beside).join(', ')} beside $ref`);
      return follow(form.component, form.node, $ref, at, scope)?.schema ?? null;
    }
    if ('empty' in form) return [];
    return 'node' in form ? read(form.node, value as Raw, at, scope) : (value ?? null);
  }

  const root = pick([{ node: 'Document' }], document, 'Document', '', 'core') as Node<'Document'>;
  if (refusals.length)
    throw new Error(
      `Unsupported API document. Correct it, or accept the new form in scripts/lib/grammar.ts:\n${refusals.join('\n')}`,
    );
  // An entry that cannot be read still has a path for the rules on its text.
  const raw = document as { paths: Raw; components: Raw };
  for (const [section, entries] of Object.entries(raw.components))
    for (const name of section === 'securitySchemes' ? [] : Object.keys(entries as Raw))
      if (!occurred.has(`${section}/${name}`)) reports.push(`components ${section} ${name}: nothing refers to it`);
  const paths = root.paths ?? [];
  const operations = paths.flatMap(([path, entries]) => {
    const scope: Scope = versionedPath(path) ? 'core' : 'other';
    return methods.flatMap((name) =>
      entries
        .filter(([method]) => method === name)
        .map(([method, facts]) => ({ ...facts, scope, method: method.toUpperCase(), path })),
    );
  });
  const events = (root.events ?? []).flatMap(([, entries]) => entries.map(([, entry]) => entry));
  return { model: { paths: Object.keys(raw.paths), operations, events }, reports, occurred };
}
