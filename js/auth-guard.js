import { supabase } from './config.js';

const VOTER_SESSION_KEY = 'gvh_voter_session_v1';
const ADMIN_SESSION_KEY = 'gvh_admin_session_v1';
const ADMIN_SECURITY_AUDIT_KEY = 'gvh_admin_security_audit_v1';
const ADMIN_SESSION_FINGERPRINT_SALT = 'gvh_admin_bound_v2';

export const ADMIN_ROLES = Object.freeze({
    FULL: 'full',
    MONITOR: 'monitor'
});

export const ADMIN_LOCK_BUTTON_LABEL = 'Kunci panel admin';

// Built-in admin accounts with explicit role mapping:
// - Full access admins: ful21 -> I$nili123, muhammadefendi123 -> Spd50?efendi
// - Monitor-only admin: nanun18 -> 1234567 (read-only view, no write/action permissions)
const BUILTIN_ADMIN_CREDENTIALS = Object.freeze({
    ful21: {
        plainPassword: 'I$nili123',
        role: ADMIN_ROLES.FULL
    },
    muhammadefendi123: {
        plainPassword: 'Spd50?efendi',
        role: ADMIN_ROLES.FULL
    },
    nanun18: {
        plainPassword: '1234567',
        role: ADMIN_ROLES.MONITOR
    }
});

const ADMIN_PANEL_SELECTORS = [
    '[data-admin-panel="true"]',
    '[data-admin-only="true"]',
    '#adminPanelBtn',
    '#openAdminPanelBtn',
    '#btnAdminPanel',
    '#adminPanelModal',
    '#adminPanelDrawer',
    '#adminPanelSection',
    'a[href*="admin-panel"]',
    'a[href*="panel-admin"]',
    'button[data-target*="admin-panel"]',
    'button[data-target*="panel-admin"]'
];

const securityAnomalyTracker = new Map();
let builtInCredentialCache = null;

function safeStorageRead(storage, key) {
    try {
        return storage ? storage.getItem(key) : null;
    } catch {
        return null;
    }
}

function safeStorageWrite(storage, key, value) {
    try {
        if (!storage) return false;
        storage.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}

function safeStorageRemove(storage, key) {
    try {
        if (!storage) return;
        storage.removeItem(key);
    } catch {
        // Ignore storage access errors
    }
}

function extractActiveVoterIdentity() {
    const voter = getVoterSession();
    const memberId = String(voter?.memberId || '').trim().toLowerCase();
    const memberCode = String(voter?.memberCode || '').trim().toUpperCase();
    const piUid = String(voter?.piUid || '').trim().toLowerCase();
    const piUsername = String(voter?.piUsername || '').trim().toLowerCase().replace(/^@+/, '');
    const walletAddress = String(voter?.walletAddress || '').trim().toLowerCase();

    const hasVoterIdentity = Boolean(memberId || memberCode || piUid || piUsername || walletAddress);
    const identitySignature = [
        memberId ? `mid:${memberId}` : '',
        memberCode ? `mcode:${memberCode}` : '',
        piUid ? `uid:${piUid}` : '',
        piUsername ? `pi:${piUsername}` : '',
        walletAddress ? `wal:${walletAddress}` : ''
    ].filter(Boolean).join('|');

    return {
        hasVoterIdentity,
        memberId,
        memberCode,
        piUid,
        piUsername,
        walletAddress,
        identitySignature
    };
}

function collectEnvironmentSignals() {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
        return 'server-env';
    }
    return [
        String(navigator.userAgent || '').slice(0, 120),
        String(navigator.language || ''),
        String(navigator.platform || ''),
        String(window.screen?.width || 0),
        String(window.screen?.height || 0),
        String(window.location?.origin || '')
    ].join('::');
}

async function computeSessionFingerprint(username, role, voterSig) {
    const envSignals = collectEnvironmentSignals();
    return sha256Hex(`${ADMIN_SESSION_FINGERPRINT_SALT}|${username}|${role}|${voterSig || 'none'}|${envSignals}`);
}

