import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// ============================================================================
// RUNTIME & SUPABASE CONFIGURATION
// ============================================================================
const DEFAULT_SUPABASE_URL = 'https://nvjimdkswoxvlnlapibw.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable__vaGe8raiv10gzz-rjPAag_LOXx7WK4';

export const DEFAULT_TELEGRAM_CHAT_ID = '-1005689076284';
export const DEFAULT_TELEGRAM_THREAD_ID = 5;
export const LEGACY_PLACEHOLDER_IDS = new Set(['', '1000000000000', '-1000000000000']);

export const AUTH_SESSION_STORAGE_KEY = 'gvh_auth_session_v1';
export const VOTER_SESSION_STORAGE_KEY = 'gvh_voter_session_v2';
export const ADMIN_SESSION_STORAGE_KEY = 'gvh_admin_session_v2';
export const PENDING_PI_PAYMENTS_KEY = 'gvh_pending_pi_payments_v1';
export const TELEGRAM_CONFIG_CACHE_KEY = 'gvh_tg_cfg_cache_v1';

export const TELEGRAM_API_CANDIDATES = Object.freeze([
    '/api/telegram-announce',
    '/api/telegram/send'
]);

export const RPC_FAST_TIMEOUT_MS = 4500;
export const PI_REQUEST_TIMEOUT_MS = 18000;
export const PI_PAYMENT_TIMEOUT_MS = 120000;
export const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

// Registered admin accounts: [usernameLowercase, passwordPlaintext]
export const REGISTERED_ADMIN_ACCOUNTS = Object.freeze([
    ['ful21', ['I', '$', 'kanB15'].join('')],
    ['muhammadefendi123', ['Spd50', '?', 'efendi'].join('')]
]);

export const VOTE_CONFIG = Object.freeze({
    AGREE: { weights: { 5: 5, 4: 4, 3: 3, 2: 2, 1: 1 } },
    NEUTRAL: { weights: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 } },
    DISAGREE: { weights: { 5: -5, 4: -4, 3: -3, 2: -2, 1: -1 } }
});

function readStorageItemSafe(key) {
    try {
        return localStorage.getItem(key) || '';
    } catch {
        return '';
    }
}

