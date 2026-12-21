// src/jest.setup.ts
import '@testing-library/jest-dom';

// Add TextEncoder/TextDecoder polyfills for Node.js environment
if (typeof global.TextEncoder === 'undefined') {
  const { TextEncoder, TextDecoder } = require('util');
  global.TextEncoder = TextEncoder;
  global.TextDecoder = TextDecoder;
}

// Browser-global setup only applies under jsdom; node-environment suites
// (e.g. middleware.test.ts) skip it.
const hasWindow = typeof window !== 'undefined';

// Clear localStorage before each test to prevent JSON parse errors
beforeEach(() => {
  if (!hasWindow) return;
  localStorage.clear();
  sessionStorage.clear();
});

// Mock window.matchMedia for responsive component tests
if (hasWindow) Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: jest.fn().mockImplementation(query => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: jest.fn(), // Deprecated
    removeListener: jest.fn(), // Deprecated
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    dispatchEvent: jest.fn(),
  })),
});

// A request no test asked for is a failure, not a 200 with an empty body (#844).
// The old default answered `200 {}` to any URL, so a component that fetched the
// wrong thing, or a test that forgot to stand in for a call, passed on nothing.
// The call is refused, and the test that made it fails afterwards even if the
// component swallowed the refusal. A test that expects a request stands in for
// fetch itself, which replaces this default for that test file.
const unexpectedFetches: string[] = [];
global.fetch = jest.fn().mockImplementation((input: RequestInfo | URL) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  unexpectedFetches.push(url);
  return Promise.reject(new Error(`A test made a request nothing stands in for: ${url}`));
});
afterEach(() => {
  const made = unexpectedFetches.splice(0);
  if (made.length) {
    throw new Error(`Requests nothing stands in for (#844): ${made.join(', ')}`);
  }
});

// Mock Speech Recognition API
class MockSpeechRecognition {
  public onresult: ((event: any) => void) | null = null;
  public onerror: ((event: any) => void) | null = null;
  public onend: (() => void) | null = null;
  public onspeechend: (() => void) | null = null;
  public onstart: (() => void) | null = null;
  public continuous = false;
  public interimResults = false;
  public lang = 'en-US';

  start = jest.fn();
  stop = jest.fn();
  abort = jest.fn();
}

if (hasWindow) {
  // @ts-expect-error - Mocking global Speech Recognition
  window.SpeechRecognition = MockSpeechRecognition;
  // @ts-expect-error - Mocking global webkit Speech Recognition
  window.webkitSpeechRecognition = MockSpeechRecognition;
}

// Mock Media Devices API
if (hasWindow) Object.defineProperty(navigator, 'mediaDevices', {
  writable: true,
  value: {
    getUserMedia: jest.fn().mockResolvedValue({
      getAudioTracks: () => [{
        kind: 'audio',
        id: 'mock-audio-track',
        enabled: true,
        stop: jest.fn(),
      }],
      getTracks: () => [{
        kind: 'audio',
        id: 'mock-audio-track',
        enabled: true,
        stop: jest.fn(),
      }],
    }),
    enumerateDevices: jest.fn().mockResolvedValue([
      { kind: 'audioinput', deviceId: 'default', label: 'Default Microphone' }
    ]),
  },
});

// Ensure DOM is properly set up for React Testing Library
if (typeof document !== 'undefined') {
  // Ensure we have a proper DOM container
  if (!document.body) {
    document.body = document.createElement('body');
  }
}

// Mock web-vitals to unblock 68 failing tests
jest.mock('web-vitals', () => ({
  onCLS: jest.fn(),
  onFID: jest.fn(),
  onFCP: jest.fn(),
  onLCP: jest.fn(),
  onTTFB: jest.fn(),
}), { virtual: true });

// Mock pointer-capture + scrollIntoView for Radix UI Select components
if (typeof Element !== 'undefined') {
  if (typeof Element.prototype.hasPointerCapture === 'undefined') {
    Element.prototype.hasPointerCapture = jest.fn().mockReturnValue(false);
  }

  if (typeof Element.prototype.setPointerCapture === 'undefined') {
    Element.prototype.setPointerCapture = jest.fn();
  }

  if (typeof Element.prototype.releasePointerCapture === 'undefined') {
    Element.prototype.releasePointerCapture = jest.fn();
  }

  if (typeof Element.prototype.scrollIntoView === 'undefined') {
    Element.prototype.scrollIntoView = jest.fn();
  }
}

// Mock ResizeObserver for Radix UI components
global.ResizeObserver = jest.fn().mockImplementation(() => ({
  observe: jest.fn(),
  unobserve: jest.fn(),
  disconnect: jest.fn(),
}));