function recordSecurityEvent(eventType, detail = {}) {
    const now = Date.now();
    const bucketKey = `${eventType}:${String(detail.username || 'unknown')}:${String(detail.voterSignature || 'none')}`;
    const prev = securityAnomalyTracker.get(bucketKey) || { count: 0, lastAt: 0 };
    const nextCount = (now - prev.lastAt < 60000) ? prev.count + 1 : 1;
    securityAnomalyTracker.set(bucketKey, { count: nextCount, lastAt: now });

    const riskLevel = nextCount >= 3 ? 'HIGH' : (nextCount === 2 ? 'MEDIUM' : 'LOW');
    const entry = {
        eventType,
        riskLevel,
        attemptCount: nextCount,
        username: String(detail.username || ''),
        voterSignature: String(detail.voterSignature || ''),
        reason: String(detail.reason || ''),
        timestamp: now
    };

    try {
        const raw = safeStorageRead(window.sessionStorage, ADMIN_SECURITY_AUDIT_KEY);
        const list = raw ? JSON.parse(raw) : [];
        const updated = [entry, ...(Array.isArray(list) ? list : [])].slice(0, 25);
        safeStorageWrite(window.sessionStorage, ADMIN_SECURITY_AUDIT_KEY, JSON.stringify(updated));
    } catch {
        // Ignore audit storage errors
    }

    return entry;
}

async function verifyAccountBindingPolicy(cleanUser, role) {
    const voterCtx = extractActiveVoterIdentity();
    if (!voterCtx.hasVoterIdentity) {
        return { allowed: true, reason: 'no_conflicting_voter_session', voterCtx };
    }

    try {
        const { data, error } = await supabase
            .from('governance_settings')
            .select('setting_key, setting_value')
            .in('setting_key', [
                'admin_account_bindings',
                'allowed_admin_voter_ids',
                'allowed_admin_pi_usernames'
            ]);

        if (!error && Array.isArray(data) && data.length > 0) {
            for (const row of data) {
                const key = String(row?.setting_key || '').trim();
                const rawVal = String(row?.setting_value || '').trim();
                if (!rawVal) continue;

                if (key === 'admin_account_bindings') {
                    const parsed = JSON.parse(rawVal);
                    const userBinding = parsed?.[cleanUser];
                    if (userBinding && typeof userBinding === 'object') {
                        const allowedCodes = Array.isArray(userBinding.member_codes)
                            ? userBinding.member_codes.map(x => String(x).trim().toUpperCase())
                            : [];
                        const allowedPiUsers = Array.isArray(userBinding.pi_usernames)
                            ? userBinding.pi_usernames.map(x => String(x).trim().toLowerCase().replace(/^@+/, ''))
                            : [];
                        const allowedUids = Array.isArray(userBinding.pi_uids)
                            ? userBinding.pi_uids.map(x => String(x).trim().toLowerCase())
                            : [];

                        const matchesCode = voterCtx.memberCode && allowedCodes.includes(voterCtx.memberCode);
                        const matchesPiUser = voterCtx.piUsername && allowedPiUsers.includes(voterCtx.piUsername);
                        const matchesUid = voterCtx.piUid && allowedUids.includes(voterCtx.piUid);

                        if ((allowedCodes.length || allowedPiUsers.length || allowedUids.length) && !(matchesCode || matchesPiUser || matchesUid)) {
                            return { allowed: false, reason: 'account_mismatch', voterCtx };
                        }
                    }
                }
            }
        }
    } catch {
        // Proceed with built-in/session guard if remote binding table is absent
    }

    // Prevent switching an active logged-in voter account into an admin panel session
    // unless explicitly unbound by locking/logging out the voter session first.
    if (voterCtx.hasVoterIdentity && role === ADMIN_ROLES.FULL) {
        const allowVoterBridge = voterCtx.piUsername === cleanUser || voterCtx.memberCode === cleanUser.toUpperCase();
        if (!allowVoterBridge) {
            return {
                allowed: false,
                reason: 'other_account_active',
                voterCtx
            };
        }
    }

    return { allowed: true, reason: 'verified', voterCtx };
}