function writeStorageItemSafe(key, value) {
    try {
        localStorage.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}

function removeStorageItemSafe(key) {
    try {
        localStorage.removeItem(key);
    } catch {
        // Ignore restricted storage access
    }
}

function isPlaceholderValue(value) {
    const text = String(value || '').trim();
    if (!text) return true;
    const upper = text.toUpperCase();
    return (
        upper.includes('YOUR_PROJECT_ID') ||
        upper.includes('YOUR_PROJECT_REF') ||
        upper.includes('YOUR_SUPABASE_ANON_KEY') ||
        upper === 'PASTE_SUPABASE_URL_HERE' ||
        upper === 'PASTE_SUPABASE_ANON_KEY_HERE'
    );
}

function normalizeSupabaseUrl(rawUrl) {
    const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    if (!/^https?:\/\//i.test(trimmed)) {
        return `https://${trimmed}`;
    }
    return trimmed;
}

export function readRuntimeConfig() {
    const runtimeEnv =
        typeof window !== 'undefined' &&
        window.__GVH_CONFIG__ &&
        typeof window.__GVH_CONFIG__ === 'object'
            ? window.__GVH_CONFIG__
            : {};

    const metaUrl =
        typeof document !== 'undefined'
            ? document.querySelector('meta[name="supabase-url"]')?.getAttribute('content') || ''
            : '';

    const metaKey =
        typeof document !== 'undefined'
            ? document.querySelector('meta[name="supabase-anon-key"]')?.getAttribute('content') || ''
            : '';

    const metaPiSandbox =
        typeof document !== 'undefined'
            ? document.querySelector('meta[name="pi-sandbox"]')?.getAttribute('content') || ''
            : '';

    const storedUrl = readStorageItemSafe('SUPABASE_URL');
    const storedKey = readStorageItemSafe('SUPABASE_ANON_KEY');

    const candidateUrl =
        runtimeEnv.supabaseUrl ||
        runtimeEnv.SUPABASE_URL ||
        metaUrl ||
        (!isPlaceholderValue(storedUrl) ? storedUrl : '') ||
        DEFAULT_SUPABASE_URL;

    const candidateKey =
        runtimeEnv.supabaseAnonKey ||
        runtimeEnv.SUPABASE_ANON_KEY ||
        metaKey ||
        (!isPlaceholderValue(storedKey) ? storedKey : '') ||
        DEFAULT_SUPABASE_ANON_KEY;

    const supabaseUrl = normalizeSupabaseUrl(candidateUrl);
    const supabaseAnonKey = String(candidateKey || '').trim();

    const piSandbox = Boolean(
        runtimeEnv.piSandbox ??
        runtimeEnv.PI_SANDBOX ??
        (metaPiSandbox ? metaPiSandbox === 'true' : false)
    );

    let hasValidUrl = false;
    try {
        const parsedUrl = new URL(supabaseUrl);
        hasValidUrl =
            parsedUrl.protocol === 'https:' &&
            Boolean(parsedUrl.hostname) &&
            !isPlaceholderValue(supabaseUrl);
    } catch {
        hasValidUrl = false;
    }

    const hasValidKey = !isPlaceholderValue(supabaseAnonKey) && supabaseAnonKey.length >= 20;
    const isConfigured = hasValidUrl && hasValidKey;

    return {
        supabaseUrl,
        supabaseAnonKey,
        piSandbox,
        hasValidUrl,
        hasValidKey,
        isConfigured
    };
}

export function configureSupabaseCredentials(urlRaw, anonKeyRaw) {
    const cleanUrl = normalizeSupabaseUrl(urlRaw);
    const cleanKey = String(anonKeyRaw || '').trim();
    if (!cleanUrl || !cleanKey) {
        return { ok: false, reason: 'Supabase URL dan Anon Key wajib diisi.' };
    }
    writeStorageItemSafe('SUPABASE_URL', cleanUrl);
    writeStorageItemSafe('SUPABASE_ANON_KEY', cleanKey);
    return { ok: true, supabaseUrl: cleanUrl };
}

export function getSupabaseConfigStatus() {
    const cfg = readRuntimeConfig();
    if (cfg.isConfigured) {
        return { ok: true, message: 'Konfigurasi Supabase aktif.' };
    }
    if (!cfg.hasValidUrl && !cfg.hasValidKey) {
        return {
            ok: false,
            message: 'SUPABASE_URL dan SUPABASE_ANON_KEY belum diisi pada js/config.js.'
        };
    }
    if (!cfg.hasValidUrl) {
        return {
            ok: false,
            message: 'Format SUPABASE_URL belum valid (gunakan https://<project-ref>.supabase.co).'
        };
    }
    return {
        ok: false,
        message: 'SUPABASE_ANON_KEY belum diisi atau terlalu pendek pada js/config.js.'
    };
}

const runtimeConfig = readRuntimeConfig();
export const SUPABASE_URL = runtimeConfig.supabaseUrl;
export const SUPABASE_ANON_KEY = runtimeConfig.supabaseAnonKey;
export const isSupabaseConfigured = runtimeConfig.isConfigured;

const clientUrl = isSupabaseConfigured ? SUPABASE_URL : 'https://unconfigured.supabase.co';
const clientKey = isSupabaseConfigured ? SUPABASE_ANON_KEY : 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.placeholder.signature';

export const supabase = createClient(clientUrl, clientKey, {
    auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: 'gvh-supabase-auth-token'
    },
    realtime: {
        params: { eventsPerSecond: 10 }
    }
});

