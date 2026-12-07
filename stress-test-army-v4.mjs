#!/usr/bin/env node
/**
 * ============================================================================
 * MahaWallet Stress-Test Army v4 — VPS-Native Engine + Orchestration Brain
 * ============================================================================
 *
 * v4 = rebuild BERSIH dari referensi `mahawallet-bot` (logika rotasi/penjadwalan),
 * jalan STANDALONE di VPS seperti v2, TANPA AI agent Hermes/yapperagent. Engine
 * ledger v2 yang sudah terbukti (prepare/sign/execute Ed25519, routing via maha-be
 * session) di-reuse apa adanya; v2 & v3 TIDAK diubah (v4 folder terpisah).
 *
 * Mekanisme v4 (kristalisasi keputusan terbaru operator):
 *  - ROTASI PARALEL 21-window (7 cluster A,C,D,E,F,G,H; B dikecualikan): tiap proses
 *    (--role X) baca jam dinding, hitung (epoch//600)%21, sepakat pasangan aktif
 *    TANPA lock — persis mahawallet-bot get_active_pair/ROTATION_PAIRS.
 *  - SIZING via BELL-CURVE 5-7/max-7 (setia mahawallet-bot): total tx gabungan 5-7
 *    (max 7) diundi berbobot (pair_tx_weights per pair-kind) di computeCoordinatedPairPlan,
 *    lalu dibagi 2 cluster (prioritas CBTC); tiap cluster kirim TEPAT plan.myTx tx,
 *    disebar acak sepanjang window (single-phase). (weight-target & pacer-sizer v3 DIBUANG.)
 *  - MARKING: semua tx lewat maha-be SESSION path → jadi AppRewardCoupon (marker).
 *    Compliance Guard ADA tapi OFF default (COMPLIANCE_GUARD_ENABLED, default false)
 *    → 100% marked, sesuai pilihan operator. Nyalakan bila ingin rasio < 94%.
 *  - TELEGRAM: kartu window GABUNGAN enriched (per-tx + traffic consumed) + metrik.
 *  - State per-cluster di STATE_DIR terpisah (/tmp/stress-army-v4) → tak bentrok v2/v3.
 *
 * Tetap sama seperti v2 (kode engine di-reuse apa adanya):
 *  1. Routing via proxy maha-be (localhost) dengan autentikasi sesi Ed25519
 *     (/session/nonce + /session/token) sehingga hook prepare/execute FA di
 *     maha-be menangkap transaksi army (yang di-mark) menjadi AppRewardCoupon.
 *  2. Multi-Token penuh: CC (Amulet), USDCx, CBTC (venue: maha), dan cETH.
 *  3. Auto-Discovery 214+ wallet dari /root/internal-pk/*-private_key.der.
 *  4. Guard `transferKind === "direct"` (anti dana nyangkut tanpa TPA aktif).
 *  5. Adaptive Free-Traffic & 50-CC Target Pacer (Scan API live + koreksi drift).
 *  6. Smart Liquidity & UTXO Balancer (anti-habis, anti ping-pong, auto-consolidate).
 *
 * TIDAK butuh AI agent Hermes / yapperagent. Cukup jalan di maha-vps.
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ─── Konstanta Jaringan Canton Mainnet (maha-validator-1) ────────────────────
const DEFAULTS = {
  SYNC_ID: 'global-domain::1220b1431ef217342db44d516bb9befde802be7d8899637d290895fa58880f19accc',
  DSO_PARTY: 'DSO::1220b1431ef217342db44d516bb9befde802be7d8899637d290895fa58880f19accc',
  VALIDATOR_PARTY: 'maha-validator-1::122025cef1bec8edc8aa50108068aa065b63dc1336f0695448dc8d669ae029e08ff8',
  ADMIN_USER_ID: '416f1608-5663-48a2-b2d5-68b67ee11b57',

  // Registry CIP-0056 Mainnet (terverifikasi dari canton-config.ts & create-maha1-ext-fleet.sh)
  REGISTRY_OPERATOR: 'auth0_007c6643538f2eadd3e573dd05b9::12205bcc106efa0eaa7f18dc491e5c6f5fb9b0cc68dc110ae66f4ed6467475d7c78e',
  CBTC_ADMIN: 'cbtc-network::12205af3b949a04776fc48cdcc05a060f6bda2e470632935f375d1049a8546a3b262',
  USDCX_ADMIN: 'decentralized-usdc-interchain-rep::12208115f1e168dd7e792320be9c4ca720c751a02a3053c7606e1c1cd3dad9bf60ef',
  CETH_ADMIN: 'rails-cethMain-1::12200350ba6e96e3b701c3048b5aa013a8c1c08833e8ebf54339cff581055c29003a',

  TRANSFER_FACTORY_TID: '#splice-api-token-transfer-instruction-v1:Splice.Api.Token.TransferInstructionV1:TransferFactory',
  TOKEN_TPA_TID: '#utility-registry-app-v0:Utility.Registry.App.V0.Model.TransferPreapproval:TransferPreapproval',

  // Endpoint maha-be (produksi: https://api.mahawallet.xyz di server mahatip)
  MAHA_BE_URL: 'https://api.mahawallet.xyz',
  MAHA_BE_INTERNAL_URL: '',
  PROXY_MODE: 'session',       // 'session' (via maha-be) | 'internal' | 'direct_ledger'
  LOCAL_ACS_FAST_READ: true,   // Baca ACS & ledger-end langsung via 127.0.0.1 di maha-vps (cepat & bebas rate-limit nginx)

  LEDGER_HOST: 'ledger-mainnet.mahawallet.xyz',
  VALIDATOR_HOST: 'validator-mainnet.mahawallet.xyz',
  LOCAL_RESOLVE_IP: '127.0.0.1',
  KEYCLOAK_TOKEN_URL: 'http://127.0.0.1:8080/realms/canton/protocol/openid-connect/token',
  VALIDATOR_ENV_FILE: '/root/splice-node/docker-compose/validator/.env',

  SCAN_URL: 'https://scan.sv-1.global.canton.network.sync.global',
  REGISTRY_URL: 'https://api.utilities.digitalasset.com',
  LIGHTHOUSE_WEB_URL: 'https://data.looptech.io/api/web',

  KEY_DIR: '/root/internal-pk',
  EXTRA_KEY_DIRS: '',       // pisah koma jika ingin menyertakan folder key tambahan
  PARTY_ALLOWLIST_FILE: '', // kosong = semua key valid di KEY_DIR dipakai otomatis
  CLUSTER_MAP_FILE: '',     // kosong = pakai clusters.json di samping script (peta cluster A-H identik mahawallet-bot)
  ROLE: '',                 // cluster yg dikendalikan proses ini (A/C/D/E/F/G/H); diisi => mode rotasi coordinated
  STATE_DIR: '/tmp/stress-army-v4',

  // Target Reward & Free Traffic Pacer
  WINDOW_SECONDS: 600,              // 10 menit = 1 ronde mining Canton
  TARGET_CC_PER_ROUND: 50.0,        // Target rata-rata CC per ronde (10 menit)
  FREE_TRAFFIC_USD_PER_ROUND: 6.00, // 100 KB/ronde @ $60/MB = $6.00/ronde ($864/hari)
  MAX_USD_PER_ROUND: 5.85,          // Plafon aman di bawah $6.00 free traffic (97.5%)
  MIN_USD_PER_ROUND: 1.65,          // Selalu di atas batas minimal batch $1.00 maha-be
  ALLOW_PAID_TRAFFIC: false,        // Set true bila suatu saat ingin target > 57 CC/ronde
  WINDOW_JITTER_PCT: 0.12,          // Variasi organik ±12% antar window (rata-rata tetap 50 CC)
  RAMP_UP_HOURS: 0,                 // >0 untuk naik bertahap dari RAMP_START_CC ke TARGET_CC_PER_ROUND
  RAMP_START_CC: 25.0,
  INCLUDE_VALIDATOR_USAGE_CC: false,// false = murni 50 CC dari AppRewardCoupon saja; true = hitung ~1.6 CC/$ usage validator

  FALLBACK_CC_PER_USD_WEIGHT: 9.55, // Tarif konservatif bila Scan API sedang lambat
  INITIAL_AVG_TX_COST_USD: 0.62,    // Rata-rata riil 1 tx TransferFactory (~10.3 KB @ $60/MB)
  TRAFFIC_USD_PER_MB: 60.0,
  MIN_TX_PER_ROUND: 3,
  MAX_TX_PER_ROUND: 13,
  MIN_GAP_SECONDS: 18,              // Jeda minimum antar tx agar natural & ramah konfirmasi maha-be

  // Pengaturan Multi-Token & Likuiditas
  ENABLED_TOKENS: 'CC,USDCx,CBTC,cETH',
  TOKEN_WEIGHTS: 'CC:35,USDCx:30,CBTC:25,cETH:10', // Bobot proporsional bila semua token ada saldonya
  WALLET_COOLDOWN_SECONDS: 240,     // Cooldown pengirim 4 menit sebelum kirim lagi
  MAX_INPUT_HOLDINGS: 3,            // Gabung maks 3 UTXO kecil sekali jalan
  ACS_REFRESH_EVERY_WINDOWS: 6,     // Refresh penuh seluruh fleet tiap 6 window (1 jam)
  ACS_CONCURRENCY: 6,               // Paralelisme baca ACS saat startup/refresh
  SAMPLE_LIGHTHOUSE_COST: true,     // Sampling biaya traffic riil dari Lighthouse web API
  AUTO_SEED_EMPTY_WALLETS: false,   // Jika true, 15% tx dikirim ke wallet fleet kosong yg sudah punya TPA

  // ─── v3: Compliance Guard (<94% marker ratio) ───────────────────────────────
  COMPLIANCE_GUARD_ENABLED: false,  // Default OFF (100% marked); nyalakan via .env bila ingin < 94%
  COMPLIANCE_TARGET_RATIO: 0.94,    // Batas keras rasio marker (Featured App Guidance)
  COMPLIANCE_AIM_RATIO: 0.90,       // Target operasional (persis mahawallet-bot target_compliance_pct=90; buffer di bawah 0.94)
  COMPLIANCE_MIN_SAMPLES: 8,        // Mulai menyisipkan guard hanya setelah >= N tx terkumpul (hindari jitter awal)
  COMPLIANCE_GUARD_TOKEN: 'auto',   // 'auto' = token termurah yg siap (CC/USDCx) untuk tx guard, atau paksa 'CC'

  // ─── Lease Dinamis Multiplier maha-be (v4 = 1:1, v5 = 1:1.03 auto-off) ──────
  FA_ENGINE_SECRET: '',
  FA_ENGINE_LEASE_TTL_SECONDS: 180,
  FA_ENGINE_HEARTBEAT_SECONDS: 45,

  // ─── v3: Notifikasi Telegram (multi chat id, murni https built-in) ───────────
  TELEGRAM_ENABLED: false,          // true untuk mengaktifkan notif
  TELEGRAM_BOT_TOKEN: '',           // token bot dari @BotFather
  TELEGRAM_CHAT_ID: '',             // id chat tujuan (pisah koma untuk banyak chat, tanpa spasi)
  TELEGRAM_SEND_EACH_TX: true,      // kirim notif tiap transaksi berhasil
  TELEGRAM_SEND_WINDOW_SUMMARY: true, // kirim kartu ringkasan tiap akhir window 10 menit
  TELEGRAM_COMBINED_WINDOW_CARD: true, // (mode rotasi) kirim 1 kartu gabungan utk kedua cluster aktif
  METRICS_INTERVAL_ROUNDS: 10,      // kirim kartu metrik tiap N window aktif
};

// Konfigurasi nominal kirim & cadangan minimum per token
const TOKEN_RULES = {
  CC: {
    symbol: 'CC',
    instrumentId: 'Amulet',
    minReserve: 0.50,        // Sisakan minimal 0.50 CC di wallet pengirim
    minSend: 1.00,           // Minimal kirim 1 CC
    maxSend: 25.00,          // Maksimal kirim 25 CC (atau 35% saldo)
    decimals: [2, 3, 4],     // Presisi desimal bervariasi natural
  },
  USDCx: {
    symbol: 'USDCx',
    instrumentId: 'USDCx',
    minReserve: 0.05,
    minSend: 0.25,
    maxSend: 8.00,
    decimals: [2, 3, 4],
  },
  CBTC: {
    symbol: 'CBTC',
    instrumentId: 'CBTC',
    minReserve: 0.00000200,
    minSend: 0.00001100,     // Kompatibel dengan saldo ~0.00002-0.00008 CBTC di 50 wallet army
    maxSend: 0.00002800,
    decimals: [7, 8, 9, 10],
  },
  cETH: {
    symbol: 'cETH',
    instrumentId: 'cETH',
    minReserve: 0.00005000,
    minSend: 0.00025000,
    maxSend: 0.00150000,
    decimals: [6, 7, 8],
  },
};

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const HASH_PURPOSE_PUBLIC_KEY_FINGERPRINT = 12;

// ─── Utilitas Dasar & Pembaca .env / Argumen CLI ─────────────────────────────
function ts() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}
function log(msg) {
  console.log(`[${ts()}] ${msg}`);
}
function warn(msg) {
  console.warn(`[${ts()}] [WARN] ${msg}`);
}
function errLog(msg) {
  console.error(`[${ts()}] [ERROR] ${msg}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
async function sleepInterruptible(ms, shouldStop) {
  const end = Date.now() + Math.max(0, ms);
  while (Date.now() < end && !shouldStop()) {
    await sleep(Math.min(500, end - Date.now()));
  }
}

function parseEnvFile(filePath) {
  const out = {};
  if (!filePath || !fs.existsSync(filePath)) return out;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    } else {
      const hashIdx = v.indexOf(' #');
      if (hashIdx !== -1) v = v.slice(0, hashIdx).trim();
    }
    out[k] = v;
  }
  return out;
}

function parseCliArgs(argv) {
  const flags = {
    envFile: '',
    dryRun: false,
    offlineSim: false,
    simRounds: 12,
    check: false,
    balances: false,
    fixTpa: false,
    testOne: '',
    spread: null,
    keyDir: '',
    targetCc: null,
    rampHours: null,
    clusters: false,
    verifyClusters: false,
    cluster: '',
    clusterMapFile: '',
    role: '',
    rotationPlan: 0,
    tgTest: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--env' && argv[i + 1]) flags.envFile = argv[++i];
    else if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--offline-sim') {
      flags.offlineSim = true;
      if (argv[i + 1] && /^\d+$/.test(argv[i + 1])) flags.simRounds = parseInt(argv[++i], 10);
    }
    else if (a === '--check') flags.check = true;
    else if (a === '--balances') flags.balances = true;
    else if (a === '--fix-tpa') flags.fixTpa = true;
    else if (a === '--test-one') {
      flags.testOne = (argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[++i] : 'AUTO';
    }
    else if (a === '--spread') {
      const tok = argv[++i];
      const amt = parseFloat(argv[++i] || '0');
      const cnt = parseInt(argv[++i] || '0', 10);
      flags.spread = { token: tok, amountPerWallet: amt, count: cnt };
    }
    else if (a === '--key-dir' && argv[i + 1]) flags.keyDir = argv[++i];
    else if (a === '--target-cc' && argv[i + 1]) flags.targetCc = parseFloat(argv[++i]);
    else if (a === '--ramp-hours' && argv[i + 1]) flags.rampHours = parseFloat(argv[++i]);
    else if (a === '--clusters') flags.clusters = true;
    else if (a === '--verify-clusters') flags.verifyClusters = true;
    else if (a === '--cluster' && argv[i + 1]) flags.cluster = argv[++i];
    else if (a === '--cluster-map' && argv[i + 1]) flags.clusterMapFile = argv[++i];
    else if (a === '--role' && argv[i + 1]) flags.role = argv[++i];
    else if (a === '--rotation-plan') {
      flags.rotationPlan = (argv[i + 1] && /^\d+$/.test(argv[i + 1])) ? parseInt(argv[++i], 10) : 21;
    }
    else if (a === '--tg-test') flags.tgTest = true;
  }
  return flags;
}

// ─── v3: Peta Cluster Wallet (A-H) — identik dengan mahawallet-bot ────────────
// clusters.json disalin PERSIS dari mahawallet-bot/config/wallets-a..h.json.
// Kecocokan wallet<->cluster ditentukan lewat HANDLE (mis. maha-agatha -> E).
function loadClusterMap(file) {
  const empty = {
    file: '', handleToCluster: new Map(), clusters: {}, clusterTokens: {},
    rotationPairs: [], rotationWindowSeconds: 600, txRange: [5, 8], maxTxPerRound: 8,
    pairTxWeights: {}, loaded: false,
  };
  if (!file || !fs.existsSync(file)) return empty;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    const clusters = raw.clusters || {};
    const handleToCluster = new Map();
    for (const [cl, handles] of Object.entries(clusters)) {
      for (const h of (handles || [])) handleToCluster.set(String(h), cl);
    }
    const clusterTokens = {};
    for (const [cl, tok] of Object.entries(raw.cluster_tokens || {})) {
      const t = String(tok || '').trim();
      if (t) clusterTokens[cl] = t;
    }
    // Rotasi: pasangan cluster per window, rentang tx, bobot per jenis pasangan (persis mahawallet-bot)
    const rotationPairs = Array.isArray(raw.rotation_pairs)
      ? raw.rotation_pairs.filter((p) => Array.isArray(p) && p.length === 2).map((p) => [String(p[0]), String(p[1])])
      : [];
    const txRange = Array.isArray(raw.tx_range) && raw.tx_range.length === 2
      ? [Number(raw.tx_range[0]), Number(raw.tx_range[1])] : [5, 8];
    const maxTxPerRound = Number.isFinite(Number(raw.max_tx_per_round)) ? Number(raw.max_tx_per_round) : 8;
    const pairTxWeights = (raw.pair_tx_weights && typeof raw.pair_tx_weights === 'object') ? raw.pair_tx_weights : {};
    const rotationWindowSeconds = Number.isFinite(Number(raw.rotation_window_seconds)) ? Number(raw.rotation_window_seconds) : 600;
    return {
      file, handleToCluster, clusters, clusterTokens,
      rotationPairs, rotationWindowSeconds, txRange, maxTxPerRound, pairTxWeights, loaded: true,
    };
  } catch (e) {
    warn(`Gagal membaca cluster map ${file}: ${e.message}`);
    return { ...empty, file };
  }
}

function buildConfig(flags) {
  const defaultEnvCandidates = [
    flags.envFile,
    path.join(__dirname, 'stress-test-army.env'),
    '/root/scripts/stress-test-army.env',
  ].filter(Boolean);

  let fileEnv = {};
  for (const candidate of defaultEnvCandidates) {
    if (fs.existsSync(candidate)) {
      fileEnv = parseEnvFile(candidate);
      break;
    }
  }
  const merged = { ...DEFAULTS, ...fileEnv, ...process.env };
  const bool = (v, def) => {
    if (typeof v === 'boolean') return v;
    if (v === undefined || v === '') return def;
    return ['true', '1', 'yes', 'on'].includes(String(v).trim().toLowerCase());
  };
  const num = (v, def) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : def;
  };

  // Auto-fallback KEY_DIR untuk pengujian lokal di Windows bila /root/internal-pk tidak ada
  let keyDir = flags.keyDir || String(merged.KEY_DIR || DEFAULTS.KEY_DIR).trim();
  if (!fs.existsSync(keyDir)) {
    const localSecretDir = path.resolve(__dirname, '..', '_SECRET', 'internal-pk');
    if (fs.existsSync(localSecretDir)) keyDir = localSecretDir;
  }

  let stateDir = String(merged.STATE_DIR || DEFAULTS.STATE_DIR).trim();
  if (process.platform === 'win32' && stateDir.startsWith('/tmp/')) {
    stateDir = path.resolve(__dirname, 'tmp-stress-army-v4');
  }

  // Peta cluster A-H (identik mahawallet-bot). Default: clusters.json di samping script.
  const clusterMapFile = flags.clusterMapFile
    || String(merged.CLUSTER_MAP_FILE || '').trim()
    || path.join(__dirname, 'clusters.json');
  const clusterMap = loadClusterMap(clusterMapFile);

  const enabledTokens = String(merged.ENABLED_TOKENS || DEFAULTS.ENABLED_TOKENS)
    .split(',')
    .map((s) => s.trim())
    .map((s) => {
      const up = s.toUpperCase();
      if (up === 'CC' || up === 'AMULET') return 'CC';
      if (up === 'USDCX') return 'USDCx';
      if (up === 'CBTC') return 'CBTC';
      if (up === 'CETH') return 'cETH';
      return null;
    })
    .filter(Boolean);

  const tokenWeights = { CC: 35, USDCx: 30, CBTC: 25, cETH: 10 };
  for (const part of String(merged.TOKEN_WEIGHTS || DEFAULTS.TOKEN_WEIGHTS).split(',')) {
    const [k, v] = part.split(':').map((x) => x?.trim());
    if (!k || !v) continue;
    const up = k.toUpperCase();
    const canon = up === 'CC' ? 'CC' : up === 'USDCX' ? 'USDCx' : up === 'CBTC' ? 'CBTC' : up === 'CETH' ? 'cETH' : null;
    if (canon && Number.isFinite(Number(v))) tokenWeights[canon] = Math.max(1, Number(v));
  }

  return {
    syncId: String(merged.SYNC_ID).trim(),
    dsoParty: String(merged.DSO_PARTY).trim(),
    validatorParty: String(merged.VALIDATOR_PARTY).trim(),
    validatorNamespace: String(merged.VALIDATOR_PARTY).split('::')[1] || '',
    adminUserId: String(merged.ADMIN_USER_ID).trim(),
    registryOperator: String(merged.REGISTRY_OPERATOR).trim(),
    admins: {
      CC: String(merged.DSO_PARTY).trim(),
      CBTC: String(merged.CBTC_ADMIN).trim(),
      USDCx: String(merged.USDCX_ADMIN).trim(),
      cETH: String(merged.CETH_ADMIN).trim(),
    },
    transferFactoryTid: String(merged.TRANSFER_FACTORY_TID).trim(),
    tokenTpaTid: String(merged.TOKEN_TPA_TID).trim(),

    mahaBeUrl: String(merged.MAHA_BE_URL).trim().replace(/\/+$/, ''),
    mahaBeInternalUrl: String(merged.MAHA_BE_INTERNAL_URL || '').trim().replace(/\/+$/, ''),
    proxyMode: String(merged.PROXY_MODE || 'session').trim().toLowerCase(),
    localAcsFastRead: bool(merged.LOCAL_ACS_FAST_READ, true),

    ledgerHost: String(merged.LEDGER_HOST).trim(),
    validatorHost: String(merged.VALIDATOR_HOST).trim(),
    localResolveIp: String(merged.LOCAL_RESOLVE_IP).trim(),
    keycloakTokenUrl: String(merged.KEYCLOAK_TOKEN_URL).trim(),
    validatorEnvFile: String(merged.VALIDATOR_ENV_FILE).trim(),

    scanUrl: String(merged.SCAN_URL).trim().replace(/\/+$/, ''),
    registryUrl: String(merged.REGISTRY_URL).trim().replace(/\/+$/, ''),
    lighthouseWebUrl: String(merged.LIGHTHOUSE_WEB_URL).trim().replace(/\/+$/, ''),

    keyDir,
    extraKeyDirs: String(merged.EXTRA_KEY_DIRS || '').split(',').map((s) => s.trim()).filter(Boolean),
    partyAllowlistFile: String(merged.PARTY_ALLOWLIST_FILE || '').trim(),
    clusterMapFile: clusterMap.file,
    clusterMap: clusterMap.handleToCluster,   // Map handle -> "A".."H"
    clusters: clusterMap.clusters,            // { A: [handle...], ... }
    clusterTokens: clusterMap.clusterTokens,  // { A: "CBTC", ... }
    clusterMapLoaded: clusterMap.loaded,
    // v3: konfigurasi rotasi multi-cluster (persis mahawallet-bot)
    rotationPairs: clusterMap.rotationPairs,          // [["C","H"], ...] 21 window
    rotationWindowSeconds: clusterMap.rotationWindowSeconds, // 600
    coordTxRange: clusterMap.txRange,                 // [5, 8]
    coordMaxTx: clusterMap.maxTxPerRound,             // 8
    pairTxWeights: clusterMap.pairTxWeights,          // { cc_only:[...], ... }
    role: String(flags.role || merged.ROLE || '').trim().toUpperCase(), // cluster yg dikendalikan proses ini
    stateDir,

    windowSeconds: num(merged.WINDOW_SECONDS, 600),
    targetCcPerRound: flags.targetCc ?? num(merged.TARGET_CC_PER_ROUND, 50.0),
    freeTrafficUsdPerRound: num(merged.FREE_TRAFFIC_USD_PER_ROUND, 6.00),
    maxUsdPerRound: num(merged.MAX_USD_PER_ROUND, 5.85),
    minUsdPerRound: num(merged.MIN_USD_PER_ROUND, 1.65),
    allowPaidTraffic: bool(merged.ALLOW_PAID_TRAFFIC, false),
    windowJitterPct: num(merged.WINDOW_JITTER_PCT, 0.12),
    rampUpHours: flags.rampHours ?? num(merged.RAMP_UP_HOURS, 0),
    rampStartCc: num(merged.RAMP_START_CC, 25.0),
    includeValidatorUsageCc: bool(merged.INCLUDE_VALIDATOR_USAGE_CC, false),

    fallbackCcPerUsdWeight: num(merged.FALLBACK_CC_PER_USD_WEIGHT, 9.55),
    initialAvgTxCostUsd: num(merged.INITIAL_AVG_TX_COST_USD, 0.62),
    trafficUsdPerMb: num(merged.TRAFFIC_USD_PER_MB, 60.0),
    minTxPerRound: num(merged.MIN_TX_PER_ROUND, 3),
    maxTxPerRound: num(merged.MAX_TX_PER_ROUND, 13),
    minGapSeconds: num(merged.MIN_GAP_SECONDS, 18),
    rewardPacerMode: bool(merged.REWARD_PACER_MODE, true),  // v2: pacer reward-adaptif (target CC, isi free, koreksi drift) utk rotasi — ganti weight-target statis

    enabledTokens,
    tokenWeights,
    walletCooldownSeconds: num(merged.WALLET_COOLDOWN_SECONDS, 240),
    maxInputHoldings: num(merged.MAX_INPUT_HOLDINGS, 3),
    acsRefreshEveryWindows: num(merged.ACS_REFRESH_EVERY_WINDOWS, 6),
    acsConcurrency: num(merged.ACS_CONCURRENCY, 6),
    sampleLighthouseCost: bool(merged.SAMPLE_LIGHTHOUSE_COST, true),
    autoSeedEmptyWallets: bool(merged.AUTO_SEED_EMPTY_WALLETS, false),

    // ─── v3: Compliance Guard ──────────────────────────────────────────────────
    complianceGuard: {
      // DIMATIKAN default 2026-12-06: guard sengaja meng-UNMARK ~10% tx (rasio marked/total <94%),
      // tapi metrik "Marker coverage" (markers÷traffic) yg dipakai dashboard justru mau TINGGI
      // (underuse = jelek, cap 103%). Guard menurunkan coverage → dimatikan. Hidupkan lagi via
      // COMPLIANCE_GUARD_ENABLED=true kalau mau tampak "organik" (tidak 100% self-marked).
      enabled: bool(merged.COMPLIANCE_GUARD_ENABLED, false),
      targetRatio: num(merged.COMPLIANCE_TARGET_RATIO, 0.94),
      aimRatio: num(merged.COMPLIANCE_AIM_RATIO, 0.91),
      minSamples: num(merged.COMPLIANCE_MIN_SAMPLES, 8),
      guardToken: String(merged.COMPLIANCE_GUARD_TOKEN || 'auto').trim(),
    },

    // ─── v4: Telegram ──────────────────────────────────────────────────────────
    telegram: {
      enabled: bool(merged.TELEGRAM_ENABLED, false),
      botToken: String(merged.TELEGRAM_BOT_TOKEN || '').trim(),
      chatIds: String(merged.TELEGRAM_CHAT_ID || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      sendEachTx: bool(merged.TELEGRAM_SEND_EACH_TX, true),
      sendWindowSummary: bool(merged.TELEGRAM_SEND_WINDOW_SUMMARY, true),
      combinedWindowCard: bool(merged.TELEGRAM_COMBINED_WINDOW_CARD, true),
    },
    metricsIntervalRounds: num(merged.METRICS_INTERVAL_ROUNDS, 10),
    faEngineSecret: String(merged.FA_ENGINE_SECRET || '').trim(),
    faEngineLeaseTtlSeconds: Math.max(30, Math.floor(num(merged.FA_ENGINE_LEASE_TTL_SECONDS, 180))),
    faEngineHeartbeatSeconds: Math.max(10, Math.floor(num(merged.FA_ENGINE_HEARTBEAT_SECONDS, 45))),
  };
}

// ─── Kriptografi Ed25519 & Derivasi Deterministik Party ID Canton ────────────
export function cantonFingerprintFromRawPub(rawPub32) {
  const purpose = Buffer.alloc(4);
  purpose.writeUInt32BE(HASH_PURPOSE_PUBLIC_KEY_FINGERPRINT, 0);
  return '1220' + crypto.createHash('sha256').update(Buffer.concat([purpose, rawPub32])).digest('hex');
}

export function loadWalletFromDer(derPath, hintOverride = '') {
  const base = path.basename(derPath);
  const hint = hintOverride || base.replace(/-private_key\.der$/, '');
  const derBuf = fs.readFileSync(derPath);
  const privateKey = crypto.createPrivateKey({ key: derBuf, format: 'der', type: 'pkcs8' });
  const spkiDer = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  if (spkiDer.length !== 44 || !spkiDer.subarray(0, 12).equals(ED25519_SPKI_PREFIX)) {
    throw new Error(`Bukan kunci Ed25519 SPKI 44-byte standar: ${derPath}`);
  }
  const rawPub = Buffer.from(spkiDer.subarray(12));
  const fingerprint = cantonFingerprintFromRawPub(rawPub);
  const partyId = `${hint}::${fingerprint}`;
  return {
    hint,
    fingerprint,
    partyId,
    derPath,
    privateKey,
    publicKeyRawB64: rawPub.toString('base64'),
    publicKeyDerB64: Buffer.from(spkiDer).toString('base64'),
  };
}

export function signChallengeUtf8(nonceStr, privateKey) {
  return crypto.sign(null, Buffer.from(nonceStr, 'utf8'), privateKey).toString('base64');
}

export function signPreparedTxHashB64(hashB64, privateKey) {
  return crypto.sign(null, Buffer.from(hashB64, 'base64'), privateKey).toString('base64');
}

export function discoverWallets(cfg) {
  const dirs = [cfg.keyDir, ...cfg.extraKeyDirs].filter((d) => d && fs.existsSync(d));
  if (dirs.length === 0) {
    throw new Error(`Folder key tidak ditemukan: ${cfg.keyDir}`);
  }

  let allowSet = null;
  if (cfg.partyAllowlistFile && fs.existsSync(cfg.partyAllowlistFile)) {
    const lines = fs.readFileSync(cfg.partyAllowlistFile, 'utf8')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('#'));
    allowSet = new Set(lines);
  }

  const byPartyId = new Map();
  let mismatchedTxtCount = 0;

  for (const dir of dirs) {
    const entries = fs.readdirSync(dir).filter((f) => f.endsWith('-private_key.der')).sort();
    for (const file of entries) {
      const fullPath = path.join(dir, file);
      try {
        const w = loadWalletFromDer(fullPath);
        if (cfg.validatorNamespace && w.fingerprint === cfg.validatorNamespace) continue;
        if (allowSet && !allowSet.has(w.partyId) && !allowSet.has(w.hint)) continue;

        const txtPath = path.join(dir, `${w.hint}-party-id.txt`);
        if (fs.existsSync(txtPath)) {
          const recorded = fs.readFileSync(txtPath, 'utf8').trim();
          if (recorded && recorded !== w.partyId) {
            mismatchedTxtCount++;
          }
        }
        if (!byPartyId.has(w.partyId)) {
          byPartyId.set(w.partyId, {
            ...w,
            // v3: cluster A-H dari clusters.json (cocok via handle); null = spare (di luar cluster a-h)
            cluster: (cfg.clusterMap && cfg.clusterMap.get(w.hint)) || null,
            holdings: { CC: [], USDCx: [], CBTC: [], cETH: [] },
            balances: { CC: 0, USDCx: 0, CBTC: 0, cETH: 0 },
            preapprovals: { CC: false, USDCx: false, CBTC: false, cETH: false },
            acsLoaded: false,
            canReadAsOk: true,
            lastSentAtMs: 0,
            lastReceivedFrom: '',
          });
        }
      } catch (e) {
        warn(`Gagal memuat key ${fullPath}: ${e.message}`);
      }
    }
  }

  if (mismatchedTxtCount > 0) {
    warn(`${mismatchedTxtCount} file *-party-id.txt berbeda dari derivasi kunci DER; menggunakan partyId kriptografis dari kunci DER.`);
  }
  return [...byPartyId.values()];
}

// ─── HTTP Client (Keep-Alive + Custom Localhost SNI Resolve untuk Fallback) ──
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 24 });
const httpsStandardAgent = new https.Agent({ keepAlive: true, maxSockets: 24 });

function makePinnedHttpsAgent(resolveIp) {
  return new https.Agent({
    keepAlive: true,
    maxSockets: 16,
    rejectUnauthorized: false,
    lookup: (_hostname, opts, cb) => {
      if (opts && opts.all) return cb(null, [{ address: resolveIp, family: 4 }]);
      return cb(null, resolveIp, 4);
    },
  });
}

function rawRequest(urlStr, { method = 'GET', headers = {}, body = null, timeoutMs = 35000, agent = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const isHttps = u.protocol === 'https:';
    const lib = isHttps ? https : http;
    const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));

    const reqHeaders = {
      Accept: 'application/json',
      'User-Agent': 'maha-stress-army-v4/3.0',
      ...headers,
    };
    if (payload !== null) {
      if (!reqHeaders['Content-Type']) reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = lib.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (isHttps ? 443 : 80),
        path: u.pathname + u.search,
        method,
        headers: reqHeaders,
        servername: u.hostname,
        agent: agent || (isHttps ? httpsStandardAgent : httpAgent),
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch { /* bukan JSON */ }
          resolve({ status: res.statusCode || 0, ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300, text, json });
        });
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timeout setelah ${timeoutMs}ms ke ${u.origin}${u.pathname}`));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

// ─── Klien Infrastruktur: Sesi maha-be + Fallback Admin Token ────────────────
class CantonGateway {
  constructor(cfg) {
    this.cfg = cfg;
    this.pinnedAgent = makePinnedHttpsAgent(cfg.localResolveIp);
    this.sessions = new Map(); // partyId -> { token, expiresAtMs }
    this.adminToken = { token: '', expiresAtMs: 0 };
    this.activeMahaBeUrl = cfg.mahaBeUrl;
  }

  async detectMahaBe() {
    const candidates = [
      this.cfg.mahaBeUrl,
      'https://api.mahawallet.xyz',
      'http://127.0.0.1:3000',
      'http://127.0.0.1:3001',
    ].filter((v, idx, arr) => v && arr.indexOf(v) === idx);

    for (const base of candidates) {
      try {
        const r = await rawRequest(`${base}/health`, { timeoutMs: 4000 });
        if (r.ok && r.json && r.json.ok) {
          this.activeMahaBeUrl = base;
          return { reachable: true, url: base, network: r.json.network };
        }
      } catch { /* lanjut kandidat berikutnya */ }
    }
    return { reachable: false, url: this.cfg.mahaBeUrl, network: null };
  }

  async getSessionToken(wallet, forceRefresh = false) {
    const cached = this.sessions.get(wallet.partyId);
    const now = Date.now();
    if (!forceRefresh && cached && cached.expiresAtMs > now + 90_000) {
      return cached.token;
    }

    const nonceRes = await rawRequest(`${this.activeMahaBeUrl}/session/nonce`, {
      method: 'POST',
      body: { partyId: wallet.partyId },
      timeoutMs: 10000,
    });
    if (!nonceRes.ok || !nonceRes.json?.nonce) {
      throw new Error(`Gagal minta /session/nonce (${nonceRes.status}): ${nonceRes.text.slice(0, 180)}`);
    }

    const nonce = nonceRes.json.nonce;
    const signature = signChallengeUtf8(nonce, wallet.privateKey);
    const tokRes = await rawRequest(`${this.activeMahaBeUrl}/session/token`, {
      method: 'POST',
      body: {
        partyId: wallet.partyId,
        publicKey: wallet.publicKeyRawB64,
        nonce,
        signature,
      },
      timeoutMs: 10000,
    });
    if (!tokRes.ok || !tokRes.json?.token) {
      throw new Error(`Gagal minta /session/token (${tokRes.status}): ${tokRes.text.slice(0, 180)}`);
    }

    const ttlSec = Number(tokRes.json.expiresIn || 900);
    const entry = {
      token: tokRes.json.token,
      expiresAtMs: now + ttlSec * 1000,
    };
    this.sessions.set(wallet.partyId, entry);
    return entry.token;
  }

  readClientSecret() {
    if (process.env.VALIDATOR_AUTH_CLIENT_SECRET) return process.env.VALIDATOR_AUTH_CLIENT_SECRET.trim();
    const envMap = parseEnvFile(this.cfg.validatorEnvFile);
    if (envMap.VALIDATOR_AUTH_CLIENT_SECRET) return envMap.VALIDATOR_AUTH_CLIENT_SECRET;
    const localSecretEnv = path.resolve(__dirname, '..', '_SECRET', 'splice-node', 'docker-compose', 'validator', '.env');
    const localMap = parseEnvFile(localSecretEnv);
    return localMap.VALIDATOR_AUTH_CLIENT_SECRET || '';
  }

  async getAdminToken() {
    const now = Date.now();
    if (this.adminToken.token && this.adminToken.expiresAtMs > now + 45_000) {
      return this.adminToken.token;
    }
    const secret = this.readClientSecret();
    if (!secret) throw new Error(`VALIDATOR_AUTH_CLIENT_SECRET tidak ditemukan di ${this.cfg.validatorEnvFile}`);

    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: 'validator-app-backend',
      client_secret: secret,
      scope: 'daml_ledger_api',
    }).toString();

    const r = await rawRequest(this.cfg.keycloakTokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      timeoutMs: 12000,
    });
    if (!r.ok || !r.json?.access_token) {
      throw new Error(`Keycloak token gagal (${r.status}): ${r.text.slice(0, 180)}`);
    }
    this.adminToken = {
      token: r.json.access_token,
      expiresAtMs: now + Number(r.json.expires_in || 300) * 1000,
    };
    return this.adminToken.token;
  }

  async directLocalLedgerRequest(subPath, { method = 'GET', body = null, timeoutMs = 45000 } = {}) {
    const adminTok = await this.getAdminToken();
    return rawRequest(`https://${this.cfg.ledgerHost}${subPath}`, {
      method,
      headers: { Authorization: `Bearer ${adminTok}` },
      body,
      timeoutMs,
      agent: this.pinnedAgent,
    });
  }

  async ledgerRequest(wallet, subPath, { method = 'GET', body = null, timeoutMs = 60000, preferLocalRead = false } = {}) {
    // Untuk pembacaan massal ACS / ledger-end di maha-vps, gunakan localhost 127.0.0.1 agar instan
    // dan tidak membebani rate-limit nginx (10 req/s) di api.mahawallet.xyz.
    if (preferLocalRead && this.cfg.localAcsFastRead) {
      try {
        const localRes = await this.directLocalLedgerRequest(subPath, { method, body, timeoutMs });
        if (localRes.ok || localRes.status === 403 || localRes.status === 404) return localRes;
      } catch { /* fallback ke maha-be */ }
    }

    if (this.cfg.proxyMode === 'session') {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const bearer = await this.getSessionToken(wallet, attempt > 0);
          const res = await rawRequest(`${this.activeMahaBeUrl}/ledger${subPath}`, {
            method,
            headers: { Authorization: `Bearer ${bearer}` },
            body,
            timeoutMs,
          });
          if (res.status === 401 && attempt === 0) continue;
          // Jika proxy maha-be sedang restart (502/503/504/429), fallback ke ledger lokal
          // (tetap ter-queue oleh modul [fa-watch] maha-be karena commandId maha-tx-*)
          if ([429, 502, 503, 504].includes(res.status)) {
            warn(`maha-be menjawab HTTP ${res.status} pada ${subPath}, fallback aman ke ledger lokal...`);
            return this.directLocalLedgerRequest(subPath, { method, body, timeoutMs });
          }
          return res;
        } catch (e) {
          if (attempt === 1) {
            warn(`Koneksi ke maha-be gagal (${e.message}), fallback aman ke ledger lokal...`);
            return this.directLocalLedgerRequest(subPath, { method, body, timeoutMs });
          }
        }
      }
    }
    if (this.cfg.proxyMode === 'internal' && this.cfg.mahaBeInternalUrl) {
      return rawRequest(`${this.cfg.mahaBeInternalUrl}/ledger${subPath}`, {
        method,
        body,
        timeoutMs,
      });
    }
    // Fallback direct ledger
    return this.directLocalLedgerRequest(subPath, { method, body, timeoutMs });
  }

  async validatorRequest(wallet, subPath, { method = 'GET', body = null, timeoutMs = 35000 } = {}) {
    if (this.cfg.proxyMode === 'session') {
      const bearer = await this.getSessionToken(wallet, false);
      const res = await rawRequest(`${this.activeMahaBeUrl}/validator${subPath}`, {
        method,
        headers: { Authorization: `Bearer ${bearer}` },
        body,
        timeoutMs,
      });
      if (res.ok) return res;
    }
    const adminTok = await this.getAdminToken();
    return rawRequest(`https://${this.cfg.validatorHost}${subPath}`, {
      method,
      headers: { Authorization: `Bearer ${adminTok}` },
      body,
      timeoutMs,
      agent: this.pinnedAgent,
    });
  }

  async registryTransferFactory(adminParty, body) {
    const subPath = `/api/token-standard/v0/registrars/${encodeURIComponent(adminParty)}/registry/transfer-instruction/v1/transfer-factory`;
    // Coba via maha-be /registry terlebih dahulu, lalu fallback langsung ke api.utilities.digitalasset.com
    if (this.cfg.proxyMode === 'session' || this.cfg.proxyMode === 'internal') {
      try {
        const base = this.cfg.proxyMode === 'internal' && this.cfg.mahaBeInternalUrl
          ? this.cfg.mahaBeInternalUrl
          : this.activeMahaBeUrl;
        const r = await rawRequest(`${base}/registry${subPath}`, { method: 'POST', body, timeoutMs: 25000 });
        if (r.ok && r.json?.factoryId) return r;
      } catch { /* fallback ke upstream publik */ }
    }
    return rawRequest(`${this.cfg.registryUrl}${subPath}`, { method: 'POST', body, timeoutMs: 25000 });
  }

  async ensurePartyLedgerRights(partyId) {
    try {
      const adminTok = await this.getAdminToken();
      await rawRequest(`https://${this.cfg.ledgerHost}/v2/users/${encodeURIComponent(this.cfg.adminUserId)}/rights`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminTok}` },
        body: {
          userId: this.cfg.adminUserId,
          rights: [
            { kind: { CanReadAs: { value: { party: partyId } } } },
            { kind: { CanExecuteAs: { value: { party: partyId } } } },
          ],
        },
        timeoutMs: 12000,
        agent: this.pinnedAgent,
      });
      return true;
    } catch {
      return false;
    }
  }

  async fetchLiveRewardMetrics() {
    // 1. Coba dari Scan API resmi (tanpa kuota API key)
    const scanBodies = {
      cached_open_mining_round_contract_ids: [],
      cached_issuing_round_contract_ids: [],
    };
    const urls = [
      `${this.activeMahaBeUrl}/scan/api/scan/v0/open-and-issuing-mining-rounds`,
      `${this.cfg.scanUrl}/api/scan/v0/open-and-issuing-mining-rounds`,
    ];

    for (const url of urls) {
      try {
        const r = await rawRequest(url, { method: 'POST', body: scanBodies, timeoutMs: 12000 });
        if (!r.ok || !r.json) continue;

        const openEntries = Object.values(r.json.open_mining_rounds || {});
        const issuingEntries = Object.values(r.json.issuing_mining_rounds || {});
        if (!openEntries.length && !issuingEntries.length) continue;

        // Ambil ronde terbaru untuk amuletPrice & issuancePerFeaturedAppRewardCoupon
        let amuletPrice = null;
        let roundNum = null;
        for (const item of openEntries) {
          const p = item?.contract?.payload;
          const rn = Number(p?.round?.number ?? 0);
          const ap = Number(p?.amuletPrice ?? 0);
          if (ap > 0 && (roundNum === null || rn >= roundNum)) {
            roundNum = rn;
            amuletPrice = ap;
          }
        }

        let issuancePerCoupon = null;
        let issuingRoundNum = null;
        for (const item of issuingEntries) {
          const p = item?.contract?.payload;
          const rn = Number(p?.round?.number ?? 0);
          const iss = Number(p?.issuancePerFeaturedAppRewardCoupon ?? 0);
          if (iss > 0 && (issuingRoundNum === null || rn >= issuingRoundNum)) {
            issuingRoundNum = rn;
            issuancePerCoupon = iss;
          }
        }

        if (amuletPrice > 0 && issuancePerCoupon > 0) {
          const ccPerUsdWeight = issuancePerCoupon / amuletPrice;
          return {
            source: url.includes('127.0.0.1') ? 'maha-be/scan' : 'canton-scan',
            openRound: roundNum,
            issuingRound: issuingRoundNum,
            amuletPrice,
            issuancePerCoupon,
            ccPerUsdWeight,
          };
        }
      } catch { /* lanjut sumber berikutnya */ }
    }

    // 2. Fallback konservatif bila jaringan Scan lambat
    return {
      source: 'fallback',
      openRound: null,
      issuingRound: null,
      amuletPrice: 0.075,
      issuancePerCoupon: 0.075 * this.cfg.fallbackCcPerUsdWeight,
      ccPerUsdWeight: this.cfg.fallbackCcPerUsdWeight,
    };
  }

  async fetchFaLoopbackStatus() {
    // Cek bila maha-be mengekspos status FA di internal port / loopback
    const bases = [this.cfg.mahaBeInternalUrl, this.activeMahaBeUrl].filter(Boolean);
    const paths = ['/fa/status', '/internal/fa/status', '/api/fa/status'];
    for (const b of bases) {
      for (const p of paths) {
        try {
          const r = await rawRequest(`${b}${p}`, { timeoutMs: 2500 });
          if (r.ok && r.json && typeof r.json === 'object') {
            return { url: `${b}${p}`, data: r.json };
          }
        } catch { /* abaikan */ }
      }
    }
    return null;
  }

  async sendEngineLease(payload) {
    const secret = this.cfg.faEngineSecret;
    if (!secret) return null;
    const base = this.cfg.mahaBeInternalUrl || this.activeMahaBeUrl || this.cfg.mahaBeUrl;
    if (!base) return null;
    try {
      const r = await rawRequest(`${base}/fa/engine-lease`, {
        method: 'POST',
        headers: { 'X-FA-Engine-Secret': secret },
        body: payload,
        timeoutMs: 6000,
      });
      return r.ok ? r.json : null;
    } catch {
      return null;
    }
  }

  async lookupCommittedTxAndRealCost(wallet, offsetBefore, commandId, timeoutSec = 25) {
    const deadline = Date.now() + timeoutSec * 1000;
    const begin = Number(offsetBefore);
    let updateId = null;

    while (Date.now() < deadline) {
      await sleep(1500);
      try {
        const endRes = await this.ledgerRequest(wallet, '/v2/state/ledger-end', { timeoutMs: 8000, preferLocalRead: true });
        const end = Number(endRes.json?.offset ?? 0);
        if (!(end > begin)) continue;

        const res = await this.ledgerRequest(wallet, '/v2/updates', {
          method: 'POST',
          preferLocalRead: true,
          body: {
            beginExclusive: begin,
            endInclusive: end,
            updateFormat: {
              includeTransactions: {
                eventFormat: {
                  filtersByParty: {
                    [wallet.partyId]: {
                      cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }],
                    },
                  },
                  verbose: false,
                },
                transactionShape: 'TRANSACTION_SHAPE_ACS_DELTA',
              },
            },
          },
          timeoutMs: 12000,
        });
        if (res.ok && res.json) {
          const items = Array.isArray(res.json)
            ? res.json
            : (res.json.updates || res.json.updateEntries || []);
          for (const it of items) {
            const u = it?.update;
            if (!u || 'OffsetCheckpoint' in u) continue;
            const tx = u?.Transaction?.value || it?.transaction || {};
            if (tx.commandId === commandId && typeof tx.updateId === 'string' && tx.updateId) {
              updateId = tx.updateId;
              const paidBytes = Number(tx.paidTrafficCost ?? 0);
              if (paidBytes > 0) {
                return { updateId, realCostUsd: (paidBytes / 1_000_000) * this.cfg.trafficUsdPerMb, paidBytes };
              }
              break;
            }
          }
        }
      } catch { /* lanjut polling */ }
      if (updateId) break;
    }

    if (!updateId || !this.cfg.sampleLighthouseCost) {
      return { updateId, realCostUsd: null };
    }

    // Tunggu beberapa detik agar indexer Lighthouse mencatat traffic_summary
    await sleep(6000);
    try {
      const lh = await rawRequest(`${this.cfg.lighthouseWebUrl}/transactions/${encodeURIComponent(updateId)}`, {
        timeoutMs: 10000,
      });
      if (lh.ok && lh.json) {
        const directUsd = Number(lh.json?.transaction?.traffic_cost?.cost_usd);
        if (Number.isFinite(directUsd) && directUsd > 0) {
          return { updateId, realCostUsd: directUsd };
        }
        const bytes = Number(
          lh.json?.events?.[0]?.verdict?.traffic_summary?.total_traffic_cost
          ?? lh.json?.verdict?.traffic_summary?.total_traffic_cost
          ?? 0,
        );
        if (bytes > 0) {
          const usd = (bytes / 1_000_000) * this.cfg.trafficUsdPerMb;
          return { updateId, realCostUsd: usd };
        }
      }
    } catch { /* abaikan bila Lighthouse sibuk */ }
    return { updateId, realCostUsd: null };
  }
}

// ─── Pembacaan ACS Satu Panggilan per Wallet (Saldo + UTXO + Preapproval) ───
async function refreshWalletAcs(gw, cfg, wallet, sharedOffset = null) {
  let offset = sharedOffset;
  if (offset == null) {
    const endRes = await gw.ledgerRequest(wallet, '/v2/state/ledger-end', { timeoutMs: 12000, preferLocalRead: true });
    if (!endRes.ok || endRes.json?.offset == null) {
      throw new Error(`ledger-end gagal untuk ${wallet.hint} (${endRes.status})`);
    }
    offset = endRes.json.offset;
  }

  let acsRes = await gw.ledgerRequest(wallet, '/v2/state/active-contracts', {
    method: 'POST',
    preferLocalRead: true,
    body: {
      activeAtOffset: Number(offset),
      eventFormat: {
        filtersByParty: {
          [wallet.partyId]: {
            cumulative: [
              { identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } },
            ],
          },
        },
        verbose: true,
      },
    },
    timeoutMs: 30000,
  });

  // Bila gagal karena CanReadAs belum diberikan pada party baru, perbaiki otomatis 1x
  if ((acsRes.status === 403 || acsRes.status === 404) && !wallet.acsLoaded) {
    const fixed = await gw.ensurePartyLedgerRights(wallet.partyId);
    if (fixed) {
      acsRes = await gw.ledgerRequest(wallet, '/v2/state/active-contracts', {
        method: 'POST',
        body: {
          activeAtOffset: Number(offset),
          eventFormat: {
            filtersByParty: {
              [wallet.partyId]: {
                cumulative: [
                  { identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } },
                ],
              },
            },
            verbose: true,
          },
        },
        timeoutMs: 30000,
      });
    }
  }

  if (!acsRes.ok) {
    wallet.canReadAsOk = false;
    throw new Error(`ACS gagal untuk ${wallet.hint} (${acsRes.status}): ${acsRes.text.slice(0, 140)}`);
  }

  const rawList = Array.isArray(acsRes.json) ? acsRes.json : (acsRes.json?.activeContracts || []);
  const holdings = { CC: [], USDCx: [], CBTC: [], cETH: [] };
  const preapprovals = { CC: false, USDCx: false, CBTC: false, cETH: false };

  for (const item of rawList) {
    const ev = item?.contractEntry?.JsActiveContract?.createdEvent;
    if (!ev) continue;
    const tid = String(ev.templateId || '');
    const args = ev.createArgument || {};

    // 1. Holding CC (Splice.Amulet:Amulet, bukan LockedAmulet)
    if (tid.endsWith(':Splice.Amulet:Amulet')) {
      if (args.owner && args.owner !== wallet.partyId) continue;
      const amt = parseFloat(args?.amount?.initialAmount ?? '0');
      if (amt > 0) holdings.CC.push({ cid: ev.contractId, amt });
      continue;
    }

    // 2. Holding Token Registry CIP-0056 (USDCx / CBTC / cETH)
    if (tid.includes('Holding:Holding')) {
      if (args.owner !== wallet.partyId) continue;
      if (args.lock != null) continue;
      const instId = String(args?.instrument?.id ?? '');
      const sourceAdmin = String(args?.instrument?.source ?? args?.registrar ?? '');
      const amt = parseFloat(args?.amount ?? '0');
      if (!(amt > 0)) continue;

      if (instId === 'USDCx' && sourceAdmin === cfg.admins.USDCx) holdings.USDCx.push({ cid: ev.contractId, amt });
      else if (instId === 'CBTC' && sourceAdmin === cfg.admins.CBTC) holdings.CBTC.push({ cid: ev.contractId, amt });
      else if (instId === 'cETH' && sourceAdmin === cfg.admins.cETH) holdings.cETH.push({ cid: ev.contractId, amt });
      continue;
    }

    // 3. Preapproval CC (Splice.AmuletRules:TransferPreapproval)
    if (tid.includes('Splice.AmuletRules:TransferPreapproval')) {
      if (args.receiver === wallet.partyId) preapprovals.CC = true;
      continue;
    }

    // 4. Preapproval Token Registry (Utility.Registry...TransferPreapproval)
    if (tid.includes('TransferPreapproval:TransferPreapproval')) {
      if (args.receiver !== wallet.partyId) continue;
      if (args.operator && args.operator !== cfg.registryOperator) continue;
      const admin = String(args.instrumentAdmin || '');
      if (admin === cfg.admins.USDCx) preapprovals.USDCx = true;
      else if (admin === cfg.admins.CBTC) preapprovals.CBTC = true;
      else if (admin === cfg.admins.cETH) preapprovals.cETH = true;
    }
  }

  for (const sym of ['CC', 'USDCx', 'CBTC', 'cETH']) {
    holdings[sym].sort((a, b) => a.amt - b.amt);
    wallet.holdings[sym] = holdings[sym];
    wallet.balances[sym] = holdings[sym].reduce((s, h) => s + h.amt, 0);
    wallet.preapprovals[sym] = preapprovals[sym];
  }
  wallet.acsLoaded = true;
  wallet.canReadAsOk = true;
}

function applyAcsEventsToWallets(cfg, walletMap, rawList) {
  for (const item of rawList) {
    const ev = item?.contractEntry?.JsActiveContract?.createdEvent;
    if (!ev) continue;
    const tid = String(ev.templateId || '');
    const args = ev.createArgument || {};

    // 1. Holding CC (Splice.Amulet:Amulet)
    if (tid.endsWith(':Splice.Amulet:Amulet')) {
      const owner = String(args.owner || '');
      const w = walletMap.get(owner);
      if (!w) continue;
      const amt = parseFloat(args?.amount?.initialAmount ?? '0');
      if (amt > 0) w.holdings.CC.push({ cid: ev.contractId, amt });
      continue;
    }

    // 2. Holding Token Registry CIP-0056 (USDCx / CBTC / cETH)
    if (tid.includes('Holding:Holding')) {
      if (args.lock != null) continue;
      const owner = String(args.owner || '');
      const w = walletMap.get(owner);
      if (!w) continue;
      const instId = String(args?.instrument?.id ?? '');
      const sourceAdmin = String(args?.instrument?.source ?? args?.registrar ?? '');
      const amt = parseFloat(args?.amount ?? '0');
      if (!(amt > 0)) continue;

      if (instId === 'USDCx' && sourceAdmin === cfg.admins.USDCx) w.holdings.USDCx.push({ cid: ev.contractId, amt });
      else if (instId === 'CBTC' && sourceAdmin === cfg.admins.CBTC) w.holdings.CBTC.push({ cid: ev.contractId, amt });
      else if (instId === 'cETH' && sourceAdmin === cfg.admins.cETH) w.holdings.cETH.push({ cid: ev.contractId, amt });
      continue;
    }

    // 3. Preapproval CC (Splice.AmuletRules:TransferPreapproval)
    if (tid.includes('Splice.AmuletRules:TransferPreapproval')) {
      const w = walletMap.get(String(args.receiver || ''));
      if (w) w.preapprovals.CC = true;
      continue;
    }

    // 4. Preapproval Token Registry (Utility.Registry...TransferPreapproval)
    if (tid.includes('TransferPreapproval:TransferPreapproval')) {
      const w = walletMap.get(String(args.receiver || ''));
      if (!w) continue;
      if (args.operator && args.operator !== cfg.registryOperator) continue;
      const admin = String(args.instrumentAdmin || '');
      if (admin === cfg.admins.USDCx) w.preapprovals.USDCx = true;
      else if (admin === cfg.admins.CBTC) w.preapprovals.CBTC = true;
      else if (admin === cfg.admins.cETH) w.preapprovals.cETH = true;
    }
  }
}

function finalizeWalletHoldings(w) {
  for (const sym of ['CC', 'USDCx', 'CBTC', 'cETH']) {
    w.holdings[sym].sort((a, b) => a.amt - b.amt);
    w.balances[sym] = w.holdings[sym].reduce((s, h) => s + h.amt, 0);
  }
  w.acsLoaded = true;
  w.canReadAsOk = true;
}

async function refreshAllWallets(gw, cfg, wallets) {
  if (!wallets.length) return;
  let sharedOffset = null;
  try {
    const r = await gw.ledgerRequest(wallets[0], '/v2/state/ledger-end', { timeoutMs: 12000, preferLocalRead: true });
    if (r.ok && r.json?.offset != null) sharedOffset = Number(r.json.offset);
  } catch { /* tiap wallet ambil sendiri */ }

  // Mode super-cepat via ledger lokal maha-vps: gabungkan 40 party sekaligus dalam 1 panggilan filtersByParty!
  if (cfg.localAcsFastRead && sharedOffset != null) {
    let batchOk = 0;
    const chunkSize = 40;
    const fetchChunk = async (chunk) => {
      if (!chunk.length) return;
      const filtersByParty = {};
      for (const w of chunk) {
        w.holdings = { CC: [], USDCx: [], CBTC: [], cETH: [] };
        w.balances = { CC: 0, USDCx: 0, CBTC: 0, cETH: 0 };
        w.preapprovals = { CC: false, USDCx: false, CBTC: false, cETH: false };
        filtersByParty[w.partyId] = {
          cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }],
        };
      }
      const res = await gw.directLocalLedgerRequest('/v2/state/active-contracts', {
        method: 'POST',
        body: { activeAtOffset: sharedOffset, eventFormat: { filtersByParty, verbose: true } },
        timeoutMs: 35000,
      });
      if (res.ok) {
        const rawList = Array.isArray(res.json) ? res.json : (res.json?.activeContracts || []);
        const map = new Map(chunk.map((w) => [w.partyId, w]));
        applyAcsEventsToWallets(cfg, map, rawList);
        for (const w of chunk) {
          finalizeWalletHoldings(w);
          batchOk++;
        }
        return;
      }
      // Jika ada 1 party di dalam chunk yg belum punya CanReadAs (403/404), bagi dua chunk-nya
      if (chunk.length === 1) {
        const single = chunk[0];
        await gw.ensurePartyLedgerRights(single.partyId);
        try {
          await refreshWalletAcs(gw, cfg, single, sharedOffset);
          batchOk++;
        } catch (e) {
          single.canReadAsOk = false;
          warn(`Skip ACS ${single.hint}: ${e.message}`);
        }
        return;
      }
      const mid = Math.floor(chunk.length / 2);
      await fetchChunk(chunk.slice(0, mid));
      await fetchChunk(chunk.slice(mid));
    };

    try {
      for (let i = 0; i < wallets.length; i += chunkSize) {
        await fetchChunk(wallets.slice(i, i + chunkSize));
      }
      log(`Sinkronisasi cepat ACS selesai: ${batchOk}/${wallets.length} wallet aktif.`);
      return;
    } catch (e) {
      warn(`Batch ACS lokal gagal (${e.message}), fallback ke per-wallet...`);
    }
  }

  let idx = 0;
  let okCount = 0;
  let failCount = 0;

  async function worker() {
    while (idx < wallets.length) {
      const w = wallets[idx++];
      try {
        await refreshWalletAcs(gw, cfg, w, sharedOffset);
        okCount++;
      } catch (e) {
        failCount++;
        if (failCount <= 5) warn(`Skip ACS ${w.hint}: ${e.message}`);
      }
    }
  }

  const workers = Array.from({ length: Math.min(cfg.acsConcurrency, wallets.length) }, () => worker());
  await Promise.all(workers);
  log(`Sinkronisasi ACS selesai: ${okCount}/${wallets.length} wallet aktif (${failCount} dilewati).`);
}

// ─── Pemilih Pasangan Pengirim/Penerima, Token, & Nominal Pintar ─────────────
function summarizeTokenPools(cfg, wallets) {
  const summary = {};
  for (const sym of cfg.enabledTokens) {
    const rule = TOKEN_RULES[sym];
    const spendableSenders = wallets.filter(
      (w) => w.acsLoaded && w.canReadAsOk && w.balances[sym] >= rule.minSend + rule.minReserve,
    );
    const directReceivers = wallets.filter(
      (w) => w.acsLoaded && w.canReadAsOk && (w.preapprovals[sym] || w.balances[sym] > 0),
    );
    const totalBalance = wallets.reduce((s, w) => s + (w.balances[sym] || 0), 0);
    const totalUtxos = wallets.reduce((s, w) => s + (w.holdings[sym]?.length || 0), 0);
    const minPoolBalance = (rule.minSend + rule.minReserve) * 4;
    summary[sym] = {
      symbol: sym,
      sendersCount: spendableSenders.length,
      receiversCount: directReceivers.length,
      totalBalance,
      totalUtxos,
      ready: spendableSenders.length >= 2 && directReceivers.length >= 2 && totalBalance >= minPoolBalance,
    };
  }
  return summary;
}

function weightedChoice(items, weightFn) {
  const weights = items.map((it) => Math.max(0, Number(weightFn(it)) || 0));
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return items[Math.floor(Math.random() * items.length)];
  let r = Math.random() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

function chooseTransferPlan(cfg, wallets, nowMs) {
  const pools = summarizeTokenPools(cfg, wallets);
  const readyTokens = cfg.enabledTokens.filter((sym) => pools[sym]?.ready);
  if (readyTokens.length === 0) return null;

  const chosenToken = weightedChoice(readyTokens, (sym) => cfg.tokenWeights[sym] || 10);
  const rule = TOKEN_RULES[chosenToken];

  // Kandidat pengirim: saldo >= minSend + minReserve, utamakan yg sudah lepas cooldown
  const allEligibleSenders = wallets.filter(
    (w) => w.acsLoaded && w.canReadAsOk && w.balances[chosenToken] >= rule.minSend + rule.minReserve,
  );
  const cooledSenders = allEligibleSenders.filter(
    (w) => nowMs - w.lastSentAtMs >= cfg.walletCooldownSeconds * 1000,
  );
  const senderPool = cooledSenders.length > 0 ? cooledSenders : allEligibleSenders;

  // Bobot pengirim: makin besar saldo di atas minSend, makin sering dipilih
  const sender = weightedChoice(senderPool, (w) => {
    const excess = Math.max(0.0000001, w.balances[chosenToken] - rule.minReserve);
    return Math.sqrt(excess);
  });

  // Kandidat penerima: bukan pengirim, tidak baru saja mengirim ke sender (anti ping-pong), punya TPA aktif
  const allDirectReceivers = wallets.filter(
    (w) =>
      w.partyId !== sender.partyId
      && w.acsLoaded
      && w.canReadAsOk
      && w.preapprovals[chosenToken],
  );
  // Fallback bila deteksi template TPA berbeda versi paket: izinkan wallet yg sudah terbukti memegang token tsb
  const fallbackReceivers = allDirectReceivers.length > 0
    ? allDirectReceivers
    : wallets.filter((w) => w.partyId !== sender.partyId && w.acsLoaded && w.balances[chosenToken] > 0);

  if (fallbackReceivers.length === 0) return null;

  const nonPingPong = fallbackReceivers.filter((w) => w.partyId !== sender.lastReceivedFrom);
  const candidateReceivers = nonPingPong.length > 0 ? nonPingPong : fallbackReceivers;

  // Pisahkan wallet yg sudah punya saldo vs wallet kosong (untuk kontrol penyebaran dana)
  const fundedReceivers = candidateReceivers.filter((w) => w.balances[chosenToken] > 0);
  const emptyReceivers = candidateReceivers.filter((w) => w.balances[chosenToken] === 0);

  let receiverPool = fundedReceivers.length > 0 ? fundedReceivers : candidateReceivers;
  if (cfg.autoSeedEmptyWallets && emptyReceivers.length > 0 && Math.random() < 0.15) {
    receiverPool = emptyReceivers;
  }

  // Bobot penerima: utamakan saldo lebih rendah agar likuiditas merata & tidak ada wallet kehabisan saldo
  const maxBalInPool = Math.max(...receiverPool.map((w) => w.balances[chosenToken]), rule.maxSend);
  const receiver = weightedChoice(receiverPool, (w) => {
    return (maxBalInPool - w.balances[chosenToken]) + rule.minSend * 1.5;
  });

  // Hitung nominal kirim yg organik (18% - 38% dari saldo bebas, dijepit ke [minSend, maxSend])
  const spendable = Math.max(0, sender.balances[chosenToken] - rule.minReserve);
  const dynamicCap = Math.min(rule.maxSend, spendable * (0.18 + Math.random() * 0.20));
  const hi = Math.max(rule.minSend, dynamicCap);
  const rawAmt = rule.minSend + Math.random() * Math.max(0, hi - rule.minSend);
  const dec = rule.decimals[Math.floor(Math.random() * rule.decimals.length)];
  const rounded = Math.min(spendable, Math.max(rule.minSend, Number(rawAmt.toFixed(dec))));
  const amountStr = rounded.toFixed(10); // Standar Numeric(10) Daml / Token Standard

  return { token: chosenToken, sender, receiver, amountNum: rounded, amountStr };
}

function selectInputHoldings(holdings, amountNum, maxInputs) {
  if (!holdings || holdings.length === 0) return null;
  // Jika UTXO mulai banyak (> 3), gabungkan mulai dari yg terkecil agar UTXO tetap ramping
  const sorted = [...holdings].sort((a, b) => a.amt - b.amt);
  const selected = [];
  let sum = 0;

  for (const h of sorted) {
    selected.push(h.cid);
    sum += h.amt;
    if (sum >= amountNum && (holdings.length <= 3 || selected.length >= Math.min(2, maxInputs))) {
      break;
    }
    if (selected.length >= maxInputs && sum >= amountNum) break;
  }

  // Bila pilih dari terkecil dalam batas maxInputs belum cukup, pilih dari terbesar
  if (sum < amountNum) {
    const desc = [...holdings].sort((a, b) => b.amt - a.amt);
    selected.length = 0;
    sum = 0;
    for (const h of desc) {
      selected.push(h.cid);
      sum += h.amt;
      if (sum >= amountNum) break;
    }
  }
  if (sum + 1e-12 < amountNum) return null;
  return selected;
}

// ─── Eksekutor Satu Transaksi Multi-Token Melalui maha-be ────────────────────
function buildMetaValues(tokenSymbol) {
  // Sesuai maha-fe/src/lib/transferMemo.ts: CBTC memakai maha/venue=maha, lainnya kosong
  if (tokenSymbol === 'CBTC') return { 'maha/venue': 'maha' };
  return {};
}

async function executeOneTransfer(gw, cfg, plan, { dryRun = false, verifyCommit = false, unmarked = false } = {}) {
  const { token, sender, receiver, amountNum, amountStr } = plan;
  // v3: tx "unmarked" (Compliance Guard) disubmit langsung ke ledger lokal 127.0.0.1,
  // bukan lewat proxy maha-be, sehingga hook FA tidak menangkapnya jadi marker/coupon.
  const submitLedger = (subPath, opts) => unmarked
    ? gw.directLocalLedgerRequest(subPath, opts)
    : gw.ledgerRequest(sender, subPath, opts);

  // Segarkan ACS pengirim tepat sebelum kirim agar contractId selalu segar
  await refreshWalletAcs(gw, cfg, sender);
  const inputCids = selectInputHoldings(sender.holdings[token], amountNum, cfg.maxInputHoldings);
  if (!inputCids) {
    return { ok: false, reason: 'insufficient_holdings_after_refresh', retryable: true };
  }

  const reqAtDate = new Date(Date.now() - 60_000); // Mundur 60s agar aman dari selisih jam ledger
  const execBeforeDate = new Date(Date.now() + 3600_000);
  const reqAtIso = token === 'CC' ? reqAtDate.toISOString() : reqAtDate.toISOString().replace(/\.\d+Z$/, 'Z');
  const execBeforeIso = token === 'CC' ? execBeforeDate.toISOString() : execBeforeDate.toISOString().replace(/\.\d+Z$/, 'Z');

  const expectedAdmin = cfg.admins[token];
  const instrumentId = { admin: expectedAdmin, id: TOKEN_RULES[token].instrumentId };
  const metaValues = buildMetaValues(token);

  const tfReqBody = {
    choiceArguments: {
      expectedAdmin,
      transfer: {
        sender: sender.partyId,
        receiver: receiver.partyId,
        amount: amountStr,
        instrumentId,
        requestedAt: reqAtIso,
        executeBefore: execBeforeIso,
        inputHoldingCids: inputCids,
        meta: { values: metaValues },
      },
      extraArgs: { context: { values: {} }, meta: { values: {} } },
    },
    excludeDebugFields: true,
  };

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      transferKind: 'direct',
      inputCount: inputCids.length,
      estimatedCostUsd: cfg.initialAvgTxCostUsd,
      commandId: `dryrun-${token.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`,
    };
  }

  // 1. Ambil TransferFactory context (CC via validator scan-proxy, CIP-56 via Utility Registry)
  let tfRes;
  if (token === 'CC') {
    tfRes = await gw.validatorRequest(
      sender,
      '/v0/scan-proxy/registry/transfer-instruction/v1/transfer-factory',
      { method: 'POST', body: tfReqBody, timeoutMs: 25000 },
    );
  } else {
    tfRes = await gw.registryTransferFactory(expectedAdmin, tfReqBody);
  }

  if (!tfRes.ok || !tfRes.json?.factoryId) {
    return {
      ok: false,
      reason: `transfer_factory_failed_${tfRes.status}: ${tfRes.text.slice(0, 180)}`,
      retryable: true,
    };
  }

  const tfData = tfRes.json;
  const transferKind = String(tfData.transferKind || 'direct');
  // PROTEKSI DANA NYANGKUT: tolak bila bukan 'direct' (receiver belum punya preapproval aktif)
  if (transferKind.toLowerCase() !== 'direct') {
    receiver.preapprovals[token] = false;
    return {
      ok: false,
      reason: `receiver_not_preapproved_got_${transferKind}`,
      retryable: true,
    };
  }

  const contextValues = tfData?.choiceContext?.choiceContextData?.values ?? {};
  const disclosedRaw = tfData?.choiceContext?.disclosedContracts ?? tfData?.disclosedContracts ?? [];
  const disclosedContracts = disclosedRaw.map((d) => ({
    templateId: d.templateId,
    contractId: d.contractId,
    createdEventBlob: d.createdEventBlob,
  }));

  let offsetBefore = null;
  if (verifyCommit) {
    const endRes = await gw.ledgerRequest(sender, '/v2/state/ledger-end', { timeoutMs: 10000 });
    offsetBefore = endRes.json?.offset ?? null;
  }

  // 2. Prepare transaksi. Prefix commandId "maha-tx-" memicu hook FA di maha-be ([fa-watch]);
  //    untuk tx guard dipakai prefix "guard-tx-" agar walau fallback fa-watch jalan pun tidak ke-queue marker.
  const commandId = `${unmarked ? 'guard' : 'maha'}-tx-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const prepareBody = {
    userId: cfg.adminUserId,
    commandId,
    actAs: [sender.partyId],
    synchronizerId: cfg.syncId,
    packageIdSelectionPreference: [],
    deduplicationPeriod: { Empty: {} },
    commands: [
      {
        ExerciseCommand: {
          templateId: cfg.transferFactoryTid,
          contractId: tfData.factoryId,
          choice: 'TransferFactory_Transfer',
          choiceArgument: {
            expectedAdmin,
            transfer: {
              sender: sender.partyId,
              receiver: receiver.partyId,
              amount: amountStr,
              instrumentId,
              requestedAt: reqAtIso,
              executeBefore: execBeforeIso,
              inputHoldingCids: inputCids,
              meta: { values: metaValues },
            },
            extraArgs: {
              context: { values: contextValues },
              meta: { values: {} },
            },
          },
        },
      },
    ],
    disclosedContracts,
  };

  const prepRes = await submitLedger('/v2/interactive-submission/prepare', {
    method: 'POST',
    body: prepareBody,
    timeoutMs: 45000,
  });
  if (!prepRes.ok || !prepRes.json?.preparedTransaction || !prepRes.json?.preparedTransactionHash) {
    return {
      ok: false,
      reason: `prepare_failed_${prepRes.status}: ${prepRes.text.slice(0, 200)}`,
      retryable: true,
    };
  }

  // Estimasi ukuran traffic Canton dari ukuran blob preparedTransaction + overhead amplop/verdict
  const prepBytes = Buffer.from(prepRes.json.preparedTransaction, 'base64').length;
  // Di Canton mainnet, total_traffic_cost rata-rata ~10.3 KB untuk preparedTransaction ~36 KB (~0.28x - 0.31x)
  // atau sekitar $0.52 (1 input) s/d $0.74 (2-3 input).
  const estimatedBytes = Math.max(8400, Math.min(13800, Math.round(7800 + inputCids.length * 1450 + prepBytes * 0.03)));
  const estimatedCostUsd = (estimatedBytes / 1_000_000) * cfg.trafficUsdPerMb;

  // 3. Sign hash menggunakan Ed25519 private key pengirim
  const signature = signPreparedTxHashB64(prepRes.json.preparedTransactionHash, sender.privateKey);

  // 4. Execute transaksi. Lewat maha-be -> memicu hook execute -> queueFaMarker (tx marked);
  //    bila unmarked -> langsung ke ledger lokal, tanpa marker (Compliance Guard).
  const execBody = {
    userId: cfg.adminUserId,
    submissionId: crypto.randomUUID(),
    preparedTransaction: prepRes.json.preparedTransaction,
    partySignatures: {
      signatures: [
        {
          party: sender.partyId,
          signatures: [
            {
              format: 'SIGNATURE_FORMAT_CONCAT',
              signature,
              signedBy: sender.fingerprint,
              signingAlgorithmSpec: 'SIGNING_ALGORITHM_SPEC_ED25519',
            },
          ],
        },
      ],
    },
    deduplicationPeriod: { Empty: {} },
    hashingSchemeVersion: prepRes.json.hashingSchemeVersion,
  };

  const execRes = await submitLedger('/v2/interactive-submission/execute', {
    method: 'POST',
    body: execBody,
    timeoutMs: 60000,
  });
  if (!execRes.ok) {
    return {
      ok: false,
      reason: `execute_failed_${execRes.status}: ${execRes.text.slice(0, 200)}`,
      retryable: false,
    };
  }

  // Update estimasi lokal saldo & cooldown
  sender.lastSentAtMs = Date.now();
  receiver.lastReceivedFrom = sender.partyId;
  sender.balances[token] = Math.max(0, sender.balances[token] - amountNum);
  receiver.balances[token] += amountNum;

  let commitInfo = { updateId: null, realCostUsd: null };
  if (verifyCommit && offsetBefore != null) {
    commitInfo = await gw.lookupCommittedTxAndRealCost(sender, offsetBefore, commandId, 25);
  }

  return {
    ok: true,
    transferKind,
    commandId,
    marked: !unmarked,
    inputCount: inputCids.length,
    estimatedCostUsd,
    realCostUsd: commitInfo.realCostUsd,
    updateId: commitInfo.updateId,
  };
}

// ─── Adaptive Free-Traffic & 50-CC Target Pacer (Inti Optimasi Reward) ───────
export class AdaptiveRewardPacer {
  constructor(cfg, statePath) {
    this.cfg = cfg;
    this.statePath = statePath;
    this.state = {
      startedAtMs: Date.now(),
      windowsCompleted: 0,
      totalTxSent: 0,
      totalBurnUsd: 0,
      totalEstimatedCc: 0,
      cumulativeCcError: 0, // Positif = kurang dari target, negatif = kelebihan dari target
      avgTxCostUsd: cfg.initialAvgTxCostUsd,
      lastCcPerUsdWeight: cfg.fallbackCcPerUsdWeight,
    };
    this.loadState();
  }

  loadState() {
    if (!this.statePath || !fs.existsSync(this.statePath)) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      if (saved && typeof saved === 'object') {
        this.state = { ...this.state, ...saved };
      }
    } catch { /* mulai dari state bersih */ }
  }

  saveState() {
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const tmp = `${this.statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
      fs.renameSync(tmp, this.statePath);
    } catch { /* non-fatal */ }
  }

  effectiveTargetCc(nowMs = Date.now()) {
    if (!(this.cfg.rampUpHours > 0)) return this.cfg.targetCcPerRound;
    const elapsedHours = Math.max(0, (nowMs - this.state.startedAtMs) / 3_600_000);
    if (elapsedHours >= this.cfg.rampUpHours) return this.cfg.targetCcPerRound;
    const frac = elapsedHours / this.cfg.rampUpHours;
    return this.cfg.rampStartCc + frac * (this.cfg.targetCcPerRound - this.cfg.rampStartCc);
  }

  effectiveCcPerUsd(liveCcPerUsdWeight) {
    const base = liveCcPerUsdWeight > 0 ? liveCcPerUsdWeight : this.state.lastCcPerUsdWeight;
    // Jika user ingin menghitung bonus ValidatorRewardCoupon (~1.6 CC per $1 burn)
    return this.cfg.includeValidatorUsageCc ? base + 1.60 : base;
  }

  planWindow(liveCcPerUsdWeight, organicUsdAlreadyInWindow = 0, nowMs = Date.now()) {
    const ccRate = this.effectiveCcPerUsd(liveCcPerUsdWeight);
    this.state.lastCcPerUsdWeight = liveCcPerUsdWeight > 0 ? liveCcPerUsdWeight : this.state.lastCcPerUsdWeight;

    const baseTargetCc = this.effectiveTargetCc(nowMs);
    // Koreksi drift lembut (maks ±6 CC per window) agar rata-rata jangka panjang tepat di 50 CC
    const driftCorrectionCc = Math.max(-6.0, Math.min(6.0, this.state.cumulativeCcError * 0.35));
    const jitterFactor = 1 + (Math.random() * 2 - 1) * this.cfg.windowJitterPct;
    const desiredWindowCc = (baseTargetCc + driftCorrectionCc) * jitterFactor;

    let desiredTotalUsd = desiredWindowCc / ccRate;

    // Plafon Free Traffic ($6.00/ronde, default aman $5.85/ronde) kecuali ALLOW_PAID_TRAFFIC=true
    const ceilingUsd = this.cfg.allowPaidTraffic
      ? Math.max(this.cfg.maxUsdPerRound, (this.cfg.targetCcPerRound * 1.25) / ccRate)
      : Math.min(this.cfg.freeTrafficUsdPerRound * 0.98, this.cfg.maxUsdPerRound);

    desiredTotalUsd = Math.max(this.cfg.minUsdPerRound, Math.min(ceilingUsd, desiredTotalUsd));

    // Kurangi bila sudah ada burn organik user asli pada window ini
    const armyBudgetUsd = Math.max(0, desiredTotalUsd - Math.max(0, organicUsdAlreadyInWindow));
    const estTxNeeded = Math.max(
      armyBudgetUsd > 0 ? this.cfg.minTxPerRound : 0,
      Math.min(this.cfg.maxTxPerRound, Math.round(armyBudgetUsd / this.state.avgTxCostUsd)),
    );

    return {
      baseTargetCc,
      ccRate,
      desiredTotalUsd,
      armyBudgetUsd,
      ceilingUsd,
      estTxNeeded,
      freeTrafficUtilPct: (desiredTotalUsd / this.cfg.freeTrafficUsdPerRound) * 100,
      projectedCc: desiredTotalUsd * ccRate,
    };
  }

  recordTxCost(costUsd, isRealLighthouse = false) {
    if (!(costUsd > 0)) return;
    const alpha = isRealLighthouse ? 0.25 : 0.08;
    this.state.avgTxCostUsd = (1 - alpha) * this.state.avgTxCostUsd + alpha * costUsd;
  }

  finishWindow({ burnUsd, txCount, baseTargetCc, ccRate }) {
    const earnedCcEst = burnUsd * ccRate;
    this.state.windowsCompleted += 1;
    this.state.totalTxSent += txCount;
    this.state.totalBurnUsd += burnUsd;
    this.state.totalEstimatedCc += earnedCcEst;

    // Simpan error kumulatif (dibatasi agar tidak menumpuk berlebihan bila sempat pause)
    this.state.cumulativeCcError = Math.max(
      -25.0,
      Math.min(25.0, this.state.cumulativeCcError + (baseTargetCc - earnedCcEst)),
    );
    this.saveState();
    return {
      earnedCcEst,
      lifetimeAvgCcPerRound: this.state.totalEstimatedCc / this.state.windowsCompleted,
      lifetimeAvgUsdPerRound: this.state.totalBurnUsd / this.state.windowsCompleted,
    };
  }
}

// ─── v3: Compliance Guard — jaga rasio marker tetap < 94% (Featured App Guidance) ─
// Pengendali rasio adaptif satu-proses. Mayoritas tx disubmit via maha-be (jadi marker/
// AppRewardCoupon). Sebagian kecil disisipkan sebagai tx "unmarked" (langsung ke ledger
// lokal, bypass maha-be) agar rasio marker tidak pernah menembus 94%. Diadaptasi dari
// compute_coordinated_pair_plan di mahawallet-bot/run.py, disederhanakan jadi kontrol rasio.
export class ComplianceGuard {
  constructor(cfg, statePath) {
    this.cfg = cfg.complianceGuard || { enabled: false, targetRatio: 0.94, aimRatio: 0.91, minSamples: 8 };
    this.statePath = statePath;
    this.state = { marked: 0, unmarked: 0, startedAtMs: Date.now() };
    this.load();
  }

  load() {
    if (!this.statePath || !fs.existsSync(this.statePath)) return;
    try {
      const s = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      if (s && typeof s === 'object') this.state = { ...this.state, ...s };
    } catch { /* mulai dari state bersih */ }
  }

  save() {
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const tmp = `${this.statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
      fs.renameSync(tmp, this.statePath);
    } catch { /* non-fatal */ }
  }

  get total() { return this.state.marked + this.state.unmarked; }

  markedRatio() {
    const t = this.total;
    return t > 0 ? this.state.marked / t : 1;
  }

  // true => tx berikutnya sebaiknya "unmarked" (guard) agar rasio marker tetap aman di bawah target.
  shouldGuardNext() {
    if (!this.cfg.enabled) return false;
    if (this.total < this.cfg.minSamples) return false; // biarkan terkumpul dulu (semua marked)
    // Bila menandai 1 lagi akan menembus batas keras target -> wajib guard.
    const ifMarkedRatio = (this.state.marked + 1) / (this.total + 1);
    if (ifMarkedRatio >= this.cfg.targetRatio) return true;
    // Selain itu, steer lembut ke aimRatio (buffer aman).
    return this.markedRatio() >= this.cfg.aimRatio;
  }

  record(wasMarked) {
    if (wasMarked) this.state.marked += 1;
    else this.state.unmarked += 1;
    this.save();
  }

  summaryLine() {
    return `marker ${this.state.marked}/${this.total} (${(this.markedRatio() * 100).toFixed(1)}%) `
      + `| guard(unmarked)=${this.state.unmarked} | target<${(this.cfg.targetRatio * 100).toFixed(0)}% aim≈${(this.cfg.aimRatio * 100).toFixed(0)}%`;
  }
}

// Telegram parse_mode=HTML cuma mengizinkan sejumlah tag. Teks dinamis bisa memuat '<'
// (mis. "target<94%", "Guard<94%") yg ditafsirkan sbg tag ilegal → sendMessage 400
// "Unsupported start tag". Escape semua & < > lalu kembalikan HANYA tag yg memang dipakai
// (<b> <i> <code> + penutupnya). Aman utk semua pesan sekarang & nanti.
function sanitizeTgHtml(s) {
  const esc = String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return esc.replace(/&lt;(\/?)(b|i|code)&gt;/g, '<$1$2>');
}

// ─── v3: Notifikasi Telegram (multi chat id, murni https built-in, tanpa npm) ─────
// Setara TelegramNotifier di mahawallet-bot. Semua error di-swallow (non-fatal):
// kegagalan kirim notif tidak boleh menghentikan army.
export class TelegramNotifier {
  constructor(cfg) {
    const t = cfg.telegram || {};
    this.enabled = Boolean(t.enabled && t.botToken && t.chatIds && t.chatIds.length > 0);
    this.botToken = t.botToken;
    this.chatIds = t.chatIds || [];
    this.sendEachTx = t.sendEachTx !== false;
    this.sendWindowSummary = t.sendWindowSummary !== false;
    this.useCombinedCard = t.combinedWindowCard !== false;
  }

  async _send(text) {
    if (!this.enabled) return;
    const safeText = sanitizeTgHtml(text);
    const url = `https://api.telegram.org/bot${this.botToken}/sendMessage`;
    for (let i = 0; i < this.chatIds.length; i++) {
      let chatId = this.chatIds[i];
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await rawRequest(url, {
            method: 'POST',
            body: { chat_id: chatId, text: safeText, parse_mode: 'HTML', disable_web_page_preview: true },
            timeoutMs: 8000,
            agent: httpsStandardAgent,
          });
          if (res.json && res.json.ok === false) {
            // Grup yg di-upgrade jadi supergroup mengubah chat_id -> ikuti migrate_to_chat_id (sekali).
            const migrate = res.json.parameters && res.json.parameters.migrate_to_chat_id;
            if (migrate && attempt === 0) {
              warn(`Telegram: grup migrasi ke supergroup, chat_id ${chatId} -> ${migrate} (pakai id baru).`);
              this.chatIds[i] = migrate;
              chatId = migrate;
              continue;
            }
            warn(`Telegram sendMessage gagal (${res.json.error_code}): ${res.json.description}`);
          }
          break; // sukses atau gagal non-migrasi: jangan ulang
        } catch (e) {
          warn(`Telegram sendMessage error: ${e.message}`);
          break;
        }
      }
    }
  }

  async status(text) { await this._send(text); }

  async tx(info) {
    if (!this.sendEachTx) return;
    const tag = info.marked ? '✅' : '🛡️<i>(guard)</i>';
    const cost = info.realCostUsd != null ? `real $${info.realCostUsd.toFixed(3)}` : `est $${info.estimatedCostUsd.toFixed(3)}`;
    await this._send(
      `${tag} <b>${info.token}</b> ${info.amount}\n`
      + `<code>${info.from}</code> → <code>${info.to}</code>\n`
      + `#${info.windowIdx} tx${info.txNo} · ${cost} · win $${info.windowBurnUsd.toFixed(2)}`,
    );
  }

  async windowSummary(s) {
    if (!this.sendWindowSummary) return;
    await this._send(
      `📊 <b>Window #${s.windowIdx}</b> [Ronde ${s.round ?? '?'}]\n`
      + `Tx: ${s.txSent} (${s.marked} marked / ${s.unmarked} guard)\n`
      + `Burn: $${s.burnUsd.toFixed(2)} (${s.freePct.toFixed(1)}% free traffic)\n`
      + `Reward≈ ${s.netCc.toFixed(2)} CC (marked) · rata² ${s.lifetimeAvgCc.toFixed(2)} CC/ronde\n`
      + `Compliance: ${s.complianceLine}`,
    );
  }

  // v3: Kartu window GABUNGAN (kedua cluster aktif dalam 1 kartu) dengan breakdown
  // marked/guard + mix token. `c` = { windowIdx, pair:[g1,g2], pairKind,
  //   clusters:{ A:{token,myTx,sent,marked,unmarked,burnUsd}, ... }, markedRatioPct }
  async combinedWindowCard(c) {
    const win = c.rotationWindowSeconds || 600;
    // Rentang jam WIB (UTC+7) untuk window ini
    const startWib = new Date(c.windowIdx * win * 1000 + 7 * 3600000).toISOString().slice(11, 16);
    const endWib = new Date((c.windowIdx + 1) * win * 1000 + 7 * 3600000).toISOString().slice(11, 16);

    let totSent = 0; let totMark = 0; let totGuard = 0; let totBurn = 0; let totWeight = 0;
    const mixParts = [];
    const sections = [];
    for (const cl of c.pair) {
      const d = c.clusters[cl];
      if (!d) { sections.push(`▸ <b>Cluster ${cl}</b> — (tidak aktif / tidak ada data)`); continue; }
      totSent += d.sent; totMark += d.marked; totGuard += d.unmarked; totBurn += d.burnUsd || 0;
      totWeight += d.markedWeight || 0;
      mixParts.push(`${d.sent} ${d.token}`);
      const wTag = (d.markedWeight != null) ? ` · weight $${(d.markedWeight || 0).toFixed(2)}` : '';
      const lines = [`▸ <b>Cluster ${cl}</b> (${d.sent} tx ${d.token}${wTag}):`];
      for (const t of (d.txs || [])) {
        const g = t.marked ? '' : ' 🛡️<i>(guard)</i>';
        const costTag = (t.cost != null) ? ` · $${(Number(t.cost) || 0).toFixed(3)}` : '';
        lines.push(`☑️ ${t.amount} ${t.token} <code>${t.from}</code> → <code>${t.to}</code>${costTag}${g}`);
      }
      if (!(d.txs || []).length) lines.push('<i>(belum ada tx terkirim)</i>');
      sections.push(lines.join('\n'));
    }

    // 🚦 Traffic consumed: per-WALLET → per-CLUSTER → GABUNGAN (dari biaya traffic tiap tx)
    const trafficLines = ['🚦 <b>Traffic consumed</b> (window ini):'];
    let totTraffic = 0;
    for (const cl of c.pair) {
      const d = c.clusters[cl];
      if (!d) continue;
      const perWallet = {};
      let clTraffic = 0;
      for (const t of (d.txs || [])) {
        const cost = Number(t.cost) || 0;
        perWallet[t.from] = (perWallet[t.from] || 0) + cost;
        clTraffic += cost;
      }
      totTraffic += clTraffic;
      trafficLines.push(`▸ <b>Cluster ${cl}</b> (${d.token}): <b>$${clTraffic.toFixed(2)}</b>`);
      const wparts = Object.entries(perWallet).sort((a, b) => b[1] - a[1])
        .map(([w, v]) => `<code>${w}</code> $${v.toFixed(3)}`);
      if (wparts.length) trafficLines.push('   ' + wparts.join(' · '));
    }
    trafficLines.push(`Σ <b>Total gabungan: $${totTraffic.toFixed(2)}</b>`);

    const wLine = (c.roundWeightTarget || totWeight)
      ? `⚖️ <b>Weight (marked): $${totWeight.toFixed(2)}</b>${c.roundWeightTarget ? ` (target ~$${Number(c.roundWeightTarget).toFixed(2)})` : ''}\n`
      : '';
    await this._send(
      `🔵 <b>Window ${startWib}–${endWib} WIB</b> [${c.pair.join(' + ')}]\n`
      + `Canton #${c.canton != null ? c.canton : '?'} — Total: ${totSent} tx `
      + `(${totMark} marked | ${totGuard} guard | ${mixParts.join(' + ')})\n`
      + wLine + '\n'
      + sections.join('\n\n')
      + '\n\n' + trafficLines.join('\n'),
    );
  }

  // v3: Kartu metrik tiap N ronde (akumulasi seumur hidup proses/cluster).
  async metricsCard(m) {
    await this._send(
      `📈 <b>Metrik ${m.role ? 'cluster ' + m.role : ''}</b> — tiap ${m.intervalRounds} ronde\n`
      + `Window aktif : ${m.activeWindows}\n`
      + `Total tx     : ${m.totalTx} (${m.marked} marked / ${m.unmarked} guard)\n`
      + `Rasio marker : ${m.markedPct.toFixed(1)}% (target <94%, aim ${m.aimPct.toFixed(0)}%)\n`
      + `Total burn   : $${m.burnUsd.toFixed(2)}\n`
      + `Rata² tx/win : ${m.avgTxPerWindow.toFixed(1)} · uptime ${m.uptimeHours.toFixed(1)} jam`,
    );
  }
}

