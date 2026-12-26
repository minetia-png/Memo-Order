// Memo Order (Issue #156; the guest side works around the camera since v11, Issue #167): the screen. Rules live in core.js (MOC), the wallet math in wallet.js (MOW), the QR generator in qr.js (MOQR).
// One road only (v9): Solana, USDC, and the app's own passkey wallet for both the guest and the shop.
// Network: fetch() to the public Solana RPC of the chosen network, and this page's own files (service worker, update check).
//   Menu pictures are <img> tags pointing at the https address the shop chose (any server). Nothing else, and nothing in the background.
// Camera: only while the guest has "Scan a QR code" open. Frames are read on this device (the browser's BarcodeDetector) and go nowhere.
// Storage: localStorage of this browser only. The wallet key is never stored: it is rebuilt from the passkey (WebAuthn PRF) and kept
//   in memory while the page is open. No secret key or recovery phrase is ever typed in.
(function () {
  "use strict";
  const C = window.MOC;
  const W = window.MOW;
  const QR = window.MOQR;
  const $ = (id) => document.getElementById(id);
  const subtle = window.crypto && window.crypto.subtle;
  const rand = (n) => window.crypto.getRandomValues(new Uint8Array(n));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function load() {
    try { return JSON.parse(window.localStorage.getItem(C.SAVE_KEY) || "null"); } catch (e) { return null; }
  }
  let state = C.normState(load());
  let cart = {};        // guest's cart { item id: qty } (not saved)
  let dest = state.guest ? state.guest.dest : "";   // "Deliver to" as the guest sees it (what is typed here is not saved)
  let pay = null;       // order being paid { code, cents, lines, plain, ref, found }
  let paySent = null;   // the order whose payment was sent but not seen confirmed (its .sent = { sig, net, last }, its .shop = who is paid). Memory only
  const refundSent = {};   // shop: the same for refunds { order's payment id: { sig, net, last } }. Memory only
  let orders = [];      // shop: opened orders (memory only, unless the shop keeps them in the encrypted box)
  let msgs = [];        // opened messages (memory only)
  let solScan = null;   // { key, oldest, seen }: the oldest payment read for this shop, and every payment id seen (memory only)
  let wallet = null;    // { key, address, checked, info: { net, lamports, usdc, hasAta, ata } | null }  (memory only)
  let editId = 0;       // menu item being edited (0 = adding)
  let bill = {};        // shop: the order the staff are entering for a bill QR code { item id: qty } (not saved)
  let scan = null;      // guest: the open camera { stream, timer } (null = closed)
  let tab = "";
  let busy = false;     // reading orders or refunding
  let walletBusy = false;
  let revBusy = false;
  let mainnetAck = false;
  let autoTimer = 0;

  function save() {
    try { window.localStorage.setItem(C.SAVE_KEY, JSON.stringify(state)); return true; } catch (e) { return false; }
  }
  function errText(e) {
    if (e && e.name === "NotAllowedError") return "Cancelled, or the passkey prompt timed out.";
    return (e && e.message) || String(e);
  }
  function sol(lamports) {
    const n = Math.max(0, Math.round(lamports));
    return Math.floor(n / 1e9) + "." + ("000000000" + (n % 1e9)).slice(-9).replace(/0+$/, "").padEnd(2, "0");
  }
  function usdcText(minor) {
    const n = Math.max(0, Math.round(minor));
    return Math.floor(n / 1e6).toLocaleString("en-US") + "." + ("000000" + (n % 1e6)).slice(-6).replace(/0+$/, "").padEnd(2, "0");
  }
  function short(addr) { return C.esc(String(addr).slice(0, 4)) + "…" + C.esc(String(addr).slice(-4)); }
  function okMainnet(net) {
    if (C.NETS[net].test || mainnetAck) return true;
    mainnetAck = window.confirm(C.NETS[net].label + " moves real money, and this wallet is new and lightly tested. Use small amounts only. Continue?");
    return mainnetAck;
  }

  // ---- JSON-RPC to the network's public endpoint ----
  async function rpc(net, body) {
    const res = await fetch(C.NETS[net].rpc, { method: "POST", headers: { "Content-Type": "application/json" }, body, credentials: "omit", referrerPolicy: "no-referrer" });
    // refused = the endpoint answered "no", so nothing it was asked to send went out. Any other failure (no answer, a server error) proves nothing
    if (!res.ok) throw Object.assign(new Error("HTTP " + res.status), { refused: res.status >= 400 && res.status < 500 });
    const j = await res.json();
    if (j && j.error) throw Object.assign(new Error(String(j.error.message || "RPC error").slice(0, 120)), { refused: true });
    return j ? j.result : null;
  }

  // ---- who is using the app (guest or shop), and the tabs of that side ----
  // The guest side is the default (Issue #171): no first screen asks. Only "shop" saved in state.role shows the shop side
  const TABS = { guest: ["order", "reviews", "wallet"], shop: ["orders", "menu", "wallet", "shop"] };
  function side() { return state.role === "shop" ? "shop" : "guest"; }
  function setRole(role) {
    state.role = role;
    save();
    show(TABS[side()][0]);
  }
  function show(name) {
    const role = side();
    tab = TABS[role].indexOf(name) >= 0 ? name : TABS[role][0];
    $("roleBar").hidden = role !== "shop";
    $("shopMode").hidden = role === "shop";
    for (const id of ["order", "reviews", "wallet", "orders", "menu", "shop"]) $(id + "View").hidden = id !== tab;
    if (tab !== "order") stopScan();   // the camera lives on the Order tab only
    for (const b of document.querySelectorAll(".tabs button")) {
      b.hidden = b.dataset.role !== "both" && b.dataset.role !== role;
      b.classList.toggle("on", b.dataset.tab === tab);
    }
    if (tab === "order") renderGuest();
    if (tab === "reviews") renderReviews();
    if (tab === "wallet") renderWallet();
    if (tab === "orders") renderOrders();
    if (tab === "menu") renderMenu();
    if (tab === "shop") renderShop();
    setAuto();
  }

  // ---- guest: menu, cart, pay ----
  // shop = the shop the menu belongs to (its picture folder completes a short picture name)
  function itemHtml(it, shop, right) {
    const src = C.imgUrl(shop, it);
    const photo = src ? '<img src="' + C.esc(src) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '<span class="noPhoto" aria-hidden="true"></span>';
    return '<li class="item">' + photo + '<div class="info"><div class="name">' + C.esc(it.name) + "</div>" +
      (it.desc ? '<div class="desc">' + C.esc(it.desc) + "</div>" : "") +
      '<div class="price">' + C.fmtPrice(it.price) + " USDC</div></div>" + right + "</li>";
  }

  function renderGuest() {
    const g = state.guest;
    $("scanBox").hidden = !!pay;
    if (pay) stopScan();
    $("guestEmpty").hidden = !!g || !!pay;
    $("guestBox").hidden = !g || !!pay;
    $("payBox").hidden = !pay;
    renderReceipts();
    if (!g) return;
    $("guestShop").textContent = g.shop.name;
    $("guestBadge").textContent = "USDC · " + C.NETS[g.shop.net].short;
    $("guestBadge").className = "badge" + (C.NETS[g.shop.net].test ? " test" : "");
    if (!$("revShop").value) $("revShop").value = g.shop.wallet;
    if (document.activeElement !== $("guestDest")) $("guestDest").value = dest;
    renderDestLeft();
    $("guestItems").innerHTML = g.menu.map((it) => {
      const n = cart[it.id] || 0;
      return itemHtml(it, g.shop, '<div class="qty"><button type="button" data-dec="' + it.id + '" aria-label="Remove one ' + C.esc(it.name) + '"' + (n ? "" : " disabled") + ">−</button><b>" + n +
        '</b><button type="button" data-inc="' + it.id + '" aria-label="Add one ' + C.esc(it.name) + '">＋</button></div>');
    }).join("");
    const lines = C.cartLines(cart, g.menu);
    $("guestTotal").textContent = C.fmtPrice(C.linesTotal(lines)) + " USDC";
    $("payGo").disabled = !lines.length;
    $("guestNote").textContent = "🔒 Your order and \"Deliver to\" are encrypted so that only the shop can read them. The encrypted text is stored on the blockchain with the payment and can never be deleted, so write only what the shop needs. The payment itself (amount, wallet addresses) is public." +
      (g.menu.some((it) => C.imgUrl(g.shop, it)) ? " The pictures on this menu are loaded from a server the shop chose; that server can see your IP address and when you opened the menu." : "");
    if (pay) {
      $("payCode").textContent = pay.code;
      $("payTotal").textContent = C.fmtPrice(pay.cents) + " USDC";
      $("payLines").innerHTML = pay.lines.map((l) => "<li>" + l.qty + " × " + C.esc(l.name) + "</li>").join("");
      $("payGas").textContent = C.fmtPrice(pay.cents) + " USDC + gas about " + sol(W.feeFor(W.UNITS_PAY)) + " SOL, both from your passkey wallet on " + C.NETS[g.shop.net].label + ".";
      $("payWallet").hidden = pay.found;
    }
  }
  function renderDestLeft() {
    const used = C.byteLen($("guestDest").value.trim());
    $("guestDestLeft").textContent = used > C.DEST_MAX ? "Too long by " + (used - C.DEST_MAX) + " bytes. Please shorten it." : (C.DEST_MAX - used) + " bytes left";
    $("guestDestLeft").className = used > C.DEST_MAX ? "error" : "note";
  }
  function setPayStatus(text, ok) {
    $("payStatus").textContent = text;
    $("payStatus").className = "status" + (ok ? " ok" : "");
  }

  const UNSURE_PAY = "The payment for this order was sent but is not confirmed yet. Wait a minute, then press \"Pay with passkey wallet\" again: it first checks the payment already sent, and pays again only if that one can no longer go through.";
  // "Pay": fixes the order (code, items, total) and shows it for one last look. Nothing is sent yet.
  // fromBill = the cart came filled in from the shop's bill QR code (the guest did not pick the items)
  function startPay(fromBill) {
    const g = state.guest;
    $("orderErr").textContent = "";
    if (!g) return;
    // A payment to this shop may still be on its way: settle that one before a new order is made (never pay twice by going back and forth)
    if (paySent && !paySent.found && paySent.shop.wallet === g.shop.wallet && paySent.shop.net === g.shop.net) {
      pay = paySent;
      setPayStatus(UNSURE_PAY, false);
      renderGuest();
      return;
    }
    const lines = C.cartLines(cart, g.menu);
    if (!lines.length) return;
    if (C.byteLen($("guestDest").value.trim()) > C.DEST_MAX) { $("orderErr").textContent = "\"Deliver to\" is too long. Please shorten it."; return; }
    const code = C.newOrderCode(rand);
    const plain = C.encodeMemo({ dest: C.destText(dest), code, lines });
    // The sealed memo is the plain text plus 60 bytes, written in base64 (4 characters for every 3 bytes)
    if (4 + Math.ceil(((60 + C.byteLen(plain)) * 4) / 3) > C.MEMO_MAX) { $("orderErr").textContent = "The order is too long for one payment. Shorten \"Deliver to\" or split the order in two."; return; }
    pay = { code, cents: C.linesTotal(lines), lines, plain, ref: C.newReference(rand), found: false, shop: g.shop, sent: null };
    setPayStatus((fromBill === true ? "The shop prepared this bill. " : "") + "Check the order, then press \"Pay with passkey wallet\".", false);
    renderGuest();
  }

  async function payWithWallet() {
    const g = state.guest;
    if (!pay || !g || pay.found || walletBusy) return;
    const mine = pay;
    walletBusy = true;
    $("payWallet").disabled = true;
    const paid = (sig) => {
      if (paySent === mine) paySent = null;
      if (wallet) wallet.info = null;
      mine.found = true;
      addReceipt(mine, mine.shop, sig);   // the payment happened, even if this screen was left meanwhile
      if (pay === mine) {
        cart = {};
        setPayStatus("✅ Paid. Show this screen to the staff.", true);
        $("payWallet").hidden = true;
      }
    };
    try {
      if (mine.sent) {   // pressed again after a payment nobody saw confirmed: look for that one first
        setPayStatus("Checking the payment already sent…", false);
        if (await settle(mine.sent)) { paid(mine.sent.sig); return; }
        mine.sent = null;
        if (paySent === mine) paySent = null;
      }
      const net = g.shop.net;
      const mint = C.mintOf(g.shop);
      if (!subtle) throw new Error("This browser cannot encrypt the order. Update the browser or use another device.");
      if (!okMainnet(net)) return;
      if (!wallet) { setPayStatus("Waiting for the passkey…", false); await openWallet(false); }
      setPayStatus("Sending the payment…", false);
      const myAta = await W.ataOf(subtle, wallet.address, mint);
      const shopAta = await W.ataOf(subtle, g.shop.wallet, mint);
      const acc = await rpc(net, C.rpcBody("getAccountInfo", [shopAta, { encoding: "base64", commitment: "confirmed" }]));
      if (!acc || !acc.value) throw new Error("The shop's wallet cannot receive USDC yet. Ask the shop to create its USDC account (Wallet tab).");
      // The order is sealed between the guest's wallet key and the shop's wallet key, and rides in the memo of the payment.
      // The shop's reference lets the shop find the payment; the order's own reference is there for anyone who wants to look this one up.
      const memo = await W.sealOrder(subtle, rand, wallet.key, C.b58dec(g.shop.wallet), mine.plain);
      if (C.byteLen(memo) > C.MEMO_MAX) throw new Error("The order is too long for one payment.");
      const sig = await sendTx(net, [W.ixMemo(memo), W.ixTransferChecked(myAta, mint, shopAta, wallet.address, BigInt(mine.cents) * 10000n, C.TOKENS[C.TOKEN].decimals, [g.shop.ref, mine.ref])]);
      paid(sig);
    } catch (e) {
      if (e && e.unsure) { mine.sent = e.unsure; paySent = mine; }
      if (mine.sent) {   // never call it "not sent" while it may still go through
        if (pay === mine) setPayStatus(UNSURE_PAY, false);
        return;
      }
      const text = e && e.message === "bad key" ? "This shop's address cannot receive sealed orders. Ask the shop for a new menu QR code." : errText(e);
      if (pay === mine) setPayStatus("Payment not sent: " + text + " Check your USDC and gas in the Wallet tab.", false);
    } finally {
      walletBusy = false;
      $("payWallet").disabled = false;
    }
  }

  // ---- guest: the camera (Issue #167). One button reads whatever the shop shows: a menu, a bill, or a reviews code ----
  // Reading is done by the browser's own BarcodeDetector, on this device. Browsers without it (iPhone Safari, Firefox) are told to use
  // the phone's camera app instead: every code is a link to this page, so that works everywhere.
  const NO_SCAN = "This browser cannot read QR codes inside the app. Use your phone's camera app instead: point it at the code and it opens this page. Or paste the link below.";
  function scanSay(text) { $("scanMsg").textContent = text; }
  function stopTracks(stream) {
    for (const t of stream && typeof stream.getTracks === "function" ? stream.getTracks() : []) { try { t.stop(); } catch (e) { /* already stopped */ } }
  }
  function stopScan() {
    if (!scan) return;
    clearTimeout(scan.timer);
    stopTracks(scan.stream);
    try { $("scanVideo").pause(); $("scanVideo").srcObject = null; } catch (e) { /* nothing to release */ }
    scan = null;
    $("scanCam").hidden = true;
    $("scanGo").hidden = false;
  }
  async function startScan() {
    $("orderErr").textContent = "";
    if (scan || pay) return;   // already open, or an order is waiting to be paid (finish it or go back to the menu first)
    const md = navigator.mediaDevices;
    if (typeof window.BarcodeDetector !== "function" || !md || typeof md.getUserMedia !== "function") { scanSay(NO_SCAN); return; }
    const mine = { stream: null, timer: 0 };
    scan = mine;
    scanSay("Opening the camera…");
    try {
      let formats = null;
      try { formats = await window.BarcodeDetector.getSupportedFormats(); } catch (e) { formats = null; }
      if (Array.isArray(formats) && formats.indexOf("qr_code") < 0) throw new Error("no-qr");
      const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
      const stream = await md.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      if (scan !== mine) { stopTracks(stream); return; }   // closed while the permission prompt was open
      mine.stream = stream;
      const video = $("scanVideo");
      video.srcObject = stream;
      $("scanCam").hidden = false;
      $("scanGo").hidden = true;
      await video.play();
      if (scan !== mine) return;
      scanSay("Point the camera at the shop's QR code.");
      const tick = async () => {
        if (scan !== mine) return;
        let text = "";
        try { const found = await detector.detect(video); text = (found && found[0] && found[0].rawValue) || ""; } catch (e) { text = ""; }
        if (scan !== mine) return;
        if (text && openScanned(text)) return;   // a code of this app: the camera is closed and the code is opened
        mine.timer = setTimeout(tick, 250);
      };
      tick();
    } catch (e) {
      if (scan !== mine) return;   // the guest closed the camera meanwhile
      stopScan();
      scanSay(e && e.message === "no-qr" ? NO_SCAN
        : e && (e.name === "NotAllowedError" || e.name === "SecurityError") ? "The camera was not allowed. Allow it in the browser's settings, or use your phone's camera app: the code opens this page."
        : "Could not open the camera (" + ((e && e.message) || String(e)) + "). You can use your phone's camera app instead: the code opens this page.");
    }
  }
  // Opens what was scanned, pasted, or came in the page's address. false = not a code of this app
  function openScanned(text) {
    const s = C.readScan(text);
    if (!s) { scanSay("That is not a Memo Order code. Scan the code the shop shows."); return false; }
    stopScan();
    scanSay("");
    if (s.kind === "menu") loadMenu(s.hash);
    else openReviews(s.wallet, s.net);
    return true;
  }

  // ---- guest: notes of the payments made on this device (order code, amount, shop, time; no items and no delivery text) ----
  function addReceipt(p, shop, tx) {
    const r = C.normReceipt({ code: p.code, cents: p.cents, net: shop.net, shop: shop.name, time: Math.floor(Date.now() / 1000), tx, to: shop.wallet });
    if (!r) return;
    state.receipts = [r].concat(state.receipts).slice(0, 50);
    save();
    renderReceipts();
  }
  function renderReceipts() {
    fillRevPay();
    $("receiptBox").hidden = !state.receipts.length;
    $("receiptList").innerHTML = state.receipts.map((r) => "<li><b>" + C.esc(r.code) + "</b> · " + C.fmtPrice(r.cents) + " USDC · " + C.esc(r.shop) + " · " + C.esc(C.fmtTime(r.time)) +
      " · " + C.esc(C.NETS[r.net].short) + (r.tx ? ' · <span class="code">' + short(r.tx) + "</span>" : "") + "</li>").join("");
  }

  // ---- shop: incoming orders ----
  function isShopWallet() { return !!wallet && wallet.address === state.shop.wallet; }
  function orderHtml(o) {
    const done = state.served.indexOf(o.sig) >= 0;
    const checked = state.checked.indexOf(o.sig) >= 0;
    const refunded = state.refunded.indexOf(o.sig) >= 0;
    const label = refunded ? "Refunded" : o.status === "paid" ? "Paid" : o.status === "mismatch" ? (checked ? "Amount checked" : "Check amount") : "No order details";
    const lines = o.lines.length ? "<ul>" + o.lines.map((l) => "<li>" + l.qty + " × " + C.esc(l.name) + "</li>").join("") + "</ul>" : "";
    const sub = ["Paid " + C.fmtPrice(o.paid) + " USDC"];
    if (o.status !== "unreadable") sub.push("menu total " + C.fmtPrice(o.expected));
    if (o.time) sub.push(C.fmtTime(o.time));
    sub.push("tx " + short(o.sig));
    const sig = C.esc(o.sig);
    return '<div class="order s-' + o.status + (done ? " done" : "") + (checked || refunded ? " settled" : "") + '"><div class="top"><span class="table">' + (o.dest ? C.esc(o.dest) : o.status === "unreadable" ? "?" : "No delivery place") +
      '</span><span class="code">' + C.esc(o.code) + '</span><span class="state">' + label + "</span></div>" + lines +
      '<div class="sub">' + sub.join(" · ") + '</div><div class="row">' +
      '<label class="inline check"><input type="checkbox" data-done="' + sig + '"' + (done ? " checked" : "") + "> Done (served or shipped)</label>" +
      (o.status === "mismatch" && !refunded ? '<label class="inline check"><input type="checkbox" data-checked="' + sig + '"' + (checked ? " checked" : "") + "> I checked the amount</label>" : "") +
      (o.from && o.paid > 0 && !refunded ? '<button type="button" class="small danger" data-refund="' + sig + '">Refund</button>' : "") +
      (o.from ? '<button type="button" class="small" data-msg="' + sig + '">Message</button>' : "") +
      "</div></div>";
  }
  function renderOrders() {
    const ready = C.shopReady(state.shop);
    $("ordersRefresh").disabled = !ready || busy;
    $("ordersOlder").hidden = !ready;
    $("ordersOlder").disabled = busy;
    if (!ready) $("ordersMsg").textContent = "Set up the shop first (Shop tab): name and passkey wallet.";
    $("orderList").innerHTML = orders.map(orderHtml).join("") || (ready ? '<p class="note">No orders shown. Press Refresh to read them from the chain.</p>' : "");
  }

  // The payments that carry the shop's reference, 25 at a time. older = the 25 before the oldest one read so far ("Look further back"),
  // so a flood of unrelated payments cannot push real orders out of reach.
  async function readOrders(shop, older) {
    const key = shop.net + ":" + shop.ref;
    if (!solScan || solScan.key !== key) solScan = { key, oldest: "", seen: new Set() };
    const at = solScan;   // "Clear the list" or closing the wallet may replace it while we read
    const before = older && at.oldest ? at.oldest : "";
    const sigs = C.parseSigs(await rpc(shop.net, C.sigsBody(shop.ref, 25, before)));
    // More than 25 new payments since the last read: this page does not reach what was read before, so "Look further back" goes on from here
    const gap = !before && !sigs.some((s) => at.seen.has(s.sig));
    const known = new Set(orders.map((o) => o.sig));
    const fresh = [];
    for (const s of sigs) {
      if (s.failed || known.has(s.sig)) continue;
      await sleep(300);   // stay well under the public endpoint's rate limit
      const tx = C.parseTx(await rpc(shop.net, C.txBody(s.sig)), shop.wallet, C.mintOf(shop));
      if (solScan !== at || !wallet) return null;
      if (!tx || tx.failed || tx.received <= 0) continue;   // not a payment of this token to this shop
      const plain = C.isSealed(tx.memo) ? await W.openOrder(subtle, wallet.key, tx.memo) : null;
      fresh.push(C.makeOrder(s.sig, tx, plain, shop, state.menu));
    }
    // Move the lower edge only after every transaction of this page was read (an error above leaves it where it was)
    if (solScan !== at) return null;   // the list was cleared meanwhile: drop what was read
    if (sigs.length && (before || !at.oldest || gap)) at.oldest = sigs[sigs.length - 1].sig;
    for (const s of sigs) at.seen.add(s.sig);
    return fresh;
  }

  async function refreshOrders(older) {
    const shop = state.shop;
    if (busy || !C.shopReady(shop)) return;
    busy = true;
    $("ordersErr").textContent = "";
    $("ordersMsg").textContent = "Reading the chain…";
    $("ordersRefresh").disabled = true;
    try {
      // Orders are sealed for the shop's wallet, so that wallet must be open on this page to read them
      if (!wallet) { $("ordersMsg").textContent = "Waiting for the passkey…"; await openWallet(false); }
      if (!isShopWallet()) throw new Error("the open wallet is not this shop's wallet. Close it in the Wallet tab and open the shop's wallet");
      await loadKeptOrders();   // orders kept on this device (if the shop turned that on) come back first
      $("ordersMsg").textContent = "Reading the chain…";
      const fresh = await readOrders(shop, older === true);
      if (!fresh || shop.ref !== state.shop.ref || shop.net !== state.shop.net) { $("ordersMsg").textContent = ""; return; }   // the list was cleared or the shop was changed while we were reading
      orders = C.mergeOrders(orders, fresh);
      await keepOrders();
      $("ordersMsg").textContent = (fresh.length ? fresh.length + " new. " : "No new orders. ") + "Checked at " + C.fmtTime(Date.now() / 1000) + ". Older payments need \"Look further back\".";
    } catch (e) {
      $("ordersMsg").textContent = "";
      $("ordersErr").textContent = "Could not read the orders (" + errText(e) + "). The public endpoint limits requests; wait a little and try again.";
    } finally {
      busy = false;
      if (tab === "orders") renderOrders();
    }
  }
  function setAuto() {
    clearInterval(autoTimer);
    autoTimer = 0;
    // only while the shop's wallet is open (no passkey prompt from a timer)
    if (tab === "orders" && $("ordersAuto").checked) autoTimer = setInterval(() => { if (document.visibilityState === "visible" && wallet) refreshOrders(false); }, 20000);
  }

  // ---- keeping opened orders on the device (only when the shop turns it on) ----
  // The list is saved as one encrypted box. Its key comes from the shop wallet's secret, so the saved box is unreadable until
  // the shop's passkey opens the wallet again (other pages, or someone with the device but not the passkey, see only noise).
  function ordersOwner() { return state.shop.net + ":" + state.shop.wallet; }
  async function boxKey(usage) {
    const digest = await subtle.digest("SHA-256", new Uint8Array(C.utf8("memo-order kept orders v1").concat(wallet.key.prefix)));
    return subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [usage]);
  }
  async function keepOrders() {
    if (!state.keepOrders || !isShopWallet()) return;
    try {
      const iv = rand(12);
      const plain = new Uint8Array(C.utf8(JSON.stringify(orders.map(C.normOrder).filter(Boolean))));
      const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, await boxKey("encrypt"), plain));
      state.ordersBox = C.b64uEnc(Array.from(iv).concat(Array.from(ct)));
      state.ordersKey = ordersOwner();
      save();
    } catch (e) { /* keeping is a convenience: the orders can always be read from the chain again */ }
  }
  async function loadKeptOrders() {
    if (!state.keepOrders || !isShopWallet() || !state.ordersBox || state.ordersKey !== ordersOwner() || orders.length) return;
    try {
      const raw = C.b64uDec(state.ordersBox);
      const plain = await subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(raw.slice(0, 12)) }, await boxKey("decrypt"), new Uint8Array(raw.slice(12)));
      const list = JSON.parse(C.fromUtf8(new Uint8Array(plain)));
      orders = C.mergeOrders([], (Array.isArray(list) ? list : []).map(C.normOrder).filter(Boolean));
    } catch (e) { /* another wallet's box, or a damaged one: ignore it */ }
  }
  function forgetOrders() {
    orders = [];
    solScan = null;
    state.ordersBox = "";
    state.ordersKey = "";
  }

  // ---- refund: the shop sends the paid amount back to the wallet that paid ----
  async function refundOrder(sig) {
    const o = orders.find((x) => x.sig === sig);
    const shop = state.shop;
    if (!o || !o.from || !(o.paid > 0) || state.refunded.indexOf(sig) >= 0 || busy || walletBusy) return;
    if (!isShopWallet()) { $("ordersErr").textContent = "Open the shop's wallet first (press Refresh)."; return; }
    if (!okMainnet(shop.net)) return;
    if (!refundSent[sig] && !window.confirm("Send " + C.fmtPrice(o.paid) + " USDC back to\n" + o.from + "\non " + C.NETS[shop.net].label + (o.code ? " for order " + o.code : "") + "? This cannot be undone.")) return;
    busy = true;
    $("ordersErr").textContent = "";
    $("ordersMsg").textContent = refundSent[sig] ? "Checking the refund already sent…" : "Sending the refund…";
    renderOrders();
    const done = () => {
      delete refundSent[sig];
      state.refunded = [sig].concat(state.refunded.filter((x) => x !== sig)).slice(0, C.ORDERS_KEEP);
      save();
      if (wallet) wallet.info = null;
      $("ordersMsg").textContent = "Refund sent.";
    };
    try {
      if (refundSent[sig]) {   // pressed again after a refund nobody saw confirmed: this press only looks for that one
        if (await settle(refundSent[sig])) { done(); return; }
        delete refundSent[sig];
        $("ordersMsg").textContent = "The earlier refund did not go through. Press the refund button again to send it.";
        return;
      }
      const mint = C.mintOf(shop);
      const mine = await W.ataOf(subtle, wallet.address, mint);
      const theirs = await W.ataOf(subtle, o.from, mint);
      await sendTx(shop.net, [W.ixCreateAta(wallet.address, theirs, o.from, mint),
        W.ixTransferChecked(mine, mint, theirs, wallet.address, BigInt(o.paid) * 10000n, C.TOKENS[C.TOKEN].decimals, []), W.ixMemo("Refund" + (o.code ? " " + o.code : ""))]);
      done();
    } catch (e) {
      if (e && e.unsure) refundSent[sig] = e.unsure;
      $("ordersMsg").textContent = "";
      $("ordersErr").textContent = refundSent[sig]
        ? "The refund was sent but is not confirmed yet. Wait a minute, then press the refund button again: it checks the refund already sent and does not send a second one."
        : "Refund not sent: " + errText(e);
    } finally {
      busy = false;
      renderOrders();
    }
  }

  // ---- shop: menu editor ----
  function renderMenu() {
    $("menuList").innerHTML = state.menu.map((it) => itemHtml(it, state.shop,
      '<div class="acts"><button type="button" class="small" data-edit="' + it.id + '">Edit</button><button type="button" class="small danger" data-del="' + it.id + '">Delete</button></div>')).join("") ||
      '<li class="note">No items yet. Add the first one above.</li>';
    $("itemSave").textContent = editId ? "Save item" : "Add item";
    $("itemCancel").hidden = !editId;
    // The bill the staff are entering (Issue #167): the same items with an amount each
    $("billItems").innerHTML = state.menu.map((it) => {
      const n = bill[it.id] || 0;
      return '<li class="item"><div class="info"><div class="name">' + C.esc(it.name) + '</div><div class="price">' + C.fmtPrice(it.price) + ' USDC</div></div>' +
        '<div class="qty"><button type="button" data-dec="' + it.id + '" aria-label="Remove one ' + C.esc(it.name) + '"' + (n ? "" : " disabled") + ">−</button><b>" + n +
        '</b><button type="button" data-inc="' + it.id + '" aria-label="Add one ' + C.esc(it.name) + '">＋</button></div></li>';
    }).join("");
    const lines = C.cartLines(bill, state.menu);
    $("billTotal").textContent = C.fmtPrice(C.linesTotal(lines)) + " USDC";
    $("billShow").disabled = !lines.length;
  }
  function clearItemForm() {
    editId = 0;
    for (const id of ["itemName", "itemPrice", "itemDesc", "itemImg"]) $(id).value = "";
    $("menuErr").textContent = "";
  }
  function hideMenuQr() {
    $("menuQr").innerHTML = "";
    $("qrLink").hidden = true;
    $("qrMsg").textContent = "";
  }
  function saveItem() {
    $("menuErr").textContent = "";
    const imgRaw = $("itemImg").value.trim();
    if (imgRaw && !C.imgRef(imgRaw)) { $("menuErr").textContent = "The picture must be a full address starting with https://, or a file name inside your picture folder (letters, digits, . _ - ~ % and /)."; return; }
    if (imgRaw && !/^https:\/\//i.test(imgRaw) && !state.shop.imgBase) { $("menuErr").textContent = "To use a file name, first set the picture folder address in the Shop tab. Or paste the picture's full https:// address here."; return; }
    const it = C.normItem({ id: editId || C.nextItemId(state.menu), name: $("itemName").value, price: C.parsePrice($("itemPrice").value), desc: $("itemDesc").value, img: imgRaw });
    if (!it) { $("menuErr").textContent = "Enter a name and a price like 4.50 (up to two decimals)."; return; }
    if (!editId && state.menu.length >= C.MENU_MAX) { $("menuErr").textContent = "The menu holds up to " + C.MENU_MAX + " items."; return; }
    const i = state.menu.findIndex((x) => x.id === it.id);
    if (i >= 0) state.menu[i] = it; else state.menu.push(it);
    if (!save()) { $("menuErr").textContent = "This browser's storage is full."; return; }
    clearItemForm();
    hideMenuQr();
    renderMenu();
  }

  async function deflate(bytes) {
    const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    return Array.from(new Uint8Array(await new Response(stream).arrayBuffer()));
  }
  async function inflate(bytes) {
    const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return Array.from(new Uint8Array(await new Response(stream).arrayBuffer()));
  }

  // The link is drawn as a QR code under the buttons of the Menu tab (one place for the menu, bill and reviews codes)
  function drawQr(link, level, text) {
    $("menuQr").innerHTML = QR.svg(QR.encode(link, level));
    $("qrLink").value = link;
    $("qrLink").hidden = false;
    $("qrMsg").textContent = text + (location.protocol === "file:" ? " This page is opened from a file, so the code only works on this device." : "");
    if (typeof $("menuQr").scrollIntoView === "function") $("menuQr").scrollIntoView({ block: "nearest" });
  }
  function showReviewQr() {
    hideMenuQr();
    if (!C.shopReady(state.shop)) { $("qrMsg").textContent = "Set up the shop first (Shop tab): name and passkey wallet."; return; }
    drawQr(C.reviewLink(location.href, state.shop.wallet, state.shop.net), "M", "Reviews code for " + state.shop.name + ".");
  }

  // withBill = true: the bill code (the menu code with the staff's order filled in)
  async function showMenuQr(withBill) {
    const lines = withBill === true ? C.cartLines(bill, state.menu) : [];
    hideMenuQr();
    if (withBill === true && !lines.length) { $("qrMsg").textContent = "Set the amount of at least one item first."; return; }
    if (!C.shopReady(state.shop)) { $("qrMsg").textContent = "Set up the shop first (Shop tab): name and passkey wallet."; return; }
    if (C.byteLen($("qrDest").value.trim()) > C.DEST_MAX) { $("qrMsg").textContent = "\"Deliver to\" is too long (" + C.DEST_MAX + " bytes at most)."; return; }
    if (!state.menu.length) { $("qrMsg").textContent = "Add at least one item first."; return; }
    const raw = C.utf8(C.packShop(state.shop, state.menu));
    let payload = C.b64uEnc(raw);
    let zipped = false;
    if (typeof CompressionStream === "function") {
      try {
        const z = await deflate(raw);
        if (z.length < raw.length) { payload = C.b64uEnc(z); zipped = true; }
      } catch (e) { /* keep the plain payload */ }
    }
    const link = C.shopLink(location.href, payload, zipped, $("qrDest").value, lines);
    const size = C.byteLen(link);
    if (size > C.LINK_MAX) {
      $("qrMsg").textContent = "The menu is too large for one QR code (" + size + " of " + C.LINK_MAX + " bytes). Shorten descriptions, or remove items or pictures.";
      return;
    }
    const t = C.destText($("qrDest").value);
    drawQr(link, "L", (lines.length ? "Bill for " + C.fmtPrice(C.linesTotal(lines)) + " USDC. " : "") +
      (t ? "Code that delivers to \"" + t + "\". " : "Code without a delivery place (the guest types it). ") + size + " bytes.");
  }

  // The page was opened (or its address changed) with a code's link in it: a menu, a bill or a reviews link. false = no such link
  function importFromHash() {
    if (!C.readScan(location.hash)) return false;
    const hash = location.hash;
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* keep the hash */ }
    return openScanned(hash);
  }

  // Loads the menu from a menu link (#m=… or #z=…) that was scanned or opened, and switches to the guest side.
  // A bill link (&c=…) also fills the cart and goes straight to the last look before paying.
  async function loadMenu(hash) {
    const h = C.parseHash(hash);
    if (!h) return;
    state.role = "guest";
    let got = null;
    try {
      let bytes = C.b64uDec(h.payload);
      if (bytes && h.zipped) {
        if (typeof DecompressionStream !== "function") throw new Error("This browser is too old to read the menu code. Please update it.");
        bytes = await inflate(bytes);
      }
      if (bytes && bytes.length <= 200000) got = C.unpackShop(C.fromUtf8(bytes));
    } catch (e) { got = null; $("orderErr").textContent = errText(e); }
    if (!got) {
      if (!$("orderErr").textContent) $("orderErr").textContent = "This menu code could not be read. Ask the shop for a new one.";
      save();
      show("order");
      return;
    }
    state.guest = { shop: got.shop, menu: got.menu, dest: h.dest };
    // The Wallet tab follows the shop's network, so the deposit address the guest sees is the one this shop is paid from
    if (state.walletNet !== got.shop.net) { state.walletNet = got.shop.net; if (wallet) wallet.info = null; }
    dest = h.dest;
    cart = {};
    pay = null;
    $("revShop").value = got.shop.wallet;
    $("revList").innerHTML = "";
    $("revSum").textContent = "";
    $("orderErr").textContent = "";
    save();
    show("order");
    // A bill: the shop's staff entered the order. Every item must be on the menu the same code carries, or nothing is filled in
    const ids = Object.keys(h.cart).map((k) => parseInt(k, 10));
    if (!ids.length) return;
    if (ids.some((id) => !got.menu.some((it) => it.id === id))) { $("orderErr").textContent = "This bill names an item that is not on its menu. Ask the shop for a new code."; return; }
    for (const id of ids) cart[id] = h.cart[id];
    startPay(true);
  }

  // Opens the Reviews tab for a shop (from a reviews code, or a bare wallet address) and reads its reviews.
  // net = the network the code names ("" = keep the one chosen in the Wallet tab)
  function openReviews(address, net) {
    state.role = "guest";
    if (C.NETS[net] && state.walletNet !== net) { state.walletNet = net; if (wallet) wallet.info = null; }
    save();
    $("revShop").value = address;
    $("revList").innerHTML = "";
    $("revSum").textContent = "";
    show("reviews");
    revRun("Reading reviews…", readReviews);
  }

  // ---- shop: settings ----
  function renderShop() {
    const s = state.shop;
    $("shopName").value = s.name;
    $("shopWallet").value = s.wallet;
    $("shopNet").innerHTML = Object.keys(C.NETS).map((n) => '<option value="' + n + '">' + C.esc(C.NETS[n].label) + "</option>").join("");
    $("shopNet").value = s.net;
    $("shopRef").value = s.ref || "(made when you save)";
    $("shopImgBase").value = s.imgBase;
    $("shopKeep").checked = state.keepOrders;
  }
  function saveShop() {
    $("shopErr").textContent = "";
    $("shopMsg").textContent = "";
    const name = C.clean($("shopName").value, 40);
    const addr = $("shopWallet").value.trim();
    const net = $("shopNet").value;
    if (!name) { $("shopErr").textContent = "Enter the shop name."; return; }
    // The receiving address is always the shop's passkey wallet: orders are sealed for that wallet's key, so no other wallet could read them
    if (!C.NETS[net] || !C.isAddress(addr) || !W.isOnCurve(C.b58dec(addr))) { $("shopErr").textContent = "Press \"Use my passkey wallet\" first: the shop receives payments and reads orders with its passkey wallet."; return; }
    const changed = state.shop.net !== net || state.shop.wallet !== addr;
    const folder = $("shopImgBase").value.trim();
    if (folder && !C.imgBase(folder)) { $("shopErr").textContent = "The picture folder must be an address starting with https:// (for example https://example.com/menu/), without ? or #."; return; }
    state.shop = C.normShop({ name, wallet: addr, ref: state.shop.ref || C.newReference(rand), net, imgBase: folder });
    if (changed) forgetOrders();   // the old list belonged to another wallet or network
    if (state.walletNet !== net) { state.walletNet = net; if (wallet) wallet.info = null; }   // the Wallet tab follows the shop's network
    save();
    hideMenuQr();
    renderShop();
    $("shopMsg").textContent = "Saved. Show a new menu QR code (Menu tab): codes made before this change still point to the old settings.";
  }

  // ---- passkey wallet (guest and shop). The key exists only in `wallet`, in memory ----
  const PRF_SALT = new TextEncoder().encode("memo-order wallet v1");

  // Asks the passkey for its secret 32 bytes (WebAuthn PRF). create = make a new passkey (a new wallet)
  async function prfSeed(create) {
    const ext = { prf: { eval: { first: PRF_SALT } } };
    let allow;
    if (create) {
      const cred = await navigator.credentials.create({ publicKey: {
        challenge: rand(32), rp: { name: "Memo Order" },
        user: { id: rand(16), name: "Memo Order wallet " + C.fmtTime(Date.now() / 1000), displayName: "Memo Order wallet" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        authenticatorSelection: { residentKey: "required", userVerification: "required" }, extensions: ext } });
      const made = cred.getClientExtensionResults().prf;
      if (!made || made.enabled === false) throw new Error("This passkey cannot make a wallet key (the PRF extension is not supported on this device or passkey manager).");
      if (made.results && made.results.first) return new Uint8Array(made.results.first);
      allow = [{ type: "public-key", id: cred.rawId }];   // some devices only give the secret on sign-in, so ask this passkey once more
    }
    const pk = { challenge: rand(32), userVerification: "required", extensions: ext };
    if (allow) pk.allowCredentials = allow;
    const got = await navigator.credentials.get({ publicKey: pk });
    const res = got.getClientExtensionResults().prf;
    if (!res || !res.results || !res.results.first) throw new Error("This passkey cannot make a wallet key (the PRF extension is not supported on this device or passkey manager).");
    return new Uint8Array(res.results.first);
  }

  async function openWallet(create) {
    if (!window.PublicKeyCredential || !navigator.credentials || !subtle) throw new Error("This browser has no passkeys.");
    const seed = await prfSeed(create);
    if (seed.length !== 32) throw new Error("Unexpected passkey answer.");
    const key = await W.keyFromSeed(subtle, seed);
    seed.fill(0);
    // Self-check before any address is shown: sign and verify with our own code, then with the browser's Ed25519 when it has one
    const probe = rand(32);
    const sig = await W.sign(subtle, key, probe);
    if (!(await W.verify(subtle, key.pub, probe, sig))) throw new Error("Wallet self-check failed. The wallet was not opened.");
    let other = null;
    try { other = await subtle.importKey("raw", new Uint8Array(key.pub), { name: "Ed25519" }, false, ["verify"]); } catch (e) { other = null; }
    if (other && !(await subtle.verify({ name: "Ed25519" }, other, new Uint8Array(sig), probe))) throw new Error("Wallet self-check failed (second check). The wallet was not opened.");
    wallet = { key, address: C.b58enc(key.pub), checked: !!other, info: null };
  }
  function closeWallet() {
    wallet = null;
    orders = [];      // opened orders and messages leave the screen together with the key that opened them
    solScan = null;
    msgs = [];
  }

  async function loadWalletInfo() {
    const net = state.walletNet;
    const mint = C.TOKENS[C.TOKEN].mint[net];
    const mine = wallet;
    const bal = await rpc(net, C.rpcBody("getBalance", [mine.address, { commitment: "confirmed" }]));
    const ata = await W.ataOf(subtle, mine.address, mint);
    const toks = await rpc(net, C.rpcBody("getTokenAccountsByOwner", [mine.address, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]));
    const hit = (toks && Array.isArray(toks.value) ? toks.value : []).find((t) => t && t.pubkey === ata);
    let usdc = 0;
    try { usdc = Number(hit.account.data.parsed.info.tokenAmount.amount) || 0; } catch (e) { usdc = 0; }
    mine.info = { net, lamports: Number(bal && bal.value) || 0, usdc, hasAta: !!hit, ata };
  }

  function renderWallet() {
    $("verNow").textContent = C.shortVersion(C.APP_VERSION);
    $("walletClosed").hidden = !!wallet;
    $("walletBox").hidden = !wallet;
    if (!wallet) return;
    if (!$("walletNet").options.length) $("walletNet").innerHTML = Object.keys(C.NETS).map((n) => '<option value="' + n + '">' + C.esc(C.NETS[n].label) + "</option>").join("");
    $("walletNet").value = state.walletNet;
    $("walletAddr").value = wallet.address;
    $("walletQr").innerHTML = QR.svg(QR.encode(wallet.address, "M"));
    const i = wallet.info && wallet.info.net === state.walletNet ? wallet.info : null;
    const fee = W.feeFor(W.UNITS_PAY);
    $("walletUsdc").textContent = i ? usdcText(i.usdc) + " USDC" : "– USDC";
    $("walletGas").textContent = i
      ? "Gas: " + sol(i.lamports) + " SOL (about " + Math.floor(i.lamports / fee).toLocaleString("en-US") + " payments at " + sol(fee) + " SOL each)" +
        (i.hasAta ? "" : ". No USDC account yet: it is made when someone sends you USDC, or with the button below (about " + sol(W.ATA_RENT_LAMPORTS) + " SOL, returned on Withdraw all).")
      : "Gas: – SOL";
    $("walletAta").hidden = !i || i.hasAta;
    for (const id of ["walletRefresh", "walletAta", "walletOut", "walletLock", "msgRead", "msgSend"]) $(id).disabled = walletBusy;
    renderMsgs();
  }

  // Sends the instructions as one transaction signed by the wallet, and waits until the chain confirms it.
  // units = the compute-unit limit stated in the transaction; with the fixed price per unit it makes the fee exact (W.feeFor(units))
  async function sendTx(net, ixs, units) {
    const bh = await rpc(net, C.rpcBody("getLatestBlockhash", [{ commitment: "confirmed" }]));
    const b64 = await W.buildTx(subtle, wallet.key, W.ixBudget(units || W.UNITS_PAY).concat(ixs), bh.value.blockhash);
    // The transaction's id is its first signature (bytes 1-64), so it is known before anything is sent, even if the answer is lost
    const sig = C.b58enc(Array.from(atob(b64), (c) => c.charCodeAt(0)).slice(1, 65));
    try {
      await rpc(net, C.rpcBody("sendTransaction", [b64, { encoding: "base64", preflightCommitment: "confirmed" }]));
    } catch (e) {
      if (e && e.refused) throw e;   // not sent. Without an answer it may have gone out: look for it below
    }
    for (let i = 0; i < 30; i++) {
      await sleep(1500);
      const st = await rpc(net, C.rpcBody("getSignatureStatuses", [[sig]])).catch(() => null);
      const s = st && Array.isArray(st.value) ? st.value[0] : null;
      if (s && s.err) throw new Error("The transaction failed on the chain.");
      if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return sig;
    }
    throw unsureError({ sig, net, last: Number(bh.value.lastValidBlockHeight) || 0 });
  }
  // A transaction that was sent but not seen confirmed. e.unsure lets the caller look it up later instead of sending the money twice
  function unsureError(unsure) {
    return Object.assign(new Error("Sent, but not confirmed yet. Wait a minute and press Refresh before trying again."), { unsure });
  }
  // Looks up such a transaction: true = it is on the chain, false = it failed or can no longer get in (safe to send a new one).
  // Still open: throws unsureError again. The height is read before the status, with a margin for endpoints that lag behind each other.
  async function settle(u) {
    const height = Number(await rpc(u.net, C.rpcBody("getBlockHeight", [{ commitment: "confirmed" }]))) || 0;
    const st = await rpc(u.net, C.rpcBody("getSignatureStatuses", [[u.sig], { searchTransactionHistory: true }]));
    if (!st || !Array.isArray(st.value)) throw unsureError(u);
    const s = st.value[0];
    if (s && s.err) return false;
    if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return true;
    if (!s && u.last && height > u.last + 60) return false;
    throw unsureError(u);
  }

  // Runs one wallet action: one at a time, with a progress line and an error line
  async function walletRun(text, fn) {
    if (walletBusy) return;
    walletBusy = true;
    $("walletErr").textContent = "";
    $("walletMsg").textContent = text;
    renderWallet();
    try {
      const done = await fn();
      $("walletMsg").textContent = done || "";
    } catch (e) {
      $("walletMsg").textContent = "";
      $("walletErr").textContent = errText(e);
    } finally {
      walletBusy = false;
      renderWallet();
    }
  }

  async function withdrawAll() {
    const to = $("walletTo").value.trim();
    const net = state.walletNet;
    const mint = C.TOKENS[C.TOKEN].mint[net];
    const toBytes = C.b58dec(to);
    if (/\s/.test(to) || !toBytes || toBytes.length !== 32) throw new Error("That is not a Solana address.");
    if (!W.isOnCurve(toBytes)) throw new Error("That address is not a wallet address (it looks like a token account or a program). Enter the wallet's own address.");
    if (to === wallet.address) throw new Error("That is this wallet's own address.");
    if (!okMainnet(net)) return "";
    await loadWalletInfo();
    const i = wallet.info;
    if (!window.confirm("Send everything (" + usdcText(i.usdc) + " USDC and the remaining SOL) to\n" + to + "\non " + C.NETS[net].label + "? This cannot be undone.")) return "";
    if (i.hasAta) {
      const ixs = [];
      if (i.usdc > 0) {
        const toAta = await W.ataOf(subtle, to, mint);
        ixs.push(W.ixCreateAta(wallet.address, toAta, to, mint), W.ixTransferChecked(i.ata, mint, toAta, wallet.address, BigInt(i.usdc), C.TOKENS[C.TOKEN].decimals, []));
      }
      ixs.push(W.ixClose(i.ata, wallet.address, wallet.address));
      $("walletMsg").textContent = "Sending USDC…";
      await sendTx(net, ixs);
    }
    const bal = await rpc(net, C.rpcBody("getBalance", [wallet.address, { commitment: "confirmed" }]));
    const sweepFee = W.feeFor(W.UNITS_SWEEP);   // exact, because the transaction states its unit limit
    const rest = (Number(bal && bal.value) || 0) - sweepFee;
    // A wallet that holds no SOL at all cannot receive less than the network's minimum balance (about 0.00089 SOL): the transfer would
    // be refused. In that case the rest stays here, and we say so instead of failing after the USDC has already gone.
    const MIN_NEW_ACCOUNT = 890880;
    if (rest > 0 && rest < MIN_NEW_ACCOUNT) {
      const theirs = await rpc(net, C.rpcBody("getBalance", [to, { commitment: "confirmed" }])).catch(() => null);
      if (!(Number(theirs && theirs.value) > 0)) {
        await loadWalletInfo();
        return "USDC withdrawn. " + sol(rest + sweepFee) + " SOL stays here: the receiving wallet is new, and a new wallet cannot receive less than " + sol(MIN_NEW_ACCOUNT) + " SOL.";
      }
    }
    if (rest > 0) {
      $("walletMsg").textContent = "Sending the remaining SOL…";
      await sendTx(net, [W.ixSolTransfer(wallet.address, to, rest)], W.UNITS_SWEEP);
    }
    await loadWalletInfo();
    return "Withdrawn. This wallet is now empty.";
  }

  // ---- messages and reviews. Both are tiny transactions: 0 SOL to an address, plus a memo ----
  // The latest 25 message / review transactions that touch an address
  async function readNotes(net, address) {
    const sigs = C.parseSigs(await rpc(net, C.sigsBody(address, 25)));
    const out = [];
    for (const s of sigs) {
      if (s.failed) continue;
      await sleep(300);
      const n = C.parseNote(await rpc(net, C.txBody(s.sig)));
      if (n && !n.failed) out.push(Object.assign(n, { sig: s.sig, time: n.time || s.time }));
    }
    return out;
  }

  async function readMessages() {
    const me = wallet.address;
    const list = [];
    for (const n of await readNotes(state.walletNet, me)) {
      if (!C.isSealed(n.memo) || n.source === n.destination) continue;
      const mine = n.source === me;
      let plain = null;
      if (n.destination === me) plain = await W.openOrder(subtle, wallet.key, n.memo);
      else if (mine) plain = await W.openSent(subtle, wallet.key, C.b58dec(n.destination), n.memo);
      const m = plain ? C.decodeMsg(plain) : null;
      if (m) list.push({ sig: n.sig, time: n.time, peer: mine ? n.destination : n.source, mine, code: m.code, text: m.text });
    }
    msgs = list;
    return list.length ? list.length + " message(s) among your latest 25 transactions." : "No messages among your latest 25 transactions.";
  }
  function renderMsgs() {
    $("msgList").innerHTML = msgs.map((m) => "<li><b>" + (m.mine ? "You → " : "From ") + short(m.peer) + "</b>" + (m.code ? " · order " + C.esc(m.code) : "") +
      " · " + C.esc(C.fmtTime(m.time)) + "<br>" + C.esc(m.text) + (m.mine ? "" : ' <button type="button" class="small" data-reply="' + C.esc(m.sig) + '">Reply</button>') + "</li>").join("");
  }
  async function sendMessage() {
    const net = state.walletNet;
    const to = $("msgTo").value.trim();
    const text = C.noteText($("msgText").value);
    const toBytes = C.b58dec(to);
    if (!C.isAddress(to) || !W.isOnCurve(toBytes)) throw new Error("\"To\" is not a Solana wallet address.");
    if (to === wallet.address) throw new Error("That is your own address.");
    if (!text) throw new Error("Write a message first.");
    if (C.byteLen($("msgText").value.trim()) > C.NOTE_MAX) throw new Error("The message is too long (" + C.NOTE_MAX + " bytes at most).");
    if (!okMainnet(net)) return "";
    const memo = await W.sealOrder(subtle, rand, wallet.key, toBytes, C.encodeMsg($("msgCode").value.trim().toUpperCase(), text));
    await sendTx(net, [W.ixSolTransfer(wallet.address, to, 0), W.ixMemo(memo)]);
    $("msgText").value = "";
    wallet.info = null;
    return "Message sent. Only you and that wallet can read it.";
  }
  // Opens the Wallet tab with the message form filled in
  function startMessage(to, code) {
    show("wallet");
    $("msgFold").open = true;
    $("msgTo").value = to || "";
    $("msgCode").value = code || "";
    $("walletMsg").textContent = wallet ? "" : "Open your wallet first, then write the message below.";
    if (wallet) $("msgText").focus();
  }

  // Reviews: public text, sent to the shop's review address. Shown only when the review names a payment that the reviewer's own
  // wallet really made to that shop (one review per payment; the newest wins).
  function fillRevPay() {
    const shop = $("revShop").value.trim();
    const mine = state.receipts.filter((r) => r.tx && r.to === shop && r.net === state.walletNet);
    $("revPay").innerHTML = mine.map((r) => '<option value="' + C.esc(r.tx) + '">' + C.esc(r.code) + " · " + C.fmtPrice(r.cents) + " USDC · " + C.esc(C.fmtTime(r.time)) + "</option>").join("") ||
      '<option value="">No payment to this shop from this device</option>';
  }
  // The Reviews tab: which shop it is about (the one whose code was scanned), and the guest's own payments to it
  function renderReviews() {
    const shop = $("revShop").value.trim();
    const g = state.guest;
    $("revWho").textContent = !shop ? "No shop yet. Scan a shop's QR code: its menu, a bill, or its reviews code."
      : (g && g.shop.wallet === shop ? g.shop.name + " · " : "Shop ") + shop.slice(0, 4) + "…" + shop.slice(-4) + " · " + C.NETS[state.walletNet].short;
    $("revRead").disabled = !shop;
    fillRevPay();
  }
  async function revRun(text, fn) {
    if (revBusy) return;
    revBusy = true;
    $("revErr").textContent = "";
    $("revMsg").textContent = text;
    try { $("revMsg").textContent = (await fn()) || ""; } catch (e) { $("revMsg").textContent = ""; $("revErr").textContent = errText(e); } finally { revBusy = false; }
  }
  function revShopAddr() {
    const shop = $("revShop").value.trim();
    if (!C.isAddress(shop) || !W.isOnCurve(C.b58dec(shop))) throw new Error("That is not a Solana wallet address.");
    return shop;
  }
  async function readReviews() {
    const net = state.walletNet;
    const shop = revShopAddr();
    const mint = C.TOKENS[C.TOKEN].mint[net];
    const ref = await W.reviewRef(subtle, shop);
    const seen = new Set();
    const list = [];
    for (const n of await readNotes(net, ref)) {
      const r = n.destination === ref ? C.decodeReview(n.memo) : null;
      if (!r || seen.has(r.pay)) continue;
      seen.add(r.pay);
      await sleep(300);
      const paid = C.parseTx(await rpc(net, C.txBody(r.pay)).catch(() => null), shop, mint);
      if (paid && !paid.failed && paid.received > 0 && paid.from === n.source) list.push({ stars: r.stars, text: r.text, by: n.source, time: n.time });
    }
    // Another shop was scanned (or the network changed) while we were reading: read that one instead of showing these under its name
    if (state.walletNet !== net || $("revShop").value.trim() !== shop) return $("revShop").value.trim() ? readReviews() : "";
    $("revList").innerHTML = list.map((r) => "<li><b>" + "★".repeat(r.stars) + "☆".repeat(5 - r.stars) + "</b> " + C.esc(r.text) + '<br><span class="note">' + C.esc(C.fmtTime(r.time)) + " · " + short(r.by) + "</span></li>").join("");
    $("revSum").textContent = list.length ? (list.reduce((s, r) => s + r.stars, 0) / list.length).toFixed(1) + " of 5 stars, from " + list.length + " review(s) by paying guests (the latest 25 are read)." : "No reviews from paying guests yet.";
    return "";
  }
  async function writeReview() {
    const net = state.walletNet;
    const shop = revShopAddr();
    const payId = $("revPay").value;
    const text = C.noteText($("revText").value);
    if (!C.isTxId(payId)) throw new Error("You can review a shop only after paying it from this device's passkey wallet.");
    if (!text) throw new Error("Write a few words first.");
    if (C.byteLen($("revText").value.trim()) > C.NOTE_MAX) throw new Error("The review is too long (" + C.NOTE_MAX + " bytes at most).");
    if (!wallet) { $("revMsg").textContent = "Waiting for the passkey…"; await openWallet(false); }
    const paid = C.parseTx(await rpc(net, C.txBody(payId)), shop, C.TOKENS[C.TOKEN].mint[net]);
    if (!paid || paid.failed || !(paid.received > 0) || paid.from !== wallet.address) throw new Error("That payment was not made from the wallet that is open now, so the review would not be shown.");
    if (!okMainnet(net)) return "";
    if (!window.confirm("Publish this review? It will be public forever, with your wallet address, and can never be deleted or edited.")) return "";
    $("revMsg").textContent = "Publishing…";
    await sendTx(net, [W.ixSolTransfer(wallet.address, await W.reviewRef(subtle, shop), 0), W.ixMemo(C.encodeReview({ stars: parseInt($("revStars").value, 10), text, pay: payId }))]);
    $("revText").value = "";
    if (wallet) wallet.info = null;   // it may have been closed while we waited
    return "Review published. Press \"Read reviews\" to see it.";
  }

  // ---- self-check: runs the app's own math against published examples, on this device, with nothing sent anywhere ----
  async function selfTest() {
    const out = $("selfOut");
    const hex = (s) => s.match(/../g).map((h) => parseInt(h, 16));
    const toHex = (b) => Array.from(b).map((x) => ("0" + x.toString(16)).slice(-2)).join("");
    const rows = [];
    const check = async (name, fn) => {
      try { rows.push((await fn()) ? "✅ " + name : "❌ " + name + " (wrong result)"); } catch (e) { rows.push("❌ " + name + " (" + errText(e) + ")"); }
      out.textContent = rows.join("\n");
    };
    $("selfTest").disabled = true;
    out.textContent = "Running…";
    const seed1 = hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
    const seed2 = hex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb");
    await check("Wallet key (Ed25519, RFC 8032 example 1)", async () => toHex((await W.keyFromSeed(subtle, seed1)).pub) === "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
    await check("Signature (RFC 8032 example 2)", async () => {
      const k = await W.keyFromSeed(subtle, seed2);
      const s = await W.sign(subtle, k, [0x72]);
      return toHex(s) === "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00" && (await W.verify(subtle, k.pub, [0x72], s));
    });
    await check("Signature agrees with this browser's own Ed25519 (counted as passed if the browser has none)", async () => {
      const k = await W.keyFromSeed(subtle, seed1);
      const m = rand(32);
      const s = await W.sign(subtle, k, m);
      let other;
      try { other = await subtle.importKey("raw", new Uint8Array(k.pub), { name: "Ed25519" }, false, ["verify"]); } catch (e) { return true; }
      return subtle.verify({ name: "Ed25519" }, other, new Uint8Array(s), m);
    });
    await check("USDC account address is not a wallet address", async () => !W.isOnCurve(C.b58dec(await W.ataOf(subtle, C.b58enc((await W.keyFromSeed(subtle, seed1)).pub), C.TOKENS.USDC.mint.devnet))));
    await check("Sealed order opens with the shop key, and with the sender's key, and with no other", async () => {
      const shop = await W.keyFromSeed(subtle, seed1);
      const guest = await W.keyFromSeed(subtle, seed2);
      const other = await W.keyFromSeed(subtle, rand(32));
      const text = "mo1;o=TEST;i=1*2;d=Table 1";
      const sealed = await W.sealOrder(subtle, rand, guest, shop.pub, text);
      return (await W.openOrder(subtle, shop, sealed)) === text && (await W.openSent(subtle, guest, shop.pub, sealed)) === text && (await W.openOrder(subtle, other, sealed)) === null;
    });
    await check("Order, message and review texts survive a round trip", async () => C.decodeMemo(C.encodeMemo({ dest: "Table 1", code: "TEST", lines: [{ id: 1, qty: 2 }] })).dest === "Table 1" &&
      C.decodeMsg(C.encodeMsg("TEST", "Hello")).text === "Hello" && C.decodeReview(C.encodeReview({ stars: 4, text: "Good", pay: "5".repeat(88) })).stars === 4);
    await check("QR code generator (sizes match the specification)", async () => QR.dataCodewords(1, "L") === 19 && QR.dataCodewords(10, "M") === 216 && QR.dataCodewords(40, "L") === 2956 && QR.encode("HELLO", "M").size === 21);
    await check("Passkeys are available in this browser", async () => !!(window.PublicKeyCredential && navigator.credentials));
    out.textContent = rows.join("\n") + "\n\n" + (rows.some((r) => r[0] === "❌") ? "Something failed. Do not use real money on this device; report the ❌ lines." : "All checks passed on this device. (This checks the math, not the network: still try the test network first.)");
    $("selfTest").disabled = false;
  }

  // ---- update check and service worker (same shape as the other standalone pages of this project) ----
  const PAGE_FILES = ["./", "index.html", "qr.js", "core.js", "wallet.js", "app.js", "style.css", "manifest.webmanifest", "icon.svg", "icon-maskable.svg"];
  async function checkVersion() {
    const msg = $("verMsg");
    if (location.protocol === "file:") { msg.textContent = "Opened from a file, so there is nothing to check."; return; }
    $("checkVer").disabled = true;
    msg.textContent = "Checking…";
    try {
      const res = await fetch("sw.js?fresh=" + Date.now(), { cache: "no-store", credentials: "omit" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const latest = C.parseSwVersion(await res.text());
      if (!latest) throw new Error("version not found");
      if (latest === C.APP_VERSION) { msg.textContent = "Up to date (" + C.shortVersion(latest) + ")."; return; }
      // Right after a release the site can still return the previous files: never "update" to an older version (#196)
      if (C.isOlder(latest, C.APP_VERSION)) {
        msg.textContent = "You are running " + C.shortVersion(C.APP_VERSION) + ". The site returned the older " + C.shortVersion(latest) + ", so nothing was updated. Please check again in about 10 minutes.";
        return;
      }
      msg.textContent = C.shortVersion(latest) + " is available. Updating…";
      await Promise.all(PAGE_FILES.map((u) => fetch(u, { cache: "reload", credentials: "omit" }).catch(() => null)));
      const reg = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistration().catch(() => null) : null;
      if (reg) await new Promise((resolve) => { navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }); setTimeout(resolve, 5000); reg.update().catch(resolve); });
      location.reload();
    } catch (e) {
      msg.textContent = "Could not check (" + errText(e) + ").";
    } finally {
      $("checkVer").disabled = false;
    }
  }
  function registerSw() {
    if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
    navigator.serviceWorker.register("sw.js").then((reg) => {
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
    }).catch(() => {});
  }

  // ---- events ----
  $("shopMode").addEventListener("click", () => setRole("shop"));
  $("roleSwitch").addEventListener("click", () => setRole("guest"));
  for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => show(b.dataset.tab));

  $("guestItems").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || !state.guest) return;
    const id = parseInt(b.dataset.inc || b.dataset.dec, 10);
    if (!state.guest.menu.some((x) => x.id === id)) return;
    cart[id] = Math.max(0, Math.min(C.QTY_MAX, (cart[id] || 0) + (b.dataset.inc ? 1 : -1)));
    renderGuest();
  });
  $("guestDest").addEventListener("input", () => {
    dest = $("guestDest").value;   // kept in memory only; cleaned and cut to size when the order is made
    renderDestLeft();
  });
  $("payGo").addEventListener("click", () => startPay(false));
  $("payWallet").addEventListener("click", payWithWallet);
  $("payNew").addEventListener("click", () => {
    if (walletBusy) return;
    pay = null;
    renderGuest();
  });
  $("guestMsg").addEventListener("click", () => {
    const g = state.guest;
    if (!g) return;
    const last = state.receipts.find((r) => r.to === g.shop.wallet);
    startMessage(g.shop.wallet, last ? last.code : "");
  });
  $("guestForget").addEventListener("click", () => {
    if (!window.confirm("Remove this shop's menu from this device?")) return;
    state.guest = null;
    cart = {};
    dest = "";
    pay = null;
    save();
    renderGuest();
  });
  $("receiptClear").addEventListener("click", () => {
    if (!window.confirm("Remove the list of your payments from this device? The payments themselves stay on the blockchain.")) return;
    state.receipts = [];
    save();
    renderReceipts();
  });
  $("scanGo").addEventListener("click", startScan);
  $("scanStop").addEventListener("click", () => { stopScan(); scanSay(""); });
  $("scanOpen").addEventListener("click", () => { if (openScanned($("scanText").value)) $("scanText").value = ""; });
  $("revScan").addEventListener("click", () => { show("order"); startScan(); });
  $("revShop").addEventListener("input", renderReviews);
  $("revRead").addEventListener("click", () => revRun("Reading reviews…", readReviews));
  $("revSend").addEventListener("click", () => revRun("Checking your payment…", writeReview));

  $("ordersRefresh").addEventListener("click", () => refreshOrders(false));
  $("ordersOlder").addEventListener("click", () => refreshOrders(true));
  $("ordersAuto").addEventListener("change", () => { setAuto(); if ($("ordersAuto").checked) refreshOrders(false); });
  $("orderList").addEventListener("change", (e) => {
    // Two kinds of mark per order, each saved as a list of transaction ids: "done" and "I checked the amount"
    const d = (e.target && e.target.dataset) || {};
    const list = d.done ? "served" : d.checked ? "checked" : "";
    const sig = d.done || d.checked || "";
    if (!list || !orders.some((x) => x.sig === sig)) return;
    state[list] = state[list].filter((x) => x !== sig);
    if (e.target.checked) state[list].unshift(sig);
    state[list] = state[list].slice(0, C.ORDERS_KEEP);
    save();
    renderOrders();
  });
  $("orderList").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b && b.dataset.refund) refundOrder(b.dataset.refund);
    const o = b && b.dataset.msg ? orders.find((x) => x.sig === b.dataset.msg) : null;
    if (o) startMessage(o.from, o.code);
  });
  $("ordersClear").addEventListener("click", () => {
    forgetOrders();   // off the screen, and out of the kept box if the shop keeps orders. They come back on the next Refresh
    save();
    $("ordersMsg").textContent = "List cleared.";
    renderOrders();
  });

  $("itemSave").addEventListener("click", saveItem);
  $("itemCancel").addEventListener("click", () => { clearItemForm(); renderMenu(); });
  $("menuList").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const id = parseInt(b.dataset.edit || b.dataset.del, 10);
    const it = state.menu.find((x) => x.id === id);
    if (!it) return;
    if (b.dataset.del) {
      if (!window.confirm('Delete "' + it.name + '"?')) return;
      state.menu = state.menu.filter((x) => x.id !== id);
      save();
      if (editId === id) clearItemForm();
      hideMenuQr();
    } else {
      editId = id;
      $("itemName").value = it.name;
      $("itemPrice").value = C.amountStr(it.price);
      $("itemDesc").value = it.desc;
      $("itemImg").value = it.img;
      $("itemName").focus();
    }
    renderMenu();
  });
  $("qrShow").addEventListener("click", () => showMenuQr(false));
  $("billShow").addEventListener("click", () => showMenuQr(true));
  $("revQrShow").addEventListener("click", showReviewQr);
  $("billItems").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const id = parseInt(b.dataset.inc || b.dataset.dec, 10);
    if (!state.menu.some((x) => x.id === id)) return;
    bill[id] = Math.max(0, Math.min(C.QTY_MAX, (bill[id] || 0) + (b.dataset.inc ? 1 : -1)));
    hideMenuQr();   // a code on the screen would show the bill as it was
    renderMenu();
  });
  $("billClear").addEventListener("click", () => { bill = {}; hideMenuQr(); renderMenu(); });

  $("shopSave").addEventListener("click", saveShop);
  $("shopUseWallet").addEventListener("click", async () => {
    $("shopErr").textContent = "";
    try {
      if (!wallet) await openWallet(false);
      $("shopWallet").value = wallet.address;
      $("shopMsg").textContent = "Passkey wallet address filled in. Press Save. Make sure the wallet has a USDC account (Wallet tab). Orders can only be read with this passkey.";
    } catch (e) { $("shopErr").textContent = errText(e); }
  });
  $("shopRefNew").addEventListener("click", () => {
    if (!window.confirm("Make a new shop reference? Menu QR codes made so far will stop reaching this order list.")) return;
    state.shop.ref = C.newReference(rand);
    forgetOrders();
    save();
    hideMenuQr();
    renderShop();
  });
  $("shopKeep").addEventListener("change", () => {
    state.keepOrders = $("shopKeep").checked;
    if (!state.keepOrders) { state.ordersBox = ""; state.ordersKey = ""; }
    save();
    if (state.keepOrders) keepOrders();
  });

  $("walletCreate").addEventListener("click", () => walletRun("Waiting for the passkey…", async () => {
    await openWallet(true);
    await loadWalletInfo();
    return "Wallet created." + (wallet.checked ? "" : " (This browser has no built-in Ed25519, so the key was checked by this app's own code only. Start with a very small amount.)");
  }));
  $("walletOpen").addEventListener("click", () => walletRun("Waiting for the passkey…", async () => {
    await openWallet(false);
    await loadWalletInfo();
    return wallet.checked ? "" : "This browser has no built-in Ed25519, so the key was checked by this app's own code only. Start with a very small amount.";
  }));
  $("walletRefresh").addEventListener("click", () => walletRun("Reading the chain…", async () => { await loadWalletInfo(); return "Updated at " + C.fmtTime(Date.now() / 1000) + "."; }));
  $("walletLock").addEventListener("click", () => {
    if (walletBusy || busy) return;
    closeWallet();
    $("walletMsg").textContent = "Wallet closed on this page. The money stays in the wallet; open it again with the same passkey.";
    renderWallet();
  });
  $("walletNet").addEventListener("change", () => {
    const net = $("walletNet").value;
    if (!C.NETS[net] || !okMainnet(net)) { $("walletNet").value = state.walletNet; return; }
    state.walletNet = net;
    save();
    renderReviews();
    if (wallet) wallet.info = null;
    walletRun("Reading the chain…", async () => { await loadWalletInfo(); return ""; });
  });
  $("walletAta").addEventListener("click", () => walletRun("Creating the USDC account…", async () => {
    const net = state.walletNet;
    const mint = C.TOKENS[C.TOKEN].mint[net];
    if (!okMainnet(net)) return "";
    await sendTx(net, [W.ixCreateAta(wallet.address, await W.ataOf(subtle, wallet.address, mint), wallet.address, mint)]);
    await loadWalletInfo();
    return "USDC account created. This wallet can receive USDC now.";
  }));
  $("walletOut").addEventListener("click", () => walletRun("Preparing…", withdrawAll));
  $("msgRead").addEventListener("click", () => walletRun("Reading your messages…", readMessages));
  $("msgSend").addEventListener("click", () => walletRun("Sending the message…", sendMessage));
  $("msgList").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    const m = b && b.dataset.reply ? msgs.find((x) => x.sig === b.dataset.reply) : null;
    if (!m) return;
    $("msgTo").value = m.peer;
    $("msgCode").value = m.code;
    $("msgText").focus();
  });
  $("selfTest").addEventListener("click", selfTest);
  $("checkVer").addEventListener("click", checkVersion);
  $("resetAll").addEventListener("click", () => {
    if (!window.confirm("Erase the shop settings, menus and notes from this device? The passkey wallet is not touched: its money and its orders stay reachable with the passkey.")) return;
    try { window.localStorage.removeItem(C.SAVE_KEY); } catch (e) { /* nothing to erase */ }
    location.reload();
  });
  window.addEventListener("hashchange", importFromHash);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState !== "visible") stopScan(); });   // no camera in the background

  // ---- start: nothing is sent until the user presses a button that says so. One exception since v11: opening or scanning a shop's
  // reviews code reads that shop's reviews from the chain right away (that is what the code is for) ----
  registerSw();
  if (!importFromHash()) show(TABS[side()][0]);
})();
