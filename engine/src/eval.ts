/*
 * Works out what the values in the Terraform code are, as far as the code alone tells: variables with a default, locals,
 * for_each and count, functions and local modules. What only AWS knows, such as an ARN, stays a reference to its resource.
 */
import { lineAt, parseHcl, parseJson, parseTemplate, type Block, type Body, type Expr, type Problem } from './hcl.ts';

export type Val = null | boolean | number | string | Val[] | Obj | Ref | Tpl | Unknown | Json | Res | Inst | Space;

/** A map or object. A class of its own, so that names like "constructor" are only data. */
export class Obj {
  constructor(readonly map: Map<string, Val> = new Map()) {}
  get(key: string) {
    return this.map.get(key);
  }
}

/** One attribute of a resource, for example aws_sqs_queue.jobs.arn. */
export class Ref {
  constructor(
    readonly inst: Inst,
    readonly path: string[],
  ) {}
}

/** A text of which some parts are only known to AWS. */
export class Tpl {
  constructor(readonly parts: Val[]) {}
}

/** The result of jsonencode(...), still readable. */
export class Json {
  constructor(readonly of: Val) {}
}

/** A value the code doesn't tell. `from` keeps what it was made of, so connections aren't lost. */
export class Unknown {
  constructor(readonly from: Val[] = []) {}
}

/** var, local, data... before a name follows. */
class Space {
  constructor(
    readonly kind: string,
    readonly mod: Mod,
    readonly type = '',
  ) {}
}

/** A resource, data source or module block. With for_each or count it stands for several. */
export class Res {
  private found?: Inst[];
  private busy = false;
  /** for_each or count can't be worked out from the code */
  open = false;
  keyed: 'one' | 'count' | 'each' = 'one';
  /** how many were left out, because nobody can read a chart with thousands of boxes */
  hidden = 0;

  constructor(
    readonly mod: Mod,
    readonly mode: 'managed' | 'data' | 'module',
    readonly type: string,
    readonly name: string,
    readonly block: Block,
    readonly file: string,
  ) {}

  get address() {
    const own = this.mode === 'module' ? `module.${this.name}` : `${this.mode === 'data' ? 'data.' : ''}${this.type}.${this.name}`;
    return this.mod.address ? `${this.mod.address}.${own}` : own;
  }

  get instances(): Inst[] {
    if (this.found) return this.found;
    if (this.busy) return [];
    this.busy = true;
    const attr = (name: string) => this.block.body.attrs.find((a) => a.name === name)?.expr;
    const [count, each, enabled] = [attr('count'), attr('for_each'), enabledOf(this.block)];
    let list: Inst[];
    if (count) {
      this.keyed = 'count';
      const n = known(this.mod.eval(count));
      if (typeof n === 'number' || typeof n === 'boolean' || (typeof n === 'string' && /^\d+$/.test(n))) {
        this.hidden = Math.max(0, Number(n) - MOST);
        list = Array.from({ length: Math.min(Number(n), MOST) }, (_, i) => new Inst(this, i));
      } else {
        this.open = true;
        list = [new Inst(this, undefined)];
      }
    } else if (each) {
      this.keyed = 'each';
      const over = entries(this.mod.eval(each), true);
      if (over) {
        this.hidden = Math.max(0, over.length - MOST);
        list = over.slice(0, MOST).map(([k, v]) => new Inst(this, k, v));
      } else {
        this.open = true;
        list = [new Inst(this, undefined, new Unknown([this.mod.eval(each)]))];
      }
    } else if (enabled && known(this.mod.eval(enabled)) === false) list = [];
    else list = [new Inst(this)];
    this.busy = false;
    return (this.found = list);
  }

  at(key: Val): Val {
    const k = known(key);
    if (this.keyed === 'one') return k === 0 ? (this.instances[0] ?? null) : new Unknown([this]);
    const hit = this.instances.find((i) => i.key !== undefined && String(i.key) === String(k));
    if (hit) return hit;
    // an unknown key could mean any of them
    return this.open && this.instances.length ? this.instances[0] : typeof k === 'string' || typeof k === 'number' ? new Unknown() : new Unknown([...this.instances, key]);
  }
}

/** lifecycle { enabled = ... } */
function enabledOf(block: Block) {
  return block.body.blocks.find((b) => b.type === 'lifecycle')?.body.attrs.find((a) => a.name === 'enabled')?.expr;
}

export class Inst {
  private values?: Obj;
  private busy = new Set<string>();
  private readonly done = new Map<string, Val>();
  child?: Mod;

  constructor(
    readonly res: Res,
    readonly key?: string | number,
    readonly each?: Val,
  ) {}

  get type() {
    return this.res.type;
  }

  get address() {
    const { address, keyed } = this.res;
    if (keyed === 'one') return address;
    return `${address}[${this.key === undefined ? '*' : typeof this.key === 'number' ? this.key : JSON.stringify(this.key)}]`;
  }

  private get scope(): Vars {
    const vars: Vars = new Map();
    const key: Val = this.key ?? new Unknown();
    if (this.res.keyed === 'each') vars.set('each', new Obj(new Map([['key', key], ['value', this.each ?? new Unknown()]])));
    if (this.res.keyed === 'count') vars.set('count', new Obj(new Map([['index', key]])));
    vars.set('self', this);
    return vars;
  }