// ─── Mode Simulasi Offline (Verifikasi Matematika Pacer Tanpa Menyentuh Server) ─
function runOfflineSimulation(cfg, wallets, roundsCount) {
  log(`=== SIMULASI OFFLINE (${roundsCount} ronde = ${(roundsCount * cfg.windowSeconds / 3600).toFixed(1)} jam) ===`);
  log(`Wallet army terdeteksi dari ${cfg.keyDir}: ${wallets.length} wallet Ed25519 valid`);
  if (wallets.length > 0) {
    log(`Contoh derivasi Party ID #1: ${wallets[0].partyId}`);
    log(`Contoh derivasi Party ID #${wallets.length}: ${wallets[wallets.length - 1].partyId}`);
  }

  const pacer = new AdaptiveRewardPacer(cfg, '');
  let grandUsd = 0;
  let grandCc = 0;
  let grandTx = 0;
  let maxWindowUsd = 0;
  let minWindowUsd = Infinity;

  for (let w = 1; w <= roundsCount; w++) {
    // Simulasi fluktuasi kecil tarif jaringan Canton (9.30 - 9.80 CC / USD weight)
    const liveCcRate = 9.55 + Math.sin(w * 0.7) * 0.20;
    const plan = pacer.planWindow(liveCcRate, 0, Date.now() + w * cfg.windowSeconds * 1000);

    let winUsd = 0;
    let winTx = 0;
    while (winTx < cfg.maxTxPerRound) {
      if (winTx >= cfg.minTxPerRound && winUsd + pacer.state.avgTxCostUsd * 0.45 >= plan.armyBudgetUsd) {
        break;
      }
      if (winUsd + 0.50 > plan.ceilingUsd && !cfg.allowPaidTraffic) break;
      // Simulasi variasi biaya riil transaksi 1-3 UTXO ($0.51 - $0.74 USD)
      const simulatedTxUsd = 0.51 + Math.random() * 0.23;
      winUsd += simulatedTxUsd;
      winTx += 1;
      pacer.recordTxCost(simulatedTxUsd, true);
    }

    const res = pacer.finishWindow({
      burnUsd: winUsd,
      txCount: winTx,
      baseTargetCc: plan.baseTargetCc,
      ccRate: plan.ccRate,
    });

    grandUsd += winUsd;
    grandCc += res.earnedCcEst;
    grandTx += winTx;
    maxWindowUsd = Math.max(maxWindowUsd, winUsd);
    minWindowUsd = Math.min(minWindowUsd, winUsd);

    const freePct = ((winUsd / cfg.freeTrafficUsdPerRound) * 100).toFixed(1);
    log(
      `Ronde #${String(w).padStart(2, '0')} | tx=${String(winTx).padStart(2, ' ')} | `
      + `burn=$${winUsd.toFixed(2)} (${freePct}% free) | `
      + `reward≈${res.earnedCcEst.toFixed(2)} CC | `
      + `rata2 kumulatif=${res.lifetimeAvgCcPerRound.toFixed(2)} CC/ronde`,
    );
  }

  const avgUsd = grandUsd / roundsCount;
  const avgCc = grandCc / roundsCount;
  const avgTx = grandTx / roundsCount;
  const dailyCc = avgCc * 144;
  const dailyUsd = avgUsd * 144;

  console.log('\n================ RINGKASAN HASIL SIMULASI ================');
  console.log(`Target CC / Ronde (10 mnt) : ${cfg.targetCcPerRound.toFixed(2)} CC`);
  console.log(`Hasil Rata-rata / Ronde    : ${avgCc.toFixed(2)} CC  (~${dailyCc.toFixed(0)} CC / hari)`);
  console.log(`Rata-rata Tx / Ronde       : ${avgTx.toFixed(2)} tx  (~${(avgTx * 144).toFixed(0)} tx / hari)`);
  console.log(`Rata-rata Burn / Ronde     : $${avgUsd.toFixed(2)} / $${cfg.freeTrafficUsdPerRound.toFixed(2)} free (${((avgUsd / cfg.freeTrafficUsdPerRound) * 100).toFixed(1)}%)`);
  console.log(`Rentang Burn per Ronde     : $${minWindowUsd.toFixed(2)} s/d $${maxWindowUsd.toFixed(2)} (selalu > $1.00 & < $6.00!)`);
  console.log(`Estimasi Burn Harian       : $${dailyUsd.toFixed(0)} / $${(cfg.freeTrafficUsdPerRound * 144).toFixed(0)} kuota free harian`);
  console.log(`Estimasi Paid Traffic      : $0.00 (100% tertutup Free Base-Rate Traffic!)`);
  console.log('==========================================================\n');
}

