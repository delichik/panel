import { useEffect, useRef, type CSSProperties } from 'react';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  highlightSelectionMatches,
  openSearchPanel,
  search,
  selectSelectionMatches,
} from '@codemirror/search';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Annotation, Compartment, EditorState } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder,
  type KeyBinding,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useI18n } from '@/i18n';
import { cn } from '@/utils/cn';
import { codeEditorLanguageExtension, type CodeEditorLanguage } from './codeEditorLanguage';

export type { CodeEditorLanguage };
export type CodeEditorThemeMode = 'light' | 'dark';

export interface CodeEditorSyntaxPalette {
  keyword: string;
  string: string;
  number: string;
  comment: string;
  variable: string;
  function: string;
  type: string;
  operator: string;
  tag: string;
  meta: string;
  link: string;
  heading: string;
  invalid: string;
  escape: string;
  regexp: string;
}

/**
 * Syntax colours ported from the old app. Editor chrome (background, gutters,
 * search panel, focus ring) is driven by CSS variables, so accent changes
 * apply live; the token palette is static per light/dark mode.
 */
export const CODE_EDITOR_SYNTAX: Record<CodeEditorThemeMode, CodeEditorSyntaxPalette> = {
  light: {
    keyword: '#0550ae',
    string: '#0a7d3b',
    number: '#9a6700',
    comment: '#6e7781',
    variable: '#24292f',
    function: '#8250df',
    type: '#953800',
    operator: '#57606a',
    tag: '#116329',
    meta: '#57606a',
    link: '#0969da',
    heading: '#0550ae',
    invalid: '#cf222e',
    escape: '#b35900',
    regexp: '#0a7d3b',
  },
  dark: {
    keyword: '#ff7b72',
    string: '#a5d6ff',
    number: '#79c0ff',
    comment: '#8b949e',
    variable: '#c9d1d9',
    function: '#d2a8ff',
    type: '#ffa657',
    operator: '#c9d1d9',
    tag: '#7ee787',
    meta: '#8b949e',
    link: '#58a6ff',
    heading: '#79c0ff',
    invalid: '#ffa198',
    escape: '#ffa657',
    regexp: '#a5d6ff',
  },
};

export function codeEditorHighlightStyle(mode: CodeEditorThemeMode): HighlightStyle {
  const c = CODE_EDITOR_SYNTAX[mode];
  return HighlightStyle.define([
    {
      tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.operatorKeyword],
      color: c.keyword,
    },
    { tag: [tags.string, tags.special(tags.string)], color: c.string },
    { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom], color: c.number },
    { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: c.comment, fontStyle: 'italic' },
    { tag: [tags.variableName, tags.propertyName, tags.attributeName], color: c.variable },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: c.function },
    { tag: [tags.typeName, tags.className, tags.namespace], color: c.type },
    { tag: [tags.operator, tags.punctuation, tags.bracket, tags.separator, tags.angleBracket], color: c.operator },
    { tag: [tags.tagName], color: c.tag },
    { tag: [tags.meta, tags.processingInstruction], color: c.meta },
    { tag: [tags.link, tags.url], color: c.link, textDecoration: 'underline' },
    { tag: [tags.heading], color: c.heading, fontWeight: '600' },
    { tag: [tags.invalid], color: c.invalid, textDecoration: 'underline wavy' },
    { tag: [tags.escape], color: c.escape },
    { tag: [tags.regexp], color: c.regexp },
    { tag: [tags.quote], color: c.string },
    { tag: [tags.emphasis], fontStyle: 'italic' },
    { tag: [tags.strong], fontWeight: '600' },
  ]);
}