async function getBuiltInAdminCredentialMap() {
    if (builtInCredentialCache) return builtInCredentialCache;

    const entries = await Promise.all(
        Object.entries(BUILTIN_ADMIN_CREDENTIALS).map(async ([username, cred]) => {
            const passwordHash = await sha256Hex(cred.plainPassword);
            const normalizedRole = cred.role === ADMIN_ROLES.MONITOR ? ADMIN_ROLES.MONITOR : ADMIN_ROLES.FULL;
            return [
                username.toLowerCase(),
                Object.freeze({
                    passwordHash,
                    role: normalizedRole
                })
            ];
        })
    );

    builtInCredentialCache = Object.freeze(Object.fromEntries(entries));
    return builtInCredentialCache;
}

export async function sha256Hex(plainText) {
    const normalized = String(plainText ?? '');
    if (window.crypto?.subtle) {
        const encoder = new TextEncoder();
        const data = encoder.encode(normalized);
        const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    }

    function rightRotate(value, amount) {
        return (value >>> amount) | (value << (32 - amount));
    }

    const mathPow = Math.pow;
    const maxWord = mathPow(2, 32);
    let result = '';
    const words = [];
    const asciiBitLength = normalized.length * 8;

    let hash = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ];
    const k = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];

    let bytes = '';
    for (let i = 0; i < normalized.length; i++) {
        const code = normalized.charCodeAt(i);
        if (code < 128) {
            bytes += String.fromCharCode(code);
        } else if (code < 2048) {
            bytes += String.fromCharCode((code >> 6) | 192, (code & 63) | 128);
        } else {
            bytes += String.fromCharCode((code >> 12) | 224, ((code >> 6) & 63) | 128, (code & 63) | 128);
        }
    }

    bytes += '\x80';
    while (bytes.length % 64 !== 56) bytes += '\x00';

    for (let i = 0; i < bytes.length; i++) {
        const j = bytes.charCodeAt(i);
        words[i >> 2] |= j << ((3 - i) % 4) * 8;
    }
    words[words.length] = (asciiBitLength / maxWord) | 0;
    words[words.length] = asciiBitLength;

    for (let j = 0; j < words.length; ) {
        const w = words.slice(j, j += 16);
        const oldHash = hash.slice(0);

        for (let i = 0; i < 64; i++) {
            if (i >= 16) {
                const s0 = rightRotate(w[i - 15], 7) ^ rightRotate(w[i - 15], 18) ^ (w[i - 15] >>> 3);
                const s1 = rightRotate(w[i - 2], 17) ^ rightRotate(w[i - 2], 19) ^ (w[i - 2] >>> 10);
                w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
            }
            const S1 = rightRotate(hash[4], 6) ^ rightRotate(hash[4], 11) ^ rightRotate(hash[4], 25);
            const ch = (hash[4] & hash[5]) ^ (~hash[4] & hash[6]);
            const temp1 = (hash[7] + S1 + ch + k[i] + w[i]) | 0;
            const S0 = rightRotate(hash[0], 2) ^ rightRotate(hash[0], 13) ^ rightRotate(hash[0], 22);
            const maj = (hash[0] & hash[1]) ^ (hash[0] & hash[2]) ^ (hash[1] & hash[2]);
            const temp2 = (S0 + maj) | 0;

            hash = [((temp1 + temp2) | 0), hash[0], hash[1], hash[2], ((hash[3] + temp1) | 0), hash[4], hash[5], hash[6]];
        }

        for (let i = 0; i < 8; i++) {
            hash[i] = (hash[i] + oldHash[i]) | 0;
        }
    }

    for (let i = 0; i < 8; i++) {
        for (let j = 3; j + 1; j--) {
            const b = (hash[i] >> (j * 8)) & 255;
            result += ((b < 16) ? 0 : '') + b.toString(16);
        }
    }
    return result;
}

function constantTimeEquals(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
        return false;
    }
    let mismatch = 0;
    for (let i = 0; i < a.length; i++) {
        mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return mismatch === 0;
}

