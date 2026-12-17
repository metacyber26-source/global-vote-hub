// Modul Koneksi Data Rekap Laporan, Klaim Reward & Daftar ID Garuda Lintas Halaman
// Dipakai oleh index.html, berita-acara.html, kesimpulan.html, performa.html, partisipasi.html, pendaftaran.html, anggota.html & garuda-allowlist.html

const REPORT_STORAGE_KEY = 'gvh_session_reward_claims_v2';
const LEGACY_REPORT_STORAGE_KEY = 'gvh_session_withdraw_claims_v1';
const ACTIVE_BRIDGE_KEY = 'gvh_active_session_report_v1';
const GARUDA_ALLOWLIST_KEY = 'gvh_garuda_allowed_ids_v1';
const ADMIN_DEVICE_LOCK_KEY = 'gvh_admin_pi_browser_lock_v1';
const SYNC_CHANNEL_NAME = 'gvh_realtime_sync_v1';

const syncChannel = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel(SYNC_CHANNEL_NAME)
    : null;

const GARUDA_STRICT_PATTERN = /^#(\d{1,4})$/;

const DEFAULT_GARUDA_ALLOWLIST = Array.from({ length: 10 }, (_, idx) => {
    const num = idx + 1;
    return {
        id: `seed_garuda_${num}`,
        garuda_number: num,
        garuda_code: `#${num}`,
        display_code: `#${String(num).padStart(4, '0')}`,
        member_category: 'REGULAR',
        assigned_pi_username: '',
        chapter: 'ICP2E JAKARTA',
        is_active: true,
        notes: 'Default Garuda ID',
        updated_at: '2026-01-01T00:00:00.000Z'
    };
});

/**
 * Parses and validates strict Garuda ID input in "#1" or "#0001" .. "#1000" format.
 */
export function parseStrictGarudaId(rawInput) {
    const trimmed = String(rawInput ?? '').trim();
    if (!trimmed) {
        return {
            valid: false,
            raw: trimmed,
            number: null,
            canonicalCode: '',
            reason: 'EMPTY',
            message: 'Masukkan ID Garuda dengan awalan # (contoh: #1 atau #0001).'
        };
    }

    const match = GARUDA_STRICT_PATTERN.exec(trimmed);
    if (!match) {
        return {
            valid: false,
            raw: trimmed,
            number: null,
            canonicalCode: '',
            reason: 'FORMAT_ERROR',
            message: 'Format ID Garuda harus # diikuti angka #1 sampai #1000 (contoh: #1 atau #0001).'
        };
    }

    const num = parseInt(match[1], 10);
    if (!Number.isInteger(num) || num < 1 || num > 1000) {
        return {
            valid: false,
            raw: trimmed,
            number: null,
            canonicalCode: '',
            reason: 'RANGE_ERROR',
            message: 'Nomor ID Garuda harus berada pada rentang #1 hingga #1000.'
        };
    }

    return {
        valid: true,
        raw: trimmed,
        number: num,
        canonicalCode: `#${num}`,
        displayCode: `#${String(num).padStart(4, '0')}`,
        reason: 'OK',
        message: `Format valid (${trimmed} -> #${num}).`
    };
}

export function normalizeGarudaEntry(entry, index = 0) {
    const rawCode = entry?.garuda_code || entry?.display_code || (entry?.garuda_number ? `#${entry.garuda_number}` : `#${index + 1}`);
    const parsed = parseStrictGarudaId(rawCode);
    const num = parsed.valid ? parsed.number : Math.max(1, Math.min(1000, Number(entry?.garuda_number) || (index + 1)));
    const canonicalCode = `#${num}`;
    const displayCode = String(entry?.display_code || '').trim().match(/^#\d{1,4}$/)
        ? String(entry.display_code).trim()
        : `#${String(num).padStart(4, '0')}`;

    return {
        id: String(entry?.id || `garuda_${num}`),
        garuda_number: num,
        garuda_code: canonicalCode,
        display_code: displayCode,
        member_category: ['REGULAR', 'DELEGATOR', 'BOTH'].includes(String(entry?.member_category || '').toUpperCase())
            ? String(entry.member_category).toUpperCase()
            : 'REGULAR',
        assigned_pi_username: String(entry?.assigned_pi_username || '').replace(/^@+/, '').trim().toLowerCase(),
        chapter: String(entry?.chapter || 'ICP2E JAKARTA').trim().toUpperCase() || 'ICP2E JAKARTA',
        is_active: entry?.is_active === false ? false : true,
        notes: String(entry?.notes || '').trim(),
        updated_at: entry?.updated_at || new Date().toISOString()
    };
}

export function readGarudaAllowlist() {
    try {
        const raw = localStorage.getItem(GARUDA_ALLOWLIST_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return parsed.map((item, i) => normalizeGarudaEntry(item, i));
            }
        }
    } catch (_) {}
    return DEFAULT_GARUDA_ALLOWLIST.map((item) => ({ ...item }));
}

