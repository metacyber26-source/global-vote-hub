/**
 * Schedule, Voting Session Report, Cumulative Performance & Bonus,
 * Participation, and Berita Acara Synchronization Module.
 */

const STORAGE_KEYS = {
  SCHEDULES: 'gvh_schedules_snapshot_v1',
  MEMBERS: 'gvh_members_snapshot_v1',
  PARTICIPATIONS: 'gvh_participations_snapshot_v1',
  VOTES: 'gvh_votes_snapshot_v1',
  BERITA_ACARA: 'gvh_berita_acara_snapshot_v1',
  PERFORMANCE_HISTORY: 'gvh_performance_history_v1',
  ACTIVE_CHAPTER: 'gvh_selected_community_chapter_v1',
  ACTIVE_SESSION: 'gvh_active_voting_session_v1',
  PENDING_MUTATIONS: 'gvh_pending_schedule_mutations_v1'
};

const DEFAULT_CHAPTER = 'ICP2E JAKARTA';
const DEFAULT_TIMEOUT_MS = 6500;
const DEFAULT_HISTORY_WEIGHT = 0.35; // Influence of prior performance & execution
const syncListeners = new Set();

let supabaseClient = null;
let isSupabaseReady = false;
let isSyncRunning = false;
let hasQueuedSync = false;
let consecutiveErrors = 0;
let realtimeUnsubscribers = [];
let globalListenersAttached = false;

export function normalizeChapter(rawChapter, fallback = DEFAULT_CHAPTER) {
  const cleaned = String(rawChapter || '').trim().toUpperCase();
  if (!cleaned || cleaned === 'INDONESIA') {
    return String(fallback || DEFAULT_CHAPTER).trim().toUpperCase() || DEFAULT_CHAPTER;
  }
  return cleaned;
}

export function getActiveChapter() {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.ACTIVE_CHAPTER);
    return normalizeChapter(saved, DEFAULT_CHAPTER);
  } catch {
    return DEFAULT_CHAPTER;
  }
}

export function setActiveChapter(chapterValue) {
  const normalized = normalizeChapter(chapterValue, DEFAULT_CHAPTER);
  try {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_CHAPTER, normalized);
  } catch (_) {}
  notifySyncListeners({ reason: 'chapter_updated', chapter: normalized });
  return normalized;
}

export function getActiveSessionId() {
  try {
    return String(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION) || '').trim();
  } catch {
    return '';
  }
}

export function setActiveSessionId(sessionId) {
  const cleanId = String(sessionId || '').trim();
  try {
    localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, cleanId);
  } catch (_) {}
  notifySyncListeners({ reason: 'session_selected', sessionId: cleanId });
  return cleanId;
}

function readJsonArray(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeJsonArray(key, rows) {
  try {
    localStorage.setItem(key, JSON.stringify(Array.isArray(rows) ? rows : []));
  } catch (_) {}
}

function withTimeout(promise, ms = DEFAULT_TIMEOUT_MS + Math.min(consecutiveErrors * 1500, 4500)) {
  let timerId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => reject(new Error('Sync timeout exceeded')), ms);
  });
  return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
    if (timerId !== null) clearTimeout(timerId);
  });
}

function mergeByKey(remoteRows, localRows, keyResolver) {
  const map = new Map();
  (Array.isArray(remoteRows) ? remoteRows : []).forEach((row) => {
    const k = keyResolver(row);
    if (k) map.set(k, row);
  });
  (Array.isArray(localRows) ? localRows : []).forEach((row) => {
    const k = keyResolver(row);
    if (k && !map.has(k)) map.set(k, row);
  });
  return Array.from(map.values());
}

