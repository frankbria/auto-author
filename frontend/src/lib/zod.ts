import * as z from 'zod';

// Import Zod from here, never from 'zod' (ESLint enforces it).
// Zod 4 probes once whether it may compile parsers with Function(""). Our CSP has no 'unsafe-eval' (#190),
// so the probe always fails and Zod uses its interpreter anyway, but Firefox reports the blocked eval on
// every page with a form. jitless skips the probe and the compiling: the same parsing, no eval attempt.
// Set here, at module load, so it is in place before any schema in the app is built or parsed.
z.config({ jitless: true });

export { z };