export function writeGarudaAllowlist(list, emitSync = true) {
    const safeArray = Array.isArray(list) ? list : [];
    const dedupMap = new Map();
    for (let i = 0; i < safeArray.length; i += 1) {
        const norm = normalizeGarudaEntry(safeArray[i], i);
        dedupMap.set(norm.garuda_code, norm);
    }
    const sorted = Array.from(dedupMap.values()).sort((a, b) => a.garuda_number - b.garuda_number);

    try {
        localStorage.setItem(GARUDA_ALLOWLIST_KEY, JSON.stringify(sorted));
    } catch (_) {}

    if (emitSync) {
        emitCrossPageSync('GARUDA_ALLOWLIST_UPDATED', {
            count: sorted.length,
            activeCount: sorted.filter((x) => x.is_active).length
        });
    }
    return sorted;
}

export function matchGarudaIdInAllowlist(rawInput, allowlist = null) {
    const parsed = parseStrictGarudaId(rawInput);
    if (!parsed.valid) {
        return {
            matched: false,
            validFormat: false,
            parsed,
            record: null,
            message: parsed.message
        };
    }

    const list = Array.isArray(allowlist) ? allowlist : readGarudaAllowlist();
    const found = list.find(
        (item) => Number(item.garuda_number) === parsed.number || String(item.garuda_code) === parsed.canonicalCode
    ) || null;

    if (!found) {
        return {
            matched: false,
            validFormat: true,
            parsed,
            record: null,
            message: `ID Garuda ${parsed.raw} tidak cocok dengan daftar ID Garuda yang tersimpan.`
        };
    }

    if (found.is_active === false) {
        return {
            matched: false,
            validFormat: true,
            parsed,
            record: found,
            message: `ID Garuda ${parsed.raw} sedang dinonaktifkan oleh admin.`
        };
    }

    return {
        matched: true,
        validFormat: true,
        parsed,
        record: found,
        message: `ID Garuda ${parsed.raw} cocok & terverifikasi (${found.chapter}).`
    };
}

export async function fetchUnifiedGarudaAllowlist(supabaseClient) {
    const localRows = readGarudaAllowlist();
    if (!supabaseClient) {
        return localRows;
    }

    try {
        const { data, error } = await supabaseClient
            .from('garuda_allowed_ids')
            .select('*')
            .order('garuda_number', { ascending: true });

        if (!error && Array.isArray(data)) {
            if (data.length > 0) {
                const normalized = data.map((row, i) => normalizeGarudaEntry(row, i));
                writeGarudaAllowlist(normalized, false);
                return normalized;
            }
            return localRows;
        }
    } catch (_) {}

    return localRows;
}

export async function computeCurrentBrowserFingerprint() {
    const rawParts = [
        navigator.userAgent || '',
        navigator.platform || '',
        navigator.language || '',
        `${screen?.width || 0}x${screen?.height || 0}x${screen?.colorDepth || 0}`,
        Intl.DateTimeFormat().resolvedOptions().timeZone || '',
        String(navigator.hardwareConcurrency || 0)
    ];
    const sourceText = rawParts.join('|');

    if (window.crypto?.subtle && typeof TextEncoder !== 'undefined') {
        const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(sourceText));
        return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }

    let hash = 2166136261;
    for (let i = 0; i < sourceText.length; i += 1) {
        hash ^= sourceText.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return `fp_${(hash >>> 0).toString(16)}`;
}

