'use strict';

/** An error that carries the HTTP status the client should receive. */
class HttpError extends Error {
  /**
   * @param {number} status HTTP status code.
   * @param {string} message Safe, user-facing message.
   */
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

module.exports = { HttpError };