  /** The configured value of one attribute, or undefined if the code doesn't set it. */
  attr(name: string): Val | undefined {
    if (this.done.has(name)) return this.done.get(name);
    if (this.busy.has(name)) return new Unknown();
    const { attrs, blocks } = this.res.block.body;
    if (!attrs.some((a) => a.name === name) && !blocks.some((b) => b.type === name || (b.type === 'dynamic' && b.labels[0] === name))) return undefined;
    this.busy.add(name);
    const only: Body = { attrs: attrs.filter((a) => a.name === name), blocks: blocks.filter((b) => (b.type === 'dynamic' ? b.labels[0] : b.type) === name) };
    const value = this.res.mod.evalBody(only, this.scope).get(name) ?? null;
    this.busy.delete(name);
    this.done.set(name, value);
    return value;
  }

  /** Everything the code sets. */
  get attrs(): Obj {
    if (this.values) return this.values;
    const names = new Set([...this.res.block.body.attrs.map((a) => a.name), ...this.res.block.body.blocks.map((b) => (b.type === 'dynamic' ? b.labels[0] : b.type))]);
    this.values = new Obj(new Map([...names].map((n) => [n, this.attr(n) ?? null])));
    return this.values;
  }
}

type Vars = Map<string, Val>;
const MOST = 60;
const MAX_MODULES = 400;

/** One folder of Terraform code: the root, or a local module with the values it was called with. */
export class Mod {
  readonly resources = new Map<string, Res>();
  readonly data = new Map<string, Res>();
  readonly modules = new Map<string, Res>();
  private readonly locals = new Map<string, Expr>();
  private readonly variables = new Map<string, Block>();
  private readonly outputs = new Map<string, Expr>();
  private readonly cache = new Map<string, Val>();
  private readonly busy = new Set<string>();

  constructor(
    readonly project: Project,
    readonly dir: string,
    readonly address: string,
    private readonly given: Map<string, () => Val> | undefined,
    readonly depth: number,
  ) {
    for (const { file, body } of project.parsed(dir)) {
      for (const block of body.blocks) {
        const [first = '', second = ''] = block.labels;
        const add = (mode: Res['mode'], type: string, name: string) => new Res(this, mode, type, name, block, file);
        if (block.type === 'resource') this.resources.set(`${first}.${second}`, add('managed', first, second));
        else if (block.type === 'data' || block.type === 'ephemeral') this.data.set(`${first}.${second}`, add('data', first, second));
        else if (block.type === 'module') this.modules.set(first, add('module', 'module', first));
        else if (block.type === 'locals') for (const a of block.body.attrs) this.locals.set(a.name, a.expr);
        else if (block.type === 'variable') this.variables.set(first, block);
        else if (block.type === 'output') {
          const value = block.body.attrs.find((a) => a.name === 'value');
          if (value) this.outputs.set(first, value.expr);
        }
      }
    }
  }

  get everything(): Res[] {
    return [...this.resources.values(), ...this.data.values(), ...this.modules.values()];
  }

  private once(key: string, make: () => Val): Val {
    if (this.cache.has(key)) return this.cache.get(key)!;
    if (this.busy.has(key)) return new Unknown();
    this.busy.add(key);
    const value = make();
    this.busy.delete(key);
    this.cache.set(key, value);
    return value;
  }

  variable(name: string): Val {
    return this.once(`var.${name}`, () => {
      const block = this.variables.get(name);
      const attr = (key: string) => block?.body.attrs.find((a) => a.name === key)?.expr;
      const type = attr('type');
      const given = this.given?.get(name)?.();
      const fallback = attr('default');
      const value = given !== undefined && given !== null ? given : fallback ? this.eval(fallback) : new Unknown();
      return type ? withDefaults(value, type, this) : value;
    });
  }

  local(name: string): Val {
    const expr = this.locals.get(name);
    return expr ? this.once(`local.${name}`, () => this.eval(expr)) : new Unknown();
  }

  output(name: string): Val {
    const expr = this.outputs.get(name);
    return expr ? this.once(`output.${name}`, () => this.eval(expr)) : new Unknown();
  }

  /** The local module behind a module block, or undefined when its code is somewhere else. */
  child(inst: Inst): Mod | undefined {
    if (inst.child) return inst.child;
    const source = inst.attr('source');
    if (typeof source !== 'string' || !/^\.\.?(\/|$)/.test(source)) return undefined;
    const dir = join(this.dir, source);
    if (dir === undefined || !this.project.parsed(dir).length || this.depth >= 12 || this.project.modules >= MAX_MODULES) return undefined;
    this.project.modules++;
    const given = new Map<string, () => Val>();
    for (const a of inst.res.block.body.attrs) if (!MODULE_WORDS.has(a.name)) given.set(a.name, () => inst.attr(a.name) ?? null);
    return (inst.child = new Mod(this.project, dir, inst.address, given, this.depth + 1));
  }

  // ---- expressions