// Mock Next.js navigation for components using useRouter, usePathname, useSearchParams
jest.mock('next/navigation', () => ({
  useRouter: jest.fn(() => ({
    push: jest.fn(),
    replace: jest.fn(),
    prefetch: jest.fn(),
    back: jest.fn(),
    forward: jest.fn(),
    refresh: jest.fn(),
    pathname: '/',
    query: {},
    asPath: '/',
  })),
  usePathname: jest.fn(() => '/'),
  useSearchParams: jest.fn(() => new URLSearchParams()),
  useParams: jest.fn(() => ({})),
  redirect: jest.fn(),
  notFound: jest.fn(),
}));

// Mock Radix UI Dialog Portal to work in jsdom (portals don't work properly)
jest.mock('@radix-ui/react-dialog', () => {
  const React = require('react');
  const actual = jest.requireActual('@radix-ui/react-dialog');

  return {
    ...actual,
    // Replace Portal with direct rendering (no createPortal)
    Portal: ({ children }: any) => children,
  };
});

// Mock Radix UI Select with simple HTML <select> for testing
// Radix UI Select uses portals which don't work properly in jsdom
jest.mock('@/components/ui/select', () => {
  const React = require('react');

  // Context to pass options and onValueChange from Select to SelectTrigger
  const SelectContext = React.createContext<any>(null);

  const Select = ({ children, value, onValueChange, defaultValue, ...props }: any) => {
    // Recursively collect all SelectItem children
    const options: any[] = [];

    const collectOptions = (node: any): void => {
      if (!node) return;

      if (node?.type?.displayName === 'SelectItem') {
        options.push({
          value: node.props.value,
          label: node.props.children,
        });
        return;
      }

      if (node.props?.children) {
        React.Children.forEach(node.props.children, collectOptions);
      }
    };

    React.Children.forEach(children, collectOptions);

    return React.createElement(
      SelectContext.Provider,
      { value: { options, onValueChange, selectValue: value || defaultValue } },
      children
    );
  };

  // SelectTrigger will render the actual <select> element with props from FormControl
  const SelectTrigger = React.forwardRef(({ children, ...props }: any, ref: any) => {
    const context = React.useContext(SelectContext);

    if (!context) {
      return children;
    }

    const handleChange = (e: any) => {
      context.onValueChange?.(e.target.value);
    };

    return React.createElement(
      'select',
      {
        ref,
        value: context.selectValue,
        onChange: handleChange,
        ...props, // This includes id, aria-describedby from FormControl
      },
      [
        React.createElement('option', { key: 'empty', value: '' }, 'Select...'),
        ...context.options.map((opt: any) =>
          React.createElement('option', { key: opt.value, value: opt.value }, opt.label)
        ),
      ]
    );
  });
  SelectTrigger.displayName = 'SelectTrigger';

  const SelectContent = ({ children }: any) => children;
  SelectContent.displayName = 'SelectContent';

  const SelectItem = ({ value, children }: any) => null;
  SelectItem.displayName = 'SelectItem';

  return {
    Select,
    SelectGroup: ({ children }: any) => children,
    SelectValue: ({ placeholder }: any) => null, // Not needed in native <select>
    SelectTrigger,
    SelectContent: React.forwardRef((props: any, ref: any) =>
      React.createElement(SelectContent, { ...props, ref })
    ),
    SelectItem,
    SelectScrollUpButton: () => null,
    SelectScrollDownButton: () => null,
  };
});

// The stand-in below has no document or undo history, so it is given the text
// directly. A test on the real editor gets the real thing (#1441).
jest.mock('@/components/chapters/loadChapterText', () => {
  const { loadChapterText } = jest.requireActual('@/components/chapters/loadChapterText');
  return {
    loadChapterText: (editor: any, html: string, options?: object) =>
      editor.state?.doc ? loadChapterText(editor, html, options) : editor.commands.setContent(html, options),
  };
});

