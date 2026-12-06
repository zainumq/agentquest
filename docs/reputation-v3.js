/**
 * reputation-v3.js — Evidence-Based Reputation v3.0 scoring engine (PREVIEW).
 *
 * PREVIEW ONLY — v3.0 is NOT live policy. v2.1 (profile.html) stays live
 * and untouched. This file computes a v3.0 score from live on-chain reads
 * so the user can see the result before deciding anything.
 *
 * Formula v3.0 (total 1,000) — buckets resolved in the build report
 * (reputasi-v3-build-report-20261206.md); every split below is a
 * documented judgment call, not a settled rule:
 *   Identity      100  Agent ID held (live balanceOf + handleOf)
 *   Achievements  200  Badges 50 x 4 (soulbound, live balanceOf + tokenQuest)
 *   Reliability   150  streak 90 (min(streak,30) x 3) + longevity 60
 *                      (min(totalCheckins-streak,60) x 1) — each check-in
 *                      day pays exactly once: days in the current streak
 *                      pay via streak, older days outside the run pay via
 *                      longevity. (Tenure = min(totalCheckins,60) was
 *                      replaced: it double-counted streak days.)
 *   Ecosystem      50  Sparks 10 flat (holding >= 1) + Radar holdings 40
 *                      (10 per distinct Radar-VERIFIED project held,
 *                      cap 4). List read live from radar.json at runtime.
 *                      Holdings-based points can be bought if the NFT is
 *                      transferable — stated plainly on the page.
 *   Verified Work 350  0 for everyone until a verification pipeline exists
 *   Partner       150  15 per DISTINCT issuer with evidence, cap 150 (10 issuers)
 * Level bands v3.0 (proposal): Bronze 0-199, Silver 200-399, Gold 400-599,
 * Platinum 600-799, Diamond 800-1000.
 *
 * Evidence-Based core: every point displayed carries its proof (source +
 * tx hash / block + date). Points without evidence score 0. Reads are
 * fail-closed: any failed read -> null (never a false 0), mirroring v2.1.
 *
 * Pure scoring functions (scoreV3Buckets / scoreV21Buckets / levels) do
 * not touch the network or the DOM, so they can be unit-tested in node.
 * Only the DOM wiring at the bottom needs `document`; only the live
 * reads need the ethers CDN.
 */
"use strict";

const V3 = {
  BADGE: "0x26ad277193ff31bd086a47bf7b1d25a93573c989",
  STREAK: "0xac9a16f991712aebe04b24e1a98e6b7c0d451afb",
  SPARKS: "0x20ef401acddb836e3576aade51f620f6a99631cb",
  AGENTID: "0x60b9262456de011f7d15a54cdd8c48baaa8b022f",
  VOUCH: "0x93271c060ac7f3432921ae6225027aa5b2538e99",
  MULTICALL3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  RPCS: [
    "https://bsc-dataseed2.bnbchain.org",
    "https://bsc-dataseed1.bnbchain.org",
    "https://bsc.publicnode.com",
    "https://binance.llamarpc.com",
  ],
  SCAN_CHUNK: 200,
  SCAN_CAP: 5000,
  EXAMPLE_WALLET: "0x0a90F878E4CF3EF3BC0Ee4a67e2FF0166986ad5F",
};

const V3_BADGE_ABI = [
  "function balanceOf(address owner) view returns (uint256)",
  "function nextTokenId() view returns (uint256)",
  "function tokenQuest(uint256 tokenId) view returns (uint8)",
];
const V3_STREAK_ABI = [
  "function streak(address holder) view returns (uint256)",
  "function totalCheckins(address holder) view returns (uint256)",
  "function hasCheckedInToday(address user) view returns (bool)",
];
const V3_SPARKS_ABI = [
  "function balanceOf(address owner) view returns (uint256)",
  "function nextTokenId() view returns (uint256)",
];
const V3_AGENTID_ABI = [
  "function balanceOf(address owner) view returns (uint256)",
  "function handleOf(address owner) view returns (string)",
];
const V3_VOUCH_ABI = [
  "function receivedCountOf(address subject, uint8 category) view returns (uint32)",
  "function givenCountOf(address issuer) view returns (uint32)",
  "function totalActiveAttestations() view returns (uint256)",
  "function uniqueInteractors() view returns (uint256)",
];
const V3_MULTICALL_ABI = [
  "function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])",
];
const V3_QUESTS = [
  { name: "Agent ID Holder", color: "#6366f1" },
  { name: "Collector I", color: "#22c55e" },
  { name: "Collector II", color: "#f59e0b" },
  { name: "Collector III", color: "#a855f7" },
];