  eval(expr: Expr, vars: Vars = NONE): Val {
    if (++this.project.steps > this.project.maxSteps) return new Unknown();
    switch (expr.k) {
      case 'lit':
        return expr.v;
      case 'tpl':
        return glue(expr.parts.map((p) => (typeof p === 'string' ? p : this.eval(p, vars))));
      case 'ref':
        return this.root(expr.root, vars);
      case 'get':
        return get(this.eval(expr.of, vars), expr.name);
      case 'idx': {
        const key = this.eval(expr.key, vars);
        return index(this.eval(expr.of, vars), key);
      }
      case 'splat': {
        const of = this.eval(expr.of, vars);
        const list = of === null ? [] : (entries(of, false)?.map(([, v]) => v) ?? (of instanceof Unknown ? undefined : [of]));
        const each = (item: Val) => this.eval(expr.each, new Map(vars).set('*', item));
        return list ? list.map(each) : new Unknown([each(of)]);
      }
      case 'arr':
        return expr.items.map((i) => this.eval(i, vars));
      case 'obj': {
        const map = new Map<string, Val>();
        const loose: Val[] = [];
        for (const [k, v] of expr.items) {
          const key = this.eval(k, vars);
          const name = known(key);
          const value = this.eval(v, vars);
          if (name === undefined || name === null || typeof name === 'object') loose.push(key, value);
          else map.set(String(name), value);
        }
        if (loose.length) map.set(`(${map.size})`, new Unknown(loose));
        return new Obj(map);
      }
      case 'for':
        return this.evalFor(expr, vars);
      case 'cond': {
        const test = this.eval(expr.test, vars);
        const value = known(test);
        if (value === true || value === 'true') return this.eval(expr.yes, vars);
        if (value === false || value === 'false') return this.eval(expr.no, vars);
        const [yes, no] = [this.eval(expr.yes, vars), this.eval(expr.no, vars)];
        // "switched on ? something : nothing" is drawn as switched on
        if (empty(no)) return yes;
        if (empty(yes)) return no;
        return new Unknown([yes, no]);
      }
      case 'un': {
        const a = this.eval(expr.a, vars);
        const value = known(a);
        if (expr.op === '!' && typeof value === 'boolean') return !value;
        if (expr.op === '-' && typeof value === 'number') return -value;
        return new Unknown([a]);
      }
      case 'bin':
        return binary(expr.op, this.eval(expr.a, vars), this.eval(expr.b, vars));
      case 'call':
        return this.call(expr.name, expr, vars);
    }
  }

  private root(name: string, vars: Vars): Val {
    const own = vars.get(name);
    if (own !== undefined) return own;
    if (name === 'var' || name === 'local' || name === 'data' || name === 'module' || name === 'ephemeral') return new Space(name === 'ephemeral' ? 'data' : name, this);
    if (name === 'path') return new Obj(new Map([['module', this.dir || '.'], ['root', this.project.root || '.'], ['cwd', this.project.root || '.']]));
    if (name === 'terraform') return new Obj(new Map([['workspace', 'default']]));
    if (name === 'each' || name === 'count' || name === 'self' || name === '*') return new Unknown();
    return new Space('type', this, name);
  }

  private evalFor(expr: Expr & { k: 'for' }, vars: Vars): Val {
    const list = this.eval(expr.list, vars);
    const over = entries(list, false);
    const scope = (key: Val, value: Val) => {
      const inner = new Map(vars).set(expr.valVar, value);
      return expr.keyVar ? inner.set(expr.keyVar, key) : inner;
    };
    if (!over) {
      const inner = scope(new Unknown(), new Unknown([list]));
      return new Unknown([this.eval(expr.val, inner), ...(expr.key ? [this.eval(expr.key, inner)] : [])]);
    }
    const kept = over.map(([k, v]) => scope(k, v)).filter((s) => !expr.cond || known(this.eval(expr.cond, s)) !== false);
    if (!expr.key) return kept.map((s) => this.eval(expr.val, s));
    const map = new Map<string, Val>();
    for (const [i, s] of kept.entries()) {
      const key = known(this.eval(expr.key, s));
      const name = key === undefined || key === null || typeof key === 'object' ? `(${i})` : String(key);
      const value = this.eval(expr.val, s);
      map.set(name, expr.group ? [...((map.get(name) as Val[]) ?? []), value] : value);
    }
    return new Obj(map);
  }

  /** The content of a block: its attributes, and for every kind of block inside it a list. */
  evalBody(body: Body, vars: Vars): Obj {
    const map = new Map<string, Val>();
    for (const a of body.attrs) map.set(a.name, this.eval(a.expr, vars));
    const add = (type: string, value: Val) => {
      const list = map.get(type);
      map.set(type, Array.isArray(list) ? [...list, value] : [value]);
    };
    for (const b of body.blocks) {
      if (b.type !== 'dynamic') {
        add(b.type, this.evalBody(b.body, vars));
        continue;
      }
      const content = b.body.blocks.find((c) => c.type === 'content');
      const each = b.body.attrs.find((a) => a.name === 'for_each');
      if (!content || !each) continue;
      const iterator = b.body.attrs.find((a) => a.name === 'iterator')?.expr;
      const name = iterator?.k === 'ref' ? iterator.root : b.labels[0];
      const list = this.eval(each.expr, vars);
      const items: [Val, Val][] = entries(list, true) ?? [[new Unknown(), new Unknown([list])]];
      for (const [key, value] of items.slice(0, MOST)) add(b.labels[0], this.evalBody(content.body, new Map(vars).set(name, new Obj(new Map([['key', key], ['value', value]])))));
    }
    return new Obj(map);
  }

