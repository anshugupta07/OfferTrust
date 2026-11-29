'use strict';

const { MAX_TRACKED_CLIENTS } = require('./config');

/**
 * Fixed-window, in-memory rate limiter keyed by an arbitrary string (usually an IP).
 * @param {{ clock: () => number, max: number, windowMs: number }} options
 */
function createRateLimiter({ clock, max, windowMs }) {
  const buckets = new Map();

  function prune(now) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
      if (buckets.size < MAX_TRACKED_CLIENTS) break;
    }
  }

  function canTrackNewKey(now) {
    // Keep active limits intact; callers for new keys fail closed while capacity is full.
    if (buckets.size >= MAX_TRACKED_CLIENTS) prune(now);
    return buckets.size < MAX_TRACKED_CLIENTS;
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
      const now = clock();
      const bucket = activeBucket(key, now);
      return bucket ? bucket.count < max : canTrackNewKey(now);
    },
    /** Consume one attempt. Returns false when the limit was already reached. */
    take(key) {
      const now = clock();
      const bucket = activeBucket(key, now);
      if (bucket && bucket.count >= max) return false;
      if (!bucket && !canTrackNewKey(now)) return false;
      if (bucket) bucket.count += 1;
      else buckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    },
    /** Record a failed attempt without checking the limit first. */
    fail(key) {
      const now = clock();
      const bucket = activeBucket(key, now);
      if (bucket) bucket.count += 1;
      else if (canTrackNewKey(now)) buckets.set(key, { count: 1, resetAt: now + windowMs });
    },
    reset(key) {
      buckets.delete(key);
    },
  };
}

module.exports = { createRateLimiter };
