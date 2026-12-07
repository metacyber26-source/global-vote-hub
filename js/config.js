// js/config.js
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const SUPABASE_URL = 'https://nvjimdkswoxvlnlapibw.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable__vaGe8raiv10gzz-rjPAag_LOXx7WK4';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    realtime: {
        params: {
            eventsPerSecond: 20
        }
    }
});

// Telegram announcement configuration (forum topic support via message_thread_id)
// For production, point relayUrl to a serverless endpoint/Edge Function holding the bot token.
export const TELEGRAM_CONFIG = {
    relayUrl: '', // Example: '/api/telegram-announce' or Supabase Edge Function URL
    botToken: '', // Optional direct bot token for local/private testing only
    chatId: '',   // Example: '-1001234567890'
    messageThreadId: null // Optional topic ID for "Pengumuman Jadwal Voting" (integer)
};

// Standard 5-level vote weights (1 = Highest intensity, 5 = Lowest intensity)
export const VOTE_CONFIG = {
    AGREE: {
        weights: { 1: 5, 2: 4, 3: 3, 4: 2, 5: 1 },
        color: 'emerald'
    },
    NEUTRAL: {
        weights: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
        color: 'amber'
    },
    DISAGREE: {
        weights: { 1: -5, 2: -4, 3: -3, 4: -2, 5: -1 },
        color: 'rose'
    }
};

// Determine schedule status dynamically from current timestamp
export function getScheduleStatus(startTime, endTime) {
    const now = Date.now();
    const start = new Date(startTime).getTime();
    const end = new Date(endTime).getTime();

    if (Number.isNaN(start) || Number.isNaN(end)) return 'ENDED';
    if (now < start) return 'UPCOMING';
    if (now >= start && now <= end) return 'ACTIVE';
    return 'ENDED';
}

// Read schedule_id from query string for standalone page access
export function getScheduleIdFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const rawId = params.get('schedule_id');
    return rawId ? rawId.trim() : null;
}

// Escape HTML entities safely
export function escapeHtml(str = '') {
    return String(str)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

// Format schedule and voting topic message for Telegram
export function buildScheduleAnnouncementText(schedule, baseUrl = window.location.origin) {
    const startFormatted = new Date(schedule.start_time).toLocaleString('id-ID', {
        dateStyle: 'full',
        timeStyle: 'short'
    });
    const endFormatted = new Date(schedule.end_time).toLocaleString('id-ID', {
        dateStyle: 'full',
        timeStyle: 'short'
    });
    const voteLink = `${baseUrl.replace(/\/$/, '')}/voting.html?schedule_id=${encodeURIComponent(schedule.id)}`;
    const rewardLine = Number(schedule.reward_amount || 0) > 0
        ? `\n🎁 <b>Reward Partisipan:</b> ${Number(schedule.reward_amount)} / suara`
        : '';

    return [
        `🗳️ <b>JADWAL VOTING BARU</b>`,
        ``,
        `📌 <b>Tema / Materi:</b> ${escapeHtml(schedule.title)}`,
        `📝 <b>Ringkasan:</b> ${escapeHtml(schedule.description || '-')}`,
        `🕒 <b>Mulai:</b> ${escapeHtml(startFormatted)}`,
        `🏁 <b>Selesai:</b> ${escapeHtml(endFormatted)}${rewardLine}`,
        ``,
        `🔗 <b>Bilik Suara:</b> <a href="${escapeHtml(voteLink)}">Buka Halaman Voting</a>`
    ].join('\n');
}

// Send voting schedule announcement to Telegram with timeout guard
export async function sendTelegramScheduleAnnouncement(schedule) {
    if (!schedule || !schedule.title) {
        return { ok: false, skipped: true, reason: 'Missing schedule payload' };
    }

    const text = buildScheduleAnnouncementText(schedule);
    const hasRelay = Boolean(TELEGRAM_CONFIG.relayUrl && TELEGRAM_CONFIG.relayUrl.trim());
    const hasDirectBot = Boolean(
        TELEGRAM_CONFIG.botToken &&
        TELEGRAM_CONFIG.botToken.trim() &&
        TELEGRAM_CONFIG.chatId &&
        String(TELEGRAM_CONFIG.chatId).trim()
    );

    if (!hasRelay && !hasDirectBot) {
        return { ok: false, skipped: true, reason: 'Telegram target not configured' };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    try {
        let response;
        if (hasRelay) {
            response = await fetch(TELEGRAM_CONFIG.relayUrl.trim(), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                    chat_id: TELEGRAM_CONFIG.chatId ? String(TELEGRAM_CONFIG.chatId).trim() : undefined,
                    message_thread_id: TELEGRAM_CONFIG.messageThreadId || undefined,
                    text,
                    parse_mode: 'HTML',
                    disable_web_page_preview: false,
                    schedule
                })
            });
        } else {
            const endpoint = `https://api.telegram.org/bot${encodeURIComponent(TELEGRAM_CONFIG.botToken.trim())}/sendMessage`;
            const payload = {
                chat_id: String(TELEGRAM_CONFIG.chatId).trim(),
                text,
                parse_mode: 'HTML',
                disable_web_page_preview: false
            };
            if (TELEGRAM_CONFIG.messageThreadId) {
                payload.message_thread_id = Number(TELEGRAM_CONFIG.messageThreadId);
            }

            response = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify(payload)
            });
        }

        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok === false) {
            return {
                ok: false,
                reason: data.description || data.error || `HTTP ${response.status}`
            };
        }

        return { ok: true, data };
    } catch (err) {
        return {
            ok: false,
            reason: err?.name === 'AbortError' ? 'Telegram request timeout' : (err?.message || 'Network error')
        };
    } finally {
        clearTimeout(timeoutId);
    }
}

// Subscribe to live table changes cleanly and return unsubscribe cleanup
export function subscribeTableChanges(channelName, tableName, onChangeCallback) {
    const channel = supabase
        .channel(channelName)
        .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: tableName },
            (payload) => {
                if (typeof onChangeCallback === 'function') {
                    onChangeCallback(payload);
                }
            }
        )
        .subscribe();

    return () => {
        supabase.removeChannel(channel).catch(() => {});
    };
}
