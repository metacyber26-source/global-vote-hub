// api/telegram-announce.js
import { createClient } from '@supabase/supabase-js';

function sanitizeHtml(input) {
    return String(input ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function formatDateTime(isoString) {
    if (!isoString) return '-';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return String(isoString);
    return d.toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta',
        dateStyle: 'medium',
        timeStyle: 'short'
    }) + ' WIB';
}

function buildAnnouncementMessage(schedule, appBaseUrl) {
    const title = sanitizeHtml(schedule.title || 'Agenda Voting');
    const description = sanitizeHtml(schedule.description || '');
    const truncatedDesc = description.length > 900
        ? description.slice(0, 897) + '...'
        : description;

    const startText = sanitizeHtml(formatDateTime(schedule.start_time));
    const endText = sanitizeHtml(formatDateTime(schedule.end_time));
    const rewardAmount = Number(schedule.reward_amount || 0);
    const scheduleId = encodeURIComponent(String(schedule.id || ''));
    const voteLink = appBaseUrl
        ? `${appBaseUrl.replace(/\/+$/, '')}/voting.html?schedule_id=${scheduleId}`
        : '';

    const lines = [
        `🗳️ <b>PENGUMUMAN JADWAL VOTING BARU</b>`,
        ``,
        `📌 <b>Tema:</b> ${title}`,
        `📝 <b>Deskripsi:</b>\n${truncatedDesc}`,
        ``,
        `🕒 <b>Waktu Mulai:</b> ${startText}`,
        `🏁 <b>Waktu Selesai:</b> ${endText}`,
        `🎁 <b>Reward per Partisipan:</b> ${rewardAmount} Pi`
    ];

    if (schedule.document_url && /^https?:\/\//i.test(String(schedule.document_url))) {
        lines.push(`📎 <b>Dokumen Referensi:</b> ${sanitizeHtml(schedule.document_url)}`);
    }

    const materials = Array.isArray(schedule.materials) ? schedule.materials : [];
    const mediaLinks = materials.filter(
        m => m && m.media_url && /^https?:\/\//i.test(String(m.media_url)) && m.material_type !== 'DESCRIPTION'
    );

    if (mediaLinks.length > 0) {
        lines.push(``);
        lines.push(`📂 <b>Materi Pendukung:</b>`);
        mediaLinks.slice(0, 5).forEach((m, idx) => {
            const label = sanitizeHtml(m.title || m.material_type || `Lampiran ${idx + 1}`);
            const url = sanitizeHtml(m.media_url);
            lines.push(`• ${label}: ${url}`);
        });
    }

    if (voteLink) {
        lines.push(``);
        lines.push(`👉 <a href="${sanitizeHtml(voteLink)}">Buka Bilik Suara &amp; Berikan Suara</a>`);
    }

    return lines.join('\n');
}

async function resolveServerTelegramConfig(bodyPayload) {
    const envToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const envChatId = String(process.env.TELEGRAM_CHAT_ID || '').trim();
    const envThreadRaw = String(process.env.TELEGRAM_THREAD_ID || '').trim();

    let chatId = String(bodyPayload?.chat_id || envChatId || '').trim();
    let threadId = null;
    let botToken = envToken;

    const rawThread = bodyPayload?.thread_id ?? (envThreadRaw !== '' ? envThreadRaw : null);
    if (rawThread !== null && rawThread !== undefined && String(rawThread).trim() !== '') {
        const parsedThread = Number(rawThread);
        if (Number.isInteger(parsedThread) && parsedThread > 0) {
            threadId = parsedThread;
        }
    }

    // Fallback or override from Supabase telegram_configs table when available
    const supabaseUrl = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
    const supabaseServiceKey = String(
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        process.env.SUPABASE_ANON_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
        ''
    ).trim();

    let supabaseAdmin = null;
    if (supabaseUrl && supabaseServiceKey) {
        supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
            auth: { persistSession: false }
        });

        if (!chatId || chatId === '-1000000000000') {
            const { data } = await supabaseAdmin
                .from('telegram_configs')
                .select('chat_id, thread_id, bot_token_override, is_active')
                .eq('config_key', 'voting_announcement')
                .eq('is_active', true)
                .maybeSingle();

            if (data) {
                if (data.chat_id && String(data.chat_id).trim() !== '-1000000000000') {
                    chatId = String(data.chat_id).trim();
                }
                if (threadId === null && Number.isInteger(Number(data.thread_id)) && Number(data.thread_id) > 0) {
                    threadId = Number(data.thread_id);
                }
                if (data.bot_token_override && String(data.bot_token_override).trim()) {
                    botToken = String(data.bot_token_override).trim();
                }
            }
        }
    }

    return { botToken, chatId, threadId, supabaseAdmin };
}

export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (req.method !== 'POST') {
        return res.status(405).json({ ok: false, reason: 'Method not allowed' });
    }

    try {
        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const schedule = body.schedule || body;

        if (!schedule || !schedule.title) {
            return res.status(400).json({ ok: false, reason: 'Payload jadwal tidak lengkap' });
        }

        const { botToken, chatId, threadId, supabaseAdmin } = await resolveServerTelegramConfig(body);

        if (!botToken) {
            return res.status(500).json({ ok: false, reason: 'TELEGRAM_BOT_TOKEN belum terpasang di server' });
        }

        if (!chatId || chatId === '-1000000000000') {
            return res.status(500).json({ ok: false, reason: 'TELEGRAM_CHAT_ID belum terkonfigurasi' });
        }

        const host = req.headers['x-forwarded-host'] || req.headers.host || '';
        const proto = req.headers['x-forwarded-proto'] || 'https';
        const appBaseUrl = host ? `${proto}://${host}` : '';

        const text = buildAnnouncementMessage(schedule, appBaseUrl);

        const telegramPayload = {
            chat_id: chatId,
            text,
            parse_mode: 'HTML',
            disable_web_page_preview: false
        };

        if (threadId !== null) {
            telegramPayload.message_thread_id = threadId;
        }

        const tgResponse = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(telegramPayload)
        });

        const tgJson = await tgResponse.json().catch(() => ({}));

        if (!tgResponse.ok || !tgJson.ok) {
            const errDesc = tgJson.description || `Telegram HTTP ${tgResponse.status}`;
            if (supabaseAdmin) {
                await supabaseAdmin.from('telegram_dispatch_logs').insert([{
                    schedule_id: schedule.id || null,
                    chat_id: chatId,
                    thread_id: threadId,
                    status: 'FAILED',
                    error_message: errDesc
                }]).catch(() => {});
            }
            return res.status(502).json({ ok: false, reason: errDesc });
        }

        const messageId = tgJson.result?.message_id || null;
        if (supabaseAdmin) {
            await supabaseAdmin.from('telegram_dispatch_logs').insert([{
                schedule_id: schedule.id || null,
                chat_id: chatId,
                thread_id: threadId,
                status: 'SENT',
                telegram_message_id: messageId
            }]).catch(() => {});
        }

        return res.status(200).json({
            ok: true,
            message_id: messageId,
            chat_id: chatId,
            thread_id: threadId
        });
    } catch (err) {
        return res.status(500).json({
            ok: false,
            reason: err?.message || 'Internal server error'
        });
    }
}