  private call(name: string, expr: Expr & { k: 'call' }, vars: Vars): Val {
    if (name === 'try' || name === 'coalesce') {
      // the first one that the code tells
      const all = expr.args.map((a) => this.eval(a, vars));
      return all.find((v) => v !== null && v !== '' && !(v instanceof Unknown)) ?? new Unknown(all);
    }
    let args = expr.args.map((a) => this.eval(a, vars));
    if (expr.spread) {
      const last = entries(args.at(-1)!, false);
      if (!last) return new Unknown(args);
      args = [...args.slice(0, -1), ...last.map(([, v]) => v)];
    }
    if (name === 'file' || name === 'templatefile') {
      const path = known(args[0]);
      const content = typeof path === 'string' ? this.project.text(path) : undefined;
      if (content === undefined) return new Unknown(args.slice(1));
      if (name === 'file') return content;
      const given = args[1] instanceof Obj ? args[1].map : new Map<string, Val>();
      return this.eval(parseTemplate(content), new Map(given));
    }
    return FUNCTIONS[name]?.(...args) ?? new Unknown(args);
  }
}

const NONE: Vars = new Map();
const MODULE_WORDS = new Set(['source', 'version', 'providers', 'count', 'for_each', 'depends_on']);

// ---- reading values

/** The plain value, if the code alone gives it. An attribute of a resource counts when the code sets it to one. */
export function known(v: Val | undefined): undefined | null | boolean | number | string | Val[] | Obj {
  if (v === undefined || v === null || typeof v !== 'object') return v;
  if (v instanceof Obj || Array.isArray(v)) return v;
  if (v instanceof Ref) return v.path.length === 1 && !COMPUTED.has(v.path[0]) ? known(v.inst.attr(v.path[0])) : undefined;
  if (v instanceof Tpl) {
    const parts = v.parts.map(known);
    return parts.every((p) => p !== undefined && p !== null && typeof p !== 'object') ? parts.join('') : undefined;
  }
  return undefined;
}
const COMPUTED = new Set(['id', 'arn']);

/** The text with "*" for whatever the code doesn't tell. */
export function textOf(v: Val | undefined): string {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'object') return String(v);
  if (v instanceof Tpl) return v.parts.map(textOf).join('');
  const plain = known(v);
  return plain === undefined || plain === null || typeof plain === 'object' ? '*' : String(plain);
}

/** Key and value pairs. `instances`: whether a resource with for_each gives its instances. */
function entries(v: Val, instances: boolean): [string | number, Val][] | undefined {
  if (v === null) return [];
  if (Array.isArray(v)) return v.map((x, i) => (instances && typeof x === 'string' ? [x, x] : [i, x]));
  if (v instanceof Obj) return [...v.map];
  if (v instanceof Res) return v.open ? undefined : v.keyed === 'one' ? undefined : v.instances.map((i) => [i.key!, i]);
  if (v instanceof Ref) {
    const value = known(v);
    return Array.isArray(value) || value instanceof Obj ? entries(value, instances) : undefined;
  }
  return undefined;
}

function empty(v: Val) {
  return v === null || v === '' || v === 0 || (Array.isArray(v) && !v.length) || (v instanceof Obj && !v.map.size);
}

function get(of: Val, name: string): Val {
  if (of instanceof Space) {
    const { mod, kind, type } = of;
    if (kind === 'var') return mod.variable(name);
    if (kind === 'local') return mod.local(name);
    if (kind === 'module') return mod.modules.get(name) ?? new Unknown();
    if (kind === 'data') return new Space('dataType', mod, name);
    return (kind === 'dataType' ? mod.data : mod.resources).get(`${type}.${name}`) ?? new Unknown();
  }
  if (of instanceof Obj) return of.get(name) ?? (of.map.size && [...of.map.values()].some((v) => v instanceof Unknown) ? new Unknown([...of.map.values()].filter((v) => v instanceof Unknown)) : null);
  if (of instanceof Res) {
    if (of.keyed === 'one') return of.instances.length ? get(of.instances[0], name) : null;
    return of.instances.length ? new Unknown(of.instances.map((i) => get(i, name))) : null;
  }
  if (of instanceof Inst) {
    if (of.res.mode !== 'module') return new Ref(of, [name]);
    const child = of.res.mod.child(of);
    return child ? child.output(name) : new Ref(of, [name]);
  }
  if (of instanceof Ref) {
    // deeper into something the code sets itself
    const own = of.path.length === 1 ? of.inst.attr(of.path[0]) : undefined;
    if (own instanceof Obj && own.map.has(name)) return own.get(name)!;
    return new Ref(of.inst, [...of.path, name]);
  }
  if (Array.isArray(of)) return of.length === 1 ? get(of[0], name) : new Unknown(of.map((o) => get(o, name)));
  if (of instanceof Unknown) return new Unknown(of.from.map((f) => (f instanceof Unknown || f instanceof Obj || f instanceof Res || f instanceof Inst || Array.isArray(f) ? get(f, name) : f)));
  return new Unknown([of]);
}