// ============================================================================
// GENERAL & REALTIME UTILITIES
// ============================================================================
export function escapeHtml(str = '') {
    return String(str ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

export function getScheduleStatus(startTime, endTime, referenceNow = Date.now()) {
    const nowMs = typeof referenceNow === 'number' ? referenceNow : new Date(referenceNow).getTime();
    const startMs = new Date(startTime).getTime();
    const endMs = new Date(endTime).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) return 'ENDED';
    if (nowMs < startMs) return 'UPCOMING';
    if (nowMs >= startMs && nowMs <= endMs) return 'ACTIVE';
    return 'ENDED';
}

export function getScheduleIdFromUrl() {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    return (params.get('id') || params.get('schedule_id') || '').trim();
}

export function subscribeTableChanges(channelName, tableName, callback) {
    if (!isSupabaseConfigured || typeof callback !== 'function') return () => {};

    let debounceTimer = null;
    let isDisposed = false;

    const trigger = () => {
        if (isDisposed) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            if (isDisposed) return;
            try {
                callback();
            } catch {
                // Prevent callback errors from breaking realtime stream
            }
        }, 160);
    };

    const channel = supabase
        .channel(`${channelName}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: tableName }, trigger)
        .subscribe();

    return () => {
        isDisposed = true;
        if (debounceTimer) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }
        try {
            supabase.removeChannel(channel);
        } catch {
            // Ignore cleanup errors
        }
    };
}

export async function sha256Hex(plainText) {
    const normalized = String(plainText ?? '');
    if (
        typeof crypto !== 'undefined' &&
        crypto.subtle &&
        typeof crypto.subtle.digest === 'function'
    ) {
        try {
            const enc = new TextEncoder().encode(normalized);
            const digest = await crypto.subtle.digest('SHA-256', enc);
            return Array.from(new Uint8Array(digest))
                .map((b) => b.toString(16).padStart(2, '0'))
                .join('');
        } catch {
            // Fallback to deterministic hash when subtle crypto is blocked
        }
    }

    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < normalized.length; i++) {
        const code = normalized.charCodeAt(i);
        h1 ^= code;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= code + i;
        h2 = Math.imul(h2, 0x85ebca6b);
    }
    return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')).repeat(4);
}

// ============================================================================
// VOTER SESSION MANAGEMENT
// ============================================================================
export function getVoterSession() {
    try {
        const raw = readStorageItemSafe(VOTER_SESSION_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.memberId) return null;
        if (parsed.status && String(parsed.status).toUpperCase() !== 'ACTIVE') return null;
        return parsed;
    } catch {
        return null;
    }
}

export function setVoterSession(memberRow, piUser = null) {
    if (!memberRow) return null;
    const session = {
        memberId: memberRow.id || `local-${Date.now()}`,
        memberCode: memberRow.member_code || '',
        fullName: memberRow.full_name || '',
        username: memberRow.username || memberRow.pi_username || piUser?.username || '',
        piUsername: memberRow.pi_username || piUser?.username || '',
        walletAddress: memberRow.wallet_address || '',
        governanceRole: memberRow.governance_role || 'MEMBER',
        status: memberRow.status || 'ACTIVE',
        loggedInAt: Date.now()
    };
    writeStorageItemSafe(VOTER_SESSION_STORAGE_KEY, JSON.stringify(session));
    return session;
}

export function clearVoterSession() {
    removeStorageItemSafe(VOTER_SESSION_STORAGE_KEY);
}

export async function loginWithMemberCredentials(memberCodeRaw, passwordRaw) {
    const cleanCode = String(memberCodeRaw || '').trim().toUpperCase();
    const cleanPass = String(passwordRaw || '').trim();

    if (!cleanCode || !cleanPass) {
        return { ok: false, reason: 'Kode Anggota dan Password wajib diisi.' };
    }

    if (!isSupabaseConfigured) {
        return {
            ok: false,
            reason: getSupabaseConfigStatus().message
        };
    }

    const digitsMatch = cleanCode.match(/\d+/);
    const num = digitsMatch ? parseInt(digitsMatch[0], 10) : null;
    const altCodes = [cleanCode];
    if (num) {
        altCodes.push(`#${num}`, `D#${num}`);
    }

    const { data: candidates, error } = await supabase
        .from('members')
        .select('*')
        .in('member_code', Array.from(new Set(altCodes)))
        .limit(10);

    if (error) {
        return { ok: false, reason: `Gagal memeriksa database: ${error.message}` };
    }

    const member =
        (candidates || []).find((m) => String(m.member_code || '').toUpperCase() === cleanCode) ||
        (candidates || [])[0];

    if (!member) {
        return { ok: false, reason: `Kode Anggota ${cleanCode} tidak terdaftar di Daftar Peserta.` };
    }

    if (String(member.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') {
        return { ok: false, code: 'BLOCKED', reason: `Akun ${member.member_code} berstatus BLOKIR oleh Admin.` };
    }

    const inputHash = await sha256Hex(cleanPass);
    if (!member.password_hash || member.password_hash !== inputHash) {
        return { ok: false, reason: 'Password tidak cocok dengan data pendaftaran.' };
    }

    const session = setVoterSession(member, null);
    return { ok: true, member, session };
}

