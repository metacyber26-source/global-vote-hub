// js/config.js
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const DEFAULT_TELEGRAM_CHAT_ID = '-1005689076284';
const DEFAULT_TELEGRAM_THREAD_ID = 5;
const LEGACY_PLACEHOLDER_IDS = new Set(['', '1000000000000', '-1000000000000']);
const AUTH_SESSION_STORAGE_KEY = 'gvh_auth_session_v1';
const PI_REQUEST_TIMEOUT_MS = 12000;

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

    const supabaseUrl = String(
        runtimeEnv.supabaseUrl ||
        metaUrl ||
        localStorage.getItem('SUPABASE_URL') ||
        'https://YOUR_PROJECT_REF.supabase.co'
    ).trim();

    const supabaseAnonKey = String(
        runtimeEnv.supabaseAnonKey ||
        metaKey ||
        localStorage.getItem('SUPABASE_ANON_KEY') ||
        'YOUR_SUPABASE_ANON_KEY'
    ).trim();

    const piSandbox = Boolean(
        runtimeEnv.piSandbox ??
        (metaPiSandbox ? metaPiSandbox === 'true' : false)
    );

    return { supabaseUrl, supabaseAnonKey, piSandbox };
}

const { supabaseUrl, supabaseAnonKey, piSandbox } = readRuntimeConfig();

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
// Authentication & Session Management
// ============================================================================

