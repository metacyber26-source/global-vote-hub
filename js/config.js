import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

export const SUPABASE_URL = 'https://YOUR_PROJECT_ID.supabase.co';
export const SUPABASE_ANON_KEY = 'YOUR_SUPABASE_ANON_KEY';

export const isSupabaseConfigured =
    Boolean(SUPABASE_URL) &&
    !SUPABASE_URL.includes('YOUR_PROJECT_ID') &&
    Boolean(SUPABASE_ANON_KEY) &&
    !SUPABASE_ANON_KEY.includes('YOUR_SUPABASE_ANON_KEY');

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false },
    realtime: { params: { eventsPerSecond: 10 } }
});

export const VOTE_CONFIG = {
    AGREE: { weights: { 5: 5, 4: 4, 3: 3, 2: 2, 1: 1 } },
    NEUTRAL: { weights: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 } },
    DISAGREE: { weights: { 5: -5, 4: -4, 3: -3, 2: -2, 1: -1 } }
};

const VOTER_SESSION_KEY = 'gvh_voter_session_v2';
const ADMIN_SESSION_KEY = 'gvh_admin_session_v2';
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export function escapeHtml(str = '') {
    return String(str ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

export function getScheduleStatus(startTime, endTime) {
    const now = Date.now();
    const start = new Date(startTime).getTime();
    const end = new Date(endTime).getTime();
    if (Number.isNaN(start) || Number.isNaN(end)) return 'ENDED';
    if (now < start) return 'UPCOMING';
    if (now >= start && now <= end) return 'ACTIVE';
    return 'ENDED';
}

export function getScheduleIdFromUrl() {
    const params = new URLSearchParams(window.location.search);
    return params.get('id') || params.get('schedule_id') || '';
}

export function subscribeTableChanges(channelName, tableName, callback) {
    if (!isSupabaseConfigured) return () => {};
    let debounceTimer = null;
    const trigger = () => {
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            try { callback(); } catch (_) {}
        }, 180);
    };

    const channel = supabase
        .channel(`${channelName}-${Date.now()}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: tableName }, trigger)
        .subscribe();

    return () => {
        if (debounceTimer) clearTimeout(debounceTimer);
        try { supabase.removeChannel(channel); } catch (_) {}
    };
}

export async function sha256Hex(plainText) {
    const enc = new TextEncoder().encode(String(plainText));
    const digest = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

// ============================================================================
// VOTER SESSION MANAGEMENT
// ============================================================================
export function getVoterSession() {
    try {
        const raw = localStorage.getItem(VOTER_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.memberId || parsed.status !== 'ACTIVE') return null;
        return parsed;
    } catch {
        return null;
    }
}

export function setVoterSession(memberRow, piUser = null) {
    const session = {
        memberId: memberRow.id,
        memberCode: memberRow.member_code,
        fullName: memberRow.full_name,
        username: memberRow.username || memberRow.pi_username || piUser?.username || '',
        piUsername: memberRow.pi_username || piUser?.username || '',
        walletAddress: memberRow.wallet_address || '',
        governanceRole: memberRow.governance_role || 'MEMBER',
        status: memberRow.status || 'ACTIVE',
        loggedInAt: Date.now()
    };
    localStorage.setItem(VOTER_SESSION_KEY, JSON.stringify(session));
    return session;
}

export function clearVoterSession() {
    localStorage.removeItem(VOTER_SESSION_KEY);
}

export async function loginWithMemberCredentials(memberCodeRaw, passwordRaw) {
    const cleanCode = String(memberCodeRaw || '').trim().toUpperCase();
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
        .limit(5);

    if (error) {
        return { ok: false, reason: `Gagal memeriksa database: ${error.message}` };
    }

    const member = (candidates || []).find((m) => String(m.member_code || '').toUpperCase() === cleanCode) || (candidates || [])[0];
    if (!member) {
        return { ok: false, reason: `Kode Anggota ${cleanCode} tidak terdaftar di Daftar Peserta.` };
    }

    if (String(member.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') {
        return { ok: false, code: 'BLOCKED', reason: `Akun ${member.member_code} berstatus BLOKIR oleh Admin.` };
    }

    const inputHash = await sha256Hex(passwordRaw.trim());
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
        const raw = localStorage.getItem(ADMIN_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.authenticated || Date.now() > Number(parsed.expiresAt || 0)) {
            localStorage.removeItem(ADMIN_SESSION_KEY);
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
    const passHash = await sha256Hex(String(passwordRaw || '').trim());

    if (isSupabaseConfigured) {
        const { data } = await supabase
            .from('admins')
            .select('username, password_hash, is_active')
            .eq('username', username)
            .maybeSingle();

        if (data && data.is_active && data.password_hash === passHash) {
            const session = { username: data.username, isAdmin: true, authenticated: true, expiresAt: Date.now() + ADMIN_SESSION_TTL_MS };
            localStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify(session));
            return true;
        }
    }

    // Fallback emergency credential check (admin / admin1234)
    const defaultHash = await sha256Hex('admin1234');
    if (username === 'admin' && passHash === defaultHash) {
        const session = { username: 'admin', isAdmin: true, authenticated: true, expiresAt: Date.now() + ADMIN_SESSION_TTL_MS };
        localStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify(session));
        return true;
    }
    return false;
}

export function logoutAdmin() {
    localStorage.removeItem(ADMIN_SESSION_KEY);
}

// ============================================================================
// PI NETWORK SDK FAST & RELIABLE INITIALIZATION
// ============================================================================
let piSdkInitialized = false;

export function ensurePiSdkReady() {
    if (window.Pi && typeof window.Pi.init === 'function') {
        if (!piSdkInitialized) {
            try {
                window.Pi.init({ version: '2.0', sandbox: false });
                piSdkInitialized = true;
            } catch {
                piSdkInitialized = true;
            }
        }
        return true;
    }
    return false;
}

export async function waitForPiSdk(timeoutMs = 2500) {
    if (ensurePiSdkReady()) return true;
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        await new Promise((r) => setTimeout(r, 120));
        if (ensurePiSdkReady()) return true;
    }
    return false;
}

export async function loginWithPiSdk(scopes = ['username', 'payments']) {
    const ready = await waitForPiSdk(2500);
    if (!ready || !window.Pi || typeof window.Pi.authenticate !== 'function') {
        return { ok: false, reason: 'Pi SDK belum siap. Pastikan aplikasi dibuka di dalam Pi Browser.' };
    }

    try {
        const onIncompletePaymentFound = async (payment) => {
            const txid = payment?.transaction?.txid || payment?.identifier || `PI_RECOVERY_${Date.now()}`;
            const voteId = payment?.metadata?.voteId;
            if (voteId && isSupabaseConfigured) {
                await supabase
                    .from('votes')
                    .update({ is_rewarded: true, tx_hash: txid })
                    .eq('id', voteId)
                    .eq('is_rewarded', false);
            }
        };

        const auth = await window.Pi.authenticate(scopes, onIncompletePaymentFound);
        if (!auth?.user?.username) {
            return { ok: false, reason: 'Autentikasi Pi Network dibatalkan atau tidak valid.' };
        }
        return { ok: true, piUser: auth.user, accessToken: auth.accessToken };
    } catch (err) {
        return { ok: false, reason: err?.message || 'Gagal autentikasi dengan Pi SDK.' };
    }
}
