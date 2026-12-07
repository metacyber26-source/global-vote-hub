// api/telegram-announce.js
export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ ok: false, error: 'Method not allowed' });
    }

    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const defaultChatId = process.env.TELEGRAM_CHAT_ID;
    const defaultThreadId = process.env.TELEGRAM_THREAD_ID;

    if (!botToken) {
        return res.status(500).json({ ok: false, error: 'TELEGRAM_BOT_TOKEN is not set' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const chatId = String(body.chat_id || defaultChatId || '').trim();
    const text = String(body.text || '').trim();
    const rawThreadId = body.message_thread_id || defaultThreadId;
    const threadId = rawThreadId ? Number(rawThreadId) : undefined;

    if (!chatId || !text) {
        return res.status(400).json({ ok: false, error: 'chat_id and text are required' });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    try {
        const payload = {
            chat_id: chatId,
            text,
            parse_mode: body.parse_mode || 'HTML',
            disable_web_page_preview: Boolean(body.disable_web_page_preview)
        };

        if (Number.isInteger(threadId) && threadId > 0) {
            payload.message_thread_id = threadId;
        }

        const telegramRes = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify(payload)
        });

        const data = await telegramRes.json().catch(() => ({}));
        if (!telegramRes.ok || data.ok === false) {
            return res.status(502).json({
                ok: false,
                error: data.description || 'Telegram API rejected request'
            });
        }

        return res.status(200).json({ ok: true, result: data.result });
    } catch (err) {
        return res.status(504).json({
            ok: false,
            error: err?.name === 'AbortError' ? 'Telegram request timeout' : (err?.message || 'Relay error')
        });
    } finally {
        clearTimeout(timer);
    }
}