export function codeEditorTheme(mode: CodeEditorThemeMode): ReturnType<typeof EditorView.theme> {
  const dark = mode === 'dark';
  const selection = dark ? 'rgba(126, 186, 255, 0.24)' : 'rgba(20, 99, 213, 0.18)';
  const selectionMatch = dark ? 'rgba(126, 186, 255, 0.14)' : 'rgba(20, 99, 213, 0.1)';
  const searchMatch = dark ? 'rgba(255, 179, 91, 0.26)' : 'rgba(255, 196, 0, 0.38)';
  const searchMatchSelected = dark ? 'rgba(255, 179, 91, 0.44)' : 'rgba(255, 196, 0, 0.62)';
  return EditorView.theme({
    '&': {
      height: '100%',
      minHeight: '0',
      backgroundColor: 'var(--color-surface)',
      color: 'var(--color-text)',
      fontSize: 'var(--text-body)',
    },
    '&.cm-focused': { outline: '2px solid var(--color-focus)', outlineOffset: '-2px' },
    '.cm-scroller': { overflow: 'auto', fontFamily: 'var(--font-mono)', lineHeight: '1.6' },
    '.cm-content': { padding: '0.625rem 0', caretColor: 'var(--color-text)' },
    '.cm-cursor': { borderLeftColor: 'var(--color-text)', borderLeftWidth: '2px' },
    '.cm-dropCursor': { borderLeftColor: 'var(--color-text)', borderLeftWidth: '2px' },
    '.cm-selectionBackground': { backgroundColor: selection },
    '&.cm-focused .cm-selectionBackground': { backgroundColor: selection },
    '.cm-content ::selection': { backgroundColor: selection },
    '.cm-selectionMatch': { backgroundColor: selectionMatch },
    '.cm-searchMatch': { backgroundColor: searchMatch, outline: `1px solid ${searchMatchSelected}` },
    '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: searchMatchSelected },
    '.cm-matchingBracket': { backgroundColor: selectionMatch, outline: '1px dashed var(--color-text)' },
    '.cm-nonmatchingBracket': { color: 'var(--color-danger)' },
    '.cm-gutters': {
      backgroundColor: 'var(--color-surface-muted)',
      color: 'var(--color-text-tertiary)',
      borderRight: '1px solid var(--color-border)',
    },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--color-surface-hover)' },
    '.cm-panels': { backgroundColor: 'var(--color-surface-overlay)', color: 'var(--color-text)' },
    '.cm-panel.cm-search': {
      backgroundColor: 'var(--color-surface-overlay)',
      color: 'var(--color-text)',
      borderBottom: '1px solid var(--color-border)',
      padding: '0.5rem',
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '0.5rem',
      fontSize: 'var(--text-caption)',
    },
    '.cm-panel.cm-search input.cm-textfield': {
      backgroundColor: 'var(--color-surface)',
      border: '1px solid var(--color-border-strong)',
      borderRadius: 'var(--radius-sm)',
      color: 'var(--color-text)',
      padding: '0.25rem 0.5rem',
      fontFamily: 'inherit',
    },
    '.cm-panel.cm-search input.cm-textfield:focus': {
      outline: '2px solid var(--color-focus)',
      outlineOffset: '0',
    },
    '.cm-panel.cm-search .cm-button': {
      backgroundImage: 'none',
      backgroundColor: 'var(--color-surface)',
      border: '1px solid var(--color-border-strong)',
      borderRadius: 'var(--radius-sm)',
      color: 'var(--color-text)',
      cursor: 'pointer',
      padding: '0.25rem 0.625rem',
      fontFamily: 'inherit',
      fontSize: 'inherit',
    },
    '.cm-panel.cm-search .cm-button:hover': { backgroundColor: 'var(--color-surface-hover)' },
    '.cm-panel.cm-search label': {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '0.25rem',
      whiteSpace: 'nowrap',
    },
    '.cm-panel.cm-search input[type="checkbox"]': { accentColor: 'var(--color-primary)' },
    '.cm-tooltip': {
      backgroundColor: 'var(--color-surface-overlay)',
      color: 'var(--color-text)',
      border: '1px solid var(--color-border-strong)',
    },
  });
}

export function resolveCodeEditorThemeMode(): CodeEditorThemeMode {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export interface CodeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  language?: CodeEditorLanguage;
  readOnly?: boolean;
  height?: number | string;
  minHeight?: number;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  id?: string;
}

function toCssSize(value: number | string): string {
  return typeof value === 'number' ? `${value}px` : value;
}

/**
 * CodeMirror 6 editor, ported from the old app. Controlled via `value` +
 * `onChange`, reading `data-theme` live, with internal scrolling for long
 * content (the outer page never grows or scrolls).
 */
