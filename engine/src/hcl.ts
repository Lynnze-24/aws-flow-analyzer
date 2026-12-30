/*
 * Reads HCL, the language of Terraform files, into a tree. Nothing is run.
 * A mistake in one place is reported and skipped, so a chart can still be drawn while someone is typing.
 */

export interface Span {
  start: number;
  end: number;
}

export type Expr = Span &
  (
    | { k: 'lit'; v: string | number | boolean | null }
    | { k: 'tpl'; parts: (string | Expr)[] }
    | { k: 'ref'; root: string }
    | { k: 'get'; of: Expr; name: string }
    | { k: 'idx'; of: Expr; key: Expr }
    | { k: 'splat'; of: Expr; each: Expr } // `each` starts at the variable "*", one item of the list
    | { k: 'call'; name: string; args: Expr[]; spread: boolean }
    | { k: 'arr'; items: Expr[] }
    | { k: 'obj'; items: [Expr, Expr][] }
    | { k: 'for'; keyVar?: string; valVar: string; list: Expr; key?: Expr; val: Expr; cond?: Expr; group: boolean }
    | { k: 'cond'; test: Expr; yes: Expr; no: Expr }
    | { k: 'bin'; op: string; a: Expr; b: Expr }
    | { k: 'un'; op: string; a: Expr }
  );

export interface Attribute extends Span {
  name: string;
  expr: Expr;
}

export interface Block extends Span {
  type: string;
  labels: string[];
  body: Body;
}

export interface Body {
  attrs: Attribute[];
  blocks: Block[];
}

export interface Problem {
  file: string;
  line: number;
  start: number;
  end: number;
  message: string;
}

export interface Parsed {
  body: Body;
  problems: Problem[];
}

const TOP_LEVEL = /(resource|data|variable|output|module|provider|locals|terraform|moved|import|check|removed|ephemeral|action)\b[ \t]*["{]/y;
const NAME = /[\p{L}_][\p{L}\p{N}_-]*/uy;
const NUMBER = /\d+(\.\d+)?([eE][+-]?\d+)?/y;
const BINARY: string[][] = [['||'], ['&&'], ['==', '!='], ['<=', '>=', '<', '>'], ['+', '-'], ['*', '/', '%']];
const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };
const MAX_DEPTH = 200;

class Mistake extends Error {
  constructor(
    message: string,
    readonly at: number,
  ) {
    super(message);
  }
}

class Reader {
  pos = 0;
  problems: Mistake[] = [];
  private depth = 0;

  constructor(
    private readonly src: string,
    private limit = src.length,
  ) {}

  // ---- characters

  private peek(text: string) {
    return this.src.startsWith(text, this.pos) && this.pos + text.length <= this.limit;
  }

  private take(text: string) {
    if (!this.peek(text)) return false;
    this.pos += text.length;
    return true;
  }

  private need(text: string, where: string) {
    if (!this.take(text)) throw new Mistake(`Expected "${text}" ${where}`, this.pos);
  }

  private match(pattern: RegExp) {
    pattern.lastIndex = this.pos;
    const found = pattern.exec(this.src)?.[0];
    if (found === undefined || this.pos + found.length > this.limit) return undefined;
    this.pos += found.length;
    return found;
  }

  /** Skips spaces and comments, and line breaks too when `lines` is set. */
  private space(lines: boolean) {
    for (; this.pos < this.limit; ) {
      const c = this.src[this.pos];
      if (c === ' ' || c === '\t' || c === '\r' || c === '\uFEFF' || (lines && c === '\n')) this.pos++;
      else if (c === '#' || this.peek('//')) this.pos = this.lineEnd(this.pos);
      else if (this.peek('/*')) {
        const end = this.src.indexOf('*/', this.pos + 2);
        if (end < 0 || end + 2 > this.limit) throw new Mistake('This comment is never closed', this.pos);
        this.pos = end + 2;
      } else return;
    }
  }

  private lineEnd(from: number) {
    const end = this.src.indexOf('\n', from);
    return end < 0 || end > this.limit ? this.limit : end;
  }

  // ---- blocks and attributes