function index(of: Val, key: Val): Val {
  const k = known(key);
  if (of instanceof Res) return of.at(key);
  if (Array.isArray(of)) return typeof k === 'number' || (typeof k === 'string' && /^\d+$/.test(k)) ? (of.at(Number(k)) ?? new Unknown()) : new Unknown(of);
  if (of instanceof Obj && (typeof k === 'string' || typeof k === 'number')) return get(of, String(k));
  if (of instanceof Obj) return new Unknown([...of.map.values()]);
  if (of instanceof Ref) {
    const own = of.path.length === 1 ? of.inst.attr(of.path[0]) : undefined;
    if (Array.isArray(own) || own instanceof Obj) return index(own, key);
    return new Ref(of.inst, [...of.path, typeof k === 'string' || typeof k === 'number' ? String(k) : '*']);
  }
  if (of instanceof Unknown) return new Unknown(of.from.map((f) => (Array.isArray(f) || f instanceof Obj || f instanceof Res || f instanceof Unknown ? index(f, key) : f)));
  if (of instanceof Space) return get(of, String(k ?? '*'));
  return new Unknown([of]);
}

function glue(parts: Val[]): Val {
  if (parts.length === 1) return parts[0]; // "${x}" is x itself
  const flat = parts.flatMap((p) => (p instanceof Tpl ? p.parts : [p]));
  const joined: Val[] = [];
  for (const p of flat) {
    const plain = p === null || typeof p !== 'object' ? String(p ?? '') : undefined;
    if (plain !== undefined && typeof joined.at(-1) === 'string') joined[joined.length - 1] = `${joined.at(-1)}${plain}`;
    else joined.push(plain ?? p);
  }
  return joined.length === 1 && typeof joined[0] === 'string' ? joined[0] : new Tpl(joined);
}

function binary(op: string, a: Val, b: Val): Val {
  const [x, y] = [known(a), known(b)];
  if (op === '&&' || op === '||') {
    if (x === (op === '||') || y === (op === '||')) return op === '||';
    return typeof x === 'boolean' && typeof y === 'boolean' ? (op === '&&' ? x && y : x || y) : typeof x === 'boolean' ? b : typeof y === 'boolean' ? a : new Unknown([a, b]);
  }
  if (op === '==' || op === '!=') {
    // something that exists is never null
    const isNull = (p: typeof x, other: Val) => p === null && (other instanceof Ref || other instanceof Inst || other instanceof Tpl || other instanceof Json);
    if (isNull(x, b) || isNull(y, a)) return op === '!=';
    if (x === undefined || y === undefined) return new Unknown([a, b]);
    const same = typeof x === 'object' || typeof y === 'object' ? sameDeep(x, y) : x === y;
    return same === undefined ? new Unknown([a, b]) : same === (op === '==');
  }
  const [m, n] = [x, y].map((v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v))) ? Number(v) : undefined));
  if (m === undefined || n === undefined) return new Unknown([a, b]);
  switch (op) {
    case '+': return m + n;
    case '-': return m - n;
    case '*': return m * n;
    case '/': return n === 0 ? new Unknown() : m / n;
    case '%': return n === 0 ? new Unknown() : m % n;
    case '<': return m < n;
    case '>': return m > n;
    case '<=': return m <= n;
    default: return m >= n;
  }
}

function sameDeep(a: Val, b: Val): boolean | undefined {
  const [x, y] = [toJson(a), toJson(b)];
  return x === undefined || y === undefined ? undefined : JSON.stringify(x) === JSON.stringify(y);
}

/** Plain data, or undefined as soon as one part isn't known. */
export function toJson(v: Val): unknown {
  const value = known(v);
  if (value === undefined) return undefined;
  if (Array.isArray(value)) {
    const list = value.map(toJson);
    return list.includes(undefined) ? undefined : list;
  }
  if (value instanceof Obj) {
    const pairs = [...value.map].map(([k, x]) => [k, toJson(x)] as const);
    return pairs.some(([, x]) => x === undefined) ? undefined : Object.fromEntries(pairs);
  }
  return value;
}

export function fromJson(v: unknown): Val {
  if (Array.isArray(v)) return v.map(fromJson);
  if (v && typeof v === 'object') return new Obj(new Map(Object.entries(v).map(([k, x]) => [k, fromJson(x)])));
  return v as Val;
}

/** Calls `visit` for everything inside a value, with the names that lead to it. */
export function walk(v: Val | undefined, visit: (v: Val, path: string[]) => void, path: string[] = [], seen = new Set<Val>()): void {
  if (v === undefined || v === null) return;
  if (typeof v !== 'object') return visit(v, path);
  if (seen.has(v)) return;
  seen.add(v);
  visit(v, path);
  if (Array.isArray(v)) for (const x of v) walk(x, visit, path, seen);
  else if (v instanceof Obj) for (const [k, x] of v.map) walk(x, visit, [...path, k], seen);
  else if (v instanceof Tpl) for (const x of v.parts) walk(x, visit, path, seen);
  else if (v instanceof Json) walk(v.of, visit, path, seen);
  else if (v instanceof Unknown) for (const x of v.from) walk(x, visit, path, seen);
  else if (v instanceof Res) for (const x of v.instances) walk(x, visit, path, seen);
  seen.delete(v);
}