export function CodeEditor({
  value,
  onChange,
  language = 'plain',
  readOnly = false,
  height = 320,
  minHeight = 160,
  ariaLabel,
  placeholder,
  className,
  id,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<EditorView | null>(null);
  const themeModeRef = useRef<CodeEditorThemeMode>(resolveCodeEditorThemeMode());
  const { t, locale } = useI18n();
  const languageCompartment = useRef(new Compartment()).current;
  const editableCompartment = useRef(new Compartment()).current;
  const contentAttributesCompartment = useRef(new Compartment()).current;
  const themeCompartment = useRef(new Compartment()).current;
  const highlightCompartment = useRef(new Compartment()).current;
  const phrasesCompartment = useRef(new Compartment()).current;
  const placeholderCompartment = useRef(new Compartment()).current;
  const externalModelValueSync = useRef(Annotation.define<boolean>()).current;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const resolvedLabel = ariaLabel ?? t('ui.codeEditor');
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  function phrases() {
    return {
      Find: t('codeEditor.find'),
      Replace: t('codeEditor.replaceInput'),
      next: t('codeEditor.next'),
      previous: t('codeEditor.previous'),
      all: t('codeEditor.all'),
      'match case': t('codeEditor.matchCase'),
      regexp: t('codeEditor.regexp'),
      'by word': t('codeEditor.byWord'),
      replace: t('codeEditor.replace'),
      'replace all': t('codeEditor.replaceAll'),
      close: t('codeEditor.close'),
      'current match': t('codeEditor.currentMatch'),
      'on line': t('codeEditor.onLine'),
      'replaced $ matches': t('codeEditor.replacedMatches'),
      'replaced match on line $': t('codeEditor.replacedMatchOnLine'),
    };
  }

  function contentAriaAttributes() {
    const attributes: Record<string, string> = { 'aria-label': resolvedLabel };
    if (id) attributes.id = id;
    if (readOnlyRef.current) attributes['aria-readonly'] = 'true';
    return attributes;
  }

  const searchBindings: KeyBinding[] = [
    { key: 'Mod-f', run: openSearchPanel, scope: 'editor search-panel' },
    {
      key: 'Mod-h',
      run: (view) => {
        openSearchPanel(view);
        return true;
      },
      scope: 'editor search-panel',
      preventDefault: true,
    },
    { key: 'F3', run: findNext, shift: findPrevious, scope: 'editor search-panel', preventDefault: true },
    { key: 'Mod-g', run: findNext, shift: findPrevious, scope: 'editor search-panel', preventDefault: true },
    { key: 'Escape', run: closeSearchPanel, scope: 'editor search-panel' },
    { key: 'Mod-Shift-l', run: selectSelectionMatches },
  ];

  useEffect(() => {
    if (!hostRef.current) return undefined;
    const initialTheme = resolveCodeEditorThemeMode();
    themeModeRef.current = initialTheme;
    const editor = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          history(),
          drawSelection(),
          highlightActiveLine(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab, ...searchBindings]),
          languageCompartment.of(codeEditorLanguageExtension(language)),
          editableCompartment.of([
            EditorView.editable.of(!readOnly),
            EditorState.readOnly.of(Boolean(readOnly)),
          ]),
          phrasesCompartment.of(EditorState.phrases.of(phrases())),
          placeholderCompartment.of(placeholder ? cmPlaceholder(placeholder) : []),
          search({ top: true }),
          highlightSelectionMatches(),
          contentAttributesCompartment.of(EditorView.contentAttributes.of(contentAriaAttributes())),
          themeCompartment.of(codeEditorTheme(initialTheme)),
          highlightCompartment.of(syntaxHighlighting(codeEditorHighlightStyle(initialTheme))),
          EditorView.updateListener.of((update) => {
            const externalSync = update.transactions.some((transaction) =>
              transaction.annotation(externalModelValueSync),
            );
            if (update.docChanged && !externalSync) onChangeRef.current?.(update.state.doc.toString());
          }),
        ],
      }),
    });
    editorRef.current = editor;
    const observer = new MutationObserver(() => {
      const next = resolveCodeEditorThemeMode();
      if (next === themeModeRef.current) return;
      themeModeRef.current = next;
      editor.dispatch({
        effects: [
          themeCompartment.reconfigure(codeEditorTheme(next)),
          highlightCompartment.reconfigure(syntaxHighlighting(codeEditorHighlightStyle(next))),
        ],
      });
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      observer.disconnect();
      editor.destroy();
      editorRef.current = null;
    };
    // Intentionally mount once: all reactive inputs are reconfigured by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || value === editor.state.doc.toString()) return;
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: value },
      annotations: externalModelValueSync.of(true),
    });
  }, [value]);

  useEffect(() => {
    editorRef.current?.dispatch({
      effects: languageCompartment.reconfigure(codeEditorLanguageExtension(language)),
    });
  }, [language, languageCompartment]);

  useEffect(() => {
    readOnlyRef.current = readOnly;
    editorRef.current?.dispatch({
      effects: [
        editableCompartment.reconfigure([
          EditorView.editable.of(!readOnly),
          EditorState.readOnly.of(Boolean(readOnly)),
        ]),
        contentAttributesCompartment.reconfigure(EditorView.contentAttributes.of(contentAriaAttributes())),
      ],
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);

  useEffect(() => {
    editorRef.current?.dispatch({
      effects: contentAttributesCompartment.reconfigure(
        EditorView.contentAttributes.of(contentAriaAttributes()),
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, resolvedLabel]);

  useEffect(() => {
    editorRef.current?.dispatch({
      effects: placeholderCompartment.reconfigure(placeholder ? cmPlaceholder(placeholder) : []),
    });
  }, [placeholder, placeholderCompartment]);

  useEffect(() => {
    editorRef.current?.dispatch({ effects: phrasesCompartment.reconfigure(EditorState.phrases.of(phrases())) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);

  const style: CSSProperties = {
    height: toCssSize(height),
    minHeight: typeof minHeight === 'number' ? `${minHeight}px` : undefined,
  };

  return <div ref={hostRef} style={style} className={cn('ui-code-editor', readOnly && 'is-readonly', className)} />;
}

export default CodeEditor;