function enqueueMutation(table, action, payload) {
  try {
    const queue = readJsonArray(STORAGE_KEYS.PENDING_MUTATIONS);
    queue.push({
      id: `${table}_${action}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      table,
      action,
      payload,
      queued_at: new Date().toISOString()
    });
    writeJsonArray(STORAGE_KEYS.PENDING_MUTATIONS, queue);
  } catch (_) {}
}

export function normalizeSchedule(raw = {}) {
  const chapter = normalizeChapter(raw.chapter, getActiveChapter());
  const id = String(raw.id || raw.schedule_id || raw.session_id || `sched_${Date.now()}`).trim();
  const statusRaw = String(raw.status || 'SCHEDULED').trim().toUpperCase();
  const status = ['DRAFT', 'SCHEDULED', 'OPEN', 'CLOSED'].includes(statusRaw) ? statusRaw : 'SCHEDULED';

  return {
    id,
    session_id: id,
    title: String(raw.title || 'Agenda & Sesi Voting').trim(),
    chapter,
    status,
    starts_at: raw.starts_at || new Date().toISOString(),
    ends_at: raw.ends_at || null,
    material_url: raw.material_url ? String(raw.material_url).trim() : '',
    bonus_pool: Number.isFinite(Number(raw.bonus_pool)) ? Number(raw.bonus_pool) : 0,
    updated_at: raw.updated_at || new Date().toISOString()
  };
}

export function normalizeParticipation(raw = {}) {
  const sessionId = String(raw.session_id || raw.schedule_id || '').trim();
  const memberCode = String(raw.member_code || '').trim().toUpperCase();
  const username = String(raw.username || raw.pi_username || '').replace(/^@+/, '').trim().toLowerCase();
  const chapter = normalizeChapter(raw.chapter, getActiveChapter());
  const paymentStatusRaw = String(raw.payment_status || 'PENDING').trim().toUpperCase();
  const paymentStatus = ['PENDING', 'COMPLETED', 'EXPIRED', 'FAILED'].includes(paymentStatusRaw)
    ? paymentStatusRaw
    : 'PENDING';

  return {
    id: String(raw.id || `part_${sessionId}_${memberCode || username || Date.now()}`).trim(),
    session_id: sessionId,
    schedule_id: sessionId,
    member_code: memberCode,
    username,
    full_name: String(raw.full_name || '').trim(),
    chapter,
    attended: Boolean(raw.attended ?? (paymentStatus === 'COMPLETED')),
    payment_status: paymentStatus,
    pi_payment_id: raw.pi_payment_id ? String(raw.pi_payment_id).trim() : null,
    pi_txid: raw.pi_txid ? String(raw.pi_txid).trim() : null,
    amount_pi: Number.isFinite(Number(raw.amount_pi)) ? Number(raw.amount_pi) : 0,
    verified_at: raw.verified_at || new Date().toISOString()
  };
}

export function normalizeVote(raw = {}) {
  const sessionId = String(raw.session_id || raw.schedule_id || '').trim();
  const memberCode = String(raw.member_code || '').trim().toUpperCase();
  const username = String(raw.username || '').replace(/^@+/, '').trim().toLowerCase();
  const chapter = normalizeChapter(raw.chapter, getActiveChapter());
  const weight = Number.isFinite(Number(raw.vote_weight)) && Number(raw.vote_weight) > 0
    ? Number(raw.vote_weight)
    : 0.5;

  return {
    id: String(raw.id || `vote_${sessionId}_${memberCode || username || Date.now()}`).trim(),
    session_id: sessionId,
    schedule_id: sessionId,
    member_code: memberCode,
    username,
    chapter,
    governance_role: raw.governance_role === 'GROUP_LEADER' ? 'GROUP_LEADER' : 'MEMBER',
    vote_weight: weight,
    choice_id: String(raw.choice_id || '').trim(),
    choice_label: String(raw.choice_label || raw.choice_id || '').trim(),
    voted_at: raw.voted_at || new Date().toISOString()
  };
}

function getOrderedSessions(chapterFilter = '') {
  const schedules = readJsonArray(STORAGE_KEYS.SCHEDULES).map(normalizeSchedule);
  const filtered = chapterFilter
    ? schedules.filter((s) => normalizeChapter(s.chapter) === normalizeChapter(chapterFilter))
    : schedules;

  return filtered.sort((a, b) => {
    const ta = new Date(a.starts_at || a.updated_at || 0).getTime() || 0;
    const tb = new Date(b.starts_at || b.updated_at || 0).getTime() || 0;
    return ta - tb;
  });
}

function computeRawSessionScore(sessionId, options = {}) {
  const sid = String(sessionId || '').trim();
  const members = readJsonArray(STORAGE_KEYS.MEMBERS);
  const schedules = readJsonArray(STORAGE_KEYS.SCHEDULES).map(normalizeSchedule);
  const session = schedules.find((s) => String(s.id) === sid) || null;
  const targetChapter = normalizeChapter(options.chapter || session?.chapter, getActiveChapter());

  const chapterMembers = members.filter(
    (m) => m.status === 'ACTIVE' && (!options.strictChapter || normalizeChapter(m.chapter, targetChapter) === targetChapter)
  );
  const eligibleCount = Number.isFinite(Number(options.eligibleCount)) && Number(options.eligibleCount) > 0
    ? Number(options.eligibleCount)
    : Math.max(chapterMembers.length, 1);

  const participations = readJsonArray(STORAGE_KEYS.PARTICIPATIONS)
    .map(normalizeParticipation)
    .filter(
      (p) => String(p.session_id) === sid &&
        (!options.strictChapter || normalizeChapter(p.chapter, targetChapter) === targetChapter)
    );

  const votes = readJsonArray(STORAGE_KEYS.VOTES)
    .map(normalizeVote)
    .filter(
      (v) => String(v.session_id) === sid &&
        (!options.strictChapter || normalizeChapter(v.chapter, targetChapter) === targetChapter)
    );

  const activeParticipants = new Set(
    participations
      .filter((p) => p.attended || p.payment_status === 'COMPLETED')
      .map((p) => p.member_code || p.username || p.id)
  );

  const uniqueVoters = new Set(votes.map((v) => v.member_code || v.username || v.id));
  const completedPayments = participations.filter((p) => p.payment_status === 'COMPLETED').length;
  const totalWeightedScore = votes.reduce((acc, v) => acc + (Number(v.vote_weight) || 0), 0);

  const participationRatePct = Math.min(
    100,
    Number(((activeParticipants.size / eligibleCount) * 100).toFixed(1))
  );
  const voteTurnoutPct = Math.min(
    100,
    Number(((uniqueVoters.size / eligibleCount) * 100).toFixed(1))
  );
  const settlementRatePct = activeParticipants.size > 0
    ? Math.min(100, Number(((completedPayments / activeParticipants.size) * 100).toFixed(1)))
    : voteTurnoutPct;

  // Session score (0-100) from participation, voting turnout, and settlement consistency
  const sessionScore = Number(
    (participationRatePct * 0.35 + voteTurnoutPct * 0.45 + settlementRatePct * 0.2).toFixed(2)
  );

  return {
    session_id: sid,
    session_title: session?.title || 'Agenda & Sesi Voting',
    chapter: targetChapter,
    session_status: session?.status || 'SCHEDULED',
    bonus_pool: Number(session?.bonus_pool || 0),
    eligible_count: eligibleCount,
    total_participants: activeParticipants.size,
    participation_rate_pct: participationRatePct,
    total_voters: uniqueVoters.size,
    vote_turnout_pct: voteTurnoutPct,
    completed_payments: completedPayments,
    settlement_rate_pct: settlementRatePct,
    total_weighted_score: Number(totalWeightedScore.toFixed(2)),
    session_score: sessionScore,
    participations,
    votes
  };
}

/**
 * Computes latest performance score influenced by prior performance & execution history.
 */
export function computeCumulativePerformance(sessionId, options = {}) {
  const sid = String(sessionId || getActiveSessionId() || '').trim();
  const historyWeight = Number.isFinite(Number(options.historyWeight))
    ? Math.min(0.9, Math.max(0.05, Number(options.historyWeight)))
    : DEFAULT_HISTORY_WEIGHT;

  const currentMetrics = computeRawSessionScore(sid, options);
  const orderedSessions = getOrderedSessions(options.strictChapter ? currentMetrics.chapter : '');

  const currentIdx = orderedSessions.findIndex((s) => String(s.id) === sid);
  const priorSessions = currentIdx > 0
    ? orderedSessions.slice(0, currentIdx)
    : orderedSessions.filter((s) => String(s.id) !== sid);

  let previousPerformanceScore = Number.isFinite(Number(options.initialPerformanceScore))
    ? Number(options.initialPerformanceScore)
    : currentMetrics.session_score;

  const priorHistoryTrail = [];

  if (priorSessions.length > 0) {
    let runningScore = Number.isFinite(Number(options.initialPerformanceScore))
      ? Number(options.initialPerformanceScore)
      : computeRawSessionScore(priorSessions[0].id, { ...options, strictChapter: false }).session_score;

    for (let i = 0; i < priorSessions.length; i += 1) {
      const prevSession = priorSessions[i];
      const prevRaw = computeRawSessionScore(prevSession.id, { ...options, strictChapter: false });
      if (i === 0 && !Number.isFinite(Number(options.initialPerformanceScore))) {
        runningScore = prevRaw.session_score;
      } else {
        runningScore = Number(
          ((1 - historyWeight) * prevRaw.session_score + historyWeight * runningScore).toFixed(2)
        );
      }
      priorHistoryTrail.push({
        session_id: prevSession.id,
        title: prevSession.title,
        chapter: prevSession.chapter,
        session_score: prevRaw.session_score,
        cumulative_score: runningScore
      });
    }
    previousPerformanceScore = runningScore;
  }

  const latestPerformanceScore = Number(
    ((1 - historyWeight) * currentMetrics.session_score + historyWeight * previousPerformanceScore).toFixed(2)
  );
  const deltaFromPrevious = Number((latestPerformanceScore - previousPerformanceScore).toFixed(2));
  const bonusMultiplier = Number(Math.max(0.5, Math.min(2.0, latestPerformanceScore / 75)).toFixed(2));
  const estimatedBonusPool = Number((currentMetrics.bonus_pool * bonusMultiplier).toFixed(2));

  const performanceRecord = {
    session_id: sid,
    schedule_id: sid,
    session_title: currentMetrics.session_title,
    chapter: currentMetrics.chapter,
    session_status: currentMetrics.session_status,
    history_weight: historyWeight,
    current_weight: Number((1 - historyWeight).toFixed(2)),
    previous_performance_score: previousPerformanceScore,
    current_session_score: currentMetrics.session_score,
    latest_performance_score: latestPerformanceScore,
    delta_from_previous: deltaFromPrevious,
    bonus_multiplier: bonusMultiplier,
    estimated_bonus_pool: estimatedBonusPool,
    eligible_count: currentMetrics.eligible_count,
    total_participants: currentMetrics.total_participants,
    participation_rate_pct: currentMetrics.participation_rate_pct,
    total_voters: currentMetrics.total_voters,
    vote_turnout_pct: currentMetrics.vote_turnout_pct,
    completed_payments: currentMetrics.completed_payments,
    total_weighted_score: currentMetrics.total_weighted_score,
    prior_history_trail: priorHistoryTrail,
    computed_at: new Date().toISOString()
  };

  const existingHistory = readJsonArray(STORAGE_KEYS.PERFORMANCE_HISTORY);
  const nextHistory = [
    performanceRecord,
    ...existingHistory.filter((item) => String(item.session_id) !== sid)
  ];
  writeJsonArray(STORAGE_KEYS.PERFORMANCE_HISTORY, nextHistory);

  return performanceRecord;
}

/**
 * Generates detailed per-session voting report for:
 * index.html, Daftar Anggota, Partisipasi & Reward, Berita Acara, and Kesimpulan.
 */
export function getSessionDetailedReport(sessionId, options = {}) {
  const sid = String(sessionId || getActiveSessionId() || '').trim();
  const schedules = readJsonArray(STORAGE_KEYS.SCHEDULES).map(normalizeSchedule);
  const session = schedules.find((s) => String(s.id) === sid) || {
    id: sid || 'default_session',
    session_id: sid || 'default_session',
    title: 'Sesi Voting Komunitas',
    chapter: getActiveChapter(),
    status: 'SCHEDULED',
    starts_at: null,
    ends_at: null
  };

  const chapter = normalizeChapter(options.chapter || session.chapter, getActiveChapter());
  const members = readJsonArray(STORAGE_KEYS.MEMBERS);
  const participations = readJsonArray(STORAGE_KEYS.PARTICIPATIONS)
    .map(normalizeParticipation)
    .filter((p) => String(p.session_id) === sid);
  const votes = readJsonArray(STORAGE_KEYS.VOTES)
    .map(normalizeVote)
    .filter((v) => String(v.session_id) === sid);
  const beritaAcara = readJsonArray(STORAGE_KEYS.BERITA_ACARA).find(
    (b) => String(b.schedule_id || b.session_id) === sid
  ) || null;

  const perf = computeCumulativePerformance(sid, { ...options, chapter });

  const tallyMap = new Map();
  votes.forEach((v) => {
    const key = v.choice_id || 'UNSPECIFIED';
    const existing = tallyMap.get(key) || {
      choice_id: key,
      choice_label: v.choice_label || key,
      vote_count: 0,
      weighted_score: 0
    };
    existing.vote_count += 1;
    existing.weighted_score = Number((existing.weighted_score + (Number(v.vote_weight) || 0)).toFixed(2));
    tallyMap.set(key, existing);
  });

  const voteBreakdown = Array.from(tallyMap.values()).sort((a, b) => b.weighted_score - a.weighted_score);
  const leadingOption = voteBreakdown[0] || null;

  const participantMap = new Map();
  participations.forEach((p) => {
    const key = p.member_code || p.username || p.id;
    participantMap.set(key, p);
  });

  const memberSessionRows = members.map((m) => {
    const code = String(m.member_code || '').trim().toUpperCase();
    const uname = String(m.username || m.pi_username || '').replace(/^@+/, '').trim().toLowerCase();
    const partRow = participantMap.get(code) || participantMap.get(uname) || null;
    const voteRow = votes.find(
      (v) => (code && String(v.member_code).toUpperCase() === code) ||
        (uname && String(v.username).toLowerCase() === uname)
    ) || null;

    return {
      member_code: code || '-',
      username: uname || '-',
      full_name: m.full_name || '-',
      chapter: normalizeChapter(m.chapter, chapter),
      status: m.status || 'ACTIVE',
      governance_role: m.governance_role || 'MEMBER',
      attended: Boolean(partRow?.attended || partRow?.payment_status === 'COMPLETED'),
      payment_status: partRow?.payment_status || 'PENDING',
      amount_pi: Number(partRow?.amount_pi || 0),
      voted: Boolean(voteRow),
      choice_label: voteRow?.choice_label || voteRow?.choice_id || '-',
      vote_weight: voteRow ? Number(voteRow.vote_weight || 0) : 0,
      voted_at: voteRow?.voted_at || null
    };
  });

  return {
    session_id: sid,
    session,
    chapter,
    summary: {
      total_members_registered: members.length,
      total_participants: perf.total_participants,
      participation_rate_pct: perf.participation_rate_pct,
      total_voters: perf.total_voters,
      vote_turnout_pct: perf.vote_turnout_pct,
      total_weighted_score: perf.total_weighted_score,
      completed_payments: perf.completed_payments,
      leading_choice: leadingOption
    },
    performance: perf,
    vote_breakdown: voteBreakdown,
    participations,
    votes,
    member_rows: memberSessionRows,
    berita_acara: beritaAcara,
    generated_at: new Date().toISOString()
  };
}

export function buildBeritaAcara(sessionId, meta = {}) {
  const sid = String(sessionId || getActiveSessionId() || '').trim();
  const report = getSessionDetailedReport(sid, meta);
  const existingList = readJsonArray(STORAGE_KEYS.BERITA_ACARA);
  const existing = existingList.find((b) => String(b.schedule_id || b.session_id) === sid);

  const record = {
    id: existing?.id || `ba_${sid}`,
    schedule_id: sid,
    session_id: sid,
    document_number: meta.document_number || existing?.document_number || `BA/GVH/${sid.slice(-6).toUpperCase()}`,
    title: meta.title || existing?.title || `Berita Acara - ${report.session.title}`,
    chapter: report.chapter,
    session_window: {
      starts_at: report.session.starts_at || null,
      ends_at: report.session.ends_at || null
    },
    attendance_summary: {
      total_members: report.summary.total_members_registered,
      present_count: report.summary.total_participants,
      participation_rate_pct: report.summary.participation_rate_pct
    },
    voting_summary: {
      total_voters: report.summary.total_voters,
      vote_turnout_pct: report.summary.vote_turnout_pct,
      total_weighted_score: report.summary.total_weighted_score,
      leading_choice: report.summary.leading_choice,
      results: report.vote_breakdown
    },
    performance_snapshot: {
      previous_performance_score: report.performance.previous_performance_score,
      current_session_score: report.performance.current_session_score,
      latest_performance_score: report.performance.latest_performance_score,
      estimated_bonus_pool: report.performance.estimated_bonus_pool
    },
    status: meta.status === 'FINALIZED' ? 'FINALIZED' : (existing?.status || 'DRAFT'),
    approved_by: meta.approved_by || existing?.approved_by || null,
    approved_at: meta.status === 'FINALIZED' ? new Date().toISOString() : (existing?.approved_at || null),
    updated_at: new Date().toISOString()
  };

  const nextList = [record, ...existingList.filter((b) => String(b.schedule_id || b.session_id) !== sid)];
  writeJsonArray(STORAGE_KEYS.BERITA_ACARA, nextList);
  enqueueMutation('berita_acara', 'upsert', record);
  notifySyncListeners({ reason: 'berita_acara_updated', sessionId: sid, chapter: record.chapter });
  return record;
}

export async function upsertSchedule(rawSchedule) {
  const item = normalizeSchedule(rawSchedule);
  setActiveChapter(item.chapter);
  if (item.status === 'OPEN' || !getActiveSessionId()) {
    setActiveSessionId(item.id);
  }
  const current = readJsonArray(STORAGE_KEYS.SCHEDULES).map(normalizeSchedule);
  const next = [item, ...current.filter((s) => String(s.id) !== item.id)];
  writeJsonArray(STORAGE_KEYS.SCHEDULES, next);

  if (isSupabaseReady && supabaseClient && navigator.onLine !== false) {
    try {
      await withTimeout(supabaseClient.from('schedules').upsert(item, { onConflict: 'id' }));
    } catch {
      enqueueMutation('schedules', 'upsert', item);
    }
  } else {
    enqueueMutation('schedules', 'upsert', item);
  }

  notifySyncListeners({ reason: 'schedule_upserted', sessionId: item.id, chapter: item.chapter });
  return item;
}

export async function recordParticipation(rawParticipation) {
  const item = normalizeParticipation(rawParticipation);
  const current = readJsonArray(STORAGE_KEYS.PARTICIPATIONS).map(normalizeParticipation);
  const next = [item, ...current.filter((p) => String(p.id) !== item.id)];
  writeJsonArray(STORAGE_KEYS.PARTICIPATIONS, next);

  if (item.session_id) {
    computeCumulativePerformance(item.session_id, { chapter: item.chapter });
  }

  if (isSupabaseReady && supabaseClient && navigator.onLine !== false) {
    try {
      await withTimeout(supabaseClient.from('participations').upsert(item, { onConflict: 'id' }));
    } catch {
      enqueueMutation('participations', 'upsert', item);
    }
  } else {
    enqueueMutation('participations', 'upsert', item);
  }

  notifySyncListeners({ reason: 'participation_recorded', sessionId: item.session_id, chapter: item.chapter });
  return item;
}

export async function recordVote(rawVote) {
  const item = normalizeVote(rawVote);
  const current = readJsonArray(STORAGE_KEYS.VOTES).map(normalizeVote);
  const deduped = current.filter(
    (v) => !(String(v.session_id) === item.session_id &&
      ((item.member_code && String(v.member_code).toUpperCase() === item.member_code) ||
       (item.username && String(v.username).toLowerCase() === item.username)))
  );
  const next = [item, ...deduped];
  writeJsonArray(STORAGE_KEYS.VOTES, next);

  if (item.session_id) {
    computeCumulativePerformance(item.session_id, { chapter: item.chapter });
  }

  if (isSupabaseReady && supabaseClient && navigator.onLine !== false) {
    try {
      await withTimeout(supabaseClient.from('votes').upsert(item, { onConflict: 'id' }));
    } catch {
      enqueueMutation('votes', 'upsert', item);
    }
  } else {
    enqueueMutation('votes', 'upsert', item);
  }

  notifySyncListeners({ reason: 'vote_recorded', sessionId: item.session_id, chapter: item.chapter });
  return item;
}

async function flushPendingMutations() {
  if (!isSupabaseReady || !supabaseClient || navigator.onLine === false) return;
  const queue = readJsonArray(STORAGE_KEYS.PENDING_MUTATIONS);
  if (!queue.length) return;

  const remaining = [];
  for (const entry of queue) {
    try {
      if (entry.action === 'delete') {
        await withTimeout(
          supabaseClient.from(entry.table).delete().eq('id', entry.payload.id),
          5000
        );
      } else {
        await withTimeout(
          supabaseClient.from(entry.table).upsert(entry.payload, { onConflict: 'id' }),
          5000
        );
      }
    } catch {
      remaining.push(entry);
    }
  }
  writeJsonArray(STORAGE_KEYS.PENDING_MUTATIONS, remaining);
}

export async function syncAllScheduleData(forceRefresh = false) {
  if (isSyncRunning && !forceRefresh) {
    hasQueuedSync = true;
    return {
      schedules: readJsonArray(STORAGE_KEYS.SCHEDULES),
      members: readJsonArray(STORAGE_KEYS.MEMBERS),
      participations: readJsonArray(STORAGE_KEYS.PARTICIPATIONS),
      votes: readJsonArray(STORAGE_KEYS.VOTES),
      beritaAcara: readJsonArray(STORAGE_KEYS.BERITA_ACARA)
    };
  }

  isSyncRunning = true;
  hasQueuedSync = false;

  try {
    if (isSupabaseReady && supabaseClient && navigator.onLine !== false) {
      await flushPendingMutations().catch(() => {});

      const [schedRes, memRes, partRes, voteRes, baRes] = await Promise.allSettled([
        withTimeout(supabaseClient.from('schedules').select('*')),
        withTimeout(supabaseClient.from('members').select('*')),
        withTimeout(supabaseClient.from('participations').select('*')),
        withTimeout(supabaseClient.from('votes').select('*')),
        withTimeout(supabaseClient.from('berita_acara').select('*'))
      ]);

      let anyFulfilled = false;

      if (schedRes.status === 'fulfilled' && !schedRes.value?.error && Array.isArray(schedRes.value?.data)) {
        anyFulfilled = true;
        const normalizedRemote = schedRes.value.data.map((r) => normalizeSchedule(r));
        const localRows = readJsonArray(STORAGE_KEYS.SCHEDULES).map(normalizeSchedule);
        writeJsonArray(STORAGE_KEYS.SCHEDULES, mergeByKey(normalizedRemote, localRows, (r) => String(r.id)));
      }

      if (memRes.status === 'fulfilled' && !memRes.value?.error && Array.isArray(memRes.value?.data)) {
        anyFulfilled = true;
        const localRows = readJsonArray(STORAGE_KEYS.MEMBERS);
        writeJsonArray(
          STORAGE_KEYS.MEMBERS,
          mergeByKey(memRes.value.data, localRows, (r) => String(r.member_code || r.username || r.id).toUpperCase())
        );
      }

      if (partRes.status === 'fulfilled' && !partRes.value?.error && Array.isArray(partRes.value?.data)) {
        anyFulfilled = true;
        const normalizedRemote = partRes.value.data.map((r) => normalizeParticipation(r));
        const localRows = readJsonArray(STORAGE_KEYS.PARTICIPATIONS).map(normalizeParticipation);
        writeJsonArray(STORAGE_KEYS.PARTICIPATIONS, mergeByKey(normalizedRemote, localRows, (r) => String(r.id)));
      }

      if (voteRes.status === 'fulfilled' && !voteRes.value?.error && Array.isArray(voteRes.value?.data)) {
        anyFulfilled = true;
        const normalizedRemote = voteRes.value.data.map((r) => normalizeVote(r));
        const localRows = readJsonArray(STORAGE_KEYS.VOTES).map(normalizeVote);
        writeJsonArray(STORAGE_KEYS.VOTES, mergeByKey(normalizedRemote, localRows, (r) => String(r.id)));
      }

      if (baRes.status === 'fulfilled' && !baRes.value?.error && Array.isArray(baRes.value?.data)) {
        anyFulfilled = true;
        const localRows = readJsonArray(STORAGE_KEYS.BERITA_ACARA);
        writeJsonArray(
          STORAGE_KEYS.BERITA_ACARA,
          mergeByKey(baRes.value.data, localRows, (r) => String(r.schedule_id || r.session_id || r.id))
        );
      }

      if (anyFulfilled) {
        consecutiveErrors = 0;
      } else {
        consecutiveErrors += 1;
      }
    }

    const activeSid = getActiveSessionId();
    if (activeSid) {
      computeCumulativePerformance(activeSid, { chapter: getActiveChapter() });
    }

    const snapshot = {
      schedules: readJsonArray(STORAGE_KEYS.SCHEDULES),
      members: readJsonArray(STORAGE_KEYS.MEMBERS),
      participations: readJsonArray(STORAGE_KEYS.PARTICIPATIONS),
      votes: readJsonArray(STORAGE_KEYS.VOTES),
      beritaAcara: readJsonArray(STORAGE_KEYS.BERITA_ACARA)
    };

    notifySyncListeners({ reason: forceRefresh ? 'manual_refresh' : 'background_sync', snapshot });
    return snapshot;
  } finally {
    isSyncRunning = false;
    if (hasQueuedSync) {
      hasQueuedSync = false;
      syncAllScheduleData(false);
    }
  }
}

function notifySyncListeners(eventDetail) {
  syncListeners.forEach((cb) => {
    try {
      cb(eventDetail);
    } catch (_) {}
  });
}

export function onScheduleSyncUpdate(callback) {
  if (typeof callback !== 'function') return () => {};
  syncListeners.add(callback);
  return () => syncListeners.delete(callback);
}

export function initScheduleSyncEngine(options = {}) {
  if (options.supabase && options.isSupabaseConfigured) {
    supabaseClient = options.supabase;
    isSupabaseReady = true;
  }

  if (!globalListenersAttached) {
    globalListenersAttached = true;

    const handleStorage = (event) => {
      if (!event?.key) return;
      if (event.key === STORAGE_KEYS.ACTIVE_CHAPTER && event.newValue) {
        notifySyncListeners({ reason: 'chapter_storage', chapter: normalizeChapter(event.newValue) });
        return;
      }
      if (event.key === STORAGE_KEYS.ACTIVE_SESSION) {
        notifySyncListeners({ reason: 'session_storage', sessionId: String(event.newValue || '') });
        return;
      }
      if (Object.values(STORAGE_KEYS).includes(event.key)) {
        notifySyncListeners({ reason: 'storage_update', key: event.key });
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncAllScheduleData(false);
      }
    };

    const handleFocus = () => {
      syncAllScheduleData(false);
    };

    const handleOnline = () => {
      syncAllScheduleData(true);
    };

    window.addEventListener('storage', handleStorage);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);

    if (typeof options.subscribeTableChanges === 'function') {
      const tables = ['schedules', 'members', 'participations', 'votes', 'berita_acara'];
      tables.forEach((tbl, idx) => {
        try {
          const unsub = options.subscribeTableChanges(`rt-sync-${tbl}-${idx}`, tbl, () => {
            syncAllScheduleData(false);
          });
          if (typeof unsub === 'function') realtimeUnsubscribers.push(unsub);
        } catch (_) {}
      });
    }

    window.addEventListener('pagehide', () => {
      window.removeEventListener('storage', handleStorage);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      realtimeUnsubscribers.forEach((fn) => {
        try { fn(); } catch (_) {}
      });
      realtimeUnsubscribers = [];
      globalListenersAttached = false;
    }, { once: true });
  }

  return syncAllScheduleData(false);
}
