// api/telegram-announce.js
const MAX_TEXT_LENGTH = 4000;
const MAX_CAPTION_LENGTH = 950;

function sanitizeText(value, fallback = '') {
    const raw = String(value ?? fallback).trim();
    return raw.replace(/\u0000/g, '');
}

function truncateSafe(text, limit) {
    if (!text) return '';
    if (text.length <= limit) return text;
    return `${text.slice(0, Math.max(0, limit - 3))}...`;
}

function isValidHttpUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
        const parsed = new URL(rawUrl.trim());
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
        return false;
    }
}

function formatScheduleMessage(schedule) {
    const title = sanitizeText(schedule?.title, 'Agenda Voting');
    const description = sanitizeText(schedule?.description, '-');
    const reward = Number(schedule?.reward_amount ?? 0);
    const startTime = schedule?.start_time ? new Date(schedule.start_time).toLocaleString('id-ID') : '-';
    const endTime = schedule?.end_time ? new Date(schedule.end_time).toLocaleString('id-ID') : '-';
    const docUrl = isValidHttpUrl(schedule?.document_url) ? schedule.document_url.trim() : '';

    const materials = Array.isArray(schedule?.materials) ? schedule.materials : [];
    const extraLinks = materials
        .filter((m) => m?.material_type === 'LINK' && isValidHttpUrl(m?.media_url))
        .map((m) => `- ${sanitizeText(m.title, 'Tautan')}: ${m.media_url.trim()}`);

    const lines = [
        'JADWAL & MATERI VOTING BARU',
        `Agenda: ${title}`,
        `Mulai: ${startTime}`,
        `Selesai: ${endTime}`,
        `Reward: ${Number.isFinite(reward) ? reward : 0} Pi / voter`,
        '',
        'Ringkasan Materi:',
        description
    ];

    if (docUrl) {
        lines.push('', `Dokumen Utama: ${docUrl}`);
    }
    if (extraLinks.length > 0) {
        lines.push('', 'Tautan Pendukung:', ...extraLinks);
    }

    return truncateSafe(lines.join('\n'), MAX_TEXT_LENGTH);
}

function extractImageUrl(schedule) {
    if (isValidHttpUrl(schedule?.image_url)) return schedule.image_url.trim();
    const materials = Array.isArray(schedule?.materials) ? schedule.materials : [];
    const imgItem = materials.find(
        (m) => String(m?.material_type || '').toUpperCase() === 'IMAGE' && isValidHttpUrl(m?.media_url)
    );
    return imgItem ? imgItem.media_url.trim() : '';
}

async function callTelegramApi(botToken, method, bodyPayload) {
    const telegramUrl = `https://api.telegram.org/bot${botToken}/${method}`;
    const response = await fetch(telegramUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok === false) {
        const tgDescription = data?.description || `Telegram API HTTP ${response.status}`;
        const err = new Error(tgDescription);
        err.telegramCode = data?.error_code || response.status;
        throw err;
    }

    return data.result;
}

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ ok: false, reason: 'Method not allowed' });
    }

    const botToken = String(
        process.env.TELEGRAM_BOT_TOKEN ||
        process.env.BOT_TOKEN ||
        process.env.NEXT_PUBLIC_TELEGRAM_BOT_TOKEN ||
        ''
    ).trim();

    if (!botToken) {
        return res.status(500).json({
            ok: false,
            reason: 'TELEGRAM_BOT_TOKEN belum dikonfigurasi di environment Vercel.'
        });
    }

    try {
        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const chatId = String(body.chat_id || process.env.TELEGRAM_CHAT_ID || '-1005689076284').trim();
        const rawThreadId = body.thread_id ?? process.env.TELEGRAM_THREAD_ID ?? 5;
        const parsedThreadId = Number(rawThreadId);
        const messageThreadId = Number.isInteger(parsedThreadId) && parsedThreadId > 0
            ? parsedThreadId
            : undefined;

        const schedule = body.schedule;
        if (!schedule || !sanitizeText(schedule.title)) {
            return res.status(400).json({ ok: false, reason: 'Payload jadwal tidak valid.' });
        }

        const formattedText = formatScheduleMessage(schedule);
        const imageUrl = extractImageUrl(schedule);

        const basePayload = {
            chat_id: chatId,
            ...(messageThreadId ? { message_thread_id: messageThreadId } : {})
        };

        let tgResult;
        if (imageUrl && formattedText.length <= MAX_CAPTION_LENGTH) {
            try {
                tgResult = await callTelegramApi(botToken, 'sendPhoto', {
                    ...basePayload,
                    photo: imageUrl,
                    caption: formattedText
                });
            } catch {
                // Fallback to text message if Telegram cannot fetch photo URL directly
                tgResult = await callTelegramApi(botToken, 'sendMessage', {
                    ...basePayload,
                    text: formattedText,
                    disable_web_page_preview: false
                });
            }
        } else {
            tgResult = await callTelegramApi(botToken, 'sendMessage', {
                ...basePayload,
                text: formattedText,
                disable_web_page_preview: false
            });
        }

        return res.status(200).json({
            ok: true,
            messageId: tgResult?.message_id || null,
            chatId
        });
    } catch (err) {
        return res.status(500).json({
            ok: false,
            reason: err?.message || 'Gagal mengirim pengumuman ke Telegram.'
        });
    }
}