// ─── Perintah Pre-Flight Check, Tabel Saldo, Test 1 Tx, & Spread Dana ────────
function printBalanceSummary(cfg, wallets) {
  const pools = summarizeTokenPools(cfg, wallets);
  console.log('\n==================== RINGKASAN SALDO & POOL ARMY ====================');
  console.log(`Total Wallet Ditemukan : ${wallets.length} (ACS terbaca: ${wallets.filter((w) => w.acsLoaded).length})`);
  console.log('Token   | Total Saldo        | UTXO  | Sender Siap | Receiver Direct | Status');
  console.log('--------+--------------------+-------+-------------+-----------------+--------');
  for (const sym of ['CC', 'USDCx', 'CBTC', 'cETH']) {
    const p = pools[sym] || {
      totalBalance: wallets.reduce((s, w) => s + (w.balances[sym] || 0), 0),
      totalUtxos: wallets.reduce((s, w) => s + (w.holdings[sym]?.length || 0), 0),
      sendersCount: wallets.filter((w) => w.balances[sym] >= TOKEN_RULES[sym].minSend + TOKEN_RULES[sym].minReserve).length,
      receiversCount: wallets.filter((w) => w.preapprovals[sym]).length,
      ready: false,
    };
    const enabled = cfg.enabledTokens.includes(sym);
    const status = !enabled ? 'OFF' : p.ready ? 'SIAP' : 'KURANG SALDO';
    const balFmt = sym === 'CC' || sym === 'USDCx' ? p.totalBalance.toFixed(4) : p.totalBalance.toFixed(8);
    console.log(
      `${sym.padEnd(7)} | ${balFmt.padStart(18)} | ${String(p.totalUtxos).padStart(5)} | `
      + `${String(p.sendersCount).padStart(11)} | ${String(p.receiversCount).padStart(15)} | ${status}`,
    );
  }
  console.log('=====================================================================\n');
}

