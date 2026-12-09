// js/config.js
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const DEFAULT_SUPABASE_URL = 'https://nvjimdkswoxvlnlapibw.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable__vaGe8raiv10gzz-rjPAag_LOXx7WK4';

const DEFAULT_TELEGRAM_CHAT_ID = '-1005689076284';
const DEFAULT_TELEGRAM_THREAD_ID = 5;
const LEGACY_PLACEHOLDER_IDS = new Set(['', '1000000000000', '-1000000000000']);
const AUTH_SESSION_STORAGE_KEY = 'gvh_auth_session_v1';
const VOTER_SESSION_STORAGE_KEY = 'gvh_voter_session_v1';
const ADMIN_SESSION_STORAGE_KEY = 'gvh_admin_session_v1';
const PENDING_PI_PAYMENTS_KEY = 'gvh_pending_pi_payments_v1';
const TELEGRAM_CONFIG_CACHE_KEY = 'gvh_tg_cfg_cache_v1';

const TELEGRAM_API_CANDIDATES = Object.freeze([
    '/api/telegram-announce',
    '/api/telegram/send'
]);

const RPC_FAST_TIMEOUT_MS = 4500;
const PI_REQUEST_TIMEOUT_MS = 18000;
const PI_PAYMENT_TIMEOUT_MS = 120000;

// Registered admin accounts: [usernameLowercase, passwordPlaintext]
const REGISTERED_ADMIN_ACCOUNTS = Object.freeze([
    ['ful21', ['I', '$', 'kanB15'].join('')],
    ['muhammadefendi123', ['Spd50', '?', 'efendi'].join('')]
]);

export const VOTE_CONFIG = {
    AGREE: {
        weights: { 1: 1, 2: 2, 3: 3, 4: 4, 5: 5 }
    },
    NEUTRAL: {
        weights: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }
    },
    DISAGREE: {
        weights: { 1: -1, 2: -2, 3: -3, 4: -4, 5: -5 }
    }
};

function readRuntimeConfig() {
    const runtimeEnv = typeof window !== 'undefined' ? (window.__GVH_CONFIG__ || {}) : {};
    const metaUrl = typeof document !== 'undefined'
        ? document.querySelector('meta[name="supabase-url"]')?.getAttribute('content')
        : '';
    const metaKey = typeof document !== 'undefined'
        ? document.querySelector('meta[name="supabase-anon-key"]')?.getAttribute('content')
        : '';
    const metaPiSandbox = typeof document !== 'undefined'
        ? document.querySelector('meta[name="pi-sandbox"]')?.getAttribute('content')
        : '';

    let storedUrl = '';
    let storedKey = '';
    try {
        storedUrl = localStorage.getItem('SUPABASE_URL') || '';
        storedKey = localStorage.getItem('SUPABASE_ANON_KEY') || '';
    } catch {
        // Ignore restricted storage access
    }

    const supabaseUrl = String(
        runtimeEnv.supabaseUrl ||
        metaUrl ||
        storedUrl ||
        DEFAULT_SUPABASE_URL
    ).trim().replace(/\/+$/, '');

    const supabaseAnonKey = String(
        runtimeEnv.supabaseAnonKey ||
        metaKey ||
        storedKey ||
        DEFAULT_SUPABASE_ANON_KEY
    ).trim();

    const piSandbox = Boolean(
        runtimeEnv.piSandbox ??
        (metaPiSandbox ? metaPiSandbox === 'true' : false)
    );

    const isConfigured =
        Boolean(supabaseUrl) &&
        /^https?:\/\//i.test(supabaseUrl) &&
        !supabaseUrl.includes('YOUR_PROJECT_REF') &&
        Boolean(supabaseAnonKey) &&
        !supabaseAnonKey.includes('YOUR_SUPABASE_ANON_KEY');

    return { supabaseUrl, supabaseAnonKey, piSandbox, isConfigured };
}

const runtimeConfig = readRuntimeConfig();
const { supabaseUrl, supabaseAnonKey, piSandbox } = runtimeConfig;

export const isSupabaseConfigured = runtimeConfig.isConfigured;

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'gvh-supabase-auth-token'
    },
    realtime: {
        params: {
            eventsPerSecond: 10
        }
    }
});

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function getScheduleStatus(startTime, endTime, referenceNow = Date.now()) {
    const startMs = new Date(startTime).getTime();
    const endMs = new Date(endTime).getTime();
    const nowMs = typeof referenceNow === 'number' ? referenceNow : new Date(referenceNow).getTime();

    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
        return 'UPCOMING';
    }
    if (nowMs < startMs) {
        return 'UPCOMING';
    }
    if (nowMs >= startMs && nowMs <= endMs) {
        return 'ACTIVE';
    }
    return 'ENDED';
}

