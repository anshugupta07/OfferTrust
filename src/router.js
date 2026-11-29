'use strict';

/**
 * Minimal route table. Patterns are exact strings or RegExps; RegExp capture groups
 * are passed to the handler as `params`.
 */
function createRouter() {
  const routes = [];
  const add = (method, pattern, handler) => routes.push({ method, pattern, handler });

  return {
    get: (pattern, handler) => add('GET', pattern, handler),
    post: (pattern, handler) => add('POST', pattern, handler),
    /** Returns `{ handler, params }` for the first matching route, or null. */
    match(method, pathname) {
      for (const route of routes) {
        if (route.method !== method) continue;
        if (typeof route.pattern === 'string') {
          if (route.pattern === pathname) return { handler: route.handler, params: [] };
        } else {
          const result = route.pattern.exec(pathname);
          if (result) return { handler: route.handler, params: result.slice(1) };
        }
      }
      return null;
    },
  };
}

module.exports = { createRouter };
