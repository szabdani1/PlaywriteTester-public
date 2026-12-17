/**
 * tsx (which runs the daemon) compiles named inner functions to
 * `__name(fn, "name")`. Functions passed to page.evaluate() are sent to the page
 * as source text, where `__name` doesn't exist, so any evaluated function with a
 * named inner function would throw. Every browser context the daemon evaluates
 * code in gets this no-op instead: `await context.addInitScript(EVALUATE_SHIM)`.
 */
export const EVALUATE_SHIM = { content: 'globalThis.__name = globalThis.__name || ((f) => f);' };
