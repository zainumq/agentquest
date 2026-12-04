/**
 * AgentQuest Mini-Game — logika murni (pure logic) Daily Spin.
 *
 * Dipakai BERSAMA oleh:
 *  - spin.html (browser, via <script src="spin-logic.js">)
 *  - tests/test-spin.js (Node, via require)
 * sehingga apa yang diuji adalah kode yang sama dengan yang jalan di demo.
 *
 * Prinsip (arahan penasehat 3 Des 23:30 WIB): Game XP, Engagement, dan
 * Reputasi adalah TIGA sistem berbeda. Modul ini TIDAK MENGENAL Reputasi
 * sama sekali — tidak ada fungsi, field, atau hadiah yang menyentuh
 * Reputasi. Spin hanya menghasilkan XP / tiket Box / Special Badge.
 *
 * Rumus roll (proposal §1, DISELARASKAN dengan backend beta 4 Des 2026):
 *   hash = SHA-256(seedBlockHash | agentId | tanggal)   [demo; backend beta: keccak256]
 *   roll = hash (sebagai integer 256-bit PENUH) mod 10000   [0..9999]
 *   hadiah = prizeForRoll(roll)
 * PERBEDAAN HASH YANG TETAP ADA (dicatat eksplisit): demo memakai SHA-256,
 * backend beta memakai keccak256 — jadi nilai HASH untuk input yang sama
 * BERBEDA antara demo dan backend. Yang diselaraskan adalah langkah
 * hash -> roll: keduanya kini memakai SELURUH hash mod 10000 (bukan
 * 8 hex pertama). Demo TIDAK menentukan hasil beta; hasil beta 100%
 * server-side dari keccak256.
 * Fungsi hash-nya TIDAK ada di modul ini (browser pakai WebCrypto,
 * Node pakai crypto bawaan) — modul ini hanya memurnikan langkah
 * hash -> roll -> hadiah, supaya bisa diuji ulang dari log publik.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.SpinLogic = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var COOLDOWN_MS = 24 * 3600 * 1000;

  // Tabel hadiah — rentang roll 0..9999, tertutup tepat satu kali (total 100%).
  // Sesuai proposal §2 + keputusan founder (§10, direvisi 23:30 WIB):
  // Partner Perk TIDAK dicantumkan; jatah 0,1%-nya jatuh ke +100 XP.
  // TIDAK ADA hadiah Reputasi di tabel ini.
  var PRIZES = [
    { name: "+10 XP",            detail: "XP goes straight to your profile.", min: 0,    max: 4999, xp: 10,  seg: [0, 180],     color: "#f5c542" },
    { name: "+25 XP",            detail: "XP goes straight to your profile.", min: 5000, max: 7499, xp: 25,  seg: [180, 270],   color: "#d4a017" },
    { name: "Mystery Box Ticket", detail: "Preview credit — cannot be used to open a Box until Mystery Box is active.", min: 7500, max: 8999, xp: 0, seg: [270, 324], color: "#2dd4bf" },
    { name: "+50 XP",            detail: "XP goes straight to your profile.", min: 9000, max: 9749, xp: 50,  seg: [324, 351],   color: "#e8b923" },
    { name: "Special Badge \u201CLucky Spinner\u201D", detail: "Shown on your profile (display-only in the MVP).", min: 9750, max: 9939, xp: 0, seg: [351, 357.84], color: "#a78bfa", badge: true },
    { name: "Sparks Express",    detail: "SIMULATION — in the real MVP the server grinds a PoW nonce for your address (max 1 winner/day), then you mint Sparks gas-only — needs BNB for gas.", min: 9940, max: 9989, xp: 0, seg: [357.84, 359.64], color: "#38bdf8", sparks: true },
    { name: "+100 XP",           detail: "Partner Perk allotment (no confirmed partner yet).", min: 9990, max: 9999, xp: 100, seg: [359.64, 360], color: "#f97316" }
  ];

  // Level Evolution — proposal §4. XP game HANYA menaikkan level
  // perkembangan, bukan tingkat kepercayaan (Reputasi).
  var LEVELS = [
    { level: 1,  xp: 0,     title: "Novice Agent" },
    { level: 2,  xp: 100,   title: "Rising Agent" },
    { level: 3,  xp: 250,   title: "Active Agent" },
    { level: 4,  xp: 500,   title: "Seasoned Agent" },
    { level: 5,  xp: 1000,  title: "Established Agent" },
    { level: 6,  xp: 2000,  title: "Veteran Agent" },
    { level: 7,  xp: 3500,  title: "Elite Agent" },
    { level: 8,  xp: 5500,  title: "Master Agent" },
    { level: 9,  xp: 8000,  title: "Legend Agent" },
    { level: 10, xp: 12000, title: "Mythic Agent" }
  ];

  function prizeForRoll(roll) {
    if (typeof roll !== "number" || roll < 0 || roll > 9999 || roll % 1 !== 0) {
      throw new Error("roll must be an integer 0..9999, got: " + roll);
    }
    for (var i = 0; i < PRIZES.length; i++) {
      if (roll >= PRIZES[i].min && roll <= PRIZES[i].max) return PRIZES[i];
    }
    throw new Error("no prize for roll " + roll + " (gap in the table)");
  }

  // roll = hash (integer 256-bit PENUH) mod 10000 — SATU rumus dengan
  // backend beta (prizes.js rollFromHash). Sebelum 4 Des 2026 demo memakai
  // parseInt(8 hex pertama, 16) % 10000; distribusi peluangnya identik,
  // tapi nilai roll per-hash berbeda. Hash demo tetap SHA-256 (bukan
  // keccak256 seperti backend) — lihat catatan di header file ini.
  function rollFromHash(hashHex) {
    if (typeof hashHex !== "string") {
      throw new Error("hashHex must be a hex string");
    }
    var hex = hashHex.replace(/^0x/, "");
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
      throw new Error("hashHex must be a 32-byte hex string (64 hex characters, optional 0x prefix)");
    }
    return Number(BigInt("0x" + hex) % 10000n);
  }

  function levelFor(xp) {
    if (typeof xp !== "number" || xp < 0) {
      throw new Error("xp must be a number >= 0, got: " + xp);
    }
    var cur = LEVELS[0], next = null;
    for (var i = 0; i < LEVELS.length; i++) {
      if (xp >= LEVELS[i].xp) cur = LEVELS[i];
      else { next = LEVELS[i]; break; }
    }
    return { cur: cur, next: next };
  }

  /**
   * Cooldown 24 jam per Agent ID.
   * lastSpinISO: string ISO spin terakhir (atau null bila belum pernah).
   * nowMs: waktu sekarang dalam ms (Date.now()).
   * Mengembalikan { allowed: boolean, nextSpinMs: number|null }.
   */
  function canSpin(lastSpinISO, nowMs) {
    if (!lastSpinISO) return { allowed: true, nextSpinMs: null };
    var last = new Date(lastSpinISO).getTime();
    if (isNaN(last)) throw new Error("lastSpinISO is not valid: " + lastSpinISO);
    var next = last + COOLDOWN_MS;
    if (nowMs >= next) return { allowed: true, nextSpinMs: null };
    return { allowed: false, nextSpinMs: next };
  }

  /**
   * Gate: spin hanya bila pegang Agent ID + badge >= 1.
   * identity: { agentId: string|null, badgeCount: number }.
   * Mengembalikan { allowed: boolean, reason: string|null }.
   */
  function checkGate(identity) {
    if (!identity || typeof identity.agentId !== "string" || identity.agentId.trim() === "") {
      return { allowed: false, reason: "NO AGENT ID — connect your Binance Agent ID first." };
    }
    if (typeof identity.badgeCount !== "number" || identity.badgeCount < 1) {
      return { allowed: false, reason: "NO BADGE — at least 1 AgentQuest badge is required (free mint)." };
    }
    return { allowed: true, reason: null };
  }

  return {
    COOLDOWN_MS: COOLDOWN_MS,
    PRIZES: PRIZES,
    LEVELS: LEVELS,
    prizeForRoll: prizeForRoll,
    rollFromHash: rollFromHash,
    levelFor: levelFor,
    canSpin: canSpin,
    checkGate: checkGate
  };
});