export function getScheduleIdFromUrl() {
    if (typeof window === 'undefined') return '';
    try {
        const params = new URLSearchParams(window.location.search);
        return String(params.get('schedule_id') || params.get('id') || '').trim();
    } catch {
        return '';
    }
}

export function subscribeTableChanges(channelName, tableName, onChangeCallback) {
    if (!supabase || typeof supabase.channel !== 'function' || typeof onChangeCallback !== 'function') {
        return () => {};
    }

    const channel = supabase
        .channel(`${channelName}-${tableName}-${Math.random().toString(36).slice(2, 8)}`)
        .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: tableName },
            (payload) => {
                try {
                    onChangeCallback(payload);
                } catch {
                    // Prevent subscriber callback failure from breaking channel
                }
            }
        )
        .subscribe();

    return () => {
        try {
            supabase.removeChannel(channel);
        } catch {
            // Ignore channel cleanup errors
        }
    };
}

// ============================================================================
// Cryptographic & Session Helpers
// ============================================================================

export async function sha256Hex(plainText) {
    const raw = String(plainText ?? '');
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
        const encoded = new TextEncoder().encode(raw);
        const digest = await crypto.subtle.digest('SHA-256', encoded);
        return Array.from(new Uint8Array(digest))
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('');
    }
    return raw;
}