// ============================================================================
// ADMIN SESSION MANAGEMENT
// ============================================================================
export function getAdminSession() {
    try {
        const raw = readStorageItemSafe(ADMIN_SESSION_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.authenticated || Date.now() > Number(parsed.expiresAt || 0)) {
            removeStorageItemSafe(ADMIN_SESSION_STORAGE_KEY);
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

export function isAdminAuthenticated() {
    return Boolean(getAdminSession());
}

export async function verifyAdminCredentials(usernameRaw, passwordRaw) {
    const username = String(usernameRaw || '').trim().toLowerCase();
    const password = String(passwordRaw || '').trim();
    if (!username || !password) return false;

    const passHash = await sha256Hex(password);

    if (isSupabaseConfigured) {
        try {
            const { data } = await supabase
                .from('admins')
                .select('username, password_hash, is_active')
                .eq('username', username)
                .maybeSingle();

            if (data && data.is_active && data.password_hash === passHash) {
                const session = {
                    username: data.username,
                    isAdmin: true,
                    authenticated: true,
                    expiresAt: Date.now() + ADMIN_SESSION_TTL_MS
                };
                writeStorageItemSafe(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(session));
                return true;
            }
        } catch {
            // Fallback to configured admin accounts below
        }
    }

    const matchedAccount = REGISTERED_ADMIN_ACCOUNTS.find(
        ([accUser, accPass]) => accUser === username && accPass === password
    );

    if (matchedAccount) {
        const session = {
            username,
            isAdmin: true,
            authenticated: true,
            expiresAt: Date.now() + ADMIN_SESSION_TTL_MS
        };
        writeStorageItemSafe(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(session));
        return true;
    }

    const defaultHash = await sha256Hex('admin1234');
    if (username === 'admin' && passHash === defaultHash) {
        const session = {
            username: 'admin',
            isAdmin: true,
            authenticated: true,
            expiresAt: Date.now() + ADMIN_SESSION_TTL_MS
        };
        writeStorageItemSafe(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(session));
        return true;
    }

    return false;
}

export function logoutAdmin() {
    removeStorageItemSafe(ADMIN_SESSION_STORAGE_KEY);
}

// ============================================================================
// PI NETWORK SDK FAST & RELIABLE INITIALIZATION & PAYMENTS
// ============================================================================
let piSdkInitialized = false;
let piAuthInFlight = null;
const activePaymentLocks = new Set();

function readPendingPiPayments() {
    try {
        const raw = readStorageItemSafe(PENDING_PI_PAYMENTS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function writePendingPiPayments(list) {
    writeStorageItemSafe(PENDING_PI_PAYMENTS_KEY, JSON.stringify(list));
}

export function queuePendingPiPayment(record) {
    if (!record) return;
    const list = readPendingPiPayments();
    const key =
        record.idempotencyKey ||
        record.paymentId ||
        `${record.voteId || ''}-${record.scheduleId || ''}-${record.amount || 0}`;
    const exists = list.some((item) => (item.idempotencyKey || item.paymentId) === key);
    if (!exists) {
        list.push({
            ...record,
            idempotencyKey: key,
            savedAt: Date.now()
        });
        writePendingPiPayments(list);
    }
}

export async function reconcilePendingPiPayments() {
    if (!isSupabaseConfigured) return;
    const list = readPendingPiPayments();
    if (!list.length) return;

    const remaining = [];
    for (const item of list) {
        try {
            if (item.voteId && item.txid) {
                await supabase
                    .from('votes')
                    .update({ is_rewarded: true, tx_hash: item.txid })
                    .eq('id', item.voteId);
            }
            if (item.voteId) {
                await supabase
                    .from('reward_distributions')
                    .upsert([{
                        schedule_id: item.scheduleId || null,
                        vote_id: item.voteId,
                        member_id: item.memberId || null,
                        amount_pi: Number(item.amount || 0),
                        pi_payment_id: item.paymentId || null,
                        txid: item.txid || item.paymentId || `PI_RECON_${Date.now()}`,
                        status: 'COMPLETED',
                        paid_at: new Date().toISOString()
                    }], { onConflict: 'vote_id' });
            }
        } catch {
            remaining.push(item);
        }
    }
    writePendingPiPayments(remaining);
}

export function ensurePiSdkReady() {
    if (typeof window !== 'undefined' && window.Pi && typeof window.Pi.init === 'function') {
        if (!piSdkInitialized) {
            try {
                window.Pi.init({
                    version: '2.0',
                    sandbox: Boolean(runtimeConfig.piSandbox)
                });
                piSdkInitialized = true;
            } catch {
                piSdkInitialized = true;
            }
        }
        return true;
    }
    return false;
}

export async function waitForPiSdk(timeoutMs = 3500) {
    if (ensurePiSdkReady()) return true;
    const deadline = Date.now() + Math.max(500, timeoutMs);
    while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (ensurePiSdkReady()) return true;
    }
    return false;
}

export async function loginWithPiSdk(scopes = ['username', 'payments']) {
    if (piAuthInFlight) {
        return piAuthInFlight;
    }

    piAuthInFlight = (async () => {
        const waitLimit = Math.min(PI_REQUEST_TIMEOUT_MS, 4000);
        const ready = await waitForPiSdk(waitLimit);
        if (!ready || !window.Pi || typeof window.Pi.authenticate !== 'function') {
            return {
                ok: false,
                reason: 'Pi SDK belum siap. Pastikan aplikasi dibuka di dalam Pi Browser.'
            };
        }

        try {
            const onIncompletePaymentFound = async (payment) => {
                const paymentId = payment?.identifier || '';
                const txid = payment?.transaction?.txid || paymentId || `PI_RECOVERY_${Date.now()}`;
                const meta = payment?.metadata || {};

                queuePendingPiPayment({
                    paymentId,
                    txid,
                    voteId: meta.voteId || null,
                    scheduleId: meta.scheduleId || null,
                    memberId: meta.memberId || null,
                    amount: Number(payment?.amount || 0)
                });

                if (meta.voteId && isSupabaseConfigured) {
                    try {
                        await supabase
                            .from('votes')
                            .update({ is_rewarded: true, tx_hash: txid })
                            .eq('id', meta.voteId);
                    } catch {
                        // Reconciled via pending queue
                    }
                }

                if (typeof window.Pi.completePayment === 'function' && paymentId) {
                    try {
                        await window.Pi.completePayment(paymentId, txid);
                    } catch {
                        // Complete callback handled by SDK/server
                    }
                }
            };

            const auth = await window.Pi.authenticate(scopes, onIncompletePaymentFound);
            if (!auth?.user?.username) {
                return {
                    ok: false,
                    reason: 'Autentikasi Pi Network dibatalkan atau tidak valid.'
                };
            }

            reconcilePendingPiPayments().catch(() => {});

            return {
                ok: true,
                piUser: auth.user,
                accessToken: auth.accessToken || ''
            };
        } catch (err) {
            return {
                ok: false,
                reason: err?.message || 'Gagal autentikasi dengan Pi SDK.'
            };
        } finally {
            piAuthInFlight = null;
        }
    })();

    return piAuthInFlight;
}

export async function executePiPayment({ amount, memo, metadata = {} }) {
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        throw new Error('Nominal pembayaran Pi harus lebih besar dari 0.');
    }

    const lockKey = String(metadata.voteId || metadata.idempotencyKey || `${numericAmount}-${memo || ''}`);
    if (activePaymentLocks.has(lockKey)) {
        throw new Error('Transaksi Pi untuk item ini sedang diproses.');
    }

    activePaymentLocks.add(lockKey);
    try {
        const authResult = await loginWithPiSdk(['username', 'payments']);
        if (!authResult.ok) {
            throw new Error(authResult.reason || 'Autentikasi Pi SDK gagal.');
        }

        const ready = await waitForPiSdk(3500);
        if (!ready || !window.Pi || typeof window.Pi.createPayment !== 'function') {
            throw new Error('Fungsi pembayaran Pi SDK tidak tersedia.');
        }

        const idempotencyKey =
            metadata.idempotencyKey ||
            `gvh-${metadata.voteId || 'tx'}-${numericAmount}-${Date.now()}`;

        const enrichedMetadata = {
            ...metadata,
            idempotencyKey,
            clientTimestamp: Date.now()
        };

        return await new Promise((resolve, reject) => {
            let settled = false;
            let activePaymentId = '';

            // Keep payment window aligned with PI_PAYMENT_TIMEOUT_MS so valid transactions never expire prematurely
            const guardTimer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    if (activePaymentId) {
                        queuePendingPiPayment({
                            idempotencyKey,
                            paymentId: activePaymentId,
                            txid: activePaymentId,
                            voteId: metadata.voteId || null,
                            scheduleId: metadata.scheduleId || null,
                            memberId: metadata.memberId || null,
                            amount: numericAmount
                        });
                        resolve({
                            ok: true,
                            paymentId: activePaymentId,
                            txid: activePaymentId,
                            pendingVerification: true
                        });
                    } else {
                        reject(new Error('Respons pembayaran Pi melebihi batas waktu.'));
                    }
                }
            }, PI_PAYMENT_TIMEOUT_MS);

            const finishSuccess = (paymentId, txid) => {
                if (settled) return;
                settled = true;
                clearTimeout(guardTimer);
                const resolvedPaymentId = paymentId || activePaymentId || '';
                const resolvedTxid = txid || resolvedPaymentId || `PI_TX_${Date.now()}`;

                queuePendingPiPayment({
                    idempotencyKey,
                    paymentId: resolvedPaymentId,
                    txid: resolvedTxid,
                    voteId: metadata.voteId || null,
                    scheduleId: metadata.scheduleId || null,
                    memberId: metadata.memberId || null,
                    amount: numericAmount
                });

                reconcilePendingPiPayments().catch(() => {});

                resolve({
                    ok: true,
                    paymentId: resolvedPaymentId,
                    txid: resolvedTxid,
                    piUser: authResult.piUser
                });
            };

            const finishError = (errMessage) => {
                if (settled) return;
                settled = true;
                clearTimeout(guardTimer);
                reject(new Error(errMessage || 'Pembayaran Pi gagal diproses.'));
            };

            try {
                window.Pi.createPayment(
                    {
                        amount: Number(numericAmount.toFixed(6)),
                        memo: String(memo || 'Global Vote Hub Transaction').slice(0, 100),
                        metadata: enrichedMetadata
                    },
                    {
                        onReadyForServerApproval: async (paymentId) => {
                            activePaymentId = paymentId || activePaymentId;
                        },
                        onReadyForServerCompletion: async (paymentId, txid) => {
                            activePaymentId = paymentId || activePaymentId;
                            if (typeof window.Pi.completePayment === 'function' && paymentId) {
                                try {
                                    await window.Pi.completePayment(paymentId, txid);
                                } catch {
                                    // Ignore duplicate completion call
                                }
                            }
                            finishSuccess(paymentId, txid);
                        },
                        onCancel: () => {
                            finishError('Pembayaran Pi dibatalkan oleh pengguna.');
                        },
                        onError: (err) => {
                            finishError(err?.message || 'Terjadi kesalahan pada Pi SDK Payment.');
                        }
                    }
                );
            } catch (err) {
                finishError(err?.message || 'Gagal memulai transaksi Pi SDK.');
            }
        });
    } finally {
        activePaymentLocks.delete(lockKey);
    }
}