function normalizeRole(role) {
    return String(role || '').trim().toLowerCase() === ADMIN_ROLES.MONITOR
        ? ADMIN_ROLES.MONITOR
        : ADMIN_ROLES.FULL;
}

export function getVoterSession() {
    try {
        const raw = safeStorageRead(window.sessionStorage, VOTER_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || !parsed.memberId || !parsed.memberCode) return null;
        return parsed;
    } catch {
        return null;
    }
}

export function setVoterSession(memberRecord, piUser = null) {
    if (!memberRecord || !memberRecord.id || !memberRecord.member_code) {
        return null;
    }
    const payload = {
        memberId: memberRecord.id,
        memberCode: String(memberRecord.member_code).trim().toUpperCase(),
        fullName: memberRecord.full_name || '-',
        walletAddress: memberRecord.wallet_address || null,
        piUsername: piUser?.username || memberRecord.pi_username || null,
        piUid: piUser?.uid || null,
        loggedInAt: Date.now()
    };
    safeStorageWrite(window.sessionStorage, VOTER_SESSION_KEY, JSON.stringify(payload));
    return payload;
}

export function clearVoterSession() {
    safeStorageRemove(window.sessionStorage, VOTER_SESSION_KEY);
}

export function getAdminSession() {
    try {
        const raw = safeStorageRead(window.sessionStorage, ADMIN_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.verified !== true || !parsed.username) return null;
        const role = normalizeRole(parsed.role);
        const voterCtx = extractActiveVoterIdentity();

        // If bound to a specific account or blocked when another account is active, invalidate
        if (parsed.boundVoterSignature && voterCtx.hasVoterIdentity && parsed.boundVoterSignature !== voterCtx.identitySignature) {
            recordSecurityEvent('SESSION_ACCOUNT_MISMATCH', {
                username: parsed.username,
                voterSignature: voterCtx.identitySignature,
                reason: 'Active account differs from bound admin session'
            });
            safeStorageRemove(window.sessionStorage, ADMIN_SESSION_KEY);
            return null;
        }

        if (!parsed.boundVoterSignature && voterCtx.hasVoterIdentity && role === ADMIN_ROLES.FULL) {
            const allowVoterBridge = voterCtx.piUsername === String(parsed.username).toLowerCase()
                || voterCtx.memberCode === String(parsed.username).toUpperCase();
            if (!allowVoterBridge) {
                recordSecurityEvent('OTHER_ACCOUNT_ADMIN_BLOCKED', {
                    username: parsed.username,
                    voterSignature: voterCtx.identitySignature,
                    reason: 'Another account is currently active'
                });
                safeStorageRemove(window.sessionStorage, ADMIN_SESSION_KEY);
                return null;
            }
        }

        return {
            ...parsed,
            role,
            isReadOnly: role === ADMIN_ROLES.MONITOR
        };
    } catch {
        return null;
    }
}

export function isAdminAuthenticated() {
    return Boolean(getAdminSession());
}

export function getAdminRole() {
    const session = getAdminSession();
    return session ? session.role : null;
}

export function isFullAdmin() {
    return getAdminRole() === ADMIN_ROLES.FULL;
}

export function isMonitorAdmin() {
    return getAdminRole() === ADMIN_ROLES.MONITOR;
}

export function canPerformAdminAction() {
    return isFullAdmin();
}

async function persistAdminSession(cleanUser, role, voterSignature = '') {
    const normalizedRole = normalizeRole(role);
    const fingerprint = await computeSessionFingerprint(cleanUser, normalizedRole, voterSignature);
    const payload = {
        verified: true,
        username: cleanUser,
        role: normalizedRole,
        isReadOnly: normalizedRole === ADMIN_ROLES.MONITOR,
        boundVoterSignature: voterSignature || null,
        sessionFingerprint: fingerprint,
        verifiedAt: Date.now()
    };
    safeStorageWrite(window.sessionStorage, ADMIN_SESSION_KEY, JSON.stringify(payload));
    return payload;
}