  body(top: boolean, opened = 0): Body {
    const body: Body = { attrs: [], blocks: [] };
    for (;;) {
      const before = this.pos;
      try {
        this.space(true);
        if (this.pos >= this.limit) {
          if (!top) this.problems.push(new Mistake('This block is never closed: a "}" is missing', opened));
          return body;
        }
        if (this.peek('}')) {
          if (!top) return body;
          this.pos++;
          throw new Mistake('There is one "}" too many', this.pos - 1);
        }
        // the next resource already starts, so the block before it was left open
        if (!top && this.atLineStart() && this.isTopLevel()) {
          this.problems.push(new Mistake('This block is never closed: a "}" is missing', opened));
          return body;
        }
        this.item(body);
      } catch (error) {
        if (!(error instanceof Mistake)) throw error;
        this.problems.push(error);
        this.depth = 0;
        // go on with the next line
        this.pos = Math.max(this.pos, before);
        if (this.src[this.pos] !== '}') this.pos = Math.min(this.limit, this.lineEnd(this.pos) + 1);
        else if (this.pos === before) this.pos++;
      }
    }
  }

  private atLineStart() {
    return this.pos === 0 || this.src[this.pos - 1] === '\n';
  }

  private isTopLevel() {
    TOP_LEVEL.lastIndex = this.pos;
    return TOP_LEVEL.test(this.src);
  }

  private item(body: Body) {
    const start = this.pos;
    const name = this.match(NAME) ?? (this.peek('"') ? this.plainString() : undefined);
    if (name === undefined) throw new Mistake(`Unexpected "${this.src[this.pos]}"`, this.pos);
    this.space(false);

    if (this.peek('=') && !this.peek('==')) {
      this.pos++;
      this.space(false);
      const expr = this.expr(false);
      body.attrs.push({ name, expr, start, end: expr.end });
      this.space(false);
      if (this.pos < this.limit && !this.peek('\n') && !this.peek('}')) throw new Mistake('Expected a new line after this value', this.pos);
      return;
    }

    const labels: string[] = [];
    for (;;) {
      this.space(false);
      if (this.peek('"')) labels.push(this.plainString());
      else {
        const label = this.match(NAME);
        if (label === undefined) break;
        labels.push(label);
      }
    }
    const opened = this.pos;
    if (!this.take('{')) throw new Mistake(labels.length ? `Expected "{" after ${name}` : `Expected "=" or "{" after ${name}`, this.pos);
    const block: Block = { type: name, labels, body: { attrs: [], blocks: [] }, start, end: start };
    body.blocks.push(block);
    block.body = this.body(false, opened);
    this.take('}');
    block.end = this.pos;
  }

  private plainString() {
    const start = this.pos;
    const text = this.quoted();
    if (text.k === 'lit') return String(text.v);
    throw new Mistake('A name can\'t contain "${"', start);
  }

  // ---- values

  /** `lines`: whether a value may go on in the next line, as it may inside brackets. */
  expr(lines: boolean): Expr {
    if (++this.depth > MAX_DEPTH) throw new Mistake('This is nested too deeply', this.pos);
    const test = this.binary(0, lines);
    const back = this.pos;
    this.space(lines);
    let result = test;
    if (this.take('?')) {
      this.space(true);
      const yes = this.expr(lines);
      this.space(true);
      this.need(':', 'between the two values of a condition');
      this.space(true);
      const no = this.expr(lines);
      result = { k: 'cond', test, yes, no, start: test.start, end: no.end };
    } else this.pos = back;
    this.depth--;
    return result;
  }

  private binary(level: number, lines: boolean): Expr {
    if (level === BINARY.length) return this.unary(lines);
    let a = this.binary(level + 1, lines);
    for (;;) {
      const back = this.pos;
      this.space(lines);
      const op = BINARY[level].find((o) => this.peek(o));
      if (!op) {
        this.pos = back;
        return a;
      }
      this.pos += op.length;
      this.space(true);
      const b = this.binary(level + 1, lines);
      a = { k: 'bin', op, a, b, start: a.start, end: b.end };
    }
  }

