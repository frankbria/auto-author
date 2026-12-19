import type { Editor } from '@tiptap/react';
import { EditorState } from '@tiptap/pm/state';

/**
 * Puts a chapter's whole text in the editor as its starting point, which Undo
 * cannot go back past (#1441). As an ordinary edit, one Undo after opening a
 * chapter emptied it, and autosave stored that.
 *
 * Earlier steps are dropped too: they belong to the text being replaced, and
 * undoing one would put parts of it into this.
 */
export function loadChapterText(editor: Editor, html: string, options?: { emitUpdate?: boolean }): void {
  const { doc, plugins, selection } = editor.state;
  // A fresh state is how ProseMirror starts a new history.
  editor.view.updateState(EditorState.create({ doc, plugins, selection }));
  // After it, so the toolbar hears of the change and greys out Undo.
  editor.chain().setMeta('addToHistory', false).setContent(html, options).run();
}