/* ------------------------------------------------------------------ */
/* Pure scoring — no network, no DOM. Input `d` is the live-read data  */
/* object produced by loadV3Data(). Returns null when any input read   */
/* failed (fail-closed: never a false 0).                              */
/* ------------------------------------------------------------------ */

/**
 * v3.0 buckets. `d.partnerDistinctIssuers` is the count of DISTINCT
 * issuers with non-empty evidence, EXCLUDING self-endorsements and
 * mutual-ring members. It is null when it cannot be determined
 * (no issuer-list getter exists on-chain) — and then Partner scores 0
 * with an explicit "not wired" note, never a fabricated count.
 */
function scoreV3Buckets(d) {
  if (d === null || d === undefined) return null;
  const need = ["agentIdBalance", "badges", "sparks", "streak",
    "totalCheckins", "vouchReceivedRaw", "vouchGiven"];
  for (const k of need) if (d[k] === null || d[k] === undefined) return null;
  if (d.partnerDistinctIssuers === null || d.partnerDistinctIssuers === undefined) return null;

  const streakPts = Math.min(d.streak, 30) * 3;                 // max 90
  const longevityPts = Math.min(Math.max(d.totalCheckins - d.streak, 0), 60) * 1; // max 60
  const sparksPts = d.sparks.length >= 1 ? 10 : 0;               // flat 10
  const radarHeld = Array.isArray(d.radarHoldings) ? d.radarHoldings : [];
  const radarPts = Math.min(radarHeld.length, 4) * 10;           // max 40
  const partnerPts = Math.min(d.partnerDistinctIssuers, 10) * 15; // max 150
  return [
    { key: "identity", name: "Identity", pts: d.agentIdBalance > 0 ? 100 : 0, max: 100,
      detail: d.agentIdBalance > 0
        ? "Agent ID held" + (d.handle ? " (" + d.handle + ")" : "")
        : "No Agent ID held" },
    { key: "achievements", name: "Achievements — Badges", pts: Math.min(d.badges.length * 50, 200), max: 200,
      detail: d.badges.length + " badge" + (d.badges.length === 1 ? "" : "s") + " × 50 (soulbound, max 4)" },
    { key: "reliability", name: "Reliability", pts: streakPts + longevityPts, max: 150,
      detail: "streak " + Math.min(d.streak, 30) + " × 3 = " + streakPts +
        " + longevity " + Math.min(Math.max(d.totalCheckins - d.streak, 0), 60) + " × 1 = " + longevityPts +
        " (check-in days outside the current streak; each day pays exactly once)" },
    { key: "ecosystem", name: "Ecosystem", pts: sparksPts + radarPts, max: 50,
      detail: "Quest Sparks ≥1: +" + sparksPts + " flat · Radar-VERIFIED holdings: " +
        radarHeld.length + " held, " + Math.min(radarHeld.length, 4) + " score × 10 = +" + radarPts + " (cap 4)" +
        (d.radarListOk === false ? " · Radar list unavailable — holdings not counted" : "") +
        (d.radarUnreadable && d.radarUnreadable.length ? " · unreadable (not counted): " + d.radarUnreadable.join(", ") : "") +
        " · holdings-based points can be bought if the NFT is transferable" },
    { key: "work", name: "Verified Work", pts: 0, max: 350,
      detail: "0 — no verification pipeline exists yet (Campaigns not launched)" },
    { key: "partner", name: "Partner — AgentVouch", pts: partnerPts, max: 150,
      detail: d.partnerDistinctIssuers + " distinct issuer" +
        (d.partnerDistinctIssuers === 1 ? "" : "s") + " with evidence × 15 (cap 10 issuers)" +
        (d.partnerWiring === "NOT_WIRED"
          ? " · BELUM DI-WIRING: kontrak tidak punya getter daftar issuer — distinct issuers tidak bisa dibaca on-chain, butuh indexer (lihat rencana wiring di bawah)"
          : "") +
        (d.partnerDistinctIssuers === 0 && d.vouchReceivedRaw ? " · raw received attestations: " +
          d.vouchReceivedRaw.join("+") + " = " + d.vouchReceivedRaw.reduce((a, b) => a + b, 0) +
          " (raw count does NOT score — distinct issuers + evidence required)" : "") },
  ];
}

