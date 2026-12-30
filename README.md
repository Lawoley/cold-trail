# COLD TRAIL

Follow the tracks. Prove it was fair.

A sealed-answer hunt a community can run in one tap. A host seals the
answer on Sui before anyone plays, players lock one guess each with no
wallet and no gas, the contract checks every guess at reveal, and Sui
native randomness draws the winners in the open. The host cannot change
the answer and cannot hand-pick winners. A host with extra Google
accounts could still enter, like any giveaway. Accounts here are
custodial: the worker derives and holds the sponsored key for each
Google account.

Live: https://cold-trail.pages.dev
Package v3 (Sui testnet): `0x24fe236d1a0ed6ca24bdb9e81ef1329d1b627bfe6f21d0601ef53f98971878ed`
Publish tx: `HQ8V7tapzpWa9crCU9Gc4pSy39gYFNQUwgtb2RDJ3n2P`
Sample hunt (labelled sample, real testnet, clean, no test guesses, closes 28 Feb 2027): `0xfa1403e119977219e6038de7b104cb124a9cc77003d3718313469818a6b24331`, create tx `5Nu7iJGFUDHT94aTPpHed3ymLpV9rPzYyfQ4JPKPJ15a`
End-to-end drawn hunt: `0x4b121af9f8048fabb577f8f57acda0f5ec411b1cec749f449170c5d1ea5d8147`, draw tx `2kfTNprGJCLdQ1H3TTsi4PXgnH1WF4P183ixWPJe37yE`

Community entry for CLAY Hackathon III (Free Entry). Not affiliated
with or endorsed by Lofi the Yeti. Original artwork only.

## Why it is fair

1. **Seal.** The host answer is normalised (ASCII lowercase, drop
   non letter/digit/space, collapse whitespace, trim), then committed
   as `sha256("cold-trail:v3" || u64le(len(answer)) || answer || salt)`
   with a random 32-byte salt. Only the commitment goes on-chain,
   emitted in the `HuntCreated` event before the first guess. The
   length prefix and fixed salt size mean bytes cannot be shifted
   between answer and salt to change the answer later. A recovery
   file (answer + salt) can be restored on another device.
2. **Track.** One guess per account, before the on-chain close time,
   enforced by the contract. The host account cannot enter its own
   hunt, but a host with extra Google accounts could still enter,
   like any giveaway. Guesses may be sent raw; the contract
   normalizes them at reveal.
3. **Reveal.** After close, the host publishes answer and salt. The
   contract refuses an unnormalized answer, recomputes the hash and
   refuses the reveal unless it matches the seal, normalizes every
   guess itself, and marks correct solvers. The `Revealed` event
   carries the salt, so anyone can recompute the commitment.
4. **Draw.** Anyone calls the private-entry `draw`, which consumes the
   shared Random object (0x8), shuffles the correct set with a locally
   created generator, and takes the winners. Gas does not depend on
   who wins. A second draw aborts.
5. **Void.** If the host never reveals by the reveal deadline, anyone
   can void the hunt. Voiding after reveal aborts. No winner can be
   picked from a rigged reveal.
6. **Verify.** Events are fetched through the worker (commitment,
   clues, guesses, reveal + salt, draw, void, each with its
   transaction digest), the hash is recomputed in the browser, and
   explorer links allow a fully independent check. Nothing is read
   from local storage.

## Sign-in, honestly

One auth interface (`site/auth.js`). `GOOGLE_CLIENT_ID` is configured
in Pages env (client ID is public; no client secret is used). The
client offers Google Identity Services, the worker verifies the ID
token (RS256 signature against Google JWKS, audience, issuer, expiry)
and derives the sponsored account from the verified Google `sub`.
Every write requires a verified Google token, except guessing on the
labelled sample hunt so judges can play without signing in. That
sample exception uses a per-device account and cannot host, reveal,
draw, or guess on any other hunt. Unauthenticated sample guesses pass
an abuse guard (Turnstile when keys are configured, otherwise a
server-signed proof-of-work challenge), a global daily cap, a per-IP
daily cap, and an on-chain reserve that stops unauthenticated guesses
while 60 slots remain, so a script cannot fill the sample. When the
sample is full, the page says so and offers Google sign-in or hosting. In-app browsers get an
open-in-Safari/Chrome prompt. This is Google Sign-In, **not
zkLogin**, and the worker remains custodial for derived keys.

OAuth consent screen is In production (published 21 Dec 2026, basic
openid/email/profile scopes, no review required). Authorised
JavaScript origin: https://cold-trail.pages.dev. Branding display
verification still needs Search Console ownership of the homepage;
sign-in works without it.

## Honest limitations

- Guesses are public plaintext on-chain, so a copycat could mirror a
  visible guess. Sealed guesses (Sui Seal) are the next step.
- One guess per account, not per person. One Google account is not
  proof of one human, and a host with extra Google accounts could
  enter their own hunt. Accounts are custodial.
- A host who dislikes the correct set can withhold reveal and let the
  hunt void. There is no bond or prize escrow yet.
- Answers are ASCII letters, digits and spaces after normalisation.
- Testnet only. No prize payouts, no NFTs, no token gating.

## Evidence (survives a testnet reset)

If Sui testnet resets, the package and sample IDs die. The transaction record below is the fallback proof.

- Package v3 `0x24fe236d1a0ed6ca24bdb9e81ef1329d1b627bfe6f21d0601ef53f98971878ed`,
  publish tx `HQ8V7tapzpWa9crCU9Gc4pSy39gYFNQUwgtb2RDJ3n2P`
- End-to-end hunt `0x4b121af9f8048fabb577f8f57acda0f5ec411b1cec749f449170c5d1ea5d8147`:
  create `8QCMnFWpnP4yJsd8KmZPnyde9iMzPsDAcZBSzCaj2qxN`, reveal
  `CKVYo6ye6qL9FrVmQBXfdK6NGYnv1CkSrLADa6TbFUhK`, draw
  `2kfTNprGJCLdQ1H3TTsi4PXgnH1WF4P183ixWPJe37yE`
- 300-entry scale hunt `0x729718a139d7a8fd436bb3484df218da80ab6702490abd10b568b490629ab2d9`:
  reveal `3x2ee3QNDLM8aUGxmBKU9yU6oc1EtSR7v5xQevDMYoy2`, draw
  `J4Puop6eAWt1dqDCoHBADVUmArnNuU22eLi2n4roywhG`
- Final clean sample `0xfa1403e119977219e6038de7b104cb124a9cc77003d3718313469818a6b24331`,
  create tx `5Nu7iJGFUDHT94aTPpHed3ymLpV9rPzYyfQ4JPKPJ15a`, closes
  28 Feb 2027, no test guesses
- Demo script: `demo/script.md`

## Run it

Move tests (20/20):

```sh
cd move/cold_trail && sui move test
```

Frontend + worker (Cloudflare Pages advanced mode):

```sh
npm install
npm run build:worker
python3 scripts/deploy_pages.py cold-trail site
```

Required Pages env: `PACKAGE_ID`, `SAMPLE_HUNT_ID` and
`FINISHED_HUNT_ID` (plain),
`SPONSOR_KEY` and `MASTER_SECRET` (secrets, never committed).
`GOOGLE_CLIENT_ID` (plain) switches on Google Sign-In.

300-entry scale hunt `0x729718a139d7a8fd436bb3484df218da80ab6702490abd10b568b490629ab2d9`:
300 players, 100 correct, reveal gas 35,196,097 MIST, draw gas
1,739,736 MIST, draw tx `J4Puop6eAWt1dqDCoHBADVUmArnNuU22eLi2n4roywhG`.