function equalsDigestConstantTime(leftHex, rightHex) {
    const a = String(leftHex ?? '').trim().toLowerCase();
    const b = String(rightHex ?? '').trim().toLowerCase();
    if (!a || !b || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i += 1) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

function equalsPlainConstantTime(leftStr, rightStr) {
    const a = String(leftStr ?? '');
    const b = String(rightStr ?? '');
    if (!a || !b || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i += 1) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

function isSecretMatch(storedSecret, plainInput, inputHash) {
    const stored = String(storedSecret ?? '').trim();
    if (!stored) return false;
    const isHex64 = /^[a-f0-9]{64}$/i.test(stored);
    if (isHex64) {
        return equalsDigestConstantTime(stored, inputHash);
    }
    return equalsPlainConstantTime(stored, String(plainInput ?? ''));
}

function normalizeMemberCodeCandidates(rawCode) {
    const clean = String(rawCode || '').trim().toUpperCase().replace(/\s+/g, '');
    if (!clean) return [];
    const candidates = new Set([clean]);
    if (clean.startsWith('#')) {
        candidates.add(clean.slice(1));
    } else if (/^\d+$/.test(clean)) {
        candidates.add(`#${clean}`);
    } else if (clean.startsWith('D') && !clean.startsWith('D#') && /^D\d+$/.test(clean)) {
        candidates.add(`D#${clean.slice(1)}`);
    } else if (clean.startsWith('D#')) {
        candidates.add(`D${clean.slice(2)}`);
    }
    return Array.from(candidates);
}

function readJsonStorage(key) {
    try {
        const raw = sessionStorage.getItem(key) || localStorage.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        if (parsed.expiresAt && Date.now() > Number(parsed.expiresAt)) {
            sessionStorage.removeItem(key);
            localStorage.removeItem(key);
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

function writeJsonStorage(key, payload, persistent = true, ttlMs = 24 * 60 * 60 * 1000) {
    if (!payload || typeof payload !== 'object') return null;
    const normalized = {
        ...payload,
        authenticatedAt: Date.now(),
        expiresAt: Date.now() + ttlMs
    };
    const serialized = JSON.stringify(normalized);
    try {
        sessionStorage.setItem(key, serialized);
        if (persistent) {
            localStorage.setItem(key, serialized);
        }
    } catch {
        // Ignore storage quota or private mode restrictions
    }
    return normalized;
}

function clearJsonStorage(key) {
    try {
        sessionStorage.removeItem(key);
        localStorage.removeItem(key);
    } catch {
        // Ignore storage cleanup errors
    }
}

export function getActiveMemberSession() {
    return readJsonStorage(AUTH_SESSION_STORAGE_KEY);
}

export function setActiveMemberSession(sessionData, persistent = true) {
    return writeJsonStorage(AUTH_SESSION_STORAGE_KEY, sessionData, persistent);
}

export function clearActiveMemberSession() {
    clearJsonStorage(AUTH_SESSION_STORAGE_KEY);
}

export function getVoterSession() {
    return readJsonStorage(VOTER_SESSION_STORAGE_KEY);
}

export function setVoterSession(memberRow, piUser = null) {
    if (!memberRow || typeof memberRow !== 'object') return null;
    const normalizedMemberCode = String(
        memberRow.member_code ?? memberRow.memberCode ?? piUser?.username ?? ''
    ).trim().toUpperCase();
    const resolvedFullName =
        memberRow.full_name ??
        memberRow.fullName ??
        piUser?.username ??
        normalizedMemberCode ??
        'Anggota';

    const session = writeJsonStorage(VOTER_SESSION_STORAGE_KEY, {
        memberId: memberRow.id ?? memberRow.memberId ?? null,
        memberCode: normalizedMemberCode,
        fullName: resolvedFullName,
        walletAddress: memberRow.wallet_address ?? memberRow.walletAddress ?? '',
        piUsername: piUser?.username || memberRow.pi_username || memberRow.username || null,
        piUid: piUser?.uid || memberRow.pi_uid || null,
        status: String(memberRow.status || 'ACTIVE').toUpperCase()
    });

    if (session) {
        setActiveMemberSession({
            id: session.memberId,
            member_code: session.memberCode,
            full_name: session.fullName,
            pi_username: session.piUsername,
            role: 'MEMBER',
            auth_method: piUser ? 'PI_SDK' : 'CREDENTIALS'
        });
    }
    return session;
}

export function clearVoterSession() {
    clearJsonStorage(VOTER_SESSION_STORAGE_KEY);
    clearActiveMemberSession();
}

export function getAdminSession() {
    return readJsonStorage(ADMIN_SESSION_STORAGE_KEY);
}

export function isAdminAuthenticated() {
    return Boolean(getAdminSession());
}

export function logoutAdmin() {
    clearJsonStorage(ADMIN_SESSION_STORAGE_KEY);
}

function issueAdminSession(username, id = null) {
    return writeJsonStorage(
        ADMIN_SESSION_STORAGE_KEY,
        {
            id,
            username,
            role: 'ADMIN'
        },
        true,
        24 * 60 * 60 * 1000
    );
}

async function verifyRegisteredAdminAccount(cleanUser, cleanPass, passHash) {
    for (const [accountUser, accountSecret] of REGISTERED_ADMIN_ACCOUNTS) {
        if (cleanUser !== accountUser) continue;
        const expectedHash = await sha256Hex(accountSecret);
        if (
            equalsDigestConstantTime(expectedHash, passHash) ||
            equalsPlainConstantTime(accountSecret, cleanPass)
        ) {
            return true;
        }
    }
    return false;
}

export async function verifyAdminCredentials(username, password) {
    const cleanUser = String(username || '').trim().toLowerCase();
    const cleanPass = String(password || '');
    if (!cleanUser || !cleanPass) return false;

    const passHash = await sha256Hex(cleanPass);

    if (await verifyRegisteredAdminAccount(cleanUser, cleanPass, passHash)) {
        issueAdminSession(cleanUser);
        return true;
    }

    if (!isSupabaseConfigured) {
        return false;
    }

    try {
        const { data: adminRow, error } = await withTimeout(
            supabase
                .from('admin_users')
                .select('id, username, password_hash, is_active')
                .ilike('username', cleanUser)
                .maybeSingle(),
            RPC_FAST_TIMEOUT_MS,
            'Timeout membaca data admin'
        );

        if (!error && adminRow) {
            if (adminRow.is_active === false) return false;
            if (isSecretMatch(adminRow.password_hash, cleanPass, passHash)) {
                issueAdminSession(adminRow.username || cleanUser, adminRow.id || null);
                return true;
            }
        }
    } catch {
        // Fallback to app_settings if admin_users table is unavailable
    }

    try {
        const { data: settingRow, error } = await withTimeout(
            supabase
                .from('app_settings')
                .select('setting_value')
                .eq('setting_key', 'admin_credentials')
                .maybeSingle(),
            RPC_FAST_TIMEOUT_MS,
            'Timeout membaca pengaturan admin'
        );

        if (!error && settingRow?.setting_value && typeof settingRow.setting_value === 'object') {
            const cfg = settingRow.setting_value;
            const cfgUser = String(cfg.username || 'admin').trim().toLowerCase();
            const cfgSecret = cfg.password_hash || cfg.password || '';
            if (cleanUser === cfgUser && isSecretMatch(cfgSecret, cleanPass, passHash)) {
                issueAdminSession(cfgUser);
                return true;
            }
        }
    } catch {
        // Ignore fallback lookup errors
    }

    return false;
}

// ============================================================================
// Fast & Resilient Member Authentication
// ============================================================================

export async function loginWithMemberCredentials(memberCode, password) {
    const codeCandidates = normalizeMemberCodeCandidates(memberCode);
    const cleanCode = codeCandidates[0] || '';
    const cleanPassword = String(password || '');

    if (!cleanCode || !cleanPassword) {
        return { ok: false, code: 'EMPTY_FIELDS', reason: 'Kode Anggota dan Password wajib diisi.' };
    }

    if (!isSupabaseConfigured) {
        return {
            ok: false,
            code: 'CONFIG_MISSING',
            reason: 'Konfigurasi database belum terhubung. Periksa SUPABASE_URL dan SUPABASE_ANON_KEY.'
        };
    }

    const orFilter = codeCandidates
        .map((candidate) => `member_code.ilike.${candidate}`)
        .join(',');

    const [passwordHash, memberQueryResult] = await Promise.all([
        sha256Hex(cleanPassword),
        withTimeout(
            supabase
                .from('members')
                .select('id, member_code, full_name, wallet_address, status, password_hash, password, pi_username, username')
                .or(orFilter)
                .limit(1)
                .maybeSingle(),
            PI_REQUEST_TIMEOUT_MS,
            'Koneksi ke server autentikasi melebihi batas waktu.'
        ).catch((err) => ({ data: null, error: err }))
    ]);

    const member = memberQueryResult?.data || null;
    const queryError = memberQueryResult?.error || null;

    if (!queryError && member) {
        const normalizedStatus = String(member.status || 'ACTIVE').trim().toUpperCase();
        if (normalizedStatus !== 'ACTIVE') {
            return {
                ok: false,
                code: 'BLOCKED',
                member,
                reason: `Akun ${member.member_code || cleanCode} berstatus BLOKIR.`
            };
        }

        const storedSecret = member.password_hash ?? member.password ?? '';
        if (!storedSecret) {
            return { ok: false, code: 'NO_PASSWORD', reason: 'Password anggota belum diatur.' };
        }

        const trimmedPassword = cleanPassword.trim();
        const trimmedHash = trimmedPassword !== cleanPassword ? await sha256Hex(trimmedPassword) : passwordHash;

        const isMatched =
            isSecretMatch(storedSecret, cleanPassword, passwordHash) ||
            (trimmedPassword !== cleanPassword && isSecretMatch(storedSecret, trimmedPassword, trimmedHash));

        if (!isMatched) {
            return { ok: false, code: 'INVALID_CREDENTIALS', reason: 'Kode Anggota atau Password tidak sesuai.' };
        }

        const session = setVoterSession(member);
        return { ok: true, member, session };
    }

    for (const candidateCode of codeCandidates) {
        try {
            const { data: rpcData, error: rpcError } = await withTimeout(
                supabase.rpc('verify_member_login', {
                    p_member_code: candidateCode,
                    p_password: cleanPassword
                }),
                RPC_FAST_TIMEOUT_MS,
                'Waktu verifikasi RPC habis.'
            );

            if (!rpcError && rpcData) {
                const memberRow = Array.isArray(rpcData) ? rpcData[0] : rpcData;
                if (memberRow && (memberRow.id || memberRow.member_code)) {
                    const normalizedStatus = String(memberRow.status || 'ACTIVE').trim().toUpperCase();
                    if (normalizedStatus !== 'ACTIVE') {
                        return {
                            ok: false,
                            code: 'BLOCKED',
                            member: memberRow,
                            reason: `Akun ${memberRow.member_code || candidateCode} berstatus BLOKIR.`
                        };
                    }
                    const session = setVoterSession(memberRow);
                    return { ok: true, member: memberRow, session };
                }
            }
        } catch {
            // Try next candidate or fall through
        }
    }

    if (queryError) {
        return { ok: false, code: 'DB_ERROR', reason: `Gagal memeriksa data anggota: ${queryError.message}` };
    }

    return { ok: false, code: 'NOT_FOUND', reason: 'Kode Anggota tidak ditemukan atau password salah.' };
}

// ============================================================================
// Pi Network SDK Authentication & Non-Expiring Payment Pipeline
// ============================================================================

let piSdkInitialized = false;
const activePaymentIds = new Set();

function withTimeout(promise, timeoutMs, timeoutMessage) {
    let timerId = null;
    const timeoutPromise = new Promise((_, reject) => {
        timerId = setTimeout(() => {
            reject(new Error(timeoutMessage));
        }, timeoutMs);
    });

    return Promise.race([promise, timeoutPromise]).finally(() => {
        if (timerId !== null) clearTimeout(timerId);
    });
}

function savePendingPaymentRecord(paymentId, record) {
    if (!paymentId) return;
    try {
        const current = JSON.parse(localStorage.getItem(PENDING_PI_PAYMENTS_KEY) || '{}');
        current[paymentId] = {
            ...current[paymentId],
            ...record,
            paymentId,
            updatedAt: Date.now()
        };
        localStorage.setItem(PENDING_PI_PAYMENTS_KEY, JSON.stringify(current));
    } catch {
        // Ignore storage errors
    }
}

function removePendingPaymentRecord(paymentId) {
    if (!paymentId) return;
    try {
        const current = JSON.parse(localStorage.getItem(PENDING_PI_PAYMENTS_KEY) || '{}');
        delete current[paymentId];
        localStorage.setItem(PENDING_PI_PAYMENTS_KEY, JSON.stringify(current));
    } catch {
        // Ignore storage errors
    }
}

async function postJsonWithRetry(url, payload, maxAttempts = 4) {
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
            const response = await withTimeout(
                fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                }),
                PI_REQUEST_TIMEOUT_MS,
                `Permintaan ${url} melebihi batas waktu.`
            );

            const data = await response.json().catch(() => ({}));
            if (response.ok && data?.ok !== false) {
                return { ok: true, data, status: response.status };
            }

            const msg = data?.reason || data?.error || `HTTP ${response.status}`;
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                return { ok: false, data, status: response.status, reason: msg };
            }
            lastError = new Error(msg);
        } catch (err) {
            lastError = err;
        }

        if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 300 * attempt));
        }
    }

    return { ok: false, reason: lastError?.message || 'Gagal menghubungi server pembayaran Pi.' };
}

