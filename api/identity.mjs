import { createHash, createPublicKey, verify } from 'node:crypto';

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

export function identityCommitment(platform, stableId, salt) {
  // Hash only an already verified account ID; salt must be random and not exposed publicly.
  if (!['github','x','google','telegram'].includes(platform) ||
      typeof stableId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(stableId) ||
      typeof salt !== 'string' || !/^[a-f0-9]{64}$/.test(salt)) {
    throw bad('INVALID_IDENTITY', 'Invalid identity commitment inputs.');
  }
  return createHash('sha256').update(JSON.stringify(['relayname-identity-v1', platform, stableId, salt])).digest('hex');
}

const fixtures = [
  {platform:'github', handle:'alice', stableId:'1001', displayName:'Alice · fixture', recipientLinked:false},
  {platform:'github', handle:'bob', stableId:'1002', displayName:'Bob · fixture', recipientLinked:true},
  {platform:'x', handle:'alice', stableId:'2001', displayName:'Alice · X fixture', recipientLinked:false},
  {platform:'telegram', handle:'alice_demo', stableId:'3001', displayName:'Alice · Telegram fixture', recipientLinked:false},
  {platform:'google', handle:'alice@example.test', stableId:'4001', displayName:'Alice · email fixture', recipientLinked:false},
].map(f=>Object.freeze({...f, claimant:'fixture:'+f.platform+':'+f.stableId, wallet:'fixture-wallet:'+f.platform+':'+f.stableId}));
export const FIXTURES = Object.freeze(fixtures);

export function fixtureByTarget(target) {
  return FIXTURES.find(f=>f.platform === target.platform && f.handle === target.handle) ?? null;
}

export function fixtureByClaimant(claimant) {
  return FIXTURES.find(f=>f.claimant === claimant) ?? null;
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

export function walletChallengeMessage(challenge) {
  return JSON.stringify(['relayname-wallet-proof-v1',challenge.id,challenge.platform,
    challenge.stableId,challenge.handle,challenge.wallet,challenge.nonce,challenge.expiresAt]);
}

export function checkStellarWalletProof(challenge, signature) {
  if (typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return false;
  const bytes = Buffer.from(signature,'base64');
  if (bytes.length !== 64 || bytes.toString('base64') !== signature) return false;
  return verify(null, Buffer.from(walletChallengeMessage(challenge),'utf8'),stellarPublicKey(challenge.wallet),bytes);
}