// ─── v3: Tampilkan & verifikasi pembagian cluster wallet (A-H) ────────────────
function runClustersCommand(cfg, wallets) {
  console.log('\n==================== PEMBAGIAN CLUSTER WALLET V3 ====================');
  if (!cfg.clusterMapLoaded) {
    console.log(`Cluster map TIDAK dimuat (file: ${cfg.clusterMapFile || '-'}).`);
    console.log('Pastikan clusters.json ada di samping script, atau set CLUSTER_MAP_FILE / --cluster-map.');
    console.log('====================================================================\n');
    return;
  }
  console.log(`Sumber peta : ${cfg.clusterMapFile}`);
  console.log(`Key wallet  : ${wallets.length} ditemukan di ${cfg.keyDir}`);
  const byCluster = new Map();
  for (const w of wallets) {
    const cl = w.cluster || '(spare)';
    if (!byCluster.has(cl)) byCluster.set(cl, []);
    byCluster.get(cl).push(w.hint);
  }
  console.log('Cluster | Token | Key cocok | Didefinisikan | Contoh handle');
  console.log('--------+-------+-----------+---------------+----------------------------------------');
  const order = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', '(spare)'];
  for (const cl of order) {
    const defined = cl === '(spare)' ? 0 : (cfg.clusters[cl] || []).length;
    const have = byCluster.get(cl) || [];
    if (defined === 0 && have.length === 0) continue;
    const tok = cl === '(spare)' ? '-' : (cfg.clusterTokens[cl] || '-');
    console.log(
      `${cl.padEnd(7)} | ${String(tok).padEnd(5)} | ${String(have.length).padStart(9)} | ${String(defined).padStart(13)} | ${have.slice(0, 3).join(', ')}`,
    );
  }
  // Verifikasi: setiap handle terdefinisi harus punya key yang ter-tag ke cluster yang sama
  const missing = [];
  for (const [cl, handles] of Object.entries(cfg.clusters)) {
    const present = new Set(wallets.filter((w) => w.cluster === cl).map((w) => w.hint));
    for (const h of (handles || [])) if (!present.has(h)) missing.push(`${h}(${cl})`);
  }
  const spare = wallets.filter((w) => !w.cluster).map((w) => w.hint);
  console.log('--------------------------------------------------------------------');
  console.log(`Total didefinisikan      : ${cfg.clusterMap.size} handle di ${Object.keys(cfg.clusters).length} cluster`);
  console.log(`Key cocok ke cluster     : ${wallets.filter((w) => w.cluster).length}`);
  console.log(`Key spare (tanpa cluster): ${spare.length}${spare.length ? ' -> ' + spare.join(', ') : ''}`);
  console.log(`Handle cluster TANPA key : ${missing.length ? missing.join(', ') : '0 (semua cocok)'}`);
  console.log('====================================================================\n');
}

