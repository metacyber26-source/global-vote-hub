// api/pi/payments.js
import { createClient } from '@supabase/supabase-js';

const PI_API_BASE = 'https://api.minepi.com/v2';

function getSupabaseAdmin() {
    const supabaseUrl = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
    const supabaseKey = String(
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        process.env.SUPABASE_ANON_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
        ''
    ).trim();

    if (!supabaseUrl || !supabaseKey) return null;
    return createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false } });
}

async function callPiPlatform(path, method = 'GET', body = null) {
    const apiKey = String(process.env.PI_API_KEY || '').trim();
    if (!apiKey) {
        return { ok: false, status: 500, reason: 'PI_API_KEY belum terpasang di server.' };
    }

    const options = {
        method,
        headers: {
            Authorization: `Key ${apiKey}`,
            'Content-Type': 'application/json'
        }
    };

    if (body && method !== 'GET') {
        options.body = JSON.stringify(body);
    }

    const response = await fetch(`${PI_API_BASE}${path}`, options);
    const data = await response.json().catch(() => ({}));

    if (response.ok) {
        return { ok: true, status: response.status, data };
    }

    return {
        ok: false,
        status: response.status,
        data,
        reason: data?.message || data?.error || `Pi Platform HTTP ${response.status}`
    };
}

export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'Method not allowed' });

    try {
        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const action = String(body.action || '').trim();
        const paymentId = String(body.paymentId || '').trim();
        const txid = String(body.txid || '').trim();
        const metadata = body.metadata && typeof body.metadata === 'object' ? body.metadata : {};

        if (!paymentId) {
            return res.status(400).json({ ok: false, reason: 'paymentId wajib disertakan.' });
        }

        const supabaseAdmin = getSupabaseAdmin();

        if (action === 'approve') {
            const approveRes = await callPiPlatform(`/payments/${encodeURIComponent(paymentId)}/approve`, 'POST', {});
            // Treat 400 already-approved as idempotent success
            if (!approveRes.ok && approveRes.status !== 400) {
                return res.status(502).json({ ok: false, reason: approveRes.reason });
            }

            if (supabaseAdmin) {
                await supabaseAdmin.from('pi_payment_logs').upsert({
                    payment_id: paymentId,
                    status: 'APPROVED',
                    amount: Number(body.amount || 0),
                    metadata,
                    updated_at: new Date().toISOString()
                }, { onConflict: 'payment_id' }).catch(() => {});
            }

            return res.status(200).json({ ok: true, paymentId, status: 'APPROVED' });
        }

        if (action === 'complete') {
            if (!txid) {
                return res.status(400).json({ ok: false, reason: 'txid wajib disertakan untuk penyelesaian pembayaran.' });
            }

            const completeRes = await callPiPlatform(`/payments/${encodeURIComponent(paymentId)}/complete`, 'POST', { txid });
            if (!completeRes.ok && completeRes.status !== 400) {
                return res.status(502).json({ ok: false, reason: completeRes.reason });
            }

            if (supabaseAdmin) {
                await supabaseAdmin.from('pi_payment_logs').upsert({
                    payment_id: paymentId,
                    txid,
                    status: 'COMPLETED',
                    amount: Number(body.amount || 0),
                    metadata,
                    updated_at: new Date().toISOString()
                }, { onConflict: 'payment_id' }).catch(() => {});

                if (metadata.voteId) {
                    await supabaseAdmin
                        .from('votes')
                        .update({ is_rewarded: true, tx_hash: txid })
                        .eq('id', metadata.voteId)
                        .catch(() => {});
                }
            }

            return res.status(200).json({ ok: true, paymentId, txid, status: 'COMPLETED' });
        }

        if (action === 'recover_or_complete') {
            const inspectRes = await callPiPlatform(`/payments/${encodeURIComponent(paymentId)}`, 'GET');
            if (!inspectRes.ok) {
                return res.status(502).json({ ok: false, reason: inspectRes.reason });
            }

            const remotePayment = inspectRes.data || {};
            const remoteStatus = remotePayment.status || {};
            const resolvedTxid = txid || remotePayment.transaction?.txid || '';

            if (!remoteStatus.developer_approved) {
                await callPiPlatform(`/payments/${encodeURIComponent(paymentId)}/approve`, 'POST', {});
            }

            if (resolvedTxid && !remoteStatus.developer_completed) {
                await callPiPlatform(`/payments/${encodeURIComponent(paymentId)}/complete`, 'POST', {
                    txid: resolvedTxid
                });
            }

            if (supabaseAdmin && resolvedTxid) {
                await supabaseAdmin.from('pi_payment_logs').upsert({
                    payment_id: paymentId,
                    txid: resolvedTxid,
                    status: 'COMPLETED',
                    metadata: remotePayment.metadata || metadata,
                    updated_at: new Date().toISOString()
                }, { onConflict: 'payment_id' }).catch(() => {});
            }

            return res.status(200).json({
                ok: true,
                paymentId,
                txid: resolvedTxid,
                status: resolvedTxid ? 'COMPLETED' : 'APPROVED'
            });
        }

        return res.status(400).json({ ok: false, reason: 'Action tidak dikenali.' });
    } catch (err) {
        return res.status(500).json({ ok: false, reason: err?.message || 'Internal server error' });
    }
}
