import { supabase, getScheduleStatus, subscribeTableChanges } from './config.js';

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
const TICK_INTERVAL_MS = 10 * 1000;
const DISPATCH_LOCK_TTL_MS = 45 * 1000;
const MAX_CONCURRENT_DISPATCHES = 3;

const MEMBERS_SNAPSHOT_KEY = 'gvh_members_snapshot_v1';
const PENDING_REG_QUEUE_KEY = 'gvh_pending_member_registrations_v1';
const SHARED_SCHEDULES_CACHE_KEY = 'gvh_voting_schedules_cache_v1';
const SHARED_ACTIVE_TOPIC_KEY = 'gvh_selected_schedule_context_v1';
const UNIFIED_SYNC_CHANNEL_NAME = 'gvh_realtime_sync_v1';
const LEGACY_BRIDGE_CHANNEL_NAME = 'gvh_realtime_bridge_v1';
const LOCAL_DISPATCH_LEDGER_KEY = 'gvh_wa_reminder_ledger_v1';

export function normalizePhoneNumber(rawPhone) {
    const digitsOnly = String(rawPhone || '').replace(/[^\d+]/g, '').trim();
    if (!digitsOnly) return '';
    if (digitsOnly.startsWith('+')) {
        const cleanDigits = digitsOnly.slice(1).replace(/\D/g, '');
        return cleanDigits.length >= 8 ? `+${cleanDigits}` : '';
    }
    const cleanDigits = digitsOnly.replace(/\D/g, '');
    if (cleanDigits.length < 8) return '';
    if (cleanDigits.startsWith('0')) {
        return `+62${cleanDigits.slice(1)}`;
    }
    if (cleanDigits.startsWith('8')) {
        return `+62${cleanDigits}`;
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

export function buildVotingReminderMessage({ minutesBefore, schedule, member = null }) {
    const safeMinutes = Number(minutesBefore) || 0;
    const topic = String(schedule?.title || schedule?.voting_title || '-').trim();
    const durationWindow = formatDurationWindow(schedule?.start_time, schedule?.end_time);
    const recipientIdentity = member?.member_code
        ? `Penerima: ${String(member.full_name || member.username || '').trim()} (${String(member.member_code).trim()})`
        : '';

    return [
        'Jangan membalas pesan ini.',
        'Ini pesan otomatis dari app global-vote-hub.',
        `Voting dibuka : ${safeMinutes} menit lagi`,
        `Topik: ${topic}`,
        `Durasi: ${durationWindow}`,
        ...(recipientIdentity ? [recipientIdentity] : [])
    ].join('\n');
}

function readJsonStorageSafe(key, fallback = []) {
    try {
        if (typeof localStorage === 'undefined') return fallback;
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        const parsed = JSON.parse(raw);
        return parsed ?? fallback;
    } catch {
        return fallback;
    }
}

function writeJsonStorageSafe(key, value) {
    try {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
}

class BackgroundDispatchCoordinator {
    constructor() {
        this.activeLocks = new Map();
        this.processedKeys = new Set();
        this.consecutiveFailures = 0;
        this.hydrateFromLocalLedger();
    }

    hydrateFromLocalLedger() {
        const stored = readJsonStorageSafe(LOCAL_DISPATCH_LEDGER_KEY, {});
        if (!stored || typeof stored !== 'object') return;
        const now = Date.now();
        const maxAgeMs = 7 * 24 * 60 * 60 * 1000;
        for (const [key, timestamp] of Object.entries(stored)) {
            if (Number.isFinite(timestamp) && now - timestamp < maxAgeMs) {
                this.processedKeys.add(key);
            }
        }
    }

    persistToLocalLedger() {
        const now = Date.now();
        const payload = {};
        let count = 0;
        for (const key of this.processedKeys) {
            payload[key] = now;
            count += 1;
            if (count >= 1500) break;
        }
        writeJsonStorageSafe(LOCAL_DISPATCH_LEDGER_KEY, payload);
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
        this.persistToLocalLedger();
    }

    clearCompleted(key) {
        this.processedKeys.delete(key);
        this.activeLocks.delete(key);
        this.persistToLocalLedger();
    }

    isCompleted(key) {
        return this.processedKeys.has(key);
    }

    recordSuccess() {
        this.consecutiveFailures = 0;
    }

    recordFailure() {
        this.consecutiveFailures = Math.min(this.consecutiveFailures + 1, 6);
    }

    getAdaptiveIntervalMs() {
        if (this.consecutiveFailures === 0) return TICK_INTERVAL_MS;
        return Math.min(TICK_INTERVAL_MS * Math.pow(1.5, this.consecutiveFailures), 60 * 1000);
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
        this.explicitRecipients = Array.isArray(options.recipients) ? options.recipients : null;
        this.includeDefaultRecipients = options.includeDefaultRecipients !== false;
        this.gatewayEndpoint = options.gatewayEndpoint || '';
        this.gatewayApiKey = options.gatewayApiKey || '';
        this.getSchedulesProvider = typeof options.getSchedules === 'function' ? options.getSchedules : null;
        this.getMembersProvider = typeof options.getMembers === 'function' ? options.getMembers : null;
        this.onDispatchComplete = typeof options.onDispatchComplete === 'function' ? options.onDispatchComplete : null;
        this.onDispatchError = typeof options.onDispatchError === 'function' ? options.onDispatchError : null;

        this.coordinator = new BackgroundDispatchCoordinator();
        this.recipients = getConfiguredRecipientPhones(this.explicitRecipients);
        this.memberDirectoryByPhone = new Map();
        this.timerId = null;
        this.isTickRunning = false;
        this.sentCache = new Set();
        this.lastMemberSyncAt = 0;
        this.lastStatusSnapshot = {
            checkedAt: null,
            scheduleCount: 0,
            recipientCount: 0,
            dueCandidateCount: 0,
            lastDispatchedCount: 0,
            lastError: null
        };
        this.unsubscribers = [];
        this.syncChannels = [];

        this.bindRealtimeBridges();
    }

    getStatusSnapshot() {
        return {
            ...this.lastStatusSnapshot,
            senderPhone: this.senderPhone,
            recipientCount: this.recipients.length,
            recipients: [...this.recipients]
        };
    }

    bindRealtimeBridges() {
        if (typeof window === 'undefined') return;

        if (typeof BroadcastChannel !== 'undefined') {
            for (const channelName of [UNIFIED_SYNC_CHANNEL_NAME, LEGACY_BRIDGE_CHANNEL_NAME]) {
                try {
                    const ch = new BroadcastChannel(channelName);
                    const handler = (ev) => {
                        const evt = ev?.data?.event || ev?.data?.type || '';
                        if (
                            evt === 'MEMBERS_UPDATED' ||
                            evt === 'MEMBER_REGISTERED' ||
                            evt === 'SCHEDULES_UPDATED' ||
                            evt === 'SCHEDULES_SYNCED'
                        ) {
                            this.lastMemberSyncAt = 0;
                            this.tick();
                        }
                    };
                    ch.addEventListener('message', handler);
                    this.syncChannels.push({ ch, handler });
                } catch (_) {}
            }
        }

        const storageHandler = (ev) => {
            if (
                ev?.key === MEMBERS_SNAPSHOT_KEY ||
                ev?.key === PENDING_REG_QUEUE_KEY ||
                ev?.key === SHARED_SCHEDULES_CACHE_KEY ||
                ev?.key === SHARED_ACTIVE_TOPIC_KEY
            ) {
                this.lastMemberSyncAt = 0;
                this.tick();
            }
        };
        window.addEventListener('storage', storageHandler);
        this.unsubscribers.push(() => window.removeEventListener('storage', storageHandler));

        const visibilityHandler = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
                this.tick();
            }
        };
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', visibilityHandler);
            this.unsubscribers.push(() => document.removeEventListener('visibilitychange', visibilityHandler));
        }

        if (typeof subscribeTableChanges === 'function') {
            try {
                const unsubMembers = subscribeTableChanges('rt-wa-reminder-members', 'members', () => {
                    this.lastMemberSyncAt = 0;
                    this.tick();
                });
                const unsubSchedules = subscribeTableChanges('rt-wa-reminder-schedules', 'voting_schedules', () => {
                    this.tick();
                });
                this.unsubscribers.push(unsubMembers, unsubSchedules);
            } catch (_) {}
        }
    }

    setRecipients(recipients) {
        this.explicitRecipients = Array.isArray(recipients) ? recipients : null;
        this.recipients = getConfiguredRecipientPhones(recipients);
    }

    async syncActiveMemberRecipients(force = false) {
        const now = Date.now();
        if (!force && now - this.lastMemberSyncAt < 10 * 1000 && this.recipients.length > 0) {
            return this.recipients;
        }

        const memberRows = [];

        if (this.getMembersProvider) {
            try {
                const provided = await this.getMembersProvider();
                if (Array.isArray(provided)) memberRows.push(...provided);
            } catch (_) {}
        }

        const localSnapshot = readJsonStorageSafe(MEMBERS_SNAPSHOT_KEY, []);
        if (Array.isArray(localSnapshot)) memberRows.push(...localSnapshot);

        const localPending = readJsonStorageSafe(PENDING_REG_QUEUE_KEY, []);
        if (Array.isArray(localPending)) memberRows.push(...localPending);

        if (supabase) {
            try {
                const { data, error } = await supabase
                    .from('members')
                    .select('id, member_code, username, pi_username, full_name, whatsapp_number, status')
                    .eq('status', 'ACTIVE');

                if (!error && Array.isArray(data)) {
                    memberRows.push(...data);
                }
            } catch (_) {}
        }

        const nextDirectory = new Map();
        const combinedPhones = [];

        for (const row of memberRows) {
            if (!row || typeof row !== 'object') continue;
            if (row.status && String(row.status).toUpperCase() !== 'ACTIVE') continue;
            const rawWa = row.whatsapp_number ?? row.wa_number ?? row.whatsapp ?? null;
            const normalizedWa = normalizePhoneNumber(rawWa);
            if (!normalizedWa) continue;
            combinedPhones.push(normalizedWa);
            if (!nextDirectory.has(normalizedWa)) {
                nextDirectory.set(normalizedWa, {
                    member_code: row.member_code || '',
                    username: row.username || row.pi_username || '',
                    full_name: row.full_name || '',
                    whatsapp_number: normalizedWa
                });
            }
        }

        if (Array.isArray(this.explicitRecipients)) {
            combinedPhones.push(...this.explicitRecipients);
        }
        if (this.includeDefaultRecipients) {
            combinedPhones.push(...DEFAULT_RECIPIENT_PHONES);
        }

        this.memberDirectoryByPhone = nextDirectory;
        this.recipients = getConfiguredRecipientPhones(combinedPhones);
        this.lastMemberSyncAt = now;
        return this.recipients;
    }

    start() {
        if (this.timerId) return;
        this.tick();
        const scheduleNextTick = () => {
            this.timerId = setTimeout(async () => {
                await this.tick();
                if (this.timerId !== null) {
                    scheduleNextTick();
                }
            }, this.coordinator.getAdaptiveIntervalMs());
        };
        scheduleNextTick();
    }

    stop() {
        if (this.timerId !== null) {
            clearTimeout(this.timerId);
            this.timerId = null;
        }
        while (this.unsubscribers.length > 0) {
            const unsub = this.unsubscribers.pop();
            try {
                if (typeof unsub === 'function') unsub();
            } catch (_) {}
        }
        while (this.syncChannels.length > 0) {
            const item = this.syncChannels.pop();
            try {
                item.ch.removeEventListener('message', item.handler);
                item.ch.close();
            } catch (_) {}
        }
    }

    async fetchCandidateSchedules() {
        const mergedMap = new Map();

        if (this.getSchedulesProvider) {
            try {
                const provided = await this.getSchedulesProvider();
                if (Array.isArray(provided)) {
                    for (const row of provided) {
                        if (row?.id) mergedMap.set(String(row.id), row);
                    }
                }
            } catch (_) {}
        }

        const activeContext = readJsonStorageSafe(SHARED_ACTIVE_TOPIC_KEY, null);
        if (activeContext?.schedule?.id && !mergedMap.has(String(activeContext.schedule.id))) {
            mergedMap.set(String(activeContext.schedule.id), activeContext.schedule);
        }

        const cachedSchedules = readJsonStorageSafe(SHARED_SCHEDULES_CACHE_KEY, []);
        if (Array.isArray(cachedSchedules)) {
            for (const row of cachedSchedules) {
                if (row?.id && !mergedMap.has(String(row.id))) {
                    mergedMap.set(String(row.id), row);
                }
            }
        }

        if (supabase) {
            try {
                const { data, error } = await supabase
                    .from('voting_schedules')
                    .select('id, title, start_time, end_time, reward_amount, document_url')
                    .order('start_time', { ascending: true });

                if (!error && Array.isArray(data)) {
                    for (const row of data) {
                        if (row?.id) mergedMap.set(String(row.id), row);
                    }
                }
            } catch (_) {}
        }

        return Array.from(mergedMap.values()).sort(
            (a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime()
        );
    }

    async loadExistingDispatchLogs(scheduleIds) {
        if (!supabase || !Array.isArray(scheduleIds) || scheduleIds.length === 0) return;
        try {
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
        } catch (_) {}
    }

    async upsertReminderLog({
        scheduleId,
        minutesBefore,
        recipientPhone,
        messageBody,
        status,
        errorMessage = null,
        providerMessageId = null
    }) {
        if (!supabase) return;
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

    async sendViaGateway({ recipientPhone, messageBody, scheduleId = null, minutesBefore = null }) {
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
                    message: messageBody,
                    schedule_id: scheduleId,
                    reminder_minutes: minutesBefore
                })
            });
            if (!response.ok) {
                throw new Error(`WA gateway HTTP ${response.status}`);
            }
            const json = await response.json().catch(() => ({}));
            return json?.messageId || json?.id || `wa-${Date.now()}`;
        }

        if (!supabase) {
            throw new Error('Supabase client unavailable');
        }

        const { data, error } = await supabase.functions.invoke('send-voting-wa-reminder', {
            body: {
                sender_phone: this.senderPhone,
                recipient_phone: recipientPhone,
                message_body: messageBody,
                schedule_id: scheduleId,
                reminder_minutes: minutesBefore
            }
        });
        if (error) {
            throw new Error(error.message || 'Edge function dispatch failed');
        }
        return data?.message_id || data?.id || `edge-${Date.now()}`;
    }

    findDueOffsetsForSchedule(schedule, nowMs = Date.now(), bypassWindow = false) {
        const status = typeof getScheduleStatus === 'function'
            ? getScheduleStatus(schedule?.start_time, schedule?.end_time)
            : 'UPCOMING';
        if (!bypassWindow && status === 'ENDED') return [];

        const startMs = new Date(schedule?.start_time).getTime();
        if (!Number.isFinite(startMs)) return [];

        if (bypassWindow) {
            return [...REMINDER_OFFSETS_MINUTES];
        }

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

    async dispatchSingleCandidate(item, forceResend = false) {
        if (!forceResend && !this.coordinator.acquireLock(item.key)) return { ok: false, error: null };
        if (forceResend) {
            this.coordinator.clearCompleted(item.key);
            this.sentCache.delete(item.key);
            this.coordinator.acquireLock(item.key);
        }

        const memberInfo = this.memberDirectoryByPhone.get(item.recipientPhone) || null;
        const messageBody = buildVotingReminderMessage({
            minutesBefore: item.minutesBefore,
            schedule: item.schedule,
            member: memberInfo
        });

        try {
            await this.upsertReminderLog({
                scheduleId: item.schedule.id,
                minutesBefore: item.minutesBefore,
                recipientPhone: item.recipientPhone,
                messageBody,
                status: 'PROCESSING'
            }).catch(() => {});

            const providerMessageId = await this.sendViaGateway({
                recipientPhone: item.recipientPhone,
                messageBody,
                scheduleId: item.schedule.id,
                minutesBefore: item.minutesBefore
            });

            await this.upsertReminderLog({
                scheduleId: item.schedule.id,
                minutesBefore: item.minutesBefore,
                recipientPhone: item.recipientPhone,
                messageBody,
                status: 'SENT',
                providerMessageId
            }).catch(() => {});

            this.sentCache.add(item.key);
            this.coordinator.markCompleted(item.key);
            this.coordinator.recordSuccess();
            return { ok: true, error: null };
        } catch (err) {
            this.coordinator.releaseLock(item.key);
            this.coordinator.recordFailure();
            const errMessage = err instanceof Error ? err.message : String(err);
            await this.upsertReminderLog({
                scheduleId: item.schedule.id,
                minutesBefore: item.minutesBefore,
                recipientPhone: item.recipientPhone,
                messageBody,
                status: 'FAILED',
                errorMessage: errMessage
            }).catch(() => {});
            return { ok: false, error: errMessage };
        }
    }

    /**
     * Allows immediate manual trigger or test verification for a specific schedule
     * without altering normal automated 15/10/5-minute window behavior.
     */
    async triggerImmediateReminderForSchedule(scheduleOrId, options = {}) {
        const bypassWindow = options.bypassWindow !== false;
        const forceResend = Boolean(options.forceResend);
        const offsets = Array.isArray(options.offsets) && options.offsets.length > 0
            ? options.offsets
            : [...REMINDER_OFFSETS_MINUTES];

        await this.syncActiveMemberRecipients(true);
        const schedules = await this.fetchCandidateSchedules();
        const targetSchedule = typeof scheduleOrId === 'object' && scheduleOrId?.id
            ? scheduleOrId
            : schedules.find((s) => String(s?.id) === String(scheduleOrId)) || schedules[0] || null;

        if (!targetSchedule?.id) {
            return { dispatchedCount: 0, error: 'Tidak ada jadwal voting yang tersedia.' };
        }
        if (!this.recipients.length) {
            return { dispatchedCount: 0, error: 'Tidak ada nomor WA penerima aktif.' };
        }

        const dueOffsets = bypassWindow
            ? offsets
            : this.findDueOffsetsForSchedule(targetSchedule, Date.now(), false);

        const candidates = [];
        for (const minutesBefore of dueOffsets) {
            for (const recipientPhone of this.recipients) {
                const key = this.coordinator.buildDispatchKey(targetSchedule.id, minutesBefore, recipientPhone);
                if (!forceResend && (this.sentCache.has(key) || this.coordinator.isCompleted(key))) continue;
                candidates.push({ schedule: targetSchedule, minutesBefore, recipientPhone, key });
            }
        }

        let dispatchedCount = 0;
        let lastError = null;
        for (let i = 0; i < candidates.length; i += MAX_CONCURRENT_DISPATCHES) {
            const batch = candidates.slice(i, i + MAX_CONCURRENT_DISPATCHES);
            const results = await Promise.all(batch.map((item) => this.dispatchSingleCandidate(item, forceResend)));
            for (const r of results) {
                if (r.ok) dispatchedCount += 1;
                else if (r.error) lastError = r.error;
            }
        }

        this.lastStatusSnapshot = {
            checkedAt: new Date().toISOString(),
            scheduleCount: schedules.length,
            recipientCount: this.recipients.length,
            dueCandidateCount: candidates.length,
            lastDispatchedCount: dispatchedCount,
            lastError
        };

        if (dispatchedCount > 0 && this.onDispatchComplete) {
            this.onDispatchComplete({
                dispatchedCount,
                recipientCount: this.recipients.length,
                scheduleId: targetSchedule.id,
                timestamp: new Date().toISOString()
            });
        } else if (lastError && this.onDispatchError) {
            this.onDispatchError(lastError);
        }

        return { dispatchedCount, candidateCount: candidates.length, error: lastError };
    }

    async tick() {
        if (this.isTickRunning) return;
        this.isTickRunning = true;

        try {
            const nowMs = Date.now();
            await this.syncActiveMemberRecipients(false);
            const schedules = await this.fetchCandidateSchedules();

            let lastError = null;
            if (!schedules.length || !this.recipients.length) {
                this.lastStatusSnapshot = {
                    checkedAt: new Date(nowMs).toISOString(),
                    scheduleCount: schedules.length,
                    recipientCount: this.recipients.length,
                    dueCandidateCount: 0,
                    lastDispatchedCount: 0,
                    lastError: !schedules.length ? 'Belum ada jadwal voting' : 'Belum ada nomor WA penerima'
                };
                return;
            }

            const scheduleIds = schedules.map((s) => s?.id).filter(Boolean);
            await this.loadExistingDispatchLogs(scheduleIds);

            const candidates = [];
            for (const schedule of schedules) {
                if (!schedule?.id || !schedule?.start_time) continue;
                const dueOffsets = this.findDueOffsetsForSchedule(schedule, nowMs, false);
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

            for (let i = 0; i < ranked.length; i += MAX_CONCURRENT_DISPATCHES) {
                const batch = ranked.slice(i, i + MAX_CONCURRENT_DISPATCHES);
                const results = await Promise.all(batch.map((item) => this.dispatchSingleCandidate(item, false)));
                for (const r of results) {
                    if (r.ok) dispatchedCount += 1;
                    else if (r.error) lastError = r.error;
                }
            }

            this.lastStatusSnapshot = {
                checkedAt: new Date(nowMs).toISOString(),
                scheduleCount: schedules.length,
                recipientCount: this.recipients.length,
                dueCandidateCount: candidates.length,
                lastDispatchedCount: dispatchedCount,
                lastError
            };

            if (dispatchedCount > 0 && this.onDispatchComplete) {
                this.onDispatchComplete({
                    dispatchedCount,
                    recipientCount: this.recipients.length,
                    timestamp: new Date().toISOString()
                });
            } else if (lastError && this.onDispatchError) {
                this.onDispatchError(lastError);
            }
        } finally {
            this.isTickRunning = false;
        }
    }
}

let sharedSchedulerInstance = null;

export function getSharedVotingReminderScheduler(options = {}) {
    if (!sharedSchedulerInstance) {
        sharedSchedulerInstance = new WhatsAppVotingReminderScheduler(options);
    } else if (options && typeof options === 'object') {
        if (typeof options.getSchedules === 'function') {
            sharedSchedulerInstance.getSchedulesProvider = options.getSchedules;
        }
        if (typeof options.getMembers === 'function') {
            sharedSchedulerInstance.getMembersProvider = options.getMembers;
        }
        if (Array.isArray(options.recipients)) {
            sharedSchedulerInstance.setRecipients(options.recipients);
        }
    }
    return sharedSchedulerInstance;
}

export const DEFAULT_WA_SENDER = DEFAULT_SENDER_PHONE;
export const DEFAULT_WA_RECIPIENTS = DEFAULT_RECIPIENT_PHONES;