  private unary(lines: boolean): Expr {
    const start = this.pos;
    const op = this.peek('!=') ? undefined : ['!', '-'].find((o) => this.peek(o));
    if (!op) return this.access(this.term(), lines);
    this.pos++;
    this.space(lines);
    const a = this.unary(lines);
    if (op === '-' && a.k === 'lit' && typeof a.v === 'number') return { k: 'lit', v: -a.v, start, end: a.end };
    return { k: 'un', op, a, start, end: a.end };
  }

  /** .name, .0, [key], [*] and .* after a value */
  private access(first: Expr, lines: boolean): Expr {
    let of = first;
    for (;;) {
      const back = this.pos;
      if (lines) this.space(true);
      if (this.peek('...') || !(this.peek('.') || this.peek('['))) {
        this.pos = back;
        return of;
      }
      if (this.take('.')) {
        this.space(lines);
        if (this.take('*')) {
          of = this.splat(of, false);
          continue;
        }
        const start = this.pos;
        const digits = this.match(/\d+/y);
        if (digits !== undefined) {
          of = { k: 'idx', of, key: { k: 'lit', v: Number(digits), start, end: this.pos }, start: of.start, end: this.pos };
          continue;
        }
        const name = this.match(NAME);
        if (name === undefined) throw new Mistake('Expected a name after "."', this.pos);
        of = { k: 'get', of, name, start: of.start, end: this.pos };
      } else {
        this.pos++;
        this.space(true);
        if (this.peek('*') && /^\*\s*\]/.test(this.src.slice(this.pos, this.pos + 20))) {
          this.pos++;
          this.space(true);
          this.need(']', 'after "[*"');
          of = this.splat(of, true);
          continue;
        }
        const key = this.expr(true);
        this.space(true);
        this.need(']', 'after an index');
        of = { k: 'idx', of, key, start: of.start, end: this.pos };
      }
    }
  }

  private splat(of: Expr, full: boolean): Expr {
    let each: Expr = { k: 'ref', root: '*', start: this.pos, end: this.pos };
    for (;;) {
      const start = this.pos;
      if (this.peek('...')) break;
      if (this.take('.')) {
        if (this.peek('*')) {
          this.pos = start;
          break;
        }
        const digits = full ? this.match(/\d+/y) : undefined;
        if (digits !== undefined) {
          each = { k: 'idx', of: each, key: { k: 'lit', v: Number(digits), start, end: this.pos }, start, end: this.pos };
          continue;
        }
        const name = this.match(NAME);
        if (name === undefined) throw new Mistake('Expected a name after "."', this.pos);
        each = { k: 'get', of: each, name, start, end: this.pos };
      } else if (full && this.peek('[') && !/^\[\s*\*/.test(this.src.slice(this.pos, this.pos + 20))) {
        this.pos++;
        this.space(true);
        const key = this.expr(true);
        this.space(true);
        this.need(']', 'after an index');
        each = { k: 'idx', of: each, key, start, end: this.pos };
      } else break;
    }
    return { k: 'splat', of, each, start: of.start, end: this.pos };
  }

  private term(): Expr {
    const start = this.pos;
    if (this.pos >= this.limit) throw new Mistake('A value is missing here', start);
    if (this.peek('"')) return this.quoted();
    if (this.peek('<<')) return this.heredoc();
    if (this.take('(')) {
      this.space(true);
      const inner = this.expr(true);
      this.space(true);
      this.need(')', 'to close the bracket');
      return { ...inner, start, end: this.pos };
    }
    if (this.take('[')) return this.list(start);
    if (this.take('{')) return this.object(start);

    const number = this.match(NUMBER);
    if (number !== undefined) return { k: 'lit', v: Number(number), start, end: this.pos };

    let name = this.match(NAME);
    if (name === undefined) throw new Mistake(this.peek('\n') || this.peek('}') ? 'A value is missing here' : `Unexpected "${this.src[start]}"`, start);
    while (this.peek('::')) {
      this.pos += 2;
      name += `::${this.match(NAME) ?? ''}`;
    }
    if (this.take('(')) return this.call(name, start);
    if (name === 'true' || name === 'false') return { k: 'lit', v: name === 'true', start, end: this.pos };
    if (name === 'null') return { k: 'lit', v: null, start, end: this.pos };
    return { k: 'ref', root: name, start, end: this.pos };
  }

  private call(name: string, start: number): Expr {
    const args: Expr[] = [];
    let spread = false;
    for (;;) {
      this.space(true);
      if (this.take(')')) break;
      args.push(this.expr(true));
      this.space(true);
      if (this.take('...')) {
        spread = true;
        this.space(true);
      }
      if (!this.take(',') && !this.peek(')')) throw new Mistake(`Expected "," or ")" in ${name}(...)`, this.pos);
    }
    return { k: 'call', name, args, spread, start, end: this.pos };
  }

  private list(start: number): Expr {
    this.space(true);
    if (this.isFor()) return this.forExpr(start, ']');
    const items: Expr[] = [];
    for (;;) {
      this.space(true);
      if (this.take(']')) return { k: 'arr', items, start, end: this.pos };
      items.push(this.expr(true));
      this.space(true);
      if (!this.take(',') && !this.peek(']')) throw new Mistake('Expected "," or "]" in this list', this.pos);
    }
  }

  private object(start: number): Expr {
    this.space(true);
    if (this.isFor()) return this.forExpr(start, '}');
    const items: [Expr, Expr][] = [];
    for (;;) {
      this.space(true);
      if (this.take('}')) return { k: 'obj', items, start, end: this.pos };
      if (this.pos >= this.limit) throw new Mistake('This "{" is never closed', start);
      const inBrackets = this.peek('(');
      const read = this.expr(false);
      // a bare name is the key itself, not a reference
      const key: Expr = read.k === 'ref' && !inBrackets ? { k: 'lit', v: read.root, start: read.start, end: read.end } : read;
      this.space(false);
      if (!this.take('=') && !this.take(':')) throw new Mistake('Expected "=" after this name', this.pos);
      this.space(true);
      items.push([key, this.expr(false)]);
      this.space(false);
      if (!this.take(',') && !this.peek('\n') && !this.peek('}')) throw new Mistake('Expected a new line, "," or "}" after this value', this.pos);
    }
  }

  private isFor() {
    return /^for\s+[\p{L}_]/u.test(this.src.slice(this.pos, this.pos + 40));
  }

  private forExpr(start: number, close: ']' | '}'): Expr {
    this.pos += 3;
    const names: string[] = [];
    do {
      this.space(true);
      names.push(this.match(NAME) ?? '');
      this.space(true);
    } while (this.take(','));
    if (!this.take('in') || names.length > 2 || names.includes('')) throw new Mistake('Expected "for name in list"', start);
    this.space(true);
    const list = this.expr(true);
    this.space(true);
    this.need(':', 'after the list of "for"');
    this.space(true);
    let val = this.expr(true);
    let key: Expr | undefined;
    let group = false;
    this.space(true);
    if (close === '}') {
      this.need('=>', 'between key and value');
      this.space(true);
      key = val;
      val = this.expr(true);
      this.space(true);
      group = this.take('...');
      this.space(true);
    }
    let cond: Expr | undefined;
    if (/^if\b/.test(this.src.slice(this.pos, this.pos + 3))) {
      this.pos += 2;
      this.space(true);
      cond = this.expr(true);
      this.space(true);
    }
    this.need(close, 'to end "for"');
    return { k: 'for', keyVar: names.length === 2 ? names[0] : undefined, valVar: names.at(-1)!, list, key, val, cond, group, start, end: this.pos };
  }

  // ---- texts

  private quoted(): Expr {
    const start = this.pos++;
    const parts = this.template(() => this.peek('"'), true, start);
    this.pos++;
    return text(parts, start, this.pos);
  }

  private heredoc(): Expr {
    const start = this.pos;
    this.pos += 2;
    const indented = this.take('-');
    const marker = this.match(NAME);
    const first = this.lineEnd(this.pos) + 1;
    if (!marker || this.src.slice(this.pos, first).trim()) throw new Mistake('Expected a name and a new line after "<<"', start);
    let line = first;
    for (; ; line = this.lineEnd(line) + 1) {
      if (line >= this.limit) throw new Mistake(`This text never ends: ${marker} is missing`, start);
      if (this.src.slice(line, this.lineEnd(line)).trim() === marker) break;
    }
    const inner = new Reader(this.src, line);
    inner.pos = first;
    inner.depth = this.depth;
    let parts = inner.template(() => inner.pos >= line, false, start);
    if (indented) parts = unindent(parts);
    this.pos = this.src.indexOf(marker, line) + marker.length;
    return text(parts, start, this.pos);
  }

  /** The inside of a text, up to its end or up to one of the directives in `until`. */
  template(done: () => boolean, escapes: boolean, start: number, until: string[] = []): (string | Expr)[] {
    const parts: (string | Expr)[] = [];
    let plain = '';
    let trimNext = false;
    const flush = () => {
      if (plain) parts.push(plain);
      plain = '';
    };
    const directiveEnd = () => {
      this.space(true);
      trimNext = this.take('~');
      this.need('}', 'to close "${" or "%{"');
    };
    for (;;) {
      if (done()) {
        if (until.length) throw new Mistake(`"%{ ${until.at(-1)} }" is missing`, start);
        flush();
        return parts;
      }
      if (this.pos >= this.limit || (escapes && this.peek('\n'))) throw new Mistake('This text is never closed: a quote is missing', start);
      if (this.take('$${')) plain += '${';
      else if (this.take('%%{')) plain += '%{';
      else if (this.peek('${') || this.peek('%{')) {
        const directive = this.src[this.pos] === '%';
        const at = this.pos;
        this.pos += 2;
        if (this.take('~')) plain = plain.trimEnd();
        this.space(true);
        if (!directive) {
          flush();
          parts.push(this.expr(true));
          directiveEnd();
        } else {
          const word = this.match(NAME) ?? '';
          this.space(true);
          if (until.includes(word)) {
            this.pos = at;
            flush();
            return parts;
          }
          flush();
          if (word === 'if') parts.push(this.directiveIf(done, escapes, at, directiveEnd));
          else if (word === 'for') parts.push(this.directiveFor(done, escapes, at, directiveEnd));
          else throw new Mistake(`Unknown directive "%{ ${word}"`, at);
        }
        if (trimNext) this.space(true);
        trimNext = false;
      } else if (escapes && this.peek('\\')) {
        const c = this.src[this.pos + 1];
        const code = /^\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8})/.exec(this.src.slice(this.pos, this.pos + 10))?.[1];
        if (code) {
          plain += String.fromCodePoint(Math.min(parseInt(code.slice(1), 16), 0x10ffff));
          this.pos += code.length + 1;
        } else if (c in ESCAPES) {
          plain += ESCAPES[c];
          this.pos += 2;
        } else throw new Mistake(`"\\${c}" isn't allowed in a text`, this.pos);
      } else plain += this.src[this.pos++];
    }
  }

  private directive(): string {
    this.pos += 2;
    this.take('~');
    this.space(true);
    return this.match(NAME) ?? '';
  }

  private directiveIf(done: () => boolean, escapes: boolean, start: number, end: () => void): Expr {
    const test = this.expr(true);
    end();
    const yes = text(this.template(done, escapes, start, ['else', 'endif']), start, this.pos);
    let no: Expr = { k: 'lit', v: '', start, end: start };
    if (this.directive() === 'else') {
      end();
      no = text(this.template(done, escapes, start, ['endif']), start, this.pos);
      this.directive();
    }
    end();
    return { k: 'cond', test, yes, no, start, end: this.pos };
  }

  private directiveFor(done: () => boolean, escapes: boolean, start: number, end: () => void): Expr {
    const names = [this.match(NAME) ?? ''];
    this.space(true);
    if (this.take(',')) {
      this.space(true);
      names.push(this.match(NAME) ?? '');
      this.space(true);
    }
    if (!this.take('in')) throw new Mistake('Expected "%{ for name in list }"', start);
    this.space(true);
    const list = this.expr(true);
    end();
    const val = text(this.template(done, escapes, start, ['endfor']), start, this.pos);
    this.directive();
    end();
    const each: Expr = { k: 'for', keyVar: names.length === 2 ? names[0] : undefined, valVar: names.at(-1)!, list, val, group: false, start, end: this.pos };
    const empty: Expr = { k: 'lit', v: '', start, end: start };
    return { k: 'call', name: 'join', args: [empty, each], spread: false, start, end: this.pos };
  }
}

