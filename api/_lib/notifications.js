// api/_lib/notifications.js
const DEFAULT_SUPABASE_URL = 'https://nvjimdkswoxvlnlapibw.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable__vaGe8raiv10gzz-rjPAag_LOXx7WK4';
const DEFAULT_TELEGRAM_CHAT_ID = '-1005689076284';
const DEFAULT_TELEGRAM_THREAD_ID = 5;

export function getServerSupabaseConfig() {
    const url = String(
        process.env.SUPABASE_URL ||
        process.env.NEXT_PUBLIC_SUPABASE_URL ||
        DEFAULT_SUPABASE_URL
    ).trim().replace(/\/+$/, '');

    const serviceKey = String(
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        process.env.SUPABASE_ANON_KEY ||
        DEFAULT_SUPABASE_ANON_KEY
    ).trim();

    return { url, serviceKey };
}

export async function supabaseRest(path, options = {}) {
    const { url, serviceKey } = getServerSupabaseConfig();
    const headers = {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
    };

    const response = await fetch(`${url}/rest/v1/${path}`, {
        ...options,
        headers
    });

    const text = await response.text();
    let data = null;
    try {
        data = text ? JSON.parse(text) : null;
    } catch {
        data = text;
    }

    return { ok: response.ok, status: response.status, data };
}

export function escapeTelegramHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

export function formatDateTimeWIB(isoString) {
    if (!isoString) return '-';
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return String(isoString);
    return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    }).format(date) + ' WIB';
}

export function buildTelegramHtmlMessage(schedule, prefixTitle = '📢 JADWAL & MATERI VOTING BARU') {
    const portalBase = String(process.env.PUBLIC_PORTAL_URL || 'https://bal-vote-hub.vercel.app').replace(/\/+$/, '');
    const voteLink = `${portalBase}/voting.html?schedule_id=${encodeURIComponent(String(schedule.id || ''))}`;

    const lines = [
        `<b>${escapeTelegramHtml(prefixTitle)}</b>`,
        '',
        `<b>Agenda:</b> ${escapeTelegramHtml(schedule.title)}`,
        `<b>Mulai:</b> ${escapeTelegramHtml(formatDateTimeWIB(schedule.start_time))}`,
        `<b>Selesai:</b> ${escapeTelegramHtml(formatDateTimeWIB(schedule.end_time))}`,
        `<b>Reward:</b> ${escapeTelegramHtml(String(Number(schedule.reward_amount || 0)))} Pi / voter`,
        '',
        escapeTelegramHtml(String(schedule.description || '').trim())
    ];

    if (schedule.document_url) {
        lines.push('', `<b>Dokumen Utama:</b> ${escapeTelegramHtml(schedule.document_url)}`);
    }

    const materials = Array.isArray(schedule.materials) ? schedule.materials : [];
    const linkMaterials = materials.filter((m) => m && m.material_type === 'LINK' && m.media_url);
    if (linkMaterials.length > 0) {
        lines.push('', '<b>Materi Pendukung:</b>');
        for (const mat of linkMaterials) {
            lines.push(`• ${escapeTelegramHtml(mat.title || 'Tautan')}: ${escapeTelegramHtml(mat.media_url)}`);
        }
    }

    lines.push('', `👉 <b>Bilik Suara:</b> ${escapeTelegramHtml(voteLink)}`);
    return lines.join('\n').slice(0, 4000);
}

