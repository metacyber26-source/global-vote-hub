// api/cron/notify-upcoming.js
import { supabaseRest, dispatchTelegramMessage } from '../_lib/notifications.js';

export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    const cronSecret = String(process.env.CRON_SECRET || '').trim();
    const isVercelCron = req.headers['x-vercel-cron'] === '1';
    const authHeader = String(req.headers.authorization || '');

    if (cronSecret && !isVercelCron && authHeader !== `Bearer ${cronSecret}` && req.method === 'GET') {
        return res.status(401).json({ ok: false, reason: 'Unauthorized cron invocation' });
    }

    try {
        // Atomic claim jadwal yang akan mulai dalam <= 5 menit ke depan
        const claimRes = await supabaseRest('rpc/claim_upcoming_telegram_schedules', {
            method: 'POST',
            body: JSON.stringify({ p_lead_minutes: 5 })
        });

        const claimedSchedules = Array.isArray(claimRes.data) ? claimRes.data : [];
        if (!claimedSchedules.length) {
            return res.status(200).json({ ok: true, processed: 0, message: 'No upcoming schedules in 5-minute window' });
        }

        const summary = [];

        for (const schedule of claimedSchedules) {
            const tgRes = await dispatchTelegramMessage({
                schedule,
                prefixTitle: '⏳ PENGINGAT: 5 MENIT MENUJU VOTING DIBUKA',
                eventType: 'PRE_OPEN_5M'
            });

            const finalStatus = tgRes.ok ? 'SENT' : `FAILED:${tgRes.reason || 'ERROR'}`;

            await supabaseRest(`voting_schedules?id=eq.${encodeURIComponent(String(schedule.id))}`, {
                method: 'PATCH',
                body: JSON.stringify({ telegram_reminder_status: finalStatus })
            }).catch(() => {});

            summary.push({
                scheduleId: schedule.id,
                title: schedule.title,
                ok: tgRes.ok,
                status: finalStatus
            });
        }

        return res.status(200).json({ ok: true, processed: summary.length, summary });
    } catch (err) {
        return res.status(500).json({ ok: false, reason: err?.message || 'Cron execution error' });
    }
}
