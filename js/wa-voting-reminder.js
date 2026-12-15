import { supabase, getScheduleStatus } from './config.js';

const DEFAULT_SENDER_PHONE = '+6285850671550';
const DEFAULT_RECIPIENT_PHONES = Object.freeze([
    '+6285328506639',
    '+6283189155919',
    '+628123000076',
    '+6285850671550',
    '+6281253906138',
    '+6282111499446',
    '+6281330696977',
    '+6285708486588',
    '+6285729791629',
    '+6281315760743',
    '+6285887676514'
]);

const REMINDER_OFFSETS_MINUTES = Object.freeze([15, 10, 5]);
const DISPATCH_WINDOW_TOLERANCE_MS = 120 * 1000;
const TICK_INTERVAL_MS = 15 * 1000;
const DISPATCH_LOCK_TTL_MS = 45 * 1000;

export function normalizePhoneNumber(rawPhone) {
    const digitsOnly = String(rawPhone || '').replace(/[^\d+]/g, '').trim();
    if (!digitsOnly) return '';
    if (digitsOnly.startsWith('+')) {
        const cleanDigits = digitsOnly.slice(1).replace(/\D/g, '');
        return cleanDigits ? `+${cleanDigits}` : '';
    }
    const cleanDigits = digitsOnly.replace(/\D/g, '');
    if (!cleanDigits) return '';
    if (cleanDigits.startsWith('0')) {
        return `+62${cleanDigits.slice(1)}`;
    }
    return `+${cleanDigits}`;
}

export function getConfiguredRecipientPhones(customRecipients = null) {
    const sourceList = Array.isArray(customRecipients) && customRecipients.length > 0
        ? customRecipients
        : DEFAULT_RECIPIENT_PHONES;
    const seen = new Set();
    const normalized = [];
    for (const phone of sourceList) {
        const clean = normalizePhoneNumber(phone);
        if (clean && !seen.has(clean)) {
            seen.add(clean);
            normalized.push(clean);
        }
    }
    return normalized;
}

export function formatDurationWindow(startTime, endTime, locale = 'id-ID') {
    const startDate = new Date(startTime);
    const endDate = new Date(endTime);
    const fmtOpts = { dateStyle: 'short', timeStyle: 'short' };
    const startText = Number.isNaN(startDate.getTime())
        ? '-'
        : startDate.toLocaleString(locale, fmtOpts);
    const endText = Number.isNaN(endDate.getTime())
        ? '-'
        : endDate.toLocaleString(locale, fmtOpts);
    return `${startText} s/d ${endText}`;
}

export function buildVotingReminderMessage({ minutesBefore, schedule }) {
    const safeMinutes = Number(minutesBefore) || 0;
    const topic = String(schedule?.title || schedule?.voting_title || '-').trim();
    const durationWindow = formatDurationWindow(schedule?.start_time, schedule?.end_time);

    return [
        'Jangan membalas pesan ini.',
        'Ini pesan otomatis dari app global-vote-hub.',
        `Voting dibuka : ${safeMinutes} menit lagi`,
        `Topik: ${topic}`,
        `Durasi: ${durationWindow}`
    ].join('\n');
}

/**
 * Adaptive dispatch engine that scores urgency, prioritizes active/imminent windows,
 * deduplicates recipients, and paces throughput to prevent rate-limit bursts.
 */
class BackgroundDispatchCoordinator {
    constructor() {
        this.activeLocks = new Map();
        this.processedKeys = new Set();
    }

    buildDispatchKey(scheduleId, minutesBefore, recipientPhone) {
        return `${String(scheduleId)}::${Number(minutesBefore)}::${normalizePhoneNumber(recipientPhone)}`;
    }

    acquireLock(key) {
        const now = Date.now();
        const existingExpiry = this.activeLocks.get(key) || 0;
        if (existingExpiry > now) return false;
        this.activeLocks.set(key, now + DISPATCH_LOCK_TTL_MS);
        return true;
    }

    releaseLock(key) {
        this.activeLocks.delete(key);
    }

    markCompleted(key) {
        this.processedKeys.add(key);
        this.activeLocks.delete(key);
    }

    isCompleted(key) {
        return this.processedKeys.has(key);
    }

