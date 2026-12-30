/** Editable CodeMirror instance for one held message, with search and replace. */

import { history, historyKeymap, standardKeymap } from '@codemirror/commands'
import { openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, drawSelection, keymap, lineNumbers } from '@codemirror/view'

/** Initial text, localized chrome, and the change listener. */
export interface MessageEditorOptions {
  readonly text: string
  readonly readOnly: boolean
  /** CodeMirror phrases of the search panel, keyed by their English text. */
  readonly phrases: Record<string, string>
  readonly label: string
  /**
   * Called after each user edit.
   * @param text - the whole edited text.
   */
  readonly onChange: (text: string) => void
}

// Colors and the search panel layout come from DebuggerWindow.module.css.
const theme = EditorView.theme({ '&': { height: '100%' } })

/** One mounted message editor. */
export class MessageEditor {
  /** CodeMirror view; its DOM lives in the document of the parent element. */
  readonly view: EditorView
  private readonly readOnly = new Compartment()
  private readonly locale = new Compartment()

  /**
   * @param parent - mounted container.
   * @param options - initial text, read-only state, phrases, and listener.
   */
  constructor(parent: HTMLElement, options: MessageEditorOptions) {
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: options.text,
        extensions: [
          lineNumbers(), drawSelection(), history(), EditorView.lineWrapping, theme,
          search({ top: true }),
          keymap.of([...searchKeymap, ...historyKeymap, ...standardKeymap]),
          this.readOnly.of(readOnlyExtensions(options.readOnly)),
          this.locale.of(localeExtensions(options)),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) options.onChange(update.state.doc.toString())
          }),
        ],
      }),
    })
  }

  /**
   * Apply new read-only state and localized chrome.
   * @param options - the current options; `text` is ignored after creation.
   */
  update(options: MessageEditorOptions): void {
    this.view.dispatch({
      effects: [
        this.readOnly.reconfigure(readOnlyExtensions(options.readOnly)),
        this.locale.reconfigure(localeExtensions(options)),
      ],
    })
  }

  /**
   * Replace the whole text.
   * @param text - new text.
   */
  setText(text: string): void {
    this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: text } })
  }

  /** Open the search and replace panel and focus its query field. */
  openSearch(): void {
    openSearchPanel(this.view)
  }

  /** Remove the editor from the document. */
  destroy(): void {
    this.view.destroy()
  }
}

/**
 * @param readOnly - whether the message can no longer be edited.
 * @returns the editability extensions.
 */
function readOnlyExtensions(readOnly: boolean) {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]
}

/**
 * @param options - phrases and accessible label.
 * @returns the locale extensions.
 */
function localeExtensions(options: MessageEditorOptions) {
  return [EditorState.phrases.of(options.phrases), EditorView.contentAttributes.of({ 'aria-label': options.label })]
}