// Filter pool wallet ke cluster tertentu (satu huruf, atau beberapa dipisah koma: "A,B").
function filterWalletsByCluster(wallets, clusterArg) {
  const want = new Set(String(clusterArg).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
  if (want.size === 0) return wallets;
  return wallets.filter((w) => w.cluster && want.has(w.cluster));
}

function fmtTokenBal(sym, v) {
  return (sym === 'CC' || sym === 'USDCx') ? Number(v).toFixed(4) : Number(v).toFixed(8);
}

// ─── v3: Verifikasi saldo riil tiap wallet cluster sesuai token yang ditetapkan ─
// Read-only: baca ACS lalu cek apakah wallet di cluster X benar-benar memegang token X.
async function runVerifyClustersCommand(gw, cfg, wallets) {
  if (!cfg.clusterMapLoaded) throw new Error(`cluster map tidak dimuat (${cfg.clusterMapFile || 'clusters.json'})`);
  const mb = await gw.detectMahaBe();
  log(mb.reachable ? `maha-be OK (${mb.url})` : `maha-be tidak terjangkau, baca ACS via ledger lokal.`);
  log(`Membaca ACS ${wallets.length} wallet untuk verifikasi saldo per cluster...`);
  await refreshAllWallets(gw, cfg, wallets);

  const ALL = ['CC', 'USDCx', 'CBTC', 'cETH'];
  const order = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  let totalMismatch = 0;

  console.log('\n============ VERIFIKASI SALDO PER CLUSTER (token yang ditetapkan) ============');
  for (const cl of order) {
    const members = wallets.filter((w) => w.cluster === cl);
    if (members.length === 0) continue;
    const tok = cfg.clusterTokens[cl];
    if (!tok) {
      console.log(`\nCluster ${cl}: token belum ditetapkan di clusters.json -> dilewati (${members.length} wallet).`);
      continue;
    }
    const acsOk = members.filter((w) => w.acsLoaded);
    const hold = acsOk.filter((w) => w.balances[tok] > 0);
    const empty = acsOk.filter((w) => w.balances[tok] === 0);
    const tpa = acsOk.filter((w) => w.preapprovals[tok]);
    const totalBal = members.reduce((s, w) => s + (w.balances[tok] || 0), 0);
    const others = ALL.filter((t) => t !== tok);
    // wallet yang kosong token cluster TAPI justru pegang token lain (indikasi salah isi)
    const wrongFunded = acsOk.filter((w) => w.balances[tok] === 0 && others.some((t) => w.balances[t] > 0));

    console.log(`\nCluster ${cl} — token ${tok}  (${members.length} wallet, ACS kebaca ${acsOk.length})`);
    console.log(`  Punya ${tok} > 0     : ${hold.length}`);
    console.log(`  ${tok} = 0 (kosong)  : ${empty.length}`
      + (empty.length ? `  -> ${empty.slice(0, 10).map((w) => w.hint).join(', ')}${empty.length > 10 ? ' …' : ''}` : ''));
    console.log(`  TPA ${tok} aktif     : ${tpa.length}/${members.length}`);
    console.log(`  Total saldo ${tok}    : ${fmtTokenBal(tok, totalBal)}`);
    if (wrongFunded.length) {
      totalMismatch += wrongFunded.length;
      console.log(`  ⚠ kosong ${tok} tapi pegang token lain: ${wrongFunded.length}`
        + `  -> ${wrongFunded.slice(0, 10).map((w) => `${w.hint}[${others.filter((t) => w.balances[t] > 0).map((t) => `${t}=${fmtTokenBal(t, w.balances[t])}`).join(',')}]`).join(', ')}${wrongFunded.length > 10 ? ' …' : ''}`);
    }
    const verdict = empty.length === 0
      ? `OK — semua ${members.length} wallet pegang ${tok}`
      : (hold.length >= Math.ceil(members.length / 2) ? `SEBAGIAN kosong (${empty.length})` : `BANYAK kosong (${empty.length})`);
    console.log(`  => ${verdict}`);
  }
  console.log(`\nRingkasan: ${totalMismatch ? totalMismatch + ' wallet pegang token yang tidak sesuai clusternya.' : 'tidak ada wallet yang pegang token salah-cluster.'}`);
  console.log('=============================================================================\n');
}

async function runCheckCommand(gw, cfg, wallets) {
  log('=== PRE-FLIGHT CHECK STRESS-TEST ARMY V4 ===');
  log(`1. Key Wallet Army : ${wallets.length} wallet Ed25519 valid ditemukan di ${cfg.keyDir}`);

  const mb = await gw.detectMahaBe();
  if (mb.reachable) {
    log(`2. Proxy maha-be   : OK (${mb.url}, network=${mb.network})`);
    try {
      const tok = await gw.getSessionToken(wallets[0], true);
      log(`3. Sesi Ed25519    : OK (berhasil login /session/token sebagai ${wallets[0].hint}, bearer=${tok.slice(0, 8)}…)`);
    } catch (e) {
      errLog(`3. Sesi Ed25519    : GAGAL (${e.message})`);
    }
  } else {
    warn(`2. Proxy maha-be   : TIDAK TERJANGKAU di ${cfg.mahaBeUrl}. Pastikan maha-be jalan di server!`);
  }

  const faStatus = await gw.fetchFaLoopbackStatus();
  if (faStatus) {
    log(`4. Status FA Loop  : OK (${faStatus.url}) -> ${JSON.stringify(faStatus.data)}`);
  } else {
    log('4. Status FA Loop  : Endpoint internal tidak diekspos publik (normal bila INTERNAL_PORT hanya status internal).');
  }

  const metrics = await gw.fetchLiveRewardMetrics();
  log(
    `5. Tarif Live Scan : source=${metrics.source} | round=${metrics.openRound ?? '?'} | `
    + `CC=$${metrics.amuletPrice.toFixed(5)} | issuance=${metrics.issuancePerCoupon.toFixed(4)} | `
    + `1 USD weight = ${metrics.ccPerUsdWeight.toFixed(2)} CC`,
  );

  const pacer = new AdaptiveRewardPacer(cfg, '');
  const samplePlan = pacer.planWindow(metrics.ccPerUsdWeight, 0);
  log(
    `6. Kalkulasi 50 CC : butuh ~$${samplePlan.desiredTotalUsd.toFixed(2)} USD/ronde `
    + `(${samplePlan.freeTrafficUtilPct.toFixed(1)}% dari kuota free $${cfg.freeTrafficUsdPerRound.toFixed(2)}/ronde) `
    + `≈ ${samplePlan.estTxNeeded} tx per 10 menit.`,
  );
  log('CATATAN PENTING    : Agar CBTC & cETH ikut menghasilkan marker di maha-be (selain CC & USDCx),');
  log('                     pastikan di .env maha-be sudah diset: FA_EXCLUDED_INSTRUMENTS=NONE');
}

async function runFixTpaCommand(gw, cfg, wallets, dryRun) {
  await refreshAllWallets(gw, cfg, wallets);
  const tokensToCheck = ['USDCx', 'CBTC', 'cETH'];
  let totalMissing = 0;
  let totalFixed = 0;

  for (const w of wallets) {
    if (!w.acsLoaded || !w.canReadAsOk) continue;
    for (const sym of tokensToCheck) {
      if (w.preapprovals[sym]) continue;
      totalMissing++;
      if (dryRun) {
        log(`[DRY-RUN] ${w.hint} belum punya TPA ${sym} (operator=${cfg.registryOperator.slice(0, 24)}…)`);
        continue;
      }

      const prepBody = {
        userId: cfg.adminUserId,
        commandId: `tpa-${sym}-${w.hint}-${Date.now()}`,
        actAs: [w.partyId],
        synchronizerId: cfg.syncId,
        packageIdSelectionPreference: [],
        deduplicationPeriod: { Empty: {} },
        commands: [
          {
            CreateCommand: {
              templateId: cfg.tokenTpaTid,
              createArguments: {
                operator: cfg.registryOperator,
                receiver: w.partyId,
                instrumentAdmin: cfg.admins[sym],
                instrumentAllowances: [{ id: sym }],
              },
            },
          },
        ],
        disclosedContracts: [],
      };

      const prepRes = await gw.ledgerRequest(w, '/v2/interactive-submission/prepare', {
        method: 'POST',
        body: prepBody,
        timeoutMs: 35000,
      });
      if (!prepRes.ok || !prepRes.json?.preparedTransaction || !prepRes.json?.preparedTransactionHash) {
        warn(`Gagal prepare TPA ${sym} untuk ${w.hint}: ${prepRes.text.slice(0, 160)}`);
        continue;
      }

      const signature = signPreparedTxHashB64(prepRes.json.preparedTransactionHash, w.privateKey);
      const execRes = await gw.ledgerRequest(w, '/v2/interactive-submission/execute', {
        method: 'POST',
        body: {
          userId: cfg.adminUserId,
          submissionId: crypto.randomUUID(),
          preparedTransaction: prepRes.json.preparedTransaction,
          partySignatures: {
            signatures: [
              {
                party: w.partyId,
                signatures: [
                  {
                    format: 'SIGNATURE_FORMAT_CONCAT',
                    signature,
                    signedBy: w.fingerprint,
                    signingAlgorithmSpec: 'SIGNING_ALGORITHM_SPEC_ED25519',
                  },
                ],
              },
            ],
          },
          deduplicationPeriod: { Empty: {} },
          hashingSchemeVersion: prepRes.json.hashingSchemeVersion,
        },
        timeoutMs: 45000,
      });

      if (execRes.ok) {
        w.preapprovals[sym] = true;
        totalFixed++;
        log(`OK TPA ${sym} diaktifkan untuk ${w.hint}`);
        await sleep(3000);
      } else {
        warn(`Gagal execute TPA ${sym} untuk ${w.hint}: ${execRes.text.slice(0, 160)}`);
      }
    }
  }
  log(`Pengecekan TPA CIP-56 selesai: kurang=${totalMissing}, berhasil diaktifkan=${totalFixed}.`);
}

async function runSpreadCommand(gw, cfg, wallets, spreadOpts, dryRun) {
  const sym = cfg.enabledTokens.find((t) => t.toUpperCase() === String(spreadOpts.token || '').toUpperCase())
    || Object.keys(TOKEN_RULES).find((t) => t.toUpperCase() === String(spreadOpts.token || '').toUpperCase());
  if (!sym) throw new Error(`Token tidak dikenal: ${spreadOpts.token} (gunakan CC, USDCx, CBTC, atau cETH)`);
  if (!(spreadOpts.amountPerWallet > 0) || !(spreadOpts.count > 0)) {
    throw new Error('Gunakan: --spread <TOKEN> <AMOUNT_PER_WALLET> <JUMLAH_WALLET>');
  }

  await refreshAllWallets(gw, cfg, wallets);
  const rule = TOKEN_RULES[sym];
  const emptyTargets = wallets.filter((w) => w.acsLoaded && w.preapprovals[sym] && w.balances[sym] === 0)
    .slice(0, spreadOpts.count);

  if (emptyTargets.length === 0) {
    log(`Tidak ada wallet kosong ber-TPA aktif untuk token ${sym}.`);
    return;
  }

  log(`Menyebarkan ${spreadOpts.amountPerWallet} ${sym}/wallet ke ${emptyTargets.length} wallet fleet baru...`);
  let success = 0;
  for (const receiver of emptyTargets) {
    const donors = wallets
      .filter((w) => w.acsLoaded && w.partyId !== receiver.partyId && w.balances[sym] >= spreadOpts.amountPerWallet + rule.minReserve * 2)
      .sort((a, b) => b.balances[sym] - a.balances[sym]);

    if (donors.length === 0) {
      warn(`Saldo donor ${sym} tidak cukup lagi setelah ${success} distribusi.`);
      break;
    }
    const sender = donors[0];
    const plan = {
      token: sym,
      sender,
      receiver,
      amountNum: spreadOpts.amountPerWallet,
      amountStr: spreadOpts.amountPerWallet.toFixed(10),
    };
    const res = await executeOneTransfer(gw, cfg, plan, { dryRun, verifyCommit: false });
    if (res.ok) {
      success++;
      log(`[${success}/${emptyTargets.length}] OK ${sym}: ${sender.hint} -> ${receiver.hint} amount=${spreadOpts.amountPerWallet}`);
      if (!dryRun) await sleep(3500);
    } else {
      warn(`Gagal kirim ke ${receiver.hint}: ${res.reason}`);
    }
  }
  log(`Distribusi selesai: ${success}/${emptyTargets.length} wallet berhasil diisi.`);
}

// ═══════════════════════════════════════════════════════════════════════════════
// v3: ROTASI MULTI-CLUSTER TERKOORDINASI (replikasi persis mahawallet-bot)
// ═══════════════════════════════════════════════════════════════════════════════
// Model "tiru persis 7 proses": tiap cluster (A,C,D,E,F,G,H) dijalankan sebagai
// proses v3 sendiri (--role X). Tiap window 10 menit, semua proses menghitung
// pasangan aktif dari rotation_pairs (jam dinding) + total/pembagian tx secara
// DETERMINISTIK (PRNG diseed window index), tanpa lock. Proses hanya mengirim bila
// clusternya ada di pasangan aktif. Cluster B dikecualikan (tak punya token).

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seededWeightedPick(rng, items, weights) {
  const total = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (total <= 0) return items[Math.floor(rng() * items.length)];
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) { r -= Math.max(0, weights[i]); if (r <= 0) return items[i]; }
  return items[items.length - 1];
}

