'use strict';

const { MAX_TRACKED_CLIENTS } = require('./config');

/**
 * Fixed-window, in-memory rate limiter keyed by an arbitrary string (usually an IP).
 * @param {{ clock: () => number, max: number, windowMs: number }} options
 */
function createRateLimiter({ clock, max, windowMs }) {
  const buckets = new Map();

  function prune(now) {
    if (buckets.size <= MAX_TRACKED_CLIENTS) return;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }

  function activeBucket(key, now) {
    const bucket = buckets.get(key);
    if (bucket && bucket.resetAt > now) return bucket;
    buckets.delete(key);
    return null;
  }

  return {
    /** True while the key still has attempts left in the current window (does not consume one). */
    isAllowed(key) {
      const bucket = activeBucket(key, clock());
      return !bucket || bucket.count < max;
    },
    /** Consume one attempt. Returns false when the limit was already reached. */
    take(key) {
      const now = clock();
      const bucket = activeBucket(key, now);
      if (bucket && bucket.count >= max) return false;
      if (bucket) bucket.count += 1;
      else buckets.set(key, { count: 1, resetAt: now + windowMs });
      prune(now);
      return true;
    },
    /** Record a failed attempt without checking the limit first. */
    fail(key) {
      const now = clock();
      const bucket = activeBucket(key, now);
      if (bucket) bucket.count += 1;
      else buckets.set(key, { count: 1, resetAt: now + windowMs });
      prune(now);
    },
    reset(key) {
      buckets.delete(key);
    },
  };
}

module.exports = { createRateLimiter };