function text(parts: (string | Expr)[], start: number, end: number): Expr {
  if (!parts.length) return { k: 'lit', v: '', start, end };
  if (parts.length === 1 && typeof parts[0] === 'string') return { k: 'lit', v: parts[0], start, end };
  return { k: 'tpl', parts, start, end };
}

/** "<<-" takes away the indentation that all lines share. */
function unindent(parts: (string | Expr)[]) {
  let least = Infinity;
  parts.forEach((part, i) => {
    if (typeof part !== 'string') return;
    part.split('\n').forEach((line, n, all) => {
      if (n === 0 && i > 0) return;
      const last = n === all.length - 1;
      if (!line.trim() && !(last && i < parts.length - 1)) return;
      least = Math.min(least, /^[ \t]*/.exec(line)![0].length);
    });
  });
  if (!Number.isFinite(least)) return parts;
  return parts.map((part, i) =>
    typeof part === 'string'
      ? part
          .split('\n')
          .map((line, n) => (n === 0 && i > 0 ? line : line.slice(Math.min(least, /^[ \t]*/.exec(line)![0].length))))
          .join('\n')
      : part,
  );
}

export function lineAt(src: string, offset: number) {
  let line = 1;
  for (let i = src.indexOf('\n'); i >= 0 && i < offset; i = src.indexOf('\n', i + 1)) line++;
  return line;
}

