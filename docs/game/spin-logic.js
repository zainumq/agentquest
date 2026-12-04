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
 * Rumus roll (proposal §1):
 *   hash = SHA-256(seedBlockHash | agentId | tanggal)   [demo; MVP: keccak256]
 *   roll = int(8 hex pertama hash, 16) mod 10000        [0..9999]
 *   hadiah = prizeForRoll(roll)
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
    { name: "+10 XP",            detail: "XP langsung masuk profil.", min: 0,    max: 4999, xp: 10,  seg: [0, 180],     color: "#f5c542" },
    { name: "+25 XP",            detail: "XP langsung masuk profil.", min: 5000, max: 7499, xp: 25,  seg: [180, 270],   color: "#d4a017" },
    { name: "Tiket Mystery Box", detail: "Kredit preview — belum bisa dipakai membuka Box sampai Mystery Box aktif.", min: 7500, max: 8999, xp: 0, seg: [270, 324], color: "#2dd4bf" },
    { name: "+50 XP",            detail: "XP langsung masuk profil.", min: 9000, max: 9749, xp: 50,  seg: [324, 351],   color: "#e8b923" },
    { name: "Special Badge \u201CLucky Spinner\u201D", detail: "Tampil di profil (display-only di MVP).", min: 9750, max: 9939, xp: 0, seg: [351, 357.84], color: "#a78bfa", badge: true },
    { name: "Sparks Express",    detail: "SIMULASI — di MVP sungguhan server menggerinda nonce PoW untuk alamatmu (maks 1 pemenang/hari), lalu kamu mint Sparks gas-only — butuh BNB untuk gas.", min: 9940, max: 9989, xp: 0, seg: [357.84, 359.64], color: "#38bdf8", sparks: true },
    { name: "+100 XP",           detail: "Jatah Partner Perk (belum ada partner terkonfirmasi).", min: 9990, max: 9999, xp: 100, seg: [359.64, 360], color: "#f97316" }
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
      throw new Error("roll harus bilangan bulat 0..9999, dapat: " + roll);
    }
    for (var i = 0; i < PRIZES.length; i++) {
      if (roll >= PRIZES[i].min && roll <= PRIZES[i].max) return PRIZES[i];
    }
    throw new Error("tidak ada hadiah untuk roll " + roll + " (tabel berlubang)");
  }

  function rollFromHash(hashHex) {
    if (typeof hashHex !== "string" || !/^[0-9a-fA-F]{8,}$/.test(hashHex)) {
      throw new Error("hashHex harus string hex minimal 8 karakter");
    }
    return parseInt(hashHex.slice(0, 8), 16) % 10000;
  }

  function levelFor(xp) {
    if (typeof xp !== "number" || xp < 0) {
      throw new Error("xp harus bilangan >= 0, dapat: " + xp);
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
    if (isNaN(last)) throw new Error("lastSpinISO tidak valid: " + lastSpinISO);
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
      return { allowed: false, reason: "TIDAK ADA AGENT ID — hubungkan Binance Agent ID dulu." };
    }
    if (typeof identity.badgeCount !== "number" || identity.badgeCount < 1) {
      return { allowed: false, reason: "TIDAK ADA BADGE — butuh minimal 1 badge AgentQuest (mint gratis)." };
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
