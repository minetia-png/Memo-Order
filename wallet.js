// Memo Order (Issue #156): the passkey wallet's math. No DOM, no network, no storage (app.js does those).
// - Ed25519 (RFC 8032) with BigInt: public key from a 32-byte seed, sign, verify, and the "is this on the curve" test.
// - Solana addresses derived by programs (associated token account), instructions, and the legacy transaction format.
// The seed comes from a passkey (WebAuthn PRF) in app.js and lives in memory only. Written for this app from the public specifications;
// app.js cross-checks every new key with a second implementation (the browser's own Ed25519) when the browser has one.
(function (root) {
  "use strict";
  const C = typeof module === "object" && module.exports ? require("./core.js") : root.MOC;

  const P = (1n << 255n) - 19n;
  const L = (1n << 252n) + 27742317777372353535851937790883648493n;
  const FEE_LAMPORTS = 5000;            // base fee per signature (every transaction here has one signature)
  const ATA_RENT_LAMPORTS = 2039280;    // rent-exempt minimum of a token account (returned when the account is closed)
  const PROGRAMS = {
    system: "11111111111111111111111111111111",
    token: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    ata: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    memo: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
    budget: "ComputeBudget111111111111111111111111111111"
  };
  // A small "priority fee" so payments still get through when Solana is busy: PRIORITY_MICRO micro-lamports per compute unit.
  // Every transaction states its compute-unit limit, so its whole fee is known before it is sent:
  // fee = FEE_LAMPORTS + units x PRIORITY_MICRO / 1,000,000  (with the values below: 5,400 lamports for a payment)
  const PRIORITY_MICRO = 2000;
  const UNITS_PAY = 200000;     // limit for payments, account creation, refunds and the USDC part of a withdrawal
  const UNITS_SWEEP = 10000;    // limit for the plain SOL transfer that empties the wallet
  function feeFor(units) { return FEE_LAMPORTS + Math.ceil((units * PRIORITY_MICRO) / 1000000); }

  function mod(a, m) { const n = m || P; const r = a % n; return r >= 0n ? r : r + n; }
  function powMod(b, e, m) {
    let r = 1n;
    let x = mod(b, m);
    let k = e;
    while (k > 0n) { if (k & 1n) r = (r * x) % m; x = (x * x) % m; k >>= 1n; }
    return r;
  }
  const inv = (a) => powMod(a, P - 2n, P);
  const D = mod(-121665n * inv(121666n));
  const SQRT_M1 = powMod(2n, (P - 1n) / 4n, P);

  // x of a curve point from y and the sign bit; null when y is not on the curve
  function recoverX(y, sign) {
    const y2 = (y * y) % P;
    const x2 = mod((y2 - 1n) * inv(mod(D * y2 + 1n)));
    if (x2 === 0n) return sign ? null : 0n;
    let x = powMod(x2, (P + 3n) / 8n, P);
    if (mod(x * x - x2) !== 0n) x = (x * SQRT_M1) % P;
    if (mod(x * x - x2) !== 0n) return null;
    if ((x & 1n) !== BigInt(sign)) x = P - x;
    return x;
  }

  const BY = mod(4n * inv(5n));
  const BX = recoverX(BY, 0);
  const BASE = [BX, BY, 1n, mod(BX * BY)];

  // Points are [X, Y, Z, T] (extended coordinates). The addition formula is complete, so it also doubles.
  function add(p, q) {
    const a = mod((p[1] - p[0]) * (q[1] - q[0]));
    const b = mod((p[1] + p[0]) * (q[1] + q[0]));
    const c = mod(2n * p[3] * q[3] * D);
    const d = mod(2n * p[2] * q[2]);
    const e = b - a;
    const f = d - c;
    const g = d + c;
    const h = b + a;
    return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
  }

  function mul(s, p) {
    let q = [0n, 1n, 1n, 0n];
    let pt = p;
    let k = s;
    while (k > 0n) { if (k & 1n) q = add(q, pt); pt = add(pt, pt); k >>= 1n; }
    return q;
  }

  function leInt(bytes) {
    let n = 0n;
    for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i]);
    return n;
  }
  function leBytes(n, len) {
    const out = [];
    let x = n;
    for (let i = 0; i < len; i++) { out.push(Number(x & 255n)); x >>= 8n; }
    return out;
  }

  function compress(p) {
    const zi = inv(p[2]);
    const x = mod(p[0] * zi);
    const y = mod(p[1] * zi);
    return leBytes(y | ((x & 1n) << 255n), 32);
  }

  // 32 bytes -> point, or null when the bytes are not a curve point
  function decompress(bytes) {
    if (!bytes || bytes.length !== 32) return null;
    const n = leInt(bytes);
    const sign = Number(n >> 255n);
    const y = (n & ((1n << 255n) - 1n)) % P;
    const x = recoverX(y, sign);
    return x === null ? null : [x, y, 1n, mod(x * y)];
  }

  // Wallet addresses are curve points; addresses derived by programs (token accounts) are not
  function isOnCurve(bytes) { return decompress(bytes) !== null; }

  async function sha(subtle, name, bytes) { return Array.from(new Uint8Array(await subtle.digest(name, new Uint8Array(bytes)))); }

  // seed (32 bytes) -> { a: secret scalar, prefix, pub: 32 bytes }
  async function keyFromSeed(subtle, seed) {
    if (!seed || seed.length !== 32) throw new Error("bad seed");
    const h = await sha(subtle, "SHA-512", Array.from(seed));
    let a = leInt(h.slice(0, 32));
    a &= (1n << 254n) - 8n;
    a |= 1n << 254n;
    return { a, prefix: h.slice(32), pub: compress(mul(a, BASE)) };
  }

  async function sign(subtle, key, msg) {
    const m = Array.from(msg);
    const r = mod(leInt(await sha(subtle, "SHA-512", key.prefix.concat(m))), L);
    const R = compress(mul(r, BASE));
    const h = mod(leInt(await sha(subtle, "SHA-512", R.concat(key.pub, m))), L);
    return R.concat(leBytes(mod(r + h * key.a, L), 32));
  }

  async function verify(subtle, pub, msg, sig) {
    if (!sig || sig.length !== 64) return false;
    const A = decompress(Array.from(pub));
    const R = decompress(Array.from(sig.slice(0, 32)));
    const s = leInt(Array.from(sig.slice(32)));
    if (!A || !R || s >= L) return false;
    const h = mod(leInt(await sha(subtle, "SHA-512", Array.from(sig.slice(0, 32)).concat(Array.from(pub), Array.from(msg)))), L);
    const left = compress(mul(s, BASE));
    const right = compress(add(R, mul(h, A)));
    return left.every((b, i) => b === right[i]);
  }

  // ---- sealing the order (v4): readable only with the sender's key or the shop wallet's key ----
  // Shared secret = my secret scalar x the other side's public point (the same point from either side), then
  // SHA-256(point | sender public | shop public | label) is the AES-256-GCM key.
  // Memo: mo2;<base64url(sender public 32 | iv 12 | ciphertext + tag)>. The sender key is the guest's wallet key, or a one-time key
  // when the guest pays from another wallet app.
  const SEAL_PREFIX = "mo2;";
  async function sharedKey(subtle, key, peerPub, senderPub, shopPub, usage) {
    const pt = decompress(Array.from(peerPub));
    if (!pt) throw new Error("bad key");
    const s = compress(mul(key.a, pt));
    if (s[0] === 1 && s.slice(1).every((b) => b === 0)) throw new Error("bad key");   // the neutral point: no secret at all
    const digest = await subtle.digest("SHA-256", new Uint8Array(s.concat(Array.from(senderPub), Array.from(shopPub), C.utf8("memo-order seal v1"))));
    return subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [usage]);
  }

  async function sealOrder(subtle, rand, senderKey, shopPub, plainText) {
    const key = await sharedKey(subtle, senderKey, shopPub, senderKey.pub, shopPub, "encrypt");
    const iv = new Uint8Array(rand(12));
    const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, key, new Uint8Array(C.utf8(plainText))));
    return SEAL_PREFIX + C.b64uEnc(senderKey.pub.concat(Array.from(iv), Array.from(ct)));
  }

  // Shop side. -> the plain text, or null when this wallet cannot open the memo
  async function openOrder(subtle, shopKey, memo) {
    const s = String(memo == null ? "" : memo);
    if (s.slice(0, SEAL_PREFIX.length) !== SEAL_PREFIX || s.length > 900) return null;
    const raw = C.b64uDec(s.slice(SEAL_PREFIX.length));
    if (!raw || raw.length < 32 + 12 + 17) return null;
    try {
      const sender = raw.slice(0, 32);
      const key = await sharedKey(subtle, shopKey, sender, sender, shopKey.pub, "decrypt");
      const plain = await subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(raw.slice(32, 44)) }, key, new Uint8Array(raw.slice(44)));
      return C.fromUtf8(new Uint8Array(plain));
    } catch (e) { return null; }
  }

  // The sender's side of the same seal: reads back a sealed text this key sent to peerPub (used to show your own sent messages)
  async function openSent(subtle, senderKey, peerPub, memo) {
    const s = String(memo == null ? "" : memo);
    if (s.slice(0, SEAL_PREFIX.length) !== SEAL_PREFIX || s.length > 900) return null;
    const raw = C.b64uDec(s.slice(SEAL_PREFIX.length));
    if (!raw || raw.length < 32 + 12 + 17 || raw.slice(0, 32).some((b, i) => b !== senderKey.pub[i])) return null;
    try {
      const key = await sharedKey(subtle, senderKey, peerPub, senderKey.pub, peerPub, "decrypt");
      const plain = await subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(raw.slice(32, 44)) }, key, new Uint8Array(raw.slice(44)));
      return C.fromUtf8(new Uint8Array(plain));
    } catch (e) { return null; }
  }

  // The public "review address" of a shop: reviews are sent to it, so anyone who knows the shop's wallet address can list them
  async function reviewRef(subtle, shopB58) {
    const shop = C.b58dec(shopB58);
    if (!shop || shop.length !== 32) throw new Error("bad address");
    return C.b58enc(await sha(subtle, "SHA-256", C.utf8("memo-order reviews v1").concat(shop)));
  }

  // ---- addresses derived by programs ----
  async function findPda(subtle, seeds, programB58) {
    const program = C.b58dec(programB58);
    const tail = C.utf8("ProgramDerivedAddress");
    for (let bump = 255; bump >= 0; bump--) {
      const h = await sha(subtle, "SHA-256", [].concat(...seeds, [bump], program, tail));
      if (!isOnCurve(h)) return h;
    }
    throw new Error("no address found");
  }

  // The USDC account ("associated token account") that belongs to a wallet address
  async function ataOf(subtle, ownerB58, mintB58) {
    return C.b58enc(await findPda(subtle, [C.b58dec(ownerB58), C.b58dec(PROGRAMS.token), C.b58dec(mintB58)], PROGRAMS.ata));
  }

  // ---- instructions: { program, keys: [{ key, s (signer), w (writable) }], data } ----
  const meta = (key, s, w) => ({ key, s: !!s, w: !!w });
  function u64(n) { return leBytes(BigInt(n), 8); }

  function ixMemo(text) { return { program: PROGRAMS.memo, keys: [], data: C.utf8(text) }; }

  // The two compute-budget instructions that go first in every transaction: the unit limit, and the price per unit
  function ixBudget(units) {
    return [
      { program: PROGRAMS.budget, keys: [], data: [2].concat(leBytes(BigInt(units), 4)) },
      { program: PROGRAMS.budget, keys: [], data: [3].concat(u64(PRIORITY_MICRO)) }
    ];
  }

  // Token transfer with the mint and decimals checked by the program. refs = Solana Pay references (read-only extra accounts)
  function ixTransferChecked(src, mint, dst, owner, amount, decimals, refs) {
    const keys = [meta(src, 0, 1), meta(mint, 0, 0), meta(dst, 0, 1), meta(owner, 1, 0)];
    for (const r of refs || []) keys.push(meta(r, 0, 0));
    return { program: PROGRAMS.token, keys, data: [12].concat(u64(amount), [decimals]) };
  }

  // Creates the token account of `owner` if it does not exist yet (the payer pays its rent)
  function ixCreateAta(payer, ata, owner, mint) {
    return { program: PROGRAMS.ata, keys: [meta(payer, 1, 1), meta(ata, 0, 1), meta(owner, 0, 0), meta(mint, 0, 0), meta(PROGRAMS.system, 0, 0), meta(PROGRAMS.token, 0, 0)], data: [1] };
  }

  // Closes an empty token account; its rent goes to `dest`
  function ixClose(account, dest, owner) {
    return { program: PROGRAMS.token, keys: [meta(account, 0, 1), meta(dest, 0, 1), meta(owner, 1, 0)], data: [9] };
  }

  function ixSolTransfer(from, to, lamports) {
    return { program: PROGRAMS.system, keys: [meta(from, 1, 1), meta(to, 0, 1)], data: [2, 0, 0, 0].concat(u64(lamports)) };
  }

  // ---- legacy transaction message ----
  function compact(n) {
    const out = [];
    let x = n;
    for (;;) {
      const b = x & 0x7f;
      x >>= 7;
      if (x) out.push(b | 0x80); else { out.push(b); return out; }
    }
  }

  function compile(payer, ixs, blockhashB58) {
    const metas = [meta(payer, 1, 1)];
    const merge = (key, s, w) => {
      const hit = metas.find((x) => x.key === key);
      if (hit) { hit.s = hit.s || !!s; hit.w = hit.w || !!w; } else metas.push(meta(key, s, w));
    };
    for (const ix of ixs) {
      for (const k of ix.keys) merge(k.key, k.s, k.w);
      merge(ix.program, 0, 0);
    }
    const rank = (x) => (x.s ? (x.w ? 0 : 1) : (x.w ? 2 : 3));
    const ordered = metas.map((x, i) => ({ x, i })).sort((p, q) => rank(p.x) - rank(q.x) || p.i - q.i).map((o) => o.x);
    const index = (key) => ordered.findIndex((x) => x.key === key);
    const header = [ordered.filter((x) => x.s).length, ordered.filter((x) => x.s && !x.w).length, ordered.filter((x) => !x.s && !x.w).length];
    let out = header.concat(compact(ordered.length));
    for (const x of ordered) {
      const b = C.b58dec(x.key);
      if (!b || b.length !== 32) throw new Error("bad address");
      out = out.concat(b);
    }
    const bh = C.b58dec(blockhashB58);
    if (!bh || bh.length !== 32) throw new Error("bad blockhash");
    out = out.concat(bh, compact(ixs.length));
    for (const ix of ixs) {
      out = out.concat([index(ix.program)], compact(ix.keys.length), ix.keys.map((k) => index(k.key)), compact(ix.data.length), ix.data);
    }
    return { message: out, signers: header[0], keys: ordered.map((x) => x.key) };
  }

  // -> the signed transaction in base64 (for the RPC method sendTransaction). Only single-signer transactions are built here.
  async function buildTx(subtle, key, ixs, blockhashB58) {
    const payer = C.b58enc(key.pub);
    const c = compile(payer, ixs, blockhashB58);
    if (c.signers !== 1 || c.keys[0] !== payer) throw new Error("unexpected signers");
    const sig = await sign(subtle, key, c.message);
    const bytes = [1].concat(sig, c.message);
    if (bytes.length > 1232) throw new Error("transaction too large (" + bytes.length + " bytes)");
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  const api = {
    FEE_LAMPORTS, ATA_RENT_LAMPORTS, PROGRAMS, PRIORITY_MICRO, UNITS_PAY, UNITS_SWEEP, feeFor, ixBudget, keyFromSeed, sign, verify, isOnCurve, findPda, ataOf, sealOrder, openOrder, openSent, reviewRef,
    ixMemo, ixTransferChecked, ixCreateAta, ixClose, ixSolTransfer, compact, compile, buildTx, u64
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MOW = api;
})(typeof window !== "undefined" ? window : globalThis);