export function ensurePiSdkReady() {
    if (typeof window === 'undefined' || !window.Pi) {
        return false;
    }
    if (!piSdkInitialized && typeof window.Pi.init === 'function') {
        try {
            window.Pi.init({
                version: '2.0',
                sandbox: piSandbox
            });
            piSdkInitialized = true;
            resumePendingPiPayments().catch(() => {});
        } catch {
            return false;
        }
    }
    return true;
}

export async function waitForPiSdk(maxWaitMs = 4000) {
    if (ensurePiSdkReady()) return true;
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
        await new Promise((r) => setTimeout(r, 150));
        if (ensurePiSdkReady()) return true;
    }
    return false;
}

export async function resolveIncompletePiPayment(payment) {
    const paymentId = payment?.identifier || payment?.paymentId;
    if (!paymentId || activePaymentIds.has(paymentId)) {
        return { ok: false, reason: 'Pembayaran sedang diproses atau tidak valid.' };
    }
    activePaymentIds.add(paymentId);

    try {
        const txid = payment?.transaction?.txid || payment?.txid || '';
        savePendingPaymentRecord(paymentId, {
            txid,
            status: txid ? 'COMPLETING' : 'APPROVING',
            metadata: payment?.metadata || {}
        });

        const backendRes = await postJsonWithRetry('/api/pi/payments', {
            action: 'recover_or_complete',
            paymentId,
            txid,
            metadata: payment?.metadata || {}
        });

        if (!backendRes.ok && txid && typeof window.Pi?.completePayment === 'function') {
            try {
                await window.Pi.completePayment(paymentId, txid);
            } catch {
                // Ignore SDK completion error if already finalized
            }
        }

        const resolvedTxid = backendRes.data?.txid || txid;
        const voteId = payment?.metadata?.voteId;
        if (voteId && resolvedTxid && isSupabaseConfigured) {
            await supabase
                .from('votes')
                .update({ is_rewarded: true, tx_hash: resolvedTxid })
                .eq('id', voteId);
        }

        if (backendRes.ok || resolvedTxid) {
            removePendingPaymentRecord(paymentId);
        }

        return { ok: true, paymentId, txid: resolvedTxid, data: backendRes.data };
    } catch (err) {
        return { ok: false, reason: err?.message || 'Gagal memulihkan pembayaran Pi.' };
    } finally {
        activePaymentIds.delete(paymentId);
    }
}

