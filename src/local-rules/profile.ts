export const LOCAL_RULE_ENGINE_REVISION = 5;
export const LOCAL_RULE_GEOMETRY_REVISION = 2;

const RULES = {
  unruledTables: {
    enabled: true,
    minRows: { fallback: 3, minimum: 1, integer: true },
    minColumns: { fallback: 2, minimum: 1, integer: true },
  },
  graphicLabels: { enabled: true, maxFontSizeEm: 1.4, maxGapEm: 0.8 },
  ruledTables: { enabled: true, endpointToleranceEm: 0.2 },
  compoundPanels: {
    enabled: true,
    maxGapEm: 1.5,
    minOverlapRatio: { fallback: 0.4, maximum: 1 },
    maxRepeatedGapRatio: { fallback: 0.25, maximum: 1 },
  },
};
const ASSOCIATION = { maxDistanceLines: 5, minWidthEm: 3, minHeightEm: 2 };

interface NumericSetting {
  readonly fallback: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly integer?: boolean;
}
type Setting = boolean | number | NumericSetting;
type Values<T> = { readonly [K in keyof T]: T[K] extends boolean ? boolean : number };
type Rules = { readonly [K in keyof typeof RULES]: Values<(typeof RULES)[K]> };

export interface LocalRuleOptions {
  readonly version?: 1;
  readonly rules?: { readonly [K in keyof Rules]?: Partial<Rules[K]> };
  readonly association?: Partial<Values<typeof ASSOCIATION>>;
}

export interface LocalRuleProfile {
  readonly version: 1;
  readonly rules: Rules;
  readonly association: Values<typeof ASSOCIATION>;
  /** Canonical effective configuration, including engine, geometry and rule revisions. Not a secret. */
  readonly fingerprint: string;
}

function section(value: unknown, path: string, keys: readonly string[]): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${path} must be an object`);
  const result = value as Record<string, unknown>;
  for (const key of Object.keys(result))
    if (!keys.includes(key)) throw new Error(`Unknown local rule parameter: ${path}.${key}`);
  return result;
}

function setting(value: unknown, spec: Setting, path: string): boolean | number {
  if (typeof spec === 'boolean') {
    if (value === undefined) return spec;
    if (typeof value !== 'boolean') throw new Error(`${path} must be a boolean`);
    return value;
  }
  const {
    fallback,
    minimum = 0,
    maximum = Infinity,
    integer = false,
  }: NumericSetting = typeof spec === 'number' ? { fallback: spec } : spec;
  if (value === undefined) return fallback;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value <= minimum ||
    value > maximum ||
    (integer && !Number.isInteger(value))
  )
    throw new Error(
      `${path} must be ${integer ? 'an integer' : 'a finite number'} > ${minimum}${Number.isFinite(maximum) ? ` and <= ${maximum}` : ''}`,
    );
  return value;
}

function settings<T extends Record<string, Setting>>(
  raw: Record<string, unknown>,
  path: string,
  specs: T,
): Values<T> {
  const entries = Object.entries(specs).map(([key, spec]): [string, boolean | number] => [
    key,
    setting(raw[key], spec, `${path}.${key}`),
  ]);
  // Every schema key is emitted in schema order, with its corresponding scalar type.
  return Object.freeze(Object.fromEntries(entries)) as Values<T>;
}

function resolve(input: unknown): LocalRuleProfile {
  const root = section(input, 'localRules', ['version', 'rules', 'association']);
  if (root.version !== undefined && root.version !== 1)
    throw new Error('Unsupported local rule profile version');
  const r = section(root.rules, 'rules', Object.keys(RULES));
  const u = section(r.unruledTables, 'rules.unruledTables', Object.keys(RULES.unruledTables));
  const g = section(r.graphicLabels, 'rules.graphicLabels', Object.keys(RULES.graphicLabels));
  const t = section(r.ruledTables, 'rules.ruledTables', Object.keys(RULES.ruledTables));
  const c = section(r.compoundPanels, 'rules.compoundPanels', Object.keys(RULES.compoundPanels));
  const a = section(root.association, 'association', Object.keys(ASSOCIATION));
  const rules = Object.freeze({
    unruledTables: settings(u, 'rules.unruledTables', RULES.unruledTables),
    graphicLabels: settings(g, 'rules.graphicLabels', RULES.graphicLabels),
    ruledTables: settings(t, 'rules.ruledTables', RULES.ruledTables),
    compoundPanels: settings(c, 'rules.compoundPanels', RULES.compoundPanels),
  });
  const association = settings(a, 'association', ASSOCIATION);
  const fingerprint = JSON.stringify([
    LOCAL_RULE_ENGINE_REVISION,
    LOCAL_RULE_GEOMETRY_REVISION,
    1,
    ['unruledTables', 4, rules.unruledTables],
    ['graphicLabels', 4, rules.graphicLabels],
    ['ruledTables', 2, rules.ruledTables],
    ['compoundPanels', 2, rules.compoundPanels],
    association,
  ]);
  return Object.freeze({ version: 1, rules, association, fingerprint });
}

export const DEFAULT_LOCAL_RULE_PROFILE: LocalRuleProfile = resolve(undefined);

/** Validate once per extraction/configuration change, never once per page or rule. */
export function resolveLocalRuleProfile(input?: unknown): LocalRuleProfile {
  return input === undefined ? DEFAULT_LOCAL_RULE_PROFILE : resolve(input);
}

/** Empty advanced preference means the standard profile. Invalid configuration never silently falls back. */
export function parseLocalRuleProfile(text: string): LocalRuleProfile {
  if (typeof text !== 'string') throw new Error('Local rule profile must be a JSON string');
  if (!text.trim()) return DEFAULT_LOCAL_RULE_PROFILE;
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new Error('Local rule profile must be valid JSON');
  }
  return resolveLocalRuleProfile(input);
}