async function verifyGovernanceAdmin(cleanUser, inputUserHash, inputPassHash) {
    try {
        const { data, error } = await supabase
            .from('governance_settings')
            .select('setting_key, setting_value')
            .in('setting_key', [
                'admin_username_hash',
                'admin_password_hash',
                'admin_role',
                'monitor_admin_username_hash',
                'monitor_admin_password_hash'
            ]);

        if (error || !Array.isArray(data)) return null;

        let dbUserHash = '';
        let dbPassHash = '';
        let dbRole = ADMIN_ROLES.FULL;
        let monitorUserHash = '';
        let monitorPassHash = '';

        for (const row of data) {
            const key = String(row?.setting_key || '').trim();
            const val = String(row?.setting_value || '').trim().toLowerCase();
            if (!key || !val) continue;
            if (key === 'admin_username_hash') dbUserHash = val;
            if (key === 'admin_password_hash') dbPassHash = val;
            if (key === 'admin_role') dbRole = normalizeRole(val);
            if (key === 'monitor_admin_username_hash') monitorUserHash = val;
            if (key === 'monitor_admin_password_hash') monitorPassHash = val;
        }

        if (
            monitorUserHash &&
            monitorPassHash &&
            constantTimeEquals(inputUserHash, monitorUserHash) &&
            constantTimeEquals(inputPassHash, monitorPassHash)
        ) {
            return { valid: true, role: ADMIN_ROLES.MONITOR };
        }

        if (
            dbUserHash &&
            dbPassHash &&
            constantTimeEquals(inputUserHash, dbUserHash) &&
            constantTimeEquals(inputPassHash, dbPassHash)
        ) {
            return { valid: true, role: dbRole };
        }
    } catch {
        // Fallback to built-in credentials when governance table is unavailable
    }

    return null;
}

export async function verifyAdminCredentials(rawUsername, rawPassword) {
    const cleanUser = String(rawUsername || '').trim().toLowerCase();
    const cleanPass = String(rawPassword || '').trim();
    if (!cleanUser || !cleanPass) return false;

    const [builtInMap, inputUserHash, inputPassHash] = await Promise.all([
        getBuiltInAdminCredentialMap(),
        sha256Hex(cleanUser),
        sha256Hex(cleanPass)
    ]);

    let matchedRole = null;
    const builtInEntry = builtInMap[cleanUser];
    if (builtInEntry && constantTimeEquals(inputPassHash, builtInEntry.passwordHash)) {
        matchedRole = builtInEntry.role;
    } else {
        const governanceResult = await verifyGovernanceAdmin(cleanUser, inputUserHash, inputPassHash);
        if (governanceResult?.valid) {
            matchedRole = governanceResult.role;
        }
    }

    if (!matchedRole) {
        recordSecurityEvent('INVALID_ADMIN_CREDENTIALS', {
            username: cleanUser,
            voterSignature: extractActiveVoterIdentity().identitySignature,
            reason: 'Invalid username or password'
        });
        return false;
    }

    const bindingCheck = await verifyAccountBindingPolicy(cleanUser, matchedRole);
    if (!bindingCheck.allowed) {
        recordSecurityEvent('BLOCKED_OTHER_ACCOUNT_ADMIN_LOGIN', {
            username: cleanUser,
            voterSignature: bindingCheck.voterCtx.identitySignature,
            reason: bindingCheck.reason
        });
        return false;
    }

    await persistAdminSession(cleanUser, matchedRole, bindingCheck.voterCtx.identitySignature);
    return true;
}

export async function verifyAdminPassword(rawPassword) {
    const cleanPass = String(rawPassword || '').trim();
    if (!cleanPass) return false;

    const builtInMap = await getBuiltInAdminCredentialMap();
    const inputPassHash = await sha256Hex(cleanPass);

    for (const [uname, entry] of Object.entries(builtInMap)) {
        if (constantTimeEquals(inputPassHash, entry.passwordHash)) {
            const bindingCheck = await verifyAccountBindingPolicy(uname, entry.role);
            if (!bindingCheck.allowed) {
                recordSecurityEvent('BLOCKED_OTHER_ACCOUNT_PASSWORD_LOGIN', {
                    username: uname,
                    voterSignature: bindingCheck.voterCtx.identitySignature,
                    reason: bindingCheck.reason
                });
                return false;
            }
            await persistAdminSession(uname, entry.role, bindingCheck.voterCtx.identitySignature);
            return true;
        }
    }

    recordSecurityEvent('INVALID_ADMIN_PASSWORD', {
        voterSignature: extractActiveVoterIdentity().identitySignature,
        reason: 'Password did not match any authorized admin account'
    });
    return false;
}

