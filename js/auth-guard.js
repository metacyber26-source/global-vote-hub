import { supabase } from './config.js';

const VOTER_SESSION_KEY = 'gvh_voter_session_v1';
const ADMIN_SESSION_KEY = 'gvh_admin_session_v1';
const FALLBACK_ADMIN_HASH = '5994471abb01112afcc18159f6cc74b4f511b99806da59b3caf5a9c173cacfc5'; // SHA-256('admin12345')

export async function sha256Hex(plainText) {
    const encoder = new TextEncoder();
    const data = encoder.encode(String(plainText || ''));
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

export function getVoterSession() {
    try {
        const raw = sessionStorage.getItem(VOTER_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.memberId || !parsed.memberCode) return null;
        return parsed;
    } catch {
        return null;
    }
}

export function setVoterSession(memberRecord, piUser = null) {
    const payload = {
        memberId: memberRecord.id,
        memberCode: memberRecord.member_code,
        fullName: memberRecord.full_name,
        walletAddress: memberRecord.wallet_address || null,
        piUsername: piUser?.username || memberRecord.pi_username || null,
        piUid: piUser?.uid || null,
        loggedInAt: Date.now()
    };
    sessionStorage.setItem(VOTER_SESSION_KEY, JSON.stringify(payload));
    return payload;
}

export function clearVoterSession() {
    sessionStorage.removeItem(VOTER_SESSION_KEY);
}

export function isAdminAuthenticated() {
    try {
        const raw = sessionStorage.getItem(ADMIN_SESSION_KEY);
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        return Boolean(parsed && parsed.verified === true);
    } catch {
        return false;
    }
}

export async function verifyAdminPassword(rawPassword) {
    const cleanPass = String(rawPassword || '').trim();
    if (!cleanPass) return false;

    const inputHash = await sha256Hex(cleanPass);
    let expectedHash = FALLBACK_ADMIN_HASH;

    try {
        const { data, error } = await supabase
            .from('governance_settings')
            .select('setting_value')
            .eq('setting_key', 'admin_password_hash')
            .maybeSingle();

        if (!error && data && data.setting_value) {
            expectedHash = String(data.setting_value).trim().toLowerCase();
        }
    } catch {
        // Use fallback hash if settings table is not yet seeded
    }

    if (inputHash === expectedHash) {
        sessionStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify({
            verified: true,
            verifiedAt: Date.now()
        }));
        return true;
    }
    return false;
}

export function logoutAdmin() {
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
}

export function enforceAdminPageAccess() {
    if (!isAdminAuthenticated()) {
        window.location.replace('index.html?admin_required=1');
    }
}