/** "optional(type, default)" in the type of a variable */
function withDefaults(value: Val, type: Expr, mod: Mod): Val {
  if (type.k !== 'call' || value === null) return value;
  const inner = type.args[0];
  if (type.name === 'object' && inner?.k === 'obj' && value instanceof Obj) {
    const map = new Map(value.map);
    for (const [key, t] of inner.items) {
      const name = key.k === 'lit' ? String(key.v) : '';
      const optional = t.k === 'call' && t.name === 'optional';
      const own = map.get(name);
      if (own !== undefined && own !== null) map.set(name, withDefaults(own, optional ? t.args[0] : t, mod));
      else if (optional) map.set(name, t.args[1] ? withDefaults(mod.eval(t.args[1]), t.args[0], mod) : null);
    }
    return new Obj(map);
  }
  if (type.name === 'map' && inner && value instanceof Obj) return new Obj(new Map([...value.map].map(([k, v]) => [k, withDefaults(v, inner, mod)])));
  if ((type.name === 'list' || type.name === 'set') && inner && Array.isArray(value)) return value.map((v) => withDefaults(v, inner, mod));
  return value;
}

// ---- Terraform's functions, as far as they matter for a chart. Any other one gives "unknown, made of its arguments".

const list = (v: Val | undefined) => (v === undefined ? undefined : entries(v, false)?.map(([, x]) => x));
const str = (v: Val | undefined) => {
  const value = known(v);
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;
};
const unique = (items: Val[]) => {
  const seen = new Set<unknown>();
  return items.filter((i) => {
    const key = known(i);
    const id = key === undefined || typeof key === 'object' ? i : `${typeof key}:${key}`;
    return !seen.has(id) && seen.add(id);
  });
};
const each = (v: Val, change: (s: string) => string): Val | undefined => {
  const value = str(v);
  return value === undefined ? undefined : change(value);
};
const all = (lists: (Val[] | undefined)[], make: (lists: Val[][]) => Val): Val | undefined => (lists.includes(undefined) ? undefined : make(lists as Val[][]));
const flat = (items: Val[]): Val[] => items.flatMap((i) => (Array.isArray(i) ? flat(i) : i instanceof Res && !i.open && i.keyed !== 'one' ? i.instances : [i]));
const has = (items: Val[], v: Val) => {
  const wanted = str(v);
  if (wanted === undefined || items.some((i) => known(i) === undefined)) return undefined;
  return items.some((i) => str(i) === wanted);
};