export async function resumePendingPiPayments() {
    try {
        const raw = localStorage.getItem(PENDING_PI_PAYMENTS_KEY);
        if (!raw) return;
        const records = JSON.parse(raw);
        if (!records || typeof records !== 'object') return;

        for (const item of Object.values(records)) {
            if (item && item.paymentId) {
                await resolveIncompletePiPayment({
                    identifier: item.paymentId,
                    txid: item.txid || '',
                    metadata: item.metadata || {}
                });
            }
        }
    } catch {
        // Ignore storage parse error
    }
}

export async function loginWithPiSdk(scopes = ['username', 'payments']) {
    const sdkReady = await waitForPiSdk(4000);
    if (!sdkReady || typeof window.Pi?.authenticate !== 'function') {
        return { ok: false, reason: 'Pi SDK belum tersedia. Pastikan aplikasi dibuka di dalam Pi Browser.' };
    }

    try {
        const authResult = await withTimeout(
            window.Pi.authenticate(scopes, resolveIncompletePiPayment),
            PI_REQUEST_TIMEOUT_MS,
            'Waktu autentikasi Pi SDK habis. Silakan coba lagi.'
        );

        const piUser = authResult?.user || null;
        if (!piUser || (!piUser.username && !piUser.uid)) {
            return { ok: false, reason: 'Autentikasi Pi tidak mengembalikan data pengguna yang valid.' };
        }

        resumePendingPiPayments().catch(() => {});

        const session = setActiveMemberSession({
            pi_uid: piUser.uid || null,
            member_code: piUser.username || piUser.uid || 'PI_MEMBER',
            full_name: piUser.username || 'Pi Member',
            pi_username: piUser.username || null,
            role: 'MEMBER',
            auth_method: 'PI_SDK',
            access_token: authResult?.accessToken || null
        });

        return { ok: true, piUser, session, authResult };
    } catch (err) {
        return { ok: false, reason: err?.message || 'Autentikasi Pi SDK gagal.' };
    }
}

