/**
 * A deliberately small JSON-Schema validator (no dependency, no network).
 *
 * It supports the subset the studio's schemas actually use, and its error
 * strings are written to be pasted straight into a terminal: they name the
 * field, what was expected and what arrived.
 *
 * Supported keywords:
 *   type, properties, required, additionalProperties, items, enum, const,
 *   minimum, maximum, minItems, maxItems, minLength, maxLength, pattern,
 *   oneOf, anyOf, allOf, description, default
 */

export interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  enum?: unknown[];
  const?: unknown;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  oneOf?: Schema[];
  anyOf?: Schema[];
  allOf?: Schema[];
  description?: string;
  default?: unknown;
}

export interface ValidationIssue {
  path: string;
  message: string;
  expected?: string;
}

function typeName(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function matchesType(v: unknown, t: string): boolean {
  switch (t) {
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'integer': return typeof v === 'number' && Number.isInteger(v);
    case 'boolean': return typeof v === 'boolean';
    case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v);
    case 'array': return Array.isArray(v);
    case 'null': return v === null;
    default: return true;
  }
}

function fmt(v: unknown, max = 60): string {
  if (v === undefined) return 'missing';
  const s = typeof v === 'string' ? `"${v}"` : JSON.stringify(v);
  if (s === undefined) return String(v);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * Validate `value` against `schema`. Returns [] when valid, otherwise one issue
 * per problem, each with a dotted `path` into the document.
 */
export function validate(value: unknown, schema: Schema, basePath = ''): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const at = (p: string) => (basePath ? `${basePath}.${p}` : p);

  if (!schema || typeof schema !== 'object') return issues;

  /* --- type ------------------------------------------------------------- */
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(value, t))) {
      issues.push({
        path: basePath || '(root)',
        message: `expected ${types.join(' or ')} but found ${typeName(value)}`,
        expected: types.join('|'),
      });
      return issues;                       // further checks are meaningless
    }
  }

  /* --- enum / const ----------------------------------------------------- */
  if (schema.enum && !schema.enum.some((e) => deepEqual(e, value))) {
    issues.push({
      path: basePath || '(root)',
      message: `${fmt(value)} is not one of ${schema.enum.map((e) => fmt(e, 24)).join(', ')}`,
    });
  }
  if (schema.const !== undefined && !deepEqual(schema.const, value)) {
    issues.push({ path: basePath || '(root)', message: `must be exactly ${fmt(schema.const)}` });
  }

  /* --- numbers ---------------------------------------------------------- */
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push({ path: basePath, message: `${value} is below the minimum ${schema.minimum}` });
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push({ path: basePath, message: `${value} is above the maximum ${schema.maximum}` });
    }
  }

  /* --- strings ---------------------------------------------------------- */
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      issues.push({ path: basePath, message: `is ${value.length} characters, minimum ${schema.minLength}` });
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      issues.push({ path: basePath, message: `is ${value.length} characters, maximum ${schema.maxLength}` });
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      issues.push({ path: basePath, message: `${fmt(value)} does not match ${schema.pattern}` });
    }
  }

  /* --- arrays ----------------------------------------------------------- */
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push({ path: basePath, message: `has ${value.length} items, minimum ${schema.minItems}` });
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      issues.push({ path: basePath, message: `has ${value.length} items, maximum ${schema.maxItems}` });
    }
    if (schema.items) {
      value.forEach((item, i) => issues.push(...validate(item, schema.items!, `${basePath}[${i}]`)));
    }
  }

  /* --- objects ---------------------------------------------------------- */
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required || []) {
      if (obj[key] === undefined) {
        issues.push({ path: at(key), message: 'is required but missing' });
      }
    }
    const props = schema.properties || {};
    for (const [key, sub] of Object.entries(props)) {
      if (obj[key] !== undefined) {
        issues.push(...validate(obj[key], sub, at(key)));
      }
    }
    const extra = Object.keys(obj).filter((k) => !(k in props) && !k.startsWith('$'));
    if (schema.additionalProperties === false && extra.length) {
      issues.push({
        path: basePath || '(root)',
        message: `unknown field${extra.length > 1 ? 's' : ''}: ${extra.join(', ')}` +
                 ` (allowed: ${Object.keys(props).join(', ') || 'none'})`,
      });
    } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      for (const k of extra) {
        issues.push(...validate(obj[k], schema.additionalProperties, at(k)));
      }
    }
  }

  /* --- combinators ------------------------------------------------------ */
  for (const sub of schema.allOf || []) issues.push(...validate(value, sub, basePath));

  if (schema.oneOf || schema.anyOf) {
    const list = (schema.oneOf || schema.anyOf)!;
    const attempts = list.map((sub) => validate(value, sub, basePath));
    const ok = attempts.filter((a) => a.length === 0);
    const need = schema.oneOf ? 1 : 1;
    if (ok.length < need) {
      // Report the branch that got closest — far more useful than "no match".
      const best = attempts.reduce((a, b) => (b.length < a.length ? b : a), attempts[0]);
      const label = (schema.oneOf ? 'oneOf' : 'anyOf');
      issues.push({
        path: basePath || '(root)',
        message: `matches none of the ${list.length} ${label} shapes; closest branch fails at ` +
                 `${best[0]?.path || basePath}: ${best[0]?.message || 'no details'}`,
      });
    }
  }

  return issues;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a && b && typeof a === 'object') {
    const ka = Object.keys(a as object);
    const kb = Object.keys(b as object);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

/** Human-readable multi-line rendering of issues, capped for terminal use. */
export function formatIssues(issues: ValidationIssue[], limit = 12): string {
  const shown = issues.slice(0, limit);
  const lines = shown.map((i) => `   • ${i.path}: ${i.message}`);
  if (issues.length > limit) lines.push(`   … and ${issues.length - limit} more`);
  return lines.join('\n');
}