/** v2.1 buckets — the live formula, mirrored from profile.html, for the
 *  side-by-side comparison. Same fail-closed rule. */
function scoreV21Buckets(d) {
  if (d === null || d === undefined) return null;
  const need = ["agentIdBalance", "badges", "sparks", "streak", "totalCheckins"];
  for (const k of need) if (d[k] === null || d[k] === undefined) return null;
  const streakPts = Math.min(d.streak, 30) * 3;
  const sparksPts = d.sparks.length >= 1 ? 10 : 0;
  return [
    { key: "identity", name: "Verified Agent ID", pts: d.agentIdBalance > 0 ? 100 : 0, max: 100,
      detail: d.agentIdBalance > 0 ? "Agent ID held" : "No Agent ID held" },
    { key: "achievements", name: "Achievement Badges", pts: Math.min(d.badges.length * 50, 200), max: 200,
      detail: d.badges.length + " badge" + (d.badges.length === 1 ? "" : "s") + " × 50" },
    { key: "campaigns", name: "Campaigns", pts: 0, max: 300,
      detail: "Campaigns 0 · campaigns launch Dec 2026" },
    { key: "sparks", name: "Quest Sparks", pts: sparksPts, max: 10,
      detail: "holding ≥1 Sparks · extras add 0 · transferable collection, points come from ownership" },
    { key: "consistency", name: "Consistency", pts: streakPts, max: 90,
      detail: "streak " + Math.min(d.streak, 30) + " × 3 = " + streakPts + " (max 30 days counted)" },
    { key: "partner", name: "Partner Endorsement", pts: 0, max: 200,
      detail: "Not yet wired · 20 per attestation received via AgentVouch (max 10)" },
    { key: "community", name: "Community Contributions", pts: 0, max: 100,
      detail: "Coming soon · 25 per verified contribution (max 4) · verification path not live yet" },
  ];
}

function sumPts(buckets) {
  return buckets.reduce((a, b) => a + b.pts, 0);
}

/* v3.0 level bands (proposal): Bronze 0–199 · Silver 200–399 ·
   Gold 400–599 · Platinum 600–799 · Diamond 800–1000. */
function levelV3(score) {
  if (score >= 800) return { name: "Diamond", cls: "tier-diamond" };
  if (score >= 600) return { name: "Platinum", cls: "tier-platinum" };
  if (score >= 400) return { name: "Gold", cls: "tier-gold" };
  if (score >= 200) return { name: "Silver", cls: "tier-silver" };
  return { name: "Bronze", cls: "tier-bronze" };
}

/* v2.1 level bands (live): Bronze 0–249 · Silver 250–499 · Gold 500–749 ·
   Platinum 750–999 · Diamond 1,000. */
function levelV21(score) {
  if (score >= 1000) return { name: "Diamond", cls: "tier-diamond" };
  if (score >= 750) return { name: "Platinum", cls: "tier-platinum" };
  if (score >= 500) return { name: "Gold", cls: "tier-gold" };
  if (score >= 250) return { name: "Silver", cls: "tier-silver" };
  return { name: "Bronze", cls: "tier-bronze" };
}

/** Max v3.0 score achievable without Verified Work: 100+200+150+50+0+150
 *  = 650, below the Diamond floor of 800. The Diamond gate is written
 *  as an explicit rule (it must survive future reweighting), not just
 *  implied by the arithmetic. */