export function readAdminDeviceLockRecord() {
    try {
        const raw = localStorage.getItem(ADMIN_DEVICE_LOCK_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (_) {
        return null;
    }
}

export async function bindAndVerifyAdminPiBrowserLock(supabaseClient, piUsername, options = {}) {
    const cleanUser = String(piUsername || '').replace(/^@+/, '').trim().toLowerCase();
    if (!cleanUser) {
        return { ok: false, reason: 'EMPTY_USERNAME', message: 'Username Pi Network admin wajib terhubung.' };
    }

    const currentFp = await computeCurrentBrowserFingerprint();
    let remoteLock = null;

    if (supabaseClient) {
        try {
            const { data } = await supabaseClient
                .from('admin_device_locks')
                .select('*')
                .ilike('pi_username', cleanUser)
                .maybeSingle();
            remoteLock = data || null;
        } catch (_) {}
    }

    const localLock = readAdminDeviceLockRecord();
    const existingLock = remoteLock || localLock;

    if (existingLock && existingLock.pi_username) {
        const boundUser = String(existingLock.pi_username).replace(/^@+/, '').trim().toLowerCase();
        if (boundUser !== cleanUser) {
            return {
                ok: false,
                reason: 'ACCOUNT_MISMATCH',
                message: `Dashboard dikunci hanya untuk akun Pi @${boundUser}. Akun lain tidak diizinkan.`
            };
        }

        if (existingLock.browser_fingerprint_hash && existingLock.browser_fingerprint_hash !== currentFp && !options.allowRebind) {
            return {
                ok: false,
                reason: 'BROWSER_MISMATCH',
                message: 'Dashboard dikunci pada browser/perangkat asal. Tidak dapat dibuka dari browser atau perangkat lain.'
            };
        }
    }

    const lockPayload = {
        pi_username: cleanUser,
        browser_fingerprint_hash: currentFp,
        device_label: `${navigator.platform || 'Web'} • ${navigator.language || 'id'}`,
        is_locked: true,
        last_verified_at: new Date().toISOString()
    };

    try {
        localStorage.setItem(ADMIN_DEVICE_LOCK_KEY, JSON.stringify(lockPayload));
    } catch (_) {}

    if (supabaseClient) {
        try {
            await supabaseClient
                .from('admin_device_locks')
                .upsert(lockPayload, { onConflict: 'pi_username' });
        } catch (_) {}
    }

    return { ok: true, lock: lockPayload };
}

export function emitCrossPageSync(eventName, payload = {}) {
    const detail = {
        event: eventName,
        payload,
        timestamp: Date.now()
    };
    try {
        syncChannel?.postMessage(detail);
    } catch (_) {}
    try {
        window.dispatchEvent(new CustomEvent('gvh:realtime-sync', { detail }));
    } catch (_) {}
}

export function subscribeCrossPageSync(handler) {
    if (typeof handler !== 'function') return () => {};
    const onChannel = (ev) => {
        if (ev?.data?.event) handler(ev.data.event, ev.data.payload || {});
    };
    const onCustom = (ev) => {
        if (ev?.detail?.event) handler(ev.detail.event, ev.detail.payload || {});
    };
    const onStorage = (ev) => {
        if (ev.key === GARUDA_ALLOWLIST_KEY) {
            handler('GARUDA_ALLOWLIST_UPDATED', { list: readGarudaAllowlist() });
        } else if (ev.key === REPORT_STORAGE_KEY || ev.key === LEGACY_REPORT_STORAGE_KEY) {
            handler('CLAIMS_UPDATED', { claims: readSessionClaimRecords() });
        } else if (ev.key === ACTIVE_BRIDGE_KEY) {
            handler('SESSION_REPORT_UPDATED', { bridge: readActiveSessionBridge() });
        }
    };

    syncChannel?.addEventListener('message', onChannel);
    window.addEventListener('gvh:realtime-sync', onCustom);
    window.addEventListener('storage', onStorage);

    return () => {
        syncChannel?.removeEventListener('message', onChannel);
        window.removeEventListener('gvh:realtime-sync', onCustom);
        window.removeEventListener('storage', onStorage);
    };
}

export function readSessionClaimRecords() {
    try {
        const primary = localStorage.getItem(REPORT_STORAGE_KEY);
        if (primary) {
            const parsed = JSON.parse(primary);
            if (Array.isArray(parsed)) return parsed;
        }
        const legacy = localStorage.getItem(LEGACY_REPORT_STORAGE_KEY);
        if (legacy) {
            const parsedLegacy = JSON.parse(legacy);
            if (Array.isArray(parsedLegacy)) return parsedLegacy;
        }
    } catch (_) {}
    return [];
}

export function writeSessionClaimRecords(records, emitSync = true) {
    const safeList = Array.isArray(records) ? records : [];
    try {
        localStorage.setItem(REPORT_STORAGE_KEY, JSON.stringify(safeList));
        localStorage.setItem(LEGACY_REPORT_STORAGE_KEY, JSON.stringify(safeList));
    } catch (_) {}
    if (emitSync) {
        emitCrossPageSync('CLAIMS_UPDATED', { count: safeList.length });
    }
}

export function readActiveSessionBridge() {
    try {
        const raw = localStorage.getItem(ACTIVE_BRIDGE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (_) {
        return null;
    }
}

export async function fetchUnifiedSessionReport(supabaseClient, scheduleId = '') {
    const localClaims = readSessionClaimRecords();
    const activeBridge = readActiveSessionBridge();
    const garudaAllowlist = await fetchUnifiedGarudaAllowlist(supabaseClient);
    const filteredLocal = scheduleId
        ? localClaims.filter((item) => String(item.schedule_id || '') === String(scheduleId))
        : localClaims;

    let remoteRows = [];
    if (supabaseClient) {
        try {
            let query = supabaseClient
                .from('v_session_vote_claim_report')
                .select('*')
                .order('report_updated_at', { ascending: false })
                .limit(200);

            if (scheduleId) {
                query = query.eq('schedule_id', scheduleId);
            }

            const { data, error } = await query;
            if (!error && Array.isArray(data)) {
                remoteRows = data;
            }
        } catch (_) {}
    }

    const totalClaimedPi = filteredLocal.reduce((acc, row) => acc + Number(row.amount_pi || 0), 0);
    const totalPaidPi = filteredLocal
        .filter((row) => String(row.status || '').toUpperCase() === 'PAID')
        .reduce((acc, row) => acc + Number(row.amount_pi || 0), 0);

    return {
        scheduleId: scheduleId || activeBridge?.schedule_id || '',
        activeBridge,
        claims: filteredLocal,
        remoteReportRows: remoteRows,
        garudaAllowlist,
        summary: {
            claimCount: filteredLocal.length,
            totalClaimedPi,
            totalPaidPi,
            allowedGarudaCount: garudaAllowlist.filter((g) => g.is_active).length
        }
    };
}
