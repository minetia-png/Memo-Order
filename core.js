// Memo Order (Issue #156): rules of the app. No DOM, no network here (app.js does both), so tests can run this file alone.
// What the app is: a menu, order and payment pad for a small shop (in-shop, delivery or online) that uses the Solana blockchain instead of a server.
// One road only (simplified in v9): the guest and the shop each use the app's passkey wallet (wallet.js; the key is rebuilt from a
// passkey and never stored), payments are USDC on Solana, and every order rides sealed in the memo of its payment.
// - The shop finds its orders by its "shop reference" (a public 32-byte marker added to every payment), opens the memo, and checks the amount.
// - The only servers this app itself talks to are the public Solana RPC endpoints in NETS. Menu pictures are plain <img> tags that load
//   from the https address the shop chose (any server; images only. The page's CSP allows nothing else from other sites).
(function (root) {
  "use strict";

  const APP_VERSION = "memo_order-v14";   // keep the same string in sw.js VERSION
  const SAVE_KEY = "memo_order.v1";

  // Networks: Solana only. rpc = the official public endpoint. test = test tokens, no real money.
  const NETS = {
    mainnet: { label: "Solana Mainnet (real money)", short: "Solana", rpc: "https://api.mainnet-beta.solana.com" },
    devnet: { label: "Solana Devnet (test tokens)", short: "Solana Devnet (test)", test: true, rpc: "https://api.devnet.solana.com" }
  };
  // The app uses one stablecoin only: USDC. Mints compared with Circle's "USDC contract addresses" page on 2026-12-10: the same.
  const TOKEN = "USDC";
  const TOKENS = {
    USDC: { decimals: 6, mint: { mainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" } }
  };

  const MENU_MAX = 40;          // items per menu
  const QTY_MAX = 99;
  const PRICE_MAX = 100000000;  // in cents (1,000,000.00)
  const DEST_MAX = 150;         // bytes of "Deliver to" (about 50 Japanese characters)
  const NOTE_MAX = 280;         // bytes of a message or a review text
  const MEMO_MAX = 560;         // bytes of memo we allow (a transfer + two references + memo must fit one 1232-byte transaction; an estimate, not measured)
  const LINK_MAX = 1700;        // bytes of menu link we allow in the QR code (version 30, level L holds 1732)
  const ORDERS_KEEP = 300;
  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const MEMO_PLAIN = "mo1;";    // the order text inside the seal
  const MSG_PLAIN = "mo1m;";    // the message text inside the seal
  const MEMO_SEALED = "mo2;";   // a sealed text as written on the chain
  const REVIEW_PREFIX = "mor1;"; // a public review

  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function clean(s, max) {
    return String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
  }
  function utf8(s) { return Array.from(new TextEncoder().encode(String(s))); }
  function fromUtf8(bytes) { return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes)); }
  function byteLen(s) { return utf8(s).length; }
  // One line of free text, cut to `max` bytes without splitting a character
  function lineText(s, max) {
    let t = String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
    while (byteLen(t) > max) t = Array.from(t).slice(0, -1).join("");
    return t.trim();
  }

  // ---- base58 / base64url ----
  function b58enc(bytes) {
    const digits = [];
    for (const b of bytes) {
      let carry = b;
      for (let j = 0; j < digits.length; j++) { carry += digits[j] << 8; digits[j] = carry % 58; carry = (carry / 58) | 0; }
      while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
    }
    let out = "";
    for (let i = 0; i < bytes.length && bytes[i] === 0; i++) out += "1";
    for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]];
    return out;
  }
  function b58dec(str) {
    const s = String(str == null ? "" : str);
    if (!s || s.length > 64) return null;
    const bytes = [];
    for (const ch of s) {
      let carry = B58.indexOf(ch);
      if (carry < 0) return null;
      for (let j = 0; j < bytes.length; j++) { carry += bytes[j] * 58; bytes[j] = carry & 0xff; carry >>= 8; }
      while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
    }
    for (let i = 0; i < s.length && s[i] === "1"; i++) bytes.push(0);
    return bytes.reverse();
  }
  // A Solana address (and a reference) is 32 bytes in base58
  function isAddress(s) {
    const b = b58dec(s);
    return !!b && b.length === 32;
  }
  // A Solana transaction id (signature)
  function isTxId(s) { return typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{60,90}$/.test(s); }

  function b64uEnc(bytes) {
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function b64uDec(str) {
    const s = String(str == null ? "" : str);
    if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
    try {
      const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
      const out = [];
      for (let i = 0; i < bin.length; i++) out.push(bin.charCodeAt(i));
      return out;
    } catch (e) { return null; }
  }

  // rand(n) -> n random bytes. app.js passes crypto.getRandomValues
  function newReference(rand) { return b58enc(Array.from(rand(32))); }
  function newOrderCode(rand) { return Array.from(rand(4)).map((b) => CODE_CHARS[b % CODE_CHARS.length]).join(""); }

  // ---- prices (kept as whole cents; USDC has 6 decimals) ----
  function parsePrice(x) {
    const m = /^\s*(\d{1,7})(?:[.,](\d{1,2}))?\s*$/.exec(String(x == null ? "" : x));
    if (!m) return NaN;
    return parseInt(m[1], 10) * 100 + parseInt(((m[2] || "") + "00").slice(0, 2), 10);
  }
  function fmtPrice(cents) {
    const c = Math.round(Number(cents) || 0);
    return Math.floor(c / 100).toLocaleString("en-US") + "." + ("0" + (c % 100)).slice(-2);
  }
  function amountStr(cents) { return Math.floor(cents / 100) + "." + ("0" + (cents % 100)).slice(-2); }
  function mintOf(shop) {
    const t = TOKENS[shop && shop.token];
    return (t && NETS[shop.net] && t.mint[shop.net]) || null;
  }

  // ---- shop and menu ----
  // "Deliver to": a table or seat in the shop, or a name and address for delivery and online orders. One free line.
  function destText(s) { return lineText(s, DEST_MAX); }
  function noteText(s) { return lineText(s, NOTE_MAX); }

  // ---- menu pictures (v10): an https address on any server the shop chooses (its own web server, an image host, Arweave, ...) ----
  // An https:// address (no user name or password in it), tidied, or ""
  function httpsUrl(s, max) {
    const t = String(s == null ? "" : s).trim();
    if (!t || t.length > max || !/^https:\/\//i.test(t) || /[\s"'<>\\`]/.test(t)) return "";
    try {
      const u = new URL(t);
      return u.protocol === "https:" && u.hostname && !u.username && !u.password ? u.href : "";
    } catch (e) { return ""; }
  }
  // The shop's "picture folder": one https address that item pictures are added to. Always ends with "/". "" when not set
  function imgBase(s) {
    const u = httpsUrl(s, 120);
    return u && !/[?#]/.test(u) ? (u.slice(-1) === "/" ? u : u + "/") : "";
  }
  // An item's picture: a full https address, or a file name (it may have folders) inside the shop's picture folder. "" when not usable
  function imgRef(s) {
    const t = String(s == null ? "" : s).trim();
    if (/^https:\/\//i.test(t)) return httpsUrl(t, 200);
    return t.length <= 100 && /^[A-Za-z0-9._~%-]+(\/[A-Za-z0-9._~%-]+)*$/.test(t) && !/(^|\/)\.\.?(\/|$)/.test(t) ? t : "";
  }
  // The address the picture is loaded from, or "" (no picture)
  function imgUrl(shop, it) {
    const r = imgRef(it && it.img);
    if (!r) return "";
    if (/^https:\/\//i.test(r)) return r;
    const b = imgBase(shop && shop.imgBase);
    return b ? b + r : "";
  }

  // img = the item's picture (optional; see imgRef). It travels in the menu QR code
  function normItem(o) {
    if (!o || typeof o !== "object") return null;
    const id = parseInt(o.id, 10);
    const name = clean(o.name, 40);
    const price = Math.round(Number(o.price));
    if (!(id >= 1 && id <= 999) || !name || !(price >= 1 && price <= PRICE_MAX)) return null;
    return { id, name, price, desc: clean(o.desc, 120), img: imgRef(o.img) };
  }
  function normMenu(list) {
    const out = [];
    for (const x of Array.isArray(list) ? list : []) {
      const it = normItem(x);
      if (it && !out.some((y) => y.id === it.id) && out.length < MENU_MAX) out.push(it);
    }
    return out;
  }
  function nextItemId(menu) {
    let id = 1;
    while (menu.some((x) => x.id === id)) id++;
    return id;
  }

  // Shop settings. wallet = the shop's passkey wallet address (it is also the key orders are sealed for). wallet / ref may be empty during setup
  function normShop(o) {
    const s = o && typeof o === "object" ? o : {};
    return {
      name: clean(s.name, 40),
      wallet: isAddress(s.wallet) ? String(s.wallet) : "",
      ref: isAddress(s.ref) ? String(s.ref) : "",
      token: TOKEN,
      net: NETS[s.net] ? s.net : "devnet",   // new shops start on Devnet (test tokens) until the app has been tried on real devices
      imgBase: imgBase(s.imgBase)            // the shop's picture folder (optional)
    };
  }
  function shopReady(shop) { return !!(shop && shop.name && shop.wallet && shop.ref && mintOf(shop)); }

  // Menu link payload: a compact JSON array [5, name, wallet, reference, network, picture folder or 0, items].
  // item = [id, name, price(, description(, picture))]. The picture folder is written once, so each item's picture can stay short.
  function packShop(shop, menu) {
    const s = normShop(shop);
    return JSON.stringify([5, s.name, s.wallet, s.ref, s.net, s.imgBase || 0, normMenu(menu).map((it) => {
      const row = [it.id, it.name, it.price];
      if (it.desc || it.img) row.push(it.desc);
      if (it.img) row.push(it.img);
      return row;
    })]);
  }
  function unpackShop(text) {
    let a;
    try { a = JSON.parse(String(text)); } catch (e) { return null; }
    if (!Array.isArray(a) || a[0] !== 5 || !Array.isArray(a[6]) || !NETS[a[4]]) return null;
    const shop = normShop({ name: a[1], wallet: a[2], ref: a[3], net: a[4], imgBase: a[5] || "" });
    if (!shopReady(shop)) return null;
    const menu = normMenu(a[6].map((r) => (Array.isArray(r) ? { id: r[0], name: r[1], price: r[2], desc: r[3], img: r[4] } : null)));
    return menu.length ? { shop, menu } : null;
  }

  // Link the guest opens (the shop shows it as a QR code): <page>#m=<payload>&d=<deliver to>. z= means the payload is deflate-compressed.
  // d is filled in for use inside the shop (a table) and left out for delivery and online orders (the guest types it).
  // A bill (v11, Issue #167) is the same link with the order already filled in: &c=<id>*<qty>,<id>*<qty>. The shop's staff enter the
  // order and show the code; the guest scans it and only has to confirm the payment. lines = [{ id, qty }] (empty for a plain menu link).
  function shopLink(base, payloadB64, zipped, dest, lines) {
    const d = destText(dest);
    const c = (Array.isArray(lines) ? lines : []).filter((l) => l && l.id >= 1 && l.id <= 999 && l.qty >= 1 && l.qty <= QTY_MAX).map((l) => Math.floor(l.id) + "*" + Math.floor(l.qty)).join(",");
    return String(base).split("#")[0] + "#" + (zipped ? "z=" : "m=") + payloadB64 + (d ? "&d=" + b64uEnc(utf8(d)) : "") + (c ? "&c=" + c : "");
  }
  // cart = { item id: quantity } from &c= (empty for a plain menu link, and when &c= is not well formed)
  function parseHash(hash) {
    const out = { payload: "", zipped: false, dest: "", cart: {} };
    for (const part of String(hash || "").replace(/^#/, "").split("&")) {
      const i = part.indexOf("=");
      if (i < 1) continue;
      const k = part.slice(0, i);
      const v = part.slice(i + 1);
      if ((k === "m" || k === "z") && /^[A-Za-z0-9_-]+$/.test(v)) { out.payload = v; out.zipped = k === "z"; }
      if (k === "d" && v.length <= 400) { const b = b64uDec(v); out.dest = b ? destText(fromUtf8(b)) : ""; }
      if (k === "c" && v.length <= 400 && /^\d{1,3}\*\d{1,2}(,\d{1,3}\*\d{1,2})*$/.test(v)) {
        out.cart = {};
        for (const x of v.split(",")) {
          const id = parseInt(x.split("*")[0], 10);
          const qty = parseInt(x.split("*")[1], 10);
          if (id >= 1 && qty >= 1) out.cart[id] = Math.min(QTY_MAX, (out.cart[id] || 0) + qty);
        }
      }
    }
    return out.payload ? out : null;
  }

  // Link to a shop's reviews (v11): <page>#r=<shop wallet address>&n=<network>. The shop shows it as a QR code.
  function reviewLink(base, wallet, net) {
    return String(base).split("#")[0] + "#r=" + wallet + (NETS[net] ? "&n=" + net : "");
  }
  function parseReviewHash(hash) {
    const out = { wallet: "", net: "" };
    for (const part of String(hash || "").replace(/^#/, "").split("&")) {
      const i = part.indexOf("=");
      if (i < 1) continue;
      const k = part.slice(0, i);
      const v = part.slice(i + 1);
      if (k === "r" && isAddress(v)) out.wallet = v;
      if (k === "n" && Object.prototype.hasOwnProperty.call(NETS, v)) out.net = v;
    }
    return out.wallet ? out : null;
  }
  // What a scanned (or pasted, or opened) text is. { kind: "menu", hash } for a menu or bill link, { kind: "reviews", wallet, net } for a
  // reviews link or a bare wallet address (net "" = not stated), null for anything else. Only the part after # is read: the app never
  // opens the address a code points to.
  function readScan(text) {
    const t = String(text == null ? "" : text).trim();
    if (!t || t.length > 4000) return null;
    const i = t.indexOf("#");
    if (i >= 0) {
      const hash = t.slice(i);
      if (parseHash(hash)) return { kind: "menu", hash };
      const r = parseReviewHash(hash);
      return r ? { kind: "reviews", wallet: r.wallet, net: r.net } : null;
    }
    return isAddress(t) ? { kind: "reviews", wallet: t, net: "" } : null;
  }

  // ---- cart ----
  function cartLines(cart, menu) {
    const c = cart && typeof cart === "object" ? cart : {};
    return menu.filter((it) => c[it.id] > 0).map((it) => ({ id: it.id, name: it.name, price: it.price, qty: Math.min(QTY_MAX, Math.floor(c[it.id])) }));
  }
  function linesTotal(lines) { return lines.reduce((s, l) => s + l.price * l.qty, 0); }

  // ---- the order text (inside the seal) ----
  // mo1;o=<order code>;i=<id>*<qty>,<id>*<qty>;d=<deliver to, to the end of the text>
  function encodeMemo(order) {
    const d = destText(order.dest);
    const items = order.lines.map((l) => l.id + "*" + l.qty).join(",");
    return MEMO_PLAIN + "o=" + order.code + ";i=" + items + (d ? ";d=" + d : "");
  }
  function decodeMemo(memo) {
    const s = String(memo == null ? "" : memo);
    if (s.slice(0, MEMO_PLAIN.length) !== MEMO_PLAIN || s.length > 900) return null;
    const cut = s.indexOf(";d=");
    const head = cut >= 0 ? s.slice(MEMO_PLAIN.length, cut) : s.slice(MEMO_PLAIN.length);
    const out = { dest: cut >= 0 ? destText(s.slice(cut + 3)) : "", code: "", lines: [] };
    for (const part of head.split(";")) {
      const k = part.slice(0, 2);
      const v = part.slice(2);
      if (k === "o=" && /^[A-Z0-9]{1,8}$/.test(v)) out.code = v;
      else if (k === "i=") {
        for (const x of v.split(",")) {
          const m = /^(\d{1,3})\*(\d{1,2})$/.exec(x);
          if (!m) return null;
          const id = parseInt(m[1], 10);
          const qty = parseInt(m[2], 10);
          if (id < 1 || qty < 1) return null;
          const hit = out.lines.find((l) => l.id === id);
          if (hit) hit.qty = Math.min(QTY_MAX, hit.qty + qty); else out.lines.push({ id, qty });
        }
      }
    }
    return out.code && out.lines.length ? out : null;
  }
  function isSealed(memo) { return String(memo || "").slice(0, MEMO_SEALED.length) === MEMO_SEALED; }

  // ---- messages and reviews ----
  // Both ride in the memo of a tiny transaction: a transfer of 0 SOL to an address that lets the reader find it.
  // - Message: sent to the other person's wallet address, sealed like an order. Text inside the seal: mo1m;o=<order code>;t=<text>
  // - Review: sent to the shop's "review address" (made from the shop's wallet address), in plain text anyone can read:
  //   mor1;{"reviewRating":1-5,"reviewBody":"...","pay":"<the reviewer's payment to the shop>"}   (field names follow schema.org's Review)
  function encodeMsg(code, text) { return MSG_PLAIN + "o=" + (/^[A-Z0-9]{1,8}$/.test(String(code || "")) ? code : "") + ";t=" + noteText(text); }
  function decodeMsg(plain) {
    const s = String(plain == null ? "" : plain);
    if (s.slice(0, MSG_PLAIN.length) !== MSG_PLAIN || s.length > 1200) return null;
    const m = /^o=([A-Z0-9]{0,8});t=([\s\S]*)$/.exec(s.slice(MSG_PLAIN.length));
    const text = m ? noteText(m[2]) : "";
    return text ? { code: m[1], text } : null;
  }
  function encodeReview(r) {
    return REVIEW_PREFIX + JSON.stringify({ reviewRating: Math.round(Number(r.stars)), reviewBody: noteText(r.text), pay: String(r.pay) });
  }
  function decodeReview(memo) {
    const s = String(memo == null ? "" : memo);
    if (s.slice(0, REVIEW_PREFIX.length) !== REVIEW_PREFIX || s.length > 1500) return null;
    let o;
    try { o = JSON.parse(s.slice(REVIEW_PREFIX.length)); } catch (e) { return null; }
    if (!o || typeof o !== "object" || !Number.isInteger(o.reviewRating) || o.reviewRating < 1 || o.reviewRating > 5 || typeof o.reviewBody !== "string" || !isTxId(o.pay)) return null;
    return { stars: o.reviewRating, text: noteText(o.reviewBody), pay: o.pay };
  }
  // Reads a message / review transaction: the memo, and the 0-SOL transfer's sender and receiver. null when it is not that shape
  function parseNote(result) {
    if (!result || typeof result !== "object" || !result.meta) return null;
    const msg = (result.transaction && result.transaction.message) || {};
    let memo = "";
    let source = "";
    let destination = "";
    for (const ins of Array.isArray(msg.instructions) ? msg.instructions : []) {
      if (ins && ins.program === "spl-memo" && typeof ins.parsed === "string" && !memo) memo = ins.parsed;
      const info = ins && ins.program === "system" && ins.parsed && ins.parsed.type === "transfer" ? ins.parsed.info : null;
      if (info && !source && Number(info.lamports) === 0 && isAddress(info.source) && isAddress(info.destination)) { source = info.source; destination = info.destination; }
    }
    if (!memo || !source) return null;
    return { failed: result.meta.err != null, memo, source, destination, time: typeof result.blockTime === "number" ? result.blockTime : 0 };
  }

  // ---- Solana JSON-RPC ----
  function rpcBody(method, params) { return JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }); }
  // before = a signature: only payments older than that one (used by "Look further back")
  function sigsBody(address, limit, before) {
    const opt = { limit: limit || 25, commitment: "confirmed" };
    if (before) opt.before = before;
    return rpcBody("getSignaturesForAddress", [address, opt]);
  }
  function txBody(sig) { return rpcBody("getTransaction", [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]); }
  function parseSigs(result) {
    return (Array.isArray(result) ? result : [])
      .filter((r) => r && isTxId(r.signature))
      .map((r) => ({ sig: r.signature, failed: r.err != null, time: typeof r.blockTime === "number" ? r.blockTime : 0 }));
  }

  // Reads one payment: the memo text, how much of `mint` the `wallet` owner received (in the token's smallest unit), and who paid
  function parseTx(result, wallet, mint) {
    if (!result || typeof result !== "object" || !result.meta) return null;
    const meta = result.meta;
    const msg = (result.transaction && result.transaction.message) || {};
    let memo = "";
    for (const ins of Array.isArray(msg.instructions) ? msg.instructions : []) {
      if (ins && ins.program === "spl-memo" && typeof ins.parsed === "string" && !memo) memo = ins.parsed;
    }
    const good = (b) => b && typeof b.owner === "string" && b.mint === mint && b.uiTokenAmount && /^\d{1,18}$/.test(String(b.uiTokenAmount.amount));
    const sum = (list) => (Array.isArray(list) ? list : []).reduce((s, b) => (good(b) && b.owner === wallet ? s + Number(b.uiTokenAmount.amount) : s), 0);
    // from = the wallet that paid: the owner whose balance of this token went down the most (used for refunds, messages and reviews)
    const delta = {};
    const tally = (list, sign) => { for (const b of Array.isArray(list) ? list : []) if (good(b) && b.owner !== wallet) delta[b.owner] = (delta[b.owner] || 0) + sign * Number(b.uiTokenAmount.amount); };
    tally(meta.preTokenBalances, -1);
    tally(meta.postTokenBalances, 1);
    let from = "";
    for (const k of Object.keys(delta)) if (delta[k] < 0 && (!from || delta[k] < delta[from]) && isAddress(k)) from = k;
    return { failed: meta.err != null, memo, received: sum(meta.postTokenBalances) - sum(meta.preTokenBalances), time: typeof result.blockTime === "number" ? result.blockTime : 0, from };
  }

  // Builds the order the shop sees. plainMemo = the memo after the shop wallet opened it (null when it could not).
  // status: paid (amount matches the menu) / mismatch (amount differs, or an item is not on the menu) / unreadable (no order in the memo)
  function makeOrder(sig, tx, plainMemo, shop, menu) {
    const dec = TOKENS[shop.token].decimals;
    const paid = Math.round(tx.received / Math.pow(10, dec - 2));   // cents
    const base = { sig, time: tx.time, paid, from: typeof tx.from === "string" ? tx.from : "", dest: "", code: "", lines: [], expected: 0, status: "unreadable" };
    const o = plainMemo ? decodeMemo(plainMemo) : null;
    if (!o) return base;
    let known = true;
    const lines = o.lines.map((l) => {
      const it = menu.find((x) => x.id === l.id);
      if (!it) known = false;
      return { id: l.id, qty: l.qty, name: it ? it.name : "Item #" + l.id, price: it ? it.price : 0 };
    });
    const expected = linesTotal(lines);
    const exact = known && tx.received === expected * Math.pow(10, dec - 2);
    return Object.assign(base, { dest: o.dest, code: o.code, lines, expected, status: exact ? "paid" : "mismatch" });
  }
  // Newest first, one per signature, capped
  function mergeOrders(old, fresh) {
    const out = [];
    for (const o of fresh.concat(old)) if (o && !out.some((x) => x.sig === o.sig)) out.push(o);
    out.sort((a, b) => b.time - a.time);
    return out.slice(0, ORDERS_KEEP);
  }
  // One opened order, cleaned (used when the shop chooses to keep its opened orders on the device, inside an encrypted box)
  function normOrder(o) {
    if (!o || typeof o !== "object" || !isTxId(o.sig)) return null;
    const lines = (Array.isArray(o.lines) ? o.lines : []).map((l) => ({
      id: parseInt(l && l.id, 10) || 0, qty: Math.min(QTY_MAX, parseInt(l && l.qty, 10) || 0), name: clean(l && l.name, 40), price: Math.round(Number(l && l.price)) || 0
    })).filter((l) => l.id > 0 && l.qty > 0);
    return { sig: o.sig, time: Number(o.time) || 0, paid: Math.round(Number(o.paid)) || 0, from: isAddress(o.from) ? o.from : "", dest: destText(o.dest),
      code: /^[A-Z0-9]{1,8}$/.test(o.code) ? o.code : "", lines, expected: Math.round(Number(o.expected)) || 0,
      status: ["paid", "mismatch", "unreadable"].indexOf(o.status) >= 0 ? o.status : "unreadable" };
  }
  // A guest's own note of a payment made on this device: order code, amount, network, shop name and address, time, transaction id.
  // No items and no delivery text.
  function normReceipt(r) {
    if (!r || typeof r !== "object" || !NETS[r.net] || !/^[A-Z0-9]{1,8}$/.test(String(r.code || ""))) return null;
    const cents = Math.round(Number(r.cents));
    if (!(cents >= 1 && cents <= PRICE_MAX * QTY_MAX * MENU_MAX)) return null;
    return { code: String(r.code), cents, net: r.net, shop: clean(r.shop, 40), time: Number(r.time) || 0, tx: isTxId(r.tx) ? r.tx : "", to: isAddress(r.to) ? String(r.to) : "" };
  }
  function idList(list) {
    const out = [];
    for (const x of Array.isArray(list) ? list : []) if (isTxId(x) && out.indexOf(x) < 0 && out.length < ORDERS_KEEP) out.push(x);
    return out;
  }

  // ---- saved state (this device only) ----
  // { v, role ("guest" | "shop" | ""), walletNet, shop, menu, served, checked, refunded: [transaction id], receipts,
  //   keepOrders, ordersBox, ordersKey, guest: { shop, menu, dest } | null }
  // Not saved, on purpose: the passkey wallet's key, opened messages, and what the guest types into "Deliver to" (guest.dest is only
  // what the shop's QR code carried). Opened orders (they can hold a guest's address) are not saved either, unless the shop turns
  // "keep" on; then they are saved only inside ordersBox, encrypted with a key made from the shop's wallet key.
  function normState(o) {
    const s = o && typeof o === "object" ? o : {};
    const st = { v: 1, role: s.role === "guest" || s.role === "shop" ? s.role : "", walletNet: NETS[s.walletNet] ? s.walletNet : "devnet",
      shop: normShop(s.shop), menu: normMenu(s.menu), served: idList(s.served), checked: idList(s.checked), refunded: idList(s.refunded), receipts: [],
      keepOrders: !!s.keepOrders, ordersBox: "", ordersKey: "", guest: null };
    for (const x of Array.isArray(s.receipts) ? s.receipts : []) { const r = normReceipt(x); if (r && st.receipts.length < 50) st.receipts.push(r); }
    if (st.keepOrders && typeof s.ordersBox === "string" && s.ordersBox.length <= 400000 && b64uDec(s.ordersBox) && typeof s.ordersKey === "string") {
      st.ordersBox = s.ordersBox;
      st.ordersKey = s.ordersKey.slice(0, 80);
    }
    if (s.guest && typeof s.guest === "object") {
      const gs = normShop(s.guest.shop);
      const gm = normMenu(s.guest.menu);
      if (shopReady(gs) && gm.length) st.guest = { shop: gs, menu: gm, dest: destText(s.guest.dest) };
    }
    return st;
  }

  function shortVersion(v) { return String(v || "").replace("memo_order-", ""); }
  // Reads VERSION out of the text of sw.js ("Check for update")
  function parseSwVersion(text) {
    const m = /const VERSION = "(memo_order-v\d+)"/.exec(String(text || ""));
    return m ? m[1] : "";
  }
  // Is version a older than b? Compares the number after "-v" (false when either has none).
  // Right after a release the site can still return the previous files (#196).
  function isOlder(a, b) {
    const n = (v) => { const m = /-v(\d+)$/.exec(String(v || "")); return m ? +m[1] : NaN; };
    return n(a) < n(b);
  }
  function fmtTime(sec) {
    if (!sec) return "";
    const d = new Date(sec * 1000);
    const p = (n) => ("0" + n).slice(-2);
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  const api = {
    APP_VERSION, SAVE_KEY, NETS, TOKEN, TOKENS, MENU_MAX, QTY_MAX, PRICE_MAX, DEST_MAX, NOTE_MAX, MEMO_MAX, LINK_MAX, ORDERS_KEEP,
    esc, clean, utf8, fromUtf8, byteLen, b58enc, b58dec, isAddress, isTxId, b64uEnc, b64uDec, newReference, newOrderCode,
    parsePrice, fmtPrice, amountStr, mintOf, destText, noteText, httpsUrl, imgBase, imgRef, imgUrl, normItem, normMenu, nextItemId, normShop, shopReady,
    packShop, unpackShop, shopLink, parseHash, reviewLink, parseReviewHash, readScan, cartLines, linesTotal, encodeMemo, decodeMemo, isSealed,
    encodeMsg, decodeMsg, encodeReview, decodeReview, parseNote,
    rpcBody, sigsBody, txBody, parseSigs, parseTx, makeOrder, mergeOrders, normOrder, normReceipt,
    normState, shortVersion, parseSwVersion, isOlder, fmtTime
  };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MOC = api;
})(typeof window !== "undefined" ? window : globalThis);
