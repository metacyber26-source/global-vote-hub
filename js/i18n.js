// js/i18n.js
export const translations = {
    id: {
        // Navigasi & Umum
        nav_portal: "Portal Utama",
        nav_voting: "Bilik Suara",
        nav_schedule: "Jadwal Voting",
        nav_material: "Materi",
        nav_members: "Anggota",
        nav_participation: "Partisipasi & Reward",
        nav_minutes: "Berita Acara",
        nav_conclusion: "Kesimpulan",
        select_schedule: "-- Pilih Jadwal Voting (Mode Mandiri) --",
        status_upcoming: "BELUM MULAI",
        status_active: "BERLANGSUNG",
        status_ended: "SELESAI",

        // Pilihan Utama & 5 Tingkatan
        choice_agree: "SETUJU",
        choice_neutral: "NETRAL",
        choice_disagree: "TIDAK SETUJU",

        agree_lvl_1: "1. Sangat Setuju (Mutlak)",
        agree_lvl_2: "2. Setuju Kuat",
        agree_lvl_3: "3. Setuju",
        agree_lvl_4: "4. Cukup Setuju",
        agree_lvl_5: "5. Tidak Begitu Setuju (Setuju Bersyarat)",

        neutral_lvl_1: "1. Netral Absolut (Abstain Murni)",
        neutral_lvl_2: "2. Netral Cenderung Menunggu",
        neutral_lvl_3: "3. Netral Standar",
        neutral_lvl_4: "4. Netral Dengan Catatan",
        neutral_lvl_5: "5. Netral Pasif",

        disagree_lvl_1: "1. Sangat Tidak Setuju (Menolak Keras)",
        disagree_lvl_2: "2. Tidak Setuju Kuat",
        disagree_lvl_3: "3. Tidak Setuju",
        disagree_lvl_4: "4. Kurang Setuju",
        disagree_lvl_5: "5. Sedikit Tidak Setuju",

        // Validasi & Konfirmasi Voting
        btn_reset_draft: "Ulangi Pilihan",
        btn_confirm_final: "Konfirmasi & Kunci Suara",
        warn_irreversible: "Perhatian: Setelah dikonfirmasi, suara dikunci permanen dan tidak dapat diubah.",
        msg_already_voted: "Anda sudah memberikan suara sah pada jadwal ini."
    },
    en: {
        // Navigation & General
        nav_portal: "Main Portal",
        nav_voting: "Voting Booth",
        nav_schedule: "Schedules",
        nav_material: "Proposals",
        nav_members: "Members",
        nav_participation: "Participation & Payout",
        nav_minutes: "Official Minutes",
        nav_conclusion: "Conclusion",
        select_schedule: "-- Select Voting Schedule (Standalone Mode) --",
        status_upcoming: "UPCOMING",
        status_active: "LIVE / ACTIVE",
        status_ended: "ENDED",

        // Main Choices & 5 Levels
        choice_agree: "AGREE",
        choice_neutral: "NEUTRAL",
        choice_disagree: "DISAGREE",

        agree_lvl_1: "1. Strongly Agree (Absolute)",
        agree_lvl_2: "2. Firmly Agree",
        agree_lvl_3: "3. Agree",
        agree_lvl_4: "4. Moderately Agree",
        agree_lvl_5: "5. Slightly Agree (Conditional)",

        neutral_lvl_1: "1. Absolute Neutral (Pure Abstain)",
        neutral_lvl_2: "2. Neutral - Wait & See",
        neutral_lvl_3: "3. Standard Neutral",
        neutral_lvl_4: "4. Neutral with Notes",
        neutral_lvl_5: "5. Passive Neutral",

        disagree_lvl_1: "1. Strongly Disagree (Hard Reject)",
        disagree_lvl_2: "2. Firmly Disagree",
        disagree_lvl_3: "3. Disagree",
        disagree_lvl_4: "4. Moderately Disagree",
        disagree_lvl_5: "5. Slightly Disagree",

        // Validation & Confirmation
        btn_reset_draft: "Reset Selection",
        btn_confirm_final: "Confirm & Lock Vote",
        warn_irreversible: "Warning: Once confirmed, your vote is permanently locked and cannot be changed.",
        msg_already_voted: "You have already cast a verified vote for this schedule."
    }
};

export function getLang() {
    return localStorage.getItem('gvh_lang') || 'id';
}

export function setLang(lang) {
    localStorage.setItem('gvh_lang', lang);
    applyTranslations();
}

export function t(key) {
    const lang = getLang();
    return translations[lang]?.[key] || translations['id'][key] || key;
}

export function applyTranslations() {
    const lang = getLang();
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (translations[lang] && translations[lang][key]) {
            el.textContent = translations[lang][key];
        }
    });
}