export function getActiveMemberSession() {
    try {
        const raw = sessionStorage.getItem(AUTH_SESSION_STORAGE_KEY) || localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        if (parsed.expiresAt && Date.now() > Number(parsed.expiresAt)) {
            clearActiveMemberSession();
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

export function setActiveMemberSession(sessionData, persistent = true) {
    if (!sessionData || typeof sessionData !== 'object') return null;
    const normalized = {
        ...sessionData,
        authenticatedAt: Date.now(),
        expiresAt: Date.now() + 24 * 60 * 60 * 1000
    };
    const serialized = JSON.stringify(normalized);
    try {
        sessionStorage.setItem(AUTH_SESSION_STORAGE_KEY, serialized);
        if (persistent) {
            localStorage.setItem(AUTH_SESSION_STORAGE_KEY, serialized);
        }
    } catch {
        // Ignore storage quota or private mode restrictions
    }
    return normalized;
}

export function clearActiveMemberSession() {
    try {
        sessionStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
        localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
    } catch {
        // Ignore storage cleanup errors
    }
}

export async function loginWithMemberCredentials(memberCode, password) {
    const cleanCode = String(memberCode || '').trim().toUpperCase();
    const cleanPassword = String(password || '');

    if (!cleanCode || !cleanPassword) {
        return { ok: false, reason: 'Kode Anggota dan Password wajib diisi.' };
    }

    try {
        const { data: rpcData, error: rpcError } = await supabase.rpc('verify_member_login', {
            p_member_code: cleanCode,
            p_password: cleanPassword
        });

        if (!rpcError && rpcData) {
            const memberRow = Array.isArray(rpcData) ? rpcData[0] : rpcData;
            if (memberRow && (memberRow.id || memberRow.member_code)) {
                const session = setActiveMemberSession({
                    id: memberRow.id || null,
                    member_code: memberRow.member_code || cleanCode,
                    full_name: memberRow.full_name || memberRow.name || cleanCode,
                    role: memberRow.role || 'MEMBER',
                    auth_method: 'CREDENTIALS'
                });
                return { ok: true, session };
            }
        }
    } catch {
        // Fallback to direct table query if RPC is not deployed
    }

    try {
        const { data: member, error } = await supabase
            .from('members')
            .select('id, member_code, full_name, role, password_hash, password')
            .ilike('member_code', cleanCode)
            .maybeSingle();

        if (error) {
            return { ok: false, reason: `Gagal memeriksa data anggota: ${error.message}` };
        }

        if (!member) {
            return { ok: false, reason: 'Kode Anggota tidak ditemukan.' };
        }

        const storedSecret = member.password ?? member.password_hash ?? '';
        if (!storedSecret || storedSecret !== cleanPassword) {
            return { ok: false, reason: 'Kode Anggota atau Password tidak sesuai.' };
        }

        const session = setActiveMemberSession({
            id: member.id,
            member_code: member.member_code || cleanCode,
            full_name: member.full_name || cleanCode,
            role: member.role || 'MEMBER',
            auth_method: 'CREDENTIALS'
        });

        return { ok: true, session };
    } catch (err) {
        return { ok: false, reason: err?.message || 'Terjadi kendala saat masuk.' };
    }
}

// ============================================================================
// Pi Network SDK Authentication & Payment Guard
// ============================================================================

let piSdkInitialized = false;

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

export function ensurePiSdkReady() {
    if (typeof window === 'undefined' || !window.Pi) {
        return false;
    }
    if (!piSdkInitialized && typeof window.Pi.init === 'function') {
        window.Pi.init({
            version: '2.0',
            sandbox: piSandbox
        });
        piSdkInitialized = true;
    }
    return true;
}

export async function loginWithPiSdk(scopes = ['username', 'payments']) {
    if (!ensurePiSdkReady()) {
        return { ok: false, reason: 'Pi SDK belum tersedia. Buka aplikasi melalui Pi Browser.' };
    }

    const activePaymentIds = new Set();

    const onIncompletePaymentFound = async (payment) => {
        const paymentId = payment?.identifier;
        if (!paymentId || activePaymentIds.has(paymentId)) return;
        activePaymentIds.add(paymentId);

        try {
            const txid = payment?.transaction?.txid || '';
            await fetch('/api/pi/payments', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'recover_or_complete',
                    paymentId,
                    txid
                })
            }).catch(() => {});
        } finally {
            activePaymentIds.delete(paymentId);
        }
    };

    try {
        const authResult = await withTimeout(
            window.Pi.authenticate(scopes, onIncompletePaymentFound),
            PI_REQUEST_TIMEOUT_MS,
            'Waktu autentikasi Pi SDK habis. Silakan coba lagi.'
        );

        const piUser = authResult?.user || {};
        const session = setActiveMemberSession({
            pi_uid: piUser.uid || null,
            member_code: piUser.username || piUser.uid || 'PI_MEMBER',
            full_name: piUser.username || 'Pi Member',
            role: 'MEMBER',
            auth_method: 'PI_SDK',
            access_token: authResult?.accessToken || null
        });

        return { ok: true, session, authResult };
    } catch (err) {
        return { ok: false, reason: err?.message || 'Autentikasi Pi SDK gagal.' };
    }
}

