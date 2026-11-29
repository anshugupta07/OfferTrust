'use strict';

const { pbkdf2, randomBytes, timingSafeEqual } = require('node:crypto');
const { PBKDF2_ITERATIONS } = require('./config');

const HASH_PATTERN = /^pbkdf2-sha256\$(\d+)\$([a-f0-9]{32})\$([a-f0-9]{64})$/i;
const KEY_BYTES = 32;

function derive(password, salt) {
  return new Promise((resolve, reject) => {
    pbkdf2(password, salt, PBKDF2_ITERATIONS, KEY_BYTES, 'sha256', (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/** Hash a password as `pbkdf2-sha256$iterations$salt$key` (hex). */
async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${salt.toString('hex')}$${key.toString('hex')}`;
}

/** Constant-time check; malformed or foreign-iteration hashes simply fail. */
async function verifyPassword(password, encoded) {
  const match = typeof encoded === 'string' ? HASH_PATTERN.exec(encoded) : null;
  if (!match || Number(match[1]) !== PBKDF2_ITERATIONS) return false;
  const key = await derive(password, Buffer.from(match[2], 'hex'));
  return timingSafeEqual(key, Buffer.from(match[3], 'hex'));
}

/** A well-formed hash nobody knows the password for, used to equalise login timing. */
const makeDummyHash = () =>
  `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${randomBytes(16).toString('hex')}$${randomBytes(KEY_BYTES).toString('hex')}`;

module.exports = { hashPassword, verifyPassword, makeDummyHash };