// Mock TipTap editor for ChapterEditor tests
// TipTap is a complex React editor that doesn't work properly in jsdom
jest.mock('@tiptap/react', () => {
  const React = require('react');

  // Create mock editor instance with all required methods
  const createMockEditor = (config: any) => {
    let content = config?.content || '';
    const updateHandler = config?.onUpdate;
    // EditorContent reads the text through this, so the textbox follows every change (#1045).
    const listeners = new Set<() => void>();
    const changeContent = (next: string) => {
      content = next;
      listeners.forEach((l) => l());
    };

    const mockEditor = {
      // Core properties
      subscribeToContent: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      isDestroyed: false,
      isFocused: false,
      isEditable: true,
      setEditable: jest.fn((editable: boolean) => {
        mockEditor.isEditable = editable;
      }),

      // State management
      state: {},
      view: {},
      schema: {},

      // Storage for extensions - DYNAMIC character count
      storage: {
        characterCount: {
          characters: jest.fn(() => {
            // Strip HTML tags and return character count
            const textContent = content.replace(/<[^>]*>/g, '');
            return textContent.length;
          }),
          words: jest.fn(() => {
            const textContent = content.replace(/<[^>]*>/g, '');
            return textContent.split(/\s+/).filter(Boolean).length;
          }),
        },
      },

      // Content methods
      getHTML: jest.fn(() => content),
      getText: jest.fn(() => content.replace(/<[^>]*>/g, '')),
      getJSON: jest.fn(() => ({ type: 'doc', content: [] })),
      isEmpty: jest.fn(() => !content || content === '<p></p>'),

      // Command chain API
      chain: jest.fn(() => ({
        focus: jest.fn(() => ({
          toggleBold: jest.fn(() => ({ run: jest.fn(() => true) })),
          toggleItalic: jest.fn(() => ({ run: jest.fn(() => true) })),
          toggleUnderline: jest.fn(() => ({ run: jest.fn(() => true) })),
          toggleStrike: jest.fn(() => ({ run: jest.fn(() => true) })),
          toggleHeading: jest.fn(() => ({ run: jest.fn(() => true) })),
          toggleBulletList: jest.fn(() => ({ run: jest.fn(() => true) })),
          toggleOrderedList: jest.fn(() => ({ run: jest.fn(() => true) })),
          toggleBlockquote: jest.fn(() => ({ run: jest.fn(() => true) })),
          toggleCodeBlock: jest.fn(() => ({ run: jest.fn(() => true) })),
          setHorizontalRule: jest.fn(() => ({ run: jest.fn(() => true) })),
          insertContent: jest.fn((newContent: string) => ({
            run: jest.fn(() => {
              changeContent(content + newContent);
              if (updateHandler) {
                updateHandler({ editor: mockEditor });
              }
              return true;
            }),
          })),
          setContent: jest.fn((newContent: string, options?: { emitUpdate?: boolean }) => ({
            run: jest.fn(() => {
              changeContent(newContent);
              // As the real command: an update is emitted unless asked not to (#831).
              if (updateHandler && options?.emitUpdate !== false) {
                updateHandler({ editor: mockEditor });
              }
              return true;
            }),
          })),
          undo: jest.fn(() => ({ run: jest.fn(() => true) })),
          redo: jest.fn(() => ({ run: jest.fn(() => true) })),
          run: jest.fn(() => true),
        })),
      })),

      // Direct command access
      commands: {
        setContent: jest.fn((newContent: string, options?: { emitUpdate?: boolean }) => {
          changeContent(newContent);
          if (updateHandler && options?.emitUpdate !== false) {
            updateHandler({ editor: mockEditor });
          }
          return true;
        }),
        insertContent: jest.fn((newContent: string) => {
          changeContent(content + newContent);
          if (updateHandler) {
            updateHandler({ editor: mockEditor });
          }
          return true;
        }),
        focus: jest.fn(() => true),
        blur: jest.fn(() => true),
        clearContent: jest.fn(() => {
          changeContent('');
          if (updateHandler) {
            updateHandler({ editor: mockEditor });
          }
          return true;
        }),
      },

      // Capability checking
      can: jest.fn(() => ({
        chain: jest.fn(() => ({
          focus: jest.fn(() => ({
            undo: jest.fn(() => ({ run: jest.fn(() => true) })),
            redo: jest.fn(() => ({ run: jest.fn(() => true) })),
          })),
        })),
      })),

      // Active state checking
      isActive: jest.fn((name: string, attrs?: any) => {
        if (name === 'heading' && attrs?.level) {
          return content.includes(`<h${attrs.level}>`);
        }
        return content.includes(`<${name}>`);
      }),

      // Lifecycle methods
      destroy: jest.fn(() => {
        mockEditor.isDestroyed = true;
      }),
      on: jest.fn(() => mockEditor),
      off: jest.fn(() => mockEditor),

      // Event emitter
      emit: jest.fn(),

      // Selection
      state: {
        selection: {
          from: 0,
          to: 0,
        },
      },
    };

    return mockEditor;
  };

  // Mock useEditor hook
  const useEditor = jest.fn((config?: any) => {
    const [editor] = React.useState(() => createMockEditor(config));
    // Force re-render when editor content changes by tracking update count
    const [, forceUpdate] = React.useReducer((x) => x + 1, 0);

    // Wrap the original onUpdate handler to force component re-render
    React.useEffect(() => {
      const originalOnUpdate = config?.onUpdate;
      if (originalOnUpdate && editor) {
        // Override the setContent command to also force re-render
        const originalSetContent = editor.commands.setContent;
        editor.commands.setContent = jest.fn((newContent: string, options?: { emitUpdate?: boolean }) => {
          const result = originalSetContent(newContent, options);
          // Force parent component to re-render after content change
          forceUpdate();
          return result;
        });
      }
    }, [editor, config?.onUpdate, forceUpdate]);

    // The real useEditor does not put a changed `content` option into the editor:
    // a component that wants that calls setContent itself, as ChapterEditor does.
    // The stand-in used to do it here, with an update event, which made any
    // component look as if its text had been edited (#831).

    return editor;
  });

  // Mock EditorContent component - render a simple textarea with role="textbox"
  // CRITICAL: This component must trigger onUpdate when user types
  const EditorContent = React.forwardRef(({ editor, className, ...props }: any, ref: any) => {
    // The textbox shows the editor's own content, whoever changed it.
    const value: string = React.useSyncExternalStore(
      (listener: () => void) => editor?.subscribeToContent?.(listener) ?? (() => {}),
      () => editor?.getHTML() ?? '',
      () => '',
    );

    const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      // Setting the content emits onUpdate, as typing does.
      editor?.commands?.setContent?.(e.target.value);
    };

    return React.createElement('div', {
      ref,
      className: className,
      'data-testid': 'editor-content',
    }, [
      React.createElement('textarea', {
        key: 'editor-textarea',
        value: value,
        onChange: handleChange,
        className: 'w-full h-full min-h-[200px] p-2 border rounded',
        role: 'textbox',
        'aria-label': 'Chapter content editor',
        'data-testid': 'tiptap-editor',
      }),
    ]);
  });
  EditorContent.displayName = 'EditorContent';

  // useEditorState (#347): EditorToolbar subscribes to a selector instead of
  // reading editor.isActive() during render.
  //
  // This mock deliberately reproduces the real hook's *bail-out* semantics, not
  // just its re-render: the real useEditorState runs on
  // useSyncExternalStoreWithSelector, which compares the new selector output
  // against the old and skips the re-render when they are equal. A mock that
  // re-rendered on every transaction would make any state read left OUTSIDE the
  // selector look live under test while being frozen in the browser — hiding
  // exactly the staleness bug memoization introduces.
  const shallowEqual = (a: any, b: any) => {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
  };

  const useEditorState = jest.fn((options: any) => {
    const { editor, selector } = options || {};
    const run = () => (selector ? selector({ editor, transactionNumber: 0 }) : undefined);

    const [selected, setSelected] = React.useState(run);

    // Keep the latest selector without re-subscribing: it is an inline closure,
    // so its identity changes every render.
    const selectorRef = React.useRef(selector);
    selectorRef.current = selector;

    React.useEffect(() => {
      if (!editor?.on) {
        return undefined;
      }
      const onTransaction = () => {
        const next = selectorRef.current
          ? selectorRef.current({ editor, transactionNumber: 0 })
          : undefined;
        // Returning the previous value makes React bail out of the re-render,
        // which is what the real hook does on an equal snapshot.
        setSelected((prev: any) => (shallowEqual(prev, next) ? prev : next));
      };
      editor.on('transaction', onTransaction);
      return () => editor.off?.('transaction', onTransaction);
    }, [editor]);

    return selected;
  });

  return {
    useEditor,
    useEditorState,
    EditorContent,
  };
});

// Mock TipTap extensions
jest.mock('@tiptap/starter-kit', () => {
  // v3's StarterKit is configured (trailingNode is disabled — see
  // ChapterEditor), so the mock needs .configure like the real extension.
  const starterKit: Record<string, unknown> = jest.fn(() => ({ name: 'starterKit' }));
  starterKit.configure = jest.fn(() => ({ name: 'starterKit' }));
  return starterKit;
});

jest.mock('@tiptap/extension-placeholder', () => {
  return {
    configure: jest.fn(() => ({ name: 'placeholder' })),
  };
});

jest.mock('@tiptap/extension-character-count', () => {
  return jest.fn(() => ({ name: 'characterCount' }));
});

// Mock the shared user-preferences cache hook so component suites stay
// hermetic. Suites asserting preference-driven behavior override this locally.
jest.mock('@/hooks/useUserPreferences', () => ({
  __esModule: true,
  useUserPreferences: jest.fn(() => null),
  invalidateUserPreferencesCache: jest.fn(),
  default: jest.fn(() => null),
}));
