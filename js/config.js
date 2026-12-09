// Tambahkan / gantikan fungsi sendTelegramScheduleAnnouncement di js/config.js
export async function sendTelegramScheduleAnnouncement(schedule) {
    if (!schedule || !schedule.title) {
        return { ok: false, reason: 'Data jadwal tidak valid' };
    }

    let dbTarget = null;
    try {
        if (typeof supabase !== 'undefined' && supabase) {
            const { data, error } = await supabase
                .from('telegram_configs')
                .select('chat_id, thread_id, is_active')
                .eq('config_key', 'voting_announcement')
                .eq('is_active', true)
                .maybeSingle();

            if (!error && data && data.chat_id && String(data.chat_id).trim() !== '-1000000000000') {
                dbTarget = {
                    chat_id: String(data.chat_id).trim(),
                    thread_id: Number.isInteger(Number(data.thread_id)) && Number(data.thread_id) > 0
                        ? Number(data.thread_id)
                        : null
                };
            }
        }
    } catch {
        // Fallback to server environment variables
    }

    const requestBody = {
        schedule,
        ...(dbTarget ? { chat_id: dbTarget.chat_id, thread_id: dbTarget.thread_id } : {})
    };

    // Try primary endpoint and legacy route fallback if present
    const endpoints = ['/api/telegram-announce', '/api/announce'];
    let lastReason = 'Gagal terhubung ke layanan pengumuman';

    for (const endpoint of endpoints) {
        try {
            const response = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(requestBody)
            });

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