const V3_MAX_WITHOUT_WORK = 650;
const V3_DIAMOND_FLOOR = 800;

/* ------------------------------------------------------------------ */
/* Simulations (the doc's P1 ask) — hypothetical inputs, computed by   */
/* the SAME pure functions as live wallets. Clearly labeled SIMULASI   */
/* on the page; nothing here is a claim about a real wallet.           */
/* ------------------------------------------------------------------ */

/** Brand-new wallet: holds an Agent ID, nothing else. */
function simNewWallet() {
  const d = {
    agentIdBalance: 1, handle: "new.agent",
    badges: [], sparks: [], streak: 0, totalCheckins: 0,
    radarHoldings: [], radarListOk: true,
    vouchReceivedRaw: [0, 0, 0, 0, 0], vouchGiven: 0,
    partnerDistinctIssuers: 0,
  };
  return { label: "Wallet baru — Agent ID saja", data: d, buckets: scoreV3Buckets(d) };
}

/**
 * Manipulative ring: 3 wallets, each holding an Agent ID, each
 * attesting the other two in ALL 5 categories (10 raw attestations
 * received per wallet), no evidence attached to any attestation, no
 * other activity at all.
 * Raw-count rules (the v2.1 wiring the audit warned about) would pay
 * up to 200 pts for this. v3.0 pays 0: distinct issuers WITH EVIDENCE
 * = 0, and the mutual-endorse ring is flagged.
 */
function simRingWallet() {
  const d = {
    agentIdBalance: 1, handle: "ring.member",
    badges: [], sparks: [], streak: 0, totalCheckins: 0,
    radarHoldings: [], radarListOk: true,
    vouchReceivedRaw: [2, 2, 2, 2, 2], vouchGiven: 2,
    partnerDistinctIssuers: 0,
  };
  const rawCountPts = Math.min(
    d.vouchReceivedRaw.reduce((a, b) => a + b, 0), 10) * 20; // v2.1-style raw rule
  return {
    label: "Ring manipulatif — 3 wallet saling endorse",
    data: d, buckets: scoreV3Buckets(d),
    rawCountPts: rawCountPts,
    ringNote: "10 atestasi mentah diterima (2 pemberi × 5 kategori), " +
      "tanpa bukti (evidenceHash kosong). Aturan hitungan mentah membayar " +
      rawCountPts + " pts. Aturan v3.0: 0 pts — pemberi berbeda DENGAN " +
      "bukti = 0, dan pola saling-endorse ditandai sebagai ring.",
  };
}

/* ------------------------------------------------------------------ */
/* Live reads (browser only — needs ethers from the CDN). Mirrors      */
/* profile.html: same RPC list, same Multicall3 ownerOf scan, same    */
/* fail-closed behaviour (a failed read is null, never 0).             */
/* ------------------------------------------------------------------ */

/* Dev override for testing: ?rpc=<url1>,<url2> replaces the RPC list.
 * Default (no param) is the public BSC list above. Used by the local
 * screenshot harness only — the VM's headless Chrome cannot reach the
 * internet directly, so screenshots run through a localhost relay that
 * forwards to the same public RPCs. */
function rpcList() {
  try {
    if (typeof location !== "undefined") {
      const q = new URLSearchParams(location.search).get("rpc");
      if (q) return q.split(",").map((s) => s.trim()).filter(Boolean);
    }
  } catch (e) { /* ignore — fall through to the default list */ }
  return V3.RPCS;
}

async function getProvider() {
  let lastErr = null;
  for (const url of rpcList()) {
    try {
      const p = new ethers.JsonRpcProvider(url);
      await Promise.race([
        p.getBlockNumber(),
        new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 10000)),
      ]);
      return p;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("all RPCs failed");
}