export async function createGuaranteedPiPayment({ amount, memo, metadata = {} }) {
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        return { ok: false, reason: 'Nominal pembayaran Pi tidak valid.' };
    }

    if (!ensurePiSdkReady()) {
        return { ok: false, reason: 'Pi SDK belum siap untuk memproses pembayaran.' };
    }

    const paymentData = {
        amount: numericAmount,
        memo: String(memo || 'Global Vote Hub Payment').slice(0, 120),
        metadata: {
            ...metadata,
            createdAt: new Date().toISOString()
        }
    };

    return new Promise((resolve) => {
        let settled = false;
        const finish = (payload) => {
            if (settled) return;
            settled = true;
            clearTimeout(guardTimer);
            resolve(payload);
        };

        // Prevent expired/hanging payment callbacks
        const guardTimer = setTimeout(() => {
            finish({ ok: false, reason: 'Pembayaran melebihi batas waktu respons. Periksa status transaksi Anda.' });
        }, 45000);

        const callbacks = {
            onReadyForServerApproval: async (paymentId) => {
                try {
                    const res = await fetch('/api/pi/payments', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            action: 'approve',
                            paymentId,
                            amount: numericAmount,
                            metadata: paymentData.metadata
                        })
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok || data?.ok === false) {
                        finish({ ok: false, reason: data?.reason || 'Persetujuan server pembayaran gagal.' });
                    }
                } catch (err) {
                    finish({ ok: false, reason: err?.message || 'Gangguan saat persetujuan server.' });
                }
            },
            onReadyForServerCompletion: async (paymentId, txid) => {
                try {
                    const res = await fetch('/api/pi/payments', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            action: 'complete',
                            paymentId,
                            txid,
                            amount: numericAmount,
                            metadata: paymentData.metadata
                        })
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok || data?.ok === false) {
                        finish({ ok: false, reason: data?.reason || 'Penyelesaian pembayaran di server gagal.' });
                        return;
                    }
                    finish({ ok: true, paymentId, txid, data });
                } catch (err) {
                    finish({ ok: false, reason: err?.message || 'Gangguan saat penyelesaian pembayaran.' });
                }
            },
            onCancel: (paymentId) => {
                finish({ ok: false, reason: 'Pembayaran dibatalkan.', paymentId });
            },
            onError: (error, payment) => {
                finish({
                    ok: false,
                    reason: error?.message || 'Terjadi kesalahan pada pembayaran Pi SDK.',
                    paymentId: payment?.identifier || null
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
// Telegram Schedule Announcement Dispatch
// ============================================================================

function isValidTelegramChatId(value) {
    const normalized = String(value ?? '').trim();
    if (!normalized || LEGACY_PLACEHOLDER_IDS.has(normalized)) {
        return false;
    }
    return /^-?\d+$/.test(normalized) || /^@[a-zA-Z0-9_]{3,}$/.test(normalized);
}

export async function sendTelegramScheduleAnnouncement(schedule) {
    if (!schedule || !schedule.title) {
        return { ok: false, reason: 'Data jadwal tidak valid' };
    }

    let resolvedTarget = {
        chat_id: DEFAULT_TELEGRAM_CHAT_ID,
        thread_id: DEFAULT_TELEGRAM_THREAD_ID
    };

    try {
        if (supabase && typeof supabase.from === 'function') {
            const { data, error } = await withTimeout(
                supabase
                    .from('telegram_configs')
                    .select('chat_id, thread_id, is_active')
                    .eq('config_key', 'voting_announcement')
                    .eq('is_active', true)
                    .maybeSingle(),
                5000,
                'Timeout membaca konfigurasi Telegram'
            );

            if (!error && data && isValidTelegramChatId(data.chat_id)) {
                const parsedThread = Number(data.thread_id);
                resolvedTarget = {
                    chat_id: String(data.chat_id).trim(),
                    thread_id: Number.isInteger(parsedThread) && parsedThread > 0
                        ? parsedThread
                        : null
                };
            }
        }
    } catch {
        // Keep validated default target when database read times out or is restricted
    }

    const requestBody = {
        chat_id: resolvedTarget.chat_id,
        thread_id: resolvedTarget.thread_id,
        schedule
    };

    const endpoints = ['/api/telegram-announce', '/api/announce'];
    let lastReason = 'Gagal terhubung ke layanan pengumuman';

    for (const endpoint of endpoints) {
        try {
            const response = await withTimeout(
                fetch(endpoint, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(requestBody)
                }),
                10000,
                'Waktu pengiriman ke Telegram habis'
            );

            if (response.status === 404) {
                lastReason = `Endpoint ${endpoint} tidak ditemukan`;
                continue;
            }

            const result = await response.json().catch(() => ({}));
            if (response.ok && result?.ok) {
                return { ok: true, data: result };
            }

            lastReason = result?.reason || result?.error || `HTTP ${response.status}`;
            break;
        } catch (err) {
            lastReason = err?.message || 'Gangguan jaringan';
        }
    }

    return { ok: false, reason: lastReason };
}
