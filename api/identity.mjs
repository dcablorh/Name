import { createPublicKey } from 'node:crypto';

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const bad = (code, message) => new ApiError(400, code, message);

export function normalizeIdentity(platform, input) {
  if (!['github','x','google','telegram'].includes(platform)) {
    throw bad('INVALID_PLATFORM', 'Choose GitHub, X, Google or Telegram.');
  }
  if (typeof input !== 'string' || input.length > 320) {
    throw bad('INVALID_HANDLE', 'Enter a valid recipient.');
  }
  let handle = input.trim();
  // Email local-parts must not be silently normalized by alias removal.
  if (platform !== 'google' && handle.startsWith('@')) handle = handle.slice(1);
  if (!/^[\x21-\x7e]+$/.test(handle)) {
    throw bad('INVALID_HANDLE', 'Only standard ASCII usernames are accepted.');
  }
  if (platform === 'google') {
    const parts = handle.split('@');
    if (parts.length !== 2 || !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/.test(parts[0]) ||
        parts[0].startsWith('.') || parts[0].endsWith('.') || parts[0].includes('..') ||
        !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/.test(parts[1]) ||
        handle.length > 254) {
      throw bad('INVALID_HANDLE', 'Enter a complete email address.');
    }
    const domain = parts[1].toLowerCase();
    const local = domain === 'gmail.com' || domain === 'googlemail.com' ? parts[0].toLowerCase() : parts[0];
    handle = local + '@' + domain;
  } else {
    handle = handle.toLowerCase();
    const patterns = {
      github: /^(?=.{1,39}$)[a-z0-9]+(?:-[a-z0-9]+)*$/,
      x: /^[a-z0-9_]{1,15}$/,
      telegram: /^[a-z][a-z0-9_]{4,31}$/
    };
    if (!patterns[platform].test(handle)) throw bad('INVALID_HANDLE', 'That username format is invalid.');
  }
  return { platform, handle, key: platform + ':' + handle };
}

// Stellar G-addresses encode the public Ed25519 key with CRC16-XModem checksum.
function decodeBase32(value) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let buffer = 0, bits = 0;
  const bytes = [];
  for (const char of value) {
    const n = alphabet.indexOf(char);
    if (n < 0) throw bad('INVALID_WALLET','Invalid Stellar address.');
    buffer = ((buffer << 5) | n) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  if (bits !== 0 && (buffer & ((1 << bits)-1)) !== 0) throw bad('INVALID_WALLET','Invalid Stellar address.');
  return Buffer.from(bytes);
}

function crc16(data) {
  let crc = 0;
  for (const value of data) {
    crc ^= value << 8;
    for (let n=0;n<8;n++) crc = (crc & 0x8000) ? ((crc << 1)^0x1021)&0xffff : (crc << 1)&0xffff;
  }
  return crc;
}

export function stellarPublicKey(address) {
  if (typeof address !== 'string' || !/^G[A-Z2-7]{55}$/.test(address)) {
    throw bad('INVALID_WALLET','A classic Stellar G-address is required by this proof adapter.');
  }
  const decoded = decodeBase32(address);
  if (decoded.length !== 35 || decoded[0] !== 48 || decoded.readUInt16LE(33) !== crc16(decoded.subarray(0,33))) {
    throw bad('INVALID_WALLET','Invalid Stellar address checksum.');
  }
  return createPublicKey({
    key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),decoded.subarray(1,33)]),
    format:'der',type:'spki'
  });
}