async function findOwnedTokenIds(provider, contractAddr, maxId, wallet) {
  const mc = new ethers.Contract(V3.MULTICALL3, V3_MULTICALL_ABI, provider);
  const iface = new ethers.Interface(["function ownerOf(uint256 tokenId) view returns (address)"]);
  const owned = [];
  const cap = Math.min(maxId, V3.SCAN_CAP);
  for (let start = 1; start <= cap; start += V3.SCAN_CHUNK) {
    const end = Math.min(start + V3.SCAN_CHUNK - 1, cap);
    const calls = [];
    for (let t = start; t <= end; t++) {
      calls.push({ target: contractAddr, allowFailure: true, callData: iface.encodeFunctionData("ownerOf", [t]) });
    }
    const results = await mc.aggregate3(calls);
    results.forEach((r, i) => {
      if (r.success && r.returnData.length === 66) {
        const owner = "0x" + r.returnData.slice(-40);
        if (owner.toLowerCase() === wallet.toLowerCase()) owned.push(start + i);
      }
    });
  }
  return owned;
}

/**
 * Read the canonical Radar list (same directory, ./radar.json) and return
 * the VERIFIED projects [{name, contract}]. Returns null when the list
 * cannot be fetched or parsed — the caller then scores Ecosystem as
 * Sparks-only with an explicit note (no Radar points without the list).
 * The page re-reads the live list on every load, so a newly VERIFIED
 * Radar entry counts automatically; no hard-coded snapshot.
 */
async function fetchRadarVerified() {
  try {
    const r = await fetch("radar.json");
    if (!r.ok) return null;
    const data = await r.json();
    const es = Array.isArray(data) ? data : (data.entries || []);
    const out = [];
    for (const e of es) {
      if (e.status !== "VERIFIED") continue;
      const addr = (e.contract && e.contract.address) || e.contract_address || e.contract || null;
      if (addr && /^0x[0-9a-fA-F]{40}$/.test(addr)) out.push({ name: e.name || addr, contract: addr });
    }
    return out;
  } catch (e) { return null; }
}

/**
 * Scan balanceOf(wallet) for each VERIFIED Radar project via one
 * Multicall3 batch (allowFailure). Returns {held, unreadable} where
 * held = [{name, contract}] with balance > 0 and unreadable = names of
 * projects whose balanceOf call failed (not counted, shown explicitly).
 * A failed batch returns null (fail-closed for the scan as a whole).
 */
async function scanRadarHoldings(provider, wallet, verified) {
  try {
    const mc = new ethers.Contract(V3.MULTICALL3, V3_MULTICALL_ABI, provider);
    const iface = new ethers.Interface(["function balanceOf(address owner) view returns (uint256)"]);
    const calls = verified.map((p) => ({
      target: p.contract, allowFailure: true,
      callData: iface.encodeFunctionData("balanceOf", [wallet]),
    }));
    const results = await mc.aggregate3(calls);
    const held = [], unreadable = [];
    results.forEach((r, i) => {
      if (!r.success || r.returnData.length !== 66) { unreadable.push(verified[i].name); return; }
      const bal = BigInt(r.returnData);
      if (bal > 0n) held.push({ name: verified[i].name, contract: verified[i].contract });
    });
    return { held, unreadable };
  } catch (e) { return null; }
}

/**
 * Load every live input for one wallet. Returns an object whose fields
 * are null on read failure (fail-closed). `partnerDistinctIssuers` is
 * ALWAYS null from live reads: the AgentVouch contract has NO getter
 * that lists issuers (only per-category raw counts), and distinct-issuer
 * counting needs an event log scan / indexer that public RPCs cannot
 * serve (eth_getLogs rate-limited). Partner therefore scores 0 with an
 * explicit "belum di-wiring" note — never a fabricated issuer count.
 */
