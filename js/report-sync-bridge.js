// Modul Koneksi Data Rekap Laporan & Klaim Reward Lintas Halaman
// Dipakai oleh index.html, berita-acara.html, kesimpulan.html, performa.html & partisipasi.html

const REPORT_STORAGE_KEY = 'gvh_session_reward_claims_v2';
const LEGACY_REPORT_STORAGE_KEY = 'gvh_session_withdraw_claims_v1';
const ACTIVE_BRIDGE_KEY = 'gvh_active_session_report_v1';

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
        summary: {
            claimCount: filteredLocal.length,
            totalClaimedPi,
            totalPaidPi
        }
    };
}
