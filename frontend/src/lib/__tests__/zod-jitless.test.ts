/**
 * Zod 4 probes once whether it may compile parsers with `Function("")`. Our CSP has no 'unsafe-eval' (#190),
 * so the probe fails, Zod falls back to its interpreter, and Firefox still reports the blocked eval on every
 * page with a form (27 Dec paid-path check, fault F). `@/lib/zod` turns the probe off with `jitless`.
 *
 * The global `Function` is swapped for a spy around a fresh module registry, so the probe's per-page cache
 * starts empty each time, as on a page load.
 */
const RealFunction = globalThis.Function;

function parseWithSpy(load: () => void): jest.Mock {
  const spy = jest.fn((...args: string[]) => new RealFunction(...args));
  globalThis.Function = spy as unknown as FunctionConstructor;
  try {
    jest.isolateModules(load);
  } finally {
    globalThis.Function = RealFunction;
  }
  return spy;
}

// Under `jest --coverage` (as in CI) every instrumented module calls Function('return this') to find the
// global object for its counters. That call is the coverage tool's, not Zod's: everything else counts.
const nonCoverageCalls = (spy: jest.Mock) => spy.mock.calls.filter((args) => !(args.length === 1 && args[0] === 'return this'));

const book = { title: 'A title', subtitle: '', description: '', genre: '', target_audience: '' };

// Zod keeps its config on globalThis, so a fresh module registry alone keeps it: clear it, as a new page has none.
beforeEach(() => {
  delete (globalThis as { __zod_globalConfig?: unknown }).__zod_globalConfig;
});

describe('Zod without eval', () => {
  it('parses a book through the shared schema without calling Function', () => {
    const spy = parseWithSpy(() => {
      const { bookCreationSchema } = require('@/lib/schemas/bookSchema');
      expect(bookCreationSchema.safeParse(book).success).toBe(true);
    });

    expect(nonCoverageCalls(spy)).toEqual([]);
  });

  it('parses an object through @/lib/zod without calling Function', () => {
    const spy = parseWithSpy(() => {
      const { z } = require('@/lib/zod');
      expect(z.object({ name: z.string() }).parse({ name: 'x' })).toEqual({ name: 'x' });
    });

    expect(nonCoverageCalls(spy)).toEqual([]);
  });

  // The control: the spy does see Zod's probe when nothing turns it off, so the tests above can fail.
  it('would call Function from plain zod, which is why nothing imports it directly', () => {
    const spy = parseWithSpy(() => {
      const z = require('zod');
      z.object({ name: z.string() }).parse({ name: 'x' });
    });

    expect(spy).toHaveBeenCalledWith('');
  });
});