function currentWindowIdx(cfg, nowMs = Date.now()) {
  return Math.floor(nowMs / 1000 / cfg.rotationWindowSeconds);
}
function getActivePair(cfg, nowMs = Date.now()) {
  const pairs = cfg.rotationPairs || [];
  if (pairs.length === 0) return null;
  const windowIdx = currentWindowIdx(cfg, nowMs);
  return { windowIdx, pair: pairs[windowIdx % pairs.length] };
}
function pairKindOf(t1, t2) {
  if (t1 === t2) {
    const m = { CBTC: 'cbtc_only', CC: 'cc_only', USDCx: 'usdcx_only', cETH: 'ceth_only' };
    return m[t1] || 'mixed';
  }
  return 'mixed';
}

// Replikasi compute_coordinated_pair_plan (setia mahawallet-bot): total tx gabungan 5-7 (max 7)
// via bell-curve berbobot (pair_tx_weights), lalu dibagi 2 cluster aktif (CBTC diprioritaskan).
// v4: INI penentu jumlah tx riil — runRotationLoop kirim TEPAT plan.myTx per cluster.
export function computeCoordinatedPairPlan(cfg, windowIdx, pair, myRole) {
  if (!pair || pair.length !== 2) return null;
  const [g1, g2] = pair;
  if (myRole !== g1 && myRole !== g2) return null;
  const t1 = cfg.clusterTokens[g1];
  const t2 = cfg.clusterTokens[g2];
  if (!t1 || !t2) return null; // cluster tanpa token (mis. B) -> tak aktif

  const [lo, hi] = cfg.coordTxRange;
  const maxTx = cfg.coordMaxTx;
  const kind = pairKindOf(t1, t2);
  const rawW = (cfg.pairTxWeights[kind] && cfg.pairTxWeights[kind].length)
    ? cfg.pairTxWeights[kind] : [22, 50, 28];

  const rng = mulberry32(hashSeed(`maha-v4-win-${windowIdx}`));
  // v4 BELL-CURVE: outcome = [lo..hi] INKLUSIF (mis. tx_range [5,7] → {5,6,7}, max 7).
  // Jumlah outcome = min(hi,maxTx)-lo+1; bobot dicocokkan ke jumlah outcome (bukan ke panjang
  // array bobot). Ini mencegah bug: dulu 4 bobot → count [5,6,7,8] lalu 8 di-cap ke 7 sehingga
  // 7 menumpuk & 5 nyaris tak pernah keluar. Sekarang {5,6,7} proporsional (puncak di 6).
  const n = Math.max(1, Math.min(hi, maxTx) - lo + 1);
  const counts = Array.from({ length: n }, (_, i) => lo + i);
  const weights = rawW.length >= n
    ? rawW.slice(0, n)
    : [...rawW, ...Array(n - rawW.length).fill(rawW[rawW.length - 1] || 1)];
  let totalTx = seededWeightedPick(rng, counts, weights);
  totalTx = Math.min(totalTx, maxTx, hi);
  const totalWeight = 0;

  let txG1;
  let txG2;
  if (totalTx % 2 === 0) {
    const half = totalTx / 2;
    if (t1 !== t2 && totalTx >= 6 && rng() < 0.5) {
      [txG1, txG2] = t1 === 'CBTC' ? [half + 1, half - 1] : [half - 1, half + 1];
    } else {
      [txG1, txG2] = [half, half];
    }
  } else {
    const high = (totalTx + 1) / 2;
    const low = totalTx - high;
    if (t1 !== t2) {
      [txG1, txG2] = t1 === 'CBTC' ? [high, low] : [low, high];
    } else {
      [txG1, txG2] = rng() < 0.5 ? [high, low] : [low, high];
    }
  }
  const myTx = myRole === g1 ? txG1 : txG2;
  const myWeightTarget = (totalWeight > 0 && totalTx > 0) ? totalWeight * (myTx / totalTx) : 0;
  return {
    windowIdx, pair, pairKind: kind, totalTx, totalWeight,
    split: { [g1]: txG1, [g2]: txG2 },
    myTx,
    myWeightTarget,
    myToken: myRole === g1 ? t1 : t2,
  };
}