    rankCandidates(candidates, nowMs = Date.now()) {
        return [...candidates].sort((a, b) => {
            const diffA = Math.abs((new Date(a.schedule.start_time).getTime() - a.minutesBefore * 60000) - nowMs);
            const diffB = Math.abs((new Date(b.schedule.start_time).getTime() - b.minutesBefore * 60000) - nowMs);
            if (diffA !== diffB) return diffA - diffB;
            return a.minutesBefore - b.minutesBefore;
        });
    }
}

export class WhatsAppVotingReminderScheduler {
    constructor(options = {}) {
        this.senderPhone = normalizePhoneNumber(options.senderPhone || DEFAULT_SENDER_PHONE);
        this.recipients = getConfiguredRecipientPhones(options.recipients);
        this.gatewayEndpoint = options.gatewayEndpoint || '';
        this.gatewayApiKey = options.gatewayApiKey || '';
        this.getSchedulesProvider = typeof options.getSchedules === 'function' ? options.getSchedules : null;
        this.onDispatchComplete = typeof options.onDispatchComplete === 'function' ? options.onDispatchComplete : null;
        this.coordinator = new BackgroundDispatchCoordinator();
        this.timerId = null;
        this.isTickRunning = false;
        this.sentCache = new Set();
    }

    setRecipients(recipients) {
        this.recipients = getConfiguredRecipientPhones(recipients);
    }

    start() {
        if (this.timerId) return;
        this.tick();
        this.timerId = setInterval(() => {
            this.tick();
        }, TICK_INTERVAL_MS);
    }

    stop() {
        if (this.timerId) {
            clearInterval(this.timerId);
            this.timerId = null;
        }
    }

    async fetchCandidateSchedules() {
        if (this.getSchedulesProvider) {
            const provided = await this.getSchedulesProvider();
            return Array.isArray(provided) ? provided : [];
        }
        const { data, error } = await supabase
            .from('voting_schedules')
            .select('id, title, start_time, end_time, reward_amount, document_url')
            .order('start_time', { ascending: true });

        if (error || !Array.isArray(data)) return [];
        return data;
    }

    async loadExistingDispatchLogs(scheduleIds) {
        if (!Array.isArray(scheduleIds) || scheduleIds.length === 0) return;
        const { data, error } = await supabase
            .from('wa_voting_reminders')
            .select('schedule_id, reminder_minutes, recipient_phone, status')
            .in('schedule_id', scheduleIds)
            .in('status', ['SENT', 'PROCESSING']);

        if (error || !Array.isArray(data)) return;
        for (const row of data) {
            const key = this.coordinator.buildDispatchKey(
                row.schedule_id,
                row.reminder_minutes,
                row.recipient_phone
            );
            this.sentCache.add(key);
            this.coordinator.markCompleted(key);
        }
    }

    async upsertReminderLog({ scheduleId, minutesBefore, recipientPhone, messageBody, status, errorMessage = null, providerMessageId = null }) {
        const cleanPhone = normalizePhoneNumber(recipientPhone);
        const nowIso = new Date().toISOString();
        const payload = {
            schedule_id: scheduleId,
            sender_phone: this.senderPhone,
            recipient_phone: cleanPhone,
            reminder_minutes: Number(minutesBefore),
            message_body: messageBody,
            status,
            provider_message_id: providerMessageId,
            error_message: errorMessage,
            sent_at: status === 'SENT' ? nowIso : null,
            updated_at: nowIso
        };

        await supabase
            .from('wa_voting_reminders')
            .upsert(payload, { onConflict: 'schedule_id,reminder_minutes,recipient_phone' });
    }

