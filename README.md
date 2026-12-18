# Memo Order

A small web app for a shop and its guests. Guests look at the menu, order, and pay with digital dollars (USDC). The order travels **together with the payment**, so the shop needs no server and no cash register system.

> **Status: experimental.** This app is new and has **not yet been tested on real devices**. Please try it only on the test network first (see "Try it safely"). Do not put in money you cannot afford to lose.

---

## The idea in one minute

Imagine paying at a food stand by handing over an envelope.

- Inside the envelope is the **money**.
- Also inside is a **note**: "2 coffees and 1 cake, table 12".
- The envelope is **locked**. Only the shop has the key that opens the note.

Memo Order does the same thing on a *blockchain*. A blockchain is like a public notebook on the internet that thousands of computers keep together. Everyone can see that a payment happened, and nobody can erase it or change it. Memo Order writes the payment into that notebook and attaches the locked note to it. The shop then reads the notebook, finds the payments addressed to it, and unlocks the notes.

That is why there is no server: the blockchain is the mailman.

## Words you will see

| Word | What it means here |
| --- | --- |
| **Blockchain** | A public notebook kept by many computers at once. Things written in it stay there forever. This app uses the one called **Solana**. |
| **USDC** | A digital coin that is meant to always be worth one US dollar. This is the only money the app uses for paying. |
| **Wallet** | The place your digital money lives. A wallet has a public **address** (like an account number you can share) and a secret **key** (like the PIN; never share it). |
| **Passkey** | The fingerprint, face or screen-lock sign-in your phone already has. In this app your passkey *is* the key to your wallet. There is no password and no recovery phrase to write down. |
| **Gas** | A tiny fee the blockchain charges for each payment. You pay it in a second coin called **SOL**. It is far less than one cent. |
| **QR code** | The square barcode you scan with your phone camera. |
| **Encrypted** | Locked with math, so only the person with the right key can read it. |
| **Test network** | A practice copy of the blockchain where the coins are free and worth nothing (**Solana Devnet**). Perfect for trying things out. |

## How it works, step by step