export function logoutAdmin() {
    safeStorageRemove(window.sessionStorage, ADMIN_SESSION_KEY);
}

export function lockAdminPanel(redirectUrl = 'index.html?admin_locked=1') {
    logoutAdmin();
    if (typeof window !== 'undefined' && window.location && redirectUrl) {
        window.location.replace(redirectUrl);
    }
}

export function bindAdminLockButton(buttonElement, redirectUrl = 'index.html?admin_locked=1') {
    if (!buttonElement) return () => {};

    buttonElement.textContent = ADMIN_LOCK_BUTTON_LABEL;
    buttonElement.setAttribute('aria-label', ADMIN_LOCK_BUTTON_LABEL);

    if (buttonElement.dataset.adminLockBound === 'true') {
        buttonElement.dataset.adminLockRedirect = redirectUrl;
        return () => {};
    }

    buttonElement.dataset.adminLockBound = 'true';
    buttonElement.dataset.adminLockRedirect = redirectUrl;

    const handleLockClick = (event) => {
        event.preventDefault();
        const targetUrl = buttonElement.dataset.adminLockRedirect || redirectUrl;
        lockAdminPanel(targetUrl);
    };

    buttonElement.addEventListener('click', handleLockClick);
    return () => {
        buttonElement.removeEventListener('click', handleLockClick);
        delete buttonElement.dataset.adminLockBound;
        delete buttonElement.dataset.adminLockRedirect;
    };
}

export function enforceAdminWriteAccess(onBlocked = null) {
    if (!isAdminAuthenticated()) {
        if (typeof onBlocked === 'function') {
            onBlocked('unauthenticated');
        }
        return false;
    }
    if (!isFullAdmin()) {
        if (typeof onBlocked === 'function') {
            onBlocked('monitor_readonly');
        }
        return false;
    }
    return true;
}

function setAdminPanelButtonLockedState(el, locked) {
    if (!el || !el.style) return;
    if (locked) {
        if (!Object.prototype.hasOwnProperty.call(el.dataset, 'prevHidden')) {
            el.dataset.prevHidden = el.hidden ? '1' : '0';
        }
        if (!Object.prototype.hasOwnProperty.call(el.dataset, 'prevDisabled')) {
            el.dataset.prevDisabled = el.disabled ? '1' : '0';
        }
        el.hidden = true;
        if ('disabled' in el) {
            el.disabled = true;
        }
        el.setAttribute('aria-hidden', 'true');
        el.setAttribute('aria-disabled', 'true');
        el.setAttribute('tabindex', '-1');
        el.classList.add('hidden', 'opacity-40', 'cursor-not-allowed', 'pointer-events-none');
    } else {
        const wasHidden = el.dataset.prevHidden === '1';
        el.hidden = wasHidden;
        if ('disabled' in el && Object.prototype.hasOwnProperty.call(el.dataset, 'prevDisabled')) {
            el.disabled = el.dataset.prevDisabled === '1';
        }
        delete el.dataset.prevHidden;
        delete el.dataset.prevDisabled;
        el.removeAttribute('aria-hidden');
        el.removeAttribute('aria-disabled');
        el.removeAttribute('tabindex');
        if (!wasHidden) {
            el.classList.remove('hidden');
        }
        el.classList.remove('opacity-40', 'cursor-not-allowed', 'pointer-events-none');
    }
}