// Pratinjau jadwal rotasi N window ke depan (server-free; untuk verifikasi).
function runRotationPlanCommand(cfg, n) {
  if (!cfg.clusterMapLoaded || !cfg.rotationPairs.length) {
    console.log('rotation_pairs tidak ada di clusters.json — tidak bisa menampilkan jadwal.');
    return;
  }
  const now = currentWindowIdx(cfg);
  console.log(`\n===== JADWAL ROTASI (window sekarang #${now}, siklus ${cfg.rotationPairs.length} window × ${cfg.rotationWindowSeconds}s) =====`);
  console.log('Window | Jam(WIB) | Pasangan | Jenis       | Total | Pembagian (cluster:token:tx)');
  console.log('-------+----------+----------+-------------+-------+-----------------------------');
  for (let k = 0; k < n; k++) {
    const widx = now + k;
    const pair = cfg.rotationPairs[widx % cfg.rotationPairs.length];
    const plan = computeCoordinatedPairPlan(cfg, widx, pair, pair[0]);
    const wib = new Date(widx * cfg.rotationWindowSeconds * 1000 + 7 * 3600_000).toISOString().slice(11, 16);
    const split = plan ? Object.entries(plan.split).map(([c, v]) => `${c}:${cfg.clusterTokens[c] || '-'}:${v}`).join('  ') : '(cluster tanpa token)';
    console.log(
      `${String(widx).padEnd(6)} | ${wib}    | ${pair.join('+').padEnd(8)} | ${String(plan ? plan.pairKind : '-').padEnd(11)} | `
      + `${String(plan ? plan.totalTx : '-').padStart(5)} | ${split}`,
    );
  }
  console.log('=============================================================================\n');
}

