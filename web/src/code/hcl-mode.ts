import { getIndentUnit, HighlightStyle, indentService, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

interface State {
  /** the word that ends a heredoc */
  until?: string;
  comment: boolean;
  /** open strings and the "${...}" in them, innermost last */
  inside: ('"' | '{' | '(')[];
}

/** Colours for Terraform code. */
const hcl = StreamLanguage.define<State>({
  name: 'terraform',
  startState: () => ({ comment: false, inside: [] }),
  copyState: (s) => ({ ...s, inside: [...s.inside] }),
  token(stream, state) {
    if (state.comment) {
      state.comment = !stream.skipTo('*/');
      state.comment ? stream.skipToEnd() : stream.match('*/');
      return 'comment';
    }
    if (state.until) {
      if (stream.sol() && stream.string.trim() === state.until) state.until = undefined;
      stream.skipToEnd();
      return 'string';
    }
    const top = state.inside.at(-1);
    if (top === '"') {
      if (stream.match('"')) state.inside.pop();
      else if (stream.match(/^[$%]\{/)) {
        state.inside.push('{');
        return 'punctuation';
      } else if (!stream.match(/^(\\.|\$\$\{|%%\{|[^"\\$%])+/)) stream.next();
      if (stream.eol() && state.inside.at(-1) === '"') state.inside.pop(); // a string can't go on in the next line
      return 'string';
    }
    if (stream.eatSpace()) return null;
    if (stream.match(/^(#|\/\/)/)) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match('/*')) {
      state.comment = true;
      return 'comment';
    }
    const heredoc = stream.match(/^<<-?\s*([\w-]+)/) as RegExpMatchArray | null;
    if (heredoc) {
      state.until = heredoc[1];
      return 'string';
    }
    if (stream.eat('"')) {
      state.inside.push('"');
      return 'string';
    }
    if (stream.eat('{')) {
      state.inside.push('(');
      return 'punctuation';
    }
    if (stream.eat('}')) {
      state.inside.pop();
      return 'punctuation';
    }
    if (stream.match(/^\d+(\.\d+)?([eE][+-]?\d+)?/)) return 'number';
    const start = stream.string.slice(0, stream.pos).trim() === '';
    if (stream.match(/^[A-Za-z_][\w-]*/)) {
      const word = stream.current();
      if (/^(true|false|null)$/.test(word)) return 'atom';
      if (/^(for|in|if|else|endif|endfor)$/.test(word)) return 'keyword';
      if (start && stream.match(/^\s*=(?!=)/, false)) return 'propertyName';
      if (start && stream.match(/^\s*("|\{|[A-Za-z_])/, false)) return 'keyword';
      if (stream.match(/^\(/, false)) return 'function';
      if (/^(var|local|module|data|each|count|self|path|terraform)$/.test(word)) return 'typeName';
      return 'variableName';
    }
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: '#', block: { open: '/*', close: '*/' } }, closeBrackets: { brackets: ['(', '[', '{', '"'] } },
  tokenTable: { function: t.function(t.variableName) },
});

const colours = HighlightStyle.define([
  { tag: t.comment, color: '#717c8a', fontStyle: 'italic' },
  { tag: t.string, color: '#a9bd93' },
  { tag: [t.number, t.atom], color: '#cfa67c' },
  { tag: t.keyword, color: '#b39ac8' },
  { tag: t.propertyName, color: '#93b0cc' },
  { tag: t.function(t.variableName), color: '#c9b683' },
  { tag: t.typeName, color: '#86b5ab' },
  { tag: t.variableName, color: '#c0c6cf' },
  { tag: t.punctuation, color: '#8b95a3' },
]);

/** One step in after an opening bracket, one step out for a closing one. */
const indent = indentService.of((cx, pos) => {
  const line = cx.lineAt(pos, -1);
  if (line.from === 0 && pos === 0) return 0;
  const before = line.text.slice(0, pos - line.from).trim() ? line : cx.lineAt(Math.max(0, line.from - 1), -1);
  const unit = getIndentUnit(cx.state);
  const base = /^\s*/.exec(before.text)![0].length;
  const after = before === line ? line.text.slice(pos - line.from) : line.text;
  return Math.max(0, base + (/[{([]\s*$/.test(before === line ? line.text.slice(0, pos - line.from) : before.text) ? unit : 0) - (/^\s*[})\]]/.test(after) ? unit : 0));
});

export const terraform = [hcl, indent, syntaxHighlighting(colours)];
