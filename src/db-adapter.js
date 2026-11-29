'use strict';

/**
 * Wrap a libSQL-style executor (the client or one of its transactions) so it exposes the same
 * `get` / `all` / `run` statement interface as `node:sqlite`, but asynchronously.
 * @param {{ execute: (query: { sql: string, args: unknown[] }) => Promise<object> }} executor
 * @param {string} sql
 */
function asyncStatement(executor, sql) {
  const execute = (args) => executor.execute({ sql, args });
  return {
    async get(...args) {
      return (await execute(args)).rows[0];
    },
    async all(...args) {
      return (await execute(args)).rows;
    },
    async run(...args) {
      const result = await execute(args);
      return { changes: result.rowsAffected, lastInsertRowid: result.lastInsertRowid };
    },
  };
}

module.exports = { asyncStatement };