// ─── v3: Koordinasi kartu window GABUNGAN antar proses (file-based, tanpa lock) ─
// Tiap proses menulis kartu clusternya; proses pertama yang melihat KEDUA kartu &
// berhasil klaim `win_<idx>.sent` (atomic) yang mengirim kartu gabungan ke Telegram.
function writeWindowCard(cardsDir, windowIdx, role, data) {
  try {
    fs.mkdirSync(cardsDir, { recursive: true });
    fs.writeFileSync(path.join(cardsDir, `win_${windowIdx}_${role}.json`), JSON.stringify(data));
  } catch { /* non-fatal */ }
}
function readWindowCard(cardsDir, windowIdx, role) {
  try {
    const p = path.join(cardsDir, `win_${windowIdx}_${role}.json`);
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch { /* ignore */ }
  return null;
}
// v3: progress weight (markedBurn) per-cluster, dibaca lead saat fase top-up akhir window.
function writeProg(cardsDir, windowIdx, role, markedBurn) {
  try { fs.mkdirSync(cardsDir, { recursive: true }); fs.writeFileSync(path.join(cardsDir, `win_${windowIdx}_${role}.prog`), String(markedBurn)); } catch { /* non-fatal */ }
}
function readProg(cardsDir, windowIdx, role) {
  try {
    const p = path.join(cardsDir, `win_${windowIdx}_${role}.prog`);
    if (fs.existsSync(p)) return Number(fs.readFileSync(p, 'utf8')) || 0;
  } catch { /* ignore */ }
  return 0;
}
function claimWindowSend(cardsDir, windowIdx) {
  try {
    const fd = fs.openSync(path.join(cardsDir, `win_${windowIdx}.sent`), 'wx'); // gagal bila sudah ada
    fs.writeSync(fd, String(process.pid));
    fs.closeSync(fd);
    return true;
  } catch { return false; }
}
function cleanupOldCards(cardsDir, olderThanWindowIdx) {
  try {
    for (const f of fs.readdirSync(cardsDir)) {
      const m = f.match(/^win_(\d+)[._]/);
      if (m && Number(m[1]) < olderThanWindowIdx) {
        try { fs.unlinkSync(path.join(cardsDir, f)); } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
}

// Loop satu proses cluster (role): aktif hanya saat clusternya ada di pasangan window.
async function runRotationLoop(gw, cfg, allWallets, { dryRun = false } = {}) {
  const role = cfg.role;
  if (!cfg.clusterMapLoaded || !cfg.rotationPairs.length) throw new Error(`rotation_pairs/clusters.json tidak dimuat (${cfg.clusterMapFile || 'clusters.json'})`);
  const token = cfg.clusterTokens[role];
  if (!token) throw new Error(`Cluster "${role}" tidak punya token (B dikecualikan). Gunakan --role A/C/D/E/F/G/H.`);
  const myWallets = allWallets.filter((w) => w.cluster === role);
  if (myWallets.length === 0) throw new Error(`Tidak ada wallet untuk cluster ${role}.`);

  // Konfigurasi token-tunggal: cluster ini hanya memutar token-nya sendiri, antar wallet-nya sendiri.
  const roleCfg = { ...cfg, enabledTokens: [token], tokenWeights: { [token]: 100 } };

  fs.mkdirSync(cfg.stateDir, { recursive: true });
  const guard = new ComplianceGuard(cfg, path.join(cfg.stateDir, `compliance-${role}.json`));
  const tg = new TelegramNotifier(cfg);
  const cardsDir = path.join(cfg.stateDir, 'cards');

  // v4: penentu jumlah tx = BELL-CURVE 5-7/max-7 (computeCoordinatedPairPlan → plan.myTx), setia
  // mahawallet-bot. Marking 1:1 di sisi maha-be (session path). Guard OFF default (100% marked).

  // Metrik akumulatif per-cluster (tahan restart) utk kartu metrik tiap N ronde
  const metricsPath = path.join(cfg.stateDir, `metrics-${role}.json`);
  let metrics = { activeWindows: 0, totalTx: 0, marked: 0, unmarked: 0, burnUsd: 0, startedAtMs: Date.now() };
  try { if (fs.existsSync(metricsPath)) metrics = { ...metrics, ...JSON.parse(fs.readFileSync(metricsPath, 'utf8')) }; } catch { /* state bersih */ }
  const saveMetrics = () => { try { fs.writeFileSync(metricsPath, JSON.stringify(metrics, null, 2)); } catch { /* non-fatal */ } };

  let stopRequested = false;
  const onSignal = (sig) => {
    if (stopRequested) process.exit(0);
    stopRequested = true;
    log(`Sinyal ${sig} diterima — selesaikan window berjalan lalu berhenti...`);
  };
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));

  if (cfg.proxyMode === 'direct_ledger') {
    warn('PROXY_MODE=direct_ledger: transaksi tidak akan jadi FA marker!');
  } else {
    const mb = await gw.detectMahaBe();
    if (!mb.reachable && !dryRun) throw new Error(`maha-be tidak terjangkau di ${cfg.mahaBeUrl}.`);
    if (mb.reachable) log(`maha-be: ${mb.url}`);
    if (!dryRun) {
      const leaseRes = await gw.sendEngineLease({ action: 'reset', engine: 'v4', instanceId: `v4-role-${role}` });
      if (leaseRes) {
        log(`Lease maha-be: engine=v4 -> weight multiplier ${Number(leaseRes.effectiveWeightMultiplier ?? 1).toFixed(2)}x (default 1:1)`);
      }
    }
  }

  const activeWindows = cfg.rotationPairs.filter((p) => p.includes(role)).length;
  log(`Memuat saldo awal cluster ${role} (${myWallets.length} wallet, token ${token})...`);
  await refreshAllWallets(gw, roleCfg, myWallets);
  log(`=== STRESS-TEST ARMY V4 — ROTASI | Cluster ${role} (${token}, ${myWallets.length} wallet) | PID ${process.pid} | ${dryRun ? 'DRY-RUN' : 'LIVE'} ===`);
  log(`Rotasi: ${cfg.rotationPairs.length} window × ${cfg.rotationWindowSeconds}s/siklus; cluster ${role} aktif ${activeWindows} window/siklus. Guard aim ${(cfg.complianceGuard.aimRatio * 100).toFixed(0)}% < ${(cfg.complianceGuard.targetRatio * 100).toFixed(0)}%.`);
  await tg.status(`🔁 <b>v4 Rotasi</b> cluster <b>${role}</b> (${token}, ${myWallets.length} wlt) aktif · PID ${process.pid} · ${dryRun ? 'DRY-RUN' : 'LIVE'}`);

  let lastWindowIdx = -1;
  while (!stopRequested) {
    const ap = getActivePair(cfg, Date.now());
    const { windowIdx, pair } = ap;
    const windowEndMs = (windowIdx + 1) * cfg.rotationWindowSeconds * 1000;

    if (windowIdx === lastWindowIdx) {
      await sleepInterruptible(Math.min(5000, Math.max(500, windowEndMs - Date.now())), () => stopRequested);
      continue;
    }
    lastWindowIdx = windowIdx;

    const plan = computeCoordinatedPairPlan(cfg, windowIdx, pair, role);
    const label = `win#${windowIdx} [${pair.join('+')}]`;
    if (!plan || plan.myTx <= 0) {
      log(`${label}: cluster ${role} tidak aktif (0 tx). Idle hingga window berikutnya.`);
      const leftMs = windowEndMs - Date.now();
      if (leftMs > 0) await sleepInterruptible(Math.min(leftMs, 60_000), () => stopRequested);
      continue;
    }

    log(`=== ${label} AKTIF | ${plan.pairKind} | ${plan.totalTx} tx gabungan (${Object.entries(plan.split).map(([k, v]) => `${k}:${v}`).join(' ')}) | cluster ${role} ${token} → ${plan.myTx} tx (bell-curve ${cfg.coordTxRange[0]}-${cfg.coordTxRange[1]}/max ${cfg.coordMaxTx}) ===`);
    await refreshAllWallets(gw, roleCfg, myWallets);

    const activeSeconds = Math.max(60, cfg.rotationWindowSeconds - 120); // ~8 menit aktif, buffer 2 menit
    let sent = 0;
    let marked = 0;
    let unmarked = 0;
    let windowBurn = 0;
    let markedBurn = 0; // v3: biaya traffic MARKED saja = kontribusi cluster ini ke "weight" dashboard
    const windowTxs = []; // daftar detail tx utk kartu Telegram gabungan

    // v4: BELL-CURVE — kirim TEPAT plan.myTx tx MARKED (jatah cluster dari total 5-7/max-7),
    // disebar acak sepanjang window (single-phase). Guard OFF default → semua marked (1:1 via maha-be).
    const myTx = plan.myTx;
    const hardMaxTx = myTx;

    for (let i = 0; i < hardMaxTx && !stopRequested; i++) {
      const remainingWindowSec = (windowEndMs - Date.now()) / 1000;
      if (remainingWindowSec < 20) { warn(`${label}: window hampir habis, stop di ${sent}/${myTx} tx.`); break; }

      if (i > 0) {
        const slotsLeft = Math.max(1, myTx - i);
        const usable = Math.max(cfg.minGapSeconds, Math.min(activeSeconds, remainingWindowSec - 20));
        const meanGap = usable / (slotsLeft + 0.4);
        const waitSec = Math.max(cfg.minGapSeconds, Math.round(meanGap * (0.6 + Math.random() * 0.8)));
        await sleepInterruptible(waitSec * 1000, () => stopRequested);
        if (stopRequested) break;
      } else {
        await sleepInterruptible((3 + Math.floor(Math.random() * 12)) * 1000, () => stopRequested);
        if (stopRequested) break;
      }

      const txPlan = chooseTransferPlan(roleCfg, myWallets, Date.now());
      if (!txPlan) {
        warn(`${label}: tak ada pasangan ${token} siap di cluster ${role}, refresh ACS...`);
        await refreshAllWallets(gw, roleCfg, myWallets);
        continue;
      }

      const doGuard = guard.shouldGuardNext();
      const res = await executeOneTransfer(gw, roleCfg, txPlan, { dryRun, verifyCommit: !dryRun, unmarked: doGuard });
      if (res.ok) {
        sent += 1;
        const isMarked = res.marked !== false;
        if (!dryRun) guard.record(isMarked);
        if (isMarked) marked += 1; else unmarked += 1;
        const cost = res.realCostUsd ?? res.estimatedCostUsd ?? 0;
        windowBurn += cost;
        if (isMarked) { markedBurn += cost; writeProg(cardsDir, windowIdx, role, markedBurn); }
        windowTxs.push({ amount: txPlan.amountNum, token, from: txPlan.sender.hint, to: txPlan.receiver.hint, marked: isMarked, cost });
        const tgtTag = ` w=$${markedBurn.toFixed(2)} (#${sent}/${myTx})`;
        log(`  OK ${isMarked ? 'MARK ' : 'GUARD'} [${token}] #${sent} ${txPlan.sender.hint} -> ${txPlan.receiver.hint} amt=${txPlan.amountNum} ($${Number(cost).toFixed(3)})${tgtTag} | ${guard.summaryLine()}`);
        await tg.tx({
          token, amount: txPlan.amountNum, from: txPlan.sender.hint, to: txPlan.receiver.hint,
          marked: isMarked, realCostUsd: res.realCostUsd, estimatedCostUsd: res.estimatedCostUsd,
          windowIdx, txNo: sent, windowBurnUsd: windowBurn,
        });
      } else {
        warn(`  GAGAL [${token}] ${txPlan.sender.hint} -> ${txPlan.receiver.hint}: ${res.reason}`);
        await sleep(3000);
      }
    }

    writeProg(cardsDir, windowIdx, role, markedBurn);

    const wSummary = ` | weight=$${markedBurn.toFixed(2)} (${marked}/${myTx} marked)`;
    log(`=== Selesai ${label} cluster ${role}: ${sent} tx (${marked} marked / ${unmarked} guard) | burn=$${windowBurn.toFixed(2)}${wSummary} | ${guard.summaryLine()} ===`);

    // Metrik akumulatif
    metrics.activeWindows += 1;
    metrics.totalTx += sent;
    metrics.marked += marked;
    metrics.unmarked += unmarked;
    metrics.burnUsd += windowBurn;
    saveMetrics();

    // Tulis kartu cluster ini SEKARANG (biar partner bisa membacanya), tapi JANGAN kirim dulu.
    const myCard = { role, token, pairKind: plan.pairKind, myTx: plan.myTx, sent, marked, unmarked, burnUsd: windowBurn, markedWeight: markedBurn, weightTarget: 0, txs: windowTxs };
    if (tg.enabled && tg.useCombinedCard) writeWindowCard(cardsDir, windowIdx, role, myCard);

    // Tunggu sampai AKHIR window dulu — supaya KEDUA cluster pasti selesai sebelum kartu dikirim.
    // (Perbaikan race: dulu kartu dikirim 20s setelah cluster tercepat, sehingga partner yg masih
    //  mengirim belum sempat menulis kartunya → muncul "tidak ada data".)
    const leftMs = windowEndMs - Date.now();
    if (leftMs > 0 && !stopRequested) await sleepInterruptible(leftMs, () => stopRequested);

    // Setelah window berakhir: kirim kartu GABUNGAN (kedua kartu sudah pasti ada).
    if (tg.enabled && tg.useCombinedCard) {
      const partner = pair[0] === role ? pair[1] : pair[0];
      let partnerCard = null;
      for (let w = 0; w < 8; w++) { // grace singkat (~12s), biasanya kartu partner sudah ada
        partnerCard = readWindowCard(cardsDir, windowIdx, partner);
        if (partnerCard) break;
        await sleep(1500);
      }
      if (claimWindowSend(cardsDir, windowIdx)) { // hanya 1 proses yg lolos -> dia yg kirim
        const clusters = { [role]: myCard };
        if (partnerCard) clusters[partner] = partnerCard;
        // Ambil nomor Canton round (sekali, hanya proses pengirim) — non-fatal bila gagal
        let canton = null;
        try { canton = (await gw.fetchLiveRewardMetrics()).openRound; } catch { /* abaikan */ }
        await tg.combinedWindowCard({
          windowIdx, rotationWindowSeconds: cfg.rotationWindowSeconds, canton,
          pair, pairKind: plan.pairKind, clusters,
          roundWeightTarget: 0,
        });
      }
      cleanupOldCards(cardsDir, windowIdx - 2);
    } else if (tg.enabled) {
      await tg.status(
        `📊 <b>${label}</b> cluster <b>${role}</b> (${token}): ${sent}/${plan.myTx} tx `
        + `(${marked}✅ / ${unmarked}🛡️) · burn $${windowBurn.toFixed(2)}`,
      );
    }

    // Kartu metrik tiap N ronde
    if (tg.enabled && cfg.metricsIntervalRounds > 0 && metrics.activeWindows % cfg.metricsIntervalRounds === 0) {
      const totM = metrics.marked + metrics.unmarked;
      await tg.metricsCard({
        role,
        intervalRounds: cfg.metricsIntervalRounds,
        activeWindows: metrics.activeWindows,
        totalTx: metrics.totalTx,
        marked: metrics.marked,
        unmarked: metrics.unmarked,
        markedPct: totM > 0 ? (metrics.marked / totM) * 100 : 0,
        aimPct: cfg.complianceGuard.aimRatio * 100,
        burnUsd: metrics.burnUsd,
        avgTxPerWindow: metrics.activeWindows > 0 ? metrics.totalTx / metrics.activeWindows : 0,
        uptimeHours: (Date.now() - metrics.startedAtMs) / 3600000,
      });
    }
  }

  log(`=== v4 rotasi cluster ${role} berhenti dengan aman. ===`);
  await tg.status(`🛑 v4 rotasi cluster <b>${role}</b> berhenti. ${guard.summaryLine()}`);
}

// ─── Loop Utama Penjadwalan Per Ronde 10 Menit (mode non-rotasi / single-pool) ─
async function runMainLoop(gw, cfg, wallets, { dryRun = false } = {}) {
  fs.mkdirSync(cfg.stateDir, { recursive: true });
  const statePath = path.join(cfg.stateDir, 'pacer-state.json');
  const pacer = new AdaptiveRewardPacer(cfg, statePath);
  const guard = new ComplianceGuard(cfg, path.join(cfg.stateDir, 'compliance-state.json'));
  const tg = new TelegramNotifier(cfg);

  let stopRequested = false;
  const onSignal = (sig) => {
    if (stopRequested) process.exit(0);
    stopRequested = true;
    log(`Sinyal ${sig} diterima — menyelesaikan slot berjalan lalu berhenti dengan aman...`);
  };
  process.on('SIGINT', () => onSignal('SIGINT'));
  process.on('SIGTERM', () => onSignal('SIGTERM'));

  if (cfg.proxyMode === 'direct_ledger') {
    warn('PERINGATAN: PROXY_MODE=direct_ledger membypass maha-be! Transaksi tidak akan tercatat oleh hook FA maha-be!');
  } else {
    const mb = await gw.detectMahaBe();
    if (!mb.reachable && !dryRun) {
      throw new Error(`maha-be tidak terjangkau di ${cfg.mahaBeUrl}. Jalankan maha-be dulu atau cek MAHA_BE_URL.`);
    }
    if (mb.reachable) log(`Terhubung ke proxy maha-be: ${mb.url} (network=${mb.network})`);
    if (!dryRun) {
      const leaseRes = await gw.sendEngineLease({ action: 'reset', engine: 'v4', instanceId: `v4-pid-${process.pid}` });
      if (leaseRes) {
        log(`Lease maha-be: engine=v4 -> weight multiplier ${Number(leaseRes.effectiveWeightMultiplier ?? 1).toFixed(2)}x (default 1:1)`);
      }
    }
  }

  log(`Memuat saldo awal ${wallets.length} wallet army...`);
  await refreshAllWallets(gw, cfg, wallets);
  printBalanceSummary(cfg, wallets);

  const guardTag = cfg.complianceGuard.enabled
    ? `Guard<${(cfg.complianceGuard.targetRatio * 100).toFixed(0)}% (aim≈${(cfg.complianceGuard.aimRatio * 100).toFixed(0)}%)`
    : 'Guard=OFF';
  log(
    `=== STRESS-TEST ARMY V4 AKTIF (PID ${process.pid}) | Target=${cfg.targetCcPerRound} CC/ronde | `
    + `FreeCap=$${cfg.maxUsdPerRound}/ronde | ${guardTag} | Telegram=${tg.enabled ? 'ON' : 'off'} | `
    + `Mode=${dryRun ? 'DRY-RUN' : 'LIVE'} ===`,
  );
  if (guard.total > 0) log(`>>> Compliance state tersimpan: ${guard.summaryLine()}`);
  await tg.status(
    `🚀 <b>Stress-Test Army v4</b> aktif (PID ${process.pid})\n`
    + `Target ${cfg.targetCcPerRound} CC/ronde · ${guardTag} · Mode ${dryRun ? 'DRY-RUN' : 'LIVE'}`,
  );

  let windowIdx = 0;
  while (!stopRequested) {
    windowIdx++;
    if (windowIdx > 1 && windowIdx % cfg.acsRefreshEveryWindows === 1) {
      log(`Refresh berkala ACS seluruh fleet (window #${windowIdx})...`);
      await refreshAllWallets(gw, cfg, wallets);
    }

    const windowStartMs = Date.now();
    const windowEndMs = windowStartMs + cfg.windowSeconds * 1000;

    const liveMetrics = await gw.fetchLiveRewardMetrics();
    const winPlan = pacer.planWindow(liveMetrics.ccPerUsdWeight, 0, windowStartMs);

    log('======================================================================');
    log(
      `>>> Window #${windowIdx} [Ronde ${liveMetrics.openRound ?? '?'}] | `
      + `1 USD=${liveMetrics.ccPerUsdWeight.toFixed(2)} CC | `
      + `Target=${winPlan.desiredTotalUsd.toFixed(2)} USD (~${winPlan.projectedCc.toFixed(1)} CC, `
      + `${winPlan.freeTrafficUtilPct.toFixed(0)}% free traffic) | Est=${winPlan.estTxNeeded} tx`,
    );
    log('======================================================================');

    let windowBurnUsd = 0;
    let windowMarkedBurnUsd = 0;
    let windowTxSent = 0;
    let windowMarked = 0;
    let windowUnmarked = 0;
    let consecutiveFailures = 0;

    while (!stopRequested && windowTxSent < cfg.maxTxPerRound) {
      const now = Date.now();
      const remainingWindowSec = (windowEndMs - now) / 1000;
      // Sisakan buffer 20 detik di ujung window
      if (remainingWindowSec < 20) break;

      // Cek apakah target USD window sudah tercapai secara presisi
      if (
        windowTxSent >= cfg.minTxPerRound
        && windowBurnUsd + pacer.state.avgTxCostUsd * 0.45 >= winPlan.armyBudgetUsd
      ) {
        break;
      }
      if (!cfg.allowPaidTraffic && windowBurnUsd + 0.50 > winPlan.ceilingUsd) {
        log(`>>> Plafon free traffic window ($${winPlan.ceilingUsd.toFixed(2)}) hampir penuh ($${windowBurnUsd.toFixed(2)}), stop kirim di window ini.`);
        break;
      }

      // Hitung berapa estimasi tx tersisa di window ini untuk menentukan jeda organik
      const remainingUsd = Math.max(0, winPlan.armyBudgetUsd - windowBurnUsd);
      const estRemainingSlots = Math.max(1, Math.ceil(remainingUsd / pacer.state.avgTxCostUsd));
      const usableSec = Math.max(cfg.minGapSeconds, remainingWindowSec - 25);

      if (windowTxSent > 0) {
        const meanGap = usableSec / (estRemainingSlots + 0.4);
        const jitteredGap = meanGap * (0.55 + Math.random() * 0.90);
        const waitSec = Math.max(cfg.minGapSeconds, Math.min(usableSec - 5, Math.round(jitteredGap)));
        if (waitSec > 0) {
          log(`>>> Jeda organik ${waitSec}s sebelum tx berikutnya...`);
          await sleep(waitSec * 1000);
          if (stopRequested) break;
        }
      } else {
        // Jitter kecil di awal window (3 - 18 detik) agar tidak menembak tepat di detik 00
        const initWait = 3 + Math.floor(Math.random() * 15);
        await sleep(initWait * 1000);
      }

      const txPlan = chooseTransferPlan(cfg, wallets, Date.now());
      if (!txPlan) {
        errLog('Tidak ada pasangan sender/receiver bersaldo cukup pada token yang aktif! Refresh ACS & tunggu 60s...');
        await refreshAllWallets(gw, cfg, wallets);
        await sleep(60_000);
        break;
      }

      // v3: putuskan apakah tx ini "unmarked" (Compliance Guard) agar rasio marker tetap < 94%.
      // Tx guard tetap on-chain & tetap membakar traffic, tapi tidak lewat maha-be -> tidak jadi marker.
      const unmarked = guard.shouldGuardNext();

      // Baca paidTrafficCost riil langsung dari ledger lokal pada setiap transaksi (~1.5 detik, 0 kuota Lighthouse!)
      const shouldVerifyCost = !dryRun;
      const res = await executeOneTransfer(gw, cfg, txPlan, { dryRun, verifyCommit: shouldVerifyCost, unmarked });

      if (res.ok) {
        consecutiveFailures = 0;
        windowTxSent += 1;
        const isMarked = res.marked !== false;
        if (!dryRun) guard.record(isMarked);
        if (isMarked) windowMarked += 1; else windowUnmarked += 1;

        const costUsed = res.realCostUsd ?? res.estimatedCostUsd;
        windowBurnUsd += costUsed;                         // seluruh burn (untuk plafon free traffic)
        if (isMarked) windowMarkedBurnUsd += costUsed;     // hanya burn ber-marker (untuk estimasi CC)
        pacer.recordTxCost(costUsed, res.realCostUsd != null);

        const estCcSoFar = windowMarkedBurnUsd * winPlan.ccRate; // CC riil hanya dari tx ber-marker
        const costTag = res.realCostUsd != null
          ? `real=$${res.realCostUsd.toFixed(3)}`
          : `est=$${res.estimatedCostUsd.toFixed(3)}`;
        const markTag = isMarked ? 'MARK ' : 'GUARD';
        log(
          `OK ${markTag} [${txPlan.token}] #${windowTxSent} ${txPlan.sender.hint} -> ${txPlan.receiver.hint} `
          + `amt=${txPlan.amountNum} (${res.inputCount} utxo, ${costTag}) | `
          + `win=$${windowBurnUsd.toFixed(2)}/$${winPlan.armyBudgetUsd.toFixed(2)} (~${estCcSoFar.toFixed(1)} CC) | ${guard.summaryLine()}`,
        );
        await tg.tx({
          token: txPlan.token,
          amount: txPlan.amountNum,
          from: txPlan.sender.hint,
          to: txPlan.receiver.hint,
          marked: isMarked,
          realCostUsd: res.realCostUsd,
          estimatedCostUsd: res.estimatedCostUsd,
          windowIdx,
          txNo: windowTxSent,
          windowBurnUsd,
        });
      } else {
        consecutiveFailures += 1;
        warn(`GAGAL [${txPlan.token}] ${txPlan.sender.hint} -> ${txPlan.receiver.hint}: ${res.reason}`);
        if (consecutiveFailures >= 5) {
          warn('5 kegagalan berturut-turut, melakukan sinkronisasi ulang ACS...');
          await refreshAllWallets(gw, cfg, wallets);
          consecutiveFailures = 0;
        }
        await sleep(3000);
      }
    }

    // CC & koreksi drift pacer berbasis burn ber-MARKER saja (tx guard tidak menghasilkan coupon),
    // sehingga target 50 CC tetap tercapai; plafon free-traffic in-loop tetap pakai total burn.
    const summary = pacer.finishWindow({
      burnUsd: windowMarkedBurnUsd,
      txCount: windowTxSent,
      baseTargetCc: winPlan.baseTargetCc,
      ccRate: winPlan.ccRate,
    });
    const netCc = summary.earnedCcEst;
    const freePct = (windowBurnUsd / cfg.freeTrafficUsdPerRound) * 100;

    log(
      `>>> Selesai Window #${windowIdx}: ${windowTxSent} tx (${windowMarked} marked / ${windowUnmarked} guard) | `
      + `burn=$${windowBurnUsd.toFixed(2)} (mark=$${windowMarkedBurnUsd.toFixed(2)}, ${freePct.toFixed(1)}% free) | `
      + `estReward≈${netCc.toFixed(2)} CC | rata2 kumulatif=${summary.lifetimeAvgCcPerRound.toFixed(2)} CC/ronde`,
    );
    log(`>>> Compliance: ${guard.summaryLine()}`);
    await tg.windowSummary({
      windowIdx,
      round: liveMetrics.openRound,
      txSent: windowTxSent,
      marked: windowMarked,
      unmarked: windowUnmarked,
      burnUsd: windowBurnUsd,
      freePct,
      netCc,
      lifetimeAvgCc: summary.lifetimeAvgCcPerRound,
      complianceLine: guard.summaryLine(),
    });

    if (stopRequested) break;
    const leftMs = windowEndMs - Date.now();
    if (leftMs > 0) {
      log(`>>> Menunggu ${Math.round(leftMs / 1000)}s hingga akhir window 10 menit...`);
      await sleep(leftMs);
    }
  }

  log('=== Stress-Test Army v4 berhenti dengan aman. ===');
  await tg.status(`🛑 <b>Stress-Test Army v4</b> berhenti dengan aman (PID ${process.pid}).\n${guard.summaryLine()}`);
}

// ─── Entrypoint CLI ──────────────────────────────────────────────────────────
async function main() {
  const flags = parseCliArgs(process.argv.slice(2));
  const cfg = buildConfig(flags);

  // v3: uji notifikasi Telegram lewat jalur asli app (load env -> TelegramNotifier -> kirim)
  if (flags.tgTest) {
    const tgt = new TelegramNotifier(cfg);
    if (!tgt.enabled) {
      console.log(`Telegram TIDAK aktif. enabled=${cfg.telegram.enabled} token=${cfg.telegram.botToken ? 'ada' : 'KOSONG'} chatIds=[${cfg.telegram.chatIds.join(',')}]`);
      return;
    }
    console.log(`Kirim tes ke chat: [${cfg.telegram.chatIds.join(', ')}] ...`);
    await tgt.status(`✅ <b>Tes notif v4</b> — ${new Date().toISOString()}`);
    console.log(`Selesai. chat_id efektif setelah kirim: [${tgt.chatIds.join(', ')}] (berubah bila ada migrasi supergroup)`);
    return;
  }

  let wallets = discoverWallets(cfg);

  // v3: tampilkan pembagian cluster (A-H identik mahawallet-bot) lalu keluar
  if (flags.clusters) {
    runClustersCommand(cfg, wallets);
    return;
  }

  // v3: verifikasi saldo riil tiap wallet cluster sesuai token (read-only ACS)
  if (flags.verifyClusters) {
    const gwv = new CantonGateway(cfg);
    await runVerifyClustersCommand(gwv, cfg, wallets);
    return;
  }

  // v3: pratinjau jadwal rotasi N window ke depan (tanpa server)
  if (flags.rotationPlan > 0) {
    runRotationPlanCommand(cfg, flags.rotationPlan);
    return;
  }

  // v3: mode rotasi terkoordinasi — proses ini mengendalikan 1 cluster (--role X / ROLE=)
  if (cfg.role) {
    const gwR = new CantonGateway(cfg);
    await runRotationLoop(gwR, cfg, wallets, { dryRun: flags.dryRun });
    return;
  }

  // v3: batasi pool ke cluster tertentu bila diminta (mis. --cluster E atau --cluster A,B)
  if (flags.cluster) {
    if (!cfg.clusterMapLoaded) throw new Error(`--cluster dipakai tapi cluster map tidak dimuat (${cfg.clusterMapFile || 'clusters.json'} tidak ada)`);
    const filtered = filterWalletsByCluster(wallets, flags.cluster);
    log(`Filter cluster [${flags.cluster.toUpperCase()}]: ${filtered.length} dari ${wallets.length} wallet dipakai.`);
    if (filtered.length === 0) throw new Error(`Tidak ada wallet pada cluster "${flags.cluster}"`);
    wallets = filtered;
  }

  if (flags.offlineSim) {
    runOfflineSimulation(cfg, wallets, flags.simRounds);
    return;
  }

  const gw = new CantonGateway(cfg);

  if (flags.check) {
    await runCheckCommand(gw, cfg, wallets);
    return;
  }

  if (flags.balances) {
    await gw.detectMahaBe();
    await refreshAllWallets(gw, cfg, wallets);
    printBalanceSummary(cfg, wallets);
    return;
  }

  if (flags.fixTpa) {
    await gw.detectMahaBe();
    await runFixTpaCommand(gw, cfg, wallets, flags.dryRun);
    return;
  }

  if (flags.spread) {
    await gw.detectMahaBe();
    await runSpreadCommand(gw, cfg, wallets, flags.spread, flags.dryRun);
    return;
  }

  if (flags.testOne) {
    const mb = await gw.detectMahaBe();
    if (!mb.reachable && !flags.dryRun) {
      throw new Error(`Proxy maha-be tidak terjangkau di ${cfg.mahaBeUrl}`);
    }
    await refreshAllWallets(gw, cfg, wallets);
    printBalanceSummary(cfg, wallets);

    const testCfg = flags.testOne !== 'AUTO'
      ? { ...cfg, enabledTokens: [flags.testOne] }
      : cfg;
    const plan = chooseTransferPlan(testCfg, wallets, Date.now());
    if (!plan) {
      throw new Error(`Tidak ada pasangan wallet bersaldo cukup untuk token ${flags.testOne}`);
    }
    log(`Mengirim 1 transaksi uji [${plan.token}]: ${plan.sender.hint} -> ${plan.receiver.hint} (${plan.amountNum})...`);
    const res = await executeOneTransfer(gw, testCfg, plan, { dryRun: flags.dryRun, verifyCommit: !flags.dryRun });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  await runMainLoop(gw, cfg, wallets, { dryRun: flags.dryRun });
}

// Jalankan main() hanya bila dipanggil langsung (bukan saat di-import oleh unit test)
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main().catch((e) => {
    errLog(e.stack || e.message || String(e));
    process.exit(1);
  });
}