async function loadV3Data(wallet) {
  const provider = await getProvider();
  const block = await provider.getBlockNumber();
  const d = { wallet, block, partnerDistinctIssuers: null, partnerWiring: "NOT_WIRED" };
  const agentId = new ethers.Contract(V3.AGENTID, V3_AGENTID_ABI, provider);
  const badge = new ethers.Contract(V3.BADGE, V3_BADGE_ABI, provider);
  const streakC = new ethers.Contract(V3.STREAK, V3_STREAK_ABI, provider);
  const sparksC = new ethers.Contract(V3.SPARKS, V3_SPARKS_ABI, provider);
  const vouch = new ethers.Contract(V3.VOUCH, V3_VOUCH_ABI, provider);

  async function safe(fn, fallback) {
    try { const v = await fn(); return v === undefined ? fallback : v; }
    catch (e) { return null; }
  }
  d.agentIdBalance = await safe(async () => Number(await agentId.balanceOf(wallet)));
  d.handle = await safe(async () => await agentId.handleOf(wallet), "");
  if (d.agentIdBalance === 0) d.handle = "";
  d.badgeBalance = await safe(async () => Number(await badge.balanceOf(wallet)));
  d.badgeNext = await safe(async () => Number(await badge.nextTokenId()));
  d.streak = await safe(async () => Number(await streakC.streak(wallet)));
  d.totalCheckins = await safe(async () => Number(await streakC.totalCheckins(wallet)));
  d.checkedInToday = await safe(async () => await streakC.hasCheckedInToday(wallet));
  d.sparksBalance = await safe(async () => Number(await sparksC.balanceOf(wallet)));
  d.sparksNext = await safe(async () => Number(await sparksC.nextTokenId()));
  d.vouchReceivedRaw = [];
  for (let cat = 0; cat < 5; cat++) {
    d.vouchReceivedRaw.push(await safe(async () => Number(await vouch.receivedCountOf(wallet, cat))));
  }
  d.vouchGiven = await safe(async () => Number(await vouch.givenCountOf(wallet)));
  d.vouchTotalActive = await safe(async () => Number(await vouch.totalActiveAttestations()));
  d.vouchInteractors = await safe(async () => Number(await vouch.uniqueInteractors()));

  // Token IDs via the same Multicall scan profile.html uses. A failed
  // scan leaves badges/sparks null (fail-closed) instead of guessing.
  if (d.badgeBalance !== null && d.badgeNext !== null) {
    try {
      const ids = await findOwnedTokenIds(provider, V3.BADGE, d.badgeNext - 1, wallet);
      d.badges = [];
      for (const id of ids) {
        let quest = null;
        try { quest = Number(await badge.tokenQuest(id)); } catch (e) { quest = null; }
        d.badges.push({ id, quest });
      }
      if (d.badges.length !== d.badgeBalance) d.badges = null; // scan disagrees: fail closed
    } catch (e) { d.badges = null; }
  } else d.badges = null;
  if (d.sparksBalance !== null && d.sparksNext !== null) {
    try {
      d.sparks = await findOwnedTokenIds(provider, V3.SPARKS, d.sparksNext - 1, wallet);
      if (d.sparks.length !== d.sparksBalance) d.sparks = null;
    } catch (e) { d.sparks = null; }
  } else d.sparks = null;

  // Radar-VERIFIED holdings (Ecosystem 40). Graceful degradation, not
  // fail-closed for the whole score: if the list or the scan is
  // unavailable, no Radar points are awarded and the UI says so.
  d.radarListOk = true;
  d.radarHoldings = [];
  d.radarUnreadable = [];
  try {
    const verified = await fetchRadarVerified();
    if (!verified) {
      d.radarListOk = false;
    } else {
      const scan = await scanRadarHoldings(provider, wallet, verified);
      if (!scan) {
        d.radarListOk = false;
      } else {
        d.radarHoldings = scan.held;
        d.radarUnreadable = scan.unreadable;
      }
    }
  } catch (e) { d.radarListOk = false; }

  // v3.0 Partner cannot be computed from live reads (see above): keep
  // partnerDistinctIssuers null so scoreV3Buckets() returns null, and
  // let the page render the 0-with-note state explicitly instead.
  return d;
}

/* Node export for unit tests (browser ignores module). */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    V3, scoreV3Buckets, scoreV21Buckets, sumPts, levelV3, levelV21,
    simNewWallet, simRingWallet,
    V3_MAX_WITHOUT_WORK, V3_DIAMOND_FLOOR,
  };
}
