import { basicSetup } from 'codemirror';
import { EditorView, keymap } from '@codemirror/view';
import { EditorState, Prec } from '@codemirror/state';
import { cpp } from '@codemirror/lang-cpp';
import { oneDark } from '@codemirror/theme-one-dark';

const workbenchTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: '#080808',
    fontSize: '12px',
    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  },
  '.cm-scroller': {
    overflow: 'auto',
    paddingTop: '8px',
    lineHeight: '1.52',
    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  },
  '.cm-gutters': {
    backgroundColor: '#0d0d0d',
    color: '#6b7280',
    borderRight: '1px solid #262626',
  },
  '.cm-activeLineGutter': {
    backgroundColor: '#181818',
    color: '#e5e7eb',
  },
  '.cm-activeLine': {
    backgroundColor: 'rgba(255, 255, 255, 0.035)',
  },
  '&.cm-focused': {
    outline: 'none',
  },
});

export class InoCodeEditor {
  private view: EditorView;
  private suppressChange = false;

  constructor(
    parent: HTMLElement,
    initialCode: string,
    opts: { onChange: (code: string) => void; onRun: () => void },
  ) {
    const runBinding = Prec.highest(
      keymap.of([
        {
          key: 'Mod-Enter',
          run: () => {
            opts.onRun();
            return true;
          },
        },
      ]),
    );

    const tabBinding = Prec.low(
      keymap.of([
        {
          key: 'Tab',
          run: (view) => {
            view.dispatch(view.state.replaceSelection('  '));
            return true;
          },
        },
      ]),
    );

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged && !this.suppressChange) {
        opts.onChange(update.state.doc.toString());
      }
    });

    const state = EditorState.create({
      doc: initialCode,
      extensions: [
        basicSetup,
        cpp(),
        oneDark,
        workbenchTheme,
        runBinding,
        tabBinding,
        updateListener,
      ],
    });

    this.view = new EditorView({ state, parent });
  }

  public getValue(): string {
    return this.view.state.doc.toString();
  }

  public setValue(code: string): void {
    const current = this.getValue();
    if (current === code) return;
    this.suppressChange = true;
    this.view.dispatch({
      changes: { from: 0, to: current.length, insert: code },
    });
    this.suppressChange = false;
  }

  public dispose(): void {
    this.view.destroy();
  }
}