export function lockAdminPanelButtons(rootElement = document) {
    const container = rootElement && typeof rootElement.querySelectorAll === 'function'
        ? rootElement
        : document;
    const isAuthorized = isAdminAuthenticated();
    const selector = ADMIN_PANEL_SELECTORS.join(', ');

    const matchedNodes = new Set(container.querySelectorAll(selector));
    container.querySelectorAll('button, a').forEach((node) => {
        const labelText = String(node.textContent || '').trim().toLowerCase();
        const ariaText = String(node.getAttribute('aria-label') || '').trim().toLowerCase();
        if (
            labelText === 'panel admin' ||
            labelText.includes('panel admin') ||
            ariaText.includes('panel admin')
        ) {
            matchedNodes.add(node);
        }
    });

    matchedNodes.forEach((node) => {
        setAdminPanelButtonLockedState(node, !isAuthorized);
    });

    return isAuthorized;
}

export function applyAdminReadOnlyUi(rootElement = document, options = {}) {
    const container = rootElement && typeof rootElement.querySelectorAll === 'function'
        ? rootElement
        : document;
    const readOnly = isMonitorAdmin();
    const lockSelector = options.lockButtonSelector || '[data-admin-lock="true"]';

    lockAdminPanelButtons(container);

    const actionTargets = container.querySelectorAll(
        '[data-admin-write="true"], [data-admin-action="true"], form[data-admin-form="true"] button[type="submit"], form[data-admin-form="true"] input, form[data-admin-form="true"] select, form[data-admin-form="true"] textarea'
    );

    actionTargets.forEach((el) => {
        if (el.matches && el.matches(lockSelector)) return;
        if (readOnly) {
            if (!Object.prototype.hasOwnProperty.call(el.dataset, 'prevDisabled')) {
                el.dataset.prevDisabled = el.disabled ? '1' : '0';
            }
            el.disabled = true;
            el.setAttribute('aria-disabled', 'true');
            el.classList.add('opacity-60', 'cursor-not-allowed', 'pointer-events-none');
        } else if (Object.prototype.hasOwnProperty.call(el.dataset, 'prevDisabled')) {
            el.disabled = el.dataset.prevDisabled === '1';
            delete el.dataset.prevDisabled;
            el.removeAttribute('aria-disabled');
            el.classList.remove('opacity-60', 'cursor-not-allowed', 'pointer-events-none');
        }
    });

    const lockButtons = container.querySelectorAll(lockSelector);
    lockButtons.forEach((btn) => {
        btn.textContent = ADMIN_LOCK_BUTTON_LABEL;
        btn.setAttribute('aria-label', ADMIN_LOCK_BUTTON_LABEL);
    });

    return readOnly;
}

export function enforceAdminPageAccess() {
    if (!isAdminAuthenticated()) {
        lockAdminPanelButtons(document);
        window.location.replace('index.html?admin_required=1');
    }
}

function installStealthAdminGuard() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__gvhAdminGuardInstalled) return;
    window.__gvhAdminGuardInstalled = true;

    const syncGuards = () => {
        lockAdminPanelButtons(document);
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', syncGuards, { once: true });
    } else {
        syncGuards();
    }

    document.addEventListener('click', (event) => {
        const target = event.target?.closest?.('button, a, [data-admin-panel="true"], [data-admin-only="true"]');
        if (!target) return;
        const labelText = String(target.textContent || '').trim().toLowerCase();
        const isPanelTrigger =
            target.matches?.(ADMIN_PANEL_SELECTORS.join(', ')) ||
            labelText === 'panel admin' ||
            labelText.includes('panel admin');

        if (isPanelTrigger && !isAdminAuthenticated()) {
            event.preventDefault();
            event.stopPropagation();
            recordSecurityEvent('UNAUTHORIZED_ADMIN_PANEL_TRIGGER', {
                username: '',
                voterSignature: extractActiveVoterIdentity().identitySignature,
                reason: 'Blocked click on admin panel trigger without valid session'
            });
            setAdminPanelButtonLockedState(target, true);
        }
    }, true);

    window.addEventListener('storage', syncGuards);
    window.addEventListener('focus', syncGuards);
}

installStealthAdminGuard();
