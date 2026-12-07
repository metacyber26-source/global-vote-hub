// js/config.js
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

const SUPABASE_URL = 'https://nvjimdkswoxvlnlapibw.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable__vaGe8raiv10gzz-rjPAag_LOXx7WK4';

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Standar Bobot & Label 5 Tingkatan (1 = Tertinggi, 5 = Terendah)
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

// Helper: Cek status jadwal otomatis berdasarkan waktu saat ini
export function getScheduleStatus(startTime, endTime) {
    const now = new Date();
    const start = new Date(startTime);
    const end = new Date(endTime);

    if (now < start) return 'UPCOMING'; // Belum Mulai
    if (now >= start && now <= end) return 'ACTIVE'; // Sedang Berlangsung
    return 'ENDED'; // Selesai
}

// Helper: Ambil parameter schedule_id dari URL (jika dibuka langsung/mandiri)
export function getScheduleIdFromUrl() {
    const params = new URLSearchParams(window.location.search);
    return params.get('schedule_id');
}
