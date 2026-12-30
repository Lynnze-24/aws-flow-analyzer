import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, indentOnInput, indentUnit } from '@codemirror/language';
import { forEachDiagnostic, lintGutter, setDiagnostics } from '@codemirror/lint';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, type DecorationSet } from '@codemirror/view';
import { useEffect, useRef } from 'react';
import { terraform } from './hcl-mode.ts';

const theme = EditorView.theme(
  {
    '&': { height: '100%', color: 'var(--text)', backgroundColor: 'transparent', fontSize: '13px' },
    '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' },
    '.cm-content': { padding: '10px 0' },
    '&.cm-focused': { outline: 'none' },
    '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--faint)', border: 'none' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'rgb(255 255 255 / 3%)' },
    '.cm-cursor': { borderLeftColor: 'var(--text)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'rgb(143 188 174 / 22%) !important' },
    '.cm-matchingBracket': { backgroundColor: 'rgb(143 188 174 / 20%)', outline: 'none' },
    '.marked': { backgroundColor: 'rgb(143 188 174 / 10%)', boxShadow: 'inset 2px 0 0 var(--accent)' },
    '.cm-tooltip': { backgroundColor: 'var(--raised)', border: '1px solid var(--line)', color: 'var(--text)' },
    '.cm-diagnostic-error': { borderLeftColor: 'var(--bad)' },
  },
  { dark: true },
);

const mark = StateEffect.define<{ from: number; to: number } | undefined>();
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(old, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(mark)) continue;
      if (!effect.value) return Decoration.none;
      const lines = new RangeSetBuilder<Decoration>();
      const last = Math.min(effect.value.to, tr.state.doc.lines);
      for (let n = Math.max(1, effect.value.from); n <= last; n++) {
        const { from } = tr.state.doc.line(n);
        lines.add(from, from, Decoration.line({ class: 'marked' }));
      }
      return lines.finish();
    }
    return old.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

interface Props {
  /** says which document this is: another one starts with its own undo history */
  file: string;
  text: string;
  onChange?: (text: string) => void;
  problems?: { line: number; message: string }[];
  /** lines to show and mark */
  marked?: { from: number; to: number };
}

export function CodeEditor({ file, text, onChange, problems, marked }: Props) {
  const place = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(undefined);
  const change = useRef(onChange);
  change.current = onChange;
  const readOnly = !onChange;

  useEffect(() => {
    const editor = new EditorView({
      parent: place.current!,
      state: EditorState.create({
        doc: text,
        extensions: [
          lineNumbers(),
          marks,
          terraform,
          theme,
          EditorView.contentAttributes.of({ 'aria-label': `Code of ${file}` }),
          readOnly
            ? [EditorState.readOnly.of(true)]
            : [
                history(),
                drawSelection(),
                indentUnit.of('  '),
                indentOnInput(),
                bracketMatching(),
                closeBrackets(),
                lintGutter(),
                highlightActiveLine(),
                highlightActiveLineGutter(),
                keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
                EditorView.updateListener.of((u) => u.docChanged && change.current?.(u.state.doc.toString())),
              ],
        ],
      }),
    });
    view.current = editor;
    return () => editor.destroy();
    // the text only comes in when another file is opened
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, readOnly]);

  useEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== text) editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } });
  }, [text]);

  useEffect(() => {
    const editor = view.current;
    if (!editor || readOnly) return;
    let before = 0;
    forEachDiagnostic(editor.state, () => void before++);
    if (!problems?.length && !before) return;
    editor.dispatch(
      setDiagnostics(
        editor.state,
        (problems ?? []).map((p) => {
          const line = editor.state.doc.line(Math.min(Math.max(p.line, 1), editor.state.doc.lines));
          return { from: line.from, to: line.to, severity: 'error', message: p.message };
        }),
      ),
    );
  }, [problems, file, readOnly]);

  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const line = marked && editor.state.doc.line(Math.min(Math.max(marked.from, 1), editor.state.doc.lines));
    editor.dispatch({ effects: [mark.of(marked), ...(line ? [EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 40 })] : [])] });
  }, [marked, file]);

  return <div className="code" ref={place} />;
}