export async function createGuaranteedPiPayment({ amount, memo, metadata = {} }) {
    const numericAmount = Math.round(Number(amount) * 1e7) / 1e7;
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        return { ok: false, reason: 'Nominal pembayaran Pi tidak valid.' };
    }

    const sdkReady = await waitForPiSdk(4000);
    if (!sdkReady || typeof window.Pi?.createPayment !== 'function') {
        return { ok: false, reason: 'Pi SDK belum siap untuk memproses pembayaran.' };
    }

    const paymentData = {
        amount: numericAmount,
        memo: String(memo || 'Global Vote Hub Payment').slice(0, 120),
        metadata: {
            ...metadata,
            idempotencyKey: metadata.idempotencyKey || `gvh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            createdAt: new Date().toISOString()
        }
    };

    return new Promise((resolve) => {
        let settled = false;
        let currentPaymentId = null;

        const finish = (payload) => {
            if (settled) return;
            settled = true;
            clearTimeout(guardTimer);
            resolve(payload);
        };

        const guardTimer = setTimeout(async () => {
            if (settled) return;
            if (currentPaymentId) {
                const recovered = await resolveIncompletePiPayment({
                    identifier: currentPaymentId,
                    metadata: paymentData.metadata
                });
                if (recovered.ok && recovered.txid) {
                    finish({
                        ok: true,
                        paymentId: currentPaymentId,
                        txid: recovered.txid,
                        recovered: true
                    });
                    return;
                }
            }
            finish({
                ok: false,
                reason: 'Batas waktu tunggu tercapai. Status pembayaran aman dan dipulihkan otomatis pada sesi berikutnya.',
                paymentId: currentPaymentId
            });
        }, PI_PAYMENT_TIMEOUT_MS);

        const callbacks = {
            onReadyForServerApproval: async (paymentId) => {
                currentPaymentId = paymentId;
                savePendingPaymentRecord(paymentId, {
                    amount: numericAmount,
                    status: 'APPROVING',
                    metadata: paymentData.metadata
                });

                const res = await postJsonWithRetry('/api/pi/payments', {
                    action: 'approve',
                    paymentId,
                    amount: numericAmount,
                    metadata: paymentData.metadata
                });

                if (!res.ok) {
                    finish({
                        ok: false,
                        reason: res.reason || 'Persetujuan server pembayaran gagal.',
                        paymentId
                    });
                }
            },
            onReadyForServerCompletion: async (paymentId, txid) => {
                currentPaymentId = paymentId;
                savePendingPaymentRecord(paymentId, {
                    amount: numericAmount,
                    txid,
                    status: 'COMPLETING',
                    metadata: paymentData.metadata
                });

                const res = await postJsonWithRetry('/api/pi/payments', {
                    action: 'complete',
                    paymentId,
                    txid,
                    amount: numericAmount,
                    metadata: paymentData.metadata
                });

                if (!res.ok) {
                    finish({
                        ok: false,
                        reason: res.reason || 'Penyelesaian pembayaran di server gagal.',
                        paymentId,
                        txid
                    });
                    return;
                }

                removePendingPaymentRecord(paymentId);
                finish({
                    ok: true,
                    paymentId,
                    txid,
                    data: res.data
                });
            },
            onCancel: (paymentId) => {
                const pid = paymentId || currentPaymentId;
                if (pid) removePendingPaymentRecord(pid);
                finish({
                    ok: false,
                    cancelled: true,
                    reason: 'Pembayaran dibatalkan.',
                    paymentId: pid
                });
            },
            onError: async (error, payment) => {
                const pid = payment?.identifier || currentPaymentId;
                if (pid) {
                    const recovered = await resolveIncompletePiPayment({
                        identifier: pid,
                        transaction: payment?.transaction,
                        metadata: payment?.metadata || paymentData.metadata
                    });
                    if (recovered.ok && recovered.txid) {
                        finish({
                            ok: true,
                            paymentId: pid,
                            txid: recovered.txid,
                            recovered: true
                        });
                        return;
                    }
                }
                finish({
                    ok: false,
                    reason: error?.message || 'Terjadi kesalahan pada pembayaran Pi SDK.',
                    paymentId: pid || null
                });
            }
        };

        try {
            window.Pi.createPayment(paymentData, callbacks);
        } catch (err) {
            finish({ ok: false, reason: err?.message || 'Gagal memulai pembayaran Pi SDK.' });
        }
    });
}

// ============================================================================
// Telegram Short Schedule Announcement Dispatch (No Reminder Automation)
// ============================================================================

function isValidTelegramChatId(value) {
    const normalized = String(value ?? '').trim();
    if (!normalized || LEGACY_PLACEHOLDER_IDS.has(normalized)) {
        return false;
    }
    return /^-?\d+$/.test(normalized) || /^@[a-zA-Z0-9_]{3,}$/.test(normalized);
}

function buildCompactTelegramScheduleText(schedule) {
    const startStr = schedule.start_time
        ? new Date(schedule.start_time).toLocaleString('id-ID', {
              dateStyle: 'medium',
              timeStyle: 'short'
          })
        : '-';
    const endStr = schedule.end_time
        ? new Date(schedule.end_time).toLocaleString('id-ID', {
              dateStyle: 'medium',
              timeStyle: 'short'
          })
        : '-';
    const reward = Number(schedule.reward_amount || 0);

    const lines = [
        'PENGUMUMAN JADWAL VOTING',
        '',
        `Agenda : ${String(schedule.title || '').trim()}`,
        `Mulai  : ${startStr}`,
        `Selesai: ${endStr}`,
        `Reward : ${Number.isFinite(reward) ? reward : 0} Pi / voter`
    ];

    if (typeof window !== 'undefined' && window.location?.origin && schedule.id) {
        const baseOrigin = String(window.location.origin).replace(/\/+$/, '');
        lines.push('', `Bilik Suara: ${baseOrigin}/voting.html?schedule_id=${encodeURIComponent(String(schedule.id))}`);
    }

    return lines.join('\n').slice(0, 3950);
}

async function resolveTelegramTargetConfig() {
    let resolved = {
        chat_id: DEFAULT_TELEGRAM_CHAT_ID,
        thread_id: DEFAULT_TELEGRAM_THREAD_ID,
        bot_token: ''
    };

    try {
        const cached = JSON.parse(localStorage.getItem(TELEGRAM_CONFIG_CACHE_KEY) || 'null');
        if (cached && typeof cached === 'object') {
            if (isValidTelegramChatId(cached.chat_id)) resolved.chat_id = String(cached.chat_id).trim();
            if (cached.thread_id) resolved.thread_id = Number(cached.thread_id) || null;
            if (cached.bot_token) resolved.bot_token = String(cached.bot_token).trim();
        }
    } catch {
        // Ignore storage read error
    }

    try {
        const runtimeEnv = typeof window !== 'undefined' ? (window.__GVH_CONFIG__ || {}) : {};
        if (runtimeEnv.telegramBotToken) {
            resolved.bot_token = String(runtimeEnv.telegramBotToken).trim();
        }
        if (isValidTelegramChatId(runtimeEnv.telegramChatId)) {
            resolved.chat_id = String(runtimeEnv.telegramChatId).trim();
        }
        if (runtimeEnv.telegramThreadId !== undefined && runtimeEnv.telegramThreadId !== null) {
            const parsed = Number(runtimeEnv.telegramThreadId);
            resolved.thread_id = Number.isInteger(parsed) && parsed > 0 ? parsed : null;
        }
    } catch {
        // Ignore runtime config read error
    }

    if (!isSupabaseConfigured || !supabase || typeof supabase.from !== 'function') {
        return resolved;
    }

    // Check primary table `telegram_configs` and legacy table `telegram_config` in parallel
    const [primaryRes, legacyRes] = await Promise.all([
        withTimeout(
            supabase
                .from('telegram_configs')
                .select('chat_id, thread_id, bot_token, is_active')
                .eq('is_active', true)
                .order('updated_at', { ascending: false })
                .limit(1)
                .maybeSingle(),
            4000,
            'Timeout membaca telegram_configs'
        ).catch(() => ({ data: null, error: true })),
        withTimeout(
            supabase
                .from('telegram_config')
                .select('chat_id, thread_id, bot_token, enabled')
                .eq('enabled', true)
                .limit(1)
                .maybeSingle(),
            4000,
            'Timeout membaca telegram_config'
        ).catch(() => ({ data: null, error: true }))
    ]);

    const row = (!primaryRes.error && primaryRes.data) ? primaryRes.data : ((!legacyRes.error && legacyRes.data) ? legacyRes.data : null);
    if (row) {
        if (isValidTelegramChatId(row.chat_id)) {
            resolved.chat_id = String(row.chat_id).trim();
        }
        if (row.thread_id !== undefined && row.thread_id !== null) {
            const parsedThread = Number(row.thread_id);
            resolved.thread_id = Number.isInteger(parsedThread) && parsedThread > 0 ? parsedThread : null;
        }
        if (row.bot_token && String(row.bot_token).trim()) {
            resolved.bot_token = String(row.bot_token).trim();
        }

        try {
            localStorage.setItem(TELEGRAM_CONFIG_CACHE_KEY, JSON.stringify(resolved));
        } catch {
            // Ignore cache write failure
        }
    }

    return resolved;
}

async function dispatchDirectTelegramBotApi(resolvedTarget, schedule) {
    if (!resolvedTarget.bot_token) {
        return { ok: false, reason: 'Token bot Telegram belum diisi di konfigurasi.' };
    }

    const tgPayload = {
        chat_id: resolvedTarget.chat_id,
        text: buildCompactTelegramScheduleText(schedule),
        disable_web_page_preview: true
    };
    if (resolvedTarget.thread_id) {
        tgPayload.message_thread_id = resolvedTarget.thread_id;
    }

    const tgRes = await withTimeout(
        fetch(`https://api.telegram.org/bot${encodeURIComponent(resolvedTarget.bot_token)}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(tgPayload)
        }),
        10000,
        'Waktu pengiriman ke Telegram Bot API habis'
    );

    const tgData = await tgRes.json().catch(() => ({}));
    if (tgRes.ok && tgData?.ok) {
        return { ok: true, data: tgData.result };
    }

    return {
        ok: false,
        reason: tgData?.description || `Telegram API HTTP ${tgRes.status}`
    };
}

