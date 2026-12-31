import {
  EditorView,
  Decoration,
  WidgetType,
  keymap,
  drawSelection,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
} from '@codemirror/view'
import { EditorState, Prec, StateEffect, StateField } from '@codemirror/state'
import {
  bracketMatching,
  StreamLanguage,
  syntaxHighlighting,
  HighlightStyle,
} from '@codemirror/language'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import { tags } from '@lezer/highlight'
import {
  autocompletion,
  acceptCompletion,
  completionStatus,
  snippetCompletion,
} from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'

class Hint extends WidgetType {
  constructor(readonly words: string) {
    super()
  }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'inline-hint'
    el.textContent = this.words
    el.title = 'Tab to insert · Esc to dismiss'
    return el
  }
}
// Reverse SyncTeX is navigation. A range selection would let the next typed
// character delete an entire paragraph, equation or figure.
export const showPaperBlock = StateEffect.define<{ from: number; to: number }>()
const paperBlock = StateField.define<import('@codemirror/view').DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects)
      if (e.is(showPaperBlock)) {
        const first = tr.newDoc.lineAt(e.value.from).number
        const last = tr.newDoc.lineAt(e.value.to).number
        const marker = Decoration.line({ class: 'cm-paper-match' })
        return Decoration.set(
          Array.from({ length: last - first + 1 }, (_, i) =>
            marker.range(tr.newDoc.line(first + i).from),
          ),
        )
      }
    return tr.docChanged || tr.selection || tr.isUserEvent('select') ? Decoration.none : value
  },
  provide: (field) => EditorView.decorations.from(field),
})
const dismiss = StateEffect.define<null>()
const hint = StateField.define<string>({
  create: () => '',
  update(previous, tr) {
    if (tr.effects.some((e) => e.is(dismiss))) return ''
    if (!tr.docChanged) return tr.selection ? '' : previous
    if (
      !tr.isUserEvent('input.type') ||
      tr.newSelection.ranges.length !== 1 ||
      !tr.newSelection.main.empty
    )
      return ''
    const at = tr.newSelection.main.head,
      line = tr.newDoc.lineAt(at)
    if (line.to !== at || line.text.includes('%') || /[$\\]/.test(line.text.slice(-35))) return ''
    const phrase = line.text.match(/\b[A-Za-z]{2,30} [A-Za-z]{3,30}$/)?.[0]
    if (!phrase) return ''
    const prior = tr.newDoc.sliceString(Math.max(0, line.from - 16000), line.from)
    const start = prior.toLowerCase().lastIndexOf(phrase.toLowerCase())
    if (start < 0 || /[A-Za-z]/.test(prior[start - 1] || '')) return ''
    const tail =
      prior
        .slice(start + phrase.length, start + phrase.length + 100)
        .match(/^[a-zA-Z-]*(?: [A-Za-z-]+){0,4}/)?.[0] || ''
    return tail.length >= 3 && tail.length <= 50 ? tail : ''
  },
  provide: (field) =>
    EditorView.decorations.compute([field, 'selection'], (s) => {
      const words = s.field(field)
      return words
        ? Decoration.set([
            Decoration.widget({ widget: new Hint(words), side: 1 }).range(s.selection.main.head),
          ])
        : Decoration.none
    }),
})
const commands =
  'section subsection subsubsection chapter paragraph title author emph textbf textit texttt underline sqrt label ref eqref cite footnote caption includegraphics input include bibliography usepackage documentclass begin end mathrm mathbb mathbf text'.split(
    ' ',
  )