The app always opens on the **guest side**: guests see only what they need. A shop presses **I run a shop (shop mode)** at the bottom of the **Wallet** tab once; the app then opens on the shop side, and the small bar at the top has **Back to guest mode**. (Scanning a shop's QR code always opens the guest side.) Longer parts of the guest screens (messages, writing a review, the self-check) are folded: tap their title to open them.

**The shop (once):**

1. Makes a wallet with a passkey (**Wallet** tab) and presses "Create USDC account".
2. Types in the shop name and presses "Use my passkey wallet" (**Shop** tab).
3. Adds the menu: name, price, a short description, and a picture if it wants (**Menu** tab).
4. Shows the **menu QR code**. It can print one per table ("Table 12"), or one general code for delivery and online orders.
5. If the staff take the order themselves (at a counter, for example): sets the amounts under **Bill QR code** (Menu tab) and shows that code to the guest instead.

**The guest (each visit):**

The guest side has only a few things: **Scan a QR code**, **Deposit**, **Withdraw everything**, **messages**, and **reviews** (read and write). Everything a guest gets from a shop comes through the camera.

1. Presses **Scan a QR code** (Order tab) and points the camera at the shop's code. The phone's own camera app works too: the code opens the app. One button reads all three kinds of code:
   - a **menu code**: the menu opens, and the guest picks items;
   - a **bill code**: the staff already entered the order, so the guest sees the order and the total and only has to confirm;
   - a **reviews code**: the shop's reviews open.
2. Makes a wallet with a passkey and puts some USDC in it, plus a few cents' worth of SOL for gas (**Wallet** tab, "Deposit").
3. With a menu code: picks items and presses **Pay**. For delivery or online orders, types where to deliver. (With a bill code this step is skipped.)
4. Checks the order, presses **Pay with passkey wallet**, and confirms with fingerprint or face.

**Back at the shop:**

1. Presses **Refresh** on the **Orders** tab.
2. The app reads the blockchain, finds the payments sent to this shop, unlocks the notes, and shows: what was ordered, where to deliver it, and whether the amount paid matches the menu price.

**When you are done:** press **Withdraw everything** in the Wallet tab to send all your money to another wallet or an exchange. This app is meant for short-term use, not for storing money.

## Three kinds of QR code, and why they are links

Every code the shop shows is a **link to this app** with a little data after the `#` sign. Nothing after `#` is sent to any server.

| Code | What is inside | What the guest does |
| --- | --- | --- |
| **Menu code** | The whole menu, the shop's wallet address, and (if set) "Deliver to" | Picks items, then pays |
| **Bill code** | The same as the menu code, plus the order the staff entered | Checks the order, then pays |
| **Reviews code** | Only the shop's wallet address and the network | Reads the reviews |

- **Why a link, and not just data?** Because a link also works with the phone's ordinary camera app, on every phone. Scanning inside the app needs a browser feature (`BarcodeDetector`) that Android Chrome has and iPhone Safari does not have yet. On an iPhone, use the camera app; the result is the same.
- **Why is the menu inside the code, and not on a website?** Then the shop needs no server at all, and the menu cannot be swapped by someone else later. The price is the size limit (about 20 to 30 items).
- **Why does a bill carry the whole menu?** So that one kind of link does everything, and the payment is sent in exactly the same way as a self-order. The guest can still press "Back to the menu" and change the order before paying; the shop's Orders tab always shows what was really ordered and paid.
- **The camera** is on only while "Scan a QR code" is open. Its picture is read on your device and is never saved or sent.

## What other people can and cannot see

- **Public:** that a payment happened, how much, and between which two wallet addresses. This is how blockchains work.
- **Locked:** what you ordered and your "Deliver to" text. Only the shop's wallet (and your own) can unlock them.
- **Important:** the locked text stays on the blockchain **forever** and cannot be deleted, even though only the shop can read it. So write only what the shop really needs, especially for home delivery.

## Pictures on the menu

A QR code is too small to hold photos, so the QR code carries only the **web address** of each picture, and the guest's phone loads the picture from there.

- Put your pictures on any web server that serves them over `https`: your own website, an image hosting service, or a storage blockchain such as Arweave.
- In the **Shop** tab you can set a **picture folder**, for example `https://example.com/menu/`. Then each menu item only needs the file name, such as `coffee.jpg`. Short names leave more room in the QR code.
- An item can also hold a full address like `https://other.example/cake.png`.
- For pictures on Arweave, set the picture folder to `https://arweave.net/` and use each picture's ID as the file name.
- On a normal server you can change or delete a picture later. On Arweave you cannot.
- The server you choose can see the IP address of each guest who opens your menu, and when.
- A menu works fine without pictures too.

## Handy extras

- **Self-check** (Wallet tab): one button that tests the app's own math on your device: keys, signatures, locking and QR codes. Run it once on every device before real money. Nothing is sent anywhere.
- **Look further back** (Orders tab): one press of Refresh reads the latest 25 payments; this reads the 25 before those.
- **Bill QR code** (Menu tab): the staff enter the order, the guest scans and confirms. Good for a counter or a food stand.
- **Reviews QR code** (Menu tab): a small code that opens the shop's reviews.
- **Refund** (Orders tab): sends the paid amount back from the shop's wallet to the wallet that paid.
- **"I checked the amount"**: when the amount does not match the menu, the shop can tick this after looking into it.
- **Your payments on this device** (Order tab): a short note for the guest: order code, amount, shop and time. Not what was ordered, and not the address. Reviews are written from this list (Reviews tab).
- **Keep opened orders** (Shop tab, off by default): saves the opened orders on the shop's device inside a locked box that only the shop's passkey can open.

## Messages and reviews

**Messages** are private notes between a guest and a shop, for example "Your order is ready" or "Please ring the bell".

- A shop presses **Message** on an order. A guest presses **Message the shop** on the Order tab. Both read and write in the **Wallet** tab.
- Each message is locked so that only the two wallets can read it.
- A message is a tiny transaction, so it costs a little gas, and the locked text stays on the blockchain forever.
- The other side sees your wallet address.

**Reviews** are public: one to five stars and a short text about a shop.

- Scan the shop's **reviews code** (or its menu code) and open the **Reviews** tab. The reviews code opens them right away. No wallet is needed to read. Without a camera, the shop's wallet address can be pasted instead.
- Only reviews from wallets that **really paid that shop** are shown. One review counts per payment.
- **A review is public forever.** It shows your wallet address. Nobody can delete or edit it: not you, not the shop, not us. Never write names, addresses or anything private.
- The app cannot judge whether a review is fair or true. It only checks that the writer paid.

## Try it safely

1. Start on the **test network**: "Solana Devnet (test tokens)". New shops and wallets start there by default.
2. Run the **self-check** (Wallet tab). Every line should show a green tick.
3. Get free test coins from a public "faucet" website (search for "Solana devnet faucet", and Circle's faucet for test USDC).
4. Go through the whole loop once: make a menu, scan it, pay, see the order arrive, refund, withdraw.
5. Only then think about the real network, and start with a very small amount.

## Things that can go wrong (please read)

- **Deleting your passkey deletes your access.** There is no "forgot password" button and nobody who can restore it. Withdraw first.
- **Payments cannot be undone.** If you send money to the wrong address, it is gone.
- **Send only USDC and SOL, and only on Solana.** Anything else sent to this wallet is stuck: the app cannot move it out.
- **Passkeys do not work everywhere.** The app needs a passkey feature called "PRF". Recent iPhones and Android phones have it; some computers and password managers do not. If yours does not, the app tells you and no wallet is made.
- **The public connection points are rate-limited.** If you press Refresh too often you may be told to wait.
- **This is not a certified cash register.** Rules about accepting digital money, taxes, and handling customers' addresses differ by country. Shops must check their own.
- **Not tested yet.** The code that makes keys and signs payments was written carefully from public specifications, with self-checks built in, but it has not yet been run against a real blockchain. Treat it as a prototype.

## How it is built, and what that means for you

These are not bugs. They follow from how the app is made: no server, your key is never saved, and the order travels on the blockchain. They will stay this way unless the whole design changes.

**Because it runs on a blockchain**

1. **Payments are public.** Anyone can see that wallet A paid wallet B, and how much. So anyone who knows a shop's address can add up its sales. (What was ordered stays locked.)
2. **Nothing can be erased.** The locked order and delivery text stay on the blockchain forever. If a shop's key ever leaked, its old orders could be read.
3. **Nothing can be undone.** A payment to the wrong address does not come back. A refund is simply a new payment the other way.
4. **It depends on public connection points.** If they are slow or down, you cannot read orders or pay until they are back. They can see your IP address and what you look up.

**Because your passkey is your key**

5. **No passkey, no wallet.** If you delete the passkey, the money in the wallet, and for a shop its orders, cannot be reached again. Nobody can reset it for you.
6. **Some devices cannot make a wallet.** The passkey needs a feature called "PRF". Without it, the app says so and stops.
7. **Everyone uses this app's own wallet.** The key that pays or receives is also the key that locks and unlocks the order, so other wallet apps and exchange addresses cannot be used to pay or to receive. You move money in with "Deposit" and out with "Withdraw everything".

**Because there is no server**

8. **Everyone pays their own gas.** A shop cannot pay the gas for its guests: that would need a helper in the middle to pass signatures around.
9. **The app cannot tell if a QR code is real.** A fake menu code could send your money to someone else, as with any QR payment. Scan codes only where you trust them, and look at the shop name.
10. **Old menu codes do not update.** If a shop changes a price, a guest holding the old menu pays the old price, and the shop sees "Check amount".
11. **The whole menu must fit in one QR code.** That is about 20 to 30 items with short descriptions, fewer with pictures. Photos themselves never fit; only their web addresses do.
12. **Pictures come from the shop's own choice of server.** If that server is down, the pictures are missing (orders and payments still work). That server sees who opens the menu. The app allows pictures from any `https` address, but nothing else from other websites: no scripts, no data.
13. **Reviews cannot be moderated.** There is no one to remove an unfair, rude or false review. The app only hides reviews from wallets that never paid the shop.
14. **Other pages on the same website share the app's storage and passkeys.** That is how browsers work. A shop that handles real money should host the app on a web address of its own.

**Because of the choices made for this app**

15. **USDC on Solana only.** No other coins, no other blockchains, no swapping.
16. **A shop reads 25 payments per press.** Older ones need "Look further back".
17. **Rules and taxes are up to you.** The app does not check the law where you live, and it cannot delete a guest's delivery text if they ask, because of point 2.

## Which rules we borrowed, and which we made up

Good apps reuse rules that others already agreed on (called **standards**), so different apps can understand each other. Where no standard existed, we wrote our own small rule. Here is the honest list.

**Standards we follow as they are**

| What | Standard | Used for |
| --- | --- | --- |
| Writing text next to a payment | **SPL Memo** program (Solana) | Carrying the order, messages and reviews |
| The dollar coin | **USDC** by Circle, an **SPL token** (sent with the token program's `TransferChecked`) | All payments |
| A wallet's USDC account | **Associated Token Account** program | Finding where a wallet keeps its USDC |
| Keys and signatures | **Ed25519** (RFC 8032) | The wallet |
| Stating the fee up front | Solana's **Compute Budget** program | A known, tiny "priority" tip on every transaction |
| Signing in | **WebAuthn** passkeys with the **PRF** extension | Making the wallet key from your passkey |
| Locking text | **AES-256-GCM** and **SHA-256** (built into browsers) | Sealing orders and messages |
| QR codes | **ISO/IEC 18004** | Every QR code the app draws |
| Names of the review fields | **schema.org** `Review` (`reviewRating`, `reviewBody`) | So other software can guess what the fields mean |
| Menu pictures | Ordinary web addresses (**https URLs**) | Loading each picture from the server the shop chose |

**A standard we borrow one idea from**

- **Solana Pay.** Solana Pay is the usual way to ask for a payment with a QR code. We use its idea of a **reference**: a public marker added to a payment so it can be found later. In Solana Pay a reference finds one payment; we give each shop one lasting reference, like a mailbox, so the shop can find all its orders. We do **not** show Solana Pay QR codes any more: other wallet apps could pay, but could not lock the order with the guest's key.

**Standards we use in a way their authors did not plan (our extensions)**

- **A sealed order inside the memo.** The memo is meant for plain text. We put locked text there.
- **One passkey becomes a wallet.** The PRF standard gives a secret; turning that secret into a Solana key is our own recipe.
- **A 0-SOL transfer as an envelope.** Messages and reviews are sent as "zero SOL plus a memo", so the receiver's address appears in the transaction and can be searched.

**Rules that are entirely our own** (no other app understands these yet)

| Starts with | Meaning |
| --- | --- |
| `mo1;` | The order text inside the lock: order code, item numbers and amounts, where to deliver |
| `mo1m;` | The message text inside the lock: order code and the message |
| `mo2;` | A locked text as written on the blockchain (an order or a message) |
| `mor1;` | A public review: stars, text, and which payment it belongs to |
| `#m=` `#z=` `&d=` | The menu link in the shop's QR code (plain or compressed) and the "deliver to" text |
| `&c=` | Added to a menu link to make a bill: the order the staff entered, as item numbers and amounts (`1*2,3*1`) |
| `#r=` `&n=` | The reviews link: the shop's wallet address and the network |

- **How the lock is made.** Both sides mix their own secret key with the other side's public key and get the same shared secret (a "Diffie-Hellman" exchange on the wallet's own curve). That is a well-known idea, but our exact recipe is our own. It has not been reviewed by outside experts.
- **The shop's review address.** We make it from the shop's wallet address, so anyone can work it out.
- **"Paid guests only" reviews.** The rule that a review must point to a real payment by the same wallet is ours.

We looked for ready-made standards for encrypted orders, wallet-to-wallet messages and shop reviews that work **without any server**. We found none that fit, so these parts are our own for now.

## What the app talks to

Nothing but these, and nothing in the background:

- The public connection points of Solana: `api.mainnet-beta.solana.com` and `api.devnet.solana.com`.
- For menu pictures only: the `https` server the shop put its pictures on. The app loads them as plain images and sends nothing else there.
- The website the app itself was loaded from (to fetch its own files and check for updates).

There are no accounts, no tracking, and no ads. The page's security policy blocks every other connection.

## What is saved on your device

Saved in this browser: whether you are a guest or a shop, the shop's settings, the menus, the marks on orders ("Done", "I checked the amount", "Refunded"), the guest's short list of payments, and the chosen network.

**Never saved:** your wallet key (it is rebuilt from the passkey each time and forgotten when you close the page), opened messages, and what a guest types into "Deliver to".

**Saved only if the shop turns it on:** the opened orders, which can contain a guest's address. Normally they live on the screen only and are read from the blockchain again next time. With "Keep opened orders on this device" on, they are saved inside a locked box that only the shop's passkey can open.

## For developers

Plain HTML, CSS and JavaScript. No build step and no outside libraries.

| File | What is in it |
| --- | --- |
| `index.html`, `style.css`, `app.js` | The screens and everything that touches the page, the network and storage |
| `core.js` | The rules: menus, the menu link, the order / message / review texts, prices, reading transactions |
| `wallet.js` | Ed25519 keys and signatures, token account addresses, instructions, transactions, sealing |
| `qr.js` | A QR code generator |
| `sw.js`, `manifest.webmanifest` | Offline start and "Add to Home Screen" |

Run it locally from this folder:

```
python3 -m http.server 8000
```

Then open `http://localhost:8000/`. Passkeys need `localhost` or an `https://` address.

How things ride on the blockchain:

- **An order:** one transaction with a USDC `TransferChecked` (the shop's reference and the order's own reference added as read-only accounts) and a memo holding `mo2;` plus the sealed order.
- **The order text inside the seal:** `mo1;o=<order code>;i=<item id>*<quantity>,…;d=<deliver to>`. Item names are never sent; both sides already have the menu.
- **The seal:** a shared key made from the sender's wallet key and the receiver's wallet key, then AES-256-GCM. Either side can open it.
- **A message:** a transfer of 0 SOL to the receiver's wallet, with a sealed memo.
- **A review:** a transfer of 0 SOL to the shop's review address, with a plain memo `mor1;{…}`.