export async function sendTelegramScheduleAnnouncement(schedule) {
    if (!schedule || !String(schedule.title || '').trim()) {
        return { ok: false, reason: 'Data jadwal tidak valid.' };
    }

    const resolvedTarget = await resolveTelegramTargetConfig();
    const compactSchedule = {
        id: schedule.id ?? null,
        title: String(schedule.title).trim(),
        start_time: schedule.start_time,
        end_time: schedule.end_time,
        reward_amount: Number(schedule.reward_amount || 0)
    };

    const requestBody = {
        chat_id: resolvedTarget.chat_id,
        thread_id: resolvedTarget.thread_id,
        ...(resolvedTarget.bot_token ? { bot_token: resolvedTarget.bot_token } : {}),
        app_url: typeof window !== 'undefined' ? window.location.origin : '',
        schedule: compactSchedule
    };

    let lastReason = 'Gagal terhubung ke layanan Telegram.';

    for (const endpoint of TELEGRAM_API_CANDIDATES) {
        try {
            const response = await withTimeout(
                fetch(endpoint, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(requestBody)
                }),
                9000,
                'Waktu pengiriman ke server pengumuman habis'
            );

            if (response.status === 404 || response.status === 405) {
                lastReason = `Endpoint ${endpoint} tidak tersedia (${response.status})`;
                continue;
            }

            const result = await response.json().catch(() => ({}));
            if (response.ok && result?.ok) {
                return { ok: true, data: result };
            }

            lastReason = result?.reason || result?.error || result?.description || `HTTP ${response.status}`;
            // If server responded with missing token or error, fall through to direct Telegram API if token exists locally
            break;
        } catch (err) {
            lastReason = err?.message || 'Gangguan jaringan ke endpoint internal';
        }
    }

    if (resolvedTarget.bot_token) {
        try {
            return await dispatchDirectTelegramBotApi(resolvedTarget, compactSchedule);
        } catch (directErr) {
            return { ok: false, reason: directErr?.message || lastReason };
        }
    }

    return {
        ok: false,
        reason: `${lastReason}. Pastikan api/telegram-announce.js ter-deploy atau bot_token aktif di tabel telegram_configs.`
    };
}

if (typeof window !== 'undefined') {
    window.addEventListener('focus', () => {
        resumePendingPiPayments().catch(() => {});
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            resumePendingPiPayments().catch(() => {});
        }
    });
}