export async function resolveTelegramCredentials(overrideChatId, overrideThreadId) {
    let botToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
    let chatId = String(overrideChatId || process.env.TELEGRAM_CHAT_ID || DEFAULT_TELEGRAM_CHAT_ID).trim();
    let threadId = overrideThreadId !== undefined && overrideThreadId !== null
        ? Number(overrideThreadId)
        : (process.env.TELEGRAM_THREAD_ID ? Number(process.env.TELEGRAM_THREAD_ID) : DEFAULT_TELEGRAM_THREAD_ID);

    try {
        const cfgRes = await supabaseRest(
            'telegram_configs?config_key=eq.voting_announcement&is_active=eq.true&select=chat_id,thread_id,bot_token&limit=1'
        );
        const row = Array.isArray(cfgRes.data) ? cfgRes.data[0] : null;
        if (row) {
            if (!botToken && row.bot_token) {
                botToken = String(row.bot_token).trim();
            }
            if (!overrideChatId && row.chat_id && !['', '1000000000000', '-1000000000000'].includes(String(row.chat_id).trim())) {
                chatId = String(row.chat_id).trim();
            }
            if ((overrideThreadId === undefined || overrideThreadId === null) && row.thread_id) {
                threadId = Number(row.thread_id);
            }
        }
    } catch {
        // Fallback to environment/default values
    }

    return {
        botToken,
        chatId,
        threadId: Number.isInteger(threadId) && threadId > 0 ? threadId : null
    };
}

export async function dispatchTelegramMessage({
    schedule,
    chatId,
    threadId,
    prefixTitle = '📢 JADWAL & MATERI VOTING BARU',
    eventType = 'ANNOUNCEMENT'
}) {
    const creds = await resolveTelegramCredentials(chatId, threadId);
    if (!creds.botToken) {
        return {
            ok: false,
            statusCode: 500,
            reason: 'TELEGRAM_BOT_TOKEN belum dikonfigurasi pada Environment Variables Vercel atau tabel telegram_configs.'
        };
    }

    const payload = {
        chat_id: creds.chatId,
        text: buildTelegramHtmlMessage(schedule, prefixTitle),
        parse_mode: 'HTML',
        disable_web_page_preview: false
    };
    if (creds.threadId) {
        payload.message_thread_id = creds.threadId;
    }

    let tgResponse = null;
    let tgJson = {};
    for (let attempt = 1; attempt <= 2; attempt += 1) {
        tgResponse = await fetch(`https://api.telegram.org/bot${creds.botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        tgJson = await tgResponse.json().catch(() => ({}));
        if (tgResponse.ok && tgJson?.ok) break;
        if (tgResponse.status >= 400 && tgResponse.status < 500 && tgResponse.status !== 429) break;
        await new Promise((r) => setTimeout(r, 400 * attempt));
    }

    const recipientTag = `${creds.chatId}${creds.threadId ? `:${creds.threadId}` : ''}`;

    if (!tgResponse?.ok || !tgJson?.ok) {
        const failReason = tgJson?.description || `Telegram API error (${tgResponse?.status || 502})`;
        if (schedule?.id) {
            await supabaseRest('notification_logs', {
                method: 'POST',
                headers: { Prefer: 'resolution=ignore-duplicates' },
                body: JSON.stringify({
                    schedule_id: schedule.id,
                    channel: 'TELEGRAM',
                    recipient: recipientTag,
                    event_type: eventType,
                    status: 'FAILED',
                    provider_response: { reason: failReason }
                })
            }).catch(() => {});
        }
        return {
            ok: false,
            statusCode: tgResponse?.status || 502,
            reason: failReason
        };
    }

    if (schedule?.id) {
        if (eventType === 'ANNOUNCEMENT') {
            await supabaseRest(`voting_schedules?id=eq.${encodeURIComponent(String(schedule.id))}`, {
                method: 'PATCH',
                body: JSON.stringify({ telegram_announced_at: new Date().toISOString() })
            }).catch(() => {});
        }

        await supabaseRest('notification_logs', {
            method: 'POST',
            headers: { Prefer: 'resolution=ignore-duplicates' },
            body: JSON.stringify({
                schedule_id: schedule.id,
                channel: 'TELEGRAM',
                recipient: recipientTag,
                event_type: eventType,
                status: 'SENT',
                provider_response: { message_id: tgJson.result?.message_id || null }
            })
        }).catch(() => {});
    }

    return { ok: true, result: tgJson.result };
}