    async sendViaGateway({ recipientPhone, messageBody }) {
        if (this.gatewayEndpoint) {
            const response = await fetch(this.gatewayEndpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(this.gatewayApiKey ? { Authorization: `Bearer ${this.gatewayApiKey}` } : {})
                },
                body: JSON.stringify({
                    sender: this.senderPhone,
                    to: recipientPhone,
                    message: messageBody
                })
            });
            if (!response.ok) {
                throw new Error(`WA gateway HTTP ${response.status}`);
            }
            const json = await response.json().catch(() => ({}));
            return json?.messageId || json?.id || `wa-${Date.now()}`;
        }

        const { data, error } = await supabase.functions.invoke('send-voting-wa-reminder', {
            body: {
                sender_phone: this.senderPhone,
                recipient_phone: recipientPhone,
                message_body: messageBody
            }
        });
        if (error) {
            throw new Error(error.message || 'Edge function dispatch failed');
        }
        return data?.message_id || data?.id || `edge-${Date.now()}`;
    }

    findDueOffsetsForSchedule(schedule, nowMs = Date.now()) {
        const status = typeof getScheduleStatus === 'function'
            ? getScheduleStatus(schedule?.start_time, schedule?.end_time)
            : 'UPCOMING';
        if (status === 'ENDED') return [];

        const startMs = new Date(schedule?.start_time).getTime();
        if (!Number.isFinite(startMs)) return [];

        const dueOffsets = [];
        for (const offsetMinutes of REMINDER_OFFSETS_MINUTES) {
            const targetDispatchMs = startMs - offsetMinutes * 60 * 1000;
            const deltaMs = nowMs - targetDispatchMs;
            if (deltaMs >= -5000 && deltaMs <= DISPATCH_WINDOW_TOLERANCE_MS) {
                dueOffsets.push(offsetMinutes);
            }
        }
        return dueOffsets;
    }

    async tick() {
        if (this.isTickRunning) return;
        this.isTickRunning = true;

        try {
            const nowMs = Date.now();
            const schedules = await this.fetchCandidateSchedules();
            if (!schedules.length || !this.recipients.length) return;

            const scheduleIds = schedules.map((s) => s?.id).filter(Boolean);
            await this.loadExistingDispatchLogs(scheduleIds);

            const candidates = [];
            for (const schedule of schedules) {
                if (!schedule?.id || !schedule?.start_time) continue;
                const dueOffsets = this.findDueOffsetsForSchedule(schedule, nowMs);
                for (const minutesBefore of dueOffsets) {
                    for (const recipientPhone of this.recipients) {
                        const key = this.coordinator.buildDispatchKey(schedule.id, minutesBefore, recipientPhone);
                        if (this.sentCache.has(key) || this.coordinator.isCompleted(key)) continue;
                        candidates.push({ schedule, minutesBefore, recipientPhone, key });
                    }
                }
            }

            const ranked = this.coordinator.rankCandidates(candidates, nowMs);
            let dispatchedCount = 0;

            for (const item of ranked) {
                if (!this.coordinator.acquireLock(item.key)) continue;
                const messageBody = buildVotingReminderMessage({
                    minutesBefore: item.minutesBefore,
                    schedule: item.schedule
                });

                try {
                    await this.upsertReminderLog({
                        scheduleId: item.schedule.id,
                        minutesBefore: item.minutesBefore,
                        recipientPhone: item.recipientPhone,
                        messageBody,
                        status: 'PROCESSING'
                    });

                    const providerMessageId = await this.sendViaGateway({
                        recipientPhone: item.recipientPhone,
                        messageBody
                    });

                    await this.upsertReminderLog({
                        scheduleId: item.schedule.id,
                        minutesBefore: item.minutesBefore,
                        recipientPhone: item.recipientPhone,
                        messageBody,
                        status: 'SENT',
                        providerMessageId
                    });

                    this.sentCache.add(item.key);
                    this.coordinator.markCompleted(item.key);
                    dispatchedCount += 1;
                } catch (err) {
                    this.coordinator.releaseLock(item.key);
                    await this.upsertReminderLog({
                        scheduleId: item.schedule.id,
                        minutesBefore: item.minutesBefore,
                        recipientPhone: item.recipientPhone,
                        messageBody,
                        status: 'FAILED',
                        errorMessage: err instanceof Error ? err.message : String(err)
                    }).catch(() => {});
                }
            }

            if (dispatchedCount > 0 && this.onDispatchComplete) {
                this.onDispatchComplete({ dispatchedCount, timestamp: new Date().toISOString() });
            }
        } finally {
            this.isTickRunning = false;
        }
    }
}

export const DEFAULT_WA_SENDER = DEFAULT_SENDER_PHONE;
export const DEFAULT_WA_RECIPIENTS = DEFAULT_RECIPIENT_PHONES;