const FUNCTIONS: Record<string, (...args: Val[]) => Val | undefined> = {
  __proto__: null as never,
  tostring: (v) => v,
  tonumber: (v) => (str(v) === undefined ? undefined : Number(str(v))),
  tobool: (v) => (str(v) === undefined ? undefined : str(v) === 'true'),
  tolist: (v) => list(v),
  toset: (v) => all([list(v)], ([l]) => unique(l)),
  tomap: (v) => v,
  sensitive: (v) => v,
  nonsensitive: (v) => v,
  ephemeralasnull: (v) => v,
  one: (v) => all([list(v)], ([l]) => l[0] ?? null),
  concat: (...args) => all(args.map(list), (l) => l.flat()),
  flatten: (v) => all([list(v)], ([l]) => flat(l)),
  distinct: (v) => all([list(v)], ([l]) => unique(l)),
  compact: (v) => all([list(v)], ([l]) => l.filter((x) => x !== null && x !== '')),
  reverse: (v) => all([list(v)], ([l]) => l.toReversed()),
  sort: (v) => all([list(v)], ([l]) => l.toSorted((a, b) => (textOf(a) < textOf(b) ? -1 : 1))),
  slice: (v, a, b) => all([list(v)], ([l]) => l.slice(Number(str(a) ?? 0), Number(str(b) ?? l.length))),
  chunklist: (v, n) => all([list(v)], ([l]) => Array.from({ length: Math.ceil(l.length / Math.max(1, Number(str(n)))) }, (_, i) => l.slice(i * Number(str(n)), (i + 1) * Number(str(n))))),
  coalescelist: (...args) => args.find((a) => list(a)?.length),
  element: (v, i) => all([list(v)], ([l]) => (l.length && str(i) !== undefined ? l[Number(str(i)) % l.length] : new Unknown([...l]))),
  length: (v) => (typeof v === 'string' ? v.length : list(v)?.length),
  contains: (v, x) => {
    const l = list(v);
    return l && has(l, x);
  },
  index: (v, x) => {
    const at = list(v)?.findIndex((i) => str(i) === str(x));
    return at === undefined || at < 0 ? undefined : at;
  },
  range: (a, b, step) => {
    const [from, to] = b === undefined ? [0, Number(str(a))] : [Number(str(a)), Number(str(b))];
    const by = Number(str(step ?? 1)) || 1;
    const n = Math.ceil((to - from) / by);
    return n >= 0 && n <= 1024 ? Array.from({ length: n }, (_, i) => from + i * by) : undefined;
  },
  setunion: (...args) => all(args.map(list), (l) => unique(l.flat())),
  setsubtract: (a, b) => all([list(a), list(b)], ([x, y]) => x.filter((i) => has(y, i) !== true)),
  setintersection: (...args) => all(args.map(list), ([first, ...rest]) => first.filter((i) => rest.every((r) => has(r, i) !== false))),
  setproduct: (...args) =>
    all(args.map(list), (lists) => (lists.reduce((n, l) => n * l.length, 1) > 2000 ? new Unknown(lists.flat()) : lists.reduce<Val[][]>((rows, l) => rows.flatMap((r) => l.map((x) => [...r, x])), [[]]))),
  keys: (v) => (v instanceof Obj || v instanceof Res ? entries(v, false)?.map(([k]) => k) : undefined),
  values: (v) => list(v),
  lookup: (v, k, fallback) => (v instanceof Obj && str(k) !== undefined ? (v.get(str(k)!) ?? fallback ?? null) : new Unknown([v, fallback ?? null])),
  merge: (...args) => {
    const maps = args.filter((a) => a !== null).map((a) => known(a));
    if (!maps.every((m) => m instanceof Obj)) {
      // keep what is known, and remember the rest
      const sure = maps.filter((m) => m instanceof Obj).flatMap((m) => [...m.map]);
      return sure.length ? new Obj(new Map<string, Val>([...sure, ['(…)', new Unknown(args)]])) : undefined;
    }
    return new Obj(new Map(maps.flatMap((m) => [...m.map])));
  },
  zipmap: (k, v) => all([list(k), list(v)], ([a, b]) => new Obj(new Map(a.map((key, i) => [str(key) ?? `(${i})`, b[i] ?? null])))),
  matchkeys: (v, k, wanted) => all([list(v), list(k), list(wanted)], ([a, b, c]) => a.filter((_, i) => has(c, b[i]) !== false)),
  transpose: () => undefined,
  can: (v) => (v instanceof Unknown ? undefined : true),
  alltrue: (v) => all([list(v)], ([l]) => (l.every((x) => typeof known(x) === 'boolean') ? l.every((x) => known(x)) : new Unknown(l))),
  anytrue: (v) => all([list(v)], ([l]) => (l.some((x) => known(x) === true) ? true : l.every((x) => known(x) === false) ? false : new Unknown(l))),
  lower: (v) => each(v, (s) => s.toLowerCase()),
  upper: (v) => each(v, (s) => s.toUpperCase()),
  title: (v) => each(v, (s) => s.replace(/\b\w/g, (c) => c.toUpperCase())),
  trimspace: (v) => each(v, (s) => s.trim()),
  chomp: (v) => each(v, (s) => s.replace(/[\r\n]+$/, '')),
  trimprefix: (v, p) => (str(p) === undefined ? undefined : each(v, (s) => (s.startsWith(str(p)!) ? s.slice(str(p)!.length) : s))),
  trimsuffix: (v, p) => (str(p) === undefined ? undefined : each(v, (s) => (str(p) && s.endsWith(str(p)!) ? s.slice(0, -str(p)!.length) : s))),
  trim: (v, c) => (str(c) === undefined ? undefined : each(v, (s) => {
    const chars = new Set(str(c)!);
    let [a, b] = [0, s.length];
    while (a < b && chars.has(s[a])) a++;
    while (b > a && chars.has(s[b - 1])) b--;
    return s.slice(a, b);
  })),
  substr: (v, from, n) => {
    const [at, count] = [Number(str(from)), Number(str(n))];
    return Number.isNaN(at + count) ? undefined : each(v, (s) => (count < 0 ? s.slice(at) : s.slice(at).slice(0, count)));
  },
  startswith: (v, p) => (str(v) === undefined || str(p) === undefined ? undefined : str(v)!.startsWith(str(p)!)),
  endswith: (v, p) => (str(v) === undefined || str(p) === undefined ? undefined : str(v)!.endsWith(str(p)!)),
  strcontains: (v, p) => (str(v) === undefined || str(p) === undefined ? undefined : str(v)!.includes(str(p)!)),
  replace: (v, from, to) => {
    const [a, b] = [str(from), str(to)];
    // a pattern between slashes is a regular expression, which isn't worked out here
    if (a === undefined || b === undefined || /^\/.*\/$/.test(a)) return undefined;
    if (v instanceof Tpl) return new Tpl(v.parts.map((p) => (typeof p === 'string' ? p.replaceAll(a, () => b) : p)));
    return each(v, (s) => s.replaceAll(a, () => b));
  },
  split: (sep, v) => (str(sep) === undefined || str(v) === undefined ? undefined : str(v)!.split(str(sep)!)),
  join: (sep, ...rest) => {
    const by = str(sep);
    return by === undefined ? undefined : all(rest.map(list), (l) => glueList(l.flat(), by));
  },
  format: (pattern, ...args) => {
    const text = str(pattern);
    if (text === undefined) return undefined;
    let next = 0;
    const parts: Val[] = [];
    let at = 0;
    for (const m of text.matchAll(/%(?:%|(?:\[(\d+)\])?[-+# 0]*\d*(?:\.\d+)?[a-zA-Z])/g)) {
      parts.push(text.slice(at, m.index));
      at = m.index + m[0].length;
      if (m[0] === '%%') parts.push('%');
      else {
        const arg = args[m[1] ? Number(m[1]) - 1 : next++] ?? null;
        const width = /^%0(\d+)d$/.exec(m[0]);
        parts.push(width && str(arg) !== undefined ? str(arg)!.padStart(Number(width[1]), '0') : arg);
      }
    }
    return glue([...parts, text.slice(at), '']);
  },
  abs: (v) => (str(v) === undefined ? undefined : Math.abs(Number(str(v)))),
  ceil: (v) => (str(v) === undefined ? undefined : Math.ceil(Number(str(v)))),
  floor: (v) => (str(v) === undefined ? undefined : Math.floor(Number(str(v)))),
  max: (...args) => (args.some((a) => str(a) === undefined) ? undefined : Math.max(...args.map((a) => Number(str(a))))),
  min: (...args) => (args.some((a) => str(a) === undefined) ? undefined : Math.min(...args.map((a) => Number(str(a))))),
  jsonencode: (v) => new Json(v),
  yamlencode: (v) => new Json(v),
  jsondecode: (v) => {
    if (v instanceof Json) return v.of;
    try {
      return typeof known(v) === 'string' ? fromJson(JSON.parse(known(v) as string)) : undefined;
    } catch {
      return undefined;
    }
  },
  basename: (v) => each(v, (s) => s.split('/').at(-1)!),
  dirname: (v) => each(v, (s) => s.split('/').slice(0, -1).join('/') || '.'),
  abspath: (v) => v,
  pathexpand: (v) => v,
};

function glueList(items: Val[], by: string): Val {
  return items.length ? glue([...items.flatMap((x, i) => (i ? [by, x] : [x])), '']) : '';
}

// ---- a set of files

/** "a/b" + "../c" = "a/c". Undefined when the path leaves the repository. */
export function join(dir: string, path: string): string | undefined {
  const parts = dir ? dir.split('/') : [];
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.length) return undefined;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

export const isTerraform = (path: string) => /\.(tf|tofu)(\.json)?$/.test(path) && !/(^|\/)\.terraform\//.test(path);

export interface SourceFile {
  path: string;
  text: string;
}

export class Project {
  root = '';
  modules = 0;
  steps = 0;
  readonly problems: Problem[] = [];
  private readonly files: Map<string, string>;
  private readonly folders = new Map<string, { file: string; body: Body }[]>();

  constructor(
    files: SourceFile[],
    readonly maxSteps = 5_000_000,
  ) {
    this.files = new Map(files.map((f) => [f.path.replaceAll('\\', '/').replace(/^\.\//, ''), f.text]));
  }

  /** The folders with Terraform code, without tests. */
  get dirs(): string[] {
    const dirs = new Set<string>();
    for (const path of this.files.keys()) if (isTerraform(path)) dirs.add(path.split('/').slice(0, -1).join('/'));
    return [...dirs].sort();
  }

  parsed(dir: string) {
    let found = this.folders.get(dir);
    if (!found) {
      found = [];
      const prefix = dir ? `${dir}/` : '';
      for (const [path, text] of this.files) {
        if (!path.startsWith(prefix) || path.slice(prefix.length).includes('/') || !isTerraform(path)) continue;
        const { body, problems } = path.endsWith('.json') ? parseJson(text, path) : parseHcl(text, path);
        this.problems.push(...problems);
        found.push({ file: path, body });
      }
      this.folders.set(dir, found);
    }
    return found;
  }

  text(path: string) {
    const clean = join('', path);
    return clean === undefined ? undefined : this.files.get(clean);
  }

  line(file: string, offset: number) {
    return lineAt(this.files.get(file) ?? '', offset);
  }

  source(file: string) {
    return this.files.get(file) ?? '';
  }

  /** Folders that no other folder uses as a module: these are what people run Terraform in. */
  get roots(): string[] {
    const used = new Set<string>();
    for (const dir of this.dirs) {
      for (const { body } of this.parsed(dir)) {
        for (const block of body.blocks) {
          const source = block.type === 'module' ? block.body.attrs.find((a) => a.name === 'source')?.expr : undefined;
          if (source?.k === 'lit' && typeof source.v === 'string' && source.v.startsWith('.')) {
            const at = join(dir, source.v);
            if (at !== undefined && at !== dir) used.add(at);
          }
        }
      }
    }
    const roots = this.dirs.filter((d) => !used.has(d) && this.parsed(d).some(({ body }) => body.blocks.some((b) => b.type === 'resource' || b.type === 'module' || b.type === 'data')));
    return roots.length ? roots : this.dirs.filter((d) => this.parsed(d).some(({ body }) => body.blocks.length));
  }

  open(root: string) {
    this.root = root;
    this.modules = 0;
    return new Mod(this, root, '', undefined, 0);
  }
}