export function parseHcl(src: string, file = 'main.tf'): Parsed {
  const reader = new Reader(src);
  const body = reader.body(true);
  return {
    body,
    problems: reader.problems.map((m) => {
      const start = Math.min(m.at, Math.max(0, src.length - 1));
      return { file, line: lineAt(src, start), start, end: Math.min(src.length, start + 1), message: m.message };
    }),
  };
}

/** A text with "${...}" in it, such as a template file or a value in a .tf.json file. */
export function parseTemplate(src: string): Expr {
  try {
    const reader = new Reader(src);
    return text(reader.template(() => reader.pos >= src.length, false, 0), 0, src.length);
  } catch (error) {
    if (!(error instanceof Mistake)) throw error;
    return { k: 'lit', v: src, start: 0, end: src.length };
  }
}

// ---- .tf.json: the same content, written as JSON

const LABELS: Record<string, number> = { resource: 2, data: 2, ephemeral: 2, module: 1, variable: 1, output: 1, provider: 1, locals: 0, terraform: 0 };

export function parseJson(src: string, file = 'main.tf.json'): Parsed {
  const body: Body = { attrs: [], blocks: [] };
  let root: unknown;
  try {
    root = JSON.parse(src.replace(/^\uFEFF/, ''));
  } catch (error) {
    return { body, problems: [{ file, line: 1, start: 0, end: Math.min(1, src.length), message: `This isn't valid JSON: ${(error as Error).message}` }] };
  }
  const all = { start: 0, end: src.length };
  const value = (v: unknown): Expr => {
    if (typeof v === 'string') return { ...parseTemplate(v), ...all };
    if (Array.isArray(v)) return { k: 'arr', items: v.map(value), ...all };
    if (v && typeof v === 'object') return { k: 'obj', items: Object.entries(v).map(([k, x]) => [{ k: 'lit', v: k, ...all }, value(x)]), ...all };
    return { k: 'lit', v: v as number | boolean | null, ...all };
  };
  const place = (name: string) => {
    const at = Math.max(0, src.indexOf(`"${name}"`));
    return { start: at, end: Math.min(src.length, at + name.length + 2) };
  };
  const open = (type: string, labels: string[], content: unknown, left: number) => {
    for (const one of Array.isArray(content) ? content : [content]) {
      if (!one || typeof one !== 'object') continue;
      if (left > 0) for (const [label, inner] of Object.entries(one)) open(type, [...labels, label], inner, left - 1);
      else {
        const attrs = Object.entries(one).filter(([k]) => k !== '//').map(([name, v]) => ({ name, expr: value(v), ...all }));
        body.blocks.push({ type, labels, body: { attrs, blocks: [] }, ...place(labels.at(-1) ?? type) });
      }
    }
  };
  if (root && typeof root === 'object') for (const [type, content] of Object.entries(root)) if (type in LABELS) open(type, [], content, LABELS[type]);
  return { body, problems: [] };
}