const options = [
  ...commands.map((label) => snippetCompletion(label + '{#{}}', { label, type: 'function' })),
  snippetCompletion('frac{#{numerator}}{#{denominator}}', { label: 'frac', type: 'function' }),
  ...['equation', 'align', 'figure', 'table', 'itemize', 'enumerate', 'abstract'].map((env) =>
    snippetCompletion('begin{' + env + '}\n\t#{}\n\\end{' + env + '}', {
      label: 'begin{' + env + '}',
      type: 'class',
    }),
  ),
  ...'alpha beta gamma delta epsilon theta lambda pi rho sigma tau phi psi omega times sum int infty right left partial nabla'
    .split(' ')
    .map((label) => ({ label, type: 'variable' })),
]
const color = HighlightStyle.define([
  {
    tag: [tags.tagName, tags.keyword, tags.special(tags.variableName), tags.macroName],
    color: 'var(--tex-command, #145d9d)',
    fontWeight: '500',
  },
  {
    tag: [tags.atom, tags.string, tags.standard(tags.variableName)],
    color: 'var(--tex-string, #a33f28)',
  },
  { tag: [tags.bracket, tags.punctuation], color: 'var(--tex-punctuation, #5f656f)' },
  { tag: [tags.number, tags.operator, tags.attributeName], color: 'var(--tex-number, #05675d)' },
  { tag: tags.comment, color: 'var(--tex-comment, #677575)', fontStyle: 'italic' },
])
export function state(
  text: string,
  update: (changed: boolean) => void,
  index?: () => ReturnType<typeof import('./context').projectIndex>,
) {
  return EditorState.create({
    doc: text,
    extensions: [
      lineNumbers(),
      paperBlock,
      EditorView.baseTheme({
        '.cm-content .cm-line.cm-paper-match': {
          backgroundColor: 'rgba(38, 166, 149, .12) !important',
          boxShadow: 'inset 3px 0 #299e8e',
        },
        '.cm-content .cm-line.cm-paper-match.cm-activeLine': {
          backgroundColor: 'rgba(38, 166, 149, .21) !important',
        },
      }),
      hint,
      Prec.highest(
        EditorView.domEventHandlers({
          keydown(event, view) {
            if (event.key !== 'Escape' || !view.state.field(hint)) return false
            view.dispatch({ effects: dismiss.of(null) })
            return true
          },
        }),
      ),
      history(),
      drawSelection(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      highlightSelectionMatches(),
      EditorView.lineWrapping,
      StreamLanguage.define(stex),
      syntaxHighlighting(color),
      bracketMatching(),
      EditorView.contentAttributes.of({ 'aria-label': 'LaTeX source', spellcheck: 'false' }),
      autocompletion({
        activateOnTypingDelay: 90,
        interactionDelay: 0,
        icons: false,
        override: [
          (ctx) => {
            const arg = ctx.matchBefore(
              /\\(?:[cC]ite\w*|[a-zA-Z]*ref|input|include|includegraphics)(?:\[[^\]]*\])?\{[^{}\n]*$/,
            )
            if (index && arg) {
              const data = index()
              const items = /^\\[cC]ite/.test(arg.text)
                ? data.citations
                : /^\\\w*ref/.test(arg.text)
                  ? data.labels
                  : arg.text.startsWith('\\includegraphics')
                    ? data.graphics
                    : data.tex
              const prefix = arg.text.match(/[^,{\s]*$/)![0]
              return {
                from: arg.to - prefix.length,
                options: [...items].map((label) => ({ label, type: 'reference' })),
                validFor: /^[^,{}\s]*$/,
              }
            }
            const range = ctx.matchBefore(/\\[a-zA-Z]*/)
            return range
              ? {
                  from: range.from + 1,
                  options: index
                    ? [
                        ...options,
                        ...[...index().macros].map((label) => ({
                          label,
                          type: 'function',
                          detail: 'Project',
                        })),
                      ]
                    : options,
                  validFor: /^[a-zA-Z]*$/,
                }
              : null
          },
        ],
      }),
      Prec.highest(
        keymap.of([
          {
            key: 'Tab',
            run: (view) => {
              if (completionStatus(view.state) === 'active') return acceptCompletion(view)
              const words = view.state.field(hint)
              if (!words || view.composing) return false
              view.dispatch(view.state.replaceSelection(words))
              return true
            },
          },
        ]),
      ),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged || u.selectionSet) update(u.docChanged)
      }),
    ],
  })
}
