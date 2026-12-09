// api/telegram-announce.js
const MAX_TEXT_LENGTH = 4000;

function sanitizeText(value, fallback = '') {
    const raw = String(value ?? fallback).trim();
    return raw.replace(/\u0000/g, '');
}

function truncateSafe(text, limit) {
    if (!text) return '';
    if (text.length <= limit) return text;
    return `${text.slice(0, Math.max(0, limit - 3))}...`;
}

function formatCompactScheduleAnnouncement(schedule, appBaseUrl = '') {
    const title = sanitizeText(schedule?.title, 'Agenda Voting');
    const reward = Number(schedule?.reward_amount ?? 0);
    const startTime = schedule?.start_time
        ? new Date(schedule.start_time).toLocaleString('id-ID', {
              dateStyle: 'medium',
              timeStyle: 'short',
              timeZone: 'Asia/Jakarta'
          })
        : '-';
    const endTime = schedule?.end_time
        ? new Date(schedule.end_time).toLocaleString('id-ID', {
              dateStyle: 'medium',
              timeStyle: 'short',
              timeZone: 'Asia/Jakarta'
          })
        : '-';

    const lines = [
        'PENGUMUMAN JADWAL VOTING',
        '',
        `Agenda : ${title}`,
        `Mulai  : ${startTime} WIB`,
        `Selesai: ${endTime} WIB`,
        `Reward : ${Number.isFinite(reward) ? reward : 0} Pi / voter`
    ];

    const cleanBase = sanitizeText(appBaseUrl).replace(/\/+$/, '');
    if (cleanBase && /^https?:\/\//i.test(cleanBase) && schedule?.id) {
        lines.push('', `Bilik Suara: ${cleanBase}/voting.html?schedule_id=${encodeURIComponent(String(schedule.id))}`);
    }

    return truncateSafe(lines.join('\n'), MAX_TEXT_LENGTH);
}

async function callTelegramSendMessage(botToken, payload) {
    const telegramUrl = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const response = await fetch(telegramUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok === false) {
        const err = new Error(data?.description || `Telegram API HTTP ${response.status}`);
        err.telegramCode = data?.error_code || response.status;
        throw err;
    }

    return data.result;
}

export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (req.method !== 'POST') {
        return res.status(405).json({ ok: false, reason: 'Method not allowed' });
    }

    try {
        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const botToken = sanitizeText(
            body.bot_token ||
            process.env.TELEGRAM_BOT_TOKEN ||
            process.env.BOT_TOKEN ||
            process.env.NEXT_PUBLIC_TELEGRAM_BOT_TOKEN
        );

        if (!botToken) {
            return res.status(500).json({
                ok: false,
                reason: 'TELEGRAM_BOT_TOKEN belum dikonfigurasi pada environment server maupun database.'
            });
        }

        const chatId = sanitizeText(body.chat_id || process.env.TELEGRAM_CHAT_ID || '-1005689076284');
        const rawThreadId = body.thread_id ?? process.env.TELEGRAM_THREAD_ID ?? 5;
        const parsedThreadId = Number(rawThreadId);
        const messageThreadId = Number.isInteger(parsedThreadId) && parsedThreadId > 0
            ? parsedThreadId
            : undefined;

        const schedule = body.schedule;
        if (!schedule || !sanitizeText(schedule.title)) {
            return res.status(400).json({ ok: false, reason: 'Payload jadwal tidak valid.' });
        }

        const originHeader = sanitizeText(req.headers?.origin || req.headers?.referer || '');
        const appBaseUrl = sanitizeText(body.app_url || originHeader);
        const formattedText = formatCompactScheduleAnnouncement(schedule, appBaseUrl);

        const tgResult = await callTelegramSendMessage(botToken, {
            chat_id: chatId,
            ...(messageThreadId ? { message_thread_id: messageThreadId } : {}),
            text: formattedText,
            disable_web_page_preview: true
        });

        return res.status(200).json({
            ok: true,
            messageId: tgResult?.message_id || null,
            chatId
        });
    } catch (err) {
        return res.status(500).json({
            ok: false,
            reason: err?.message || 'Gagal mengirim pengumuman singkat ke Telegram.'
        });
    }
}
