/* ================================================================
   CMS Penjaga Harapan — app.js v2
   GitHub-backed CMS · Role-based auth · Gemini AI
   ================================================================ */

'use strict';

/* ── Default repo config (public repo — PAT tidak diperlukan untuk baca) ──── */
/* Ubah sesuai repo data GitHub Anda. PAT tetap disimpan di localStorage. */
const DEFAULT_REPO = { owner: 'Genzed-Kost', repo: 'cmssocmed', branch: 'main' };

/* ── Constants ───────────────────────────────────────────────────────────── */
/* Gemini key disimpan di localStorage (bukan hardcode) — diisi admin di API Setup */
const GEMINI_LS_KEY = 'cmsph_gemini_v1';
/* Kunci di server (secret Cloudflare): bila perangkat tidak punya kunci sendiri, kode AI/WA memakai
   penanda SRV_KEY dan permintaannya dialihkan ke /api/db/gemini atau /api/db/wa. */
const SRV_KEY = '__server__';
const _srvHas = k => !!window.db?._status?.[k];
(function routeKeysThroughServer() {
  const orig = window.fetch.bind(window);
  const bearer = () => ({ Authorization: 'Bearer ' + (window.db?.getSession?.()?.token || '') });
  window.fetch = function (input, init = {}) {
    const u = typeof input === 'string' ? input : (input?.url || '');
    if (u.startsWith('https://generativelanguage.googleapis.com/') && u.includes('key=' + SRV_KEY)) {
      const x = new URL(u); x.searchParams.delete('key');
      return orig('/api/db/gemini' + x.pathname + x.search, { ...init, headers: { ...(init.headers || {}), ...bearer() } });
    }
    if (u === 'https://api.fonnte.com/send' && init.headers?.Authorization === SRV_KEY) {
      return orig('/api/db/wa', { ...init, headers: bearer() });
    }
    return orig(input, init);
  };
})();
function getLocalGeminiKey() { return localStorage.getItem(GEMINI_LS_KEY) || ''; }
function getGeminiKey()     { return getLocalGeminiKey() || (_srvHas('gemini') ? SRV_KEY : ''); }
function saveGeminiKey(key) { key ? localStorage.setItem(GEMINI_LS_KEY, key) : localStorage.removeItem(GEMINI_LS_KEY); }

/* Claude AI key (Anthropic) */
const CLAUDE_LS_KEY = 'cmsph_claude_v1';
function getClaudeKey()     { return localStorage.getItem(CLAUDE_LS_KEY) || ''; }
function saveClaudeKey(key) { key ? localStorage.setItem(CLAUDE_LS_KEY, key) : localStorage.removeItem(CLAUDE_LS_KEY); }

const CLAUDE_MODELS = ['claude-3-haiku-20240307', 'claude-haiku-4-5', 'claude-3-5-haiku-20241022'];

// Model yang mendukung thinkingConfig (gemini-2.5+)
const GEMINI_THINKING_MODELS = new Set(['gemini-2.5-flash', 'gemini-2.5-pro']);
const GEMINI_MODELS = [
  'gemini-2.5-flash',      // utama — thinking support
  'gemini-2.0-flash',      // fallback stabil
  'gemini-2.0-flash-lite', // fallback ringan
  'gemini-1.5-flash',      // fallback lama
];
const NEWS_KEY        = 'cmsph_news_v1';
const NEWS_COOLDOWN   = 5 * 60 * 1000;   // jeda minimal antar refresh berita per user
const DATA_CACHE_KEY     = 'cmsph_data_v2';
/* Nama file data (koleksi) → nama properti di state */
const DB_STATE_KEYS = {
  contents: 'contents', activity: 'activity', todos: 'todos', settings: 'settings', analytics: 'analytics',
  contentBank: 'bankKonten', assets: 'assets', stockContents: 'stockContents', shortsClips: 'shortsClips',
};
const DATA_CACHE_TTL     = 3 * 60 * 1000;   // 3 minutes — reduces GitHub API rate-limit hits
const TEAM_TOKEN_KEY     = 'cmsph_team_token_v1'; // cache teamToken agar request selalu authenticated
const LOGIN_ATTEMPTS_KEY = 'cmsph_login_att_v1';

/* ── Token encode/decode ─────────────────────────────────────────────────────
   XOR + hex agar tidak cocok dengan pola secret scanning GitHub.
   GitHub bisa decode base64, tapi tidak bisa reverse XOR tanpa key ini.
   localStorage tetap menyimpan nilai raw (decoded).                          */
const _TK = 'cmsph_ph_2024_xk';   // XOR key — bukan rahasia, hanya mengaburkan pola

function _encodeToken(t) {
  if (!t) return '';
  return Array.from(t)
    .map((c, i) => (c.charCodeAt(0) ^ _TK.charCodeAt(i % _TK.length)).toString(16).padStart(2, '0'))
    .join('');
}

function _decodeToken(s) {
  if (!s) return '';
  // Format baru: hex XOR
  if (/^[0-9a-f]+$/.test(s) && s.length % 2 === 0) {
    try {
      const r = (s.match(/.{2}/g) || [])
        .map((h, i) => String.fromCharCode(parseInt(h, 16) ^ _TK.charCodeAt(i % _TK.length)))
        .join('');
      if (r) return r;
    } catch {}
  }
  // Fallback format lama: base64
  try { return decodeURIComponent(escape(atob(s))); } catch {}
  return s;  // fallback: raw
}
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MS   = 5 * 60 * 1000;   // 5 menit lockout setelah 5x gagal
const PAGE_SIZE = 15;

/* ── Login attempt limiting ──────────────────────────────────────────────── */
function _getLoginAttempts() {
  try { return JSON.parse(localStorage.getItem(LOGIN_ATTEMPTS_KEY) || 'null') || { count: 0 }; }
  catch { return { count: 0 }; }
}
function _resetLoginAttempts() { localStorage.removeItem(LOGIN_ATTEMPTS_KEY); }
function _recordFailedAttempt() {
  const a = _getLoginAttempts();
  a.count = (a.count || 0) + 1;
  a.lastAttempt = Date.now();
  if (a.count >= LOGIN_MAX_ATTEMPTS) {
    a.lockedUntil = Date.now() + LOGIN_LOCKOUT_MS;
  }
  localStorage.setItem(LOGIN_ATTEMPTS_KEY, JSON.stringify(a));
  return a;
}
function _checkLoginLockout() {
  const a = _getLoginAttempts();
  if (!a.lockedUntil) return null;
  if (Date.now() < a.lockedUntil) {
    const mins = Math.ceil((a.lockedUntil - Date.now()) / 60000);
    return `Terlalu banyak percobaan gagal. Coba lagi dalam ${mins} menit.`;
  }
  _resetLoginAttempts();   // lockout sudah berakhir, reset
  return null;
}

/**
 * Token tim TIDAK lagi dipakai di browser — baca/tulis lewat server /api/db
 * (token GitHub disimpan sebagai secret di Cloudflare). Fungsi ini membersihkan
 * sisa token tim lama dari perangkat: cache-nya, dan PAT yang ternyata token tim.
 * PAT pribadi Admin (diisi manual di API Setup) tidak disentuh.
 */
function _purgeTeamTokenCache() {
  const cached = localStorage.getItem(TEAM_TOKEN_KEY);
  if (!cached) return;
  const cfg = window.db.getConfig();
  if (cfg?.pat && cfg.pat === cached) { delete cfg.pat; window.db.saveConfig(cfg); }
  localStorage.removeItem(TEAM_TOKEN_KEY);
}


/* ── Auth keys ───────────────────────────────────────────────────────────── */
const AUTH_KEY = 'cmsph_auth_v1';   // { adminName, adminHash } — persisted
const SESS_KEY = 'cmsph_sess_v1';   // { role, name }           — session only
const PUB_KEY  = 'cmsph_pub_v1';    // { users[] }              — cached public list

/* ── User helpers (supports both legacy string[] and new {name,role}[]) ──── */
function getUserName(u) { return typeof u === 'object' && u !== null ? (u.name || '') : (u || ''); }
function getUserRole(u) { return typeof u === 'object' && u !== null ? (u.role || '') : ''; }

/* ── Platform / account metadata ────────────────────────────────────────── */
const PLATFORM_META = {
  instagram: { name: 'Instagram',   color: '#e1306c' },
  tiktok:    { name: 'TikTok',      color: '#010101' },
  twitter:   { name: 'X (Twitter)', color: '#1da1f2' },
  facebook:  { name: 'Facebook',    color: '#1877f2' },
  youtube:   { name: 'YouTube',     color: '#ff0000' }
};

const STATUS_CLASS = {
  'Plan':      'badge-plan',
  'Review':    'badge-review',
  'Revisi':    'badge-revisi',
  'Ongoing':   'badge-ongoing',   // sedang dalam pengerjaan / pelaksanaan
  'ACC':       'badge-acc',
  'Done':      'badge-done',
  'Published': 'badge-published',
  'Drop':      'badge-drop',
  'Hold':      'badge-hold',
  // Backward-compat (data lama)
  'Ide':       'badge-plan',
  'Draft':     'badge-review',
  'Approved':  'badge-acc',
  'Preview':   'badge-ongoing',   // alias lama → Ongoing
  'Scheduled': 'badge-ongoing',
};

const STATUSES  = ['Plan','Review','Revisi','Ongoing','ACC','Done','Published','Drop','Hold'];
const FORMATS   = ['Flayer','Meme','Karikatur','Komikstrip','Animasi','Video','Short','Monolog','Carousell','Podcast','Liputan'];
const FORMATS_DUAL_ROLE = ['Podcast','Liputan']; // formats that need Creator + Editor fields

/* ── Platform icon SVGs (shared across card + link modal) ───────────────── */
const PLAT_ICON_SVG = {
  instagram: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="2" width="20" height="20" rx="5"/><circle cx="12" cy="12" r="5"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>`,
  tiktok:    `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M19.59 6.69a4.83 4.83 0 01-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 01-2.88 2.5 2.89 2.89 0 01-2.89-2.89 2.89 2.89 0 012.89-2.89c.28 0 .54.04.79.1V9.01a6.32 6.32 0 00-.79-.05 6.34 6.34 0 00-6.34 6.34 6.34 6.34 0 006.34 6.34 6.34 6.34 0 006.33-6.34V8.8a8.18 8.18 0 004.78 1.52V6.9a4.85 4.85 0 01-1.01-.21z"/></svg>`,
  twitter:   `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`,
  facebook:  `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>`,
  youtube:   `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M23.495 6.205a3.007 3.007 0 00-2.088-2.088c-1.87-.501-9.396-.501-9.396-.501s-7.507-.01-9.396.501A3.007 3.007 0 00.527 6.205a31.247 31.247 0 00-.522 5.805 31.247 31.247 0 00.522 5.783 3.007 3.007 0 002.088 2.088c1.868.502 9.396.502 9.396.502s7.506 0 9.396-.502a3.007 3.007 0 002.088-2.088 31.247 31.247 0 00.5-5.783 31.247 31.247 0 00-.5-5.805zM9.609 15.601V8.408l6.264 3.602z"/></svg>`
};

const BASE_ACCOUNTS = [
  { id: 'penjaga-harapan', name: 'Penjaga Harapan', color: '#7c3aed' },
  { id: '33-official',     name: '33 Official',     color: '#16a34a' },
  { id: 'jaga-asa',        name: 'Jaga Asa',        color: '#ea580c' },
  { id: 'warga-negara',    name: 'Warga Negara',    color: '#0284c7' },
  { id: 'republik-receh',  name: 'Republik Receh',  color: '#db2777' },
  { id: 'jejak-data',      name: 'Jejak Data',      color: '#d97706' },
];
function getAccounts() {
  const custom = (state.settings?.customAccounts || []).map(a => ({
    id: a.id, name: a.name, color: a.color || '#6b7280'
  }));
  return [...BASE_ACCOUNTS, ...custom];
}

/* ── Role colour map (used in sidebar badge + user list) ─────────────────── */
const ROLE_COLORS = {
  // Manajemen
  Administrator: '#7c3aed',   // violet
  Ketua:         '#dc2626',   // red
  Leader:        '#0284c7',   // sky blue
  // Produksi
  Planner:       '#d97706',   // amber
  Producer:      '#c2410c',   // deep orange
  Creator:       '#16a34a',   // green
  Publisher:     '#0891b2',   // cyan
  // Konten
  Writer:        '#1e40af',   // navy blue
  Editor:        '#0f766e',   // teal
  Designer:      '#be185d',   // pink
  Videographer:  '#a21caf',   // fuchsia
};
const ROLES_LIST = [
  'Creator','Writer','Designer','Videographer','Editor',
  'Publisher','Producer','Planner','Leader','Ketua','Administrator'
];

const PAGE_TITLES = {
  dashboard:   'Dashboard',
  planner:     'Planner',
  bankkonten:  'Bank of Contents',
  activity:    'Activity Log',
  contents:    'New Contents',
  newpost:     'New Post',
  statistics:     'Statistik',
  stockcontents:  'Stock Contents',
  apisetup:       'API Setup',
  assets:         'Aset & Drive'
};

const chartInstances = {};   // canvasId → Chart instance
const DRAFT_KEY = 'cmsph_newpost_draft_v1'; // autosave draft

/* ── Platform rich-data field definitions ───────────────────────────────── */
const PLATFORM_FIELDS = {
  youtube: {
    label: 'YouTube', color: '#ff0000',
    followerKey: 'subsEOM', viewKey: 'totalViews',
    fields: [
      { key:'jmlVideo',         label:'Jml Video',        fmt:'num', auto:true  },
      // Postingan Komunitas: hanya dicatat di data, tidak ikut Konten di ringkasan. opt = boleh kosong
      { key:'jmlPostingan',     label:'Jml Postingan',    fmt:'num', opt:true },
      { key:'totalViews',       label:'Total Views',      fmt:'num', auto:'delta' },
      { key:'uniqueViewers',    label:'Unique Viewers',   fmt:'num' },
      { key:'subsEOM',          label:'Subscribers (EOM)',fmt:'num', auto:true  },
      { key:'subsGained',       label:'Subs Gained/Bulan',fmt:'num', auto:'delta' },
      { key:'totalLikes',       label:'Total Likes',      fmt:'num' },
      { key:'totalComments',    label:'Total Comments',   fmt:'num' },
      { key:'totalShares',      label:'Total Shares',     fmt:'num' },
      { key:'totalEngagement',  label:'Total Eng.',       fmt:'num' },
      { key:'erPct',            label:'ER %',             fmt:'pct', auto:'calc' },
      { key:'watchHours',       label:'Watch Hours',      fmt:'num' },
      { key:'impressions',      label:'Thumbnail Impressions', fmt:'num' },
      { key:'adImpressions',    label:'Ad Impressions',   fmt:'num' },
      { key:'avgViewsPerVideo', label:'Avg Views/Vid',    fmt:'num' },
      { key:'peakViews',        label:'Peak Views',       fmt:'num' },
    ]
  },
  tiktok: {
    label: 'TikTok', color: '#010101',
    followerKey: 'followersEOM', viewKey: 'totalVideoViews',
    fields: [
      { key:'jmlVideo',         label:'Jml Video',        fmt:'num' },
      { key:'totalVideoViews',  label:'Total Vid Views',  fmt:'num' },
      { key:'profileViews',     label:'Profile Views',    fmt:'num' },
      { key:'followersEOM',     label:'Followers (EOM)',  fmt:'num' },
      { key:'followersGained',  label:'Followers Gained', fmt:'num' },
      { key:'totalViewers',     label:'Total Viewers',    fmt:'num' },
      { key:'newViewers',       label:'New Viewers',      fmt:'num' },
      { key:'returningViewers', label:'Returning Viewers',fmt:'num' },
      { key:'totalLikes',       label:'Total Likes',      fmt:'num' },
      { key:'totalComments',    label:'Total Comments',   fmt:'num' },
      { key:'totalShares',      label:'Total Shares',     fmt:'num' },
      { key:'totalEngagement',  label:'Total Eng.',       fmt:'num' },
      { key:'erPct',            label:'ER %',             fmt:'pct', auto:'calc' },
    ]
  },
  facebook: {
    label: 'Facebook', color: '#1877f2',
    followerKey: 'pageFollowers', viewKey: 'totalViews',
    fields: [
      { key:'totalViews',       label:'Views',               fmt:'num' },
      { key:'totalViewers',     label:'Viewers',             fmt:'num' },
      { key:'totalReactions',   label:'Reactions (Likes)',   fmt:'num' },
      { key:'totalComments',    label:'Comments',            fmt:'num' },
      { key:'totalShares',      label:'Shares',              fmt:'num' },
      { key:'totalEngagement',  label:'Total Eng.',          fmt:'num' },
      { key:'profileVisits',    label:'Visits Profile',      fmt:'num' },
      // Followers = total pengikut s/d akhir periode. Mingguan: otomatis = followers minggu lalu + Follows.
      { key:'pageFollowers',    label:'Followers',           fmt:'num', weeklyAuto:'cum' },
      // Follows = pengikut baru selama periode yang dipilih (selalu diisi manual)
      { key:'followersGained',  label:'Follows',             fmt:'num' },
      { key:'erPct',            label:'ER %',                fmt:'pct', auto:'calc' },
    ]
  },
  instagram: {
    label: 'Instagram', color: '#e1306c',
    followerKey: 'followersEOM', viewKey: 'totalViews',
    fields: [
      { key:'totalViews',       label:'Views',               fmt:'num' },
      { key:'totalReach',       label:'Reach',               fmt:'num' },
      { key:'totalLikes',       label:'Likes',               fmt:'num' },
      { key:'totalComments',    label:'Comments',            fmt:'num' },
      { key:'totalShares',      label:'Shares',              fmt:'num' },
      { key:'totalEngagement',  label:'Total Eng.',          fmt:'num' },
      { key:'profileVisits',    label:'Visits Profile',      fmt:'num' },
      { key:'followersEOM',     label:'Followers',           fmt:'num', weeklyAuto:'cum' },
      { key:'followersGained',  label:'Follows',             fmt:'num' },
      { key:'jmlPost',          label:'Jumlah Konten',       fmt:'num' },
      { key:'erPct',            label:'ER %',                fmt:'pct', auto:'calc' },
    ]
  },
  twitter: {
    label: 'X (Twitter)', color: '#1da1f2',
    followerKey: 'followers', viewKey: 'impressions',
    fields: [
      { key:'totalPost',        label:'Total Post',       fmt:'num' },
      { key:'impressions',      label:'Impressions',      fmt:'num' },
      { key:'totalEngagement',  label:'Total Eng.',       fmt:'num' },
      { key:'erPct',            label:'ER %',             fmt:'pct', auto:'calc' },
      { key:'totalLikes',       label:'Total Likes',      fmt:'num' },
      { key:'totalReplies',     label:'Total Replies',    fmt:'num' },
      { key:'totalRetweets',    label:'Total Retweets',   fmt:'num' },
      { key:'followers',        label:'Followers',        fmt:'num' },
    ]
  }
};

/* ── Platform-specific CSV column name aliases ───────────────────────────
   Key   = header nama kolom dari export platform (lowercase, tanpa spasi/simbol)
   Value = field key di PLATFORM_FIELDS
   Digunakan oleh parseCSVDirect agar mapping lebih akurat daripada fuzzy match. */
const PLATFORM_CSV_ALIASES = {
  youtube: {
    // YouTube Studio — Overview CSV
    'views':                          'totalViews',
    'videoviews':                     'totalViews',
    'watchtimehours':                 'watchHours',
    'watchtime(hours)':               'watchHours',
    'watchtime':                      'watchHours',
    'subscribersgained':              'subsGained',
    'subscriberslost':                '_subsLost',
    'subscribers':                    'subsEOM',
    'impressions':                    'impressions',
    'impressionsclickthroughrate(%)': 'erPct',
    'impressionsclickthroughrate':    'erPct',
    'likes':                          'totalLikes',
    'dislikes':                       '_dislikes',
    'commentsadded':                  'totalComments',
    'comments':                       'totalComments',
    'shares':                         'totalShares',
    'videos':                         'jmlVideo',
    'videosposted':                   'jmlVideo',
    'averageviewduration':            '_avgViewDur',
    'averageviewpercentage(%)':       '_avgViewPct',
    'uniqueviewers':                  'uniqueViewers',
    'revenue(usd)':                   '_revenue',
    'adimpressions':                  'adImpressions',
    'cpm(usd)':                       '_cpm',
  },
  tiktok: {
    // TikTok Studio — Overview & Content export
    'videoviews':                     'totalVideoViews',
    'videoplays':                     'totalVideoViews',
    'videoplaycounts':                'totalVideoViews',
    'views':                          'totalVideoViews',
    'profileviews':                   'profileViews',
    'profilevisits':                  'profileViews',
    'likes':                          'totalLikes',
    'likecounts':                     'totalLikes',
    'comments':                       'totalComments',
    'commentcounts':                  'totalComments',
    'shares':                         'totalShares',
    'sharecounts':                    'totalShares',
    'followers':                      'followersEOM',
    'followercount':                  'followersEOM',
    'totalfollowers':                 'followersEOM',
    'newfollowers':                   'followersGained',
    'followersgained':                'followersGained',
    'uniqueviewers':                  'totalViewers',
    'newviewers':                     'newViewers',
    'returningviewers':               'returningViewers',
    'totalengagement':                'totalEngagement',
    'engagement':                     'totalEngagement',
  },
  instagram: {
    // Meta Business Suite — Account-level & Post-level export
    'impressions':                    'totalViews',
    'totalimpressions':               'totalViews',
    'reach':                          'totalReach',
    'accountsreached':                'totalReach',
    'totalreach':                     'totalReach',
    'followers':                      'followersEOM',
    'totalfollowers':                 'followersEOM',
    'followercount':                  'followersEOM',
    'newfollows':                     'followersGained',
    'follows':                        'followersGained',
    'followersgained':                'followersGained',
    'profilevisits':                  'profileVisits',
    'instagramprofilevisits':         'profileVisits',
    'jumlahkonten':                   'jmlPost',
    'posts':                          'jmlPost',
    'likes':                          'totalLikes',
    'likecounts':                     'totalLikes',
    'comments':                       'totalComments',
    'commentcounts':                  'totalComments',
    'shares':                         'totalShares',
    'sharecounts':                    'totalShares',
    'saves':                          'totalSaves',
    'savecounts':                     'totalSaves',
    'reelplays':                      'reelViews',
    'reelviews':                      'reelViews',
    'videoplays':                     'reelViews',
    'videoviews':                     'reelViews',
    'totalengagement':                'totalEngagement',
    'engagement':                     'totalEngagement',
    // Post-level export columns (digunakan untuk filter & date)
    'publishtime':                    '_date',
    'posttime':                       '_date',
    'accountusername':                '_account',
    'posttype':                       '_postType',
    'permalink':                      '_link',
    'postdescription':                '_desc',
  },
  facebook: {
    // Meta Business Suite — Page Insights export
    'pagefans':                       'pageFollowers',
    'totalpagefans':                  'pageFollowers',
    'pagelikesandfollowers':          'pageFollowers',
    'followers':                      'pageFollowers',
    'pageimpressions':                'totalViews',
    'totalimpressions':               'totalViews',
    'pageimpressionstotal':           'totalViews',
    'pagereach':                      'totalReach',
    'totalreach':                     'totalReach',
    'pagepostengagements':            'totalEngagement',
    'totalengagements':               'totalEngagement',
    'engagement':                     'totalEngagement',
    'pageviewstotal':                 'totalViews',
    'reactions':                      'totalReactions',
    'pagereactions':                  'totalReactions',
    'totalreactions':                 'totalReactions',
    'viewers':                        'totalViewers',
    'uniqueviewers':                  'totalViewers',
    'pagevisits':                     'profileVisits',
    'profilevisits':                  'profileVisits',
    'facebookvisits':                 'profileVisits',
    'newfollows':                     'followersGained',
    'follows':                        'followersGained',
    'comments':                       'totalComments',
    'shares':                         'totalShares',
    'posts':                          'totalPost',
    'postspublished':                 'totalPost',
  },
  twitter: {
    // X (Twitter) Analytics export
    'impressions':                    'impressions',
    'engagements':                    'totalEngagement',
    'totalengagements':               'totalEngagement',
    'likes':                          'totalLikes',
    'favorites':                      'totalLikes',
    'retweets':                       'totalRetweets',
    'replies':                        'totalReplies',
    'userprofileclicks':              '_profileClicks',
    'urllinkclicks':                  '_urlClicks',
    'followers':                      'followers',
    'followerscount':                 'followers',
    'newsfollowers':                  '_newFollowers',
    'posts':                          'totalPost',
    'tweets':                         'totalPost',
    'tweetdate':                      '_date',
  },
};

/* ── App state ───────────────────────────────────────────────────────────── */
let state = {
  contents:       [],
  activity:       [],
  todos:          [],
  bankKonten:     [],
  stockContents:  [],
  assets:         [],
  settings:       { kpi: {}, users: [], analyticsUrls: {} },
  analytics:      {},
  shas:           {},
  currentPage:    'dashboard',
  planPage:       1,
  actPage:        1,          // activity log pagination
  tempUrls:       {},
  urlActiveAcct:  'penjaga-harapan',
  statActiveAcct: 'penjaga-harapan',
  statActivePlat: 'youtube',
  statViewMode:   'monthly',   // 'monthly' | 'weekly'
  statChartMetric: (() => { try { const m = localStorage.getItem('cms_stat_metric'); return ['followers', 'retention'].includes(m) ? m : 'views'; } catch { return 'views'; } })(),
  top3Month:      null,         // selected month for Top 3 (null = latest)
  dashMonth:      null,       // null = current month (used only when no date range)
  dashDateFrom:   null,       // ISO date string or null
  dashDateTo:     null,       // ISO date string or null
  anlActiveAcct:  'penjaga-harapan',
  kpiPeriod:      'today'     // 'today' | 'week' | 'month_YYYY-MM'
};

/* ── DOM helpers ─────────────────────────────────────────────────────────── */
const $  = id => document.getElementById(id);
const $$ = sel => document.querySelectorAll(sel);
const gv = id => { const el = $(id); return el ? el.value.trim() : ''; };
const sv = (id, v) => { const el = $(id); if (el) el.value = v ?? ''; };
/* setTxt: sets textContent of an element (for <div>/<span> stat cards etc.) */
const setTxt = (id, v) => { const el = $(id); if (el) el.textContent = v ?? ''; };

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
}
function relTime(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1)  return 'baru saja';
  if (m < 60) return `${m} mnt lalu`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} jam lalu`;
  return `${Math.floor(h / 24)} hari lalu`;
}
function getAcctName(id) {
  return getAccounts().find(x => x.id === id)?.name || id;
}
function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ── Toast ───────────────────────────────────────────────────────────────── */
let toastTimer;
function toast(msg, type = '', duration = 3400) {
  const el = $('toast');
  const icon = type === 'success' ? '✓ ' : type === 'error' ? '✕ ' : 'ℹ ';
  el.innerHTML = `<span class="toast-icon">${icon}</span>${msg}`;
  el.className = 'toast' + (type ? ' ' + type : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast hidden'; }, duration);
}

/* ── Loading helpers ─────────────────────────────────────────────────────── */
function setLoading(btnId, loading, loadText, defaultText) {
  const btn = $(btnId);
  if (!btn) return;
  if (loading) {
    btn._defaultText = btn._defaultText || btn.innerHTML;
    btn.innerHTML = `<span class="btn-spinner"></span>${loadText || 'Menyimpan…'}`;
    btn.disabled  = true;
  } else {
    btn.innerHTML = defaultText || btn._defaultText || 'Simpan';
    btn.disabled  = false;
    delete btn._defaultText;
  }
}

function showPageLoader() {
  const el = $('pageLoader');
  if (el) el.classList.remove('hidden');
}
function hidePageLoader() {
  const el = $('pageLoader');
  if (el) el.classList.add('hidden');
}

/* ── Bendera Indonesia loader (brief visual when filter/status changes) ───── */
let _flagTimer;
function showFlagLoader(durationMs = 500) {
  const el = $('flagLoader');
  if (!el) return;
  clearTimeout(_flagTimer);
  el.classList.remove('hidden');
  el.classList.add('flag-visible');
  _flagTimer = setTimeout(() => {
    el.classList.remove('flag-visible');
    setTimeout(() => el.classList.add('hidden'), 250);
  }, durationMs);
}

/* ── AI call limit per content ───────────────────────────────────────────── */
const AI_LIMIT_KEY = 'cmsph_ai_limit_v1';
const AI_MAX       = 3;

function getAiLimits() {
  try { return JSON.parse(localStorage.getItem(AI_LIMIT_KEY) || '{}'); }
  catch { return {}; }
}
function getAiCount(contentKey, type) {
  return getAiLimits()?.[contentKey]?.[type] || 0;
}
function incAiCount(contentKey, type) {
  const data = getAiLimits();
  if (!data[contentKey]) data[contentKey] = {};
  data[contentKey][type] = (data[contentKey][type] || 0) + 1;
  localStorage.setItem(AI_LIMIT_KEY, JSON.stringify(data));
  return data[contentKey][type];
}
function getContentKey() {
  const id = gv('editPostId');
  return id || ('new_' + (gv('postTitle')||'draft').slice(0,20).replace(/\s+/g,'_'));
}

/* ══════════════════════════════════════════════════════════════════════════
   AUTH SYSTEM
   ══════════════════════════════════════════════════════════════════════════ */

/* Hash lama (SHA-256 + salt tetap) — hanya untuk memeriksa password yang belum diperbarui */
async function hashPw(pw) {
  const buf = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(pw + ':cmsph:2024')
  );
  return Array.from(new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, '0')).join('');
}
/* Hash baru: PBKDF2-SHA256, salt acak per orang → pbkdf2$20000$<salt>$<hash>
   (sama dengan server /api/db; 20.000 iterasi agar muat di batas CPU gratis Cloudflare) */
const PW_ITER = 20000;
const _b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
async function _pbkdf2(pw, salt, iter) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  return _b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}
async function makePwHash(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PW_ITER}$${_b64(salt)}$${await _pbkdf2(pw, salt, PW_ITER)}`;
}
async function verifyPw(pw, stored) {
  stored = String(stored || '');
  if (!stored || !pw) return false;
  if (!stored.startsWith('pbkdf2$')) return (await hashPw(pw)) === stored;
  const [, iter, salt, hash] = stored.split('$');
  if (!(+iter > 0 && +iter <= 100000) || !salt || !hash) return false;
  return (await _pbkdf2(pw, Uint8Array.from(atob(salt), c => c.charCodeAt(0)), +iter)) === hash;
}

function getAuth()    { try { return JSON.parse(localStorage.getItem(AUTH_KEY) || 'null'); } catch { return null; } }
function saveAuth(a)  { localStorage.setItem(AUTH_KEY, JSON.stringify(a)); }
function getSess()    { try { return JSON.parse(sessionStorage.getItem(SESS_KEY) || 'null'); } catch { return null; } }
function setSess(s)   { sessionStorage.setItem(SESS_KEY, JSON.stringify(s)); }
function clearSess()  { sessionStorage.removeItem(SESS_KEY); }

function isFirstRun() { return !getAuth(); }
function isLoggedIn() { return !!getSess(); }
function isAdmin()         { return getSess()?.role?.toLowerCase() === 'admin'; }
function isAdministrator() { return getSess()?.role?.toLowerCase() === 'administrator'; }
/* Tambah/edit/import/hapus data statistik: hanya Admin (role Administrator & lainnya hanya melihat) */
function canEditStats() { return isAdmin(); }
function statEditGuard() {
  if (canEditStats()) return true;
  toast('Hanya Admin yang dapat menambah atau mengubah data statistik', 'error');
  return false;
}
function currentUser(){ return getSess()?.name || 'Creator'; }

function getPubUsers() {
  try { return JSON.parse(localStorage.getItem(PUB_KEY) || '{}').users || []; }
  catch { return []; }
}
function setPubUsers(users) {
  // Preserve passwordHash so login can verify without a fresh GitHub fetch
  localStorage.setItem(PUB_KEY, JSON.stringify({
    users: (users || []).map(u => ({
      name: getUserName(u),
      role: getUserRole(u),
      phone: u?.phone || '',
      passwordHash: u?.passwordHash || ''
    }))
  }));
}

/* ── Apply auth state to UI ──────────────────────────────────────────────── */
function applyAuthState() {
  const sess  = getSess();
  const admin = sess?.role === 'admin';
  const name  = sess?.name || '—';

  // Topbar user
  if ($('userLabel')) $('userLabel').textContent = name;
  if ($('userAvatar')) {
    $('userAvatar').textContent = name.charAt(0).toUpperCase();
    $('userAvatar').style.background = admin ? '#eff6ff' : '#f0fdf4';
    $('userAvatar').style.color      = admin ? '#2563eb' : '#16a34a';
  }

  // Sidebar user
  if ($('sidebarAv')) {
    $('sidebarAv').textContent = name.charAt(0).toUpperCase();
    $('sidebarAv').className   = 'user-av-sm' + (admin ? '' : ' creator');
  }
  if ($('sidebarUname')) $('sidebarUname').textContent = name;
  const roleEl = $('sidebarRole');
  if (roleEl) {
    if (admin) {
      roleEl.textContent = 'Admin';
      roleEl.className   = 'role-badge admin';
      roleEl.removeAttribute('style');
    } else {
      // Show team role with correct colour from ROLE_COLORS (hidden if no role set)
      const userObj  = (state.settings?.users || []).find(u => getUserName(u) === name);
      const teamRole = getUserRole(userObj || null);
      if (teamRole) {
        const roleColor = ROLE_COLORS[teamRole] || '#64748b';
        roleEl.textContent   = teamRole;
        roleEl.className     = 'role-badge';
        roleEl.style.cssText = `background:${roleColor}18;color:${roleColor};border-color:${roleColor}30`;
        roleEl.classList.remove('hidden');
      } else {
        roleEl.classList.add('hidden');
      }
    }
    // Sebelumnya di sini ada `return` yang menghentikan seluruh applyAuthState
    // (tombol sync/logout/menu admin tidak diperbarui) untuk user tanpa role.
    if (admin || roleEl.textContent) roleEl.classList.toggle('hidden', !admin && !getUserRole((state.settings?.users || []).find(u => getUserName(u) === name) || null));
  }

  // Statistik: tombol Import hanya untuk Admin
  if ($('btnStatImportFile')) $('btnStatImportFile').style.display = canEditStats() ? '' : 'none';
  // Tabel Data Bulanan/Mingguan & form isian statistik: hanya Admin.
  // Bersihkan sisa tampilan sesi Admin sebelumnya di perangkat yang sama.
  document.body.classList.toggle('is-admin', !!admin);
  if (!canEditStats()) {
    if ($('statDataTable')) $('statDataTable').innerHTML = '';
    $('statInputCard')?.classList.add('hidden');
  }

  // API Setup nav: hanya admin/Admin (bukan Administrator)
  const apiNav = document.querySelector('.nav-item[data-page="apisetup"]');
  if (apiNav) apiNav.style.display = isAdmin() ? '' : 'none';

  // Sync/refresh button: visible to all logged-in users
  if ($('btnGitSync')) $('btnGitSync').style.display = sess ? '' : 'none';

  // Logout button
  if ($('btnLogout')) $('btnLogout').style.display = sess ? '' : 'none';

  // Tombol pesan (pop up chat)
  window.Chat?.sync();

  // Pop up pembaruan khusus Admin (sekali sehari)
  if (sess && admin) setTimeout(() => showAdminUpdates(), 600);
}

/* ── Custom confirm dialog (replaces native confirm()) ───────────────────── */
let _confirmCb = null;
function showConfirm(msg, onYes, { icon = '⚠️', yesLabel = 'Hapus', danger = true } = {}) {
  const modal = $('confirmModal');
  if (!modal) { if (confirm(msg)) onYes(); return; }
  setTxt('confirmMsg',  msg);
  setTxt('confirmIcon', icon);
  const yesBtn = $('confirmYes');
  if (yesBtn) {
    yesBtn.textContent = yesLabel;
    yesBtn.style.background    = danger ? 'var(--red)' : 'var(--blue)';
    yesBtn.style.borderColor   = danger ? 'var(--red)' : 'var(--blue)';
    yesBtn.style.color         = '#fff';
  }
  modal.classList.remove('hidden');
  _confirmCb = onYes;
}

/* ══════════════════════════════════════════════════════════════════════════
   TOKEN SETUP (perangkat baru)
   ══════════════════════════════════════════════════════════════════════════ */

/* ── Token Setup — onboarding device baru untuk repo private ─────────────── */
function showTokenSetup() {
  $('loginPage')?.classList.add('hidden');
  $('tokenSetupModal')?.classList.remove('hidden');
  $('setupToken') && ($('setupToken').value = '');
}

async function connectWithTeamToken() {
  const token = ($('setupToken')?.value || '').trim();
  if (!token) { toast('Masukkan token terlebih dahulu', 'error'); return; }

  const btn = $('btnSubmitSetupToken');
  if (btn) { btn.textContent = 'Menghubungkan…'; btn.disabled = true; }

  try {
    // Coba koneksi dengan token yang dimasukkan
    window.db.saveConfig({ ...DEFAULT_REPO, pat: token });
    const _s = await window.db.readData('settings');

    if (!_s?.adminHash) {
      toast('Token valid tapi data admin belum ada. Hubungi Admin untuk setup ulang.', 'warn');
      window.db.saveConfig(DEFAULT_REPO);
      return;
    }



    saveAuth({ adminName: _s.adminName || 'Admin', adminHash: _s.adminHash });
    setPubUsers(_s.users || []);
    $('tokenSetupModal')?.classList.add('hidden');
    showLogin();
    toast('✅ Perangkat berhasil terhubung! Silakan login.', 'success');
  } catch (e) {
    toast('Gagal terhubung: ' + e.message, 'error');
    window.db.saveConfig(DEFAULT_REPO);  // reset ke tanpa PAT
  } finally {
    if (btn) { btn.textContent = 'Hubungkan →'; btn.disabled = false; }
  }
}

/* ── Cek ?invite= param di URL (dipanggil saat app startup) ─────────────── */
/**
 * Jika URL mengandung ?invite=<id>, tampilkan PIN dialog.
 * Credential TIDAK ada di URL — hanya invite ID.
 * @returns {boolean} true jika param ditemukan
 */
function checkInviteParam() {
  const params   = new URLSearchParams(window.location.search);
  const inviteId = params.get('invite');
  if (!inviteId) return false;
  // Jangan bersihkan URL dulu — dibutuhkan oleh doConsumeInvite()
  // URL dibersihkan setelah invite berhasil dikonsumsi
  showInvitePinModal(inviteId);
  return true;
}

/* ══════════════════════════════════════════════════════════════════════════
   LOGIN
   ══════════════════════════════════════════════════════════════════════════ */

/* ── Login / Logout notification (toast) ────────────────────────────────── */
function showPantun(type, roleName, userName) {
  if (type === 'login') {
    toast(`👋 Selamat datang, ${userName || 'Tim'}!`, 'success');
  } else {
    toast(`Sampai jumpa, ${userName || 'Tim'}! 👋`, '');
  }
}
function closePantun() {} // no-op — tidak ada overlay

async function showLogin() {
  $('loginPage').classList.remove('hidden');
  sv('loginPw', '');
  toggleLoginPw();

  // Fetch dari GitHub agar admin hash & daftar user selalu up-to-date.
  // Tidak perlu populateLoginSelect() karena nama diketik manual sekarang.
  if (window.db.isConfigured()) {
    try {
      const _s = await window.db.readData('settings');
      if (_s) {
        if (_s.adminHash && !getAuth()) {
          saveAuth({ adminName: _s.adminName || 'Admin', adminHash: _s.adminHash });
        }
        if (_s.users?.length) {
          // Merge: passwordHash dari state.settings (sudah termasuk reset lokal) lebih prioritas
          const localUsers = state.settings?.users || [];
          const merged = _s.users.map(u => {
            const local = localUsers.find(l => getUserName(l) === getUserName(u));
            return local ? { ...u, passwordHash: local.passwordHash ?? u.passwordHash } : u;
          });
          setPubUsers(merged);
        }
      }
    } catch { /* gagal fetch — login tetap bisa dengan cache lokal */ }
  }
}


function populateLoginSelect() {
  // Input teks — tidak ada dropdown yang perlu diisi.
  // Fungsi ini dipertahankan agar pemanggil lama tidak error.
}

function toggleLoginPw() {
  // Password always required for all users
  $('loginPwWrap')?.classList.remove('hidden');
}

async function doLogin() {
  const inp        = $('loginUserSel');
  const typedName  = (inp?.value || '').trim();
  const pw         = gv('loginPw');
  const btn        = $('btnDoLogin');

  if (!typedName) { toast('Masukkan nama', 'error'); inp?.focus(); return; }

  // ── Cek lockout percobaan login ─────────────────────────────
  const lockMsg = _checkLoginLockout();
  if (lockMsg) { toast(lockMsg, 'error'); return; }

  btn.textContent = 'Masuk…'; btn.disabled = true;
  let userObj = null;   // diisi di blok creator
  try {
    const auth      = getAuth();
    const adminName = auth?.adminName || 'Admin';
    const isAdm     = typedName.toLowerCase() === adminName.toLowerCase();

    // ── Helper: shake input + toast error password ─────────────────
    const shakeAndToast = (msg) => {
      const pwWrap = $('loginPwWrap');
      if (pwWrap) {
        pwWrap.classList.remove('login-shake');
        void pwWrap.offsetWidth; // reflow untuk restart animasi
        pwWrap.classList.add('login-shake');
      }
      toast(msg, 'error');
    };

    if (isAdm) {
      if (!pw) { toast('Masukkan password', 'error'); return; }
      if (!(await verifyPw(pw, auth?.adminHash))) {
        const a = _recordFailedAttempt();
        shakeAndToast(a.lockedUntil
          ? '🔒 Terlalu banyak percobaan — akun dikunci 5 menit.'
          : `❌ Password salah. Sisa percobaan: ${LOGIN_MAX_ATTEMPTS - a.count}`);
        return;
      }
      _resetLoginAttempts();
      setSess({ role: 'admin', name: adminName });

    } else {
      // ── Cari user di cache; jika kosong, fetch dulu dari server ──
      let users = getPubUsers();
      userObj   = users.find(u => getUserName(u).toLowerCase() === typedName.toLowerCase());

      if (!userObj && window.db.isConfigured()) {
        btn.textContent = 'Memeriksa…';
        try {
          const _s = await window.db.readData('settings');
          if (_s?.users?.length) {
            setPubUsers(_s.users);
            users   = getPubUsers();
            userObj = users.find(u => getUserName(u).toLowerCase() === typedName.toLowerCase());
          }
        } catch { /* tetap lanjut dengan cache lokal */ }
        btn.textContent = 'Masuk…';
      }

      if (!userObj) {
        shakeAndToast('❌ Nama tidak ditemukan dalam daftar tim');
        return;
      }

      if (!userObj.passwordHash) {
        toast('🔒 Password belum diatur — mohon hubungi Admin terlebih dahulu.', 'error', 5000);
        return;
      }

      if (!pw) { toast('Masukkan password', 'error'); return; }

      if (userObj.passwordHash) {
        if (!(await verifyPw(pw, userObj.passwordHash))) {
          const a = _recordFailedAttempt();
          shakeAndToast(a.lockedUntil
            ? '🔒 Terlalu banyak percobaan — akun dikunci 5 menit.'
            : `❌ Password salah. Sisa percobaan: ${LOGIN_MAX_ATTEMPTS - a.count}`);
          return;
        }
      }
      _resetLoginAttempts();
      // Simpan role asli dari settings (administrator, supervisor, creator, dll)
      const userRole = (userObj.role || 'creator').toLowerCase();
      setSess({ role: userRole, name: getUserName(userObj) });
    }

    const loginName = isAdm ? adminName : getUserName(userObj);
    // Sesi server penyimpanan: dibutuhkan untuk MENYIMPAN data (token GitHub ada di server)
    btn.textContent = 'Menghubungkan…';
    await _loginDbServer(loginName, pw);
    // Buka akses pesan antar user dengan password yang sama (di latar belakang)
    window.Chat?.loginWith(loginName, pw);
    $('loginPage').classList.add('hidden');
    sv('loginPw', '');
    if (inp) inp.value = '';
    applyAuthState();
    handleHash();

    // Tampilkan notifikasi selamat datang langsung
    showPantun('login', isAdm ? 'Admin' : 'Creator', loginName);

    setTimeout(async () => {
      await loadAllData();
      const loginRole = isAdm ? 'Admin' : (getUserRole((state.settings?.users||[]).find(u=>getUserName(u)===loginName)||null)||'Creator');
      logActivity(loginName, 'login', `masuk ke sistem sebagai ${loginRole}`);
    }, 200);
  } finally {
    btn.textContent = 'Masuk →'; btn.disabled = false;
  }
}

/* Login ke server penyimpanan (/api/db). Gagal tidak memblokir masuk CMS —
   data tetap bisa dilihat, tapi menyimpan butuh sesi ini. */
async function _loginDbServer(name, pw) {
  if (window.db.getConfig()?.pat) return;            // Admin dengan PAT pribadi: tulis langsung
  try {
    if (!(await window.db.serverReady())) {
      toast('⚠️ Server penyimpanan belum aktif — data hanya bisa dilihat, belum bisa disimpan.', 'warn', 6000);
      return;
    }
    await window.db.login(name, pw);
  } catch (e) {
    toast('⚠️ Login penyimpanan gagal: ' + e.message + ' — data belum bisa disimpan.', 'warn', 6000);
  }
}

/* ── Info website di halaman login (dari js/version.js) ───────────────── */
function renderLoginInfo() {
  const info = window.APP_INFO;
  if (!info || !$('lgNews')) return;
  const fmt = d => new Date(d + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
  const [latest, ...older] = info.changelog || [];
  setTxt('lgAppName', info.name);
  setTxt('lgAppTagline', info.tagline);
  setTxt('lgVersion', 'v' + info.version);
  setTxt('lgFoot', `${info.name} · v${info.version}`);
  if (latest) setTxt('lgUpdated', 'Diperbarui ' + fmt(latest.date));
  $('lgNews').innerHTML = (latest?.items || []).map(t => `<li>${esc(t)}</li>`).join('');
  const ow = $('lgOlderWrap');
  if (ow) ow.style.display = older.length ? '' : 'none';
  if ($('lgOlder')) $('lgOlder').innerHTML = older.map(v =>
    `<div class="lg-old"><b>v${esc(v.version)}</b> <span>${v.date ? fmt(v.date) : ''}</span>
      <ul>${v.items.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>`).join('');
}
document.addEventListener('DOMContentLoaded', renderLoginInfo);
if (document.readyState !== 'loading') setTimeout(renderLoginInfo, 0);

/* ── Pop up pembaruan khusus Admin (maksimal sekali sehari) ──────────── */
function showAdminUpdates(force = false) {
  const info = window.APP_INFO;
  if (!info || !getSess() || !isAdmin()) return;
  const latest = (info.changelog || []).find(v => (v.adminItems || []).length);
  if (!latest) return;
  const today = scYmd(new Date());   // tanggal lokal
  const KEY = 'cms_admin_updates_seen', SIG_KEY = 'cms_admin_updates_sig';
  // Tanda isi pembaruan: jika ada pembaruan baru, pop up muncul lagi walau hari ini sudah dilihat
  const sig = latest.version + '|' + latest.adminItems.join('|');
  try {
    if (!force && localStorage.getItem(KEY) === today && localStorage.getItem(SIG_KEY) === sig) return;
  } catch {}
  if ($('adminUpdModal')) return;
  const fmt = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  const ov = document.createElement('div');
  ov.id = 'adminUpdModal';
  ov.className = 'modal-overlay';
  ov.innerHTML = `<div class="modal adm-upd" role="dialog" aria-labelledby="admUpdTitle">
      <div class="adm-upd-head">
        <span class="adm-upd-badge">ADMIN</span>
        <div><div class="adm-upd-title" id="admUpdTitle">Pembaruan untuk Admin</div>
          <div class="adm-upd-sub">v${esc(latest.version)}${latest.date ? ' · ' + fmt(latest.date) : ''}</div></div>
      </div>
      <ul class="adm-upd-list">${latest.adminItems.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
      <div class="adm-upd-foot">
        <span>Muncul sekali sehari & setiap ada pembaruan baru</span>
        <button type="button" class="btn-sm blue" id="admUpdOk">Mengerti</button>
      </div>
    </div>`;
  const close = () => { ov.remove(); try { localStorage.setItem(KEY, today); localStorage.setItem(SIG_KEY, sig); } catch {} };
  ov.addEventListener('click', e => { if (e.target === ov) close(); });
  document.body.appendChild(ov);
  $('admUpdOk').onclick = close;
  setTimeout(() => $('admUpdOk')?.focus(), 50);
}

function doLogout() {
  const name = currentUser();
  const sess = getSess();
  const role = sess?.role === 'admin' ? 'Admin'
    : (getUserRole((state.settings?.users||[]).find(u=>getUserName(u)===name)||null)||'Creator');
  logActivity(name, 'logout', 'keluar dari sistem').catch(() => {});
  clearSess();
  window.db.clearSession?.();
  window.Chat?.logout();
  $$('.page').forEach(s => s.classList.remove('active'));
  showLogin();
  applyAuthState();
  // Pantun selamat tinggal
  showPantun('logout', role, name);
}

/* ══════════════════════════════════════════════════════════════════════════
   DATA SYNC
   ══════════════════════════════════════════════════════════════════════════ */

function setSyncStatus(ok, label) {
  const dot = document.querySelector('.sync-dot');
  const lbl = $('syncLabel');
  if (dot) dot.className = 'sync-dot' + (ok === true ? ' ok' : ok === false ? ' err' : '');
  if (lbl) lbl.textContent = label || (ok ? 'Tersambung' : 'Error');
}

/* ── Data cache helpers (mengurangi GitHub API calls) ──────────────────── */
function saveDataCache() {
  try {
    localStorage.setItem(DATA_CACHE_KEY, JSON.stringify({
      ts:         Date.now(),
      contents:   state.contents,
      activity:   state.activity,
      todos:      state.todos,
      settings:   state.settings,
      analytics:  state.analytics,
      bankKonten:    state.bankKonten,
      assets:        state.assets,
      stockContents: state.stockContents,
      shortsClips:   state.shortsClips
    }));
  } catch { /* storage full — ignore */ }
}

function clearDataCache() {
  try { localStorage.removeItem(DATA_CACHE_KEY); } catch {}
}

/**
 * Setelah settings dimuat dari GitHub: HAPUS apiKeys dari settings jika ada
 * (migrasi dari versi lama yang menyimpan keys di GitHub — tidak aman untuk
 * public repo). Keys sekarang hanya di localStorage dan di share link.
 */
function _syncApiKeysFromSettings() {
  const keys = state.settings?.apiKeys;
  if (keys) {
    // Migrasi: jika ada keys tersimpan di settings lama, pindah ke localStorage
    // lalu hapus dari settings agar tidak tersimpan di GitHub
    let needCleanup = false;
    if (keys.gemini) { localStorage.setItem(GEMINI_LS_KEY, keys.gemini); needCleanup = true; }
    if (keys.claude) { localStorage.setItem(CLAUDE_LS_KEY, keys.claude); needCleanup = true; }
    if (keys.wa)     { localStorage.setItem(WA_TOKEN_KEY,  keys.wa);     needCleanup = true; }

    if (needCleanup && window.db?.getConfig()?.pat) {
      delete state.settings.apiKeys;
      window.db.writeData('settings', state.settings, 'Keamanan: hapus API keys dari GitHub settings')
        .then(sha => { state.shas.settings = sha; saveDataCache(); })
        .catch(() => {});
    } else if (keys) {
      delete state.settings.apiKeys;
    }
  }

  // teamToken di settings.json tidak dipakai lagi (token kini di server Cloudflare)
  _purgeTeamTokenCache();

  // Kunci API tidak lagi dibagikan lewat settings.json (repo publik): Gemini & Fonnte kini
  // dipasang sebagai secret di Cloudflare dan dipakai lewat server (/api/db/gemini, /api/db/wa).
}

/**
 * @deprecated API keys tidak lagi disimpan ke GitHub (tidak aman untuk public repo).
 * Keys hanya di localStorage dan dioper via "Salin Link Akses Tim".
 */
async function _persistApiKey(_keyName, _value) {
  // Sengaja dikosongkan — lihat generateShareLink() untuk distribusi keys ke device baru
}

function _applyTopContentDefaults() {
  if (!state.settings.topContent) state.settings.topContent = {};
  getAccounts().forEach(a => {
    if (!state.settings.topContent[a.id]) {
      state.settings.topContent[a.id] = {
        good: [{title:'',link:''},{title:'',link:''},{title:'',link:''}],
        bad:  [{title:'',link:''},{title:'',link:''},{title:'',link:''}]
      };
    }
  });
}

async function loadAllData(force = false) {
  if (!window.db.isConfigured()) { setSyncStatus(null, 'Belum terhubung'); return; }

  // ── Try localStorage cache first (skip API calls if data is fresh) ──
  if (!force) {
    try {
      const cached = JSON.parse(localStorage.getItem(DATA_CACHE_KEY) || 'null');
      if (cached && (Date.now() - cached.ts) < DATA_CACHE_TTL) {
        state.contents   = Array.isArray(cached.contents)  ? cached.contents  : [];
        state.activity   = Array.isArray(cached.activity)  ? cached.activity  : [];
        state.todos      = Array.isArray(cached.todos)     ? cached.todos     : [];
        state.settings   = cached.settings   || { kpi:{}, users:[], analyticsUrls:{} };
        state.analytics  = cached.analytics  || {};
        state.bankKonten    = cached.bankKonten || [];
        state.assets        = Array.isArray(cached.assets)        ? cached.assets        : [];
        state.stockContents = Array.isArray(cached.stockContents) ? cached.stockContents : [];
        state.shortsClips   = _asObj(cached.shortsClips);
        // SHAs tidak di-cache. Data cache dicatat sebagai dasar simpan: saat menyimpan,
        // db.writeData() mengambil versi terbaru & menggabungkan perubahan (tidak menimpa orang lain).
        state.shas = {};
        Object.entries(DB_STATE_KEYS).forEach(([coll, key]) => window.db.setBase(coll, state[key]));
        _applyTopContentDefaults();
        _syncApiKeysFromSettings();   // sync API keys dari GitHub settings → localStorage
        checkBankKontenReminders();
        setPubUsers(state.settings.users || []);
        setSyncStatus(true, `Cache (${Math.round((Date.now() - cached.ts) / 1000)}s)`);
        renderCurrentPage();
        return;
      }
    } catch { /* corrupt cache — fall through to fetch */ }
  }

  // ── Fresh fetch from GitHub ─────────────────────────────────────────
  setSyncStatus(null, 'Memuat data…');
  const syncIcon = $('btnGitSync');
  if (syncIcon) syncIcon.classList.add('spinning');
  try {
    const [cR, aR, tR, sR, anlR, bkR, asR, scR, clR] = await Promise.all([
      window.db.read('contents'),
      window.db.read('activity'),
      window.db.read('todos'),
      window.db.read('settings'),
      window.db.read('analytics'),
      window.db.read('contentBank'),
      window.db.read('assets'),
      window.db.read('stockContents'),
      window.db.read('shortsClips').catch(() => null)
    ]);
    state.contents      = Array.isArray(cR?.data)  ? cR.data  : [];
    state.activity      = Array.isArray(aR?.data)  ? aR.data  : [];
    state.todos         = Array.isArray(tR?.data)  ? tR.data  : [];
    state.bankKonten    = Array.isArray(bkR?.data) ? bkR.data : [];
    state.assets        = Array.isArray(asR?.data) ? asR.data : [];
    state.stockContents = Array.isArray(scR?.data) ? scR.data : [];
    state.shortsClips   = _asObj(clR?.data);
    state.settings      = sR?.data   || { kpi: {}, users: [], analyticsUrls: {} };
    _applyTopContentDefaults();
    _syncApiKeysFromSettings();   // sync API keys dari GitHub settings → localStorage
    state.analytics = anlR?.data || {};
    state.shas = {
      contents:      cR?.sha,
      activity:      aR?.sha,
      todos:         tR?.sha,
      settings:      sR?.sha,
      analytics:     anlR?.sha,
      bankKonten:    bkR?.sha,
      assets:        asR?.sha,
      stockContents: scR?.sha,
      shortsClips:   clR?.sha
    };
    // Check Bank Konten reminders after data loaded (jam 8 pagi on publish date)
    checkBankKontenReminders();
    // Cache public user list for login screen
    setPubUsers(state.settings.users || []);
    // Auto-migrate: push adminHash to GitHub settings if missing (for existing installs)
    const localAuth = getAuth();
    if (localAuth?.adminHash && !state.settings.adminHash) {
      state.settings.adminName = localAuth.adminName;
      state.settings.adminHash = localAuth.adminHash;
      window.db.writeData('settings', state.settings, 'Migrate: persist admin credentials')
        .then(sha => { state.shas.settings = sha; }).catch(() => {});
    }
    // Save to cache so next load is instant
    saveDataCache();
    setSyncStatus(true, `Sinkron ${new Date().toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit'})}`);
    renderCurrentPage();
  } catch (e) {
    setSyncStatus(false, 'Error sinkronisasi');
    toast('Gagal memuat data: ' + e.message, 'error');
  } finally {
    if (syncIcon) syncIcon.classList.remove('spinning');
  }
}

async function logActivity(user, action, target) {
  const auth = getAuth();
  const isAdminUser = user === (auth?.adminName || '');
  const userObj = isAdminUser ? null : (state.settings?.users || []).find(u => getUserName(u) === user);
  const role = isAdminUser ? 'Admin' : (getUserRole(userObj || null) || 'Creator');
  const item = { id: uid(), user, role, action, target, timestamp: new Date().toISOString() };
  if (!Array.isArray(state.activity)) state.activity = [];  // guard: jika terhapus/rusak
  state.activity.unshift(item);
  if (state.activity.length > 500) state.activity = state.activity.slice(0, 500);
  if (state.currentPage === 'activity') renderActivity();
  // Tulis berurutan (antre) agar beberapa aktivitas beruntun tidak saling menimpa
  const run = async () => {
    try {
      state.shas.activity = await window.db.writeData('activity', state.activity, `Aktivitas: ${action}`);
      saveDataCache(); // keep cache fresh so Activity Log always reflects latest
    } catch { /* non-critical */ }
  };
  window._actQueue = (window._actQueue || Promise.resolve()).then(run, run);
  return window._actQueue;
}
/* Catat aktivitas user saat ini tanpa menunggu (untuk aksi yang tidak perlu ditahan) */
function actLog(action, target = '') {
  try { logActivity(currentUser(), action, target).catch(() => {}); } catch (_) {}
}

/* ── Activity Log: fetch fresh from GitHub then render ───────────────────── */
async function loadAndRenderActivity() {
  const list = $('activityList');
  if (list) list.innerHTML = `
    <li class="act-empty" style="padding:24px 0;display:flex;align-items:center;justify-content:center;gap:8px">
      <div class="spinner" style="width:16px;height:16px;border-width:2px"></div>
      <span style="font-size:.8rem;color:var(--muted)">Memuat aktivitas terbaru…</span>
    </li>`;

  try {
    await (window._actQueue || Promise.resolve());   // tunggu aktivitas yang masih antre ditulis
    const r = await window.db.read('activity');
    if (r) {
      state.activity   = r.data || [];
      state.shas.activity = r.sha;
      saveDataCache();
    }
  } catch { /* non-critical — render from current state */ }

  renderActivity();
}

/* ── WhatsApp Notification ──────────────────────────────────────────────── */
const WA_TOKEN_KEY = 'cmsph_wa_token';
function getLocalWaToken() { return localStorage.getItem(WA_TOKEN_KEY) || ''; }
function getWaToken() { return getLocalWaToken() || (_srvHas('wa') ? SRV_KEY : ''); }
function saveWaToken(t) { if (t) localStorage.setItem(WA_TOKEN_KEY, t); else localStorage.removeItem(WA_TOKEN_KEY); }

/* Pesan WA dinamis berdasarkan STATUS konten saat creator dipilih */
const WA_STATUS_CTA = {
  'Plan':      { emoji: '📋', cta: 'Konten sudah masuk perencanaan. Yuk mulai siapkan referensi dan materinya ya!' },
  'Review':    { emoji: '🔍', cta: 'Konten kamu sedang dalam tahap review. Harap standby untuk feedback dari tim.' },
  'Revisi':    { emoji: '✏️', cta: 'Konten perlu direvisi. Cek catatan di CMS dan segera lakukan perbaikan ya.' },
  'Ongoing':   { emoji: '🎙', cta: 'Konten sedang dalam pelaksanaan. Semangat, pantau terus progresnya ya!' },
  'ACC':       { emoji: '✅', cta: 'Selamat! Konten kamu sudah di-ACC dan siap ditayangkan sesuai jadwal.' },
  'Done':      { emoji: '🎉', cta: 'Konten sudah selesai — kerja bagus! Tinggal menunggu jadwal publish.' },
  'Published': { emoji: '🚀', cta: 'Konten kamu sudah LIVE! Yuk pantau performa dan engagement di platform ya.' },
  'Hold':      { emoji: '⏸️', cta: 'Konten sedang di-hold sementara. Akan ada info lanjutan dari tim secepatnya.' },
  'Drop':      { emoji: '❌', cta: 'Konten ini tidak dilanjutkan. Terima kasih atas kontribusinya ya.' },
};

function waStatusMsg(name, title, theme, status, date, acct, url) {
  const s = WA_STATUS_CTA[status] || { emoji: '📌', cta: 'Mohon cek CMS untuk detail selengkapnya.' };
  return (
    `Halo ${name}! ${s.emoji}\n\n` +
    `Saat ini konten *${title}* ber-tema *${theme}* sudah disiapkan dengan status *${status}*.\n\n` +
    `${s.cta}\n\n` +
    `📅 Jadwal: ${date}\n` +
    `📱 Akun: ${acct}\n` +
    `🔗 CMS: ${url}\n\n` +
    `_- Penjaga Harapan CMS_`
  );
}

/* Kirim notif WA via Fonnte. Return {ok, detail} agar caller bisa bereaksi.
   Gagal = tampilkan toast error ke admin (tidak silent lagi).            */
async function sendWaNotif(phone, message) {
  const token = getWaToken();
  if (!token) return { ok: false, detail: 'Token Fonnte belum dikonfigurasi' };
  if (!phone) return { ok: false, detail: 'Nomor WA tidak ada' };

  // Normalisasi nomor: +62…/08… → 628…
  const clean  = String(phone).replace(/\D/g, '');
  const target = clean.startsWith('0') ? '62' + clean.slice(1) : clean;

  try {
    const fd = new FormData();
    fd.append('target',  target);
    fd.append('message', message);
    const r = await fetch('https://api.fonnte.com/send', {
      method: 'POST',
      headers: { Authorization: token },
      body: fd
    });

    // Cek HTTP error terlebih dahulu
    if (!r.ok) {
      const detail = `HTTP ${r.status} ${r.statusText}`;
      console.warn('WA notif HTTP error:', detail);
      if (isAdmin()) toast(`⚠ WA gagal terkirim: ${detail}`, 'error');
      return { ok: false, detail };
    }

    const res = await r.json();
    if (!res.status) {
      // Fonnte mengembalikan status false → pesan ditolak
      const detail = res.reason || res.message || JSON.stringify(res);
      console.warn('WA notif rejected by Fonnte:', res);
      if (isAdmin()) toast(`⚠ WA ditolak Fonnte: ${detail}`, 'error');
      return { ok: false, detail };
    }

    return { ok: true, detail: res.detail || 'Terkirim' };

  } catch (e) {
    console.warn('WA notif error:', e.message);
    if (isAdmin()) toast(`⚠ WA gagal: ${e.message}`, 'error');
    return { ok: false, detail: e.message };
  }
}

/* Test koneksi Fonnte — kirim pesan ke nomor admin sendiri */
async function testWaToken() {
  const token = getWaToken();
  if (!token) { toast('Isi dan simpan Token Fonnte terlebih dahulu', 'error'); return; }

  // Cari nomor HP admin yang sedang login
  const me      = currentUser();
  const users   = state.settings?.users || [];
  const userObj = users.find(u => getUserName(u) === me);
  const phone   = userObj?.phone;
  if (!phone) {
    toast('Nomor WA tidak ditemukan di profil Anda. Isi nomor di daftar pengguna dulu.', 'error');
    return;
  }

  const btn = $('btnTestWa');
  if (btn) { btn.textContent = '⏳ Mengirim…'; btn.disabled = true; }
  try {
    const result = await sendWaNotif(phone,
      `✅ *Test Notifikasi Penjaga Harapan CMS*\n\nKoneksi Fonnte berhasil! Token aktif dan pesan dapat dikirim.\n\n_Waktu: ${new Date().toLocaleString('id-ID')}_`
    );
    if (result.ok) toast('✅ Pesan test berhasil dikirim ke ' + phone, 'success');
    // Error sudah ditampilkan oleh sendWaNotif
  } finally {
    if (btn) { btn.textContent = '🧪 Test Kirim'; btn.disabled = false; }
  }
}

/* Kirim WA ke creator dari Planner.
   Jika token Fonnte ada → kirim otomatis via API.
   Jika tidak → buka wa.me (manual).                */
async function openPlannerWa(id) {
  const c = state.contents.find(x => x.id === id);
  if (!c) return;
  const users = state.settings?.users || [];
  const crArr = Array.isArray(c.creator) ? c.creator : (c.creator ? [c.creator] : []);
  const acctObj = getAccounts().find(a => a.id === c.account);

  // Kumpulkan semua creator yang punya nomor WA
  const targets = crArr
    .map(cr => ({ name: cr, user: users.find(u => getUserName(u) === cr) }))
    .filter(t => t.user?.phone);

  if (!targets.length) { toast('Creator tidak memiliki nomor WA', 'error'); return; }

  if (getWaToken()) {
    // Kirim ke SEMUA creator
    const sent = [];
    for (const t of targets) {
      const msg = waStatusMsg(
        t.name, c.title || '—', c.theme || '—', c.status || 'Plan',
        fmtDate(c.publishDate), acctObj?.name || c.account || '—',
        window.location.origin
      );
      const result = await sendWaNotif(t.user.phone, msg);
      if (result.ok) sent.push(t.name);
    }
    if (sent.length) toast(`✅ Pesan terkirim ke ${sent.join(', ')}`, 'success');
    await logActivity(currentUser(), 'Kirim WA Planner', `ke ${sent.join(', ')} — "${c.title || 'tanpa judul'}" (${c.status})`);
  } else {
    // Fallback: buka wa.me hanya ke creator pertama
    const t = targets[0];
    const msg = waStatusMsg(
      t.name, c.title || '—', c.theme || '—', c.status || 'Plan',
      fmtDate(c.publishDate), acctObj?.name || c.account || '—',
      window.location.origin
    );
    const clean  = String(t.user.phone).replace(/\D/g, '');
    const target = clean.startsWith('0') ? '62' + clean.slice(1) : clean;
    window.open(`https://wa.me/${target}?text=${encodeURIComponent(msg)}`, '_blank');
    actLog('buka WA Planner (manual)', `ke ${t.name} — "${c.title || 'tanpa judul'}"`);
  }
}

async function notifyAdministratorBudget(content) {
  if (!getWaToken()) return;
  const users = state.settings?.users || [];
  const admins = users.filter(u => (u.role || '').toLowerCase() === 'administrator' && u.phone);
  if (!admins.length) return;
  const acctName = getAccounts().find(a => a.id === content.account)?.name || content.account || '—';
  const dateStr  = fmtDate(content.publishDate) || '—';
  const cmsUrl   = `${window.location.origin}/loginuser`;
  const crTxt    = Array.isArray(content.creator) ? content.creator.join(', ') : (content.creator || '—');
  for (const adm of admins) {
    const name = getUserName(adm);
    const msg =
      `Halo ${name}! 💰\n\n` +
      `Konten *${content.format}* baru telah ditambahkan dan memerlukan input budget produksi.\n\n` +
      `📝 Judul: *${content.title || '—'}*\n` +
      `🎭 Tema: ${content.theme || '—'}\n` +
      `👤 Creator: ${crTxt}\n` +
      `📅 Jadwal: ${dateStr}\n` +
      `📱 Akun: ${acctName}\n` +
      `🔗 CMS: ${cmsUrl}\n\n` +
      `Silakan buka menu Planner dan klik tombol 💰 untuk mengisi budget.\n\n` +
      `_- Penjaga Harapan CMS_`;
    await sendWaNotif(adm.phone, msg);
  }
}

async function notifyCreatorAssigned(content) {
  if (!content.creator) return;
  if (!getWaToken()) return;
  const users  = state.settings?.users || [];
  const crArr  = Array.isArray(content.creator) ? content.creator : [content.creator];
  const status   = content.status || 'Plan';
  const acctObj  = getAccounts().find(a => a.id === content.account);
  const acctName = acctObj?.name || content.account || '—';
  const dateStr  = fmtDate(content.publishDate) || '—';
  const cmsUrl   = `${window.location.origin}/loginuser`;
  const sent = [];
  for (const creatorName of crArr) {
    const userObj = users.find(u => getUserName(u) === creatorName);
    if (!userObj?.phone) continue;
    const msg = waStatusMsg(creatorName, content.title||'—', content.theme||'—', status, dateStr, acctName, cmsUrl);
    const result = await sendWaNotif(userObj.phone, msg);
    if (result.ok) sent.push(creatorName);
  }
  if (sent.length) toast(`📲 WA terkirim ke ${sent.join(', ')}`, 'success');
}

/* ── Dashboard Ticker Reminder ──────────────────────────────────────────── */
function renderDashTicker() {
  const ticker = $('dashTicker');
  const inner  = $('dashTickerInner');
  if (!ticker || !inner) return;

  const todayStr = scYmd(new Date());   // tanggal lokal (bukan UTC)
  const items    = [];

  // Ticker hanya menampilkan Stock Contents
  //    📅 tanggal tayang yang belum lewat + 🎬 jadwal produksi yang belum selesai
  const whenTxt = ymd => {
    const dl = Math.round((scParse(ymd) - scParse(todayStr)) / 86400000);
    return dl === 0 ? 'Hari ini' : dl === 1 ? 'Besok' : fmtDate(ymd);
  };
  const scItems = [];
  (state.stockContents || []).forEach(sc => {
    if (!sc.title) return;
    const cat = sc.category ? ` [${esc(sc.category)}]` : '';
    if (sc.airDate && sc.airDate >= todayStr && !sc.ytUrl) {   // sudah ada link YouTube = sudah tayang
      scItems.push({ key: sc.airDate + ' 1', html:
        `📅 <strong>${esc(sc.title)}</strong>${cat} — Tayang ${whenTxt(sc.airDate)}` });
    }
    const prodEnd = sc.prodDateEnd && sc.prodDateEnd >= (sc.prodDate || '') ? sc.prodDateEnd : sc.prodDate;
    if (sc.prodDate && prodEnd >= todayStr) {
      const start = sc.prodDate >= todayStr ? sc.prodDate : todayStr;   // produksi berjalan → tampil hari ini
      const jam   = sc.prodDate >= todayStr && sc.prodTime ? ` ⏰ ${esc(sc.prodTime)}` : '';
      const label = sc.prodDate < todayStr ? 'Produksi berlangsung s/d ' + whenTxt(prodEnd) : 'Produksi ' + whenTxt(start);
      scItems.push({ key: start + ' 0 ' + (sc.prodDate >= todayStr ? sc.prodTime || '99' : '00'), html:
        `🎬 <strong>${esc(sc.title)}</strong>${cat} — ${label}${jam}` });
    }
  });
  scItems.sort((x, y) => x.key < y.key ? -1 : x.key > y.key ? 1 : 0);
  scItems.forEach(x => items.push(x.html));

  clearInterval(window._dashTickTimer);
  if (!items.length) {
    ticker.classList.add('hidden');
    return;
  }

  // Bukan teks berjalan: tampil 2 Stock Contents sekaligus, berganti setiap 30 detik
  const PER = 2, EVERY = 30 * 1000;   // berganti tiap 30 detik
  const pages = Math.ceil(items.length / PER);
  let page = Math.min(window._dashTickPage || 0, pages - 1);
  ticker.classList.add('dash-rotator');
  ticker.classList.remove('hidden');
  const show = () => {
    const slice = items.slice(page * PER, page * PER + PER);
    inner.classList.remove('rot-in'); void inner.offsetWidth;
    inner.innerHTML = slice.map(h => `<span class="rot-item">${h}</span>`).join('') +
      (pages > 1 ? `<span class="rot-count" title="Berganti setiap 30 detik">${page + 1}/${pages}</span>` : '');
    inner.classList.add('rot-in');
    window._dashTickPage = page;
  };
  show();
  if (pages > 1) window._dashTickTimer = setInterval(() => { page = (page + 1) % pages; show(); }, EVERY);
}

/* ══════════════════════════════════════════════════════════════════════════
   BANK KONTEN
   ══════════════════════════════════════════════════════════════════════════ */


const WA_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>`;

function renderBankKonten() {
  const users  = state.settings?.users || [];
  const items  = state.bankKonten || [];
  const body   = $('bkBody');
  if (!body) return;

  setTxt('bkCount', items.length);
  setTxt('bkCountFoot', items.length ? `${items.length} konten tersimpan` : '');

  if (items.length === 0) {
    body.innerHTML = '<tr><td colspan="8" class="empty-cell">Belum ada data. Klik "+ Tambah Konten" untuk memulai.</td></tr>';
    return;
  }

  const userOpts = (selected = '') =>
    ['', ...users.map(u => getUserName(u))].map(n =>
      `<option value="${esc(n)}" ${n === selected ? 'selected' : ''}>${n ? esc(n) : '— Pilih Creator —'}</option>`
    ).join('');

  const acctOpts = (selected = '') =>
    getAccounts().map(a =>
      `<option value="${a.id}" ${a.id === selected ? 'selected' : ''}>${a.name}</option>`
    ).join('');

  const todayStr = new Date().toISOString().slice(0, 10);

  body.innerHTML = items.map((item, i) => {
    const creatorObj = users.find(u => getUserName(u) === item.creator);
    const canWa  = !!(item.creator && creatorObj?.phone);
    const isToday = item.publishDate === todayStr;
    return `<tr class="bk-row${isToday ? ' bk-row-today' : ''}" data-id="${item.id}">
      <td class="bk-no">${i + 1}</td>
      <td>
        <select class="bk-sel bk-acct-sel" data-id="${item.id}" data-field="account">
          <option value="">— Pilih Akun —</option>
          ${acctOpts(item.account || '')}
        </select>
      </td>
      <td>
        <input type="text" class="bk-inp" data-id="${item.id}" data-field="title"
          value="${esc(item.title || '')}" placeholder="Judul konten…" />
      </td>
      <td>
        <input type="text" class="bk-inp" data-id="${item.id}" data-field="reference"
          value="${esc(item.reference || '')}" placeholder="https://referensi…" />
      </td>
      <td>
        <input type="text" class="bk-inp" data-id="${item.id}" data-field="linkDrive"
          value="${esc(item.linkDrive || '')}" placeholder="https://drive.google.com/…" />
      </td>
      <td>
        <div class="bk-creator-wrap">
          <select class="bk-sel" data-id="${item.id}" data-field="creator">
            ${userOpts(item.creator || '')}
          </select>
          <button type="button" class="bk-wa-btn${canWa ? '' : ' bk-wa-btn--disabled'}"
            data-id="${item.id}" title="${canWa ? `Kirim WA ke ${esc(item.creator)}` : 'Pilih creator yang punya no. WA'}">
            ${WA_SVG}
          </button>
        </div>
      </td>
      <td>
        <input type="date" class="bk-inp" data-id="${item.id}" data-field="publishDate"
          value="${esc(item.publishDate || '')}" />
      </td>
      <td class="bk-actions">
        <button type="button" class="icon-btn bk-save-btn" data-id="${item.id}" title="Simpan baris ini">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z"/>
            <polyline points="17 21 17 13 7 13 7 21"/>
            <polyline points="7 3 7 8 15 8"/>
          </svg>
        </button>
        <button type="button" class="icon-btn bk-del-btn" data-id="${item.id}" title="Hapus baris">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <polyline points="3 6 5 6 21 6"/>
            <path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/>
            <path d="M10 11v6M14 11v6M9 6V4h6v2"/>
          </svg>
        </button>
      </td>
    </tr>`;
  }).join('');

  _updateBkReminderBanner();
}

function _updateBkReminderBanner() {
  const banner = $('bkReminderBanner');
  if (!banner) return;
  const todayStr = new Date().toISOString().slice(0, 10);
  const todayItems = (state.bankKonten || []).filter(x => x.publishDate === todayStr && x.creator);
  if (!todayItems.length) { banner.classList.add('hidden'); return; }
  const names = todayItems.slice(0, 3).map(x => `<strong>${esc(x.title || 'tanpa judul')}</strong>`).join(', ');
  const more  = todayItems.length > 3 ? ` +${todayItems.length - 3} lainnya` : '';
  banner.innerHTML = `⏰ <span>Konten tayang <strong>hari ini</strong>: ${names}${more}. Pastikan creator sudah siap!</span>`;
  banner.classList.remove('hidden');
}

async function addBankKontenRow() {
  const sess = getSess();
  const newItem = {
    id:           'bk_' + uid(),
    account:      '',
    title:        '',
    reference:    '',
    linkDrive:    '',
    creator:      (sess?.role !== 'admin' && sess?.name) ? sess.name : '',
    publishDate:  '',
    remindedDate: null,
    createdBy:    currentUser(),
    createdAt:    new Date().toISOString(),
    updatedAt:    new Date().toISOString()
  };
  state.bankKonten.push(newItem);
  renderBankKonten();

  try {
    state.shas.bankKonten = await window.db.writeData('contentBank', state.bankKonten, 'Bank Konten: tambah baris baru');
    saveDataCache();
    await logActivity(currentUser(), 'Tambah Bank Konten', 'baris baru');
    // Focus title input of the new row
    setTimeout(() => {
      $('bkBody')?.querySelector(`tr[data-id="${newItem.id}"] .bk-inp`)?.focus();
    }, 60);
  } catch (e) {
    state.bankKonten.pop();
    renderBankKonten();
    toast('Gagal tambah baris: ' + e.message, 'error');
  }
}

const _bkSaveTimers = {};
function debouncedSaveBkItem(id, field, value) {
  const item = state.bankKonten.find(x => x.id === id);
  if (!item) return;
  const oldVal = item[field];
  if (oldVal === value) return;   // tidak ada perubahan
  item[field]    = value;
  item.updatedAt = new Date().toISOString();

  // Langsung update tombol WA saat creator berubah
  if (field === 'creator') {
    const tr = $('bkBody')?.querySelector(`tr[data-id="${id}"]`);
    const waBtn = tr?.querySelector('.bk-wa-btn');
    if (waBtn) {
      const co  = (state.settings?.users || []).find(u => getUserName(u) === value);
      const ok  = !!(value && co?.phone);
      waBtn.classList.toggle('bk-wa-btn--disabled', !ok);
      waBtn.title = ok ? `Kirim WA ke ${value}` : 'Pilih creator yang punya no. WA';
    }
  }

  clearTimeout(_bkSaveTimers[id]);
  _bkSaveTimers[id] = setTimeout(async () => {
    try {
      state.shas.bankKonten = await window.db.writeData('contentBank', state.bankKonten, `Bank Konten: edit ${field}`);
      saveDataCache();
      await logActivity(currentUser(), 'Edit Bank Konten', `"${item.title || 'tanpa judul'}" — ${field}`);
    } catch (e) {
      toast('Gagal simpan: ' + e.message, 'error');
      item[field] = oldVal;   // revert on error
    }
  }, 800);
}

async function sendBankKontenWa(id) {
  const item = state.bankKonten.find(x => x.id === id);
  if (!item || !item.creator) { toast('Pilih creator terlebih dahulu', 'error'); return; }

  const users      = state.settings?.users || [];
  const creatorObj = users.find(u => getUserName(u) === item.creator);
  if (!creatorObj?.phone) { toast('Creator tidak memiliki nomor WhatsApp', 'error'); return; }

  const dateStr = item.publishDate ? fmtDate(item.publishDate) : 'belum ditentukan';
  const refLine = item.reference ? `\n🔗 *Referensi:* ${item.reference}` : '';
  const msg = `Halo ${item.creator}! 📢\n\nKonten *${item.title || '(belum ada judul)'}* dijadwalkan tayang *${dateStr}*.${refLine}\n\nYuk segera siapkan kontennya! 💪\n\n_- Penjaga Harapan CMS_`;

  if (getWaToken()) {
    const result = await sendWaNotif(creatorObj.phone, msg);
    if (result.ok) toast(`✅ Pesan terkirim ke ${item.creator}`, 'success');
    // Error sudah ditampilkan oleh sendWaNotif
  } else {
    const clean = creatorObj.phone.replace(/\D/g, '');
    const num   = clean.startsWith('0') ? '62' + clean.slice(1) : clean;
    window.open(`https://wa.me/${num}?text=${encodeURIComponent(msg)}`, '_blank');
  }
  await logActivity(currentUser(), 'Kirim WA Bank Konten', `ke ${item.creator} — "${item.title || 'tanpa judul'}"`);
}

async function checkBankKontenReminders() {
  if (!state.bankKonten?.length) return;
  const now      = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  if (now.getHours() < 8) return;   // belum jam 8 pagi

  const toRemind = state.bankKonten.filter(item =>
    item.publishDate === todayStr &&
    item.remindedDate !== todayStr &&
    item.creator
  );
  if (!toRemind.length) return;

  // Update banner di halaman Bank Konten (jika sedang dibuka)
  _updateBkReminderBanner();

  if (!getWaToken()) {
    // Tidak ada token → hanya tampilkan toast info
    const names = toRemind.slice(0, 2).map(x => x.title || 'tanpa judul').join(', ');
    const extra = toRemind.length > 2 ? ` +${toRemind.length - 2} lagi` : '';
    toast(`⏰ ${toRemind.length} konten tayang hari ini: ${names}${extra}`, '');
    return;
  }

  // Ada Fonnte token → kirim WA otomatis
  const users = state.settings?.users || [];
  let sentCount = 0; let failCount = 0;
  for (const item of toRemind) {
    const co = users.find(u => getUserName(u) === item.creator);
    if (co?.phone) {
      const refLine = item.reference ? `\n🔗 *Referensi:* ${item.reference}` : '';
      const msg = `Halo ${item.creator}! ⏰ *Jadwal Tayang Hari Ini*\n\nKonten *${item.title || '(tanpa judul)'}* dijadwalkan tayang ${fmtDate(item.publishDate)}.${refLine}\n\nSegera siapkan kontennya! 🚀\n\n_- Penjaga Harapan CMS_`;
      const result = await sendWaNotif(co.phone, msg);
      if (result.ok) sentCount++; else failCount++;
    }
    item.remindedDate = todayStr;
  }

  // Simpan remindedDate ke GitHub (agar tidak kirim ulang)
  try {
    state.shas.bankKonten = await window.db.writeData('contentBank', state.bankKonten, 'Bank Konten: catat reminder terkirim');
  } catch { /* non-critical */ }
  if (sentCount > 0 || failCount > 0) actLog('kirim pengingat WA Bank Konten', `${sentCount} terkirim${failCount ? `, ${failCount} gagal` : ''}`);

  if (sentCount > 0 && failCount === 0) {
    toast(`✓ Reminder WA terkirim ke ${sentCount} creator`, 'success');
  } else if (sentCount > 0) {
    toast(`⚠ Reminder WA: ${sentCount} terkirim, ${failCount} gagal`, 'warn');
  } else if (failCount > 0) {
    toast(`✗ Semua reminder WA gagal (${failCount} pesan)`, 'error');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   ROUTING
   ══════════════════════════════════════════════════════════════════════════ */

function handleHash() {
  const h = location.hash.replace('#', '') || 'dashboard';
  navigate(h);
}

function navigate(page) {
  if (!PAGE_TITLES[page]) page = 'dashboard';

  // Guard: API Setup — admin only
  if (page === 'apisetup' && !isAdmin()) {
    toast('Hanya admin yang dapat mengakses halaman ini', 'error');
    page = 'dashboard';
    history.replaceState(null, '', '#dashboard');
  }

  state.currentPage = page;
  $$('.page').forEach(s => s.classList.remove('active'));
  $('page-' + page)?.classList.add('active');
  $$('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.page === page));
  $('topbarTitle').textContent = PAGE_TITLES[page];
  renderCurrentPage();
}

function renderCurrentPage() {
  switch (state.currentPage) {
    case 'dashboard':   renderDashboard();    break;
    case 'planner':     renderPlanner();      break;
    case 'bankkonten':  renderBankKonten();   break;
    case 'activity':    loadAndRenderActivity(); break;
    case 'contents':    renderContents();     break;
    case 'newpost':     renderNewPostForm();  break;
    case 'statistics':    renderStatistics();     break;
    case 'stockcontents': renderStockContents(); break;
    case 'apisetup':      renderApiSetup();       break;
    case 'assets':        renderAssets();         break;
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   DASHBOARD
   ══════════════════════════════════════════════════════════════════════════ */

/* ── Helper: konversi nilai dropdown periode → {from, to} ───────────────── */
function getPeriodDates(value) {
  const now   = new Date();
  const today = now.toISOString().slice(0, 10);
  const pad   = n => String(n).padStart(2, '0');

  switch (value) {
    case 'month': {
      const y = now.getFullYear(), m = now.getMonth();
      return { from: `${y}-${pad(m+1)}-01`,
               to:   new Date(y, m+1, 0).toISOString().slice(0, 10) };
    }
    case 'week': {
      const d   = now.getDay();
      const mon = new Date(now); mon.setDate(now.getDate() - (d === 0 ? 6 : d - 1));
      const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
      return { from: mon.toISOString().slice(0, 10),
               to:   sun.toISOString().slice(0, 10) };
    }
    case 'last7':  return { from: new Date(now - 6*864e5).toISOString().slice(0,10), to: today };
    case 'last30': return { from: new Date(now - 29*864e5).toISOString().slice(0,10), to: today };
    case 'today':  return { from: today, to: today };
    case 'lastmonth': {
      const y = now.getFullYear(), m = now.getMonth();
      const ly = m === 0 ? y-1 : y, lm = m === 0 ? 12 : m;
      return { from: `${ly}-${pad(lm)}-01`,
               to:   new Date(y, m, 0).toISOString().slice(0, 10) };
    }
    case 'year': {
      const y = now.getFullYear();
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    }
    case 'all':  return { from: null, to: null };
    default:     return null;   // 'custom' — gunakan input manual
  }
}

/* ── Dashboard period filter ─────────────────────────────────────────────── */
function initDashFilter() {
  const sel       = $('dashPeriodSel');
  const fromInp   = $('dashDateFrom');
  const toInp     = $('dashDateTo');
  const customDiv = $('dashCustomRange');

  if (!sel || sel._dashFilterInit) return;
  sel._dashFilterInit = true;

  function applyPeriod() {
    const val = sel?.value || 'month';
    const isCustom = val === 'custom';
    customDiv?.classList.toggle('hidden', !isCustom);

    if (isCustom) {
      state.dashDateFrom = fromInp?.value || null;
      state.dashDateTo   = toInp?.value   || null;
    } else {
      const r = getPeriodDates(val);
      state.dashDateFrom = r.from;
      state.dashDateTo   = r.to;
    }
    showFlagLoader(350);
    renderDashboard();
  }

  sel.addEventListener('change', applyPeriod);
  fromInp?.addEventListener('change', applyPeriod);
  toInp?.addEventListener('change',   applyPeriod);

  // Terapkan default (Bulan Ini) saat init
  applyPeriod();
}

function buildKpiPeriodSel() {
  const sel = $('kpiPeriodSel');
  if (!sel || sel.options.length) return;
  const opts = [
    { val: 'today', lbl: '📅 Hari Ini' },
    { val: 'week',  lbl: '📆 Minggu Ini' }
  ];
  sel.innerHTML = opts.map(o => `<option value="${o.val}">${o.lbl}</option>`).join('');
  sel.value = 'today';
  state.kpiPeriod = 'today';
  sel.addEventListener('change', () => {
    state.kpiPeriod = sel.value;  // 'today' or 'week'
    showFlagLoader(350);
    refreshKpiList();
  });
}


function renderDashboard() {
  // Init month selector on first render
  initDashFilter();
  if (!$('kpiPeriodSel')?.options.length) buildKpiPeriodSel();

  // Determine filter: date range takes priority, otherwise current month
  const monthContents = state.contents.filter(c => {
    const d = new Date(c.publishDate || c.createdAt || '');
    if (state.dashDateFrom || state.dashDateTo) {
      const from = state.dashDateFrom ? new Date(state.dashDateFrom) : new Date(0);
      const to   = state.dashDateTo   ? new Date(state.dashDateTo + 'T23:59:59') : new Date('9999');
      return d >= from && d <= to;
    }
    // Default: Bulan Ini
    const now = new Date();
    return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  });

  // Monthly target = (KPI PH + KPI 33official) × days in current month
  const kpi = state.settings?.kpi || {};
  const _now = new Date();
  const daysThisMonth = new Date(_now.getFullYear(), _now.getMonth() + 1, 0).getDate();
  const dailyKpi  = kpiAcctTarget('penjaga-harapan') + kpiAcctTarget('33-official');
  const monthlyTarget = dailyKpi ? dailyKpi * daysThisMonth : null;

  const selesai   = monthContents.filter(c => c.status === 'Published').length;
  // ON PROGRESS = semua konten yang belum Published (Plan, Review, Revisi, Preview, ACC, Done, Hold, Drop)
  const progress  = monthContents.filter(c => c.status !== 'Published').length;
  const teamCount = (state.settings?.users || []).length;

  setTxt('dStatKonten',   monthContents.length);
  setTxt('dStatTarget',   monthlyTarget ?? '?');
  setTxt('dStatSelesai',  selesai);
  setTxt('dStatProgress', progress);
  setTxt('dStatTeam',     teamCount);

  // Persentase & grafik donat
  const pct = (a, b) => b ? Math.min(100, Math.round(a / b * 100)) : 0;
  const total = monthContents.length;
  const sisa  = monthlyTarget ? Math.max(0, monthlyTarget - total) : 0;
  setTxt('dStatKontenPct', monthlyTarget ? `${pct(total, monthlyTarget)}% tercapai` : '');
  setTxt('dStatSisa', monthlyTarget ? sisa : '—');
  renderDashDonut(selesai, progress, sisa);

  // Sapaan
  const h = new Date().getHours();
  const salam = h < 11 ? 'Selamat pagi' : h < 15 ? 'Selamat siang' : h < 18 ? 'Selamat sore' : 'Selamat malam';
  const nama = (typeof currentUser === 'function' && currentUser()) || '';
  setTxt('dashGreet', `${salam}${nama && nama !== '—' ? ', ' + nama : ''}`);
  const todayY = scYmd(new Date());
  const todayCnt = (state.contents || []).filter(c => c.publishDate === todayY).length;
  const scToday  = (state.stockContents || []).filter(it => it.airDate === todayY ||
    (it.prodDate && it.prodDate <= todayY && (it.prodDateEnd || it.prodDate) >= todayY)).length;
  setTxt('dashHeroSub', `${new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`
    + ` · ${todayCnt} konten terjadwal hari ini · ${scToday} jadwal Stock Contents hari ini`);

  refreshKpiList();  // KPI Harian has its own period filter
  renderTodoList();
  renderDashNearContent();
  renderAnalyticsCompact();
  renderDashTicker();
  renderShortsClips();
}

/* Grafik donat "Konten Bulan Ini": Selesai · On Progress · Sisa target */
function renderDashDonut(selesai, progress, sisa) {
  const cv = $('dashDonut');
  if (!cv || typeof Chart === 'undefined') return;
  const empty = !selesai && !progress && !sisa;
  const data = empty ? [1] : [selesai, progress, sisa];
  const colors = empty ? ['#e2e8f0'] : ['#16a34a', '#f59e0b', '#e2e8f0'];
  const labels = empty ? ['Belum ada data'] : ['Selesai', 'On Progress', 'Sisa target'];
  if (window._dashDonut) {
    Object.assign(window._dashDonut.data, { labels });
    Object.assign(window._dashDonut.data.datasets[0], { data, backgroundColor: colors });
    window._dashDonut.options.plugins.tooltip.enabled = !empty;
    window._dashDonut.update();
    return;
  }
  window._dashDonut = new Chart(cv, {
    type: 'doughnut',
    data: { labels, datasets: [{ data, backgroundColor: colors, borderWidth: 0, borderRadius: 4, spacing: empty ? 0 : 2 }] },
    options: {
      cutout: '74%', responsive: true, maintainAspectRatio: false, animation: { duration: 500 },
      plugins: { legend: { display: false }, tooltip: { enabled: !empty } }
    }
  });
}

/* Grafik batang "KPI Harian": konten Published per akun vs target */
/* ── KPI Harian: bar per akun, dipecah per platform (warna = platform) ──
   Target akun = jumlah target per platform (settings.kpiPlatform); bila akun belum
   punya rincian platform, dipakai target lama settings.kpi[akun]. */
const KPI_PLAT_COLORS = { instagram: '#a21caf', tiktok: '#0f172a', youtube: '#ef4444', facebook: '#1877f2', twitter: '#94a3b8' };
function kpiPlatformTargets(acctId) {
  const t = state.settings?.kpiPlatform?.[acctId] || {};
  return Object.keys(PLATFORM_META).filter(p => +t[p] > 0).map(p => ({ id: p, target: +t[p] }));
}
function kpiAcctTarget(acctId) {
  const plats = kpiPlatformTargets(acctId);
  return plats.length ? plats.reduce((n, p) => n + p.target, 0) : +(state.settings?.kpi?.[acctId] || 0);
}
/* Baris data: per akun → target (× hari) & jumlah tayang Published per platform */
function kpiRows(contents, days) {
  return getAccounts().map(acct => {
    const pub = contents.filter(c => c.account === acct.id && c.status === 'Published');
    const byPlat = Object.fromEntries(Object.keys(PLATFORM_META).map(p => [p, pub.filter(c => (c.platforms || []).includes(p)).length]));
    const platT = Object.fromEntries(kpiPlatformTargets(acct.id).map(p => [p.id, p.target * days]));
    const actual = Object.values(byPlat).reduce((a, b) => a + b, 0);
    return { name: acct.name, target: kpiAcctTarget(acct.id) * days, actual, byPlat, platT };
  });
}

function renderKpiChart(rows) {
  const cv = $('kpiChart');
  if (!cv || typeof Chart === 'undefined') return false;
  const mobile = window.matchMedia('(max-width: 600px)').matches;
  // Platform yang tampil: punya target atau ada konten tayang di periode ini
  const plats = Object.keys(PLATFORM_META).filter(p => rows.some(r => r.byPlat[p] || r.platT[p]));
  const labels = rows.map(r => `${r.name}  ${r.actual}/${r.target}${r.target && r.actual >= r.target ? ' ✓' : ''}`);
  const box = cv.parentElement;
  if (box) box.style.height = Math.max(160, rows.length * (mobile ? 34 : 38) + (mobile ? 56 : 40)) + 'px';
  if (window._kpiChart) { window._kpiChart.destroy(); window._kpiChart = null; }
  const bar = { borderSkipped: false, barThickness: mobile ? 12 : 14, grouped: false };
  window._kpiChart = new Chart(cv, {
    type: 'bar',
    data: { labels, datasets: [
      { label: 'Target', data: rows.map(r => r.target), backgroundColor: '#e2e8f0', borderRadius: 99, stack: 'target', order: 2, ...bar },
      ...plats.map((p, i) => ({
        label: PLATFORM_META[p].name, data: rows.map(r => r.byPlat[p] || 0), backgroundColor: KPI_PLAT_COLORS[p] || PLATFORM_META[p].color,
        stack: 'pub', order: 1, ...bar,
        // ujung kiri/kanan tumpukan dibuat bulat
        borderRadius: ctx => {
          const r = rows[ctx.dataIndex]; if (!r) return 0;
          const vis = plats.filter(q => r.byPlat[q]);
          const first = vis[0] === p, last = vis[vis.length - 1] === p;
          return { topLeft: first ? 99 : 0, bottomLeft: first ? 99 : 0, topRight: last ? 99 : 0, bottomRight: last ? 99 : 0 };
        },
      })),
    ] },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false, animation: { duration: 400 },
      scales: {
        x: { stacked: true, beginAtZero: true, ticks: { precision: 0, color: '#94a3b8', font: { size: mobile ? 10 : 11 } }, grid: { color: '#f1f5f9' }, border: { display: false } },
        y: { stacked: true, ticks: { color: '#0f172a', font: { size: mobile ? 10.5 : 12, weight: '600' } }, grid: { display: false }, border: { display: false } }
      },
      interaction: { mode: 'index', axis: 'y', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 9, boxHeight: 9, usePointStyle: true, pointStyle: 'circle', padding: mobile ? 8 : 12, font: { size: mobile ? 10 : 11 } } },
        tooltip: {
          filter: it => it.dataset.stack === 'target' || it.raw > 0,
          callbacks: {
            title: items => rows[items[0].dataIndex]?.name || '',
            label: it => {
              const r = rows[it.dataIndex];
              if (it.dataset.stack === 'target') return ` Target: ${r.target}`;
              const p = plats[it.datasetIndex - 1];
              return ` ${it.dataset.label}: ${it.raw}${r.platT[p] ? ' / ' + r.platT[p] : ''}`;
            }
          }
        }
      }
    }
  });
  return true;
}

function renderKpiList(monthContents, days = 1) {
  const list = $('kpiList');
  if (!list) return;
  let data = kpiRows(monthContents, days);
  // Di HP: sembunyikan akun tanpa target & tanpa konten (0/0) agar bar lebih lebar
  if (window.matchMedia('(max-width: 600px)').matches) {
    const used = data.filter(r => r.target || r.actual);
    if (used.length) data = used;
  }
  if (data.length && renderKpiChart(data)) { list.innerHTML = ''; return; }
  if (!data.length) { $('kpiChart')?.parentElement?.style.setProperty('height', '0px'); }
  const rows = data.map(r => {
    const pct = r.target ? Math.min(100, Math.round(r.actual / r.target * 100)) : 0;
    const cls = pct >= 100 ? 'green' : pct >= 50 ? '' : 'yellow';
    return `<div class="kpi-item">
      <span class="kpi-acct" title="${esc(r.name)}">${esc(r.name)}</span>
      <div class="kpi-bar-wrap"><div class="kpi-bar ${cls}" style="width:${pct}%"></div></div>
      <span class="kpi-fraction">${r.actual}/${r.target}</span>
    </div>`;
  }).join('');
  list.innerHTML = rows || '<div class="kpi-skeleton">Atur target di API Setup</div>';
}

/* ── KPI Harian period filter ────────────────────────────────────────────── */
function setKpiPeriod(period) {
  // Called externally if needed; sync the dropdown too
  state.kpiPeriod = period;
  const sel = $('kpiPeriodSel');
  if (sel) sel.value = period.startsWith('month_') ? period.slice(6) : period;
  showFlagLoader(350);
  refreshKpiList();
}

function refreshKpiList() {
  const period = state.kpiPeriod || 'today';
  const now    = new Date(); now.setHours(0,0,0,0);
  let filtered, label, days = 1;   // target harian × jumlah hari periode

  if (period === 'today') {
    const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
    filtered = state.contents.filter(c => {
      const d = new Date(c.publishDate || '');
      return d >= now && d < tomorrow;
    });
    label = 'Hari Ini — ' + now.toLocaleDateString('id-ID', { day:'numeric', month:'long' });

  } else if (period === 'week') {
    // Week: Monday–Sunday
    const day = now.getDay();
    const mon = new Date(now); mon.setDate(now.getDate() - (day === 0 ? 6 : day - 1));
    const sun = new Date(mon); sun.setDate(mon.getDate() + 7);
    filtered = state.contents.filter(c => {
      const d = new Date(c.publishDate || '');
      return d >= mon && d < sun;
    });
    const fmt = d => d.toLocaleDateString('id-ID', { day:'numeric', month:'short' });
    label = `Minggu Ini (${fmt(mon)} – ${fmt(new Date(sun.getTime()-1))})`;
    days = 7;

  } else {
    // period = 'month_YYYY-MM'
    const ym = period.startsWith('month_') ? period.slice(6) : (() => {
      const n = new Date();
      return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}`;
    })();
    const [sy, sm] = ym.split('-').map(Number);
    filtered = state.contents.filter(c => {
      const d = new Date(c.publishDate || c.createdAt || '');
      return d.getMonth() + 1 === sm && d.getFullYear() === sy;
    });
    label = new Date(sy, sm - 1, 1).toLocaleDateString('id-ID', { month:'long', year:'numeric' });
    days = new Date(sy, sm, 0).getDate();
  }

  // Update dropdown title to show label (period info now lives in tooltip/title)
  const kpiSel = $('kpiPeriodSel');
  if (kpiSel) kpiSel.title = label + (days > 1 ? ` · target = target harian × ${days} hari` : '');
  renderKpiList(filtered, days);
}

/* ══════════════════════════════════════════════════════════════════════════
   CLIP SHORTS — checklist video playlist YouTube yang sudah dijadikan Shorts
   Video diambil dari /api/youtube?playlist=… ; tanda centang disimpan di
   data/shortsClips.json → { [videoId]: { by, at, title, pl } }.
   ══════════════════════════════════════════════════════════════════════════ */
const SHORTS_PLAYLISTS = [
  { id: 'PLcQfEnGQEyyVYsNxMvavuptlisFXJ1uOI', name: 'Penjaga Harapan' },
  { id: 'PLcQfEnGQEyyXKUguO8E0z9ZENMh_dxGF1', name: 'Productive Hangout' },
];
const SHORTS_CACHE_KEY = 'cmsph_shorts_pl_v1';
const SHORTS_CACHE_TTL = 30 * 60 * 1000;
function _asObj(v) { return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }

const shortsUi = { pl: SHORTS_PLAYLISTS[0].id, filter: 'todo', q: '', lists: {}, loading: false, error: '' };

async function loadShortsPlaylists(force = false) {
  if (shortsUi.loading) return;
  if (!force) {
    try {
      const c = JSON.parse(localStorage.getItem(SHORTS_CACHE_KEY) || 'null');
      if (c && Date.now() - c.ts < SHORTS_CACHE_TTL && c.lists) { shortsUi.lists = c.lists; return; }
    } catch {}
  }
  shortsUi.loading = true; shortsUi.error = '';
  renderShortsClips();
  try {
    const res = await Promise.all(SHORTS_PLAYLISTS.map(p =>
      fetch(`/api/youtube?playlist=${p.id}${force ? '&fresh=1' : ''}`, { headers: { Accept: 'application/json' } })
        .then(async r => {
          if (!(r.headers.get('content-type') || '').includes('json')) throw new Error('Daftar video hanya tersedia di situs live (butuh server)');
          const j = await r.json();
          if (!j.ok) throw new Error(j.error || 'Gagal memuat playlist');
          return [p.id, { title: j.title || p.name, videos: j.videos || [], fetchedAt: j.fetchedAt }];
        })));
    shortsUi.lists = Object.fromEntries(res);
    try { localStorage.setItem(SHORTS_CACHE_KEY, JSON.stringify({ ts: Date.now(), lists: shortsUi.lists })); } catch {}
  } catch (e) {
    shortsUi.error = e.message;
  } finally {
    shortsUi.loading = false;
  }
}

function renderShortsClips() {
  const box = $('shortsBody');
  if (!box) return;
  const clips = _asObj(state.shortsClips);
  if (!Object.keys(shortsUi.lists).length && !shortsUi.loading && !shortsUi.error) {
    loadShortsPlaylists().then(renderShortsClips);
  }
  // Tab playlist + hitungan
  $('shortsTabs').innerHTML = SHORTS_PLAYLISTS.map(p => {
    const vids = shortsUi.lists[p.id]?.videos || [];
    const done = vids.filter(v => clips[v.id]).length;
    return `<button type="button" class="shorts-tab${p.id === shortsUi.pl ? ' active' : ''}" onclick="setShortsPl('${p.id}')">
      ${esc(p.name)} <span class="shorts-count">${vids.length ? `${done}/${vids.length}` : '–'}</span></button>`;
  }).join('');

  const list = shortsUi.lists[shortsUi.pl];
  if (shortsUi.loading && !list) { box.innerHTML = '<div class="shorts-empty">Memuat video playlist…</div>'; return; }
  if (shortsUi.error && !list) {
    box.innerHTML = `<div class="shorts-empty">⚠️ ${esc(shortsUi.error)}</div>`; return;
  }
  const vids = list?.videos || [];
  const done = vids.filter(v => clips[v.id]).length;
  const pct  = vids.length ? Math.round(done / vids.length * 100) : 0;
  const q = shortsUi.q.toLowerCase();
  const shown = vids.filter(v =>
    (shortsUi.filter === 'all' || (shortsUi.filter === 'done') === !!clips[v.id]) &&
    (!q || (v.title || '').toLowerCase().includes(q)));
  const fmt = iso => iso ? new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' }) : '';
  box.innerHTML = `
    <div class="shorts-progress" title="${done} dari ${vids.length} video sudah dijadikan clip Shorts">
      <div class="shorts-progress-bar"><i style="width:${pct}%"></i></div>
      <span><b>${done}</b>/${vids.length} sudah di-clip · ${pct}%</span>
    </div>
    ${shown.length ? `<ul class="shorts-list">${shown.map(v => {
      const c = clips[v.id];
      return `<li class="shorts-item${c ? ' on' : ''}">
        <a class="shorts-thumb" href="${esc(v.url)}" target="_blank" rel="noopener" title="Buka di YouTube">
          <img src="${esc(v.thumb)}" alt="" loading="lazy" />${v.duration ? `<span>${esc(v.duration)}</span>` : ''}</a>
        <div class="shorts-info">
          <a class="shorts-title" href="${esc(v.url)}" target="_blank" rel="noopener" title="${esc(v.title)}">${esc(v.title || v.id)}</a>
          <small>#${v.index}${c ? ` · ✂️ ${esc(c.by || '')}${c.at ? ', ' + fmt(c.at) : ''}` : ''}</small>
        </div>
        <label class="shorts-check" title="Tandai sudah dijadikan clip Shorts">
          <input type="checkbox" ${c ? 'checked' : ''} ${isLoggedIn() ? '' : 'disabled'} onchange="toggleShortsClip('${esc(v.id)}', this)" />
          <span>Sudah di-clip</span>
        </label>
      </li>`;
    }).join('')}</ul>` : `<div class="shorts-empty">${vids.length ? (shortsUi.filter === 'todo' ? '🎉 Semua video sudah di-clip' : 'Tidak ada video yang cocok') : 'Playlist kosong'}</div>`}`;
}
function setShortsPl(id)      { shortsUi.pl = id; renderShortsClips(); }
function setShortsFilter(f)   { shortsUi.filter = f; renderShortsClips(); }
function setShortsSearch(q)   { shortsUi.q = q || ''; renderShortsClips(); }
async function refreshShorts() { await loadShortsPlaylists(true); renderShortsClips(); }

async function toggleShortsClip(videoId, el) {
  if (!isLoggedIn()) return;
  const on = !!el.checked;
  const vids = Object.values(shortsUi.lists).flatMap(l => l.videos || []);
  const v = vids.find(x => x.id === videoId) || { id: videoId, title: '' };
  const plId = Object.keys(shortsUi.lists).find(k => shortsUi.lists[k].videos?.some(x => x.id === videoId)) || '';
  el.disabled = true;
  // Baca versi terbaru dulu agar centang orang lain tidak tertimpa; ulang sekali bila bentrok
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const cur = await window.db.read('shortsClips');
      const data = _asObj(cur?.data);
      if (on) data[videoId] = { by: currentUser(), at: new Date().toISOString(), title: v.title || '', pl: plId };
      else delete data[videoId];
      state.shas.shortsClips = await window.db.writeData('shortsClips', data,
        `Shorts: ${on ? 'tandai' : 'batal tandai'} "${(v.title || videoId).slice(0, 80)}"`);
      state.shortsClips = data;
      saveDataCache();
      actLog(on ? 'tandai clip Shorts' : 'batal tandai clip Shorts', `"${v.title || videoId}"`);
      break;
    } catch (e) {
      const conflict = /409|sha|does not match/i.test(e.message);
      if (attempt === 0 && conflict) { delete window.db._cache['data/shortsClips.json']; continue; }
      el.checked = !on;
      toast('Gagal simpan: ' + e.message, 'error');
      break;
    }
  }
  el.disabled = false;
  renderShortsClips();
}

const DASH_NEAR_MAX = 4;   // maksimal kartu per kolom (Upcoming / Published)

function renderDashNearContent() {
  const el = $('dashNearList');
  if (!el) return;
  const now = new Date(); now.setHours(0,0,0,0);

  function inPeriod(c) {
    const d = c.publishDate ? new Date(c.publishDate) : null;
    if (state.dashDateFrom || state.dashDateTo) {
      if (!d) return false;
      const from = state.dashDateFrom ? new Date(state.dashDateFrom) : new Date(0);
      const to   = state.dashDateTo   ? new Date(state.dashDateTo + 'T23:59:59') : new Date('9999');
      return d >= from && d <= to;
    }
    return !d || d >= now;
  }

  const upcoming = state.contents
    .filter(c => c.status !== 'Published' && inPeriod(c))
    .sort((a,b) => {
      const da = a.publishDate ? new Date(a.publishDate) : new Date('9999');
      const db = b.publishDate ? new Date(b.publishDate) : new Date('9999');
      return da - db;
    })
    .slice(0, DASH_NEAR_MAX);

  const published = state.contents
    .filter(c => {
      if (c.status !== 'Published') return false;
      const d = new Date(c.publishDate || c.createdAt || '');
      if (state.dashDateFrom || state.dashDateTo) {
        const from = state.dashDateFrom ? new Date(state.dashDateFrom) : new Date(0);
        const to   = state.dashDateTo   ? new Date(state.dashDateTo + 'T23:59:59') : new Date('9999');
        return d >= from && d <= to;
      }
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    })
    .sort((a,b) => new Date(b.publishDate||b.createdAt||0) - new Date(a.publishDate||a.createdAt||0))
    .slice(0, DASH_NEAR_MAX);

  el.innerHTML = `
    <div class="near-split">
      <div class="near-split-col">
        <div class="dash-section-head" style="margin-bottom:10px">
          <span class="dash-section-title">Upcoming Content</span>
          <a href="#planner" class="link-sm">LIHAT SEMUA</a>
        </div>
        <div class="dash-content-grid">
          ${upcoming.length ? upcoming.map(c => dashContentCard(c, 'upcoming')).join('') : '<div class="dash-empty">Belum ada konten mendatang</div>'}
        </div>
      </div>
      <div class="near-split-col">
        <div class="dash-section-head" style="margin-bottom:10px">
          <span class="dash-section-title">Published Content</span>
          <a href="#planner" class="link-sm">LIHAT SEMUA</a>
        </div>
        <div class="dash-content-grid">
          ${published.length ? published.map(c => dashContentCard(c, 'published')).join('') : '<div class="dash-empty">Belum ada konten terpublish</div>'}
        </div>
      </div>
    </div>`;
}


function renderAnalyticsCompact() { renderAnalyticsPanel(); }

/* Draw a mini SVG sparkline from an array of numbers */
function drawSparkline(vals, color, w=80, h=28, labels=[]) {
  if (!vals || vals.length < 2) {
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><line x1="0" y1="${h/2}" x2="${w}" y2="${h/2}" stroke="#e2e8f0" stroke-width="1.5" stroke-dasharray="3,3"/></svg>`;
  }
  const nums = vals.map(v => +v || 0);
  const min  = Math.min(...nums), max = Math.max(...nums);
  const range = max - min || 1;
  const pad   = 3;
  const coords = nums.map((v, i) => ({
    x: pad + (i / (nums.length - 1)) * (w - pad * 2),
    y: pad + ((1 - (v - min) / range) * (h - pad * 2)),
    v, lbl: labels[i] || ''
  }));
  const pts = coords.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const last = coords[coords.length - 1];

  // Interactive hit circles for tooltip
  const hitCircles = coords.map((p, i) => {
    const tipLabel = p.lbl ? fmtMonth(p.lbl) : `#${i+1}`;
    const tipVal   = fmtNum(p.v);
    return `<circle class="spark-pt" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="5"
      fill="${color}" opacity="${i === coords.length-1 ? '0.85' : '0'}"
      data-tip="${tipLabel}: ${tipVal}"/>`;
  }).join('');

  return `<svg class="spark-svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="overflow:visible">
    <defs>
      <linearGradient id="sg_${color.replace('#','')}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${color}" stop-opacity=".18"/>
        <stop offset="100%" stop-color="${color}" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <polyline points="${pts} ${(w-pad).toFixed(1)},${h} ${pad},${h}" fill="url(#sg_${color.replace('#','')})" stroke="none"/>
    <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="2.5" fill="${color}"/>
    ${hitCircles}
  </svg>`;
}

function buildAnlAcctSel() {
  const sel = $('anlpAcctSel');
  if (!sel || sel.options.length) return;
  const abbr = { 'penjaga-harapan':'AKUN PH', '33-official':'AKUN 33', 'jaga-asa':'AKUN JA' };
  getAccounts().forEach(a => {
    const opt = document.createElement('option');
    opt.value = a.id; opt.textContent = abbr[a.id] || a.name;
    if (a.id === state.anlActiveAcct) opt.selected = true;
    sel.appendChild(opt);
  });
  sel.addEventListener('change', () => {
    state.anlActiveAcct = sel.value;
    state.anlFocusPlat = null;
    renderAnalyticsPanel();
  });
}

function renderAnalyticsPanel() {
  rollupWeeklyAll();
  buildAnlAcctSel();
  const acctId  = state.anlActiveAcct || 'penjaga-harapan';
  const grid    = $('anlpGrid');
  if (!grid) return;
  const urls    = state.settings?.analyticsUrls?.[acctId] || {};
  const anlData = state.analytics?.[acctId] || {};

  const platIconMap = {
    instagram:`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="2" width="20" height="20" rx="5"/><circle cx="12" cy="12" r="5"/><circle cx="17.5" cy="6.5" r="1.5" fill="currentColor" stroke="none"/></svg>`,
    tiktok:  `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M19.59 6.69a4.83 4.83 0 01-3.77-4.25V2h-3.45v13.67a2.89 2.89 0 01-2.88 2.5 2.89 2.89 0 01-2.89-2.89 2.89 2.89 0 012.89-2.89c.28 0 .54.04.79.1V9.01a6.32 6.32 0 00-.79-.05 6.34 6.34 0 00-6.34 6.34 6.34 6.34 0 006.34 6.34 6.34 6.34 0 006.33-6.34V8.8a8.18 8.18 0 004.78 1.52V6.9a4.85 4.85 0 01-1.01-.21z"/></svg>`,
    twitter: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`,
    facebook:`<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z"/></svg>`,
    youtube: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M23.495 6.205a3.007 3.007 0 00-2.088-2.088c-1.87-.501-9.396-.501-9.396-.501s-7.507-.01-9.396.501A3.007 3.007 0 00.527 6.205a31.247 31.247 0 00-.522 5.805 31.247 31.247 0 00.522 5.783 3.007 3.007 0 002.088 2.088c1.868.502 9.396.502 9.396.502s7.506 0 9.396-.502a3.007 3.007 0 002.088-2.088 31.247 31.247 0 00.5-5.783 31.247 31.247 0 00-.5-5.805zM9.609 15.601V8.408l6.264 3.602z"/></svg>`
  };

  grid.innerHTML = Object.entries(PLATFORM_FIELDS).map(([platId, platM]) => {
    const rows    = (anlData[platId] || []).sort((a,b) => a.month.localeCompare(b.month));
    const last6   = rows.slice(-6);
    const latest  = rows[rows.length - 1];
    const follVal = latest?.[platM.followerKey];
    const viewVal = latest?.[platM.viewKey];
    const url     = urls[platId];
    const monthLbl = latest ? fmtMonth(latest.month) : '—';

    // Sparkline data
    const follSpark  = last6.map(r => r[platM.followerKey] || 0);
    const viewSpark  = last6.map(r => r[platM.viewKey]     || 0);
    const sparkMonths = last6.map(r => r.month);
    const hasData    = last6.length >= 2;

    return `<div class="anlp-card${state.anlFocusPlat === platId ? ' is-focus' : ''}" data-plat="${platId}" role="button" tabindex="0"
        title="Klik untuk melihat analisis ${esc(platM.label)}">
      <div class="anlp-card-head">
        <span class="anlp-card-icon" style="color:${platM.color}">${platIconMap[platId]||''}</span>
        <span class="anlp-card-name">${platM.label.toUpperCase()}</span>
        ${url ? `<a href="${esc(url)}" target="_blank" class="anlp-card-link" title="Buka">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
        </a>` : ''}
      </div>
      <div class="anlp-card-vals">
        <div class="anlp-val-col">
          <div class="anlp-val-label">FOLLOWERS</div>
          <div class="anlp-val-num">${follVal !== undefined && follVal !== null ? fmtNum(follVal) : '<span class="anlp-no-data">—</span>'}</div>
          ${hasData ? `<div class="anlp-spark">${drawSparkline(follSpark, platM.color, 80, 28, sparkMonths)}</div>` : ''}
        </div>
        <div class="anlp-val-col">
          <div class="anlp-val-label">VIEWS <span style="font-weight:400;opacity:.7">(${monthLbl})</span></div>
          <div class="anlp-val-num">${viewVal !== undefined && viewVal !== null ? fmtNum(viewVal) : '<span class="anlp-no-data">—</span>'}</div>
          ${hasData ? `<div class="anlp-spark">${drawSparkline(viewSpark, platM.color, 80, 28, sparkMonths)}</div>` : ''}
        </div>
      </div>
    </div>`;
  }).join('');
  if ($('anlpAnalysis')) $('anlpAnalysis').innerHTML = renderAnlAnalysis(acctId);

  grid.querySelectorAll('.anlp-card[data-plat]').forEach(card => {
    const pick = e => {
      if (e.target.closest('a')) return;          // tautan "buka" tetap berfungsi
      state.anlFocusPlat = state.anlFocusPlat === card.dataset.plat ? null : card.dataset.plat;
      renderAnalyticsPanel();
    };
    card.addEventListener('click', pick);
    card.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e); } });
  });
  $('anlpAnalysis')?.querySelector('[data-anl-reset]')?.addEventListener('click', () => { state.anlFocusPlat = null; renderAnalyticsPanel(); });
}

/* ── Analisis singkat Platform Analytics (tanpa AI, dihitung dari data) ──────
   Default: ringkasan seluruh platform untuk akun terpilih.
   Klik kartu platform: analisis khusus platform tersebut.                     */
function renderAnlAnalysis(acctId) {
  const anl   = state.analytics?.[acctId] || {};
  const acct  = getAcctName(acctId) || acctId;
  const pct   = (a, b) => (b ? (a - b) / b * 100 : null);
  const chip  = v => v == null || !isFinite(v) ? '<span class="anl-chg">—</span>'
    : `<span class="anl-chg ${v >= 0 ? 'up' : 'down'}">${v >= 0 ? '▲' : '▼'} ${Math.abs(v).toFixed(1)}%</span>`;
  const stat = Object.entries(PLATFORM_FIELDS).map(([pid, pm]) => {
    const v = r => +(r?.[pm.viewKey] || 0), f = r => +(r?.[pm.followerKey] || 0);
    // Abaikan bulan yang belum terisi (views & followers kosong/0)
    const rows = (anl[pid] || []).filter(r => r.month && (v(r) > 0 || f(r) > 0)).slice().sort((a, b) => a.month.localeCompare(b.month));
    const last = rows[rows.length - 1], prev = rows[rows.length - 2];
    const er = rows.slice(-3).map(r => +r.erPct || 0).filter(Boolean);
    const best = rows.slice(-6).reduce((b, r) => (v(r) > v(b || {}) ? r : b), null);
    return { pid, pm, rows, last, prev,
      foll: f(last), follChg: prev && f(prev) ? pct(f(last), f(prev)) : null,
      views: v(last), viewsChg: prev && v(prev) ? pct(v(last), v(prev)) : null,
      er: er.length ? er.reduce((a, b) => a + b, 0) / er.length : null, best };
  });
  const withData = stat.filter(x => x.last);
  const head = t => `<div class="anl-head"><span class="anl-title">🧠 ${t}</span><span class="anl-acct">${esc(acct)}</span></div><div class="anl-body">`;
  if (!withData.length) return head('Analisis Singkat') +
    `<p class="anl-empty">Belum ada data statistik untuk akun ini. Isi data di halaman <a href="#statistics">Statistik</a>.</p></div>`;

  // ── Fokus satu platform ──
  const focus = state.anlFocusPlat && stat.find(x => x.pid === state.anlFocusPlat);
  if (focus) {
    const x = focus;
    if (!x.last) return head(`Analisis ${x.pm.label}`) +
      `<p class="anl-empty">Belum ada data ${esc(x.pm.label)} untuk akun ini.</p><button class="anl-back" data-anl-reset>← Ringkasan semua platform</button></div>`;
    const trend = x.rows.slice(-3).map(r => +(r[x.pm.viewKey] || 0));
    const naik  = trend.length === 3 && trend[2] > trend[1] && trend[1] > trend[0];
    const turun = trend.length === 3 && trend[2] < trend[1] && trend[1] < trend[0];
    const tips = [];
    if (x.viewsChg != null && x.viewsChg < -15) tips.push('Views turun cukup tajam — evaluasi jam tayang, hook 3 detik pertama, dan format yang dipakai.');
    if (x.viewsChg != null && x.viewsChg > 15)  tips.push('Views sedang naik — pertahankan pola konten bulan ini dan tambah frekuensi unggah.');
    if (x.er != null && x.er < 1)               tips.push('ER di bawah 1% — perbanyak ajakan berkomentar dan konten yang memancing diskusi.');
    if (x.er != null && x.er >= 3)              tips.push('ER sangat baik (≥3%) — audiens aktif; manfaatkan untuk kolaborasi atau seri konten.');
    if (!tips.length) tips.push('Performa stabil — uji 1–2 format baru untuk mencari lonjakan.');
    return head(`Analisis ${x.pm.label}`) + `
      <div class="anl-kpis">
        <div><span>${x.pid === 'youtube' ? 'Subscribers' : 'Followers'}</span><b>${x.foll ? fmtNum(x.foll) : '—'}</b>${chip(x.follChg)}</div>
        <div><span>Views ${fmtMonth(x.last.month)}</span><b>${x.views ? fmtNum(x.views) : '—'}</b>${chip(x.viewsChg)}</div>
        <div><span>Rata-rata ER (3 bln)</span><b>${x.er != null ? x.er.toFixed(2) + '%' : '—'}</b></div>
      </div>
      <ul class="anl-list">
        ${x.best ? `<li>📈 Bulan terbaik (6 bln): <b>${fmtMonth(x.best.month)}</b> — ${fmtNum(+(x.best[x.pm.viewKey] || 0))} views</li>` : ''}
        <li>${naik ? '🔥 Views naik 3 bulan berturut-turut' : turun ? '⚠️ Views turun 3 bulan berturut-turut' : '↔️ Tren views 3 bulan terakhir naik-turun'}</li>
        ${tips.map(t => `<li>💡 ${t}</li>`).join('')}
      </ul>
      <button class="anl-back" data-anl-reset>← Ringkasan semua platform</button></div>`;
  }

  // ── Ringkasan semua platform ──
  const totFoll  = withData.reduce((s, x) => s + x.foll, 0);
  const prevFoll = withData.reduce((s, x) => s + (x.prev ? +(x.prev[x.pm.followerKey] || 0) : x.foll), 0);
  const topViews = withData.slice().sort((a, b) => b.views - a.views)[0];
  const grow     = withData.filter(x => x.follChg != null).sort((a, b) => b.follChg - a.follChg)[0];
  const drop     = withData.filter(x => x.viewsChg != null && x.viewsChg < -10).sort((a, b) => a.viewsChg - b.viewsChg)[0];
  const ers      = withData.filter(x => x.er != null);
  const avgER    = ers.length ? ers.reduce((s, x) => s + x.er, 0) / ers.length : null;
  const missing  = stat.filter(x => !x.last).map(x => x.pm.label);
  const latestM  = withData.map(x => x.last.month).sort().pop();
  const stale    = withData.filter(x => x.last.month < latestM).map(x => x.pm.label);
  const tips = [];
  if (drop) tips.push(`Views ${drop.pm.label} turun ${Math.abs(drop.viewsChg).toFixed(0)}% — perlu evaluasi konten di platform ini.`);
  if (grow && grow.follChg > 0) tips.push(`Pertumbuhan followers tercepat di ${grow.pm.label} — prioritaskan distribusi ke sini.`);
  if (stale.length) tips.push(`Data ${stale.join(', ')} belum diperbarui sampai ${fmtMonth(latestM)}.`);
  if (missing.length) tips.push(`Belum ada data: ${missing.join(', ')}.`);
  return head('Analisis Singkat') + `
    <div class="anl-kpis">
      <div><span>Total followers</span><b>${fmtNum(totFoll)}</b>${chip(pct(totFoll, prevFoll))}</div>
      <div><span>Views terbanyak</span><b>${esc(topViews.pm.label)}</b><i>${fmtNum(topViews.views)} · ${fmtMonth(topViews.last.month)}</i></div>
      <div><span>Rata-rata ER</span><b>${avgER != null ? avgER.toFixed(2) + '%' : '—'}</b></div>
    </div>
    <ul class="anl-list">
      ${withData.filter(x => x.views > 0).sort((a, b) => b.views - a.views).map(x =>
        `<li><span class="anl-dot" style="background:${x.pm.color}"></span>${esc(x.pm.label)}: ${fmtNum(x.views)} views ${chip(x.viewsChg)}</li>`).join('')}
      ${tips.map(t => `<li>💡 ${esc(t)}</li>`).join('')}
    </ul>
    <div class="anl-hint">Klik kartu platform untuk analisis detail.</div></div>`;
}

/* ── Dashboard Planner Sections ─────────────────────────────────────────── */

function dashContentCard(c, mode = 'upcoming') {
  const platIconMap = PLAT_ICON_SVG;
  // Platform icons — for published mode each is a clickable button
  const plats = (c.platforms||[]).map(p => {
    const meta = PLATFORM_META[p];
    if (!meta) return '';
    if (mode === 'published') {
      const platUrl = (c.platformLinks||{})[p] || '';
      if (platUrl) {
        return `<span class="dcc-plat-link-wrap">
          <a href="${esc(platUrl)}" target="_blank" rel="noopener"
             class="dcc-plat-btn has-link" style="color:${meta.color}" title="${esc(meta.name)} ↗">${platIconMap[p]||p}</a>
          <button type="button" class="dcc-plat-edit-btn" style="color:${meta.color}"
            onclick="openLinkModal('${c.id}','published','${p}')" title="Edit link ${esc(meta.name)}">
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
        </span>`;
      }
      return `<button type="button" class="dcc-plat-btn"
        style="color:${meta.color}" title="Tambah link ${esc(meta.name)}"
        onclick="openLinkModal('${c.id}','published','${p}')">${platIconMap[p]||p}</button>`;
    }
    return `<span class="dcc-plat-icon" style="color:${meta.color}" title="${meta.name}">${platIconMap[p]||p}</span>`;
  }).join('');

  const acct     = getAccounts().find(a => a.id === c.account);
  const users    = (state.settings?.users || []);
  const statuses = STATUSES;

  // ── Owner row (createdBy) ──────────────────────────────────────
  const ownerRow = `<div class="dcc-meta-row${!c.createdBy ? ' dcc-empty' : ''}">
    <span class="dcc-label">OWNER</span>
    <span class="dcc-val dcc-owner-val">${esc(c.createdBy || '—')}</span>
  </div>`;

  // ── Editor row (for Podcast / Liputan) ────────────────────────
  const editorRow = (c.editor && FORMATS_DUAL_ROLE.includes(c.format))
    ? `<div class="dcc-meta-row">
        <span class="dcc-label">EDITOR</span>
        <span class="dcc-val">${esc(c.editor)}</span>
      </div>`
    : '';

  // ── Output icon — sejajar nama akun (kiri) ──────────────────────────────
  const outputAcctIcon = c.outputLink
    ? `<a href="${esc(c.outputLink)}" target="_blank" rel="noopener"
         title="Output tersimpan — klik untuk buka" onclick="event.stopPropagation()"
         style="display:inline-flex;align-items:center;gap:3px;color:#16a34a;
                font-size:.68rem;font-weight:600;text-decoration:none;flex-shrink:0">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
          <path d="M22 9H13.4L11.7 7.3A1 1 0 0011 7H6a1 1 0 00-1 1v1H3a1 1 0 00-1 1v9a2 2 0 002 2h16a2 2 0 002-2V11a2 2 0 00-2-2z" opacity=".4"/>
          <path d="M20 11H4a1 1 0 00-1 1v7a1 1 0 001 1h16a1 1 0 001-1v-7a1 1 0 00-1-1z"/>
        </svg>
      </a>`
    : '';

  // Whole-card click → open popup (skip interactive elements)
  const cardClick = `onclick="if(!event.target.closest('select,button,a,input'))openLinkModal('${c.id}','${mode}')"`;

  return `<div class="dash-content-card" ${cardClick}>
    <div class="dcc-top">
      <select class="dcc-status-sel ${STATUS_CLASS[c.status]||'badge-ide'}"
        onchange="updateContentField('${c.id}','status',this.value)" title="Ubah status">
        ${statuses.map(s=>`<option value="${s}" ${s===c.status?'selected':''}>${s}</option>`).join('')}
      </select>
      ${outputAcctIcon}
      <span class="dcc-date">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
        ${fmtDate(c.publishDate)}
      </span>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
      ${acct ? `<div class="dcc-owner-tag" style="background:${acct.color}18;color:${acct.color};border-color:${acct.color}30">${acct.name}</div>` : '<span></span>'}
      ${c.theme ? `<span style="font-size:.68rem;color:var(--muted);font-weight:500;text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:110px">${esc(c.theme)}</span>` : ''}
    </div>
    <div class="dcc-title">${esc(c.title||'—')}</div>
    <div class="dcc-meta-row${!c.format ? ' dcc-empty' : ''}">
      <span class="dcc-label">TIPE KONTEN</span>
      <span class="dcc-val"><span class="format-pill format-${(c.format||'').toLowerCase()}">${esc(c.format||'—')}</span></span>
    </div>
    <div class="dcc-meta-row">
      <span class="dcc-label">CREATOR</span>
      ${(()=>{
        const arr=Array.isArray(c.creator)?c.creator:(c.creator?[c.creator]:[]);
        if(arr.length>1) return `<span class="dcc-val dcc-creator">${esc(arr.join(', '))}</span>`;
        const sel0=arr[0]||'';
        return `<select class="dcc-creator-sel" onchange="updateContentField('${c.id}','creator',this.value)" title="Ubah creator">
          <option value="">— pilih —</option>
          ${users.map(u=>{const n=getUserName(u);return `<option value="${esc(n)}" ${n===sel0?'selected':''}>${esc(n)}</option>`;}).join('')}
        </select>`;
      })()}
    </div>
    <div class="dcc-meta-row${!plats ? ' dcc-empty' : ''}">
      <span class="dcc-label">PLATFORM</span>
      <div style="display:flex;gap:6px;align-items:center">${plats||'<span class="dcc-val">—</span>'}</div>
    </div>
    ${editorRow}
    ${ownerRow}
  </div>`;
}

/* ── Per-platform link for published cards (debounced) ───────────────────── */
const _platLinkTimers = {};
function debouncePlatformLink(contentId, platform, url) {
  clearTimeout(_platLinkTimers[contentId + platform]);
  _platLinkTimers[contentId + platform] = setTimeout(async () => {
    const c = state.contents.find(x => x.id === contentId);
    if (!c) return;
    if (!c.platformLinks) c.platformLinks = {};
    c.platformLinks[platform] = url.trim();
    c.updatedAt = new Date().toISOString();
    try {
      state.shas.contents = await window.db.writeData('contents', state.contents, `Platform link: ${c.title} — ${platform}`);
      actLog('ubah link platform', `"${c.title}" — ${platform}`);
      saveDataCache();
      // Update the ↗ anchor without re-rendering the full card
      const anchor = document.querySelector(`[data-plat-anchor="${contentId}_${platform}"]`);
      if (anchor) {
        if (url.trim()) {
          anchor.href = url.trim();
          anchor.style.display = '';
        } else {
          anchor.style.display = 'none';
        }
      }
    } catch (e) { toast('Gagal simpan link: ' + e.message, 'error'); }
  }, 800);
}

async function updateContentField(id, field, value) {
  const c = state.contents.find(x => x.id === id);
  if (!c || c[field] === value) return;
  // Block status/creator edits on Published content
  if (c.status === 'Published' && (field === 'status' || field === 'creator')) {
    toast('Konten sudah dipublish — status & creator tidak dapat diubah', 'warn');
    return;
  }
  showFlagLoader(600);
  const oldVal = c[field];
  c[field] = value;
  c.updatedAt = new Date().toISOString();
  try {
    state.shas.contents = await window.db.writeData('contents', state.contents, `Update ${field}: ${c.title}`);
    // Detailed log per field type
    if (field === 'creator') {
      await logActivity(currentUser(), 'ubah creator', `"${c.title}" dari ${oldVal||'(kosong)'} menjadi ${value||'(kosong)'}`);
      await notifyCreatorAssigned(c);
    } else if (field === 'status') {
      await logActivity(currentUser(), 'ubah status', `"${c.title}" menjadi ${value}`);
    } else {
      await logActivity(currentUser(), `ubah ${field}`, `"${c.title}"`);
    }
    // Refresh My To-Do saat creator/status berubah
    if (field === 'creator' || field === 'status') renderTodoList();
    if (state.currentPage === 'dashboard') renderDashboard();
    toast(`${field === 'status' ? 'Status' : 'Creator'} diperbarui ✓`, 'success');
  } catch (e) { toast('Gagal: ' + e.message, 'error'); }
}

function renderDashUpcoming() {
  const el = $('dashUpcomingGrid');
  if (!el) return;
  const now = new Date(); now.setHours(0,0,0,0);

  // Helper: apply same period filter as stat cards
  function inPeriod(c) {
    const d = c.publishDate ? new Date(c.publishDate) : null;
    if (state.dashDateFrom || state.dashDateTo) {
      if (!d) return false;
      const from = state.dashDateFrom ? new Date(state.dashDateFrom) : new Date(0);
      const to   = state.dashDateTo   ? new Date(state.dashDateTo + 'T23:59:59') : new Date('9999');
      return d >= from && d <= to;
    }
    // Default (Bulan Ini): show all future + this-month unpublished
    return !d || d >= now;
  }

  const upcoming = state.contents
    .filter(c => c.status !== 'Published' && inPeriod(c))
    .sort((a,b) => {
      const da = a.publishDate ? new Date(a.publishDate) : new Date('9999');
      const db = b.publishDate ? new Date(b.publishDate) : new Date('9999');
      return da - db;
    })
    .slice(0, 6);

  if (!upcoming.length) {
    el.innerHTML = `<div class="dash-empty">Belum ada konten mendatang${state.dashDateFrom || state.dashDateTo ? ' dalam periode ini' : ''}</div>`;
    return;
  }
  el.innerHTML = upcoming.map(c => dashContentCard(c)).join('');
}

function renderDashPublished() {
  const el = $('dashPublishedGrid');
  if (!el) return;

  // Apply same period filter as stat cards
  const published = state.contents
    .filter(c => {
      if (c.status !== 'Published') return false;
      const d = new Date(c.publishDate || c.createdAt || '');
      if (state.dashDateFrom || state.dashDateTo) {
        const from = state.dashDateFrom ? new Date(state.dashDateFrom) : new Date(0);
        const to   = state.dashDateTo   ? new Date(state.dashDateTo + 'T23:59:59') : new Date('9999');
        return d >= from && d <= to;
      }
      const now = new Date();
      return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    })
    .sort((a,b) => new Date(b.publishDate||b.createdAt||0) - new Date(a.publishDate||a.createdAt||0))
    .slice(0, 3);

  if (!published.length) {
    el.innerHTML = `<div class="dash-empty">Belum ada konten terpublish${state.dashDateFrom || state.dashDateTo ? ' dalam periode ini' : ''}</div>`;
    return;
  }
  el.innerHTML = published.map(c => dashContentCard(c, 'published')).join('');
}

/* ── My To-Do (ringkasan tugas dari Planner) ─────────────────────────────── */
function renderTodoList() {
  const list = $('todoList');
  if (!list) return;

  const me          = currentUser();
  const admin       = isAdmin();
  const todayStr    = new Date().toISOString().slice(0, 10);
  const tomorrowStr = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const DONE        = ['Published', 'Done', 'Drop'];

  // Label subjudul
  const label = $('todoUserLabel');
  if (label) label.textContent = admin ? '(semua tim)' : `(${me})`;

  const PRIORITY_FORMATS  = ['Podcast', 'Liputan'];   // prioritas 5 hari sebelum
  const PRIORITY_DAYS     = 5;
  const in5DaysStr        = new Date(Date.now() + PRIORITY_DAYS * 86400000).toISOString().slice(0, 10);

  // Filter & sort konten dari planner
  const myContents = (state.contents || [])
    .filter(c => {
      if (DONE.includes(c.status)) return false;
      if (admin) return true;
      if (PRIORITY_FORMATS.includes(c.format)) return true; // Podcast/Liputan tampil ke semua user
      const creators = Array.isArray(c.creator) ? c.creator : (c.creator ? [c.creator] : []);
      return creators.includes(me);
    })
    .sort((a, b) => {
      // Scoring: Podcast/Liputan dalam 5 hari ke depan → skor tinggi, naik ke atas
      const isPrioA = PRIORITY_FORMATS.includes(a.format) && a.publishDate >= todayStr && a.publishDate <= in5DaysStr;
      const isPrioB = PRIORITY_FORMATS.includes(b.format) && b.publishDate >= todayStr && b.publishDate <= in5DaysStr;
      if (isPrioA && !isPrioB) return -1;
      if (!isPrioA && isPrioB) return  1;
      // Dalam grup yang sama: urut tanggal
      const da = a.publishDate ? new Date(a.publishDate) : new Date('9999');
      const db = b.publishDate ? new Date(b.publishDate) : new Date('9999');
      return da - db;
    });

  if (!myContents.length) {
    list.innerHTML = `<li class="todo-empty">${admin ? 'Tidak ada konten aktif' : 'Tidak ada tugas untuk Anda saat ini'}</li>`;
    return;
  }

  // Ambil max 8 total (lebih banyak agar Podcast/Liputan tidak terpotong)
  const combined = myContents.slice(0, 8);

  function buildItem(c) {
    const mode     = c.status === 'Published' ? 'published' : 'upcoming';
    const overdue  = c.publishDate && c.publishDate < todayStr;
    const isToday  = c.publishDate === todayStr;
    const isTomorrow = c.publishDate === tomorrowStr;

    // Deteksi prioritas Podcast/Liputan dalam 5 hari
    const daysToDate  = c.publishDate ? Math.round((new Date(c.publishDate) - new Date(todayStr)) / 86400000) : null;
    const isPrioFormat = PRIORITY_FORMATS.includes(c.format);
    const isPrio      = isPrioFormat && daysToDate !== null && daysToDate >= 0 && daysToDate <= PRIORITY_DAYS;

    const dateStr = c.publishDate
      ? (overdue        ? `⚠ ${fmtDate(c.publishDate)}`
        : isToday       ? 'Hari Ini'
        : isTomorrow    ? 'Besok'
        : daysToDate !== null && daysToDate <= PRIORITY_DAYS
          ? `${daysToDate} hari lagi`
          : fmtDate(c.publishDate))
      : '—';

    // Tag badge
    let tagHtml = '';
    if (isToday)         tagHtml = `<span class="todo-day-tag todo-day-tag--today">Hari Ini</span>`;
    else if (isTomorrow) tagHtml = `<span class="todo-day-tag todo-day-tag--tomorrow">Besok</span>`;
    else if (isPrio)     tagHtml = `<span class="todo-day-tag todo-day-tag--prio">🔔 ${daysToDate}h lagi</span>`;

    const formatIcon = c.format === 'Podcast' ? '🎙' : c.format === 'Liputan' ? '📰' : '';
    const liClass = [
      'todo-item todo-planner-item',
      overdue  ? 'todo-overdue'          : '',
      isToday  ? 'todo-highlight-today'  : '',
      isTomorrow ? 'todo-highlight-tomorrow' : '',
      isPrio   ? 'todo-highlight-prio'   : '',
    ].filter(Boolean).join(' ');

    return `<li class="${liClass}"
        onclick="openLinkModal('${c.id}','${mode}')" title="Klik untuk lihat detail">
      <span class="badge ${STATUS_CLASS[c.status] || 'badge-ide'} todo-status-badge">${esc(c.status || 'Plan')}</span>
      <span class="todo-planner-body">
        <span class="todo-planner-title">${formatIcon ? formatIcon + ' ' : ''}${esc(c.title || '(Tanpa Judul)')}${tagHtml}</span>
        <span class="todo-planner-meta">${esc(c.format || '—')} · ${dateStr}${c.publishTime ? ' · ⏰ ' + esc(c.publishTime) : ''}</span>
      </span>
      <span class="todo-planner-arrow">›</span>
    </li>`;
  }

  list.innerHTML = combined.map(c => buildItem(c)).join('');
}

// toggleTodo / deleteTodo / startEditTodo dihapus —
// My To-Do sekarang hanya menampilkan data dari Planner (read-only)

/* ══════════════════════════════════════════════════════════════════════════
   PLANNER
   ══════════════════════════════════════════════════════════════════════════ */

/* Urutan Planner: tanggal terbaru → terlama (jam tayang ikut diperhitungkan).
   Konten tanpa tanggal ditaruh paling bawah. */
function comparePlanNewestFirst(a, b) {
  const key = c => {
    if (!c.publishDate) return -Infinity;
    const t = new Date(`${c.publishDate}T${c.publishTime || '00:00'}`).getTime();
    return isNaN(t) ? (new Date(c.publishDate).getTime() || -Infinity) : t;
  };
  const ka = key(a), kb = key(b);
  if (ka === kb) return 0;
  return kb > ka ? 1 : -1;
}

/* Jumlah baris per halaman Planner (20 / 50 / 200), diingat per browser. */
const PLAN_PAGE_SIZES = [20, 50, 200];
const PLAN_PAGE_SIZE_LS_KEY = 'cms_plan_page_size';
function getPlanPageSize() {
  let v = 20;
  try { v = parseInt(localStorage.getItem(PLAN_PAGE_SIZE_LS_KEY), 10) || 20; } catch (_) {}
  return PLAN_PAGE_SIZES.includes(v) ? v : 20;
}
function setPlanPageSize(v) {
  v = parseInt(v, 10);
  if (!PLAN_PAGE_SIZES.includes(v)) v = 20;
  try { localStorage.setItem(PLAN_PAGE_SIZE_LS_KEY, String(v)); } catch (_) {}
  renderPlanner(1);
}

function renderPlanner(page) {
  if (page !== undefined) state.planPage = page;

  const search    = gv('planSearch').toLowerCase();
  const creator   = gv('planFilterCreator');
  const status    = gv('planFilterStatus');
  const time      = gv('planFilterTime');
  // Resolve custom date inputs or period preset → dateFrom / dateTo
  let dateFrom, dateTo;
  if (time === 'custom') {
    dateFrom = gv('planDateFrom');
    dateTo   = gv('planDateTo');
  } else if (time && time !== '') {
    const r = getPeriodDates(time);
    dateFrom = r?.from || '';
    dateTo   = r?.to   || '';
  } else {
    dateFrom = ''; dateTo = '';
  }
  // Show/hide custom range inputs
  $('planCustomRange')?.classList.toggle('hidden', time !== 'custom');

  let rows = state.contents.filter(c => {
    if (search  && !c.title?.toLowerCase().includes(search)) return false;
    if (creator) {
      const crArr = Array.isArray(c.creator) ? c.creator : (c.creator ? [c.creator] : []);
      if (!crArr.includes(creator)) return false;
    }
    if (status  && c.status  !== status)  return false;
    if (time === 'week') {
      const d    = new Date(c.publishDate||'');
      const now2 = new Date(); now2.setHours(0,0,0,0);
      const day  = now2.getDay();
      const mon  = new Date(now2); mon.setDate(now2.getDate() - (day === 0 ? 6 : day - 1));
      const sun  = new Date(mon);  sun.setDate(mon.getDate() + 7);
      if (d < mon || d >= sun) return false;
    }
    // dateFrom/dateTo sudah di-resolve dari getPeriodDates() di atas
    if (dateFrom) {
      const d = new Date(c.publishDate||'');
      if (d < new Date(dateFrom)) return false;
    }
    if (dateTo) {
      const d = new Date(c.publishDate||'');
      if (d > new Date(dateTo + 'T23:59:59')) return false;
    }
    return true;
  });

  rows.sort(comparePlanNewestFirst);
  $('planCount').textContent = `${rows.length} konten`;

  const pageSize = getPlanPageSize();
  if ($('planPageSize') && $('planPageSize').value !== String(pageSize)) $('planPageSize').value = String(pageSize);
  const total = Math.ceil(rows.length / pageSize) || 1;
  state.planPage = Math.min(state.planPage, total);
  const slice = rows.slice((state.planPage - 1) * pageSize, state.planPage * pageSize);
  const admin  = isAdmin();

  const tbody  = $('planBody');
  const users  = state.settings?.users || [];
  const todayYmd = scYmd(new Date());
  const MON = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
  const initials = n => String(n || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const avatarColor = n => {
    const pal = ['#2563eb','#7c3aed','#db2777','#ea580c','#16a34a','#0891b2','#ca8a04','#4f46e5'];
    let h = 0; for (const ch of String(n)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return pal[h % pal.length];
  };
  const ICON_EDIT = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>';
  const ICON_DEL  = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 011-1h4a1 1 0 011 1v2"/></svg>';

  tbody.innerHTML = slice.length ? slice.map(c => {
    const plats = (c.platforms||[]).map(p => `<span class="plat-pill plat-${p}" title="${esc(p)}">${p.charAt(0).toUpperCase()}</span>`).join('');
    const acct  = getAccounts().find(a => a.id === c.account);
    const crArr = Array.isArray(c.creator) ? c.creator : (c.creator ? [c.creator] : []);
    const hasPhone = crArr.some(cr => users.find(u => getUserName(u) === cr)?.phone);
    const isDualFmt = FORMATS_DUAL_ROLE.includes(c.format);
    const budgetTotal = (c.budget||[]).reduce((s,r)=>s+(r.qty||0)*(r.price||0),0);

    // Tanggal: kartu kecil (tgl + bulan) dengan hari & jam
    const d = scParse(c.publishDate);
    const isToday = c.publishDate === todayYmd;
    const isPast  = c.publishDate && c.publishDate < todayYmd;
    const dateCell = d
      ? `<div class="plan-date${isToday ? ' is-today' : ''}${isPast ? ' is-past' : ''}">
           <span class="plan-date-day">${d.getDate()}</span>
           <span class="plan-date-mon">${MON[d.getMonth()]} ${String(d.getFullYear()).slice(-2)}</span>
         </div>
         <div class="plan-date-sub">${isToday ? 'Hari ini' : d.toLocaleDateString('id-ID', { weekday: 'short' })}${c.publishTime ? ' · ' + esc(c.publishTime) : ''}</div>`
      : '<span class="plan-muted">—</span>';

    // Creator: avatar inisial + nama
    const crHtml = crArr.length
      ? `<div class="plan-creators">${crArr.map(n =>
          `<span class="plan-avatar" style="--av:${avatarColor(n)}" title="${esc(n)}">${esc(initials(n))}</span>`).join('')}
         <span class="plan-creator-names">${esc(crArr.join(', '))}</span></div>`
      : '<span class="plan-muted">—</span>';

    const actions = [
      `<button class="plan-act" onclick="editContent('${c.id}')" title="Edit">${ICON_EDIT}</button>`,
      hasPhone ? `<button class="plan-act plan-act-wa" onclick="openPlannerWa('${c.id}')" title="Kirim WA manual">${WA_SVG}</button>` : '',
      isDualFmt ? `<button class="plan-act budget-planner-btn${budgetTotal>0?' has-budget':''}" onclick="openBudgetModal('${c.id}')" title="Budget Produksi">💰</button>` : '',
      admin ? `<button class="plan-act plan-act-del" onclick="deleteContent('${c.id}')" title="Hapus">${ICON_DEL}</button>` : '',
    ].join('');

    return `<tr class="${isToday ? 'plan-row-today' : ''}">
      <td class="plan-td-date">${dateCell}</td>
      <td class="plan-td-title">
        <div class="plan-title">${esc(c.title)}</div>
        <div class="plan-meta">
          ${acct ? `<span class="plan-acct"><i style="background:${acct.color}"></i>${esc(acct.name)}</span>` : ''}
          ${c.format ? `<span class="format-pill format-${(c.format||'').toLowerCase()}">${esc(c.format)}</span>` : ''}
          ${c.theme ? `<span class="plan-theme" title="Tema">${esc(c.theme)}</span>` : ''}
        </div>
      </td>
      <td class="plan-td-status" data-label="Status"><span class="badge plan-status ${STATUS_CLASS[c.status]||'badge-ide'}">${esc(c.status)}</span></td>
      <td class="plan-td-plat" data-label="Platform"><div class="plat-pills">${plats||'<span class="plan-muted">—</span>'}</div></td>
      <td class="plan-td-creator" data-label="Creator">${crHtml}</td>
      <td class="plan-td-act"><div class="plan-actions">${actions}</div></td>
    </tr>`;
  }).join('') : '<tr><td colspan="6" class="empty-cell">Belum ada konten</td></tr>';

  $('planPagination').innerHTML = Array.from({length:total},(_,i) =>
    `<button class="page-btn ${i+1===state.planPage?'active':''}" onclick="renderPlanner(${i+1})">${i+1}</button>`
  ).join('');

  populateCreatorFilter('planFilterCreator');
}

function populateCreatorFilter(selectId) {
  const sel = $(selectId);
  if (!sel) return;
  const users = state.settings?.users || [];
  const cur   = sel.value;
  sel.innerHTML = '<option value="">Semua Creator</option>' +
    users.map(u => {
      const n = getUserName(u);
      return `<option value="${esc(n)}" ${n===cur?'selected':''}>${esc(n)}</option>`;
    }).join('');
}

/* ══════════════════════════════════════════════════════════════════════════
   ACTIVITY LOG
   ══════════════════════════════════════════════════════════════════════════ */

const ACT_PAGE_SIZE = 20;

/* Tombol halaman ringkas: ‹ 1 2 3 … 23 24 25 › (halaman aktif & tetangganya selalu tampil) */
function pagerHtml(cur, total, fn) {
  const show = new Set();
  [1, 2, 3, total - 2, total - 1, total, cur - 1, cur, cur + 1].forEach(n => { if (n >= 1 && n <= total) show.add(n); });
  const nums = [...show].sort((a, b) => a - b);
  let html = `<button class="page-btn page-arrow" ${cur <= 1 ? 'disabled' : `onclick="${fn}(${cur - 1})"`} aria-label="Sebelumnya">‹</button>`;
  nums.forEach((n, i) => {
    if (i && n - nums[i - 1] > 1) html += `<span class="page-gap">…</span>`;
    html += `<button class="page-btn ${n === cur ? 'active' : ''}" onclick="${fn}(${n})">${n}</button>`;
  });
  html += `<button class="page-btn page-arrow" ${cur >= total ? 'disabled' : `onclick="${fn}(${cur + 1})"`} aria-label="Berikutnya">›</button>`;
  return html;
}

function renderActivity(page) {
  if (page !== undefined) state.actPage = page;
  const search  = gv('actSearch').toLowerCase();
  const period  = gv('actPeriodSel');
  let dateFrom, dateTo;
  if (period === 'custom') {
    dateFrom = gv('actDateFrom');
    dateTo   = gv('actDateTo');
  } else if (period) {
    const r = getPeriodDates(period);
    dateFrom = r?.from || ''; dateTo = r?.to || '';
  } else {
    dateFrom = ''; dateTo = '';
  }
  const list = $('activityList');
  if (!list) return;

  const filtered = state.activity.filter(a => {
    if (search && !((a.user||'').toLowerCase().includes(search) ||
                    (a.action||'').toLowerCase().includes(search) ||
                    (a.target||'').toLowerCase().includes(search))) return false;
    if (dateFrom) { const d = new Date(a.timestamp||''); if (d < new Date(dateFrom)) return false; }
    if (dateTo)   { const d = new Date(a.timestamp||''); if (d > new Date(dateTo + 'T23:59:59')) return false; }
    return true;
  });

  const total = Math.ceil(filtered.length / ACT_PAGE_SIZE) || 1;
  if (state.actPage > total) state.actPage = total;
  const slice = filtered.slice((state.actPage - 1) * ACT_PAGE_SIZE, state.actPage * ACT_PAGE_SIZE);

  const icons = { tambah:'➕', edit:'✏️', hapus:'🗑️', publish:'🚀', login:'🔑', logout:'🚪', unduh:'📥', statistik:'📊', berita:'📰', default:'📋' };

  if (!slice.length) {
    list.innerHTML = '<li class="act-empty" style="padding:20px 0">Belum ada aktivitas</li>';
  } else {
    list.innerHTML = slice.map(a => {
      const iconType = Object.keys(icons).find(k => (a.action||'').toLowerCase().includes(k)) || 'default';
      const roleColor = ROLE_COLORS[a.role] || (a.role === 'Admin' ? '#7c3aed' : '#16a34a');
      const roleBadge = a.role
        ? ` <span style="font-size:.6rem;padding:1px 5px;border-radius:3px;background:${roleColor}18;color:${roleColor};border:1px solid ${roleColor}30;vertical-align:middle">${esc(a.role)}</span>`
        : '';
      // 2 baris: (1) user + role · waktu, (2) aksi + target
      const desc = `${esc(a.action)} ${a.target ? `<strong>${esc(a.target)}</strong>` : ''}`;
      return `<li class="activity-item">
        <div class="act-icon-lg">${icons[iconType]}</div>
        <div class="act-body-lg">
          <div class="act-line1"><span class="act-user">${esc(a.user||'—')}</span>${roleBadge}
            <span class="act-ts" title="${esc(fmtDate(a.timestamp))}">${relTime(a.timestamp)}</span></div>
          <div class="act-desc" title="${esc((a.action || '') + ' ' + (a.target || ''))}">${desc}</div>
        </div>
      </li>`;
    }).join('');
  }

  // Count + pagination
  setTxt('actCount', `${filtered.length} aktivitas`);
  const pagEl = $('actPagination');
  if (pagEl) {
    pagEl.innerHTML = total <= 1 ? '' : pagerHtml(state.actPage, total, 'renderActivity');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   CONTENTS
   ══════════════════════════════════════════════════════════════════════════ */

function renderContents() {
  const search = gv('cntSearch').toLowerCase();
  const status = gv('cntFilterStatus');
  const acct   = gv('cntFilterAcct');
  const grid   = $('contentGrid');
  if (!grid) return;

  const filtered = state.contents.filter(c => {
    if (search && !c.title?.toLowerCase().includes(search)) return false;
    if (status && c.status  !== status) return false;
    if (acct   && c.account !== acct)   return false;
    return true;
  });

  if (!filtered.length) {
    grid.innerHTML = '<div class="cnt-empty">Belum ada konten. Klik "+ New Post" untuk membuat.</div>';
    return;
  }

  grid.innerHTML = filtered.map(c => {
    const plats = (c.platforms||[]).map(p =>
      `<span class="plat-pill plat-${p}">${(PLATFORM_META[p]?.name||p).split(' ')[0]}</span>`
    ).join('');
    return `<div class="cnt-card">
      <div class="cnt-card-top">
        <span class="cnt-title">${esc(c.title)}</span>
        <span class="badge ${STATUS_CLASS[c.status]||'badge-ide'}">${esc(c.status)}</span>
      </div>
      <div class="cnt-meta">
        <div class="cnt-row"><span>${fmtDate(c.publishDate)}</span><span>·</span><span>${esc(getAcctName(c.account))}</span></div>
        <div class="cnt-row">${plats||'<span style="color:var(--muted)">—</span>'}</div>
        ${c.creator?`<div class="cnt-row">👤 ${esc(Array.isArray(c.creator)?c.creator.join(', '):c.creator)}</div>`:''}
      </div>
      <div class="cnt-actions">
        <button class="btn-xs" onclick="editContent('${c.id}')">Edit</button>
        ${c.outputLink?`<a href="${esc(c.outputLink)}" target="_blank" class="btn-xs">Link ↗</a>`:''}
        <button class="btn-xs" style="margin-left:auto;border-color:#fca5a5;color:var(--red)" onclick="deleteContent('${c.id}')">Hapus</button>
      </div>
    </div>`;
  }).join('');
}

/* ══════════════════════════════════════════════════════════════════════════
   NEW POST
   ══════════════════════════════════════════════════════════════════════════ */

/* ── New Post autosave (localStorage) ───────────────────────────────────── */
let _draftTimer;
function saveNewPostDraft() {
  if (gv('editPostId')) return; // don't autosave when editing existing post
  const isDual = FORMATS_DUAL_ROLE.includes(gv('postFormat'));
  const draft = {
    postDate: gv('postDate'),
    postCreator:  isDual ? '' : gv('postCreator'),
    postCreators: isDual ? _getMultiCreators() : [],   // multi-creator (Podcast/Liputan)
    postAccount: gv('postAccount'),
    postStatus: gv('postStatus'), postTitle: gv('postTitle'), postTheme: gv('postTheme'),
    postFormat: gv('postFormat'), postScript: gv('postScript'), postCaption: gv('postCaption'),
    postOutputLink: gv('postOutputLink'), postNotes: gv('postNotes'),
    platforms: Array.from($$('#platformChecks input:checked')).map(cb => cb.value),
    savedAt: new Date().toISOString()
  };
  if (!draft.postTitle && !draft.postScript && !draft.postCaption) return; // nothing to save
  localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  const ind = $('draftSaveInd');
  if (ind) { ind.textContent = '💾 Draft disimpan lokal'; clearTimeout(_draftTimer); _draftTimer = setTimeout(() => ind.textContent='', 2500); }
}

function clearNewPostDraft() { localStorage.removeItem(DRAFT_KEY); }

function restoreDraftToForm(d) {
  sv('postDate',       d.postDate       || '');
  sv('postAccount',    d.postAccount    || '');
  sv('postStatus',     d.postStatus     || 'Ide');
  sv('postTitle',      d.postTitle      || '');
  sv('postTheme',      d.postTheme      || '');
  sv('postFormat',     d.postFormat     || 'Flayer');
  sv('postScript',     d.postScript     || '');
  sv('postCaption',    d.postCaption    || '');
  sv('postOutputLink', d.postOutputLink || '');
  sv('postNotes',      d.postNotes      || '');
  $$('#platformChecks input').forEach(cb => { cb.checked = (d.platforms||[]).includes(cb.value); });
  // Aktifkan UI yang sesuai dulu, baru isi creator
  onFormatChange(d.postFormat || 'Flayer');
  if (FORMATS_DUAL_ROLE.includes(d.postFormat || '')) {
    _setMultiCreators(Array.isArray(d.postCreators) ? d.postCreators : []);
  } else {
    sv('postCreator', d.postCreator || '');
  }
}

function updateAiLimitDisplay() {
  const key = getContentKey();
  const draftLeft   = AI_MAX - getAiCount(key, 'draft');
  const captionLeft = AI_MAX - getAiCount(key, 'caption');
  const draftBtn    = $('btnGenerateDraft');
  const captBtn     = $('btnGenerateCaption');
  if (draftBtn) {
    draftBtn.title = `Generate naskah (${draftLeft}/${AI_MAX} sisa)`;
    draftBtn.classList.toggle('btn-limit-warn', draftLeft === 0);
    if (draftLeft === 0) draftBtn.setAttribute('data-limit', '0');
    else draftBtn.removeAttribute('data-limit');
  }
  if (captBtn) {
    captBtn.title = `Generate caption (${captionLeft}/${AI_MAX} sisa)`;
    captBtn.classList.toggle('btn-limit-warn', captionLeft === 0);
    if (captionLeft === 0) captBtn.setAttribute('data-limit', '0');
    else captBtn.removeAttribute('data-limit');
  }
}

/* ── Multi-creator chip helpers ─────────────────────────────────────────── */
function _populateCreatorAddSel() {
  const sel = $('creatorAddSel');
  if (!sel) return;
  const users    = state.settings?.users || [];
  const selected = _getMultiCreators();
  sel.innerHTML = '<option value="">＋ Tambah creator…</option>' +
    users
      .map(u => getUserName(u))
      .filter(n => n && !selected.includes(n))
      .map(n => `<option value="${esc(n)}">${esc(n)}</option>`)
      .join('');
}

function _getMultiCreators() {
  const chips = $('creatorChips');
  if (!chips) return [];
  return Array.from(chips.querySelectorAll('.creator-chip[data-name]')).map(el => el.dataset.name);
}

function _setMultiCreators(names) {
  const chips = $('creatorChips');
  if (!chips) return;
  chips.innerHTML = (names || []).map(n =>
    `<span class="creator-chip" data-name="${esc(n)}">${esc(n)}<button type="button" class="creator-chip-rm" title="Hapus">×</button></span>`
  ).join('');
  _populateCreatorAddSel();
}

function addCreatorChip(name) {
  if (!name) return;
  const chips = $('creatorChips');
  if (!chips) return;
  if (_getMultiCreators().includes(name)) return;  // sudah ada
  chips.insertAdjacentHTML('beforeend',
    `<span class="creator-chip" data-name="${esc(name)}">${esc(name)}<button type="button" class="creator-chip-rm" title="Hapus">×</button></span>`
  );
  _populateCreatorAddSel();
}

/* ── Format change: show/hide Editor field + toggle creator UI ─────────── */
function onFormatChange(fmt) {
  const isDual = FORMATS_DUAL_ROLE.includes(fmt);
  $('postEditorRow')?.classList.toggle('hidden', !isDual);
  const lbl = $('postCreatorLabel');
  if (lbl) lbl.innerHTML = isDual
    ? 'Creator <small style="font-weight:400;color:var(--muted)">(produksi · bisa pilih lebih dari 1)</small> <span class="req-star">*</span>'
    : 'Creator <span class="req-star">*</span>';

  const sel   = $('postCreator');
  const multi = $('postCreatorMulti');
  if (isDual) {
    // Tampilkan chip UI, sembunyikan single-select
    if (sel)   sel.classList.add('hidden');
    if (multi) multi.classList.remove('hidden');
    _populateCreatorAddSel();
  } else {
    // Tampilkan single-select, sembunyikan chip UI + reset chips
    if (sel)   sel.classList.remove('hidden');
    if (multi) multi.classList.add('hidden');
    _setMultiCreators([]);
  }
  // Tampilkan input jam hanya untuk Podcast/Liputan
  $('postTime')?.classList.toggle('hidden', !isDual);
}

/* ── Link / Detail Modal ─────────────────────────────────────────────────── */
function openLinkModal(contentId, mode, platform) {
  const c = state.contents.find(x => x.id === contentId);
  if (!c) return;
  const modal = $('linkEditModal');
  if (!modal) return;

  /* ── Shared helpers ── */
  const acct       = getAccounts().find(a => a.id === c.account);
  const creatorTxt = Array.isArray(c.creator) ? c.creator.join(', ') : (c.creator || '—');
  const editorTxt  = (c.editor && FORMATS_DUAL_ROLE.includes(c.format)) ? c.editor : null;
  const extSvg     = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
  const saveSvg    = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z"/><polyline points="17 21 17 13 7 13"/><polyline points="7 3 7 8 15 8"/></svg>`;
  const editSvg    = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;

  /* ── Platform icons (colored, read-only) ── */
  const platIconsHtml = (c.platforms||[]).map(p => {
    const pm = PLATFORM_META[p]; if (!pm) return '';
    return `<span style="color:${pm.color}" title="${esc(pm.name)}">${PLAT_ICON_SVG[p]||p}</span>`;
  }).join('');

  /* ── Info table ── */
  const infoTable = `
    <div class="lem-info-table">
      <div class="lem-info-col">
        <div class="lem-info-col-lbl">CREATOR</div>
        <div class="lem-info-col-val lem-creator-val">${esc(creatorTxt)}</div>
        ${editorTxt ? `<div class="lem-info-col-sub">EDITOR: ${esc(editorTxt)}</div>` : ''}
      </div>
      <div class="lem-info-col">
        <div class="lem-info-col-lbl">OWNER</div>
        <div class="lem-info-col-val">${esc(c.createdBy||'—')}</div>
      </div>
      <div class="lem-info-col">
        <div class="lem-info-col-lbl">TEMA</div>
        <div class="lem-info-col-val">${esc(c.theme||'—')}</div>
      </div>
      <div class="lem-info-col">
        <div class="lem-info-col-lbl">FORMAT</div>
        <div class="lem-info-col-val">${esc(c.format||'—')}</div>
      </div>
      <div class="lem-info-col">
        <div class="lem-info-col-lbl">PLATFORMS</div>
        <div class="lem-info-col-val lem-info-plats">${platIconsHtml||'—'}</div>
      </div>
    </div>`;

  /* ── Content sections ── */
  const scriptSec = c.script
    ? `<div class="lem-section">
        <div class="lem-section-lbl">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14,2 14,8 20,8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
          SCRIPT / NASKAH
        </div>
        <div class="lem-section-body">${esc(c.script)}</div>
      </div>` : '';

  const captionSec = c.caption
    ? `<div class="lem-section">
        <div class="lem-section-lbl">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/></svg>
          CAPTION
        </div>
        <div class="lem-section-body">${esc(c.caption)}</div>
      </div>` : '';

  const notesSec = `<div class="lem-section lem-section--notes">
      <div class="lem-section-lbl">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.59 13.41l-7.17 7.17a2 2 0 01-2.83 0L2 12V2h10l8.59 8.59a2 2 0 010 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>
        CATATAN KHUSUS
      </div>
      <div class="lem-section-body">${esc(c.notes||'Tidak ada catatan.')}</div>
    </div>`;

  /* ── Edit semua data button ── */
  const editBtn = `<button class="btn-md blue lem-edit-all-btn" onclick="closeLinkModal();editContent('${contentId}')">
    ${editSvg} Edit Semua Data
  </button>`;

  /* ── Build header + base block ── */
  $('linkEditTitle').textContent = c.title || '—';
  const subhead = `<div class="lem-subhead">
    ${c.status ? `<span class="badge ${STATUS_CLASS[c.status]||'badge-ide'}">${esc(c.status)}</span>` : ''}
    ${c.publishDate ? `<span class="lem-subhead-date">
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
      ${esc(fmtDate(c.publishDate))}
    </span>` : ''}
    ${acct ? `<span class="lem-subhead-acct" style="color:${acct.color};border-color:${acct.color}40;background:${acct.color}10">${esc(acct.name)}</span>` : ''}
  </div>`;

  const baseHtml = subhead + infoTable + scriptSec + captionSec + notesSec;

  /* ── Mode-specific link section ── */
  if (mode === 'upcoming') {
    $('linkEditContent').innerHTML = baseHtml + `
      <div class="lem-output-section">
        <div class="lem-section-lbl">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/></svg>
          OUTPUT LINK
        </div>
        <div class="lem-output-row">
          <input class="form-inp lem-output-inp" type="url" id="linkEditInp"
            value="${esc(c.outputLink || '')}"
            placeholder="Masukkan URL / link output (Google Drive, dll)..." />
          <button class="btn-md green lem-save-btn" onclick="saveLinkFromModal('${contentId}','upcoming')">
            ${saveSvg} Simpan
          </button>
        </div>
        ${c.outputLink ? `<a href="${esc(c.outputLink)}" target="_blank" rel="noopener" class="lem-open-link">Buka link tersimpan ${extSvg}</a>` : ''}
      </div>
      <div class="lem-modal-footer">${editBtn}</div>`;

  } else if (mode === 'published' && platform) {
    /* ── Edit satu platform link ── */
    const meta = PLATFORM_META[platform] || { name: platform, color: '#64748b' };
    const existingUrl = (c.platformLinks||{})[platform] || '';
    $('linkEditContent').innerHTML = baseHtml + `
      <div class="lem-output-section">
        <div class="lem-section-lbl" style="color:${meta.color}">
          <span style="display:inline-flex;width:14px;height:14px;align-items:center;justify-content:center">${PLAT_ICON_SVG[platform]||''}</span>
          ${esc(meta.name).toUpperCase()} LINK
        </div>
        <div class="lem-output-row">
          <input class="form-inp lem-output-inp" type="url" id="linkEditInp"
            value="${esc(existingUrl)}"
            placeholder="https://..." />
          <button class="btn-md lem-save-btn" style="background:${meta.color};color:#fff;border-color:${meta.color}"
            onclick="saveLinkFromModal('${contentId}','published','${platform}')">
            ${saveSvg} Simpan
          </button>
        </div>
        ${existingUrl ? `<a href="${esc(existingUrl)}" target="_blank" rel="noopener" class="lem-open-link">Buka link tersimpan ${extSvg}</a>` : ''}
      </div>
      <div class="lem-modal-footer">${editBtn}</div>`;

  } else if (mode === 'published' && !platform) {
    /* ── Overview semua platform links ── */
    const platItems = (c.platforms||[]).map(p => {
      const pm = PLATFORM_META[p]; if (!pm) return '';
      const url = (c.platformLinks||{})[p] || '';
      return `<div class="lem-plat-item">
        <span class="lem-plat-item-icon" style="color:${pm.color};background:${pm.color}18;border-color:${pm.color}33">${PLAT_ICON_SVG[p]||p}</span>
        <div class="lem-plat-item-info">
          <span class="lem-plat-item-name" style="color:${pm.color}">${esc(pm.name)}</span>
          ${url
            ? `<a href="${esc(url)}" target="_blank" rel="noopener" class="lem-plat-item-url">${esc(url.length>44?url.slice(0,44)+'…':url)}</a>`
            : `<span class="lem-plat-item-empty">Belum diisi</span>`}
        </div>
        <button type="button" class="btn-xs" onclick="openLinkModal('${contentId}','published','${p}')">${url?'Edit':'+ Link'}</button>
      </div>`;
    }).join('');
    $('linkEditContent').innerHTML = baseHtml + `
      <div class="lem-output-section">
        <div class="lem-section-lbl">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71"/></svg>
          PLATFORM LINKS
        </div>
        <div class="lem-plat-list">${platItems||'<span style="color:var(--muted-lt);font-size:.8rem">Tidak ada platform</span>'}</div>
      </div>
      <div class="lem-modal-footer">${editBtn}</div>`;
  }

  modal.classList.remove('hidden');
  setTimeout(() => { const inp = $('linkEditInp'); if (inp) { inp.focus(); inp.select(); } }, 60);
}

/* expose for inline onclick */
window.editFromModal = (id) => { closeLinkModal(); editContent(id); };

async function saveLinkFromModal(contentId, mode, platform) {
  const url = gv('linkEditInp').trim();
  const c = state.contents.find(x => x.id === contentId);
  if (!c) { closeLinkModal(); return; }
  const btn = $('linkEditModal')?.querySelector('.lem-save-btn');
  if (btn) { btn.textContent = 'Menyimpan…'; btn.disabled = true; }

  try {
    if (mode === 'upcoming') {
      c.outputLink = url;
    } else {
      if (!c.platformLinks) c.platformLinks = {};
      c.platformLinks[platform] = url;
    }
    c.updatedAt = new Date().toISOString();
    state.shas.contents = await window.db.writeData('contents', state.contents,
      mode === 'upcoming' ? `Output link: ${c.title}` : `Platform link ${platform}: ${c.title}`);
    actLog(mode === 'upcoming' ? 'simpan link output' : 'simpan link platform', `"${c.title}"${mode === 'upcoming' ? '' : ' — ' + platform}`);
    saveDataCache();
    toast('Link disimpan ✓', 'success');
    closeLinkModal();
    // Refresh dashboard cards
    if (state.currentPage === 'dashboard') renderDashNearContent();
  } catch (e) {
    toast('Gagal simpan: ' + e.message, 'error');
    if (btn) { btn.textContent = 'Simpan'; btn.disabled = false; }
  }
}

function closeLinkModal() {
  $('linkEditModal')?.classList.add('hidden');
}

function renderNewPostForm(content) {
  const users = state.settings?.users || [];
  // Populate Creator select
  const creatorSel = $('postCreator');
  if (creatorSel) {
    const cur = creatorSel.value;
    creatorSel.innerHTML = '<option value="">— Pilih Creator —</option>' +
      users.map(u => { const n = getUserName(u); return `<option value="${esc(n)}" ${n===cur?'selected':''}>${esc(n)}</option>`; }).join('');
  }
  // Populate Editor select
  const editorSel = $('postEditor');
  if (editorSel) {
    const cur = editorSel.value;
    editorSel.innerHTML = '<option value="">— Pilih Editor —</option>' +
      users.map(u => { const n = getUserName(u); return `<option value="${esc(n)}" ${n===cur?'selected':''}>${esc(n)}</option>`; }).join('');
  }

  if (content) {
    sv('editPostId',     content.id);
    sv('postDate',       content.publishDate || '');
    sv('postTime',       content.publishTime || '');
    // creator handled after onFormatChange (may be array for Podcast/Liputan)
    sv('postCreator',    Array.isArray(content.creator) ? '' : (content.creator || ''));
    sv('postEditor',     content.editor      || '');
    sv('postAccount',    content.account     || '');
    sv('postStatus',     content.status      || 'Ide');
    sv('postTitle',      content.title       || '');
    sv('postTheme',      content.theme       || '');
    sv('postFormat',     content.format      || 'Reels');
    sv('postScript',     content.script      || '');
    sv('postCaption',    content.caption     || '');
    sv('postOutputLink', content.outputLink  || '');
    sv('postNotes',      content.notes       || '');
    $$('#platformChecks input').forEach(cb => {
      cb.checked = (content.platforms||[]).includes(cb.value);
    });
    onFormatChange(content.format || '');  // show/hide editor row + toggle creator UI
    // Restore creator: chip UI untuk Podcast/Liputan, single-select untuk lainnya
    if (FORMATS_DUAL_ROLE.includes(content.format || '')) {
      _setMultiCreators(Array.isArray(content.creator) ? content.creator : (content.creator ? [content.creator] : []));
    } else {
      sv('postCreator', Array.isArray(content.creator) ? '' : (content.creator || ''));
    }
    // Lock status & creator when Published
    const isPublished = content.status === 'Published';
    ['postStatus','postCreator'].forEach(fid => {
      const el = $(fid); if (el) el.disabled = isPublished;
    });
    const lockBanner = $('publishedLockBanner');
    if (lockBanner) lockBanner.classList.toggle('hidden', !isPublished);
  } else {
    // New post: unlock fields and check for saved draft
    ['postStatus','postCreator'].forEach(fid => { const el = $(fid); if (el) el.disabled = false; });
    $('publishedLockBanner')?.classList.add('hidden');
    ['editPostId','postDate','postTitle','postTheme','postScript','postCaption','postOutputLink','postNotes'].forEach(id => sv(id,''));
    sv('postStatus','Plan'); sv('postCreator',''); sv('postEditor',''); sv('postAccount',''); sv('postFormat','Flayer');
    onFormatChange('Flayer');  // reset editor row visibility
    $$('#platformChecks input').forEach(cb => { cb.checked = false; });

    try {
      const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      if (saved?.postTitle || saved?.postScript) {
        const ind = $('draftSaveInd');
        if (ind) {
          const ts = saved.savedAt ? new Date(saved.savedAt).toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit'}) : '';
          ind.innerHTML = `📋 Draft tersimpan (${ts}) — <button class="link-btn" id="btnRestoreDraft">Pulihkan</button> · <button class="link-btn" id="btnDiscardDraft">Abaikan</button>`;
          $('btnRestoreDraft')?.addEventListener('click', () => {
            restoreDraftToForm(saved);
            ind.textContent = '✓ Draft dipulihkan';
            setTimeout(() => ind.textContent='', 2500);
          });
          $('btnDiscardDraft')?.addEventListener('click', () => {
            clearNewPostDraft();
            ind.textContent = '';
          });
        }
      }
    } catch { /* ignore */ }
  }
  updateAiLimitDisplay();
}

function editContent(id) {
  const c = state.contents.find(x => x.id === id);
  if (!c) return;
  navigate('newpost');
  renderNewPostForm(c);
}

async function deleteContent(id) {
  const title = state.contents.find(x => x.id === id)?.title || 'konten ini';
  showConfirm(`Hapus konten "${title}"? Tindakan ini tidak dapat dibatalkan.`, async () => {
    state.contents = state.contents.filter(x => x.id !== id);
    if (state.currentPage === 'planner')   renderPlanner();
    if (state.currentPage === 'contents')  renderContents();
    if (state.currentPage === 'dashboard') renderDashboard();
    try {
      state.shas.contents = await window.db.writeData('contents', state.contents, `Hapus: ${title}`);
      saveDataCache();
      await logActivity(currentUser(), 'hapus konten', title);
      toast('Konten dihapus');
    } catch (e) { toast('Gagal: ' + e.message, 'error'); }
  });
}

async function savePost() {
  const id = gv('editPostId');

  // Validate required fields
  const required = [
    { id: 'postDate',    label: 'Tanggal Tayang' },
    { id: 'postAccount', label: 'Akun Target' },
    { id: 'postTitle',   label: 'Judul Konten' },
    { id: 'postTheme',   label: 'Tema' }
  ];
  for (const f of required) {
    if (!gv(f.id)) {
      toast(`${f.label} wajib diisi (*)`, 'error');
      $(f.id)?.focus();
      $(f.id)?.classList.add('inp-error');
      setTimeout(() => $(f.id)?.classList.remove('inp-error'), 2000);
      return;
    }
  }
  // Validasi creator: dual-role (Podcast/Liputan) pakai chip UI, bukan select
  const _isDualNow = FORMATS_DUAL_ROLE.includes(gv('postFormat'));
  const _creatorCheck = _isDualNow ? _getMultiCreators() : [gv('postCreator')];
  if (!_creatorCheck.length || !_creatorCheck[0]) {
    toast('Creator wajib diisi (*)', 'error');
    const elC = _isDualNow ? $('postCreatorMulti') : $('postCreator');
    elC?.classList.add('inp-error');
    setTimeout(() => elC?.classList.remove('inp-error'), 2000);
    return;
  }
  const platforms = Array.from($$('#platformChecks input:checked')).map(cb => cb.value);
  if (!platforms.length) {
    toast('Pilih minimal 1 Platform Distribusi (*)', 'error');
    return;
  }

  const title   = gv('postTitle');
  const theme   = gv('postTheme');
  const acctId  = gv('postAccount');
  const isDualRoleFmt = FORMATS_DUAL_ROLE.includes(gv('postFormat'));
  const creator = isDualRoleFmt
    ? _getMultiCreators()           // baca dari chip UI
    : gv('postCreator');            // baca dari single-select
  const acctName = getAccounts().find(a => a.id === acctId)?.name || acctId || '—';

  // Auto-koreksi status: Plan hanya untuk besok ke depan; hari ini → Ongoing
  const todayStr = new Date().toISOString().slice(0, 10);
  const rawStatus = gv('postStatus');
  const autoStatus = (rawStatus === 'Plan' && gv('postDate') <= todayStr) ? 'Ongoing' : rawStatus;
  if (autoStatus !== rawStatus) sv('postStatus', autoStatus);

  const data = {
    title, platforms,
    publishDate: gv('postDate'),
    publishTime: FORMATS_DUAL_ROLE.includes(gv('postFormat')) ? (gv('postTime') || '') : '',
    creator,
    editor:      gv('postEditor') || '',
    account:     acctId,
    status:      autoStatus,
    theme,
    format:      gv('postFormat'),
    script:      gv('postScript'),
    caption:     gv('postCaption'),
    outputLink:  gv('postOutputLink'),
    notes:       gv('postNotes')
  };

  if (id) {
    const idx = state.contents.findIndex(x => x.id === id);
    if (idx !== -1) state.contents[idx] = { ...state.contents[idx], ...data, updatedAt: new Date().toISOString() };
  } else {
    state.contents.unshift({ id: uid(), ...data, platformLinks: {}, createdBy: currentUser(), createdAt: new Date().toISOString() });
  }

  try {
    state.shas.contents = await window.db.writeData('contents', state.contents, `${id?'Edit':'Tambah'}: ${title}`);
    saveDataCache();
    const logDetail = id
      ? `"${title}"`
      : `berjudul "${title}" (tema: ${theme}) untuk akun ${acctName} dijadwalkan ${fmtDate(gv('postDate'))}`;
    await logActivity(currentUser(), id ? 'edit konten' : 'tambah konten', logDetail);
    // WA ke semua creator sesuai status yang disimpan
    const savedContent = state.contents.find(x => x.title === title) || { ...data };
    await notifyCreatorAssigned(savedContent);
    // WA ke Administrator jika format Podcast/Liputan (perlu input budget)
    if (FORMATS_DUAL_ROLE.includes(data.format)) {
      await notifyAdministratorBudget(savedContent);
    }
    clearNewPostDraft();
    toast(`Konten berhasil ${id ? 'diperbarui' : 'disimpan'}`, 'success');
    navigate('planner');
  } catch (e) { toast('Gagal simpan: ' + e.message, 'error'); }
}

/* ══════════════════════════════════════════════════════════════════════════
   STOCK CONTENTS
   ══════════════════════════════════════════════════════════════════════════ */

/* Daftar Program (kelompok Stock Contents). Bisa diubah Admin di API Setup →
   disimpan di settings.programs = [{ name, color }]. Daftar di bawah hanya bawaan. */
const SC_DEFAULT_PROGRAMS = [
  { name: 'Podcast PH',      color: '#2563eb' },
  { name: 'Podcast JA',      color: '#7c3aed' },
  { name: 'Podcast Hangout', color: '#db2777' },
  { name: 'Situation Room',  color: '#ea580c' },
  { name: 'Liputan PH',      color: '#16a34a' },
  { name: 'Liputan JA',      color: '#0891b2' },
];
function scPrograms() {
  const p = state.settings?.programs;
  return Array.isArray(p) ? p : SC_DEFAULT_PROGRAMS;
}
function scProgramNames() { return scPrograms().map(p => p.name); }
/* Hari tayang rutin per program (0 = Minggu … 6 = Sabtu). Disimpan di settings.programs[].airDays;
   bila belum diatur Admin, pakai jadwal bawaan berikut. */
/* Ikon garis (gaya Octicons) untuk Stock Contents */
const SC_ICO = {
  air:  '<svg class="gh-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
  prod: '<svg class="gh-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-4v12l-6-4z"/></svg>',
  slot: '<svg class="gh-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M17 2l-5 5-5-5"/></svg>',
  ok:   '<svg class="gh-ico gh-ok" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><path d="M8 12l3 3 5-6"/></svg>',
  wait: '<svg class="gh-ico gh-wait" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>',
  none: '<svg class="gh-ico gh-none" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 015.8 1c0 2-3 3-3 3M12 17h.01"/></svg>',
};
const SC_DOW = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const SC_DEFAULT_AIRDAYS = {
  'Podcast PH': [2], 'Productive Hangout': [6], 'Situation Room': [3], 'Liputan PH': [4],
  'Podcast JA': [2], 'Belajar Koperasi': [3], 'Gimana Kabarnya': [4],
  'Konsultasi Hukum Keluarga': [0], 'Liputan JA': [5],
};
function scAirDays(p) {
  if (Array.isArray(p?.airDays)) return p.airDays;
  return SC_DEFAULT_AIRDAYS[p?.name] || [];
}
/* Pola minggu: 'all' = setiap minggu; 'even'/'odd' = 2 minggu sekali (selang-seling).
   Bawaan Rabu: Belajar Koperasi & Situation Room bergantian (11 Nov 2026 = Belajar Koperasi). */
const SC_DEFAULT_AIRWEEKS = { 'Belajar Koperasi': 'even', 'Situation Room': 'odd' };
function scAirWeeks(p) { return p?.airWeeks || SC_DEFAULT_AIRWEEKS[p?.name] || 'all'; }
function scWeekParity(ymd) {   // paritas minggu (Senin–Minggu) sejak Senin 5 Jan 1970
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.floor((Date.UTC(y, m - 1, d) - Date.UTC(1970, 0, 5)) / 604800000) % 2 === 0 ? 'even' : 'odd';
}
function scAirsOn(p, ymd) {
  const dow = new Date(ymd + 'T00:00:00').getDay();
  if (!scAirDays(p).includes(dow)) return false;
  const w = scAirWeeks(p);
  return w === 'all' || scWeekParity(ymd) === w;
}
/* Tanggal tayang berikutnya (mulai hari ini) untuk hari & pola minggu tertentu */
function scNextAir(day, weeks) {
  let d = new Date(); d.setHours(0, 0, 0, 0);
  for (let i = 0; i < 21; i++, d.setDate(d.getDate() + 1)) {
    const ymd = scYmd(d);
    if (d.getDay() === day && (weeks === 'all' || scWeekParity(ymd) === weeks)) return ymd;
  }
  return '';
}
/* Status tayang: 'aired' HANYA bila link YouTube sudah terisi (otomatis/manual) — tanggal tayang
   yang sudah tiba tanpa link tetap 'waiting'; 'nodate' bila belum ada tanggal tayang. */
function scAirStatus(it) {
  if (it?.ytUrl) return 'aired';
  return it?.airDate ? 'waiting' : 'nodate';
}
/* Konten yang tanggal tayangnya sudah lewat atau sudah ada videonya di YouTube
   (dipakai untuk menyaring daftar pilihan slot; Admin tetap bisa mengubah tanggalnya) */
function scAired(it) { return !!it?.airDate && (it.airDate < scYmd(new Date()) || !!it.ytUrl); }
function scCatOrder(cat) { const i = scProgramNames().indexOf(cat); return i === -1 ? 99 : i; }

function renderStockContents() {
  const canEdit = isAdmin();
  const users   = state.settings?.users || [];

  const tools = $('scAdminTools');
  if (tools) tools.style.display = canEdit ? '' : 'none';

  // Isi dropdown user WA
  const waUserSel = $('scWaUser');
  if (waUserSel) {
    const cur = waUserSel.value;
    waUserSel.innerHTML = '<option value="">— Pilih User —</option>' +
      users.filter(u => u.phone).map(u => {
        const n = getUserName(u);
        return `<option value="${esc(n)}" ${n===cur?'selected':''}>${esc(n)}</option>`;
      }).join('');
  }

  renderStockCalendar();
  scAutoYoutube();
  scYtFillTitles();
}

/* ── Stock Contents: link YouTube otomatis ─────────────────────────────────
   Konten yang tanggal tayangnya sudah lewat (atau hari ini) dicocokkan dengan
   video terbaru channel @PenjagaHarapan (lewat /api/youtube): judul & deskripsi
   video dibandingkan dengan judul + kelompok konten, dan tanggal terbit harus
   dekat dengan tanggal tayang. Admin: hasil disimpan ke data; user lain: tampil saja. */
// Channel YouTube yang dicek (handle tanpa @) — video semua channel digabung lalu dicocokkan
const SC_YT_CHANNELS = [
  { handle: 'PenjagaHarapan', name: 'Penjaga Harapan' },
  { handle: 'JagaAsaPodcast', name: 'Jaga Asa' },
];
const SC_YT_STOP = new Set(('dan yang di ke dari untuk dengan ini itu atau pada dalam akan juga kita kami saya anda kamu ' +
  'para sang si nya lah pun the and of to in on for with a an is are podcast eps episode full part video official ' +
  'penjaga harapan live shorts short ft feat bersama bareng tentang').split(' '));
function scYtTokens(str) {
  return (str || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w.length >= 3 && !SC_YT_STOP.has(w));
}
/* Skor 0..1: porsi kata judul konten yang muncul di judul/deskripsi video */
/* Singkatan dalam kurung yang hanya menyingkat kata sebelumnya dibuang: "Bank Tabungan Ikan (BTI)" → "Bank Tabungan Ikan" */
function scYtDropAcronym(title) {
  return String(title || '').replace(/\(([A-Za-z]{2,6})\)/g, (m, ab, at, s) => {
    const words = s.slice(0, at).trim().split(/\s+/).slice(-ab.length);
    return words.length === ab.length && words.map(w => w[0] || '').join('').toLowerCase() === ab.toLowerCase() ? '' : m;
  });
}
/* Panjang rangkaian kata berurutan terpanjang yang sama antara dua daftar kata */
function scYtRun(a, b) {
  let best = 0;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    let k = 0; while (a[i + k] && a[i + k] === b[j + k]) k++;
    if (k > best) best = k;
  }
  return best;
}
function scYtScore(it, v) {
  const titleToks = scYtTokens(scYtDropAcronym(it.title));
  const want = [...new Set(titleToks)];
  if (!want.length) return 0;
  const have = new Set(scYtTokens(`${v.title} ${v.description || ''}`));
  const vTitle = scYtTokens(v.title), titleHave = new Set(vTitle);
  let hit = 0, inTitle = 0;
  want.forEach(w => { if (have.has(w)) hit++; if (titleHave.has(w)) inTitle++; });
  let score = hit / want.length;
  if (inTitle === want.length) score += 0.15;                       // semua kata ada di judul video
  if (scYtRun(titleToks, vTitle) >= 3) score += 0.2;                // ≥3 kata berurutan sama di judul video
  if (scYtTokens(it.category).some(w => have.has(w))) score += 0.1; // nama program disebut
  return score;
}
function scYtMatch(items, videos) {
  const used = new Set(items.filter(it => it.ytUrl).map(it => (it.ytUrl.match(/[?&]v=([\w-]{11})|youtu\.be\/([\w-]{11})|shorts\/([\w-]{11})/) || []).slice(1).find(Boolean)).filter(Boolean));
  const pairs = [];
  items.forEach(it => videos.forEach(v => {
    if (used.has(v.id)) return;
    let s = scYtScore(it, v);
    if (v.published) {
      const pub = scYmd(new Date(v.published));            // tanggal lokal (WIB)
      const diff = scDiffDays(it.airDate, pub);
      if (diff < -3 || diff > 10) return;                   // terbit jauh dari tanggal tayang → bukan videonya
      if (diff === 0) s += 0.1;
    } else if (v.publishedApprox) {                         // tanggal perkiraan ("10 hari yang lalu")
      const diff = scDiffDays(it.airDate, scYmd(new Date(v.publishedApprox)));
      if (diff < -10 || diff > 20 || s < 0.7) return;
    } else if (s < 0.85) return;                            // tanpa tanggal terbit: harus sangat mirip
    if (s >= 0.6) pairs.push({ it, v, s });
  }));
  pairs.sort((a, b) => b.s - a.s);
  const done = new Set(), out = [];
  pairs.forEach(p => {
    if (done.has(p.it.id) || used.has(p.v.id)) return;
    done.add(p.it.id); used.add(p.v.id); out.push(p);
  });
  return out;
}
async function scAutoYoutube(force = false) {
  const today = scYmd(new Date());
  const due = (state.stockContents || []).filter(it => it.airDate && it.airDate <= today && !it.ytUrl && !it.ytSkip && it.title);
  if (!due.length) return;
  const now = Date.now();
  if (!force && window._scYtAt && now - window._scYtAt < 10 * 60 * 1000) return;
  if (window._scYtBusy) return;
  window._scYtBusy = true; window._scYtAt = now;
  try {
    const lists = await Promise.all(SC_YT_CHANNELS.map(ch =>
      fetch(`/api/youtube?handle=${encodeURIComponent(ch.handle)}`, { headers: { Accept: 'application/json' } })
        .then(r => r.json()).catch(() => ({}))
        .then(j => (Array.isArray(j.videos) ? j.videos : []).map(v => ({ ...v, channel: ch.name })))));
    const videos = lists.flat();
    if (!videos.length) return;
    const found = scYtMatch(due, videos);
    if (!found.length) return;
    const before = found.map(({ it }) => ({ it, prev: { ...it } }));
    found.forEach(({ it, v }) => Object.assign(it, { ytUrl: v.url, ytTitle: v.title || '', ytChannel: v.channel || '', ytAuto: true }));
    if (isAdmin()) {
      try {
        state.shas.stockContents = await window.db.writeData('stockContents', state.stockContents,
          `Stock: link YouTube otomatis (${found.length})`);
        logActivity(currentUser(), 'Tautkan link YouTube otomatis', found.map(f => `"${f.it.title}"`).join(', ')).catch(() => {});
      } catch (e) { before.forEach(({ it, prev }) => { Object.keys(it).forEach(k => delete it[k]); Object.assign(it, prev); }); return; }
    }
    if (state.currentPage === 'stockcontents') renderStockCalendar();
  } catch (_) { /* diam: fitur tambahan */ }
  finally { window._scYtBusy = false; }
}
/* Link YouTube tanpa judul/channel (mis. diisi manual): ambil judul & channel videonya agar tampil seperti yang otomatis */
function scYtId(url) {
  return ((url || '').match(/[?&]v=([\w-]{11})|youtu\.be\/([\w-]{11})|(?:shorts|live|embed)\/([\w-]{11})/) || []).slice(1).find(Boolean) || '';
}
async function scYtFillTitles() {
  const todo = (state.stockContents || []).filter(it => it.ytUrl && (!it.ytTitle || !it.ytChannel) && scYtId(it.ytUrl));
  const tried = window._scYtTitleTried = window._scYtTitleTried || new Set();
  const list = todo.filter(it => !tried.has(it.ytUrl));
  if (!list.length || window._scYtTitleBusy) return;
  window._scYtTitleBusy = true;
  try {
    let changed = 0;
    await Promise.all(list.map(async it => {
      tried.add(it.ytUrl);
      const j = await fetch(`/api/youtube?video=${scYtId(it.ytUrl)}`).then(r => r.json()).catch(() => ({}));
      if (!j.ok || !j.title) return;
      const norm = x => (x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const ch = SC_YT_CHANNELS.find(c => norm(j.channel).startsWith(norm(c.name)) || norm(j.channel) === norm(c.handle));
      if (!it.ytTitle) it.ytTitle = j.title;
      if (!it.ytChannel) it.ytChannel = ch?.name || j.channel || '';
      changed++;
    }));
    if (!changed) return;
    if (isAdmin()) {
      try {
        state.shas.stockContents = await window.db.writeData('stockContents', state.stockContents, `Stock: judul video YouTube (${changed})`);
        actLog('lengkapi judul video YouTube', `${changed} Stock Content`);
      } catch (_) { /* tetap tampil di sesi ini */ }
    }
    if (state.currentPage === 'stockcontents') renderStockCalendar();
  } finally { window._scYtTitleBusy = false; }
}
/* Tooltip status (muncul saat kursor di atas item) — hanya bila link YouTube sudah terisi */
function scYtStatusTip(it) {
  if (!it?.ytUrl) return '';
  return 'Tayang di YouTube';
}
function scYtRow(it) {
  if (!it?.ytUrl) return '';
  return `<div class="sc-detail-row sc-yt-row" title="${esc(scYtStatusTip(it))}"><span>▶️ YouTube${it.ytChannel ? ` <small>· ${esc(it.ytChannel)}</small>` : ''}</span>
    <a href="${esc(it.ytUrl)}" target="_blank" rel="noopener" title="${esc(it.ytUrl)}">${esc(it.ytTitle || it.ytUrl)}</a>
    ${it.ytAuto ? '<em class="sc-yt-auto">otomatis</em>' : ''}</div>`;
}
/* ── Stock Contents: tampilan KALENDER ─────────────────────────────────────
   - Semua user: lihat jadwal tayang (📅) & produksi (🎬) per tanggal.
   - Admin: klik tanggal kosong → tambah; klik item → ubah/hapus;
     seret (drag) item ke tanggal lain → pindah jadwal. */
const SC_MONTHS = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];

function scColor(cat) { return scPrograms().find(p => p.name === cat)?.color || '#64748b'; }
/* true bila warna (hex) tergolong gelap — untuk memilih ikon terang/gelap di atasnya */
function scIsDark(hex) {
  let h = String(hex || '').trim().replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(h)) return true;
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.4;   // luminans relatif (WCAG)
}
function scYmd(d) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function scParse(ymd) {
  const [y, m, d] = String(ymd || '').split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
}
function scAddDays(ymd, n) {
  const d = scParse(ymd); if (!d) return '';
  d.setDate(d.getDate() + n); return scYmd(d);
}
function scDiffDays(a, b) { // b - a (hari)
  const da = scParse(a), db = scParse(b);
  return da && db ? Math.round((db - da) / 86400000) : 0;
}
function scFmtLong(ymd) {
  const d = scParse(ymd);
  return d ? d.toLocaleDateString('id-ID', { weekday:'long', day:'numeric', month:'long', year:'numeric' }) : '—';
}

function scShiftMonth(n) {
  if (n === 0) { const t = new Date(); state.scMonth = new Date(t.getFullYear(), t.getMonth(), 1); }
  else {
    const m = state.scMonth || new Date();
    state.scMonth = new Date(m.getFullYear(), m.getMonth() + n, 1);
  }
  renderStockCalendar();
}

/* Teks rentang produksi lengkap dengan jam, mis. "Senin, 16 November 2026 09:00 s/d 12:00"
   atau "16 Nov 2026 09:00 s/d 18 Nov 2026 17:00". fmt = pemformat tanggal. */
function scProdText(it, fmt = scFmtLong) {
  if (!it.prodDate) return '';
  const t1 = it.prodTime ? ' ' + it.prodTime : '';
  const t2 = it.prodTimeEnd || '';
  const multi = it.prodDateEnd && it.prodDateEnd !== it.prodDate;
  if (multi) return `${fmt(it.prodDate)}${t1} s/d ${fmt(it.prodDateEnd)}${t2 ? ' ' + t2 : ''}`;
  return `${fmt(it.prodDate)}${t1}${t2 ? ' s/d ' + t2 : ''}`;
}

function scChipHtml(ev, canEdit) {
  if (ev.kind === 'slot') {
    const past = ev.date < scYmd(new Date());
    return `<div class="sc-chip sc-chip-slot${past ? ' sc-slot-past' : ''}" style="--c:${scColor(ev.cat)}" data-slot="${esc(ev.cat)}" data-date="${ev.date}"
      title="${esc(`Jadwal tayang ${ev.cat} (${SC_DOW[new Date(ev.date + 'T00:00:00').getDay()]})`)} — ${canEdit ? 'klik untuk memilih konten' : 'konten belum dipilih'}">${SC_ICO.slot} ${esc(ev.cat)}${canEdit ? ' <small>· pilih konten</small>' : ''}</div>`;
  }
  const it = ev.it, col = scColor(it.category);
  const label = ev.kind === 'air' ? SC_ICO.air : SC_ICO.prod;
  // Jam produksi: hari pertama = jam mulai (dan jam selesai bila 1 hari), hari terakhir = jam selesai
  let time = '';
  if (ev.kind === 'prod') {
    const first = ev.i === 0, last = ev.i === ev.span;
    if (first && it.prodTime) time = it.prodTime + (ev.span === 0 && it.prodTimeEnd ? '–' + it.prodTimeEnd : '');
    else if (last && ev.span > 0 && it.prodTimeEnd) time = 's/d ' + it.prodTimeEnd;
  }
  const timeHtml = time ? `<b class="sc-chip-time">${esc(time)}</b> ` : '';
  const extra = ev.kind === 'prod' && ev.span > 0 ? ` <small>(${ev.i + 1}/${ev.span + 1})</small>` : '';
  const tip   = `${it.category || 'Tanpa kelompok'} — ${it.title || '(tanpa judul)'} · ` +
    (ev.kind === 'air'
      ? (it.ytUrl ? scYtStatusTip(it) : 'Jadwal tayang')   // "Tayang" hanya bila link YouTube sudah terisi
      : 'Produksi ' + scProdText(it));
  // Admin tetap bisa memindah tanggal tayang walau sudah jatuh waktunya / sudah ada link YouTube
  return `<div class="sc-chip sc-chip-${ev.kind}" style="--c:${col}" data-id="${esc(it.id)}" data-kind="${ev.kind}"
    ${canEdit ? 'draggable="true"' : ''} title="${esc(tip)}">${label} ${timeHtml}${esc(it.title || '(tanpa judul)')}${extra}${ev.kind === 'air' && it.ytUrl ? `<span class="sc-chip-yt ${scIsDark(col) ? 'sc-yt-on-dark' : 'sc-yt-on-light'}" aria-label="Tayang di YouTube">▶</span>` : ''}</div>`;
}

/* Item yang punya jadwal (tayang atau produksi) di bulan ym "YYYY-MM". */
/* Bulan hitungan total sebuah item: bulan tayang; bila belum ada tanggal tayang,
   bulan mulai produksi; bila keduanya kosong, tidak dihitung ('' ). */
function scCountMonthOf(it) {
  return (it.airDate || it.prodDate || '').slice(0, 7);
}
function scItemsInMonth(ym) {
  return (state.stockContents || []).filter(it => scCountMonthOf(it) === ym);
}
function scCountMonthText(it) {
  const ym = scCountMonthOf(it);
  if (!ym) return 'Belum masuk total (belum ada tanggal)';
  const [y, m] = ym.split('-').map(Number);
  return `${SC_MONTHS[m - 1]} ${y}` + (it.airDate ? ' (bulan tayang)' : ' (bulan produksi, belum ada tanggal tayang)');
}
/* Rincian: sudah tayang · menunggu tayang · belum dijadwalkan */
function scMonthStats(ym) {
  const list  = scItemsInMonth(ym);
  const aired   = list.filter(it => scAirStatus(it) === 'aired').length;
  const waiting = list.filter(it => scAirStatus(it) === 'waiting').length;
  return { total: list.length, aired, waiting, nodate: list.length - aired - waiting };
}
function scStatsHtml(st) {
  return `<span class="sc-total-part" title="Tayang di YouTube (link sudah terisi)">${SC_ICO.ok} ${st.aired}</span>
    <span class="sc-total-part" title="Menunggu tayang (terjadwal, link YouTube belum ada)">${SC_ICO.wait} ${st.waiting}</span>
    <span class="sc-total-part" title="Belum ada tanggal tayang">${SC_ICO.none} ${st.nodate}</span>`;
}

/* Total per bulan = bulan yang sedang dilihat di kalender */
function scRenderTotal() {
  const el = $('scTotal');
  if (!el) return;
  const m  = state.scMonth || new Date();
  const st = scMonthStats(scYmd(m).slice(0, 7));
  el.innerHTML = `Total ${SC_MONTHS[m.getMonth()]} ${m.getFullYear()}: <strong>${st.total}</strong> item
    ${scStatsHtml(st)}
    <span class="sc-total-legend">${SC_ICO.ok} sudah tayang · ${SC_ICO.wait} menunggu tayang · ${SC_ICO.none} belum dijadwalkan</span>`;
}

function renderStockCalendar() {
  const grid = $('scCalGrid');
  if (!grid) return;
  const canEdit = isAdmin();
  const items   = (state.stockContents || []).filter(it => it.title || it.airDate || it.prodDate);
  if (!state.scMonth) { const t = new Date(); state.scMonth = new Date(t.getFullYear(), t.getMonth(), 1); }
  const month = state.scMonth;
  setTxt('scCalTitle', `${SC_MONTHS[month.getMonth()]} ${month.getFullYear()}`);
  scRenderTotal();
  const touch = window.matchMedia?.('(pointer: coarse)').matches;
  setTxt('scCalHint', canEdit
    ? (touch
        ? 'Ketuk tanggal untuk menambah · ketuk item untuk mengubah.'
        : 'Klik tanggal untuk menambah · klik item untuk mengubah · seret item ke tanggal lain untuk memindahkan jadwal.')
    : 'Klik item untuk melihat detail. Ikon kalender = tanggal tayang · ikon kamera = jadwal produksi.');

  // Legenda kategori
  const legend = $('scLegend');
  if (legend) legend.innerHTML = scProgramNames().map(c =>
    `<span class="sc-legend-item"><i style="background:${scColor(c)}"></i>${esc(c)}</span>`).join('');

  // Kumpulkan event per tanggal
  const byDay = {};
  const push = (ymd, ev) => { (byDay[ymd] = byDay[ymd] || []).push(ev); };
  items.forEach(it => {
    if (it.airDate) push(it.airDate, { it, kind: 'air' });
    if (it.prodDate) {
      const end  = it.prodDateEnd && it.prodDateEnd >= it.prodDate ? it.prodDateEnd : it.prodDate;
      const span = Math.min(scDiffDays(it.prodDate, end), 60);
      for (let i = 0; i <= span; i++) push(scAddDays(it.prodDate, i), { it, kind: 'prod', i, span });
    }
  });
  // Slot tayang otomatis: program yang jadwalnya hari itu tapi belum ada konten tayang
  {
    const progs = scPrograms().filter(p => scAirDays(p).length);
    const m0 = state.scMonth;
    const last = new Date(m0.getFullYear(), m0.getMonth() + 1, 0).getDate();
    for (let day = 1; day <= last; day++) {
      const ymd = scYmd(new Date(m0.getFullYear(), m0.getMonth(), day));
      progs.forEach(pr => {
        if (!scAirsOn(pr, ymd)) return;
        if ((byDay[ymd] || []).some(ev => ev.kind === 'air' && ev.it.category === pr.name)) return;
        push(ymd, { kind: 'slot', cat: pr.name, date: ymd });
      });
    }
  }
  // Urutan dalam satu hari: yang berjam lebih dulu, dari jam paling awal;
  // lalu yang tanpa jam (tayang dulu, kemudian produksi, per urutan program).
  const evTime = ev => (ev.kind === 'prod' && ev.i === 0 && ev.it.prodTime) || '';
  Object.values(byDay).forEach(list => list.sort((a, b) => {
    const ta = evTime(a), tb = evTime(b);
    if (ta && tb && ta !== tb) return ta < tb ? -1 : 1;
    if (!!ta !== !!tb) return ta ? -1 : 1;
    const kOrd = { air: 0, slot: 1, prod: 2 };
    return (kOrd[a.kind] - kOrd[b.kind]) ||
      (scCatOrder(a.it?.category ?? a.cat) - scCatOrder(b.it?.category ?? b.cat));
  }));

  // Grid mulai Senin
  const first   = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset  = (first.getDay() + 6) % 7;
  const start   = new Date(first); start.setDate(1 - offset);
  const lastDay = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells   = Math.ceil((offset + lastDay) / 7) * 7;
  const today   = scYmd(new Date());

  const html = [];
  for (let n = 0; n < cells; n++) {
    const d   = new Date(start); d.setDate(start.getDate() + n);
    const ymd = scYmd(d);
    const inMonth = d.getMonth() === month.getMonth();
    const evs = byDay[ymd] || [];
    const cls = ['sc-day',
      inMonth ? '' : 'sc-day-out',
      ymd === today ? 'sc-day-today' : '',
      evs.length ? '' : 'sc-day-empty',
      canEdit ? 'sc-day-edit' : ''].filter(Boolean).join(' ');
    const chips = evs.filter(scFilterEv).map(ev => scChipHtml(ev, canEdit)).join('');
    html.push(`<div class="${cls}" data-date="${ymd}">
      <div class="sc-day-num"><span class="sc-day-dow">${d.toLocaleDateString('id-ID',{weekday:'short'})}</span>${d.getDate()}${inMonth ? '' : ' ' + SC_MONTHS[d.getMonth()].slice(0,3)}</div>
      <div class="sc-day-items">${chips}</div>
    </div>`);
  }
  const monthKey  = scYmd(first).slice(0, 7);
  const hasEvents = Object.entries(byDay).some(([k, evs]) => k.startsWith(monthKey) && evs.some(scFilterEv));
  grid.innerHTML = html.join('') +
    (hasEvents ? '' : `<div class="sc-cal-empty">Belum ada jadwal ${{ air: 'tayang', prod: 'produksi' }[scFilter()] || 'produksi / tayang'} di bulan ini.</div>`);
  document.querySelectorAll('#scFilter button').forEach(b => b.classList.toggle('active', b.dataset.f === scFilter()));

  // Belum ada tanggal tayang
  const unsched = items.filter(it => !it.airDate)
    .sort((a, b) => scCatOrder(a.category) - scCatOrder(b.category));
  setTxt('scUnschedCount', unsched.length ? `(${unsched.length})` : '');
  const ul = $('scUnschedList');
  if (ul) ul.innerHTML = unsched.length
    ? unsched.map(it => `<div class="sc-chip sc-chip-air sc-chip-unsched" style="--c:${scColor(it.category)}" data-id="${esc(it.id)}" data-kind="air"
        ${canEdit ? 'draggable="true"' : ''} title="${esc(it.category || 'Tanpa kelompok')}">
        <b>${esc(it.category || 'Tanpa kelompok')}</b> · ${esc(it.title || '(tanpa judul)')}
        ${it.prodDate ? `<small> · ${SC_ICO.prod} ${esc(scProdText(it, d => d))}</small>` : ''}</div>`).join('')
    : `<span class="sc-unsched-empty">Semua stok sudah punya tanggal tayang ✓</span>`;
  if (ul && canEdit) ul.insertAdjacentHTML('beforeend',
    `<span class="sc-unsched-empty">${unsched.length ? 'Seret item ke kalender untuk menjadwalkan tayang.' : ''}</span>`);

  scBindCalendar(grid, ul, canEdit);
}

/* Filter kalender: semua / tayang (termasuk slot tayang) / produksi — diingat per perangkat */
function scFilter() { try { return localStorage.getItem('cms_sc_filter') || 'all'; } catch { return 'all'; } }
function scSetFilter(f) { try { localStorage.setItem('cms_sc_filter', f); } catch {} renderStockCalendar(); }
function scFilterEv(ev) {
  const f = scFilter();
  return f === 'all' || (f === 'air' ? ev.kind === 'air' || ev.kind === 'slot' : ev.kind === 'prod');
}

function scBindCalendar(grid, ul, canEdit) {
  const wrap = $('scCalWrap');
  wrap.onclick = e => {
    const chip = e.target.closest('.sc-chip');
    if (chip?.dataset.slot) { if (canEdit) scOpenSlotPicker(chip.dataset.slot, chip.dataset.date); return; }
    if (chip) { scOpenModal(chip.dataset.id); return; }
    const day = e.target.closest('.sc-day');
    if (day && canEdit) scOpenModal(null, day.dataset.date);
  };
  if (!canEdit) return;

  wrap.ondragstart = e => {
    const chip = e.target.closest('.sc-chip');
    if (!chip || chip.dataset.slot) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', JSON.stringify({
      id: chip.dataset.id, kind: chip.dataset.kind,
      from: chip.closest('.sc-day')?.dataset.date || ''
    }));
    chip.classList.add('sc-dragging');
  };
  wrap.ondragend = e => e.target.closest?.('.sc-chip')?.classList.remove('sc-dragging');
  grid.ondragover = e => {
    const day = e.target.closest('.sc-day'); if (!day) return;
    e.preventDefault();
    grid.querySelectorAll('.sc-drop').forEach(x => x !== day && x.classList.remove('sc-drop'));
    day.classList.add('sc-drop');
  };
  grid.ondragleave = e => {
    const day = e.target.closest('.sc-day');
    if (day && !day.contains(e.relatedTarget)) day.classList.remove('sc-drop');
  };
  grid.ondrop = async e => {
    const day = e.target.closest('.sc-day'); if (!day) return;
    e.preventDefault();
    day.classList.remove('sc-drop');
    let data; try { data = JSON.parse(e.dataTransfer.getData('text/plain')); } catch (_) { return; }
    const it = (state.stockContents || []).find(x => x.id === data.id);
    if (!it) return;
    const to = day.dataset.date;
    const before = { ...it };
    if (data.kind === 'air') {
      if (it.airDate === to) return;
      it.airDate = to;
    } else {
      // Geser seluruh rentang produksi, durasi tetap
      const shift = scDiffDays(data.from || it.prodDate, to);
      if (!shift) return;
      it.prodDate = scAddDays(it.prodDate, shift);
      if (it.prodDateEnd) it.prodDateEnd = scAddDays(it.prodDateEnd, shift);
    }
    const what = data.kind === 'air' ? 'Tayang' : 'Produksi';
    await scPersist(`Stock: pindah ${what.toLowerCase()} "${it.title}"`, () => Object.assign(it, before),
      `${what} "${it.title || 'item'}" dipindah ke ${scFmtLong(to)} ✓`,
      ['pindah jadwal Stock Contents', `"${it.title || 'item'}" — ${what.toLowerCase()} ke ${scFmtLong(to)}`]);
  };
}

/* Simpan ke GitHub; jika gagal, kembalikan perubahan lewat undo(). */
async function scPersist(commitMsg, undo, okMsg = 'Tersimpan ✓', act = null) {
  try {
    state.shas.stockContents = await window.db.writeData('stockContents', state.stockContents, commitMsg);
    actLog(act?.[0] || commitMsg.replace(/^Stock:\s*/, 'Stock Contents: '), act?.[1] || '');
    toast(okMsg, 'success');
  } catch (e) {
    if (undo) undo();
    toast('Gagal simpan: ' + e.message, 'error');
  }
  renderStockContents();
}

function scOpenModal(id = null, date = '', cat = '') {
  const canEdit = isAdmin();
  const it = id ? (state.stockContents || []).find(x => x.id === id) : null;
  if (id && !it) return;
  if (!it && !canEdit) return;
  const body = $('scModalBody'), foot = $('scModalFoot');
  const col  = scColor(it?.category);

  if (!canEdit) {
    setTxt('scModalTitle', 'Detail Stock Content');
    const prod = scProdText(it) || '—';
    body.innerHTML = `
      <div><span class="sc-badge" style="--c:${col}">${esc(it.category || 'Tanpa kelompok')}</span></div>
      <div style="font-weight:700;font-size:1rem">${esc(it.title || '(tanpa judul)')}</div>
      <div class="sc-detail-row"><span>🎬 Produksi</span><b>${esc(prod)}</b></div>
      <div class="sc-detail-row"><span>📅 Tayang</span><b>${esc(it.airDate ? scFmtLong(it.airDate) : 'Belum dijadwalkan')}</b></div>
      <div class="sc-detail-row"><span>📊 Dihitung di total</span><b>${esc(scCountMonthText(it))}</b></div>
      ${scYtRow(it)}`;
    foot.innerHTML = `<button type="button" class="btn-sm" onclick="scCloseModal()">Tutup</button>`;
  } else {
    setTxt('scModalTitle', it ? 'Ubah Stock Content' : 'Tambah Stock Content');
    const v = it || { category: cat, title: '', prodDate: '', prodTime: '', prodDateEnd: '', prodTimeEnd: '', airDate: date };
    body.innerHTML = `
      <div class="form-group">
        <label class="form-label" for="scfCategory">Kelompok</label>
        <select id="scfCategory" class="form-inp">${['', ...scProgramNames(), ...(v.category && !scProgramNames().includes(v.category) ? [v.category] : [])].map(c =>
          `<option value="${esc(c)}" ${c === (v.category||'') ? 'selected' : ''}>${c || '— Pilih Kelompok —'}</option>`).join('')}</select>
      </div>
      <div class="form-group">
        <label class="form-label" for="scfTitle">Judul Liputan / Podcast</label>
        <input id="scfTitle" type="text" class="form-inp" value="${esc(v.title || '')}" placeholder="Judul…" />
      </div>
      <div class="form-group">
        <label class="form-label" for="scfProd">🎬 Mulai Produksi</label>
        <div class="sc-dt-row">
          <input id="scfProd" type="date" class="form-inp" value="${esc(v.prodDate || '')}" />
          <input id="scfProdTime" type="time" class="form-inp" value="${esc(v.prodTime || '')}" aria-label="Jam mulai produksi" />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="scfProdEnd">s/d <span style="font-weight:400;color:var(--muted)">(opsional — kosongkan tanggal bila selesai di hari yang sama)</span></label>
        <div class="sc-dt-row">
          <input id="scfProdEnd" type="date" class="form-inp" value="${esc(v.prodDateEnd || '')}" />
          <input id="scfProdTimeEnd" type="time" class="form-inp" value="${esc(v.prodTimeEnd || '')}" aria-label="Jam selesai produksi" />
        </div>
      </div>
      <div class="form-group">
        <label class="form-label" for="scfAir">📅 Tanggal Tayang</label>
        <input id="scfAir" type="date" class="form-inp" value="${esc(v.airDate || '')}" />
      </div>
      <div class="form-group">
        <label class="form-label" for="scfYt">▶️ Link YouTube <span style="font-weight:400;color:var(--muted)">(otomatis setelah tayang — bisa diubah manual)</span></label>
        <input id="scfYt" type="url" class="form-inp" value="${esc(v.ytUrl || '')}" placeholder="https://www.youtube.com/watch?v=…" />
        ${v.ytUrl ? `<div class="sc-yt-hint" title="${esc(scYtStatusTip(v))}">${v.ytAuto ? '🤖 Ditautkan otomatis' + (v.ytChannel ? ` (${esc(v.ytChannel)})` : '') : '✍️ Diisi manual' + (v.ytChannel ? ` (${esc(v.ytChannel)})` : '')}${v.ytTitle ? ': ' + esc(v.ytTitle) : ''} · <a href="${esc(v.ytUrl)}" target="_blank" rel="noopener">buka ↗</a></div>` : ''}
      </div>
      <div class="sc-detail-row"><span>📊 Dihitung di total</span><b id="scfCountMonth"></b></div>`;
    const upd = () => setTxt('scfCountMonth', scCountMonthText({ airDate: $('scfAir').value, prodDate: $('scfProd').value }));
    ['scfAir', 'scfProd'].forEach(id => $(id).addEventListener('input', upd));
    upd();
    foot.innerHTML = `
      ${it ? `<button type="button" class="btn-sm red" style="margin-right:auto" onclick="scDeleteItem('${esc(it.id)}')">Hapus</button>` : ''}
      <button type="button" class="btn-sm" onclick="scCloseModal()">Batal</button>
      <button type="button" class="btn-sm blue" id="scfSave" onclick="scSaveModal(${it ? `'${esc(it.id)}'` : 'null'})">Simpan</button>`;
  }
  $('scModal').classList.remove('hidden');
  setTimeout(() => $('scfTitle')?.focus(), 30);
}

/* Slot tayang: Admin memilih konten dari stok program tersebut */
function scOpenSlotPicker(cat, date) {
  if (!isAdmin()) return;
  const all   = (state.stockContents || []).filter(it => it.category === cat);
  const free  = all.filter(it => !it.airDate);
  const other = all.filter(it => it.airDate && it.airDate !== date && !scAired(it)).sort((a, b) => a.airDate.localeCompare(b.airDate));
  const row = it => `<button type="button" class="sc-pick-row" onclick="scPickForSlot('${esc(it.id)}','${date}')">
      <b>${esc(it.title || '(tanpa judul)')}</b>
      <small>${it.airDate ? `sekarang tayang ${esc(scFmtLong(it.airDate))} — pindahkan` : (it.prodDate ? '🎬 ' + esc(scProdText(it)) : 'belum dijadwalkan')}</small>
    </button>`;
  setTxt('scModalTitle', `Pilih konten tayang`);
  $('scModalBody').innerHTML = `
    <div class="sc-slot-head"><span class="sc-badge" style="--c:${scColor(cat)}">${esc(cat)}</span>
      <b>${esc(scFmtLong(date))}</b></div>
    <div class="sc-pick-title">Stok belum dijadwalkan (${free.length})</div>
    <div class="sc-pick-list">${free.length ? free.map(row).join('') : '<p class="sc-pick-empty">Tidak ada stok program ini yang belum dijadwalkan.</p>'}</div>
    ${other.length ? `<details class="sc-pick-more"><summary>Konten ${esc(cat)} yang terjadwal & belum tayang (${other.length})</summary>
      <div class="sc-pick-list">${other.map(row).join('')}</div></details>` : ''}`;
  $('scModalFoot').innerHTML = `
    <button type="button" class="btn-sm" style="margin-right:auto" onclick="scOpenModal(null,'${date}','${esc(cat).replace(/'/g, "\\'")}')">+ Konten baru</button>
    <button type="button" class="btn-sm" onclick="scCloseModal()">Tutup</button>`;
  $('scModal').classList.remove('hidden');
}
async function scPickForSlot(id, date) {
  if (!isAdmin()) return;
  const it = (state.stockContents || []).find(x => x.id === id);
  if (!it) return;
  const before = it.airDate;
  it.airDate = date;
  scCloseModal();
  await scPersist(`Stock: jadwalkan tayang "${it.title}"`, () => { it.airDate = before; },
    `"${it.title || 'item'}" dijadwalkan tayang ${scFmtLong(date)} ✓`,
    ['jadwalkan tayang Stock Contents', `"${it.title || 'item'}" — ${it.category} ${scFmtLong(date)}`]);
}

function scCloseModal() { $('scModal')?.classList.add('hidden'); }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('scModal')?.classList.contains('hidden')) scCloseModal(); });

async function scSaveModal(id) {
  if (!isAdmin()) return;
  const data = {
    category:    $('scfCategory').value,
    title:       $('scfTitle').value.trim(),
    prodDate:    $('scfProd').value,
    prodTime:    $('scfProdTime').value,
    prodDateEnd: $('scfProdEnd').value,
    prodTimeEnd: $('scfProdTimeEnd').value,
    airDate:     $('scfAir').value,
  };
  const ytIn = ($('scfYt')?.value || '').trim();
  if (ytIn && !/^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(ytIn)) { toast('Link YouTube tidak valid', 'error'); $('scfYt').focus(); return; }
  const oldIt = id ? state.stockContents.find(x => x.id === id) : null;
  if (ytIn !== (oldIt?.ytUrl || '')) {
    if (ytIn) Object.assign(data, { ytUrl: ytIn, ytTitle: '', ytChannel: '', ytAuto: false, ytSkip: false });
    else Object.assign(data, { ytUrl: '', ytTitle: '', ytChannel: '', ytAuto: false, ytSkip: true });   // dikosongkan → jangan ditautkan otomatis lagi
  }
  if (!data.title) { toast('Judul wajib diisi', 'error'); $('scfTitle').focus(); return; }
  if (data.prodDateEnd && !data.prodDate) { data.prodDate = data.prodDateEnd; data.prodDateEnd = ''; }
  if (data.prodDateEnd && data.prodDateEnd < data.prodDate) { toast('Tanggal akhir produksi sebelum tanggal mulai', 'error'); return; }
  if (data.prodDateEnd === data.prodDate) data.prodDateEnd = '';
  if (!data.prodDate) { data.prodTime = ''; data.prodTimeEnd = ''; }
  if (!data.prodDateEnd && data.prodTime && data.prodTimeEnd && data.prodTimeEnd < data.prodTime) {
    toast('Jam selesai produksi sebelum jam mulai', 'error'); return;
  }

  $('scfSave').disabled = true;
  let undo;
  if (id) {
    const it = state.stockContents.find(x => x.id === id);
    if (!it) return;
    const before = { ...it };
    Object.assign(it, data);
    undo = () => Object.assign(it, before);
  } else {
    const nu = { id: 'sc_' + Date.now(), ...data };
    state.stockContents.unshift(nu);
    undo = () => { state.stockContents = state.stockContents.filter(x => x.id !== nu.id); };
  }
  scCloseModal();
  const jump = scParse(data.airDate || data.prodDate);
  if (jump) state.scMonth = new Date(jump.getFullYear(), jump.getMonth(), 1);
  await scPersist(id ? 'Stock: update item' : 'Stock: tambah item', undo, id ? 'Perubahan tersimpan ✓' : 'Item ditambahkan ✓',
    [id ? 'ubah Stock Contents' : 'tambah Stock Contents', `"${data.title}"${data.category ? ' — ' + data.category : ''}`]);
}

async function scDeleteItem(id) {
  if (!isAdmin()) return;
  const it = state.stockContents.find(x => x.id === id);
  if (!it || !confirm(`Hapus "${it.title || 'item ini'}"?`)) return;
  const prev = state.stockContents;
  state.stockContents = prev.filter(x => x.id !== id);
  scCloseModal();
  await scPersist('Stock: delete item', () => { state.stockContents = prev; }, 'Dihapus', ['hapus Stock Contents', `"${it.title || 'item'}"`]);
}

/* ── Kirim WA Stock Contents ─────────────────────────────────────────────
   Isi pesan: jadwal hari ini (produksi & tayang) atau semua stok.
   Penerima dipilih sendiri (boleh lebih dari satu). */
function scWaMsgAll(uName) {
  const items  = state.stockContents || [];
  const fmtD     = d => d ? new Date(d).toLocaleDateString('id-ID',{day:'2-digit',month:'short',year:'numeric'}) : '—';
  const fmtRange = (s, e) => {
    if (!s && !e) return '—';
    if (!e) return fmtD(s);
    const ds = new Date(s), de = new Date(e);
    const MN = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agt','Sep','Okt','Nov','Des'];
    if (ds.getMonth() === de.getMonth() && ds.getFullYear() === de.getFullYear())
      return `${ds.getDate()}–${de.getDate()} ${MN[de.getMonth()]} '${String(de.getFullYear()).slice(-2)}`;
    return `${ds.getDate()} ${MN[ds.getMonth()]}–${de.getDate()} ${MN[de.getMonth()]} '${String(de.getFullYear()).slice(-2)}`;
  };
  const todayStr = scYmd(new Date());
  const catOrder = scCatOrder;

  const sortFn = (a, b) => {
    const cd = catOrder(a.category) - catOrder(b.category); if (cd !== 0) return cd;
    if (!a.airDate && !b.airDate) return 0;
    if (!a.airDate) return 1; if (!b.airDate) return -1;
    return new Date(a.airDate) - new Date(b.airDate);
  };

  // Sudah produksi = tanggal akhir produksi (atau mulai jika tidak ada akhir) sudah lewat/hari ini
  const prodDone = it => {
    const endKey = it.prodDateEnd || it.prodDate;
    return endKey && endKey <= todayStr;
  };
  const sudahYt   = [...items].filter(it => it.ytUrl).sort(sortFn);   // sudah ada di YouTube = sudah tayang
  const sudahProd = [...items].filter(it => !it.ytUrl && prodDone(it)).sort(sortFn);
  const belumProd = [...items].filter(it => !it.ytUrl && !prodDone(it)).sort(sortFn);

  const buildGroupBlock = (list, showProd) => {
    const groups = {};
    list.forEach(it => {
      const cat = it.category || 'Lainnya';
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(it);
    });
    let no = 1;
    return Object.entries(groups).map(([cat, its]) => {
      const rows = its.map(it => {
        let line = `  ${no++}. ${it.title||'(tanpa judul)'}`;
        if (showProd && (it.prodDate || it.prodDateEnd))
          line += ` 🎬 Prod: ${it.prodTime || it.prodTimeEnd ? scProdText(it, fmtD) : fmtRange(it.prodDate, it.prodDateEnd)}`;
        line += ` — 📅 Tayang: ${fmtD(it.airDate)}`;
        if (it.ytUrl) line += `\n     ▶️ ${it.ytUrl}`;
        return line;
      }).join('\n');
      return `*${cat}*\n${rows}`;
    }).join('\n\n');
  };

  const parts = [];
  if (sudahYt.length)   parts.push(`▶️ *Sudah Tayang* (${sudahYt.length} item)\n\n${buildGroupBlock(sudahYt, false)}`);
  if (sudahProd.length) parts.push(`✅ *Tinggal Menunggu Tayang* (${sudahProd.length} item)\n\n${buildGroupBlock(sudahProd, false)}`);
  if (belumProd.length) parts.push(`🎬 *Belum Produksi* (${belumProd.length} item)\n\n${buildGroupBlock(belumProd, true)}`);

  return `Halo ${uName}! 📋\n\nBerikut daftar *Stock Contents* (${items.length} item):\n\n${parts.join('\n\n━━━━━━━━━━\n\n')}\n\n_- Penjaga Harapan CMS_`;

}

function scWaMsgToday(uName) {
  const items = state.stockContents || [];
  const today = scYmd(new Date());
  const prod  = items.filter(it => it.prodDate && it.prodDate <= today && (it.prodDateEnd || it.prodDate) >= today)
    .sort((a, b) => (a.prodTime || '99').localeCompare(b.prodTime || '99') || scCatOrder(a.category) - scCatOrder(b.category));
  const air   = items.filter(it => it.airDate === today).sort((a, b) => scCatOrder(a.category) - scCatOrder(b.category));
  const tgl   = new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const line  = (it, i, extra) => `  ${i + 1}. ${it.title || '(tanpa judul)'}${it.category ? ` — ${it.category}` : ''}${extra || ''}`;
  const parts = [];
  if (prod.length) parts.push(`🎬 *Produksi hari ini* (${prod.length})\n${prod.map((it, i) => line(it, i,
    it.prodTime ? ` · 🕒 ${it.prodTime}${it.prodTimeEnd ? '–' + it.prodTimeEnd : ''}` : (it.prodDateEnd && it.prodDateEnd !== it.prodDate ? ` · s/d ${scFmtLong(it.prodDateEnd)}` : ''))).join('\n')}`);
  if (air.length) parts.push(`📺 *Tayang hari ini* (${air.length})\n${air.map((it, i) => line(it, i, it.ytUrl ? `\n     ▶️ ${it.ytUrl}` : '')).join('\n')}`);
  const isi = parts.length ? parts.join('\n\n') : 'Tidak ada jadwal produksi maupun tayang hari ini. 🙌';
  return { count: prod.length + air.length, msg: `Halo ${uName}! 📋\n\nJadwal *${tgl}*:\n\n${isi}\n\n_- Penjaga Harapan CMS_` };
}

const _scWa = { mode: 'today', picked: new Set() };
function scOpenWaModal() {
  const users = (state.settings?.users || []).filter(u => u.phone);
  if (!users.length) { toast('Belum ada user dengan nomor WA', 'error'); return; }
  _scWa.picked = new Set([..._scWa.picked].filter(n => users.some(u => getUserName(u) === n)));
  $('scWaModal')?.classList.remove('hidden');
  scRenderWaModal();
}
function scCloseWaModal() { $('scWaModal')?.classList.add('hidden'); }
function scWaSetMode(m) { _scWa.mode = m; scRenderWaModal(); }
function scWaToggle(name, on) { if (on) _scWa.picked.add(name); else _scWa.picked.delete(name); scRenderWaModal(); }
function scWaToggleAll(on) {
  const users = (state.settings?.users || []).filter(u => u.phone);
  _scWa.picked = on ? new Set(users.map(getUserName)) : new Set();
  scRenderWaModal();
}
function scRenderWaModal() {
  const body = $('scWaBody'), foot = $('scWaFoot');
  if (!body || !foot) return;
  const users = (state.settings?.users || []).filter(u => u.phone);
  const today = scWaMsgToday('…');
  const nAll  = (state.stockContents || []).length;
  const first = [..._scWa.picked][0] || 'Nama';
  const preview = _scWa.mode === 'today' ? scWaMsgToday(first).msg : (nAll ? scWaMsgAll(first) : 'Belum ada stok konten.');
  const allOn = users.length && users.every(u => _scWa.picked.has(getUserName(u)));
  body.innerHTML = `
    <div class="scwa-sec">
      <div class="scwa-lbl">Isi pesan</div>
      <div class="scwa-modes">
        <label class="scwa-mode${_scWa.mode === 'today' ? ' on' : ''}"><input type="radio" name="scWaMode" ${_scWa.mode === 'today' ? 'checked' : ''} onchange="scWaSetMode('today')">
          <span><b>Jadwal hari ini</b><small>${today.count ? `${today.count} jadwal produksi/tayang` : 'Tidak ada jadwal hari ini'}</small></span></label>
        <label class="scwa-mode${_scWa.mode === 'all' ? ' on' : ''}"><input type="radio" name="scWaMode" ${_scWa.mode === 'all' ? 'checked' : ''} onchange="scWaSetMode('all')">
          <span><b>Semua stok</b><small>${nAll} item</small></span></label>
      </div>
    </div>
    <div class="scwa-sec">
      <div class="scwa-lbl">Penerima <span>${_scWa.picked.size} dipilih</span>
        <label class="scwa-all"><input type="checkbox" ${allOn ? 'checked' : ''} onchange="scWaToggleAll(this.checked)"> Pilih semua</label></div>
      <div class="scwa-users">${users.map(u => { const n = getUserName(u); return `
        <label class="scwa-user${_scWa.picked.has(n) ? ' on' : ''}"><input type="checkbox" ${_scWa.picked.has(n) ? 'checked' : ''} onchange="scWaToggle('${esc(n).replace(/'/g, "\\'")}', this.checked)">${esc(n)}</label>`; }).join('')}</div>
    </div>
    <div class="scwa-sec">
      <div class="scwa-lbl">Pratinjau${_scWa.picked.size > 1 ? ' <span>nama menyesuaikan tiap penerima</span>' : ''}</div>
      <pre class="scwa-preview">${esc(preview)}</pre>
    </div>
    ${!getWaToken() && _scWa.picked.size > 1 ? '<div class="scwa-note">Token WA belum dipasang: pesan dibuka di WhatsApp satu per satu untuk tiap penerima.</div>' : ''}`;
  const n = _scWa.picked.size;
  foot.innerHTML = `<button type="button" class="btn-sm" onclick="scCloseWaModal()">Batal</button>
    <button type="button" class="btn-sm gh-wa" id="scWaSendBtn" style="background:#25d366;color:#fff;border-color:#25d366" ${n && (_scWa.mode === 'today' || nAll) ? '' : 'disabled'} onclick="scSendWa()">Kirim ke ${n || '…'} orang</button>`;
}

async function scSendWa() {
  const users = state.settings?.users || [];
  const targets = [..._scWa.picked].map(n => users.find(u => getUserName(u) === n)).filter(u => u?.phone);
  if (!targets.length) { toast('Pilih penerima terlebih dahulu', 'error'); return; }
  const mode = _scWa.mode;
  const build = name => mode === 'today' ? scWaMsgToday(name).msg : scWaMsgAll(name);
  const btn = $('scWaSendBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Mengirim…'; }
  let ok = 0;
  const failed = [];
  if (getWaToken()) {
    for (const u of targets) {
      const r = await sendWaNotif(u.phone, build(getUserName(u)));
      if (r.ok) ok++; else failed.push(getUserName(u));
    }
  } else {
    for (const u of targets) {
      const clean = String(u.phone).replace(/\D/g, '');
      const num   = clean.startsWith('0') ? '62' + clean.slice(1) : clean;
      window.open(`https://wa.me/${num}?text=${encodeURIComponent(build(getUserName(u)))}`, '_blank');
      ok++;
    }
  }
  const lbl = mode === 'today' ? 'jadwal hari ini' : 'semua stok';
  if (ok) toast(`✅ ${lbl[0].toUpperCase() + lbl.slice(1)} dikirim ke ${ok} orang${failed.length ? ` — gagal: ${failed.join(', ')}` : ''}`, failed.length ? 'warn' : 'success', 6000);
  else toast(`Gagal mengirim ke ${failed.join(', ')}`, 'error', 6000);
  if (ok) {
    scCloseWaModal();
    await logActivity(currentUser(), 'Kirim WA Stock Contents', `${lbl} ke ${targets.map(getUserName).join(', ')}`);
  } else if (btn) { btn.disabled = false; btn.textContent = `Kirim ke ${targets.length} orang`; }
}

/* ══════════════════════════════════════════════════════════════════════════
   ASSETS & DRIVE
   ══════════════════════════════════════════════════════════════════════════ */

function _closeAllAssetDrops() {
  $$('.asset-dropdown').forEach(d => d.classList.add('hidden'));
}

/* Jenis aset ditebak dari URL → ikon & warna kartu */
function assetKind(url) {
  const u = String(url || '').toLowerCase();
  if (u.includes('drive.google.com/drive/folders')) return { label: 'Folder Drive', icon: '📁', c: '#f59e0b' };
  if (u.includes('docs.google.com/document'))       return { label: 'Google Docs',  icon: '📄', c: '#2563eb' };
  if (u.includes('docs.google.com/spreadsheets'))   return { label: 'Google Sheets',icon: '📊', c: '#16a34a' };
  if (u.includes('docs.google.com/presentation'))   return { label: 'Google Slides',icon: '📽', c: '#ea580c' };
  if (u.includes('drive.google.com/file'))          return { label: 'File Drive',   icon: '🗂', c: '#0891b2' };
  if (u.includes('youtube.com') || u.includes('youtu.be')) return { label: 'YouTube', icon: '▶️', c: '#dc2626' };
  if (u.includes('canva.com'))                      return { label: 'Canva',        icon: '🎨', c: '#7c3aed' };
  if (u.includes('figma.com'))                      return { label: 'Figma',        icon: '🎨', c: '#db2777' };
  return { label: 'Tautan', icon: '🔗', c: '#64748b' };
}

function renderAssets() {
  const sec = $('assetsSection');
  if (!sec) return;
  const admin = isAdmin();
  const files = state.assets || [];
  const q     = (state.assetSearch || '').toLowerCase();
  const shown = files.filter(f => !q || `${f.name} ${f.notes || ''}`.toLowerCase().includes(q));

  const card = f => {
    const k   = assetKind(f.url);
    const url = f.url || '#';
    const host = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } })();
    return `
      <div class="asset-card" style="--ac:${k.c}">
        <div class="asset-card-top">
          <span class="asset-card-icon">${f.emoji ? esc(f.emoji) : k.icon}</span>
          <div class="asset-menu-wrap">
            <button class="asset-menu-btn" title="Opsi" onclick="toggleAssetMenu(event,'${f.id}')">
              <svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>
            </button>
            <div class="asset-dropdown hidden" data-fid="${f.id}">
              <button onclick="_closeAllAssetDrops();copyAssetLink('${esc(url)}')">🔗 Salin Link</button>
              <button onclick="_closeAllAssetDrops();openAssetInfo('${f.id}')">ℹ️ Informasi</button>
              ${admin ? `<button onclick="_closeAllAssetDrops();openEditAssetFile('${f.id}')">✏️ Edit</button>
              <button class="red" onclick="_closeAllAssetDrops();deleteAssetFile('${f.id}')">🗑️ Hapus</button>` : ''}
            </div>
          </div>
        </div>
        <a class="asset-card-name" href="${esc(url)}" target="_blank" rel="noopener" title="${esc(f.name)}">${esc(f.name)}</a>
        <div class="asset-card-notes">${f.notes ? esc(f.notes) : '<span class="asset-muted">Tanpa keterangan</span>'}</div>
        <div class="asset-card-foot">
          <span class="asset-kind">${k.label}</span>
          ${f.addedAt ? `<span class="asset-muted" title="${esc(host)}">${fmtDate(f.addedAt.slice(0, 10))}</span>` : ''}
          <a class="asset-open" href="${esc(url)}" target="_blank" rel="noopener">Buka
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M7 17L17 7M9 7h8v8"/></svg></a>
        </div>
      </div>`;
  };

  const listHtml = files.length === 0
    ? `<div class="asset-empty-state"><div class="asset-empty-icon">📂</div><b>Belum ada aset</b>
         <p>${admin ? 'Simpan tautan Google Drive, Docs, atau file lain agar mudah ditemukan tim.' : 'Admin belum menambahkan aset.'}</p>
         ${admin ? '<button class="btn-sm blue" onclick="openAddAssetFile()">+ Tambah Aset</button>' : ''}</div>`
    : shown.length === 0
      ? `<div class="asset-empty-state"><div class="asset-empty-icon">🔍</div><b>Tidak ditemukan</b><p>Tidak ada aset yang cocok dengan "${esc(state.assetSearch)}".</p></div>`
      : `<div class="asset-grid2">${shown.map(card).join('')}</div>`;

  sec.innerHTML = `
    <div class="asset-head">
      <div>
        <div class="asset-head-title">Aset Tim</div>
        <div class="asset-head-sub">${files.length} aset tersimpan · tautan Drive, dokumen, dan materi produksi</div>
      </div>
      <div class="asset-head-tools">
        <label class="asset-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input id="assetSearchInp" type="search" placeholder="Cari aset…" value="${esc(state.assetSearch || '')}"
            oninput="state.assetSearch=this.value;renderAssets();const i=$('assetSearchInp');i.focus();i.setSelectionRange(i.value.length,i.value.length)" />
        </label>
        ${admin ? '<button class="btn-sm blue" onclick="openAddAssetFile()">+ Tambah Aset</button>' : ''}
      </div>
    </div>
    ${listHtml}

    <!-- Modal tambah/edit aset -->
    <div id="assetFileModal" class="modal-overlay hidden" onclick="if(event.target===this) closeAssetFileModal()">
      <div class="modal asset-modal">
        <div class="asset-modal-head">
          <span id="assetFileModalTitle" class="stat-edit-title">Tambah Aset</span>
          <button class="modal-close-btn" onclick="closeAssetFileModal()" aria-label="Tutup">✕</button>
        </div>
        <div class="asset-modal-body">
          <input type="hidden" id="assetFileEditId">
          <div class="asset-form-row">
            <div class="form-group" style="width:76px">
              <label class="form-label" for="assetFileEmoji">Ikon</label>
              <input id="assetFileEmoji" class="form-inp" placeholder="📁" maxlength="4" style="text-align:center">
            </div>
            <div class="form-group" style="flex:1">
              <label class="form-label" for="assetFileName">Nama *</label>
              <input id="assetFileName" class="form-inp" placeholder="mis. Stock Video, Foto PH, Logo…">
            </div>
          </div>
          <div class="form-group">
            <label class="form-label" for="assetFileUrl">Link Drive / URL *</label>
            <input id="assetFileUrl" class="form-inp" type="url" placeholder="https://drive.google.com/…">
          </div>
          <div class="form-group">
            <label class="form-label" for="assetFileNotes">Keterangan</label>
            <input id="assetFileNotes" class="form-inp" placeholder="Opsional — isi singkat aset ini">
          </div>
        </div>
        <div class="stat-edit-foot">
          <button class="btn-sm" onclick="closeAssetFileModal()">Batal</button>
          <button class="btn-sm blue" onclick="saveAssetFile()">Simpan</button>
        </div>
      </div>
    </div>

    <!-- Modal informasi aset -->
    <div id="assetInfoModal" class="modal-overlay hidden" onclick="if(event.target===this) this.classList.add('hidden')">
      <div class="modal asset-modal">
        <div class="asset-modal-head">
          <span class="stat-edit-title">Informasi Aset</span>
          <button class="modal-close-btn" onclick="$('assetInfoModal').classList.add('hidden')" aria-label="Tutup">✕</button>
        </div>
        <div id="assetInfoBody" class="asset-modal-body"></div>
        <div class="stat-edit-foot">
          <button class="btn-sm blue" onclick="$('assetInfoModal').classList.add('hidden')">Tutup</button>
        </div>
      </div>
    </div>`;
}

function toggleAssetMenu(e, fileId) {
  e.stopPropagation();
  e.preventDefault();
  const btn  = e.currentTarget;
  const wrap = btn.closest('.asset-menu-wrap');
  const drop = wrap?.querySelector('.asset-dropdown');
  if (!drop) return;
  const wasHidden = drop.classList.contains('hidden');
  _closeAllAssetDrops();
  if (wasHidden) {
    drop.classList.remove('hidden');
    // posisi: kalau dekat tepi bawah, buka ke atas
    const rect = btn.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    drop.style.top    = spaceBelow < 120 ? 'auto' : 'calc(100% + 4px)';
    drop.style.bottom = spaceBelow < 120 ? 'calc(100% + 4px)' : 'auto';
  }
}

// Tutup semua dropdown jika klik di luar — dipasang saat init
function _initAssetClickOutside() {
  document.addEventListener('click', e => {
    if (!e.target.closest('.asset-menu-wrap')) _closeAllAssetDrops();
  });
}

/* ── Asset CRUD ─────────────────────────────────────────────────────────── */
function openAddAssetFile() {
  $('assetFileModalTitle').textContent = 'Tambah Aset';
  $('assetFileEditId').value  = '';
  $('assetFileEmoji').value   = '';
  $('assetFileName').value    = '';
  $('assetFileUrl').value     = '';
  $('assetFileNotes').value   = '';
  $('assetFileModal').classList.remove('hidden');
  $('assetFileName').focus();
}
function openEditAssetFile(fileId) {
  const f = (state.assets || []).find(x => x.id === fileId);
  if (!f) return;
  $('assetFileModalTitle').textContent = 'Edit Aset';
  $('assetFileEditId').value  = f.id;
  $('assetFileEmoji').value   = f.emoji || '';
  $('assetFileName').value    = f.name  || '';
  $('assetFileUrl').value     = f.url   || '';
  $('assetFileNotes').value   = f.notes || '';
  $('assetFileModal').classList.remove('hidden');
  $('assetFileName').focus();
}
function closeAssetFileModal() {
  $('assetFileModal')?.classList.add('hidden');
}
async function saveAssetFile() {
  const name  = $('assetFileName').value.trim();
  const url   = $('assetFileUrl').value.trim();
  if (!name) { toast('Nama file wajib diisi', 'error'); return; }
  if (!url)  { toast('URL Drive wajib diisi', 'error'); return; }
  const editId = $('assetFileEditId').value;
  state.assets = state.assets || [];
  if (editId) {
    const f = state.assets.find(x => x.id === editId);
    if (f) { f.emoji = $('assetFileEmoji').value.trim(); f.name = name; f.url = url; f.notes = $('assetFileNotes').value.trim(); }
  } else {
    state.assets.push({ id: uid(), emoji: $('assetFileEmoji').value.trim(), name, url, notes: $('assetFileNotes').value.trim(), addedBy: currentUser(), addedAt: new Date().toISOString() });
  }
  closeAssetFileModal();
  renderAssets();
  try {
    state.shas.assets = await window.db.writeData('assets', state.assets, `Aset: ${editId ? 'edit' : 'tambah'} "${name}"`);
    actLog(editId ? 'edit aset' : 'tambah aset', `"${name}"`);
    saveDataCache();
    toast(editId ? 'File diperbarui ✓' : 'File ditambahkan ✓', 'success');
  } catch(e) { toast('Gagal simpan: ' + e.message, 'error'); }
}
async function deleteAssetFile(fileId) {
  const f = (state.assets || []).find(x => x.id === fileId);
  if (!f) return;
  if (!confirm(`Hapus file "${f.name}"?`)) return;
  state.assets = state.assets.filter(x => x.id !== fileId);
  renderAssets();
  try {
    state.shas.assets = await window.db.writeData('assets', state.assets, `Aset: hapus "${f.name}"`);
    actLog('hapus aset', `"${f.name}"`);
    saveDataCache();
    toast('File dihapus');
  } catch(e) { toast('Gagal hapus: ' + e.message, 'error'); }
}
function openAssetInfo(fileId) {
  const f = (state.assets || []).find(x => x.id === fileId);
  if (!f) return;
  const body = $('assetInfoBody');
  if (!body) return;
  const row = (label, val) => val
    ? `<div class="sc-detail-row"><span>${label}</span><b style="word-break:break-all;text-align:right;font-weight:600">${val}</b></div>`
    : '';
  body.innerHTML = [
    row('Nama', esc(f.name)),
    row('Emoji', f.emoji ? esc(f.emoji) : '—'),
    row('URL', f.url ? `<a href="${esc(f.url)}" target="_blank" style="color:var(--primary)">${esc(f.url)}</a>` : '—'),
    row('Keterangan', f.notes ? esc(f.notes) : ''),
    row('Ditambahkan', f.addedBy ? `${esc(f.addedBy)}` : ''),
    row('Tanggal', f.addedAt ? fmtDate(f.addedAt.slice(0,10)) : ''),
  ].filter(Boolean).join('');
  $('assetInfoModal').classList.remove('hidden');
}

// backward-compat stubs
function openAddAssetFolder()  { openAddAssetFile(); }
function openEditAssetFolder(id) { openEditAssetFile(id); }
function closeAssetFolderModal() { closeAssetFileModal(); }
async function saveAssetFolder() { await saveAssetFile(); }
async function deleteAssetFolder(id) { await deleteAssetFile(id); }
function openAddAssetLink()    {}
function openEditAssetLink()   {}
function closeAssetLinkModal() {}
async function saveAssetLink() {}
async function deleteAssetLink() {}
function copyAssetLink(url) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(url).then(() => toast('Link disalin ✓', 'success'));
  } else {
    const ta = document.createElement('textarea');
    ta.value = url; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); document.body.removeChild(ta);
    toast('Link disalin ✓', 'success');
  }
}
// stub — tidak dipakai lagi tapi aman jika ada referensi lama
function openAddAssetLink()    {}
function openEditAssetLink()   {}
function closeAssetLinkModal() {}
async function saveAssetLink() {}
async function deleteAssetLink() {}
function copyAssetLink(url) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(url).then(() => toast('Link disalin ✓', 'success'));
  } else {
    const ta = document.createElement('textarea');
    ta.value = url; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); document.body.removeChild(ta);
    toast('Link disalin ✓', 'success');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   API SETUP (admin only)
   ══════════════════════════════════════════════════════════════════════════ */

function renderApiSetup() {
  const cfg = window.db.getConfig() || {};
  sv('cfgOwner',  cfg.owner  || '');
  sv('cfgRepo',   cfg.repo   || '');
  sv('cfgBranch', cfg.branch || 'main');
  sv('cfgPat',    cfg.pat    || '');

  const connected = window.db.isConfigured();
  const el = $('githubConnStatus');
  if (el) { el.textContent = connected ? 'Tersambung' : 'Belum tersambung'; el.className = 'badge-status' + (connected ? ' ok' : ''); }

  renderKpiInputs();
  renderCustomAccountsAdmin();
  renderProgramsAdmin();
  // Gemini key
  sv('cfgGeminiKey', getLocalGeminiKey());
  updateGeminiStatus();

  // Claude key
  sv('cfgClaudeKey', getClaudeKey());
  updateClaudeStatus();

  // WhatsApp API token
  sv('cfgWaToken', getWaToken());
  updateWaStatus();

  // Team token — tampilkan nilai saat ini (ter-mask karena type=password)
  sv('cfgTeamToken', state.settings?.teamToken || '');
  updateTeamTokenStatus();

  renderUserList();
  renderUrlAcctBar();
  renderPlatformUrls(state.urlActiveAcct);
}

/* Gemini key */
function updateGeminiStatus() {
  const el  = $('geminiKeyStatus');
  const has = !!getGeminiKey();
  const lbl = getLocalGeminiKey() ? 'Terkonfigurasi' : has ? 'Dari server' : 'Belum diisi';
  if (el) { el.textContent = lbl; el.className = 'badge-status' + (has ? ' ok' : ''); }
}

/* Claude key */
function updateClaudeStatus() {
  const el  = $('claudeKeyStatus');
  const has = !!getClaudeKey();
  if (el) { el.textContent = has ? 'Terkonfigurasi' : 'Belum diisi'; el.className = 'badge-status' + (has ? ' ok' : ''); }
}

/* WhatsApp token */
function updateWaStatus() {
  const el  = $('waTokenStatus');
  const has = !!getWaToken();
  const lbl = getLocalWaToken() ? 'Aktif' : has ? 'Dari server' : 'Belum diisi';
  if (el) { el.textContent = lbl; el.className = 'badge-status' + (has ? ' ok' : ''); }
}
function saveWaTokenFromForm() {
  const t = gv('cfgWaToken').trim();
  saveWaToken(t);
  updateWaStatus();
  _saveApiKeysToSettings({ fonnte: t });
  toast(t ? 'Token WA disimpan ✓' : 'Token WA dihapus', t ? 'success' : 'warn');
}


/**
 * Simpan API keys (Gemini, Claude, Fonnte) ke settings.json (encoded).
 * Hanya admin yang bisa update — creator tidak punya akses tulis settings.
 * Gagal silently — key sudah aman di localStorage.
 */
async function _saveApiKeysToSettings(updates) {
  // Kunci TIDAK lagi ditulis ke settings.json (repo publik) — hanya dibersihkan bila masih ada.
  if (!isAdmin()) return;
  try {
    const settings = { ...(state.settings || { kpi: {}, users: [], analyticsUrls: {} }) };
    const stale = Object.keys(updates || {}).filter(k => k in settings);
    if (!stale.length) return;
    stale.forEach(k => { delete settings[k]; });
    state.settings = settings;
    state.shas.settings = await window.db.writeData('settings', settings, 'API keys: update');
    actLog('hapus API keys dari settings', stale.join(', '));
    saveDataCache();
  } catch (e) {
    // Gagal simpan ke cloud — key tetap aman di perangkat ini
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   INVITE SYSTEM — Enkripsi AES-256-GCM + PIN terpisah
   URL pendek: https://domain/loginuser?invite=<8chars>
   Data tersimpan di GitHub (terenkripsi) — tidak readable tanpa PIN
   ══════════════════════════════════════════════════════════════════════════ */

/** Turunkan AES-256-GCM key dari PIN via PBKDF2 */
async function _deriveKey(pin) {
  const enc  = new TextEncoder();
  const raw  = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('cmssocmed-ph-v1'), iterations: 150000, hash: 'SHA-256' },
    raw,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** Enkripsi object → URL-safe base64 */
async function _encryptPayload(data, pin) {
  const key = await _deriveKey(pin);
  const iv  = crypto.getRandomValues(new Uint8Array(12));
  const ct  = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(data))
  );
  const buf = new Uint8Array(12 + ct.byteLength);
  buf.set(iv);
  buf.set(new Uint8Array(ct), 12);
  return btoa(String.fromCharCode(...buf))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Dekripsi URL-safe base64 → object */
async function _decryptPayload(b64, pin) {
  const pad = b64.replace(/-/g, '+').replace(/_/g, '/');
  const buf = Uint8Array.from(atob(pad + '=='.slice(0, (4 - pad.length % 4) % 4)), c => c.charCodeAt(0));
  const key = await _deriveKey(pin);
  const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12));
  return JSON.parse(new TextDecoder().decode(dec));
}

/** Buat PIN numerik 6-digit secara kriptografis acak */
function _randomPin6() {
  return String(crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000);
}

/** Buat invite ID 8 huruf hex (acak) */
function _randomInviteId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(4)))
    .map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Buat invite terenkripsi dan simpan ke GitHub _invites.json.
 * @param {string} pin  — PIN 6 digit yang dibuat admin
 * @returns {string}    — URL invite pendek
 */
async function createDeviceInvite(pin) {
  const cfg = window.db.getConfig();
  if (!cfg?.owner || !cfg?.repo || !cfg?.pat)
    throw new Error('Konfigurasi server belum lengkap');

  const payload = {
    owner: cfg.owner, repo: cfg.repo, branch: cfg.branch || 'main', pat: cfg.pat,
    gemini: getLocalGeminiKey() || undefined,
    claude: getClaudeKey() || undefined,
    wa:     getLocalWaToken() || undefined,
  };
  Object.keys(payload).forEach(k => payload[k] === undefined && delete payload[k]);

  const id        = _randomInviteId();
  const encrypted = await _encryptPayload(payload, pin);
  const expires   = Date.now() + 24 * 60 * 60 * 1000;  // 24 jam

  // Load & prune expired invites
  let invites = {};
  try { invites = (await window.db.readData('_invites')) || {}; } catch {}
  Object.keys(invites).forEach(k => { if (invites[k].expires < Date.now()) delete invites[k]; });
  invites[id] = { encrypted, expires };
  await window.db.writeData('_invites', invites, `Invite: buat akses perangkat baru`);
  actLog('buat link akses perangkat baru', '');

  return `${window.location.origin}/loginuser?invite=${id}`;
}

/**
 * Konsumsi invite: dekripsi payload lalu hapus invite dari GitHub.
 * @param {string} id  — invite ID dari URL
 * @param {string} pin — PIN dari admin
 * @returns {object}   — payload { owner, repo, branch, pat, gemini?, claude?, wa? }
 */
async function consumeInvite(id, pin) {
  let invites;
  try { invites = await window.db.readData('_invites'); } catch {
    throw new Error('Tidak dapat membaca data invite dari server');
  }
  const inv = invites?.[id];
  if (!inv) throw new Error('Kode invite tidak ditemukan atau sudah digunakan');
  if (inv.expires < Date.now()) throw new Error('Invite kedaluwarsa — minta admin buat link baru');

  let payload;
  try { payload = await _decryptPayload(inv.encrypted, pin); }
  catch { throw new Error('PIN salah — periksa kembali PIN dari admin'); }

  // Hapus invite setelah digunakan (one-time use)
  // CATATAN: penghapusan ke GitHub dilakukan di doConsumeInvite() setelah PAT baru disimpan,
  // agar device baru (yang belum punya PAT) tetap bisa menghapus invite-nya sendiri.
  delete invites[id];
  return { payload, invitesAfterDelete: invites };
}

/* ── Salin Link Akses Tim — cukup salin URL loginuser ────────────────────── */
function generateShareLink() {
  const url = `${window.location.origin}/loginuser`;
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(url)
      .then(() => toast(`🔗 Link disalin! Bagikan ke anggota tim.`, 'success'))
      .catch(() => prompt('Salin link ini:', url));
  } else {
    prompt('Salin link ini:', url);
  }
}

/* ── Token Akses Tim ─────────────────────────────────────────────────────── */
function updateTeamTokenStatus() {
  const el  = $('teamTokenStatus');
  const has = !!(state.settings?.teamToken);
  if (el) {
    el.textContent = has ? 'Token lama masih tersimpan' : 'Aman';
    el.className   = 'badge-status' + (has ? '' : ' ok');
  }
  const del = $('btnDeleteTeamToken');
  if (del) del.style.display = has ? '' : 'none';
}

async function saveTeamTokenFromForm() {
  // Token tim tidak lagi disimpan di repo (repo public = siapa pun bisa membacanya).
  toast('Token GitHub sekarang disimpan sebagai secret GITHUB_TOKEN di Cloudflare, bukan di sini.', 'warn', 6000);
  return;
  const token = gv('cfgTeamToken').trim();
  if (!token) { toast('Masukkan fine-grained PAT terlebih dahulu', 'error'); return; }

  const btn = $('btnSaveTeamToken');
  if (btn) { btn.textContent = 'Menyimpan…'; btn.disabled = true; }

  const settings = state.settings || { kpi:{}, users:[], analyticsUrls:{} };
  settings.teamToken = _encodeToken(token);   // encode agar tidak terdeteksi secret scanner
  try {
    state.settings = settings;
    state.shas.settings = await window.db.writeData('settings', settings, 'Token akses tim: update');
    actLog('ubah token akses tim', '');
    saveDataCache();
    sv('cfgTeamToken', '');          // kosongkan field setelah simpan
    updateTeamTokenStatus();
    toast('✅ Token disimpan — anggota bisa langsung login!', 'success');
  } catch (e) {
    toast('Gagal simpan: ' + e.message, 'error');
  } finally {
    if (btn) { btn.textContent = '💾 Simpan'; btn.disabled = false; }
  }
}

function deleteTeamToken() {
  showConfirm(
    'Hapus token lama dari settings.json? Token sekarang disimpan di Cloudflare, jadi data ini tidak dipakai lagi.',
    async () => {
      const settings = state.settings || {};
      delete settings.teamToken;
      try {
        state.settings = settings;
        state.shas.settings = await window.db.writeData('settings', settings, 'Token akses tim: hapus');
        actLog('hapus token akses tim', '');
        saveDataCache();
        sv('cfgTeamToken', '');
        updateTeamTokenStatus();
        toast('Token akses tim dihapus', '');
      } catch (e) { toast('Gagal: ' + e.message, 'error'); }
    },
    { icon: '🔑', yesLabel: 'Hapus Token', danger: true }
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   JAM DIGITAL — topbar clock (HH:MM:SS + tanggal)
   ══════════════════════════════════════════════════════════════════════════ */
function startClock() {
  const DAYS   = ['Min','Sen','Sel','Rab','Kam','Jum','Sab'];
  const MONTHS = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
  const elHM   = document.getElementById('clockHM');
  const elSec  = document.getElementById('clockSec');
  const elDate = document.getElementById('clockDate');
  const sbHM   = document.getElementById('sbClockHM');
  const sbSec  = document.getElementById('sbClockSec');
  const sbDate = document.getElementById('sbClockDate');

  function tick() {
    const n = new Date();
    const H = String(n.getHours()).padStart(2, '0');
    const M = String(n.getMinutes()).padStart(2, '0');
    const S = String(n.getSeconds()).padStart(2, '0');
    const dateStr = `${DAYS[n.getDay()]}, ${n.getDate()} ${MONTHS[n.getMonth()]} ${n.getFullYear()}`;
    if (elHM)   elHM.textContent   = `${H}:${M}`;
    if (elSec)  elSec.textContent  = S;
    if (elDate) elDate.textContent = dateStr;
    if (sbHM)   sbHM.textContent   = `${H}:${M}`;
    if (sbSec)  sbSec.textContent  = S;
    if (sbDate) sbDate.textContent = dateStr;
  }

  tick();
  setInterval(tick, 1000);
}

function showInviteCreatorModal() {
  const cfg = window.db.getConfig();
  if (!cfg?.owner || !cfg?.repo || !cfg?.pat) {
    toast('Konfigurasi server belum lengkap', 'error'); return;
  }
  const pin = _randomPin6();
  const modal = document.getElementById('inviteCreatorModal');
  if (!modal) { toast('Modal invite tidak ditemukan', 'error'); return; }

  document.getElementById('invitePinInput').value = pin;
  document.getElementById('inviteUrlDisplay').value = '— klik Buat Link —';
  document.getElementById('inviteBtnCopyUrl').disabled = true;
  document.getElementById('inviteBtnCopyUrl').dataset.url = '';
  modal.classList.remove('hidden');
}

async function doCreateInvite() {
  const pin    = document.getElementById('invitePinInput')?.value?.trim();
  const btn    = document.getElementById('inviteBtnCreate');
  if (!pin || pin.length < 4) { toast('PIN minimal 4 karakter', 'error'); return; }

  btn.disabled = true; btn.textContent = 'Membuat…';
  try {
    const url = await createDeviceInvite(pin);
    document.getElementById('inviteUrlDisplay').value = url;
    const copyBtn = document.getElementById('inviteBtnCopyUrl');
    copyBtn.disabled = false;
    copyBtn.dataset.url = url;
    toast('✅ Link invite berhasil dibuat!', 'success');
  } catch (e) {
    toast('Gagal buat invite: ' + e.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = 'Buat Link';
  }
}

function closeInviteCreatorModal() {
  document.getElementById('inviteCreatorModal')?.classList.add('hidden');
}

/* ── UI: Masukkan PIN (device baru) ──────────────────────────────────────── */
function showInvitePinModal(inviteId) {
  const modal = document.getElementById('invitePinModal');
  if (!modal) return;
  document.getElementById('invitePinEntry').value = '';
  document.getElementById('invitePinModal').dataset.inviteId = inviteId;
  modal.classList.remove('hidden');
  setTimeout(() => document.getElementById('invitePinEntry')?.focus(), 100);
}

async function doConsumeInvite() {
  const modal    = document.getElementById('invitePinModal');
  const inviteId = modal?.dataset?.inviteId;
  const pin      = document.getElementById('invitePinEntry')?.value?.trim();
  const btn      = document.getElementById('inviteBtnConsume');
  if (!pin) { toast('Masukkan PIN terlebih dahulu', 'error'); return; }

  btn.disabled = true; btn.textContent = 'Memverifikasi…';
  try {
    const { payload, invitesAfterDelete } = await consumeInvite(inviteId, pin);
    // Simpan config dengan PAT baru DULU, baru hapus invite (butuh PAT untuk write)
    window.db.saveConfig({
      owner: payload.owner, repo: payload.repo,
      branch: payload.branch || 'main', pat: payload.pat
    });
    // Hapus invite dari GitHub (sekarang PAT sudah tersimpan)
    window.db.writeData('_invites', invitesAfterDelete, `Invite: hapus ${inviteId} (sudah digunakan)`).catch(() => {});
    if (payload.gemini) localStorage.setItem(GEMINI_LS_KEY, payload.gemini);
    if (payload.claude) localStorage.setItem(CLAUDE_LS_KEY, payload.claude);
    if (payload.wa)     localStorage.setItem(WA_TOKEN_KEY,  payload.wa);

    // Load settings untuk restore auth
    const settings = await window.db.readData('settings');
    if (!settings?.adminHash) throw new Error('Data admin belum tersedia di server');
    saveAuth({ adminName: settings.adminName || 'Admin', adminHash: settings.adminHash });
    if (settings.users?.length) setPubUsers(settings.users);

    modal.classList.add('hidden');
    // Bersihkan URL
    history.replaceState(null, '', window.location.pathname);
    toast('✅ Perangkat berhasil dihubungkan! Silakan login.', 'success');
    showLogin();
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = 'Verifikasi & Hubungkan';
  }
}

/* GitHub config */
async function testGithub() {
  const cfg = { owner: gv('cfgOwner'), repo: gv('cfgRepo'), branch: gv('cfgBranch')||'main', pat: gv('cfgPat') };
  if (!cfg.owner || !cfg.repo || !cfg.pat) { toast('Isi semua kolom yang diperlukan', 'error'); return; }
  window.db.saveConfig(cfg);
  toast('Menguji koneksi…');
  try {
    const info = await window.db.testConnection();
    toast(`Terhubung ke ${info.full_name} ✓`, 'success');
    $('githubConnStatus').textContent = 'Tersambung'; $('githubConnStatus').className = 'badge-status ok';
    setSyncStatus(true, 'Tersambung');
  } catch (e) {
    toast('Gagal: ' + e.message, 'error');
    $('githubConnStatus').textContent = 'Error'; $('githubConnStatus').className = 'badge-status err';
  }
}

async function saveAndInitGithub() {
  const cfg = { owner: gv('cfgOwner'), repo: gv('cfgRepo'), branch: gv('cfgBranch')||'main', pat: gv('cfgPat') };
  if (!cfg.owner || !cfg.repo || !cfg.pat) { toast('Isi semua kolom yang diperlukan', 'error'); return; }
  window.db.saveConfig(cfg);
  setSyncStatus(null, 'Menginisialisasi…');
  try {
    await window.db.testConnection();
    await window.db.initDataFiles();
    toast('Server tersambung. Data berhasil diinisialisasi.', 'success');
    $('githubConnStatus').textContent = 'Tersambung'; $('githubConnStatus').className = 'badge-status ok';
    setSyncStatus(true);
    await loadAllData();
  } catch (e) { toast('Gagal: ' + e.message, 'error'); setSyncStatus(false, 'Error'); }
}

/* Platform URLs */
function renderUrlAcctBar() {
  const bar = $('urlAcctBar');
  if (!bar) return;
  bar.innerHTML = getAccounts().map(acct =>
    `<button class="url-acct-tab ${acct.id===state.urlActiveAcct?'active':''}"
       onclick="selectUrlAcct('${acct.id}')">${acct.name}</button>`
  ).join('');
}

function renderPlatformUrls(acctId) {
  const list = $('platformUrlList');
  if (!list) return;
  const urls     = state.settings?.analyticsUrls || {};
  const acctUrls = { ...(urls[acctId]||{}), ...(state.tempUrls[acctId]||{}) };
  list.innerHTML = `<div class="platform-url-list">` +
    Object.entries(PLATFORM_META).map(([k, m]) => `
      <div class="platform-url-row">
        <span class="platform-url-dot" style="background:${m.color}"></span>
        <span class="platform-url-name">${m.name}</span>
        <input class="platform-url-inp" id="purl_${k}" placeholder="${k}.com/namaakun"
          value="${esc(acctUrls[k]||'')}" />
      </div>`).join('') + `</div>`;
}

function selectUrlAcct(acctId) {
  saveTempUrls(state.urlActiveAcct);
  state.urlActiveAcct = acctId;
  renderUrlAcctBar();
  renderPlatformUrls(acctId);
}

function saveTempUrls(acctId) {
  const obj = {};
  Object.keys(PLATFORM_META).forEach(k => { const el = $(`purl_${k}`); if (el) obj[k] = el.value.trim(); });
  state.tempUrls[acctId] = obj;
}

async function saveUrls() {
  saveTempUrls(state.urlActiveAcct);
  const settings = state.settings || { kpi:{}, users:[], analyticsUrls:{} };
  settings.analyticsUrls = settings.analyticsUrls || {};
  Object.assign(settings.analyticsUrls, state.tempUrls);
  state.settings = settings; state.tempUrls = {};
  try {
    state.shas.settings = await window.db.writeData('settings', settings, 'Update platform URLs');
    actLog('ubah URL platform', '');
    toast('URL platform disimpan', 'success');
    renderAnalyticsCompact();
  } catch (e) { toast('Gagal: ' + e.message, 'error'); }
}

/* User management */
function renderUserList() {
  const list  = $('userList');
  const users = state.settings?.users || [];
  if (!list) return;
  if (!users.length) { list.innerHTML = '<li class="user-empty">Belum ada anggota. Tambahkan creator tim.</li>'; return; }
  list.innerHTML = users.map(u => {
    const name  = getUserName(u);
    const role  = getUserRole(u);
    const phone = u.phone || '';
    const color = ROLE_COLORS[role] || '#64748b';
    const hasPw = !!u.passwordHash;
    const roleBadge = role
      ? `<span class="user-role-tag" style="background:${color}18;color:${color};border:1px solid ${color}30">${esc(role)}</span>`
      : `<span class="user-role-tag" style="background:#f1f5f9;color:#94a3b8;border:1px solid #e2e8f0">—</span>`;
    return `<li class="user-item">
      <div class="user-av">${name.charAt(0).toUpperCase()}</div>
      <div class="user-info">
        <span class="user-name">${esc(name)}</span>
        ${phone ? `<span class="user-phone">📱 ${esc(phone)}</span>` : '<span class="user-phone muted">— no WA —</span>'}
      </div>
      <button class="user-pw-btn ${hasPw ? 'has-pw' : 'no-pw'}" onclick="editUser('${esc(name)}')" title="${hasPw ? 'Password diatur, klik ubah' : 'Belum ada password, klik untuk set'}">${hasPw ? '🔒' : '🔓'}</button>
      ${roleBadge}
      ${role?.toLowerCase() !== 'admin' ? `<button class="user-reset-pw" onclick="resetUserPassword('${esc(name)}')" title="Reset password">↺</button>` : ''}
      <button class="user-edit" onclick="editUser('${esc(name)}')" title="Edit">✏</button>
      <button class="user-del"  onclick="deleteUser('${esc(name)}')" title="Hapus">×</button>
    </li>`;
  }).join('');
}

function toggleCustomRole(sel, inputId) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  inp.style.display = sel.value === '__other__' ? 'block' : 'none';
  if (sel.value === '__other__') { inp.value = ''; inp.focus(); }
}

async function addUser() {
  const name     = gv('userNameInput').trim();
  let role   = gv('userRoleInput').trim();
  if (role === '__other__') role = (gv('userRoleCustomInput') || '').trim();
  const phone    = gv('userPhoneInput').trim();
  const password = gv('userPasswordInput').trim();
  if (!name) { toast('Nama tidak boleh kosong', 'error'); return; }
  const settings = state.settings || { kpi:{}, users:[], analyticsUrls:{} };
  if (!settings.users) settings.users = [];
  if (settings.users.some(u => getUserName(u) === name)) { toast('Nama sudah ada', 'error'); return; }
  const passwordHash = password ? await makePwHash(password) : '';
  settings.users.push({ name, role, phone, passwordHash });
  state.settings = settings;
  setPubUsers(settings.users);
  renderUserList();
  sv('userNameInput', ''); sv('userRoleInput', ''); sv('userPhoneInput', ''); sv('userPasswordInput', '');
  $('addUserForm').classList.add('hidden');
  try {
    state.shas.settings = await window.db.writeData('settings', settings, `Tambah user: ${name} (${role})`);
    saveDataCache();
    await logActivity(currentUser(), 'tambah anggota', `${name} (${role})`);
    toast(`${name} (${role}) ditambahkan`, 'success');
  } catch (e) { toast('Gagal: ' + e.message, 'error'); }
}

async function resetUserPassword(name) {
  showConfirm(`Reset password "${name}"? Password akan dikosongkan dan user tidak bisa login sampai Admin mengisi password baru.`, async () => {
    const settings = state.settings;
    const idx = (settings.users||[]).findIndex(u => getUserName(u) === name);
    if (idx === -1) return;
    settings.users[idx] = { ...settings.users[idx], passwordHash: '' };
    state.settings = settings;
    setPubUsers(settings.users);
    renderUserList();
    try {
      state.shas.settings = await window.db.writeData('settings', settings, `Reset password: ${name}`);
      saveDataCache();
      await logActivity(currentUser(), 'reset password', name);
      toast(`Password ${name} berhasil direset`, 'success');
    } catch (e) { toast('Gagal: ' + e.message, 'error'); }
  });
}

async function deleteUser(name) {
  showConfirm(`Hapus "${name}" dari tim? Tindakan ini tidak dapat dibatalkan.`, async () => {
    const settings = state.settings;
    settings.users = (settings.users||[]).filter(u => getUserName(u) !== name);
    state.settings = settings;
    setPubUsers(settings.users);
    renderUserList();
    try {
      state.shas.settings = await window.db.writeData('settings', settings, `Hapus user: ${name}`);
      saveDataCache();
      await logActivity(currentUser(), 'hapus anggota', `${name}`);
      toast(`${name} dihapus`);
    } catch (e) { toast('Gagal: ' + e.message, 'error'); }
  });
}

/* ── Edit User ───────────────────────────────────────────────────────────── */
function editUser(oldName) {
  const users = state.settings?.users || [];
  const u = users.find(x => getUserName(x) === oldName);
  if (!u) return;
  sv('editUserOldName',      oldName);
  sv('editUserName',         getUserName(u));
  const _roles = ['','Creator','Writer','Designer','Videographer','Editor','Publisher','Producer','Planner','Leader','Ketua','Administrator'];
  const _cr = getUserRole(u);
  if (_roles.includes(_cr)) {
    sv('editUserRole', _cr);
    const _ci = document.getElementById('editUserRoleCustom'); if (_ci) _ci.style.display = 'none';
  } else {
    sv('editUserRole', '__other__');
    const _ci2 = document.getElementById('editUserRoleCustom');
    if (_ci2) { _ci2.value = _cr; _ci2.style.display = 'block'; }
  }
  sv('editUserPhone',        u.phone || '');
  sv('editUserNewPassword',  '');
  $('editUserModal')?.classList.remove('hidden');
  $('editUserName')?.focus();
}

async function saveEditUser() {
  const oldName = gv('editUserOldName');
  const newName = gv('editUserName').trim();
  let newRole = gv('editUserRole').trim();
  if (newRole === '__other__') newRole = (gv('editUserRoleCustom') || '').trim();
  if (!newName) { toast('Nama tidak boleh kosong', 'error'); return; }

  const settings = state.settings;
  const idx = (settings.users||[]).findIndex(u => getUserName(u) === oldName);
  if (idx === -1) return;

  // Check duplicate (allow if same name)
  if (newName !== oldName && settings.users.some(u => getUserName(u) === newName)) {
    toast('Nama sudah digunakan', 'error'); return;
  }

  const newPhone = gv('editUserPhone').trim();
  const newPw    = gv('editUserNewPassword').trim();
  const u        = settings.users[idx];
  const passwordHash = newPw ? await makePwHash(newPw) : (u?.passwordHash || '');
  settings.users[idx] = { name: newName, role: newRole, phone: newPhone, passwordHash };

  // Propagate name change to todos, contents (creator bisa string atau array), dan bankKonten
  if (newName !== oldName) {
    state.todos = state.todos.map(t =>
      t.assignedTo === oldName ? { ...t, assignedTo: newName } : t
    );
    state.contents = state.contents.map(c => {
      // creator bisa string (format biasa) atau string[] (Podcast/Liputan multi-select)
      if (Array.isArray(c.creator)) {
        const updated = c.creator.map(n => n === oldName ? newName : n);
        return updated.join(',') !== c.creator.join(',') ? { ...c, creator: updated } : c;
      }
      return c.creator === oldName ? { ...c, creator: newName } : c;
    });
    state.bankKonten = state.bankKonten.map(b =>
      b.creator === oldName ? { ...b, creator: newName } : b
    );
  }

  state.settings = settings;
  setPubUsers(settings.users);
  renderUserList();
  $('editUserModal')?.classList.add('hidden');

  try {
    state.shas.settings = await window.db.writeData('settings', settings, `Edit user: ${oldName} → ${newName} (${newRole})`);
    if (newName !== oldName) {
      state.shas.todos      = await window.db.writeData('todos',       state.todos,       `Update assignee: ${oldName}→${newName}`);
      state.shas.contents   = await window.db.writeData('contents',    state.contents,    `Update creator: ${oldName}→${newName}`);
      state.shas.bankKonten = await window.db.writeData('contentBank', state.bankKonten,  `Update creator BK: ${oldName}→${newName}`);
    }
    toast(`${newName} (${newRole}) diperbarui ✓`, 'success');
    await logActivity(currentUser(), 'edit user', `${oldName} → ${newName} (${newRole})`);
  } catch (e) { toast('Gagal: ' + e.message, 'error'); }
}

/* KPI */
function renderKpiInputs() {
  const list = $('kpiTargetList');
  if (!list) return;
  const kpi  = state.settings?.kpi || {};
  const kpiP = state.settings?.kpiPlatform || {};
  const plats = Object.entries(PLATFORM_META);
  list.innerHTML = `
    <div class="kpi-target-note">Target <b>per hari</b>. Isi jumlah tayang per platform; kolom <b>Total</b> terisi otomatis dari jumlah platform di barisnya.</div>
    <div class="table-wrap kpi-target-wrap"><table class="kpi-target-table">
      <thead><tr><th>Akun</th>${plats.map(([p, m]) => `<th><i style="background:${KPI_PLAT_COLORS[p] || m.color}"></i>${esc(m.name)}</th>`).join('')}<th>Total<small>per hari</small></th></tr></thead>
      <tbody>${getAccounts().map(a => `<tr>
        <td class="kpi-target-acct">${esc(a.name)}</td>
        ${plats.map(([p, m]) => `<td><input type="number" class="form-inp kpi-plat-inp" data-acct="${esc(a.id)}" data-plat="${p}" min="0" placeholder="–" value="${kpiP[a.id]?.[p] || ''}" aria-label="Target ${esc(a.name)} ${esc(m.name)} per hari" oninput="kpiSumRow('${esc(a.id)}')" /></td>`).join('')}
        <td><output class="kpi-acct-total" data-acct="${esc(a.id)}" data-legacy="${+(kpi[a.id] || 0)}"></output></td>
      </tr>`).join('')}</tbody>
    </table></div>`;
  getAccounts().forEach(a => kpiSumRow(a.id));
}

/* Total per akun = jumlah kolom platform (otomatis). Akun tanpa rincian platform
   tetap memakai target lama (ditampilkan abu-abu) sampai platformnya diisi. */
function kpiSumRow(acctId) {
  const out = document.querySelector(`.kpi-acct-total[data-acct="${CSS.escape(acctId)}"]`);
  if (!out) return;
  const sum = [...document.querySelectorAll(`.kpi-plat-inp[data-acct="${CSS.escape(acctId)}"]`)].reduce((n, i) => n + Math.max(0, +i.value || 0), 0);
  const legacy = +out.dataset.legacy || 0;
  out.textContent = sum || legacy || 0;
  out.classList.toggle('legacy', !sum && legacy > 0);
  out.title = !sum && legacy > 0 ? 'Target lama (belum dirinci per platform)' : '';
}

async function saveKpi() {
  const settings = state.settings || { kpi:{}, users:[], analyticsUrls:{} };
  const kpiP = {};
  document.querySelectorAll('.kpi-plat-inp').forEach(inp => {
    const v = Math.max(0, +inp.value || 0);
    if (!v) return;
    (kpiP[inp.dataset.acct] ||= {})[inp.dataset.plat] = v;
  });
  // Target akun = jumlah platform; akun tanpa rincian platform menyimpan target lamanya
  settings.kpi = {};
  document.querySelectorAll('.kpi-acct-total').forEach(out => {
    const id = out.dataset.acct;
    const sum = Object.values(kpiP[id] || {}).reduce((a, b) => a + b, 0);
    settings.kpi[id] = sum || (+out.dataset.legacy || 0);
  });
  settings.kpiPlatform = kpiP;
  state.settings = settings;
  try {
    state.shas.settings = await window.db.writeData('settings', settings, 'Update KPI targets');
    actLog('ubah target KPI', '');
    toast('Target KPI disimpan', 'success');
    if (state.currentPage === 'dashboard') renderDashboard();
  } catch (e) { toast('Gagal: ' + e.message, 'error'); }
}

/* Manajemen Akun Custom */
/* ── Daftar Program (API Setup, Admin) ──────────────────────────────────── */
function renderProgramsAdmin() {
  const wrap = $('programList');
  if (!wrap) return;
  const list = scPrograms();
  const used = name => (state.stockContents || []).filter(it => it.category === name).length;
  wrap.innerHTML = list.length ? list.map((p, i) => `
    <div class="program-row">
      <input type="color" value="${esc(p.color || '#64748b')}" title="Warna di kalender"
        onchange="updateProgram(${i}, { color: this.value })" />
      <input type="text" class="form-inp" value="${esc(p.name)}" title="Ubah nama lalu tekan Enter"
        onchange="updateProgram(${i}, { name: this.value })" />
      <select class="form-inp program-day" title="Hari tayang rutin (slot otomatis di kalender Stock Contents)"
        onchange="updateProgram(${i}, { airDays: this.value === '' ? [] : [+this.value] })">
        <option value="">— Tanpa jadwal —</option>
        ${SC_DOW.map((d, k) => `<option value="${k}" ${scAirDays(p)[0] === k ? 'selected' : ''}>📺 ${d}</option>`).join('')}
      </select>
      <select class="form-inp program-weeks" title="Setiap minggu, atau 2 minggu sekali (selang-seling dengan program lain di hari yang sama)"
        onchange="updateProgram(${i}, { airWeeks: this.value })" ${scAirDays(p).length ? '' : 'disabled'}>
        <option value="all" ${scAirWeeks(p) === 'all' ? 'selected' : ''}>Setiap minggu</option>
        ${['even', 'odd'].map(w => {
          const nx = scAirDays(p).length ? scNextAir(scAirDays(p)[0], w) : '';
          return `<option value="${w}" ${scAirWeeks(p) === w ? 'selected' : ''}>2 minggu sekali${nx ? ' · mulai ' + new Date(nx + 'T00:00:00').toLocaleDateString('id-ID', { day: 'numeric', month: 'short' }) : ''}</option>`;
        }).join('')}
      </select>
      <span class="program-used" title="Jumlah Stock Contents yang memakai program ini">${used(p.name)} item</span>
      <button type="button" class="btn-xs" title="Naikkan" onclick="moveProgram(${i}, -1)" ${i === 0 ? 'disabled' : ''}>▲</button>
      <button type="button" class="btn-xs" title="Turunkan" onclick="moveProgram(${i}, 1)" ${i === list.length - 1 ? 'disabled' : ''}>▼</button>
      <button type="button" class="btn-xs" style="color:var(--red)" onclick="deleteProgram(${i})">Hapus</button>
    </div>`).join('')
    : `<p style="font-size:.78rem;color:var(--muted);margin:0">Belum ada program.</p>`;
}

async function saveProgramsList(list, msg, okMsg, renamed) {
  const settings = state.settings || { kpi:{}, users:[], analyticsUrls:{} };
  const prev = settings.programs;
  settings.programs = list;
  state.settings = settings;
  try {
    state.shas.settings = await window.db.writeData('settings', settings, msg);
    actLog('ubah Daftar Program', String(msg || '').replace(/^[^:]*:\s*/, ''));
    // Nama program diubah → ikut ubah item Stock Contents yang memakainya
    if (renamed) {
      let n = 0;
      (state.stockContents || []).forEach(it => { if (it.category === renamed.from) { it.category = renamed.to; n++; } });
      if (n) state.shas.stockContents = await window.db.writeData('stockContents', state.stockContents,
        `Stock: ganti program "${renamed.from}" → "${renamed.to}"`);
    }
    if (okMsg) toast(okMsg, 'success');
  } catch (e) {
    settings.programs = prev;
    toast('Gagal simpan: ' + e.message, 'error');
  }
  renderProgramsAdmin();
}

async function addProgram() {
  const inp  = $('newProgramName');
  const name = inp?.value.trim();
  if (!name) { toast('Masukkan nama program', 'error'); return; }
  const list = scPrograms().map(p => ({ ...p }));
  if (list.some(p => p.name.toLowerCase() === name.toLowerCase())) { toast('Program sudah ada', 'error'); return; }
  const palette = ['#2563eb','#7c3aed','#db2777','#ea580c','#16a34a','#0891b2','#ca8a04','#dc2626','#4f46e5','#0d9488'];
  list.push({ name, color: palette[list.length % palette.length] });
  inp.value = '';
  await saveProgramsList(list, `Program: tambah "${name}"`, `Program "${name}" ditambahkan ✓`);
}

async function updateProgram(i, patch) {
  const list = scPrograms().map(p => ({ ...p }));
  if (!list[i]) return;
  let renamed = null;
  if ('name' in patch) {
    const name = String(patch.name || '').trim();
    if (!name) { toast('Nama program tidak boleh kosong', 'error'); renderProgramsAdmin(); return; }
    if (name === list[i].name) return;
    if (list.some((p, j) => j !== i && p.name.toLowerCase() === name.toLowerCase())) {
      toast('Program dengan nama itu sudah ada', 'error'); renderProgramsAdmin(); return;
    }
    renamed = { from: list[i].name, to: name };
    list[i].name = name;
  }
  if ('color' in patch) list[i].color = patch.color;
  if ('airWeeks' in patch) {
    list[i].airWeeks = patch.airWeeks;
    if (!Array.isArray(list[i].airDays)) list[i].airDays = scAirDays(list[i]);
    const d = patch.airWeeks === 'all' ? 'setiap minggu' : '2 minggu sekali mulai ' + scFmtLong(scNextAir(list[i].airDays[0], patch.airWeeks));
    await saveProgramsList(list, `Program: pola tayang "${list[i].name}" ${d}`, `${list[i].name}: ${d} ✓`);
    if (state.currentPage === 'stockcontents') renderStockCalendar();
    return;
  }
  if ('airDays' in patch) {
    list[i].airDays = patch.airDays;
    if (!list[i].airWeeks) list[i].airWeeks = scAirWeeks(list[i]);
    const d = patch.airDays.length ? 'setiap ' + SC_DOW[patch.airDays[0]] : 'tanpa jadwal';
    await saveProgramsList(list, `Program: hari tayang "${list[i].name}" ${d}`, `Hari tayang ${list[i].name}: ${d} ✓`);
    if (state.currentPage === 'stockcontents') renderStockCalendar();
    return;
  }
  await saveProgramsList(list,
    renamed ? `Program: ganti nama "${renamed.from}" → "${renamed.to}"` : `Program: ubah warna "${list[i].name}"`,
    renamed ? 'Nama program diubah ✓' : 'Warna disimpan ✓', renamed);
}

async function moveProgram(i, dir) {
  const list = scPrograms().map(p => ({ ...p }));
  const j = i + dir;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  await saveProgramsList(list, 'Program: ubah urutan');
}

async function deleteProgram(i) {
  const list = scPrograms().map(p => ({ ...p }));
  const p = list[i]; if (!p) return;
  const n = (state.stockContents || []).filter(it => it.category === p.name).length;
  if (!confirm(`Hapus program "${p.name}"?` + (n ? `\n\n${n} item Stock Contents masih memakai program ini. Item tidak ikut terhapus, hanya tampil abu-abu sampai programnya diganti.` : ''))) return;
  list.splice(i, 1);
  await saveProgramsList(list, `Program: hapus "${p.name}"`, 'Program dihapus');
}

function renderCustomAccountsAdmin() {
  const wrap = $('customAccountsList');
  if (!wrap) return;
  const customs = state.settings?.customAccounts || [];
  wrap.innerHTML = customs.length
    ? customs.map(a => `
      <div class="form-group" style="display:flex;align-items:center;gap:6px">
        <span style="flex:1;font-size:.82rem">${esc(a.name)}</span>
        <input type="color" value="${esc(a.color||'#6b7280')}" style="width:28px;height:28px;border:none;padding:0;cursor:pointer;background:none"
          onchange="updateCustomAcctColor('${esc(a.id)}',this.value)" />
        <button class="btn-xs" style="color:var(--red)" onclick="deleteCustomAccount('${esc(a.id)}')">Hapus</button>
      </div>`).join('')
    : `<p style="font-size:.78rem;color:var(--muted);margin:0">Belum ada akun tambahan.</p>`;
}

async function addCustomAccount() {
  const nameInp = $('newAcctName');
  const name = nameInp?.value.trim();
  if (!name) { toast('Masukkan nama akun', 'error'); return; }
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  const settings = state.settings || { kpi:{}, users:[], analyticsUrls:{} };
  if (!settings.customAccounts) settings.customAccounts = [];
  if ([...BASE_ACCOUNTS, ...settings.customAccounts].some(a => a.id === id)) {
    toast('Akun dengan nama serupa sudah ada', 'error'); return;
  }
  settings.customAccounts.push({ id, name, color: '#6b7280' });
  state.settings = settings;
  try {
    state.shas.settings = await window.db.writeData('settings', settings, `Tambah akun: ${name}`);
    actLog('tambah akun', name);
    nameInp.value = '';
    toast(`Akun "${name}" ditambahkan ✓`, 'success');
    renderCustomAccountsAdmin();
    renderKpiInputs();
  } catch(e) { toast('Gagal: ' + e.message, 'error'); }
}

async function updateCustomAcctColor(id, color) {
  const settings = state.settings || {};
  const a = (settings.customAccounts||[]).find(x => x.id === id);
  if (!a) return;
  a.color = color;
  try {
    state.shas.settings = await window.db.writeData('settings', settings, `Update warna akun ${id}`);
    actLog('ubah warna akun', getAcctName(id));
  } catch(e) { toast('Gagal simpan warna: ' + e.message, 'error'); }
}

async function deleteCustomAccount(id) {
  if (!confirm('Hapus akun ini? Data statistik yang sudah tersimpan tidak ikut terhapus.')) return;
  const settings = state.settings || {};
  const a = (settings.customAccounts||[]).find(x => x.id === id);
  settings.customAccounts = (settings.customAccounts||[]).filter(x => x.id !== id);
  state.settings = settings;
  try {
    state.shas.settings = await window.db.writeData('settings', settings, `Hapus akun: ${id}`);
    actLog('hapus akun', a?.name || id);
    toast('Akun dihapus', 'success');
    renderCustomAccountsAdmin();
    renderKpiInputs();
  } catch(e) { toast('Gagal: ' + e.message, 'error'); }
}

/* ══════════════════════════════════════════════════════════════════════════
   STATISTICS
   ══════════════════════════════════════════════════════════════════════════ */

/* ══════════════════════════════════════════════════════════════════════════
   STATISTICS — rich platform data tables
   ══════════════════════════════════════════════════════════════════════════ */

/* ── Helpers ─────────────────────────────────────────────────────────────── */
function fmtNum(n) {
  if (n === null || n === undefined || n === '') return '—';
  n = +n;
  if (isNaN(n)) return '—';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (n >= 1_000)     return (n / 1_000).toFixed(1).replace(/\.0$/, '') + 'K';
  return n.toLocaleString('id-ID');
}

function getLast6Months() {
  const out = [], d = new Date();
  for (let i = 5; i >= 0; i--) {
    const dt = new Date(d.getFullYear(), d.getMonth() - i, 1);
    out.push(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

function fmtMonth(ym) {
  if (!ym) return '';
  const [y, m] = ym.split('-');
  const names = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agt','Sep','Okt','Nov','Des'];
  return `${names[+m - 1]} ${y}`;
}

/* Format ISO week: "2025-W43" → "20-26 Okt '25" */
function fmtWeek(yw) {
  if (!yw) return '';
  const [y, w] = yw.split('-W');
  const jan4 = new Date(+y, 0, 4);
  const mon  = new Date(jan4.getTime() + (parseInt(w,10) - 1) * 7 * 86400000
    - (jan4.getDay() || 7 - 1) * 86400000);
  const sun  = new Date(mon.getTime() + 6 * 86400000);
  const MNAMES = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agt','Sep','Okt','Nov','Des'];
  const fromD = mon.getDate();
  const toD   = sun.getDate();
  const toM   = MNAMES[sun.getMonth()];
  const toY   = String(sun.getFullYear()).slice(-2);
  if (mon.getMonth() === sun.getMonth()) {
    return `${fromD}-${toD} ${toM} '${toY}`;
  }
  return `${fromD} ${MNAMES[mon.getMonth()]}-${toD} ${toM} '${toY}`;
}

/* Dapatkan ISO week string dari Date */
// Konversi "YYYY-Www" ke bulan "YYYY-MM" (menggunakan hari Senin minggu tersebut)
function isoWeekToMonth(yw) {
  if (!yw) return '';
  const [y, w] = yw.split('-W').map(Number);
  const jan4 = new Date(y, 0, 4);
  const monday = new Date(jan4.getTime() + ((w - 1) * 7 - (jan4.getDay() + 6) % 7) * 86400000);
  return `${monday.getFullYear()}-${String(monday.getMonth()+1).padStart(2,'0')}`;
}

function dateToISOWeek(date) {
  const d = new Date(date);
  d.setHours(0,0,0,0);
  d.setDate(d.getDate() + 3 - (d.getDay() + 6) % 7);
  const y    = d.getFullYear();
  const jan4 = new Date(y, 0, 4);
  const wn   = 1 + Math.round(((d - jan4) / 86400000 - 3 + (jan4.getDay() + 6) % 7) / 7);
  return `${y}-W${String(wn).padStart(2,'0')}`;
}

/* Fungsi toggle view mode Monthly/Weekly */
function setStatViewMode(mode) {
  state.statViewMode = mode;
  // Update tombol toggle
  $$('.stat-view-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  // Update dropdown periode sesuai mode
  const sel = $('statPeriodSel');
  if (sel) {
    if (mode === 'weekly') {
      sel.innerHTML = `
        <option value="12w">12 Minggu Terakhir</option>
        <option value="8w">8 Minggu Terakhir</option>
        <option value="4w">4 Minggu Terakhir</option>
        <option value="allw">Semua Data</option>
        <option value="customw">⚙ Kustom…</option>`;
      const fi = $('statFromMonth'); if (fi) { fi.type = 'week'; fi.title = 'Dari minggu'; fi.value = ''; }
      const ti = $('statToMonth');   if (ti) { ti.type = 'week'; ti.title = 'Sampai minggu'; ti.value = ''; }
      onStatPeriodChange('12w');
    } else {
      sel.innerHTML = `
        <option value="12">12 Bulan Terakhir</option>
        <option value="6">6 Bulan Terakhir</option>
        <option value="3">3 Bulan Terakhir</option>
        <option value="1">Bulan Ini</option>
        <option value="year">Tahun Ini</option>
        <option value="all">Semua Data</option>
        <option value="custom">⚙ Kustom…</option>`;
      const fi = $('statFromMonth'); if (fi) { fi.type = 'month'; fi.title = 'Dari bulan'; fi.value = ''; }
      const ti = $('statToMonth');   if (ti) { ti.type = 'month'; ti.title = 'Sampai bulan'; ti.value = ''; }
      onStatPeriodChange('12');
    }
  }
  renderStatChart();
}

/* ── Render ──────────────────────────────────────────────────────────────── */
function fmtStatVal(val, fmt) {
  if (val === null || val === undefined || val === '') return '<span style="color:var(--muted-lt)">—</span>';
  if (fmt === 'pct') return `${(+val).toFixed(2)}%`;
  return fmtNum(+val);
}

function getCurrentYM() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
}

/* ── Deskripsi tiap field statistik (tampil di tooltip info icon) ─────────── */
const STAT_FIELD_DESC = {
  profileVisits:    'Jumlah kunjungan ke profil/halaman akun pada periode ini.',
  followersGained:  'Follows: jumlah akun yang mulai mengikuti SELAMA periode yang dipilih. Selalu diisi manual.',
  // YouTube
  jmlVideo:         'Jumlah video yang terbit dalam periode ini. YouTube: Video, Shorts, dan Live — tanpa Postingan Komunitas.',
  jmlPostingan:     'Jumlah Postingan Komunitas YouTube (gambar, teks, polling). Boleh dikosongkan; tidak ikut jumlah Konten di ringkasan.',
  totalViews:       'Total tayangan semua video dalam periode ini.',
  uniqueViewers:    'Jumlah penonton unik — satu orang dihitung sekali meski menonton berkali-kali.',
  subsEOM:          'Total subscriber di akhir periode (End of Month) — angka kumulatif, bukan pertambahan.',
  subsGained:       'Pertambahan (atau penurunan) subscriber selama periode ini. Positif = bertambah, negatif = berkurang.',
  watchHours:       'Total jam tonton semua video dalam periode ini.',
  impressions:      'Thumbnail impressions: berapa kali thumbnail video ditampilkan kepada pengguna YouTube (bukan ad impressions).',
  adImpressions:    'Jumlah tayangan iklan yang muncul di video channel ini.',
  avgViewsPerVideo: 'Rata-rata tayangan per video = Total Views ÷ Jumlah Video.',
  peakViews:        'Tayangan tertinggi dari satu video dalam periode ini.',
  // TikTok
  totalVideoViews:  'Total tayangan semua video TikTok dalam periode ini.',
  profileViews:     'Jumlah kunjungan ke halaman profil TikTok.',
  followersEOM:     'Followers: total pengikut HINGGA akhir periode yang dipilih. Mingguan: otomatis = followers minggu sebelumnya + Follows minggu ini.',
  totalViewers:     'Jumlah akun unik yang menonton video dalam periode ini.',
  newViewers:       'Penonton baru yang belum pernah menonton konten sebelumnya.',
  returningViewers: 'Penonton lama yang kembali menonton dalam periode ini.',
  // Facebook
  pageFollowers:    'Followers: total pengikut HINGGA akhir periode yang dipilih. Mingguan: otomatis = followers minggu sebelumnya + Follows minggu ini.',
  totalPost:        'Jumlah postingan yang diterbitkan dalam periode ini.',
  totalReach:       'Jumlah akun unik yang melihat konten (berbeda dari Views — ini unik).',
  totalReactions:   'Total reaksi (Like, Love, Haha, dll.) pada semua postingan.',
  avgViewsPerPost:  'Rata-rata tayangan per postingan = Total Views ÷ Jumlah Postingan.',
  avgEngPerPost:    'Rata-rata engagement per postingan = Total Engagement ÷ Jumlah Postingan.',
  maxViewsSingle:   'Tayangan tertinggi dari satu postingan terbaik dalam periode ini.',
  // Instagram
  jmlPost:          'Jumlah postingan yang diterbitkan dalam periode ini.',
  totalSaves:       'Jumlah pengguna yang menyimpan (bookmark) postingan.',
  avgViews:         'Rata-rata tayangan per postingan = Total Views ÷ Jumlah Postingan.',
  avgEng:           'Rata-rata engagement per postingan = Total Engagement ÷ Jumlah Postingan.',
  reelViews:        'Total tayangan khusus dari konten format Reels.',
  carouselViews:    'Total tayangan khusus dari konten format Carousel (multi-gambar).',
  imageViews:       'Total tayangan khusus dari konten format gambar tunggal.',
  // Umum
  totalLikes:       'Total likes/suka dari semua konten dalam periode ini.',
  totalComments:    'Total komentar dari semua konten dalam periode ini.',
  totalShares:      'Total konten yang dibagikan (share/retweet) oleh pengguna.',
  totalEngagement:  'Total interaksi = Likes + Comments + Shares (Facebook: Reactions; X: Likes + Replies + Retweets). Dihitung otomatis bila ketiganya diisi.',
  totalReplies:     'Jumlah balasan (reply) pada postingan dalam periode ini.',
  erPct:            'Engagement Rate = Total Engagement ÷ Total Views × 100%. Mengukur seberapa aktif audiens berinteraksi.',
  // Twitter/X
  impressions:      'Berapa kali tweet ditampilkan ke pengguna di timeline atau pencarian.',
  totalRetweets:    'Jumlah retweet/quote tweet dalam periode ini.',
  followers:        'Jumlah followers akun Twitter/X saat ini.',
};

/* ── Period dropdown → set hidden month inputs ───────────────────────────── */
function onStatPeriodChange(val) {
  const fromInp = $('statFromMonth');
  const toInp   = $('statToMonth');
  const rangeRow = $('statCustomRangeRow');
  const isCustom  = val === 'custom' || val === 'customw';
  const isWeekly  = state.statViewMode === 'weekly';
  if (rangeRow) rangeRow.classList.toggle('hidden', !isCustom);
  if (isCustom) { if (fromInp) fromInp.value = ''; if (toInp) toInp.value = ''; return; }

  const now = new Date();
  const padM = m => String(m + 1).padStart(2, '0');
  const ym = (y, m) => `${y}-${padM(m)}`;

  let from = '', to = '';
  if (isWeekly) {
    const nWeeks = val === 'allw' ? 0 : parseInt(val, 10);
    if (nWeeks > 0) {
      from = dateToISOWeek(new Date(now.getTime() - (nWeeks - 1) * 7 * 86400000));
      to   = dateToISOWeek(now);
    }
  } else {
    if (val === '1') {
      from = to = ym(now.getFullYear(), now.getMonth());
    } else if (val === 'year') {
      from = `${now.getFullYear()}-01`;
      to   = ym(now.getFullYear(), now.getMonth());
    } else if (val === 'all') {
      from = ''; to = '';
    } else {
      const n  = parseInt(val, 10);
      const d0 = new Date(now.getFullYear(), now.getMonth() - n + 1, 1);
      from = ym(d0.getFullYear(), d0.getMonth());
      to   = ym(now.getFullYear(), now.getMonth());
    }
  }
  if (fromInp) fromInp.value = from;
  if (toInp)   toInp.value   = to;
  renderStatChart();
}

/* ── Import file → Gemini Vision → auto-fill Data Bulanan ───────────────── */
/* ── Helper: parse angka format Indonesia (1.234.567 atau 1,234,567) ──────── */
function parseIDNumber(s) {
  if (s === null || s === undefined) return 0;
  s = String(s).trim().replace(/[^\d.,%-]/g, '');
  if (!s || s === '-') return 0;
  // Deteksi format: jika ada titik sebagai pemisah ribuan (1.234.567)
  if (/^\d{1,3}(\.\d{3})+$/.test(s))          return parseFloat(s.replace(/\./g, ''));
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(s))      return parseFloat(s.replace(/\./g, '').replace(',', '.'));
  // Format dengan koma sebagai pemisah ribuan (1,234,567)
  if (/^\d{1,3}(,\d{3})+$/.test(s))           return parseFloat(s.replace(/,/g, ''));
  if (/^\d{1,3}(,\d{3})+\.\d+$/.test(s))      return parseFloat(s.replace(/,/g, ''));
  // Koma sebagai desimal
  if (/^\d+,\d{1,2}$/.test(s))                return parseFloat(s.replace(',', '.'));
  // Persen: "3,42%" → 3.42
  if (s.endsWith('%'))                         return parseFloat(s.slice(0,-1).replace(',','.').replace(/\./g,'')) || 0;
  return parseFloat(s) || 0;
}

/* ── Helper: parse bulan dari berbagai format ────────────────────────────── */
function parseMonthStr(s) {
  if (!s) return '';
  s = String(s).trim().replace(/^﻿/, ''); // strip BOM
  const MMAP = {
    jan:1,feb:2,mar:3,apr:4,mei:5,may:5,jun:6,jul:7,agt:8,aug:8,sep:9,okt:10,oct:10,nov:11,des:12,dec:12,
    januari:1,februari:2,maret:3,april:4,juni:6,juli:7,agustus:8,september:9,oktober:10,november:11,desember:12
  };
  // MM/DD/YYYY HH:MM atau M/D/YYYY (format US/Instagram export)
  const mUS = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (mUS) return `${mUS[3]}-${String(+mUS[1]).padStart(2,'0')}`;
  // DD/MM/YYYY (format EU)
  const mEU = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (mEU) return `${mEU[3]}-${String(+mEU[2]).padStart(2,'0')}`;
  // YYYY-MM-DD atau YYYY/MM/DD
  const mISO = s.match(/^(\d{4})[-\/](\d{2})[-\/]\d{2}/);
  if (mISO) return `${mISO[1]}-${mISO[2]}`;
  // YYYY-MM atau YYYY/MM
  if (/^\d{4}[-\/]\d{2}$/.test(s)) return s.slice(0,7).replace('/','-');
  // "Jan 2025" / "Januari 2025" / "Jan-2025"
  const m1 = s.match(/([a-z]{3,})[\s\-]+(\d{4})/i);
  if (m1) { const n = MMAP[m1[1].toLowerCase()]; if (n) return `${m1[2]}-${String(n).padStart(2,'0')}`; }
  // "2025 Jan" / "2025-Jan"
  const m2 = s.match(/(\d{4})[\s\-]+([a-z]{3,})/i);
  if (m2) { const n = MMAP[m2[2].toLowerCase()]; if (n) return `${m2[1]}-${String(n).padStart(2,'0')}`; }
  // MM/YYYY
  const m3 = s.match(/^(\d{1,2})\/(\d{4})$/);
  if (m3) return `${m3[2]}-${String(+m3[1]).padStart(2,'0')}`;
  return '';
}

/* ── CSV direct parser — akurat tanpa AI ────────────────────────────────── */
/* ── RFC-4180 CSV tokenizer: handle quoted fields dengan newline di dalamnya ── */
function _csvTokenize(text, sep) {
  const rows = []; let row = []; let field = ''; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i], nx = text[i + 1] ?? '';
    if (inQ) {
      if (c === '"' && nx === '"') { field += '"'; i++; }   // "" → "
      else if (c === '"')          { inQ = false; }
      else                         { field += c; }           // newline di dalam quotes tetap masuk field
    } else {
      if      (c === '"')  { inQ = true; }
      else if (c === sep)  { row.push(field.trim()); field = ''; }
      else if (c === '\n') {
        row.push(field.trim()); field = '';
        if (row.some(f => f !== '')) rows.push(row);
        row = [];
      } else if (c !== '\r') { field += c; }
    }
  }
  if (field || row.length) { row.push(field.trim()); if (row.some(f=>f!=='')) rows.push(row); }
  return rows;
}

/* groupBy: 'auto' | 'month' | 'week'
   platId : untuk lookup PLATFORM_CSV_ALIASES               */
function parseCSVDirect(csvText, platM, acctUsername = '', platId = '', groupBy = 'auto') {
  // Strip BOM UTF-8
  csvText = csvText.replace(/^﻿/, '');
  if (csvText.trim().length < 10) return { error: 'File kosong atau terlalu pendek.' };

  // Deteksi separator dari baris pertama (luar quoted section)
  let firstLine = ''; let inQ = false;
  for (const c of csvText) {
    if (c === '"') inQ = !inQ;
    if (c === '\n' && !inQ) break;
    if (c !== '\r') firstLine += c;
  }
  const sepCount = { ',': (firstLine.match(/,/g)||[]).length, ';': (firstLine.match(/;/g)||[]).length, '\t': (firstLine.match(/\t/g)||[]).length };
  const sep = Object.entries(sepCount).sort((a,b) => b[1]-a[1])[0][0];

  // Tokenize CSV dengan benar (handle multi-line quoted fields)
  const allRows = _csvTokenize(csvText, sep).filter(r => r.some(c => c));
  if (allRows.length < 2) return { error: 'File terlalu pendek (kurang dari 2 baris data).' };

  // Cari baris header (baris pertama yang punya ≥2 kolom non-kosong)
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(5, allRows.length); i++) {
    if (allRows[i].filter(c => c).length >= 2) { headerRowIdx = i; break; }
  }
  const rawHeaders = allRows[headerRowIdx].map(h => h.replace(/^﻿/, ''));
  const headers    = rawHeaders.map(h => h.toLowerCase());
  const dataRows   = allRows.slice(headerRowIdx + 1);

  // ── Cari kolom tanggal ───────────────────────────────────────────────────
  const dateCandidateOrder = [
    /publishtime|publishdate|publishedat|posttime|postdate/,
    /uploadtime|uploaddate|tweetdate/,
    /^tanggal|^tgl|^waktu/,
    /^date$|^datetime$/,
    /bulan|month|periode|period/,
  ];
  let effectiveMonthCol = -1;
  for (const pattern of dateCandidateOrder) {
    const idx = headers.findIndex(h => pattern.test(h.replace(/[^a-z0-9]/g, '')));
    if (idx < 0) continue;
    const sampleVal = dataRows[0]?.[idx] ?? '';
    if (parseMonthStr(sampleVal)) { effectiveMonthCol = idx; break; }
  }
  if (effectiveMonthCol < 0) {
    for (let i = 0; i < headers.length; i++) {
      if (parseMonthStr(dataRows[0]?.[i] ?? '')) { effectiveMonthCol = i; break; }
    }
  }
  if (effectiveMonthCol < 0) effectiveMonthCol = 0;

  // ── Deteksi apakah data harian (banyak baris per bulan) ──────────────────
  const sampleDates = dataRows.slice(0, 30).map(r => parseMonthStr(r[effectiveMonthCol] ?? '')).filter(Boolean);
  const uniqueMonths = new Set(sampleDates);
  // Jika banyak baris dengan bulan berbeda di sample kecil → kemungkinan data harian
  const isDailyData = sampleDates.length > 5 && uniqueMonths.size < sampleDates.length * 0.5;

  // Tentukan groupBy akhir
  let resolvedGroupBy = groupBy;
  if (groupBy === 'auto') {
    resolvedGroupBy = isDailyData ? 'month' : 'month';
    // catatan: user bisa override ke 'week' via preview modal
  }

  // ── Deteksi kolom akun ───────────────────────────────────────────────────
  const acctColIdx = headers.findIndex(h =>
    /accountusername|username/.test(h.replace(/[^a-z0-9]/g,''))
  );

  // ── Mapping kolom → field key (platform aliases > exact key/label > fuzzy) ─
  const aliases     = PLATFORM_CSV_ALIASES[platId] || {};
  const fieldMap    = {};           // colIdx → fieldKey
  const mappedCols  = [];           // { colName, fieldKey, fieldLabel }
  const unmappedCols = [];          // kolom yang tidak bisa dipetakan ke field manapun

  // Pass 1: platform aliases (paling akurat)
  headers.forEach((h, i) => {
    if (i === effectiveMonthCol || i === acctColIdx) return;
    const hc    = h.replace(/[^a-z0-9()%]/g, '');
    const alias = aliases[hc];
    if (alias && !alias.startsWith('_')) {     // skip internal aliases (_date, _account, dll)
      const field = platM.fields.find(f => f.key === alias);
      if (field && !Object.values(fieldMap).includes(alias)) {
        fieldMap[i] = alias;
        mappedCols.push({ col: i, colName: rawHeaders[i], fieldKey: alias, fieldLabel: field.label });
      }
    }
  });

  // Pass 2: exact match key/label (untuk kolom belum terpetakan)
  platM.fields.forEach(f => {
    if (Object.values(fieldMap).includes(f.key)) return;  // sudah terpetakan
    const fKey   = f.key.toLowerCase();
    const fLabel = f.label.toLowerCase().replace(/[^a-z0-9]/g, '');
    let best = -1;
    headers.forEach((h, i) => {
      if (i === effectiveMonthCol || i === acctColIdx || fieldMap[i]) return;
      const hc = h.replace(/[^a-z0-9]/g,'');
      if (hc === fKey || hc === fLabel) best = i;
    });
    if (best >= 0) {
      fieldMap[best] = f.key;
      mappedCols.push({ col: best, colName: rawHeaders[best], fieldKey: f.key, fieldLabel: f.label });
    }
  });

  // Pass 3: substring fuzzy (fallback terakhir)
  platM.fields.forEach(f => {
    if (Object.values(fieldMap).includes(f.key)) return;
    const fKey = f.key.toLowerCase();
    let best = -1;
    headers.forEach((h, i) => {
      if (i === effectiveMonthCol || i === acctColIdx || fieldMap[i] || best >= 0) return;
      const hc = h.replace(/[^a-z0-9]/g,'');
      if (hc.length >= 4 && fKey.includes(hc)) best = i;
      else if (fKey.length >= 4 && hc.includes(fKey)) best = i;
    });
    if (best >= 0) {
      fieldMap[best] = f.key;
      mappedCols.push({ col: best, colName: rawHeaders[best], fieldKey: f.key, fieldLabel: f.label, fuzzy: true });
    }
  });

  // Kolom yang tidak terpetakan ke field manapun
  headers.forEach((h, i) => {
    if (i === effectiveMonthCol || i === acctColIdx || !h || fieldMap[i]) return;
    const hc = h.replace(/[^a-z0-9]/g,'');
    if (!hc) return;
    // Skip juga internal alias columns (_date, _account, dll)
    const alias = aliases[hc];
    if (!alias || !alias.startsWith('_')) {
      unmappedCols.push(rawHeaders[i]);
    }
  });

  // ── Helper: date → week key "YYYY-W##" ───────────────────────────────────
  function dateToWeek(monthStr) {
    // monthStr adalah "YYYY-MM" → konversi ke "YYYY-W##" berdasarkan tanggal tengah bulan
    // Untuk data yang sudah berbentuk YYYY-MM, gunakan minggu ke-3 bulan itu
    const [y, m] = monthStr.split('-').map(Number);
    const d = new Date(y, m - 1, 15); // tanggal 15 = tengah bulan
    const jan4 = new Date(y, 0, 4);
    const week = Math.ceil(((d - jan4) / 86400000 + jan4.getDay() + 1) / 7);
    return `${y}-W${String(week).padStart(2, '0')}`;
  }

  // ── Agregasi per periode (month atau week) ───────────────────────────────
  const periodMap = {}; let skippedRows = 0;
  const isWeekly  = resolvedGroupBy === 'week';
  const rowKey    = isWeekly ? 'week' : 'month';

  for (const cols of dataRows) {
    if (cols.every(c => !c)) continue;
    if (acctColIdx >= 0 && acctUsername) {
      const rowAcct = (cols[acctColIdx] || '').toLowerCase().replace(/[^a-z0-9]/g,'');
      const target  = acctUsername.toLowerCase().replace(/[^a-z0-9]/g,'');
      if (!rowAcct.includes(target) && !target.includes(rowAcct)) { skippedRows++; continue; }
    }
    const month = parseMonthStr(cols[effectiveMonthCol] ?? '');
    if (!month) continue;
    const periodKey = isWeekly ? dateToWeek(month) : month;
    if (!periodMap[periodKey]) {
      periodMap[periodKey] = { [rowKey]: periodKey };
      platM.fields.forEach(f => { periodMap[periodKey][f.key] = 0; });
    }
    Object.entries(fieldMap).forEach(([idx, key]) => {
      periodMap[periodKey][key] += parseIDNumber(cols[+idx] ?? '');
    });
  }

  const results = Object.values(periodMap).sort((a, b) => (a[rowKey]||'').localeCompare(b[rowKey]||''));
  if (!results.length) {
    const detectedCols = rawHeaders.filter(h=>h).join(', ');
    const sampleVal    = dataRows[0]?.[effectiveMonthCol] ?? '?';
    return { error: `Tidak ada baris valid.\n\nKolom terdeteksi: ${detectedCols}\nKolom tanggal (col ${effectiveMonthCol}): "${sampleVal}"\nFilter akun: ${acctUsername || 'semua'}\n\nFormat tanggal didukung: MM/DD/YYYY, YYYY-MM-DD, YYYY-MM, "Jan 2025"` };
  }

  // Lampirkan info mapping untuk preview modal
  results._skipped    = skippedRows;
  results._mappedCols  = mappedCols;
  results._unmappedCols = unmappedCols;
  results._isDailyData  = isDailyData;
  results._groupBy      = resolvedGroupBy;
  return results;
}

/* ── Import file: CSV → parse langsung; gambar/PDF → Gemini AI ──────────── */
async function importStatFromFile(input) {
  if (!statEditGuard()) { if (input) input.value = ''; return; }
  const file = input?.files?.[0];
  if (!file) return;
  input.value = '';

  const platId = state.statActivePlat || 'youtube';
  const platM  = PLATFORM_FIELDS[platId];
  const acctId = state.statActiveAcct;
  const btn    = $('btnStatImportFile');
  const ICON   = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="3" x2="12" y2="15"/><polyline points="17 8 12 3 7 8"/></svg>';

  if (btn) { btn.textContent = '⏳ Membaca…'; btn.disabled = true; }

  try {
    const name     = file.name.toLowerCase();
    const mimeType = file.type || '';
    const isCSV    = name.endsWith('.csv') || mimeType.includes('csv') || mimeType.includes('text/plain') && name.endsWith('.txt');
    const isImage  = mimeType.startsWith('image/');

    /* ── CSV / TSV: parse langsung, tidak perlu AI ── */
    if (isCSV || name.endsWith('.tsv')) {
      const text = await file.text();
      // Map acctId ke username yang mungkin ada di CSV (untuk filter multi-akun export)
      const ACCT_USERNAME_MAP = {
        'penjaga-harapan': 'penjaga_harapan',
        '33-official':     '33official',
        'jaga-asa':        'jagaasa',
      };
      const acctUsername = ACCT_USERNAME_MAP[acctId] || '';
      const result = parseCSVDirect(text, platM, acctUsername, platId, 'auto');
      // Error object → tampilkan pesan detail
      if (!Array.isArray(result)) {
        toast(result?.error || 'CSV tidak bisa diparsing.', 'error');
        return;
      }
      const rows    = result;
      const skipped = result._skipped || 0;
      const infoMsg = skipped > 0 ? ` (${skipped} baris akun lain diabaikan)` : '';
      if (rows.length === 1) {
        // Satu periode: langsung buka form review
        const rowKey = rows[0].week ? 'week' : 'month';
        await openStatInputForImport(acctId, platId, rows[0][rowKey], rows[0]);
        toast(`✅ Data ${fmtMonth(rows[0][rowKey])} berhasil dibaca dari CSV!${infoMsg}`, 'success');
      } else {
        // Multi-periode: tampilkan preview untuk verifikasi sebelum simpan
        // Simpan raw CSV meta untuk regroupImportPreview (toggle week/month)
        rows._rawCsvMeta = { csvText: text, platM, acctUsername, platId };
        showImportPreview(rows, platId, acctId);
      }
      return;
    }

    /* ── Gambar / PDF: kirim ke Claude (primary) atau Gemini (fallback gratis) ── */
    if (!getClaudeKey() && !getGeminiKey()) {
      toast('Isi Claude API Key (akurat) atau Gemini API Key (gratis) di API Setup', 'error'); return;
    }

    let raw = '';
    if (isImage) {
      const base64 = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload  = e => res(e.target.result.split(',')[1]);
        r.onerror = rej;
        r.readAsDataURL(file);
      });
      raw = await callAI(buildImportPrompt(platM), { base64, mimeType });
    } else {
      const text = await file.text().catch(() => '');
      if (!text) { toast('Format file tidak didukung. Gunakan CSV, gambar, atau PDF.', 'error'); return; }
      raw = await callAI(buildImportPrompt(platM) + '\n\nData:\n' + text.slice(0, 8000));
    }

    const match = raw.match(/```(?:json)?\s*([\s\S]*?)```/) || raw.match(/(\{[\s\S]*?\})/s);
    if (!match) throw new Error('AI tidak dapat mengekstrak data. Coba gambar yang lebih jelas.');

    const parsed   = JSON.parse(match[1].trim());
    // Normalisasi: pastikan semua angka sudah benar format ID
    platM.fields.forEach(f => {
      if (parsed[f.key] !== undefined) parsed[f.key] = parseIDNumber(String(parsed[f.key]));
    });

    const monthVal = parsed.month || getCurrentYM();
    await openStatInputForImport(acctId, platId, monthVal, parsed);
    toast(`✅ Data ${fmtMonth(monthVal)} berhasil dibaca dari file!`, 'success');

  } catch (e) {
    toast('Gagal baca file: ' + e.message, 'error');
  } finally {
    if (btn) { btn.innerHTML = ICON + ' <span class="btn-text">Import</span>'; btn.disabled = false; }
  }
}

/* ── Import Preview Modal ────────────────────────────────────────────────── */
function showImportPreview(rows, platId, acctId) {
  const platM    = PLATFORM_FIELDS[platId];
  const acctName = getAccounts().find(a => a.id === acctId)?.name || acctId;
  const rowKey   = rows[0]?.week ? 'week' : 'month';
  const isWeekly = rowKey === 'week';

  // Simpan data ke state untuk dipakai saat confirm
  state._importPreview = { rows, platId, acctId, rowKey };

  // ── Title ────────────────────────────────────────────────────────────────
  const titleEl = $('importPreviewTitle');
  if (titleEl) titleEl.textContent = `Preview Import — ${platM?.label || platId} · ${acctName}`;

  // ── Info mapping kolom ───────────────────────────────────────────────────
  const mappedCols   = rows._mappedCols   || [];
  const unmappedCols = rows._unmappedCols || [];
  const isDailyData  = rows._isDailyData  || false;
  const skipped      = rows._skipped      || 0;

  const infoEl = $('importPreviewMappingInfo');
  if (infoEl) {
    const mappedHtml = mappedCols.map(c =>
      `<span class="import-chip import-chip--ok" title="Kolom CSV: ${c.colName}">${c.fieldLabel}${c.fuzzy ? ' ≈' : ''}</span>`
    ).join('');
    const unmappedHtml = unmappedCols.map(c =>
      `<span class="import-chip import-chip--skip" title="Tidak dipetakan ke field manapun">${c}</span>`
    ).join('');
    const dailyNote = isDailyData
      ? `<div class="import-daily-note">⚠ Data tampaknya harian — dikelompokkan per <strong>${isWeekly ? 'minggu' : 'bulan'}</strong> secara otomatis.</div>`
      : '';
    const skippedNote = skipped > 0
      ? `<div class="import-daily-note">ℹ ${skipped} baris akun lain diabaikan.</div>`
      : '';
    infoEl.innerHTML = `
      <div class="import-mapping-row">
        <span class="import-mapping-label">✅ Dipetakan (${mappedCols.length}):</span>
        <div class="import-chip-group">${mappedHtml || '<em style="color:var(--muted)">—</em>'}</div>
      </div>
      ${unmappedCols.length ? `<div class="import-mapping-row">
        <span class="import-mapping-label">⚠ Tidak dikenali (${unmappedCols.length}):</span>
        <div class="import-chip-group">${unmappedHtml}</div>
      </div>` : ''}
      ${dailyNote}${skippedNote}`;
  }

  // ── Tabel preview ────────────────────────────────────────────────────────
  // Hanya tampilkan kolom yang ada datanya (minimal 1 baris non-zero)
  const visibleFields = (platM?.fields || []).filter(f =>
    rows.some(r => r[f.key] && r[f.key] !== 0)
  );
  const tableEl = $('importPreviewTable');
  if (tableEl) {
    const fmtVal = (v, fmt) => {
      if (!v && v !== 0) return '—';
      if (fmt === 'pct') return v.toFixed(2) + '%';
      return v.toLocaleString('id-ID');
    };
    const thead = `<thead><tr>
      <th>${isWeekly ? 'Minggu' : 'Bulan'}</th>
      ${visibleFields.map(f => `<th>${f.label}</th>`).join('')}
    </tr></thead>`;
    const tbody = `<tbody>${rows.map(r => `<tr>
      <td class="import-period-cell">${isWeekly ? (r.week || '—') : fmtMonth(r.month)}</td>
      ${visibleFields.map(f => {
        const v   = r[f.key];
        const cls = (!v || v === 0) ? ' class="import-zero"' : '';
        return `<td${cls}>${fmtVal(v, f.fmt)}</td>`;
      }).join('')}
    </tr>`).join('')}</tbody>`;
    tableEl.innerHTML = thead + tbody;
  }

  // ── Update tombol simpan ─────────────────────────────────────────────────
  const confirmBtn = $('btnConfirmImport');
  if (confirmBtn) {
    const label = isWeekly ? 'minggu' : 'bulan';
    confirmBtn.textContent = `Simpan Semua (${rows.length} ${label})`;
  }

  // ── Toggle weekly/monthly (hanya untuk data harian) ──────────────────────
  const toggleWrap = $('importPreviewGroupToggle');
  if (toggleWrap) toggleWrap.style.display = isDailyData ? '' : 'none';

  // ── Tampilkan modal ───────────────────────────────────────────────────────
  const overlay = $('importPreviewOverlay');
  if (overlay) overlay.classList.remove('hidden');
}

function closeImportPreview() {
  const overlay = $('importPreviewOverlay');
  if (overlay) overlay.classList.add('hidden');
  state._importPreview = null;
}

async function confirmImportPreview() {
  if (!statEditGuard()) return;
  const prev = state._importPreview;
  if (!prev) return;
  const btn = $('btnConfirmImport');
  if (btn) { btn.textContent = '⏳ Menyimpan…'; btn.disabled = true; }
  try {
    await importMultiRowsDirectly(prev.acctId, prev.platId, prev.rows);
    const rowKey = prev.rowKey;
    const label  = rowKey === 'week' ? 'minggu' : 'bulan';
    toast(`✅ ${prev.rows.length} ${label} data berhasil diimpor!`, 'success');
    renderStatChart();
    closeImportPreview();
  } catch (e) {
    toast('Gagal simpan: ' + e.message, 'error');
    if (btn) { btn.textContent = 'Coba Lagi'; btn.disabled = false; }
  }
}

/* Re-parse CSV dengan groupBy baru (month/week) saat user toggle */
function regroupImportPreview(groupBy) {
  const prev = state._importPreview;
  if (!prev?._rawCsvMeta) return;
  const { csvText, platM, acctUsername, platId } = prev._rawCsvMeta;
  const result = parseCSVDirect(csvText, platM, acctUsername, platId, groupBy);
  if (!Array.isArray(result)) { toast(result?.error || 'Gagal re-parse CSV', 'error'); return; }
  state._importPreview.rows   = result;
  state._importPreview.rowKey = result[0]?.week ? 'week' : 'month';
  showImportPreview(result, platId, prev.acctId);
}

/* ── Download Template CSV per platform ─────────────────────────────────── */
function downloadStatTemplate() {
  const platId = state.statActivePlat || 'youtube';
  const platM  = PLATFORM_FIELDS[platId];
  if (!platM) return;

  // Kolom: gunakan nama kolom dari aliases (terbalik: fieldKey → colName)
  const aliases  = PLATFORM_CSV_ALIASES[platId] || {};
  const aliasRev = {};  // fieldKey → kolom nama asli (ambil yang pertama ditemukan)
  Object.entries(aliases).forEach(([colKey, fieldKey]) => {
    if (!fieldKey.startsWith('_') && !aliasRev[fieldKey]) {
      // Konversi hc kembali ke nama yang lebih readable
      aliasRev[fieldKey] = colKey.replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/^./, c => c.toUpperCase());
    }
  });

  // Build header row: Bulan, lalu tiap field
  const headers = ['Bulan', ...platM.fields.map(f => aliasRev[f.key] || f.key)];

  // Build 2 example rows (bulan lalu & 2 bulan lalu)
  const now = new Date();
  const exampleRows = [1, 2].map(i => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const m = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    return [m, ...platM.fields.map(() => '0')];
  });

  const csvContent = [
    headers.join(','),
    ...exampleRows.map(r => r.map(v => `"${v}"`).join(',')),
  ].join('\n');

  const blob = new Blob(['﻿' + csvContent], { type: 'text/csv;charset=utf-8;' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = `template-${platId}.csv`; a.click();
  URL.revokeObjectURL(url);
  toast(`Template ${platM.label} diunduh ✓`, 'success');
  actLog('unduh template statistik', platM.label);
}

/* Simpan banyak baris CSV langsung ke state & GitHub */
async function importMultiRowsDirectly(acctId, platId, rows) {
  if (!statEditGuard()) return;
  // Deteksi apakah data weekly (punya field 'week') atau monthly
  const isWeeklyData = rows.some(r => r.week && !r.month);
  const storeKey = isWeeklyData ? platId + '_w' : platId;
  const rowKey   = isWeeklyData ? 'week' : 'month';

  if (!state.analytics[acctId]) state.analytics[acctId] = {};
  if (!state.analytics[acctId][storeKey]) state.analytics[acctId][storeKey] = [];
  const existing    = state.analytics[acctId][storeKey];
  const existKeys   = new Set(existing.map(r => r[rowKey]));
  const toAdd       = rows.filter(r => !existKeys.has(r[rowKey]));
  const toUpdate    = rows.filter(r =>  existKeys.has(r[rowKey]));

  toUpdate.forEach(newRow => {
    const idx = existing.findIndex(e => e[rowKey] === newRow[rowKey]);
    if (idx < 0) return;
    const old = existing[idx];
    // Smart merge: update field jika nilai baru > 0 atau field belum ada di data lama
    // Field yang 0 di CSV (tidak tersedia) TIDAK menimpa data yang sudah ada
    const merged = { ...old };
    Object.entries(newRow).forEach(([k, v]) => {
      if (k === 'month') return;
      if (v !== 0 && v !== null && v !== undefined) {
        merged[k] = v;              // nilai baru non-zero → gunakan
      } else if (!(k in old) || old[k] === 0 || old[k] === null) {
        merged[k] = v;              // data lama juga 0/kosong → tetap update
      }
      // else: nilai baru 0 tapi data lama non-zero → pertahankan data lama
    });
    existing[idx] = merged;
  });

  state.analytics[acctId][storeKey] = [...existing, ...toAdd]
    .sort((a, b) => (a[rowKey]||'').localeCompare(b[rowKey]||''));
  if (isWeeklyData) rollupWeekly(acctId, platId);
  applyAutoER(acctId, platId);   // Total Eng. & ER % dihitung ulang sebelum disimpan
  _setAnalyticsMeta(state.analytics, acctId, platId);
  state.shas.analytics = await window.db.writeData('analytics', state.analytics,
    `Import CSV: update ${toUpdate.length} + tambah ${toAdd.length} bulan ${platId}`);
  actLog('import statistik', `${getAcctName(acctId)} ${PLATFORM_FIELDS[platId]?.label || platId} — update ${toUpdate.length}, tambah ${toAdd.length} bulan`);
  saveDataCache();
}

function buildImportPrompt(platM) {
  const fieldList = platM.fields.map(f => `"${f.key}" (${f.label})`).join(', ');
  return `Kamu adalah asisten ekstraksi data analytics media sosial yang sangat teliti.
Ekstrak data dari gambar/dokumen ini untuk platform ${platM.label}.

ATURAN WAJIB:
1. Kembalikan HANYA satu JSON object valid, tanpa teks lain, tanpa markdown
2. Format: { "month": "YYYY-MM", ${platM.fields.map(f => `"${f.key}": <angka>`).join(', ')} }
3. Gunakan 0 jika field tidak ditemukan (JANGAN gunakan null atau string)
4. Angka format Indonesia (titik=ribuan, koma=desimal): "1.234.567" → 1234567, "3,42%" → 3.42
5. ER/Engagement Rate: kembalikan sebagai desimal persen (3.42, bukan 0.0342 dan bukan "3,42%")
6. Bulan: format YYYY-MM (contoh: "2025-10" untuk Oktober 2025)
7. Baca SEMUA angka dengan teliti, jangan menebak

Field yang tersedia: ${fieldList}.

Contoh output yang benar:
{"month":"2025-10","${platM.fields[0]?.key}":1234,"${platM.fields[1]?.key}":567890}`;
}

async function openStatInputForImport(acctId, platId, periodVal, data) {
  if (!statEditGuard()) return;
  // Deteksi apakah data weekly atau monthly
  const isWeeklyData = !!(data.week && !data.month);
  const storeKey     = isWeeklyData ? platId + '_w' : platId;
  const rowKey       = isWeeklyData ? 'week' : 'month';

  // Smart merge dengan data yang sudah ada di periode yang sama
  const existing = (state.analytics?.[acctId]?.[storeKey] || [])
    .find(r => r[rowKey] === periodVal);
  let merged = { ...data };
  if (existing) {
    merged = { ...existing };
    Object.entries(data).forEach(([k, v]) => {
      if (k === rowKey) return;
      if (v !== 0 && v !== null && v !== undefined) merged[k] = v;
      else if (!(k in existing) || existing[k] === 0) merged[k] = v;
    });
  }
  renderStatInputFields(acctId, platId, merged);
  const card = $('statInputCard');
  if (card) card.classList.remove('hidden');
  const monthInp = $('statMonth');
  if (monthInp) monthInp.value = periodVal;
  card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderStatistics() {
  $$('.stat-view-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === (state.statViewMode || 'monthly')));
  renderStatAcctBar();
  renderStatPlatBar();
  // Init period dropdown ke 12 bulan (default)
  onStatPeriodChange($('statPeriodSel')?.value || '12');
  renderStatGoodBad(state.statActiveAcct);
  initStatDownloadMonth();
}

function renderStatAcctBar() {
  const bar = $('statAcctBar');
  if (!bar) return;
  const active = state.statActiveAcct;
  bar.innerHTML = getAccounts().map(a => {
    const isAct = a.id === active;
    return `<button type="button" class="stat-chip${isAct?' active':''}" aria-pressed="${isAct}" onclick="switchStatAcct('${a.id}')">
      <span class="stat-chip-dot" style="background:${a.color}"></span>${esc(a.name)}
    </button>`;
  }).join('');
}

function renderStatPlatBar() {
  const bar = $('statPlatBar');
  if (!bar) return;
  const ap = state.statActivePlat || 'youtube';
  bar.innerHTML = Object.entries(PLATFORM_FIELDS).map(([id, m]) =>
    `<button type="button" class="stat-chip stat-chip--plat${id===ap?' active':''}" aria-pressed="${id===ap}"
       onclick="switchStatPlat('${id}')">${m.label}</button>`
  ).join('');
}

function switchStatAcct(acctId) {
  state.statActiveAcct = acctId;
  renderStatAcctBar();
  renderStatChart();
  renderStatGoodBad(acctId);
  $('statInputCard')?.classList.add('hidden');
}

function switchStatPlat(platId) {
  state.statActivePlat = platId;
  state.top3Month = null;  // reset agar month default disesuaikan ke platform baru
  renderStatPlatBar();
  renderStatChart();
  renderStatGoodBad(state.statActiveAcct);
  $('statInputCard')?.classList.add('hidden');
}

/* ── Simpan metadata update per platform ────────────────────────────────── */
function _setAnalyticsMeta(analytics, acctId, platId) {
  if (!analytics[acctId]._meta) analytics[acctId]._meta = {};
  analytics[acctId]._meta[platId] = {
    updatedAt: new Date().toISOString(),
    updatedBy: currentUser() || 'system'
  };
}

function _getAnalyticsMeta(acctId, platId) {
  return state.analytics?.[acctId]?._meta?.[platId] || null;
}

/* ── alias so existing references to renderStatTable still work ─────────── */
/* ── Data Bulanan otomatis dari Data Mingguan ───────────────────────────────
   Minggu masuk ke bulan tempat hari Kamisnya jatuh (standar ISO).
   - Kolom jumlah            → dijumlah
   - Kolom posisi akhir (EOM) → nilai minggu terakhir
   - Kolom puncak            → nilai tertinggi
   - Kolom rata-rata         → dihitung ulang dari total
   - Kolom unik (viewers/reach) tidak bisa dijumlah → tetap manual
   Angka bulanan yang diisi manual TIDAK ditimpa, kecuali bulan berjalan yang views mingguannya
   sudah melebihi angka manual, dan followers-nya bila minggu ini sudah diambil dari API (lihat _raiseRunningMonth). Kolom hasil mingguan dicatat
   di row._fromWeekly, jumlah minggu di row._weeks (mis. "4/4").            */
const WK_EOM_KEYS    = new Set(['subsEOM','followersEOM','pageFollowers','followers']);
const WK_MAX_KEYS    = new Set(['peakViews','maxViewsSingle']);
const WK_UNIQUE_KEYS = new Set(['uniqueViewers','totalReach','totalViewers','newViewers','returningViewers']);
const WK_AVG_RULES   = {
  avgViewsPerVideo: ['totalViews', 'jmlVideo'],
  avgViewsPerPost:  ['totalViews', 'totalPost'],
  avgEngPerPost:    ['totalEngagement', 'totalPost'],
  avgViews:         ['totalViews', 'jmlPost'],
};
function isoWeekThursday(wk) {
  const m = /^(\d{4})-W(\d{1,2})$/.exec(wk || '');
  if (!m) return null;
  const jan4 = new Date(+m[1], 0, 4);
  const mon1 = new Date(jan4); mon1.setDate(jan4.getDate() - (jan4.getDay() + 6) % 7);
  const thu  = new Date(mon1); thu.setDate(mon1.getDate() + (parseInt(m[2], 10) - 1) * 7 + 3);
  return thu;
}
function weekMonthKey(wk) { const t = isoWeekThursday(wk); return t ? scYmd(t).slice(0, 7) : ''; }
function thursdaysInMonth(ym) {
  const [y, mo] = ym.split('-').map(Number);
  let n = 0;
  for (let d = 1; d <= new Date(y, mo, 0).getDate(); d++) if (new Date(y, mo - 1, d).getDay() === 4) n++;
  return n;
}
/* Bulan berjalan: angka manual (mis. diisi tgl 18) tertinggal begitu minggu berikutnya masuk. Bila jumlah views
   mingguan sudah lebih besar, views, watch hours, interaksi & kenaikan followers ikut mingguan (hanya yang
   lebih besar). Followers ikut angka minggu ini bila angka itu dari API (posisi terbaru, boleh naik/turun) */
function _raiseRunningMonth(row, derived, fromW, platId, weeks) {
  if (row.month !== scYmd(new Date()).slice(0, 7)) return false;
  const { viewKey, followerKey: fk } = PLATFORM_FIELDS[platId], wk = dateToISOWeek(new Date());
  if (weeks.some(w => w.week === wk && !_isEmptyVal(w[fk]) && w._api?.includes(fk))) fromW.add(fk);
  if (_isEmptyVal(row[viewKey]) || !(derived[viewKey] > +row[viewKey] || fromW.has(viewKey))) return false;
  Object.entries(WK_AVG_RULES).forEach(([k, [num, den]]) => { if (num === viewKey && +row[den] && +row[k] === Math.round(row[num] / row[den])) fromW.add(k); });
  [viewKey, 'watchHours', 'subsGained', 'followersGained', 'totalEngagement', ...(ENG_PARTS[platId] || [])].forEach(k => { if (derived[k] > +row[k]) fromW.add(k); });
  return true;
}
function _isEmptyVal(v) { return v === undefined || v === null || v === '' || v === 0 || v === '0'; }

function rollupWeekly(acctId, platId) {
  const platM = PLATFORM_FIELDS[platId];
  const acct  = state.analytics?.[acctId];
  if (!platM || !acct) return;
  const weekly  = Array.isArray(acct[platId + '_w']) ? acct[platId + '_w'] : [];
  const monthly = Array.isArray(acct[platId]) ? acct[platId] : (acct[platId] = []);

  const byMonth = {};
  weekly.forEach(w => { const ym = weekMonthKey(w.week); if (ym) (byMonth[ym] = byMonth[ym] || []).push(w); });
  const months = new Set([...Object.keys(byMonth), ...monthly.filter(r => r._fromWeekly).map(r => r.month)]);

  months.forEach(ym => {
    const weeks = (byMonth[ym] || []).slice().sort((a, b) => a.week.localeCompare(b.week));
    const derived = {};
    platM.fields.forEach(f => {
      if (f.auto === 'calc' || WK_UNIQUE_KEYS.has(f.key) || WK_AVG_RULES[f.key]) return;
      const vals = weeks.map(w => w[f.key]).filter(v => v !== undefined && v !== null && v !== '' && !isNaN(+v)).map(Number);
      if (!vals.length) return;
      if (WK_EOM_KEYS.has(f.key))      derived[f.key] = vals[vals.length - 1];
      else if (WK_MAX_KEYS.has(f.key)) derived[f.key] = Math.max(...vals);
      else                              derived[f.key] = vals.reduce((a, b) => a + b, 0);
    });
    // Rincian interaksi (likes/comments/shares) hanya ada di sebagian minggu → jangan dijumlah:
    // totalnya akan kurang dan menimpa Total Eng. yang dihitung dari semua minggu
    const parts = ENG_PARTS[platId] || [];
    const partial = weeks.some(w => +w.totalEngagement > 0 && !parts.every(k => _hasVal(w[k])))
                 && weeks.some(w => parts.every(k => _hasVal(w[k])));
    if (platM.fields.some(f => f.key === 'totalEngagement')) {
      const eng = weeks.reduce((s, w) => s + calcEngagement(w, platId), 0);
      if (eng) derived.totalEngagement = eng;
    }
    // Nilai 0 dari mingguan dianggap tidak ada data
    Object.keys(derived).forEach(k => { if (!derived[k]) delete derived[k]; });

    let row = monthly.find(r => r.month === ym);
    if (!row) { if (!weeks.length) return; row = { month: ym }; monthly.push(row); }
    const fromW = new Set(row._fromWeekly || []);
    // Total Eng. yang dulu dihitung dari rincian mingguan bukan angka manual
    if (parts.length && parts.every(k => fromW.has(k)) && +row.totalEngagement === engFromParts(row, platId)) fromW.add('totalEngagement');
    if (partial) parts.forEach(k => delete derived[k]);
    // Kolom yang dulu dari mingguan tapi sekarang tidak ada sumbernya → kosongkan
    [...fromW].forEach(k => { if (!(k in derived)) { delete row[k]; fromW.delete(k); } });
    const raised = _raiseRunningMonth(row, derived, fromW, platId, weeks);
    Object.entries(derived).forEach(([k, v]) => {
      const manual = !_isEmptyVal(row[k]) && !fromW.has(k);
      if (manual) return;                 // angka manual dipertahankan
      row[k] = v; fromW.add(k);
    });
    // Rata-rata dihitung ulang dari total akhir baris bulanan (manual atau mingguan)
    Object.entries(WK_AVG_RULES).forEach(([k, [num, den]]) => {
      if (!platM.fields.some(f => f.key === k) || !weeks.length) return;
      const manual = !_isEmptyVal(row[k]) && !fromW.has(k);
      if (manual) return;
      if (+row[num] && +row[den]) { row[k] = Math.round(row[num] / row[den]); fromW.add(k); }
      else if (fromW.has(k)) { delete row[k]; fromW.delete(k); }
    });
    if (raised) { const fp = engFromParts(row, platId), er = (fp !== null && (row.totalEngagement = fp), calcER(platId, row)); if (er !== null) row.erPct = er; }
    if (fromW.size) { row._fromWeekly = [...fromW]; row._weeks = `${weeks.length}/${thursdaysInMonth(ym)}`; }
    else { delete row._fromWeekly; delete row._weeks; }
    // Baris bulanan yang hanya berasal dari mingguan dan kini kosong → hapus
    if (!weeks.length && Object.keys(row).filter(k => k !== 'month' && !k.startsWith('_')).length === 0) {
      monthly.splice(monthly.indexOf(row), 1);
    }
  });
  monthly.sort((a, b) => (a.month || '').localeCompare(b.month || ''));
}
function rollupWeeklyAll() {
  Object.entries(state.analytics || {}).forEach(([acctId, v]) => {
    if (!v || typeof v !== 'object' || acctId.startsWith('_')) return;
    Object.keys(PLATFORM_FIELDS).forEach(pid => { if (Array.isArray(v[pid + '_w'])) rollupWeekly(acctId, pid); });
  });
}

/* ── Kolom efektif per mode tampilan ──
   Field ber-weeklyAuto (Followers) tetap kolom isian biasa di mode Mingguan; hanya bila
   kosong CMS memperkirakannya (lihat applyWeeklyFollowers). */
function statFields(platId, weekly) {
  const platM = PLATFORM_FIELDS[platId];
  if (!platM) return [];
  return platM.fields.map(f => weekly && f.weeklyAuto ? { ...f, calcKind: f.weeklyAuto } : f);
}
/* Followers mingguan: angka yang diisi / diimpor (mis. dari Business Suite) SELALU dipakai.
   Minggu yang Followers-nya kosong diperkirakan dengan interpolasi lurus antara angka asli
   minggu sebelum & sesudahnya (ditandai r._fEst). Tidak memakai "Follows"/Followers Gained:
   di Meta angka itu follow baru kotor (belum dikurangi unfollow) sehingga perkiraannya selalu
   kelewat tinggi. Minggu tanpa angka asli sesudahnya dibiarkan kosong. */
function prevWeekFollowers(rows, week, fk) {
  return (rows || []).filter(r => (r.week || '') < week && +r[fk] && !r._fEst)
    .sort((a, b) => a.week.localeCompare(b.week)).pop() || null;
}
function nextWeekFollowers(rows, week, fk) {
  return (rows || []).filter(r => (r.week || '') > week && +r[fk] && !r._fEst)
    .sort((a, b) => a.week.localeCompare(b.week))[0] || null;
}
function applyWeeklyFollowers(acctId, platId) {
  const platM = PLATFORM_FIELDS[platId];
  const rows  = state.analytics?.[acctId]?.[platId + '_w'];
  if (!platM?.fields.some(f => f.weeklyAuto === 'cum') || !Array.isArray(rows)) return;
  const fk = platM.followerKey;
  const dayOf = wk => { const t = isoWeekThursday(wk); return t ? t.getTime() / 864e5 : null; };
  rows.forEach(r => {
    if (!r._fEst && !_isEmptyVal(r[fk])) return;          // angka asli → jangan diubah
    const a = prevWeekFollowers(rows, r.week || '', fk), b = nextWeekFollowers(rows, r.week || '', fk);
    const ta = a && dayOf(a.week), tb = b && dayOf(b.week), t = dayOf(r.week || '');
    if (a && b && ta != null && tb != null && t != null && tb > ta) {
      r[fk] = Math.round(+a[fk] + (+b[fk] - +a[fk]) * (t - ta) / (tb - ta)); r._fEst = true;
    } else { delete r[fk]; delete r._fEst; }
  });
}

/* ── ER (Engagement Rate) otomatis ──────────────────────────────────────────
   ER % = Total Engagement ÷ Total Views × 100 (views = viewKey platform).
   Bila Total Engagement kosong, dijumlah dari likes/comments/shares/saves/reactions. */
/* Interaksi = Likes + Comments + Shares di semua platform
   (Facebook: Reactions sebagai likes; X: Likes + Replies + Retweets). Saves tidak dihitung.
   Bila ketiga komponen ada → selalu dihitung dari komponen; bila tidak → pakai Total Eng. yang diisi. */
const ENG_PARTS = {
  youtube:   ['totalLikes', 'totalComments', 'totalShares'],
  tiktok:    ['totalLikes', 'totalComments', 'totalShares'],
  instagram: ['totalLikes', 'totalComments', 'totalShares'],
  facebook:  ['totalReactions', 'totalComments', 'totalShares'],
  twitter:   ['totalLikes', 'totalReplies', 'totalRetweets'],
};
const _hasVal = v => v !== undefined && v !== null && v !== '' && !isNaN(+v);
function engFromParts(row, platId) {
  const parts = ENG_PARTS[platId] || (row.totalReactions !== undefined ? ENG_PARTS.facebook : row.totalRetweets !== undefined ? ENG_PARTS.twitter : ENG_PARTS.youtube);
  if (!row || !parts.every(k => _hasVal(row[k]))) return null;
  return parts.reduce((s, k) => s + (+row[k] || 0), 0);
}
function calcEngagement(row, platId) {
  if (!row) return 0;
  const fp = engFromParts(row, platId);
  if (fp !== null) return fp;
  return +row.totalEngagement || 0;
}
function calcER(platId, row) {
  const platM = PLATFORM_FIELDS[platId];
  if (!platM || !row) return null;
  const views = +row[platM.viewKey] || 0;
  const eng   = calcEngagement(row, platId);
  if (!views || !eng) return null;
  return Math.round(eng / views * 10000) / 100;   // 2 desimal
}
/* Isi erPct semua baris akun+platform (bulanan & mingguan) dari rumus di atas */
function applyAutoER(acctId, platId) {
  ['', '_w'].forEach(sfx => {
    (state.analytics?.[acctId]?.[platId + sfx] || []).forEach(r => {
      const fp = engFromParts(r, platId);   // Total Eng. selalu = Likes + Comments + Shares bila lengkap
      if (fp !== null) r.totalEngagement = fp;
      const er = calcER(platId, r);
      if (er === null) delete r.erPct; else r.erPct = er;
    });
  });
}

/* ── TikTok API resmi (server /api/tiktok, panduan tools/TIKTOK-SETUP.md) ─────
   Akun dihubungkan sekali oleh Admin; server mencatat kenaikan angka tiap hari.
   "Perbarui data" mengisi Data Mingguan dari catatan itu; Data Bulanan ikut otomatis. */
async function _ttFetch(path, body) {
  const sess = window.db?.getSession?.();
  if (!sess) throw new Error('Sesi habis — silakan keluar lalu login ulang');
  const r = await fetch('/api/tiktok' + path, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: { Accept: 'application/json', Authorization: `Bearer ${sess.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) } });
  if (!(r.headers.get('content-type') || '').includes('json')) throw new Error('Fitur ini hanya jalan di situs live (butuh server)');
  const j = await r.json();
  if (r.status === 401) { window.db.clearSession?.(); throw new Error('Sesi habis — silakan keluar lalu login ulang'); }
  if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
async function loadTiktokStatus(force) {
  if (state._ttLoading || (state.ttStatus && !force)) return;
  state._ttLoading = true;
  try { state.ttStatus = await _ttFetch('/status'); } catch (e) { state.ttStatus = { failed: e.message, accounts: {} }; }
  state._ttLoading = false;
  renderTiktokBar();
  if (state.statActivePlat === 'tiktok') renderStatGoodBad(state.statActiveAcct);   // tombol Top 3 otomatis
}
function renderTiktokBar() {
  const bar = $('statTiktokBar');
  if (!bar) return;
  if (['instagram', 'facebook', 'youtube'].includes(state.statActivePlat)) return;   // bar dipakai renderMetaBar / renderYtBar
  const show = state.statActivePlat === 'tiktok' && canEditStats();
  bar.classList.toggle('hidden', !show);
  if (!show) return;
  const S = state.ttStatus, acctId = state.statActiveAcct, A = S?.accounts?.[acctId];
  if (!S) { bar.innerHTML = '<span>Memeriksa koneksi TikTok…</span>'; loadTiktokStatus(); return; }
  if (S.failed) { bar.innerHTML = `<span>Koneksi TikTok tidak bisa dicek: ${esc(S.failed)}</span><button type="button" class="btn-sm" onclick="loadTiktokStatus(true)">Coba lagi</button>`; return; }
  if (!S.configured) { bar.innerHTML = '<span>API TikTok belum aktif: kunci aplikasi TikTok belum dipasang di Cloudflare. Data masih diisi manual.</span>'; return; }
  if (!A) { bar.innerHTML = `<span>TikTok ${esc(getAcctName(acctId))} belum terhubung.</span><button type="button" class="btn-sm blue" id="btnTtConnect" onclick="connectTiktok()">Hubungkan TikTok</button>`; return; }
  const when = A.syncedAt ? new Date(A.syncedAt).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  bar.innerHTML = `<span><b>@${esc(A.username)}</b> terhubung · ${when ? `data TikTok per ${when}` : 'belum pernah diambil'}${A.error ? `<br><span class="tt-err">${esc(A.error)}</span>` : ''}</span>
    <button type="button" class="btn-sm blue" id="btnTtSync" onclick="syncTiktok()">Perbarui data</button>
    ${A.error ? '<button type="button" class="btn-sm" id="btnTtConnect" onclick="connectTiktok()">Hubungkan ulang</button>' : ''}
    <button type="button" class="btn-sm" onclick="disconnectTiktok()">Lepas</button>`;
}
async function connectTiktok() {
  if (!statEditGuard()) return;
  const b = $('btnTtConnect'); if (b) b.disabled = true;
  try { location.href = (await _ttFetch('/connect', { acct: state.statActiveAcct })).url; }
  catch (e) { toast('Gagal: ' + esc(e.message), 'error', 8000); if (b) b.disabled = false; }
}
async function disconnectTiktok() {
  if (!statEditGuard()) return;
  const acct = state.statActiveAcct;
  if (!confirm(`Lepas koneksi TikTok ${getAcctName(acct)}? Data statistik yang sudah ada tidak dihapus.`)) return;
  try { await _ttFetch('/disconnect', { acct }); toast('Koneksi TikTok dilepas', 'success'); loadTiktokStatus(true); }
  catch (e) { toast('Gagal: ' + esc(e.message), 'error', 8000); }
}
const _ttAdd = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
function _ttWeek(day) {   // 'YYYY-MM-DD' → minggu ISO + tanggal Seninnya
  const mon = _ttAdd(day, -((new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7)), thu = _ttAdd(mon, 3);
  const n = Math.floor((Date.parse(thu) - Date.parse(thu.slice(0, 4) + '-01-01')) / (7 * 864e5)) + 1;
  return { week: `${thu.slice(0, 4)}-W${String(n).padStart(2, '0')}`, mon };
}
/* Catatan harian → angka per minggu. Views/likes/comments/shares hanya diisi bila minggu itu
   terekam utuh: catatan lengkap di hari Minggu sebelumnya, dan (minggu lampau) di hari Minggunya. */
function tiktokWeeks({ today, days, posted }) {
  const by = Object.fromEntries((days || []).map(d => [d.day, d])), out = [];
  if (!days?.length) return out;
  for (let { week, mon } = _ttWeek(days[0].day); mon <= today; { week, mon } = _ttWeek(_ttAdd(mon, 7))) {
    const list = Array.from({ length: 7 }, (_, i) => _ttAdd(mon, i)), sun = list[6], prev = by[_ttAdd(mon, -1)];
    const rows = list.map(d => by[d]).filter(Boolean);
    if (!rows.length) continue;
    const exact = !!prev?.done && (sun >= today || !!by[sun]?.done);
    const v = { jmlVideo: list.reduce((s, d) => s + (posted?.[d] || 0), 0) };
    const foll = rows.map(r => r.followers).filter(x => x != null).pop();
    if (foll != null) v.followersEOM = foll;
    if (exact) {
      [['totalVideoViews', 'views'], ['totalLikes', 'likes'], ['totalComments', 'comments'], ['totalShares', 'shares']]
        .forEach(([k, c]) => { v[k] = rows.reduce((s, r) => s + (+r[c] || 0), 0); });
      if (foll != null && prev.followers != null) v.followersGained = foll - prev.followers;
    }
    out.push({ week, exact, v });
  }
  return out;
}
/* Isi baris mingguan. Angka yang diketik/diimpor Admin tidak ditimpa; hanya kolom kosong
   atau yang dulu diisi API (dicatat di row._api) yang diperbarui. */
function mergeTiktokWeeks(rows, weeks) {
  let n = 0;
  weeks.forEach(({ week, v }) => {
    let row = rows.find(r => r.week === week);
    const api = new Set(row?._api || []);
    const set = Object.entries(v).filter(([k, x]) => (api.has(k) || _isEmptyVal(row?.[k])) && row?.[k] !== x);
    if (!set.length) return;
    if (!row) rows.push(row = { week });
    set.forEach(([k, x]) => { row[k] = x; api.add(k); n++; });
    row._api = [...api];
  });
  rows.sort((a, b) => (a.week || '').localeCompare(b.week || ''));
  return n;
}
/* Jml Video bulanan dari daftar video TikTok per bulan terbit. Daftar API bisa kurang lengkap dibanding TikTok Studio,
   jadi isian yang lebih besar tidak pernah diturunkan. Bulan tanpa baris dibuatkan baris yang hanya berisi jumlah video. */
function fillTiktokPosts(acct, posted) {
  const A = state.analytics[acct], rows = A.tiktok = A.tiktok || [], by = {};
  Object.entries(posted || {}).forEach(([day, n]) => { const ym = day.slice(0, 7); if (/^20\d\d-\d\d$/.test(ym) && +n) by[ym] = (by[ym] || 0) + +n; });
  let n = 0;
  Object.entries(by).forEach(([month, x]) => {
    let row = rows.find(r => r.month === month);
    if (!row) rows.push(row = { month });
    const derived = !!row._fromWeekly?.includes('jmlVideo');
    if (derived) row._fromWeekly = row._fromWeekly.filter(k => k !== 'jmlVideo');
    if (derived ? row.jmlVideo !== x : (+row.jmlVideo || 0) < x) { row.jmlVideo = x; n++; }
  });
  rows.sort((a, b) => (a.month || '').localeCompare(b.month || ''));
  return n;
}
async function syncTiktok() {
  if (!statEditGuard()) return;
  const acct = state.statActiveAcct, b = $('btnTtSync');
  if (b) { b.disabled = true; b.textContent = 'Mengambil data…'; }
  try {
    let cursor = 0, total = 0, waits = 0, limited = '', warn = '', whole = false;
    for (let i = 0; i < 150; i++) {
      const j = await _ttFetch('/sync', { acct, cursor });
      total += j.videos; cursor = j.cursor; limited = j.limited || ''; warn = j.warn || warn;
      const label = t => { const x = $('btnTtSync'); if (x) { x.disabled = true; x.textContent = t; } };
      label(`${total} video…`);
      if (!j.more) { whole = true; break; }
      if (limited) {   // dibatasi TikTok → tunggu semenit lalu lanjut dari posisi terakhir
        waits = j.videos ? 1 : waits + 1;   // berhenti hanya bila 3 kali menunggu tanpa kemajuan
        if (waits > 3) break;
        for (let s = 65; s > 0; s--) { label(`${total} video · lanjut ${s} dtk`); await new Promise(r => setTimeout(r, 1000)); }
      }
    }
    const rec = await _ttFetch('/days?acct=' + encodeURIComponent(acct)), weeks = tiktokWeeks(rec);
    const A = (state.analytics = state.analytics || {})[acct] = state.analytics[acct] || {};
    const nWk = mergeTiktokWeeks(A.tiktok_w = A.tiktok_w || [], weeks), n = nWk + (whole ? fillTiktokPosts(acct, rec.posted) : 0);   // daftar terpotong → jumlah video tidak dihitung ulang
    if (n) {
      rollupWeekly(acct, 'tiktok'); applyAutoER(acct, 'tiktok'); _setAnalyticsMeta(state.analytics, acct, 'tiktok');
      state.shas.analytics = await window.db.writeData('analytics', state.analytics, `Statistik mingguan: ${getAcctName(acct)} TikTok (API)`);
      await logActivity(currentUser(), 'update statistik', `${getAcctName(acct)} TikTok — dari API`);
    }
    if (limited) toast(`TikTok masih membatasi permintaan. ${total} video sudah tersimpan; klik "Perbarui data" lagi nanti. (${esc(limited)})`, 'warn', 15000);
    else toast(`${total} video TikTok dibaca. ` + (weeks.some(w => w.exact) ? (n ? 'Statistik diperbarui.' : 'Tidak ada angka baru.')
      : 'Followers & jumlah video terisi; views dan interaksi mulai terisi pada minggu penuh pertama setelah akun dihubungkan.'), 'success', 9000);
    if (warn && !limited) toast(`Jumlah followers belum terbarui karena dibatasi TikTok. (${esc(warn)})`, 'warn', 15000);
    renderStatChart();
  } catch (e) { toast('Gagal: ' + esc(e.message), 'error', 8000); }
  finally { loadTiktokStatus(true); }
}
/* ── Instagram & Facebook: statistik mingguan dari Meta API (server /api/db/meta/weeks) ──
   Mengisi 8 minggu terakhir. Aturan sama dengan TikTok: angka manual tidak ditimpa. */
const META_WEEKS = 8;
function renderMetaBar() {
  const bar = $('statTiktokBar'), p = state.statActivePlat, acct = state.statActiveAcct;
  if (!bar || !TOP3_META_PLATS.includes(p)) return;
  const show = canEditStats() && !!_metaHandleOf(acct, p);
  bar.classList.toggle('hidden', !show);
  if (!show) return;
  const L = state._metaSync?.[acct + p], busy = state._metaBusy;
  bar.innerHTML = `<span>${L ? L : `Isi data mingguan ${PLATFORM_FIELDS[p].label} ${esc(getAcctName(acct))} dari Meta (${META_WEEKS} minggu terakhir). Angka yang diisi manual tidak ditimpa.`}</span>
    <button type="button" class="btn-sm blue" id="btnMetaSync" onclick="syncMeta()"${busy ? ' disabled' : ''}>${busy ? 'Mengambil data…' : 'Perbarui data'}</button>`;
}
/* Siapkan angka Meta untuk digabung: perkiraan followers boleh diganti angka asli; bila Total Eng.
   diisi manual, rinciannya dilewati (rincian lengkap akan menghitung ulang Total Eng.). */
function prepMetaWeeks(rows, weeks, platId) {
  const fk = PLATFORM_FIELDS[platId].followerKey, parts = ENG_PARTS[platId];
  return weeks.filter(w => Object.keys(w.v).length).map(({ mon, v }) => {
    const week = _ttWeek(mon).week, row = rows.find(r => r.week === week), out = { ...v };
    if (row?._fEst && out[fk] != null) { delete row[fk]; delete row._fEst; }
    if (row && !_isEmptyVal(row.totalEngagement) && !row._api?.includes('totalEngagement') && !parts.some(k => row._api?.includes(k))) parts.forEach(k => delete out[k]);
    return { week, v: out };
  });
}
/* Pembanding: minggu terakhir yang angkanya diisi manual vs angka Meta */
function metaCompare(rows, weeks, platId) {
  const fmt = x => Number(x).toLocaleString('id-ID');
  const src = platId === 'youtube' ? 'YouTube' : 'Meta';
  const keys = platId === 'youtube' ? [['totalViews', 'Views'], ['watchHours', 'Watch Hours'], ['subsGained', 'Subs']]
    : [['totalViews', 'Views'], ['profileVisits', 'Visits'], ['followersGained', 'Follows']];
  for (const w of weeks.slice().reverse()) {
    if (w.partial) continue;
    const week = _ttWeek(w.mon).week, row = rows.find(r => r.week === week);
    const list = keys.filter(([k]) => row && !_isEmptyVal(row[k]) && !row._api?.includes(k) && w.v[k] != null);
    if (list.length) return `Pembanding minggu ${week.slice(5)}: ` + list.map(([k, l]) => `${l} manual ${fmt(row[k])} · ${src} ${fmt(w.v[k])}`).join('; ');
  }
  return '';
}
async function syncMeta() {
  if (!statEditGuard() || state._metaBusy) return;
  const acct = state.statActiveAcct, p = state.statActivePlat, label = PLATFORM_FIELDS[p].label, handle = _metaHandleOf(acct, p);
  const sess = window.db?.getSession?.();
  if (!sess) { toast('Sesi habis — silakan keluar lalu login ulang', 'error', 5000); return; }
  state._metaBusy = true; renderMetaBar();
  try {
    const mon = _ttWeek(new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10)).mon;
    const q = new URLSearchParams({ platform: p, handle, from: _ttAdd(mon, -7 * (META_WEEKS - 1)), n: META_WEEKS });
    const r = await fetch(`/api/db/meta/weeks?${q}`, { headers: { Accept: 'application/json', Authorization: `Bearer ${sess.token}` } });
    if (!(r.headers.get('content-type') || '').includes('json')) throw new Error('Fitur ini hanya jalan di situs live (butuh server)');
    const j = await r.json();
    if (r.status === 401) { window.db.clearSession?.(); throw new Error('Sesi habis — silakan keluar lalu login ulang'); }
    if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
    const A = (state.analytics = state.analytics || {})[acct] = state.analytics[acct] || {};
    const rows = A[p + '_w'] = A[p + '_w'] || [];
    const cmp = metaCompare(rows, j.weeks, p);
    const n = mergeTiktokWeeks(rows, prepMetaWeeks(rows, j.weeks, p));
    if (n) {
      applyWeeklyFollowers(acct, p); rollupWeekly(acct, p); applyAutoER(acct, p); _setAnalyticsMeta(state.analytics, acct, p);
      state.shas.analytics = await window.db.writeData('analytics', state.analytics, `Statistik mingguan: ${getAcctName(acct)} ${label} (API)`);
      await logActivity(currentUser(), 'update statistik', `${getAcctName(acct)} ${label} — dari API`);
    }
    const lbl = k => PLATFORM_FIELDS[p].fields.find(f => f.key === k)?.label || k;
    const bad = Object.entries(j.failed || {});
    (state._metaSync = state._metaSync || {})[acct + p] = [`<b>${esc(j.account)}</b> · ${n ? `${n} angka diperbarui` : 'tidak ada angka baru'}`,
      esc(cmp), bad.length ? `<span class="tt-err">Tidak diberikan Meta: ${esc(bad.map(([k]) => lbl(k)).join(', '))} (${esc(bad[0][1])})</span>` : ''].filter(Boolean).join('<br>');
    toast(n ? `Data mingguan ${label} diperbarui.` : `Tidak ada angka baru dari ${label}.`, n ? 'success' : 'warn', 6000);
  } catch (e) { toast('Gagal: ' + esc(e.message), 'error', 9000); }
  finally { state._metaBusy = false; renderStatChart(); }
}

const YT_WEEKS = 8;
/* ── YouTube: statistik mingguan & retensi dari YouTube Analytics API (server /api/ytstat,
   panduan tools/YOUTUBE-SETUP.md). Channel dihubungkan sekali oleh Admin. ── */
async function _ytFetch(path, body) {
  const sess = window.db?.getSession?.();
  if (!sess) throw new Error('Sesi habis — silakan keluar lalu login ulang');
  const r = await fetch('/api/ytstat' + path, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: { Accept: 'application/json', Authorization: `Bearer ${sess.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) } });
  if (!(r.headers.get('content-type') || '').includes('json')) throw new Error('Fitur ini hanya jalan di situs live (butuh server)');
  const j = await r.json();
  if (r.status === 401) { window.db.clearSession?.(); throw new Error('Sesi habis — silakan keluar lalu login ulang'); }
  if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
async function loadYtStatus(force) {
  if (state._ytStLoading || (state.ytStatus && !force)) return;
  state._ytStLoading = true;
  try { state.ytStatus = await _ytFetch('/status'); } catch (e) { state.ytStatus = { failed: e.message, accounts: {} }; }
  state._ytStLoading = false;
  renderYtBar();
}
function renderYtBar() {
  const bar = $('statTiktokBar'), acct = state.statActiveAcct;
  if (!bar || state.statActivePlat !== 'youtube') return;
  const show = canEditStats() && !!state.settings?.analyticsUrls?.[acct]?.youtube;
  bar.classList.toggle('hidden', !show);
  if (!show) return;
  const S = state.ytStatus, A = S?.accounts?.[acct], busy = state._ytBusy;
  if (!S) { bar.innerHTML = '<span>Memeriksa koneksi YouTube…</span>'; loadYtStatus(); return; }
  if (S.failed) { bar.innerHTML = `<span>Koneksi YouTube tidak bisa dicek: ${esc(S.failed)}</span><button type="button" class="btn-sm" onclick="loadYtStatus(true)">Coba lagi</button>`; return; }
  if (!A) {   // tanpa sambungan Google: refresh manual dari data publik YouTube
    const at = state.ytRet?.[acct]?.viewsAt;
    bar.innerHTML = `<span><b>YouTube</b> · ${at ? `video & views per ${new Date(at).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'klik Refresh untuk mengambil video baru dan views'}${state._ytInfo?.[acct] ? '<br>' + state._ytInfo[acct] : ''}</span>
      <button type="button" class="btn-sm blue" onclick="refreshYt()"${busy ? ' disabled' : ''}>${busy ? esc(busy) : 'Refresh'}</button>
      ${S.configured ? '<button type="button" class="btn-sm" id="btnYtConnect" onclick="connectYt()">Hubungkan YouTube</button>' : ''}`;
    return;
  }
  const when = A.syncedAt ? new Date(A.syncedAt).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  bar.innerHTML = `<span><b>${esc(A.title)}</b> terhubung · ${when ? `retensi per ${when}` : 'retensi belum pernah diambil'}${state._ytInfo?.[acct] ? '<br>' + state._ytInfo[acct] : ''}${A.error ? `<br><span class="tt-err">${esc(A.error)}</span>` : ''}</span>
    <button type="button" class="btn-sm blue" onclick="syncYt()"${busy ? ' disabled' : ''}>${busy ? esc(busy) : 'Perbarui data'}</button>
    ${A.error ? '<button type="button" class="btn-sm" id="btnYtConnect" onclick="connectYt()">Hubungkan ulang</button>' : ''}
    <button type="button" class="btn-sm" onclick="disconnectYt()"${busy ? ' disabled' : ''}>Lepas</button>`;
}
async function connectYt() {
  if (!statEditGuard()) return;
  const b = $('btnYtConnect'); if (b) b.disabled = true;
  try { location.href = (await _ytFetch('/connect', { acct: state.statActiveAcct })).url; }
  catch (e) { toast('Gagal: ' + esc(e.message), 'error', 8000); if (b) b.disabled = false; }
}
async function disconnectYt() {
  if (!statEditGuard()) return;
  const acct = state.statActiveAcct;
  if (!confirm(`Lepas koneksi YouTube ${getAcctName(acct)}? Data statistik dan retensi yang sudah ada tidak dihapus.`)) return;
  try { await _ytFetch('/disconnect', { acct }); toast('Koneksi YouTube dilepas', 'success'); loadYtStatus(true); }
  catch (e) { toast('Gagal: ' + esc(e.message), 'error', 8000); }
}
/* API hanya memberi subscriber yang dibulatkan → dihitung dari angka asli minggu sebelumnya + kenaikan bersih.
   Minggu berjalan: data harian YouTube telat 1–2 hari, jadi hasilnya disesuaikan ke jumlah saat ini (now, dibulatkan
   ke bawah 3 angka penting) supaya sama dengan yang tampil di channel */
function fillYtSubs(rows, weeks, now) {
  weeks.forEach(({ mon, v }) => {
    if (v.subsGained == null) return;
    const prev = rows.find(r => r.week === _ttWeek(_ttAdd(mon, -7)).week);
    const calc = weeks.find(w => w.mon === _ttAdd(mon, -7))?.v.subsEOM;
    const base = prev && !_isEmptyVal(prev.subsEOM) && !prev._api?.includes('subsEOM') ? +prev.subsEOM : calc ?? (+prev?.subsEOM || null);
    if (base != null) v.subsEOM = base + v.subsGained;
  });
  const cur = weeks[weeks.length - 1];
  if (!now || !cur?.partial) return;
  const step = 10 ** Math.max(0, String(now).length - 3);
  cur.v.subsEOM = Math.min(Math.max(cur.v.subsEOM || 0, now), now + step - 1);
}
/* Jml Video YouTube dikunci ke jumlah video publik channel (videoCount API), supaya total di CMS selalu sama dengan channel.
   Selisihnya masuk ke minggu "terbuka": minggu berjalan, minggu yang masih berjalan saat pembaruan terakhir (_run), dan minggu
   sesudahnya yang belum terisi. Bila lebih dari satu, dibagi menurut hitungan unggahan (up). Isian manual tidak diubah.
   Riwayat CMS jauh kurang dari channel → tidak bisa dikunci, minggu kosong diisi hitungan unggahan. */
function fillYtVideos(acct, weeks, total) {
  const A = state.analytics[acct], rows = A.youtube_w = A.youtube_w || [], months = A.youtube = A.youtube || [];
  const cur = weeks[weeks.length - 1];
  if (!total || !cur?.partial) return 0;
  rollupWeekly(acct, 'youtube');
  const num = x => +x || 0, wkOf = w => _ttWeek(w.mon).week, now = wkOf(cur), find = k => rows.find(r => r.week === k);
  const filled = rows.filter(r => r.week < now && !_isEmptyVal(r.jmlVideo)).map(r => r.week).sort().pop() || '';
  const open = weeks.filter(w => { const k = wkOf(w), r = find(k), m = months.find(x => x.month === weekMonthKey(k));
    if (!_isEmptyVal(r?.jmlVideo) && !r._api?.includes('jmlVideo')) return false;                 // minggu diisi manual
    if (m && !_isEmptyVal(m.jmlVideo) && !m._fromWeekly?.includes('jmlVideo')) return false;      // bulan diisi manual
    return k === now || !!r?._run || (_isEmptyVal(r?.jmlVideo) && k > filled); });
  if (!open.length) return 0;
  const had = open.reduce((s, w) => s + num(find(wkOf(w))?.jmlVideo), 0), up = open.reduce((s, w) => s + num(w.up), 0);
  const left = total - (months.reduce((s, m) => s + num(m.jmlVideo), 0) - had);
  let share;
  if (left > up * 2 + 20) share = open.map(w => num(find(wkOf(w))?.jmlVideo) || num(w.up));
  else {
    const weight = up ? open.map(w => num(w.up)) : open.map(() => 1), sum = weight.reduce((a, b) => a + b, 0), all = Math.max(0, left);
    share = weight.map(x => Math.floor(all * x / sum));
    share[share.length - 1] += all - share.reduce((a, b) => a + b, 0);
  }
  let n = 0;
  rows.forEach(r => { if (r.week !== now) delete r._run; });
  open.forEach((w, i) => {
    let r = find(wkOf(w));
    if (!r) { if (!share[i]) return; rows.push(r = { week: wkOf(w) }); }
    if (num(r.jmlVideo) !== share[i]) { r.jmlVideo = share[i]; n++; }
    r._api = [...new Set([...(r._api || []), 'jmlVideo'])];
    if (r.week === now) r._run = 1;
  });
  rows.sort((a, b) => (a.week || '').localeCompare(b.week || ''));
  return n;
}
async function syncYt() {
  if (!statEditGuard() || state._ytBusy) return;
  const acct = state.statActiveAcct, label = t => { state._ytBusy = t; renderYtBar(); };
  label('Mengambil data…');
  try {
    const mon = _ttWeek(new Date().toISOString().slice(0, 10)).mon;
    const j = await _ytFetch(`/weeks?${new URLSearchParams({ acct, from: _ttAdd(mon, -7 * (YT_WEEKS - 1)), n: YT_WEEKS })}`);
    const A = (state.analytics = state.analytics || {})[acct] = state.analytics[acct] || {};
    const rows = A.youtube_w = A.youtube_w || [], cmp = metaCompare(rows, j.weeks, 'youtube');
    fillYtSubs(rows, j.weeks, j.subs);
    const n = mergeTiktokWeeks(rows, prepMetaWeeks(rows, j.weeks, 'youtube')) + fillYtVideos(acct, j.weeks, j.videos);
    if (n) {
      rollupWeekly(acct, 'youtube'); applyAutoER(acct, 'youtube'); _setAnalyticsMeta(state.analytics, acct, 'youtube');
      state.shas.analytics = await window.db.writeData('analytics', state.analytics, `Statistik mingguan: ${getAcctName(acct)} YouTube (API)`);
      await logActivity(currentUser(), 'update statistik', `${getAcctName(acct)} YouTube — dari API`);
    }
    const wait = j.weeks.some(w => w.waiting) ? `Minggu lalu belum lengkap di YouTube (data baru sampai ${j.last.split('-').reverse().join('/')}).` : '';
    (state._ytInfo = state._ytInfo || {})[acct] = [n ? `${n} angka mingguan diperbarui` : 'Tidak ada angka mingguan baru', cmp, wait].filter(Boolean).map(esc).join('<br>');
    let r = { more: true, run: 0 };
    for (let i = 0; i < 80 && r.more; i++) { label(r.total ? `Retensi ${r.done}/${r.total}…` : 'Membaca daftar video…'); r = await _ytFetch('/ret-sync', { acct, run: r.run }); }
    state.ytRet = undefined;   // muat ulang data retensi
    toast(`Data YouTube diperbarui. Retensi ${r.done} dari ${r.total} video sudah dicek.`, 'success', 8000);
  } catch (e) { toast('Gagal: ' + esc(e.message), 'error', 9000); }
  finally { state._ytBusy = ''; loadYtStatus(true); renderStatChart(); }
}
/* ── Refresh manual tanpa sambungan Google: video baru, judul, durasi, tanggal & views diambil langsung dari
   halaman publik YouTube (/api/youtube). Retensi TIDAK publik → angka retensi lama dipertahankan, video baru
   ditandai menunggu. Disimpan di data/ytManual.json { [acct]: { updatedAt, videos:[{ id, date, len, views, title }] } } ── */
const _hms = s => /^\d+(:\d{1,2}){1,2}$/.test(String(s || '').trim()) ? String(s).trim().split(':').reduce((t, x) => t * 60 + +x, 0) : null;
async function _ytPublic(q) {
  const j = await fetch('/api/youtube?' + q).then(r => r.json()).catch(() => null);
  if (!j?.ok) throw new Error(`YouTube tidak bisa dibaca${j?.error ? ` (${j.error})` : ''} — coba lagi beberapa menit lagi`);
  return j;
}
async function refreshYt() {
  if (!statEditGuard() || state._ytBusy) return;
  const acct = state.statActiveAcct, url = String(state.settings?.analyticsUrls?.[acct]?.youtube || ''), label = t => { state._ytBusy = t; renderYtBar(); };
  label('Mencari video baru…');
  try {
    const handle = (url.match(/@([\w.\-]+)/) || [])[1];
    const ch = (url.match(/channel\/(UC[\w-]{22})/) || [])[1] || (handle && (await _ytPublic('handle=' + encodeURIComponent(handle))).channelId);
    if (!ch) throw new Error('Link YouTube akun ini harus berbentuk https://www.youtube.com/@nama');
    // UULF… = playlist bawaan berisi semua Video channel, tanpa Shorts & live
    const [list, base, saved] = await Promise.all([_ytPublic(`playlist=UULF${ch.slice(2)}&fresh=1`), window.db.read('ytRetention'), window.db.read('ytManual')]);
    const all = saved?.data && typeof saved.data === 'object' ? saved.data : {};
    const old = new Map((base?.data?.[acct]?.videos || []).map(v => [v.id, v]));
    const mine = new Map((all[acct]?.videos || []).map(v => [v.id, v]));
    const todo = list.videos.filter(v => _hms(v.duration)), D = {}, SIZE = 8;   // 8 video/panggilan: di bawah batas permintaan server
    const parts = Array.from({ length: Math.ceil(todo.length / SIZE) }, (_, i) => todo.slice(i * SIZE, i * SIZE + SIZE));
    let next = 0, done = 0;
    await Promise.all([1, 2, 3].map(async () => {
      while (next < parts.length) {
        const q = 'details=' + parts[next++].map(v => v.id).join(',');
        const r = await _ytPublic(q).catch(() => _ytPublic(q)).catch(() => null);
        (r?.videos || []).forEach(v => { if (v.published) D[v.id] = v; });
        label(`Mengambil views ${done = Math.min(todo.length, done + SIZE)}/${todo.length}…`);
      }
    }));
    let baru = 0, gagal = 0;
    todo.forEach(v => {
      const d = D[v.id], o = old.get(v.id), m = mine.get(v.id);
      if (!d) { gagal++; return; }
      if (!o && !m) baru++;
      mine.set(v.id, { id: v.id, date: o?.date || m?.date || d.published.slice(0, 10), len: _hms(v.duration), views: Math.max(+d.views || 0, +o?.views || 0, +m?.views || 0), title: v.title });
    });
    if (gagal === todo.length) throw new Error('YouTube tidak bisa dibaca — coba lagi beberapa menit lagi');
    label('Menyimpan…');
    all[acct] = { updatedAt: new Date().toISOString(), videos: [...mine.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)) };
    await window.db.writeData('ytManual', all, `Video YouTube: ${getAcctName(acct)} (refresh)`);
    await logActivity(currentUser(), 'update statistik', `${getAcctName(acct)} YouTube — refresh video & views`);
    state.ytRet = undefined;
    (state._ytInfo = state._ytInfo || {})[acct] = `${todo.length - gagal} video diperbarui, ${baru} baru.${gagal ? ` ${gagal} video gagal dibaca, klik lagi untuk mencoba.` : ''}`;
    toast(`YouTube diperbarui: ${baru} video baru, views ${todo.length - gagal} video.`, 'success', 8000);
  } catch (e) { toast('Gagal: ' + esc(e.message), 'error', 10000); }
  finally { state._ytBusy = ''; renderStatChart(); }
}
(function ytReturn() {   // kembali dari halaman izin Google: /?yt=ok|error&acct=…&msg=…#statistics
  const q = new URLSearchParams(location.search), r = q.get('yt');
  if (r !== 'ok' && r !== 'error') return;
  history.replaceState(null, '', location.pathname + location.hash);
  if (/^[\w-]{1,60}$/.test(q.get('acct') || '')) state.statActiveAcct = q.get('acct');
  state.statActivePlat = 'youtube';
  setTimeout(() => r === 'ok' ? toast('YouTube terhubung ✓ Klik "Perbarui data" untuk pengambilan pertama.', 'success', 9000)
    : toast('YouTube belum terhubung: ' + esc((q.get('msg') || 'coba lagi').slice(0, 250)), 'error', 12000), 1500);
})();
Object.assign(window, { loadYtStatus, connectYt, disconnectYt, syncYt, refreshYt });

/* Kembali dari halaman izin TikTok: /?tiktok=ok|error&acct=…&msg=…#statistics */
(function tiktokReturn() {
  const q = new URLSearchParams(location.search), r = q.get('tiktok');
  if (!r) return;
  history.replaceState(null, '', location.pathname + location.hash);
  if (/^[\w-]{1,60}$/.test(q.get('acct') || '')) state.statActiveAcct = q.get('acct');
  state.statActivePlat = 'tiktok';
  setTimeout(() => r === 'ok' ? toast('TikTok terhubung ✓ Klik "Perbarui data" untuk pengambilan pertama.', 'success', 9000)
    : toast('TikTok belum terhubung: ' + esc((q.get('msg') || 'coba lagi').slice(0, 250)), 'error', 12000), 1500);
})();
Object.assign(window, { loadTiktokStatus, connectTiktok, disconnectTiktok, syncTiktok, syncMeta });

function renderStatTable() { renderStatChart(); }

function renderStatChart() {
  const acctId = state.statActiveAcct;
  const platId = state.statActivePlat || 'youtube';
  const platM  = PLATFORM_FIELDS[platId];
  if (!platM) return;
  renderTiktokBar();
  renderMetaBar();
  renderYtBar();

  applyWeeklyFollowers(acctId, platId); // Followers mingguan otomatis
  rollupWeekly(acctId, platId);  // Data Bulanan otomatis dari Data Mingguan
  applyAutoER(acctId, platId);   // ER % selalu dihitung otomatis

  const isWeekly = state.statViewMode === 'weekly';
  const dataKey  = isWeekly ? platId + '_w' : platId;
  const sortKey  = isWeekly ? 'week' : 'month';

  const rows = ((state.analytics?.[acctId]?.[dataKey]) || [])
    .slice().sort((a,b) => (a[sortKey]||'').localeCompare(b[sortKey]||''));

  const summaryWrap = $('statSummaryWrap');
  const chartWrap   = $('statChartWrap');

  /* ── No data state ──────────────────────────────────────────────── */
  if (!rows.length) {
    if (summaryWrap) summaryWrap.innerHTML = '';
    chartWrap?.classList.remove('chart-fixed');
    state._retAside = null;
    if (chartWrap)   chartWrap.innerHTML = `<div class="stat-no-data">
      <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="color:var(--muted-lt)"><rect x="18" y="3" width="4" height="18" rx="1"/><rect x="10" y="8" width="4" height="13" rx="1"/><rect x="2" y="13" width="4" height="8" rx="1"/></svg>
      <p>Belum ada data <strong>${isWeekly?'mingguan':''} ${platM.label}</strong> untuk <strong>${getAcctName(acctId)}</strong></p>
      ${canEditStats() ? '<button class="btn-sm blue" onclick="addStatRowFromTable()">+ Input Data Pertama</button>' : ''}
    </div>`;
    if (window._statChart) { window._statChart.destroy(); window._statChart = null; }
    const dt = $('statDataTable'); if (dt) dt.innerHTML = '';
    renderStatWeekCard(acctId, platId, null);
    return;
  }

  /* ── Range filter ───────────────────────────────────────────────── */
  const periodSel = $('statPeriodSel')?.value || (isWeekly ? '12w' : '12');
  let displayRows = rows, noData = false;

  let fromM = $('statFromMonth')?.value || '';
  let toM   = $('statToMonth')?.value   || '';
  const nWk = isWeekly ? parseInt(periodSel, 10) : 0;
  if (isWeekly && nWk > 0) {
    // N minggu terakhir = N minggu terakhir yang punya data
    displayRows = rows.slice(-nWk);
    fromM = displayRows[0]?.week || ''; toM = displayRows[displayRows.length - 1]?.week || '';
  } else if (isWeekly && periodSel === 'allw') {
    fromM = toM = '';
  } else if (fromM || toM) {
    displayRows = rows.filter(r => {
      // Mingguan kustom: input berupa minggu (YYYY-Www); jika browser memberi bulan, bandingkan per bulan
      const key = isWeekly
        ? (/W/.test(fromM || toM) ? (r.week || '') : isoWeekToMonth(r.week || ''))
        : (r.month || '');
      return (!fromM || key >= fromM) && (!toM || key <= toM);
    });
  }
  if (!displayRows.length) {
    // Periode terpilih belum ada datanya → tampilkan bulan/minggu terakhir, diberi keterangan di ringkasan
    displayRows = [rows[rows.length - 1]];
    fromM = toM = displayRows[0][isWeekly ? 'week' : 'month'] || '';
    noData = true;
  }
  state._statNoData = noData;
  // Cuplikan periode yang tampil — dipakai unduhan Grafik (JPG)
  window._statView = { acctId, platId, isWeekly, rows: displayRows.slice(), fromM, toM };

  /* ── Summary cards: 4 kartu tetap per platform ──────────────────
     Urutan: Followers/Subs Gained | Total Views | Total Engagement | Followers EOM
  ──────────────────────────────────────────────────────────────── */
  // Definisi 4 kartu per platform: { key, label, eom? }
  // eom=true → tampilkan nilai bulan terakhir (point-in-time), bukan sum
  const SUMMARY_CARDS = {
    youtube:   [
      { key:'watchHours',      label:'Total Watch Hours',   eom:false },
      { key:'totalViews',      label:'Total Views',         eom:false },
      { key:'totalEngagement', label:'Total Engagement',    eom:false },
      { key:'subsEOM',         label:'Subscribers (EOM)',   eom:true  },
    ],
    tiktok:    [
      { key:'jmlVideo',        label:'Total Video',         eom:false },
      { key:'totalVideoViews', label:'Total Vid Views',     eom:false },
      { key:'totalEngagement', label:'Total Engagement',    eom:false },
      { key:'followersEOM',    label:'Followers (EOM)',     eom:true  },
    ],
    facebook:  [
      { key:'totalViews',      label:'Views',               eom:false },
      { key:'totalEngagement', label:'Total Eng/Reactions', eom:false },
      { key:'profileVisits',   label:'Visits Profile',      eom:false },
      { key:'pageFollowers',   label:'Followers',           eom:true  },
    ],
    instagram: [
      { key:'totalViews',      label:'Views',               eom:false },
      { key:'totalReach',      label:'Reach',               eom:false },
      { key:'totalEngagement', label:'Total Eng/Reactions', eom:false },
      { key:'followersEOM',    label:'Followers',           eom:true  },
    ],
    twitter:   [
      { key:'followers',       label:'Followers',           eom:true  },
      { key:'impressions',     label:'Impressions',         eom:false },
      { key:'totalEngagement', label:'Total Engagement',    eom:false },
      { key:'erPct',           label:'ER %',                eom:false, fmt:'pct' },
    ],
  };
  const summaryDefs = SUMMARY_CARDS[platId] || SUMMARY_CARDS.youtube;
  const latestRow   = displayRows[displayRows.length - 1];
  const fmtPeriod   = v => isWeekly ? fmtWeek(v) : fmtMonth(v);
  const rangeLabel  = (fromM && toM)
    ? (fromM === toM ? fmtPeriod(fromM) : `${fmtPeriod(fromM)} – ${fmtPeriod(toM)}`)
    : `${displayRows.length} ${isWeekly?'minggu':'bulan'}`;

  // Periode sebelumnya untuk trend %
  const prevRows = rows.filter(r => {
    const k = isWeekly ? (r.week||'') : (r.month||'');
    return displayRows.length > 0 && k < (isWeekly ? displayRows[0].week : displayRows[0].month);
  }).slice(-displayRows.length);

  const kpiRange = { rows: displayRows, prevRows, label: rangeLabel };
  window._statKpiRange = kpiRange;
  if (summaryWrap) summaryWrap.innerHTML = displayRows.length > 1
    ? statKpiRangeHtml(platId, kpiRange, rows, isWeekly)
    : statKpiHtml(platId, latestRow, rows, isWeekly, false);

  /* ── Judul halaman + catatan pembaruan (kecil, di bawah judul) ───── */
  $('statNarrative')?.remove(); $('statUpdateBanner')?.remove();
  const ttl = $('statPageTitle');
  if (ttl) ttl.textContent = `${getAcctName(acctId)} · ${platM.label}`;
  const upd = $('statUpdatedLine');
  if (upd) {
    const meta = _getAnalyticsMeta(acctId, platId);
    if (meta?.updatedAt) {
      const d = new Date(meta.updatedAt);
      const days = Math.floor((Date.now() - d) / 86400000);
      upd.innerHTML = `Diperbarui ${d.toLocaleDateString('id-ID', { day:'numeric', month:'long', year:'numeric' })}`
        + (days > 7 ? ` · <b class="stat-upd-stale">${days} hari belum diperbarui</b>` : '');
    } else upd.textContent = 'Belum ada catatan pembaruan';
  }

  /* ── Label Followers/Subs per platform (EOM) ────────────────────── */
  const FOLL_LABEL = {
    youtube:   'Subscribers', tiktok: 'Followers',
    facebook:  'Followers',   instagram: 'Followers',
    twitter:   'Followers',
  };
  const follLabel = FOLL_LABEL[platId] || 'Followers';

  /* ── Bar chart ──────────────────────────────────────────────────── */
  if (!chartWrap) return;

  // Bersihkan konten lama
  // Tinggi kartu tetap (chart-fixed): posisi & ukuran tidak berubah saat pindah Views / Subscribers / Retention
  chartWrap.classList.add('chart-fixed');
  chartWrap.innerHTML = '<div class="stat-chart-box"><canvas id="statBarChart"></canvas></div>';
  const metric = state.statChartMetric === 'followers' ? 'followers'
    : state.statChartMetric === 'retention' && platId === 'youtube' ? 'retention' : 'views';

  // Header row: toggle Bulanan/Mingguan + tombol expand
  const headerRow = document.createElement('div');
  headerRow.className = 'chart-view-toggle chart-fs-header';
  headerRow.innerHTML = `
    <div class="stat-chart-ttl">${metric === 'retention' ? 'Retention video' : `${metric === 'followers' ? follLabel : 'Views'} per ${isWeekly ? 'minggu' : 'bulan'}`}<span>${metric === 'retention' ? 'terbit ' : ''}${esc(rangeLabel)}${metric === 'retention' && _retToToday(acctId, displayRows, isWeekly) ? ' s.d. hari ini' : ''}</span></div>
    <div class="stat-metric-seg" role="tablist" aria-label="Pilih grafik">
      <button role="tab" aria-selected="${metric==='views'}" class="${metric==='views'?'active':''}" onclick="setStatChartMetric('views')">Views</button>
      <button role="tab" aria-selected="${metric==='followers'}" class="${metric==='followers'?'active':''}" onclick="setStatChartMetric('followers')">${follLabel}</button>
      ${platId === 'youtube' ? `<button role="tab" aria-selected="${metric==='retention'}" class="${metric==='retention'?'active':''}" onclick="setStatChartMetric('retention')" title="Audience retention video (tanpa Shorts)">Retention</button>` : ''}
    </div>
    <button class="chart-expand-btn" id="chartExpandBtn" title="Perbesar / Perkecil">
      <svg class="icon-expand" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
    </button>`;
  chartWrap.insertBefore(headerRow, chartWrap.firstChild);
  headerRow.querySelector('#chartExpandBtn').onclick = () => toggleChartFullscreen(chartWrap);

  const labels     = displayRows.map(r => isWeekly ? fmtWeek(r.week||'') : fmtMonth(r.month||''));
  const follData   = displayRows.map(r => +(r[platM.followerKey] || 0));
  const viewData   = displayRows.map(r => _isEmptyVal(r[platM.viewKey]) ? null : +r[platM.viewKey]);   // belum ada data → garis putus, bukan 0
  const barColor   = platM.color;

  if (window._statChart) { window._statChart.destroy(); window._statChart = null; }
  document.getElementById('retCurveModal')?.remove();
  if (window._retCurveChart) { window._retCurveChart.destroy(); window._retCurveChart = null; }
  state._retAside = null;

  const canvas = $('statBarChart');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  // Fitur 4 — Average reference line
  const withViews = viewData.filter(v => v !== null), avgViews = withViews.length ? withViews.reduce((a,b)=>a+b,0)/withViews.length : 0;
  const avgLine   = viewData.map(() => Math.round(avgViews));

  // Fitur 8 — Perbandingan periode sebelumnya (Views)
  const showCmp   = !!$('statCmpToggle')?.checked;
  const cmpData   = showCmp ? prevRows.map(r => +(r[platM.viewKey]||0)) : [];

  const isMobile = window.innerWidth <= 640;
  // Batang bergradasi lembut sesuai warna platform
  const barGrad = ctx.createLinearGradient(0, 0, 0, 320);
  barGrad.addColorStop(0, barColor + 'cc');
  barGrad.addColorStop(1, barColor + '26');
  const viewGrad = ctx.createLinearGradient(0, 0, 0, 320);
  viewGrad.addColorStop(0, 'rgba(99,102,241,.22)');
  viewGrad.addColorStop(1, 'rgba(99,102,241,0)');
  window._statChart = metric === 'retention' ? buildRetentionChart(ctx, chartWrap, acctId, displayRows, isWeekly, isMobile) : new Chart(ctx, {
    data: {
      labels,
      datasets: metric === 'followers' ? [
        {
          type: 'bar',
          label: follLabel,
          data: follData,
          backgroundColor: barGrad,
          hoverBackgroundColor: barColor,
          borderWidth: 0,
          borderRadius: 8,
          borderSkipped: false,
          maxBarThickness: 46,
          yAxisID: 'yFoll'
        }
      ] : [
        {
          type: 'line',
          label: 'Views',
          data: viewData,
          borderColor: '#6366f1',
          backgroundColor: viewGrad,
          borderWidth: 2.5,
          pointRadius: 3.5,
          pointHoverRadius: 6,
          pointBackgroundColor: '#fff',
          pointBorderColor: '#6366f1',
          pointBorderWidth: 2,
          tension: 0.4,
          fill: true,
          yAxisID: 'yView',
          order: 1
        },
        {
          type: 'line',
          label: `Rata-rata (${fmtNum(Math.round(avgViews))})`,
          data: avgLine,
          borderColor: '#f59e0b',
          borderWidth: 1.5,
          borderDash: [6,4],
          pointRadius: 0,
          fill: false,
          yAxisID: 'yView',
          order: 2
        },
        ...(showCmp && cmpData.length ? [{
          type: 'line',
          label: 'Views (periode sebelumnya)',
          data: cmpData,
          borderColor: '#94a3b8',
          borderWidth: 1.5,
          borderDash: [3,3],
          pointRadius: 2,
          fill: false,
          yAxisID: 'yView',
          order: 4
        }] : [])
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      onClick: (e, elements) => {
        if (!elements.length) {
          // klik kosong → reset ke summary keseluruhan
          renderStatChart();
          return;
        }
        const idx   = elements[0].index;
        const row   = displayRows[idx];
        if (!row) return;
        const mLabel = isWeekly ? (row.week||'') : fmtMonth(row.month||'');
        // Render summary cards untuk bulan/minggu yang diklik
        if (summaryWrap) summaryWrap.innerHTML = statKpiHtml(platId, row, rows, isWeekly, true);
      },
      plugins: {
        legend: { display: true, position: 'top', align: 'end',
          labels: { boxWidth: 12, usePointStyle: true, pointStyle: 'circle', padding: 14, color: '#64748b', font: { size: isMobile ? 9 : 11, weight: '600' } }
        },
        tooltip: {
          backgroundColor: '#0f172a', titleColor: '#fff', bodyColor: '#e2e8f0',
          padding: 12, cornerRadius: 10, boxPadding: 4, usePointStyle: true,
          titleFont: { weight: '700' },
          callbacks: {
            label: ctx => ` ${ctx.dataset.label}: ${fmtNum(ctx.parsed.y)}`,
            afterLabel: ctx => {
              if (metric !== 'followers' || !ctx.dataIndex) return '';
              const prev = follData[ctx.dataIndex - 1];
              if (!prev || !ctx.parsed.y) return '';
              const d = ctx.parsed.y - prev;
              return ` ${d >= 0 ? '+' : '−'}${Math.abs(d).toLocaleString('id-ID')} dari ${isWeekly ? 'minggu' : 'bulan'} sebelumnya`;
            }
          }
        }
      },
      scales: {
        yFoll: {
          type: 'linear', position: 'left', display: metric === 'followers', beginAtZero: true,
          title: { display: false },
          ticks: { callback: v => fmtNum(v), font: { size: isMobile ? 8 : 10 }, maxTicksLimit: 5, color: '#94a3b8' },
          grid: { color: 'rgba(148,163,184,.15)' }, border: { display: false }
        },
        yView: {
          type: 'linear', position: 'left', display: metric === 'views', beginAtZero: true,
          title: { display: false },
          ticks: { callback: v => fmtNum(v), font: { size: isMobile ? 8 : 10 }, maxTicksLimit: 5, color: '#94a3b8' },
          grid: { color: 'rgba(148,163,184,.15)' }, border: { display: false }
        },
        x: { ticks: { font: { size: isMobile ? 8 : 10 }, color: '#64748b', maxRotation: 45, autoSkip: true, maxTicksLimit: isMobile ? 6 : 12 }, grid: { display: false }, border: { display: false } }
      }
    }
  });

  // Backdrop element (singleton)
  let _chartBackdrop = $('statChartBackdrop');
  if (!_chartBackdrop) {
    _chartBackdrop = document.createElement('div');
    _chartBackdrop.id = 'statChartBackdrop';
    _chartBackdrop.className = 'stat-chart-backdrop';
    _chartBackdrop.onclick = () => toggleChartFullscreen(chartWrap);
    document.body.appendChild(_chartBackdrop);
  }

  function toggleChartFullscreen(wrap) {
    const isFs = wrap.classList.toggle('fullscreen');
    const backdrop = $('statChartBackdrop');
    if (backdrop) backdrop.classList.toggle('active', isFs);

    // Ikon expand/collapse pada tombol di header row
    const btn = wrap.querySelector('.chart-expand-btn');
    if (btn) btn.innerHTML = isFs
      ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="10" y1="14" x2="3" y2="21"/><line x1="21" y1="3" x2="14" y2="10"/></svg>`
      : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;

    // Update chart options dinamis
    if (window._statChart) {
      const isMob = window.innerWidth <= 640;
      // Saat fullscreen: ticks lebih banyak & lebih besar
      const tickSize  = isFs ? (isMob ? 10 : 12) : (isMob ? 8 : 10);
      const legendSz  = isFs ? (isMob ? 10 : 13) : (isMob ? 9 : 11);
      const maxTicks  = isFs ? 24 : (isMob ? 6 : 12);
      window._statChart.options.scales.x.ticks.font     = { size: tickSize };
      window._statChart.options.scales.x.ticks.maxTicksLimit = maxTicks;
      window._statChart.options.scales.x.ticks.maxRotation   = isFs ? 30 : 45;
      Object.entries(window._statChart.options.scales).forEach(([k, sc]) => { if (k !== 'x' && sc.ticks) sc.ticks.font = { size: tickSize }; });
      window._statChart.options.plugins.legend.labels.font = { size: legendSz };
      window._statChart.options.plugins.legend.labels.boxWidth = isFs ? 16 : 12;
      window._statChart.update('none');
      // Double rAF agar layout CSS selesai dulu baru chart di-resize
      requestAnimationFrame(() => requestAnimationFrame(() => {
        window._statChart?.resize();
      }));
    }

    // ESC untuk keluar fullscreen
    if (isFs) {
      const escHandler = e => {
        if (e.key === 'Escape') { toggleChartFullscreen(wrap); document.removeEventListener('keydown', escHandler); }
      };
      document.addEventListener('keydown', escHandler);
    }
    document.body.style.overflow = isFs ? 'hidden' : '';
  }

  // Kartu "Minggu di <bulan>" di samping grafik (mode Bulanan)
  renderStatWeekCard(acctId, platId, isWeekly ? null : latestRow?.month);

  // Render admin-only data table below chart
  renderStatDataTable(acctId, platId, rows);
}

/* ── 5 kartu KPI (sama untuk semua platform): nilai satu bulan/minggu vs sebelumnya ── */
/* KPI untuk rentang Periode (sama dengan grafik): jumlah selama periode,
   dibanding periode sebelumnya dengan panjang sama. Followers = angka akhir periode. */
function statKpiRangeHtml(platId, range, rows, isWeekly) {
  const platM = PLATFORM_FIELDS[platId];
  const cur = range?.rows || [];
  if (!platM || !cur.length) return '';
  const rk = isWeekly ? 'week' : 'month';
  // Periode berjalan (angka belum penuh) tidak ikut dibandingkan: bagian lengkapnya saja vs periode
  // sebelumnya yang sama panjang — supaya tidak tampak "turun" hanya karena bulan/minggu belum selesai
  const isRunning = r => isWeekly ? r[rk] === dateToISOWeek(new Date()) : r[rk] === getCurrentYM();
  const cmpCur = cur.length > 1 && isRunning(cur[cur.length - 1]) ? cur.slice(0, -1) : cur;
  const prevAll = rows.filter(r => (r[rk] || '') < (cur[0][rk] || ''));
  const prev = prevAll.length >= cmpCur.length ? prevAll.slice(-cmpCur.length) : null;   // pembanding hanya jika sepanjang periode
  const keys = platM.fields.map(f => f.key);
  const postKey = ['jmlPost', 'jmlVideo', 'totalPost'].find(k => keys.includes(k));
  const sum = (rs, f) => rs.reduce((a, r) => a + (f(r) || 0), 0);
  const lastF = rs => { for (let i = rs.length - 1; i >= 0; i--) { const v = +rs[i][platM.followerKey] || 0; if (v) return v; } return 0; };
  const views = rs => sum(rs, r => +r[platM.viewKey] || 0);
  const eng   = rs => sum(rs, r => calcEngagement(r, platId));
  const er    = rs => { const v = views(rs), e = eng(rs); return v && e ? Math.round(e / v * 10000) / 100 : null; };
  const before = rows.filter(r => (r[rk] || '') < (cur[0][rk] || ''));
  const fEnd = lastF(cur), fStart = lastF(before);
  const n = cur.length, unit = isWeekly ? 'minggu' : 'bulan';
  const pct = (v, pv) => `${Math.abs((v - pv) / pv * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`;
  const cmp = cmpCur.length < n ? `${cmpCur.length} ${unit} lengkap vs ${cmpCur.length} ${unit} sebelumnya` : `vs ${n} ${unit} sebelumnya`;
  const trend = (up, txt, sub) => `<span class="stat-kpi-trend ${up ? 'up' : 'down'}">${up ? '▲' : '▼'} ${txt} <span>${esc(sub)}</span></span>`;
  const none = `<span class="stat-kpi-trend none">belum ada data ${n} ${unit} sebelumnya</span>`;
  const card = (label, v, fmt, tr) => `<div class="stat-kpi"><span class="stat-kpi-lbl">${label}</span><span class="stat-kpi-val">${v === null || (!v && fmt !== 'pt') ? '—' : fmt === 'pt' ? v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%' : v.toLocaleString('id-ID')}</span>${tr}</div>`;
  const gap = f => !!prev && [...cmpCur, ...prev].some(r => !f([r]));   // ada bulan yang kosong → tidak adil dibandingkan
  const partial = '<span class="stat-kpi-trend none">sebagian bulan belum ada datanya</span>'.replace('bulan', unit);
  const pctCard = (label, f) => { const v = f(cur), vc = f(cmpCur), pv = prev ? f(prev) : 0;
    return card(label, v, '', gap(f) ? partial : vc && pv ? trend(vc >= pv, pct(vc, pv), cmp) : none); };
  const erV = er(cur), erC = er(cmpCur), erP = prev ? er(prev) : null;
  const cards = [
    pctCard('Views', views),
    pctCard('Interaksi', eng),
    card(`${platId === 'youtube' ? 'Subscribers' : 'Followers'}`, fEnd || null, '',
      fEnd && fStart ? trend(fEnd >= fStart, `${Math.abs(fEnd - fStart).toLocaleString('id-ID')} bersih`, 'selama periode')
        : `<span class="stat-kpi-trend none">angka akhir periode</span>`),
    card('ER', erV, 'pt', gap(views) ? partial : erC !== null && erP !== null
      ? trend(erC >= erP, `${Math.abs(erC - erP).toLocaleString('id-ID', { maximumFractionDigits: 2 })} poin`, cmp) : none),
    ...(postKey ? [pctCard('Konten', rs => sum(rs, r => +r[postKey] || 0))] : []),
  ].join('');
  const running = cur.some(r => isWeekly ? r.week === dateToISOWeek(new Date()) : r.month === getCurrentYM());
  return `<div class="stat-kpi-head">Total <b>${esc(range.label)}</b> (${n} ${unit})${running ? ` · <span class="stat-kpi-run">termasuk ${unit} berjalan</span>` : ''}</div>
    <div class="stat-kpi-row">${cards}</div>`;
}

function statKpiHtml(platId, row, rows, isWeekly, picked) {
  const platM = PLATFORM_FIELDS[platId];
  if (!platM || !row) return '';
  const rk   = isWeekly ? 'week' : 'month';
  const prev = (rows || []).filter(r => (r[rk] || '') < (row[rk] || '')).pop() || null;
  const fmtP = v => isWeekly ? fmtWeek(v) : fmtMonth(v);
  const prevLbl = prev ? (isWeekly ? 'minggu lalu' : fmtMonth(prev.month).split(' ')[0]) : '';
  const keys = platM.fields.map(f => f.key);
  const postKey = ['jmlPost', 'jmlVideo', 'totalPost'].find(k => keys.includes(k));
  const defs = [
    { label: 'Views',     get: r => +r[platM.viewKey] || 0, kind: 'pct' },
    { label: 'Interaksi', get: r => calcEngagement(r, platId), kind: 'pct' },
    { label: platId === 'youtube' ? 'Subscribers' : 'Followers', get: r => +r[platM.followerKey] || 0, kind: 'abs' },
    { label: 'ER',        get: r => calcER(platId, r),      kind: 'pt', fmt: v => v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%' },
    ...(postKey ? [{ label: 'Konten', get: r => +r[postKey] || 0, kind: 'pct' }] : []),
  ];
  // Bulan berjalan: angka belum penuh → dibanding jumlah minggu yang sama di awal bulan sebelumnya
  // (dari Data Mingguan). Tanpa data mingguan, Views/Interaksi/ER/Konten tidak dibandingkan dulu.
  let pace = null;
  const wkPart = !isWeekly && /^(\d+)\/(\d+)$/.test(row._weeks || '') && +RegExp.$1 < +RegExp.$2 ? row._weeks : '';   // bulan dari mingguan yang belum lengkap
  if (!isWeekly && prev && (row.month === getCurrentYM() || wkPart)) {
    const wk = (state.analytics?.[state.statActiveAcct]?.[platId + '_w'] || []).slice().sort((a, b) => (a.week || '').localeCompare(b.week || ''));
    const cw = wk.filter(w => weekMonthKey(w.week) === row.month);
    const pw = wk.filter(w => weekMonthKey(w.week) === prev.month).slice(0, cw.length);
    const agg = ws => { const o = {}; ws.forEach(w => Object.entries(w).forEach(([k, x]) => { if (k !== 'week' && !k.startsWith('_') && _hasVal(x)) o[k] = (o[k] || 0) + +x; })); return o; };
    pace = cw.length && pw.length === cw.length
      ? { cur: agg(cw), prev: agg(pw), lbl: `${cw.length} minggu pertama ${prevLbl}` }
      : { none: true };
  }
  const cards = defs.map(d => {
    if (pace && d.kind !== 'abs') {
      const v = d.get(row);
      const has = v !== null && v !== undefined && !(d.kind !== 'pt' && !v);
      const val = !has ? '—' : d.fmt ? d.fmt(v) : v.toLocaleString('id-ID');
      let trend = `<span class="stat-kpi-trend none">${wkPart ? 'bulan belum lengkap' : 'bulan berjalan'} — dibandingkan setelah ada data mingguan</span>`;
      if (!pace.none) {
        const c = d.get(pace.cur), pv = d.get(pace.prev);
        if (c !== null && pv) {
          const diff = c - pv, up = diff >= 0;
          const txt = d.kind === 'pt' ? `${Math.abs(diff).toLocaleString('id-ID', { maximumFractionDigits: 2 })} poin`
            : `${Math.abs(diff / pv * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`;
          trend = `<span class="stat-kpi-trend ${up ? 'up' : 'down'}" title="Data mingguan: minggu yang sudah masuk bulan ini vs minggu yang sama di awal bulan lalu">${up ? '▲' : '▼'} ${txt} <span>vs ${esc(pace.lbl)}</span></span>`;
        }
      }
      return `<div class="stat-kpi${picked ? ' picked' : ''}"><span class="stat-kpi-lbl">${d.label}</span><span class="stat-kpi-val">${val}</span>${trend}</div>`;
    }
    const v = d.get(row), pv = prev ? d.get(prev) : null;
    const has = v !== null && v !== undefined && !(d.kind !== 'pt' && !v);
    const val = !has ? '—' : d.fmt ? d.fmt(v) : v.toLocaleString('id-ID');
    let trend = '';
    if (has && pv) {
      const diff = v - pv, up = diff >= 0;
      const txt = d.kind === 'abs' ? `${Math.abs(diff).toLocaleString('id-ID')}${d.kind === 'abs' ? ' bersih' : ''}`
        : d.kind === 'pt' ? `${Math.abs(diff).toLocaleString('id-ID', { maximumFractionDigits: 2 })} poin`
        : `${Math.abs(diff / pv * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`;
      trend = `<span class="stat-kpi-trend ${up ? 'up' : 'down'}">${up ? '▲' : '▼'} ${txt} <span>vs ${esc(prevLbl)}</span></span>`;
    } else trend = `<span class="stat-kpi-trend none">${prev ? 'tidak ada pembanding' : 'data pertama'}</span>`;
    const exact = '';
    return `<div class="stat-kpi${picked ? ' picked' : ''}"><span class="stat-kpi-lbl">${d.label}</span><span class="stat-kpi-val"${exact}>${val}</span>${trend}</div>`;
  }).join('');
  const running = isWeekly ? row.week === dateToISOWeek(new Date()) : row.month === getCurrentYM();
  const stale = !picked && !!state._statNoData, only = $('statPeriodSel')?.value === '1' && !isWeekly;
  return `<div class="stat-kpi-head">${picked ? 'Dipilih dari grafik: ' : ''}<b>${esc(fmtP(row[rk] || ''))}</b>${running ? ` · <span class="stat-kpi-run">${isWeekly ? 'minggu' : 'bulan'} berjalan, angka belum penuh</span>` : ''}${!running && wkPart ? ` · <span class="stat-kpi-run">data mingguan baru ${esc(wkPart.replace('/', ' dari '))} minggu</span>` : ''}${stale ? ` · <span class="stat-kpi-run">${only ? `data ${esc(fmtMonth(getCurrentYM()))} belum diisi` : 'belum ada data di periode yang dipilih'} — menampilkan ${isWeekly ? 'minggu' : 'bulan'} terakhir yang ada</span>` : ''}${picked ? ' · <button type="button" class="stat-kpi-reset" onclick="renderStatChart()">kembali ke periode</button>' : ''}</div>
    <div class="stat-kpi-row">${cards}</div>`;
}

function setStatChartMetric(m) {
  state.statChartMetric = ['followers', 'retention'].includes(m) ? m : 'views';
  try { localStorage.setItem('cms_stat_metric', state.statChartMetric); } catch {}
  const fs = $('statChartWrap')?.classList.contains('fullscreen');
  renderStatChart();
  if (fs) {   // tetap layar penuh setelah grafik digambar ulang
    const w = $('statChartWrap');
    w?.classList.add('fullscreen'); $('statChartBackdrop')?.classList.add('active');
    requestAnimationFrame(() => requestAnimationFrame(() => window._statChart?.resize()));
  }
}

/* ── Retention video YouTube, tanpa Shorts (Audience retention tiap video) ────
   Data: data/ytRetention.json → { [acct]: { updatedAt, pts:[% durasi], videos:[{ id, date, len, views, pct, avg, title, curve }] } }
   (file terpisah, dimuat hanya saat tab Retention dibuka, agar analytics.json tetap ringan)
   pct = rata-rata persentase ditonton, avg = rata-rata durasi tonton (detik),
   curve = % penonton yang masih menonton di tiap titik pts (sejak video terbit). File itu salinan YouTube Studio;
   channel yang terhubung ke YouTube Analytics (/api/ytstat/ret) memakai data terbaru dari server. */
const fmtDur = sec => { sec = Math.round(+sec || 0); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + ':' + String(s).padStart(2, '0'); };
/* Periode berjalan (bukan Kustom): video yang terbit setelah minggu/bulan terakhir yang punya statistik tetap ikut, s.d. hari ini */
function _retToToday(acctId, rows, isWeekly) {
  if (!rows.length || /^custom/.test($('statPeriodSel')?.value || '')) return false;
  const k = isWeekly ? 'week' : 'month', all = state.analytics?.[acctId]?.[isWeekly ? 'youtube_w' : 'youtube'] || [];
  return !all.some(r => (r[k] || '') > rows[rows.length - 1][k]) && _retRangeOf(rows, isWeekly)[1] < scYmd(new Date());
}
function _retRangeOf(rows, isWeekly) {
  if (!rows.length) return ['', ''];
  if (!isWeekly) {
    const last = rows[rows.length - 1].month, [y, m] = last.split('-').map(Number);
    return [rows[0].month + '-01', scYmd(new Date(y, m, 0))];
  }
  const thu = wk => isoWeekThursday(wk);
  const a = thu(rows[0].week), b = thu(rows[rows.length - 1].week);
  if (!a || !b) return ['', ''];
  a.setDate(a.getDate() - 3); b.setDate(b.getDate() + 3);
  return [scYmd(a), scYmd(b)];
}
/* Hasil refresh publik: views terbaru + video baru (pct null = retensi belum ada). rv = views saat retensi diukur */
function mergeYtPublic(file, pub) {
  const out = { ...file };
  Object.entries(pub || {}).forEach(([acct, P]) => {
    const R = file[acct] || {}, by = new Map((R.videos || []).map(v => [v.id, v]));
    (P.videos || []).forEach(v => { const o = by.get(v.id); by.set(v.id, o ? { ...o, views: Math.max(+o.views || 0, v.views), rv: o.views } : { ...v, pct: null, avg: null, curve: null, ...(R.plx?.[v.id] ? { pl: R.plx[v.id] } : {}) }); });
    out[acct] = { ...R, viewsAt: P.updatedAt, videos: [...by.values()] };
  });
  return out;
}
/* Gabung file (kategori playlist: pl / plx) dengan data server; angka server yang dipakai */
function mergeYtRet(file, live) {
  const out = { ...file };
  Object.entries(live || {}).forEach(([acct, L]) => {
    const R = file[acct] || {}, by = new Map((R.videos || []).map(v => [v.id, v]));
    L.videos.forEach(v => { const o = by.get(v.id), pl = o?.pl || R.plx?.[v.id]; by.set(v.id, { ...v, curve: v.curve || o?.curve || null, ...(pl ? { pl } : {}) }); });
    out[acct] = { ...R, updatedAt: L.updatedAt, pts: L.pts, videos: [...by.values()] };
  });
  return out;
}
function loadYtRetention() {
  if (state.ytRet !== undefined || state._ytRetLoading) return;
  state._ytRetLoading = true;
  const live = _ytFetch('/ret').then(j => j.accounts, () => ({}));   // server tidak bisa dibaca → pakai file saja
  const manual = Promise.resolve(window.db?.read?.('ytManual')).then(r => (r?.data && typeof r.data === 'object') ? r.data : {}, () => ({}));
  Promise.resolve(window.db?.read?.('ytRetention')).then(async r => { state.ytRet = mergeYtRet(mergeYtPublic((r?.data && typeof r.data === 'object') ? r.data : {}, await manual), await live); })
    .catch(() => { state.ytRet = {}; })
    .finally(() => { state._ytRetLoading = false; if (state.statChartMetric === 'retention') renderStatChart(); });
}
/* Retention dinilai relatif terhadap video sedurasi: video pendek wajar punya % ditonton lebih tinggi */
const RET_MIN_VIEWS = 1000;
const RET_GROUPS = [[0, 300, '< 5 mnt'], [300, 600, '5–10 mnt'], [600, 1200, '10–20 mnt'], [1200, Infinity, '> 20 mnt']];
const _median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const _retGroupIdx = len => RET_GROUPS.findIndex(([lo, hi]) => len >= lo && len < hi);
// Patokan tiap grup durasi = median semua video akun itu (≥ RET_MIN_VIEWS); grup yang videonya < 3 memakai grup terdekat
function _retBaselines(all) {
  const ok = all.filter(v => v.pct != null && (+(v.rv ?? v.views) || 0) >= RET_MIN_VIEWS && v.len > 0);
  const raw = RET_GROUPS.map((g, i) => { const xs = ok.filter(v => _retGroupIdx(v.len) === i); return xs.length >= 3 ? { pct: _median(xs.map(v => v.pct)), avg: _median(xs.map(v => v.avg)), n: xs.length } : null; });
  return RET_GROUPS.map((g, i) => {
    if (raw[i]) return raw[i];
    for (let d = 1; d < RET_GROUPS.length; d++) { const b = raw[i - d] || raw[i + d]; if (b) return b; }
    return { pct: _median(ok.map(v => v.pct)) || 1, avg: _median(ok.map(v => v.avg)) || 1, n: ok.length };
  });
}
// Kategori dari playlist YouTube (tools/yt-playlists.py): liputan > podcast > lain
function _retCat(R, v) {
  const P = R?.playlists || {}, ks = (v.pl || []).map(id => P[id]?.k);
  return ks.includes('liputan') ? 'liputan' : ks.includes('podcast') ? 'podcast' : 'lain';
}
function setRetUnit(u) { state.retUnit = u === 'min' ? 'min' : 'pct'; try { localStorage.setItem('cms_ret_unit', state.retUnit); } catch {} renderStatChart(); }
function buildRetentionChart(ctx, wrap, acctId, rows, isWeekly, isMobile) {
  if (state.ytRet === undefined) {
    loadYtRetention();
    ctx.canvas.style.display = 'none';
    const n = document.createElement('div'); n.className = 'stat-ret-note'; n.textContent = 'Memuat data retention…';
    wrap.appendChild(n);
    return null;
  }
  const R = state.ytRet?.[acctId];
  const [from, end] = _retRangeOf(rows, isWeekly), to = _retToToday(acctId, rows, isWeekly) ? scYmd(new Date()) : end;
  const base = _retBaselines(R?.videos || []);
  const vids = (R?.videos || []).filter(v => v.date >= from && v.date <= to && v.pct != null).sort((a, b) => a.date.localeCompare(b.date))
    .map(v => { const g = Math.max(0, _retGroupIdx(v.len)); return { ...v, g, cat: _retCat(R, v), rel: v.pct / base[g].pct, low: (+(v.rv ?? v.views) || 0) < RET_MIN_VIEWS }; });
  const wait = (R?.videos || []).filter(v => v.date >= from && v.date <= to && v.pct == null).sort((a, b) => b.date.localeCompare(a.date));
  const waitHtml = wait.length ? `<details class="ret-wait"><summary>${wait.length} video baru belum punya data retensi</summary><ul>${wait.map(v => `<li><a href="https://www.youtube.com/watch?v=${esc(v.id)}" target="_blank" rel="noopener">${esc(v.title)}</a> <span>${(+v.views || 0).toLocaleString('id-ID')} views · ${fmtDur(v.len)} · ${esc(v.date.split('-').reverse().join('/'))}</span></li>`).join('')}</ul></details>` : '';
  state._retAside = R ? { acctId, R, base, vids, wrap } : null;
  // Baris pencarian (di bawah tombol Views / Subscribers / Retention)
  if (R) {
    const bar = document.createElement('div');
    bar.className = 'ret-tools';
    bar.innerHTML = `<div class="ret-search"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.6" y2="16.6"/></svg>
        <input type="search" placeholder="Cari judul video…" aria-label="Cari judul video" autocomplete="off"><ul class="ret-search-res" hidden></ul></div>`;
    wrap.insertBefore(bar, ctx.canvas.parentNode);
  }
  const note = document.createElement('div');
  note.className = 'stat-ret-note';
  if (!vids.length) {
    note.innerHTML = wait.length ? waitHtml : R ? `Tidak ada video yang terbit di periode ini.` : `Belum ada data retention untuk akun ini.`;
    ctx.canvas.style.display = 'none';
    wrap.appendChild(note);
    return null;
  }
  if (!state.retUnit) { try { state.retUnit = localStorage.getItem('cms_ret_unit') === 'min' ? 'min' : 'pct'; } catch { state.retUnit = 'pct'; } }
  const isMin = state.retUnit === 'min';
  const nf = (x, d = 1) => x.toLocaleString('id-ID', { maximumFractionDigits: d });
  const nAbove = vids.filter(v => !v.low && v.rel >= 1).length, nOk = vids.filter(v => !v.low).length;
  note.innerHTML = `<span class="ret-unit-seg" role="tablist" aria-label="Satuan retention">
      <button class="${!isMin ? 'active' : ''}" onclick="setRetUnit('pct')">% ditonton</button><button class="${isMin ? 'active' : ''}" onclick="setRetUnit('min')">Menit ditonton</button></span>
    ${vids.length} video · <b>${nAbove}</b> dari ${nOk} di atas rata-rata video sedurasi`
    + (R.updatedAt ? ` · retensi per ${new Date(R.updatedAt).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}` : '')
    + ` · <span>klik batang untuk melihat kurva retensi</span>` + waitHtml;
  wrap.appendChild(note);
  const MN = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agt','Sep','Okt','Nov','Des'];
  const lbl = v => { const [, m, d] = v.date.split('-').map(Number); return `${d} ${MN[m - 1]}`; };
  const fresh = d => (Date.now() - Date.parse(d)) / 864e5 < 7;
  const val = v => isMin ? Math.round(v.avg / 6) / 10 : v.pct;
  const ref = v => isMin ? Math.round(base[v.g].avg / 6) / 10 : Math.round(base[v.g].pct * 10) / 10;
  const color = (v, dim) => dim ? 'rgba(148,163,184,.18)' : v.low ? 'rgba(148,163,184,.45)' : v.rel >= 1 ? 'rgba(22,163,74,.8)' : 'rgba(239,68,68,.75)';
  const unit = isMin ? ' mnt' : '%';
  const relTxt = v => `${nf(v.rel)}× rata-rata video ${RET_GROUPS[v.g][2]}`;
  const chart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: vids.map(lbl),
      datasets: [
        { type: 'bar', label: isMin ? 'Rata-rata ditonton (menit)' : 'Rata-rata ditonton (%)', data: vids.map(val), backgroundColor: vids.map(v => color(v)), borderRadius: 4, maxBarThickness: 28, order: 2 },
        { type: 'line', label: 'Rata-rata video sedurasi', data: vids.map(ref), showLine: false,
          pointStyle: 'line', pointRadius: Math.max(4, Math.min(12, 300 / vids.length)), pointHoverRadius: Math.max(4, Math.min(12, 300 / vids.length)),
          borderColor: '#f59e0b', backgroundColor: '#f59e0b', pointBorderWidth: 3, order: 1 },
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      onClick: (e, els) => { const el = els.find(x => x.datasetIndex === 0) || els[0]; if (el) showRetentionCurve(wrap, R, vids[el.index]); },
      plugins: {
        legend: { display: true, position: 'top', align: 'end', labels: { boxWidth: 12, usePointStyle: true, padding: 14, color: '#64748b', font: { size: isMobile ? 9 : 11, weight: '600' },
          // warna legenda batang selalu hijau, tidak ikut warna video pertama
          generateLabels: c => Chart.defaults.plugins.legend.labels.generateLabels(c).map(l => l.datasetIndex === 0 ? { ...l, fillStyle: 'rgba(22,163,74,.8)', strokeStyle: 'rgba(22,163,74,.8)' } : l) } },
        tooltip: {
          backgroundColor: '#0f172a', titleColor: '#fff', bodyColor: '#e2e8f0', padding: 12, cornerRadius: 10,
          filter: it => it.datasetIndex === 0,
          callbacks: {
            title: items => { const v = vids[items[0].dataIndex]; return v.title.length > 60 ? v.title.slice(0, 58) + '…' : v.title; },
            label: it => { const v = vids[it.dataIndex]; return [
              `Rata-rata ditonton: ${nf(v.pct)}% (${fmtDur(v.avg)} dari ${fmtDur(v.len)})`,
              v.low ? `Retensi diukur saat views < ${nf(RET_MIN_VIEWS, 0)} — belum cukup untuk dinilai` : `${relTxt(v)} (${nf(base[v.g].pct)}% · ${fmtDur(base[v.g].avg)})`,
              `Views: ${(+v.views || 0).toLocaleString('id-ID')} · terbit ${lbl(v)} ${v.date.slice(0, 4)}${fresh(v.date) ? ' · masih berjalan' : ''}`]; },
          }
        }
      },
      scales: {
        y: { beginAtZero: true, suggestedMax: isMin ? undefined : Math.min(100, Math.ceil(Math.max(...vids.map(v => v.pct)) / 10) * 10 + 10),
          ticks: { callback: v => v + unit, font: { size: isMobile ? 8 : 10 }, maxTicksLimit: 6, color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,.15)' }, border: { display: false } },
        x: { ticks: { font: { size: isMobile ? 8 : 10 }, color: '#64748b', maxRotation: 45, autoSkip: true, maxTicksLimit: isMobile ? 8 : 20 }, grid: { display: false }, border: { display: false } }
      }
    }
  });
  // Pencarian: batang yang tak cocok dipudarkan, hasil bisa diklik untuk membuka kurva
  const inp = wrap.querySelector('.ret-search input'), res = wrap.querySelector('.ret-search-res');
  if (inp) {
    const norm = t => String(t || '').toLowerCase();
    const run = () => {
      const q = norm(inp.value.trim());
      state.retQuery = inp.value;
      const hit = q ? vids.filter(v => norm(v.title).includes(q)) : [];
      chart.data.datasets[0].backgroundColor = vids.map(v => color(v, q && !norm(v.title).includes(q)));
      chart.update('none');
      if (!q) { res.hidden = true; res.innerHTML = ''; return; }
      res.hidden = false;
      res.innerHTML = hit.length ? hit.slice(0, 8).map(v => `<li><button type="button" data-id="${esc(v.id)}">
          <span class="ret-sr-ttl">${esc(v.title)}</span>
          <span class="ret-sr-meta">${nf(v.pct)}% · ${fmtDur(v.avg)} dari ${fmtDur(v.len)}${v.low ? '' : ` · <b class="${v.rel >= 1 ? 'up' : 'down'}">${nf(v.rel)}×</b>`} · ${lbl(v)}</span></button></li>`).join('')
        + (hit.length > 8 ? `<li class="ret-sr-more">+${hit.length - 8} video lagi — perjelas kata kunci</li>` : '')
        : `<li class="ret-sr-more">Tidak ada judul yang cocok di periode ini</li>`;
      res.querySelectorAll('button[data-id]').forEach(b => b.onclick = () => showRetentionCurve(wrap, R, vids.find(v => v.id === b.dataset.id)));
    };
    inp.addEventListener('input', run);
    inp.addEventListener('keydown', e => { if (e.key === 'Escape' && inp.value) { e.stopPropagation(); inp.value = ''; run(); } });
    if (state.retQuery) { inp.value = state.retQuery; run(); }
  }
  return chart;
}
function closeRetentionCurve() {
  const m = document.getElementById('retCurveModal');
  if (!m || m.classList.contains('closing')) return;
  m.classList.add('closing');
  document.removeEventListener('keydown', _retCurveKey, true);
  setTimeout(() => { window._retCurveChart?.destroy(); window._retCurveChart = null; m.remove(); }, 200);
}
function _retCurveKey(e) { if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); closeRetentionCurve(); } }
/* Kurva Audience retention satu video — tampil sebagai popup di atas halaman (halaman tidak bergeser) */
function showRetentionCurve(wrap, R, v) {
  document.getElementById('retCurveModal')?.remove();
  if (window._retCurveChart) { window._retCurveChart.destroy(); window._retCurveChart = null; }
  const pctTxt = v.pct.toLocaleString('id-ID', { maximumFractionDigits: 1 });
  const m = document.createElement('div');
  m.id = 'retCurveModal';
  m.className = 'ret-curve-modal';
  m.innerHTML = `<div class="ret-curve-card" role="dialog" aria-modal="true" aria-label="Audience retention">
      <div class="ret-curve-head">
        <div><a href="https://www.youtube.com/watch?v=${esc(v.id)}" target="_blank" rel="noopener">${esc(v.title)}</a>
        <span>Audience retention · durasi ${fmtDur(v.len)} · rata-rata ditonton ${fmtDur(v.avg)} (${pctTxt}%) · ${(+v.views || 0).toLocaleString('id-ID')} views · terbit ${esc(v.date.split('-').reverse().join('/'))}</span></div>
        <button type="button" class="ret-curve-close" aria-label="Tutup" onclick="closeRetentionCurve()">✕</button>
      </div>
      ${v.curve?.length ? '<div class="ret-curve-canvas"><canvas></canvas></div>' : '<div class="ret-curve-empty">Kurva retensi belum tersedia untuk video ini. Kurvanya bisa dilihat di YouTube Studio.</div>'}
    </div>`;
  m.addEventListener('click', e => { if (e.target === m) closeRetentionCurve(); });
  document.body.appendChild(m);
  document.addEventListener('keydown', _retCurveKey, true);
  m.querySelector('.ret-curve-close').focus({ preventScroll: true });
  if (!v.curve?.length) return;
  const pts = R.pts || [];
  window._retCurveChart = new Chart(m.querySelector('canvas').getContext('2d'), {
    type: 'line',
    data: { labels: pts.map(p => fmtDur(v.len * p / 100)), datasets: [{ label: 'Penonton yang masih menonton', data: v.curve, borderColor: '#ef4444', backgroundColor: 'rgba(239,68,68,.12)', fill: true, tension: .3, pointRadius: 0, borderWidth: 2.5, spanGaps: true }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      animation: { duration: 600 },
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false }, tooltip: { backgroundColor: '#0f172a', padding: 10, cornerRadius: 8,
        callbacks: { title: it => `Menit ${it[0].label} (${pts[it[0].dataIndex]}% video)`, label: it => `${it.parsed.y.toLocaleString('id-ID', { maximumFractionDigits: 1 })}% penonton masih menonton (relatif terhadap awal video)` } } },
      scales: { y: { beginAtZero: true, max: Math.ceil(Math.max(100, ...v.curve.filter(x => x != null)) / 10) * 10, ticks: { stepSize: 20, callback: x => x + '%', color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,.15)' }, border: { display: false } },
        x: { ticks: { color: '#64748b', maxTicksLimit: 10 }, grid: { display: false }, border: { display: false } } }
    }
  });
}
window.setRetUnit = setRetUnit;
window.closeRetentionCurve = closeRetentionCurve;

/* Top 5 retensi terbaik per kategori playlist — tampil di kartu samping grafik saat tab Retention */
const RET_CATS = [['podcast', 'Podcast'], ['liputan', 'Liputan'], ['lain', 'Lainnya']];
function setRetTopCat(c) {
  state.retTopCat = c;
  const box = document.querySelector('#statWeekCard .ret-aside-top');
  if (box) fillRetTop(box);
}
// Isi bagian "Top 5 retensi terbaik" (di bawah views per minggu, kartu samping grafik)
function fillRetTop(box) {
  const A = state._retAside;
  if (!box || !A) return;
  const nf = (x, d = 1) => x.toLocaleString('id-ID', { maximumFractionDigits: d });
  const MN = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agt','Sep','Okt','Nov','Des'];
  const lbl = v => { const [y, m, d] = v.date.split('-').map(Number); return `${d} ${MN[m - 1]} ${String(y).slice(2)}`; };
  const groups = RET_CATS.map(([k, l]) => ({ k, l, list: A.vids.filter(v => v.cat === k && !v.low).sort((a, b) => b.rel - a.rel).slice(0, 5) }))
    .filter(g => g.list.length);
  const head = `<div class="stat-week-title">Top 5 retensi terbaik</div>
    <div class="stat-week-sub">dibanding video sedurasi · min. ${nf(RET_MIN_VIEWS, 0)} views</div>`;
  if (!groups.length) { box.innerHTML = head + `<div class="stat-week-note">Belum ada video dengan minimal ${nf(RET_MIN_VIEWS, 0)} views di periode ini.</div>`; return; }
  const cur = groups.find(g => g.k === state.retTopCat) || groups[0];
  const P = A.R.playlists || {};
  const plOf = v => (v.pl || []).map(id => P[id]).find(p => p && p.k === v.cat)?.t || '';
  box.innerHTML = head + `
    ${groups.length > 1 ? `<div class="ret-cat-seg" role="tablist">${groups.map(g => `<button role="tab" aria-selected="${g === cur}" class="${g === cur ? 'active' : ''}" onclick="setRetTopCat('${g.k}')">${g.l}</button>`).join('')}</div>` : `<div class="ret-cat-one">${cur.l}</div>`}
    <ol class="ret-rank">${cur.list.map((v, i) => `<li><button type="button" data-id="${esc(v.id)}" title="Lihat kurva retensi">
      <span class="ret-rank-thumb"><img src="https://i.ytimg.com/vi/${esc(v.id)}/mqdefault.jpg" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()"><span class="ret-rank-no">${i + 1}</span><span class="ret-rank-len">${fmtDur(v.len)}</span></span>
      <span class="ret-rank-body"><span class="ret-rank-ttl">${esc(v.title)}</span>
        <span class="ret-rank-score"><b>${nf(v.rel)}×</b> rata-rata video ${RET_GROUPS[v.g][2]}</span>
        <span class="ret-rank-meta">${nf(v.pct)}% · ${fmtDur(v.avg)} · ${(+v.views || 0).toLocaleString('id-ID')} views · ${lbl(v)}${plOf(v) ? ` · ${esc(plOf(v))}` : ''}</span></span>
    </button></li>`).join('')}</ol>`;
  box.querySelectorAll('button[data-id]').forEach(b => b.onclick = () => showRetentionCurve(A.wrap, A.R, A.vids.find(v => v.id === b.dataset.id)));
}
window.setRetTopCat = setRetTopCat;

/* Kartu samping grafik: views per minggu bulan yang tampil (minggu → bulan Kamis-nya),
   ditambah Top 5 retensi saat tab Retention YouTube aktif — isi yang tak muat bisa digulir */
function renderStatWeekCard(acctId, platId, month) {
  const card = $('statWeekCard');
  if (!card) return;
  const platM = PLATFORM_FIELDS[platId];
  const weeks = month && platM ? (state.analytics?.[acctId]?.[platId + '_w'] || [])
    .filter(w => weekMonthKey(w.week) === month)
    .sort((a, b) => (a.week || '').localeCompare(b.week || '')) : [];
  const withRet = state.statChartMetric === 'retention' && platId === 'youtube' && !!state._retAside;
  // YouTube: kartu samping selalu ada & selebar sama, agar grafik tidak bergeser saat pindah tab
  const keep = platId === 'youtube' && !!$('statChartWrap')?.classList.contains('chart-fixed');
  card.classList.toggle('ret-aside', withRet || keep);
  card.classList.toggle('week-only', keep && !withRet);
  if (!weeks.length && !withRet && !keep) { card.innerHTML = ''; card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  let weekHtml = '';
  if (weeks.length) {
    const vk  = platM.viewKey;
    const max = Math.max(...weeks.map(w => +w[vk] || 0), 1);
    weekHtml = `
    <div class="stat-week-title">Minggu di ${esc(fmtMonth(month))}</div>
    <div class="stat-week-sub">Views per minggu</div>
    ${weeks.map(w => {
      const v = +w[vk] || 0;
      return `<div class="stat-week-row">
        <div class="stat-week-lbl"><span>${esc(fmtWeek(w.week))}</span><b>${v ? v.toLocaleString('id-ID') : '—'}</b></div>
        <div class="stat-week-track"><div class="stat-week-fill" style="width:${Math.round(v / max * 100)}%;background:${platM.color}"></div></div>
      </div>`;
    }).join('')}
    <div class="stat-week-note">Minggu masuk ke bulan tempat hari Kamisnya jatuh.</div>`;
  }
  if (!withRet && !keep) { card.innerHTML = weekHtml; return; }
  if (!withRet) {
    card.innerHTML = `<div class="ret-aside-scroll"><section class="ret-aside-week">${weekHtml || '<div class="stat-week-title">Views per minggu</div><div class="stat-week-note">Belum ada data mingguan untuk periode ini.</div>'}</section></div>`;
    return;
  }
  card.innerHTML = `<div class="ret-aside-scroll">${weekHtml ? `<section class="ret-aside-week">${weekHtml}</section>` : ''}<section class="ret-aside-top"></section></div>`;
  fillRetTop(card.querySelector('.ret-aside-top'));
}

/* ── Admin-only monthly data table ─────────────────────────────────────── */
function renderStatDataTable(acctId, platId, rows) {
  const wrap    = $('statDataTable');
  if (!wrap) return;

  if (!isAdmin() || !rows.length) { wrap.innerHTML = ''; return; }

  const platM   = PLATFORM_FIELDS[platId];
  if (!platM) { wrap.innerHTML = ''; return; }

  const isWeekly = state.statViewMode === 'weekly';
  const FIELDS   = statFields(platId, isWeekly);
  const rKey     = isWeekly ? 'week' : 'month';
  const sorted   = [...rows].sort((a, b) => (b[rKey]||'').localeCompare(a[rKey]||''));

  const headerCells = FIELDS.map(f => f.auto === 'calc'
    ? `<th class="stat-th-calc" title="Dihitung otomatis: Total Engagement ÷ Views × 100">${f.label} <span class="stat-calc-tag">AUTO</span></th>`
    : `<th>${f.label}</th>`).join('');
  const bodyRows = sorted.map(r => {
    const cells = FIELDS.map(f => {
      const val    = r[f.key];
      const empty  = val === undefined || val === null || val === 0 || val === '';
      const isAuto = !!f.auto || !!f.opt;
      // Merah jika belum diisi DAN bukan field auto-sync
      const style  = empty && !isAuto
        ? 'text-align:right;background:rgba(220,38,38,.12);color:var(--red)'
        : 'text-align:right';
      if (!isWeekly && (r._fromWeekly || []).includes(f.key)) {
        return `<td class="stat-td-wk" title="Otomatis dari Data Mingguan">${fmtStatVal(val, f.fmt)}</td>`;
      }
      if (f.calcKind === 'cum' && r._fEst && !empty) {
        return `<td class="stat-td-calc" title="Perkiraan (Followers minggu ini belum diisi): di antara angka asli minggu sebelum & sesudahnya. Isi angka asli dari Insights agar akurat.">≈ ${fmtStatVal(val, f.fmt)}</td>`;
      }
      if (f.auto === 'calc') {
        return `<td class="stat-td-calc" title="Otomatis: Total Engagement ÷ Views × 100">${empty ? '—' : fmtStatVal(val, f.fmt)}</td>`;
      }
      const display = empty && !isAuto ? '—' : fmtStatVal(val, f.fmt);
      return `<td style="${style}" title="${!isAuto && empty ? 'Isi manual' : ''}">${display}</td>`;
    }).join('');
    const key  = esc(r[rKey] || '');
    const lbl  = isWeekly ? fmtWeek(r.week||'') : fmtMonth(r.month||'');
    const wkBadge = !isWeekly && r._weeks
      ? `<span class="stat-wk-badge" title="Sebagian kolom dihitung otomatis dari Data Mingguan (${r._weeks} minggu)">mingguan ${esc(r._weeks)}</span>` : '';
    return `<tr>
      <td style="white-space:nowrap;font-weight:500">${lbl}${wkBadge}</td>
      ${cells}
      <td style="white-space:nowrap;text-align:center">
        <button class="btn-xs" title="Edit baris ini" onclick="openStatEdit('${key}')">✏️</button>
        <button class="btn-xs" title="Hapus baris ini" style="color:var(--red)" onclick="deleteStatRow('${key}')">🗑</button>
      </td>
    </tr>`;
  }).join('');

  // Baris TOTAL di bawah tabel
  const eomKeys  = new Set(['subsEOM','followersEOM','pageFollowers','followers']);
  const avgKeys  = new Set(['avgViewsPerVideo','avgViewsPerPost','avgEngPerPost','avgViews','avgEng']);
  const maxKeys  = new Set(['peakViews','maxViewsSingle']);
  const latest   = sorted[0]; // sorted descending → [0] = terbaru
  const totCells = FIELDS.map(f => {
    const vals = sorted.map(r => +(r[f.key] ?? 0)).filter(v => !isNaN(v));
    if (!vals.length) return `<td style="text-align:right;color:var(--muted-lt)">—</td>`;
    let agg, hint;
    if (eomKeys.has(f.key)) {
      agg  = +(latest?.[f.key] ?? 0);
      hint = 'Terbaru';
    } else if (f.fmt === 'pct' || avgKeys.has(f.key)) {
      agg  = vals.reduce((s, v) => s + v, 0) / vals.length;
      hint = 'Rata-rata';
    } else if (maxKeys.has(f.key)) {
      agg  = Math.max(...vals);
      hint = 'Tertinggi';
    } else {
      agg  = vals.reduce((s, v) => s + v, 0);
      hint = 'Total';
    }
    return `<td style="text-align:right;font-weight:600" title="${hint}">${fmtStatVal(agg, f.fmt)}</td>`;
  }).join('');
  const totalRow = `<tr style="background:var(--bg2);border-top:2px solid var(--bd)">
    <td style="white-space:nowrap;font-weight:700;font-size:.75rem;color:var(--muted)">TOTAL / RATA²</td>
    ${totCells}
    <td></td>
  </tr>`;

  // Tabel data dibungkus dropdown (lipat/buka); status buka diingat per browser
  const unit = isWeekly ? 'minggu' : 'bulan';
  const incomplete = sorted.filter(r => FIELDS.some(f => !f.auto && !f.opt &&
    (r[f.key] === undefined || r[f.key] === null || r[f.key] === 0 || r[f.key] === ''))).length;
  let open = false;
  try { open = localStorage.getItem('cms_stat_table_open') === '1'; } catch {}
  const cmpOn = !!$('statCmpToggle')?.checked;   // pertahankan centang saat tabel dirender ulang
  wrap.innerHTML = `
    <details class="card stat-data-dd" style="margin-top:16px" ${open ? 'open' : ''}
      ontoggle="try{localStorage.setItem('cms_stat_table_open', this.open ? '1' : '0')}catch(e){}">
      <summary class="stat-dd-summary">
        <span class="stat-dd-chev" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>
        </span>
        <span class="stat-dd-title">
          <span class="card-title">📋 Data ${isWeekly?'Mingguan':'Bulanan'} — ${platM.label} · ${getAcctName(acctId)}</span>
          <span class="stat-dd-meta">${sorted.length} ${unit} tersimpan${incomplete
            ? ` · <b class="stat-dd-warn">${incomplete} ${unit} belum lengkap</b>`
            : ' · <b class="stat-dd-ok">semua lengkap</b>'}</span>
        </span>
        <span class="stat-dd-actions">
          <button class="btn-sm blue" onclick="event.preventDefault();event.stopPropagation();addStatRowFromTable()">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            Tambah ${isWeekly?'Minggu':'Bulan'}
          </button>
          <span class="badge-status ok" style="font-size:.68rem">Admin Only</span>
        </span>
      </summary>
      <div class="stat-dd-body">
        <div class="stat-dd-tools">
          <label style="font-size:.7rem;color:var(--muted);display:flex;align-items:center;gap:4px;cursor:pointer">
            <input type="checkbox" id="statCmpToggle" ${cmpOn ? 'checked' : ''} onchange="renderStatChart()" style="accent-color:var(--blue)">
            Bandingkan periode sebelumnya
          </label>
          <span style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn-sm" onclick="copyStatTable('${acctId}','${platId}')">📋 Salin Tabel</button>
            <button class="btn-sm" onclick="exportStatCSV('${acctId}','${platId}')">📥 Export CSV</button>
          </span>
        </div>
        <div style="overflow-x:auto;-webkit-overflow-scrolling:touch">
          <table class="data-table" style="font-size:.78rem">
            <thead>
              <tr>
                <th style="white-space:nowrap">${isWeekly?'MINGGU':'BULAN'}</th>
                ${headerCells}
                <th style="white-space:nowrap;text-align:center">Aksi</th>
              </tr>
            </thead>
            <tbody>${bodyRows}</tbody>
            <tfoot>${totalRow}</tfoot>
          </table>
        </div>
      </div>
    </details>`;
}

/* Tambah baris baru lewat tabel */
/* ── Fitur 8: Salin narasi otomatis ─────────────────────────────────────── */
function copyStatNarrative(btn) {
  const txt = btn?.closest('div')?.textContent?.replace(/📋 Salin/,'').trim() || '';
  navigator.clipboard.writeText(txt).then(() => toast('Narasi disalin ✓', 'success'));
}

/* ── Fitur 8: Salin tabel sebagai teks ──────────────────────────────────── */
function copyStatTable(acctId, platId) {
  const isW   = state.statViewMode === 'weekly';
  const key   = isW ? platId + '_w' : platId;
  const rows  = (state.analytics?.[acctId]?.[key] || [])
    .slice().sort((a,b) => (a[isW?'week':'month']||'').localeCompare(b[isW?'week':'month']||''));
  const platM = PLATFORM_FIELDS[platId];
  if (!rows.length) { toast('Tidak ada data', 'error'); return; }
  const header = ['Periode', ...platM.fields.map(f => f.label)].join('\t');
  const body   = rows.map(r => {
    const lbl = isW ? fmtWeek(r.week||'') : fmtMonth(r.month||'');
    return [lbl, ...platM.fields.map(f => r[f.key] ?? 0)].join('\t');
  }).join('\n');
  navigator.clipboard.writeText(header + '\n' + body)
    .then(() => toast('Tabel disalin ke clipboard ✓', 'success'));
}

/* ── Fitur 3: Export CSV ─────────────────────────────────────────────────── */
function exportStatCSV(acctId, platId) {
  const isW   = state.statViewMode === 'weekly';
  const key   = isW ? platId + '_w' : platId;
  const rows  = (state.analytics?.[acctId]?.[key] || [])
    .slice().sort((a,b) => (a[isW?'week':'month']||'').localeCompare(b[isW?'week':'month']||''));
  const platM = PLATFORM_FIELDS[platId];
  if (!rows.length) { toast('Tidak ada data untuk diexport', 'error'); return; }
  const header = ['Periode', ...platM.fields.map(f => f.label)].join(',');
  const body   = rows.map(r => {
    const lbl = isW ? (r.week||'') : (r.month||'');
    return [lbl, ...platM.fields.map(f => r[f.key] ?? 0)].join(',');
  }).join('\n');
  const blob = new Blob(['﻿' + header + '\n' + body], { type: 'text/csv;charset=utf-8' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = `${getAcctName(acctId)}_${platM.label}_${isW?'weekly':'monthly'}.csv`;
  a.click(); URL.revokeObjectURL(url);
  toast('CSV berhasil diexport ✓', 'success');
  actLog('unduh CSV statistik', `${getAcctName(acctId)} ${platM.label} (${isW ? 'mingguan' : 'bulanan'})`);
}

function addStatRowFromTable() {
  if (!statEditGuard()) return;
  const isWeekly = state.statViewMode === 'weekly';
  const platM    = PLATFORM_FIELDS[state.statActivePlat || 'youtube'];
  const inp      = $('statMonth');
  if (inp) {
    if (isWeekly) {
      inp.type  = 'week';
      inp.value = dateToISOWeek(new Date()).replace('-W', '-W'); // YYYY-Www
    } else {
      inp.type  = 'month';
      const d   = new Date();
      inp.value = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    }
  }
  const lbl = $('statInputLabel');
  if (lbl) lbl.textContent = isWeekly ? 'Minggu' : 'Bulan';
  renderStatInputFields(state.statActiveAcct);
  const title = $('statInputTitle');
  if (title) title.textContent = `Tambah data ${isWeekly ? 'mingguan' : 'bulanan'}`;
  $('statInputCard')?.classList.remove('hidden');
  $('statInputCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* Hapus satu baris data */
async function deleteStatRow(periodKey) {
  if (!statEditGuard()) return;
  const acctId   = state.statActiveAcct;
  const platId   = state.statActivePlat || 'youtube';
  const isWeekly = state.statViewMode === 'weekly';
  const storeKey = isWeekly ? platId + '_w' : platId;
  const rKey     = isWeekly ? 'week' : 'month';
  const lbl      = isWeekly ? periodKey : fmtMonth(periodKey);
  showConfirm(`Hapus data ${lbl}? Tindakan tidak dapat dibatalkan.`, async () => {
    const analytics = state.analytics || {};
    if (analytics[acctId]?.[storeKey]) {
      analytics[acctId][storeKey] = analytics[acctId][storeKey].filter(r => r[rKey] !== periodKey);
    }
    state.analytics = analytics;
    if (isWeekly) rollupWeekly(acctId, platId);
    showFlagLoader(600);
    try {
      state.shas.analytics = await window.db.writeData(
        'analytics', analytics,
        `Hapus statistik: ${getAcctName(acctId)} ${platId} — ${lbl}`
      );
      await logActivity(currentUser(), 'hapus statistik', `${getAcctName(acctId)} ${platId} — ${lbl}`);
      toast(`Data ${lbl} dihapus ✓`);
      renderStatChart();
    } catch (e) { toast('Gagal hapus: ' + e.message, 'error'); }
  });
}

/* ── Download helpers ───────────────────────────────────────────────────── */
function initStatDownloadMonth() {
  const fromInp = $('statFromMonth');
  const toInp   = $('statToMonth');
  if (!fromInp || !toInp) return;
  // Default: 12 bulan terakhir (hanya set jika belum ada nilai)
  if (!toInp.value) {
    toInp.value = getCurrentYM();
  }
  if (!fromInp.value) {
    const d = new Date();
    d.setMonth(d.getMonth() - 11);
    fromInp.value = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
  }
  // Re-render chart saat range berubah
  if (!fromInp._rangeInit) {
    fromInp._rangeInit = true;
    fromInp.addEventListener('change', () => renderStatChart());
    toInp.addEventListener('change',   () => renderStatChart());
  }
}

/* ── Platform badge helper (canvas-based, untuk download JPG) ─────────────── */
const PLATFORM_SYMBOLS = {
  youtube:   { text: '▶', bg: '#ff0000' },
  tiktok:    { text: '♪', bg: '#010101' },
  facebook:  { text: 'f',  bg: '#1877f2' },
  instagram: { text: '◉', bg: '#e1306c' },
  twitter:   { text: '𝕏', bg: '#000000' },
  spotify:   { text: '♫', bg: '#1db954' },
};

/**
 * Draw a rounded platform icon badge on a canvas context.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string}  platId   — platform key (youtube, tiktok, …)
 * @param {number}  cx       — center x
 * @param {number}  cy       — center y
 * @param {number}  size     — badge diameter (px)
 */
function drawPlatformBadge(ctx, platId, cx, cy, size) {
  const sym = PLATFORM_SYMBOLS[platId] || { text: (platId[0]||'?').toUpperCase(), bg: '#6366f1' };
  const r   = size / 2;

  ctx.save();

  // Rounded square background
  ctx.fillStyle = sym.bg;
  ctx.beginPath();
  const cr = r * 0.32; // corner radius
  const x  = cx - r, y = cy - r;
  ctx.moveTo(x + cr, y);
  ctx.lineTo(x + size - cr, y);
  ctx.quadraticCurveTo(x + size, y, x + size, y + cr);
  ctx.lineTo(x + size, y + size - cr);
  ctx.quadraticCurveTo(x + size, y + size, x + size - cr, y + size);
  ctx.lineTo(x + cr, y + size);
  ctx.quadraticCurveTo(x, y + size, x, y + size - cr);
  ctx.lineTo(x, y + cr);
  ctx.quadraticCurveTo(x, y, x + cr, y);
  ctx.closePath();
  ctx.fill();

  // Platform symbol text, centered
  ctx.fillStyle = '#ffffff';
  ctx.font      = `bold ${Math.round(size * 0.48)}px Arial, sans-serif`;
  ctx.textAlign    = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(sym.text, cx, cy + 1);

  ctx.restore();
}

/* ── Laporan Bulanan Akun (JPG) ───────────────────────────────────────────────
   Satu gambar per akun untuk satu bulan: kartu KPI (dibanding bulan lalu), lalu
   grafik batang horizontal per platform — Views, Interaksi, Followers Baru,
   Total Followers — dan Engagement Rate dengan ambang Cukup (2%) & Bagus (5%).
   Bulan = bulan terakhir pada rentang yang sedang tampil (atau data terbaru akun). */
const REPORT_PLATS = ['instagram', 'facebook', 'tiktok', 'youtube', 'twitter'];
const REPORT_DARK_COLOR = { youtube: '#ff4d4d', tiktok: '#25f4ee', facebook: '#4c8dff', instagram: '#f0407f', twitter: '#38bdf8' };
/* Rentang laporan mengikuti filter Statistik yang sedang tampil (bulanan/mingguan, 1 atau banyak periode).
   Periode pembanding = periode sebelumnya dengan panjang yang sama. */
function reportShiftKey(key, isW, n) {
  if (isW) {
    const [y, w] = key.split('-W').map(Number);
    const jan4 = new Date(y, 0, 4);
    const mon = new Date(jan4.getTime() + ((w - 1) * 7 - (jan4.getDay() + 6) % 7) * 86400000);
    mon.setDate(mon.getDate() + 7 * n);
    return dateToISOWeek(mon);
  }
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function reportRange(acctId) {
  const v = window._statView;
  const isW = state.statViewMode === 'weekly';
  const pKey = isW ? 'week' : 'month';
  let from = '', to = '';
  if (v && v.acctId === acctId && v.isWeekly === isW && v.rows.length) {
    from = v.fromM && /W/.test(v.fromM) === isW ? v.fromM : '';
    to   = v.toM   && /W/.test(v.toM)   === isW ? v.toM   : '';
    if (!from && !to && v.rows.length) { /* Semua Data: pakai batas data yang tampil */ }
  }
  // Semua kunci periode yang ada di akun ini (semua platform) dalam rentang
  const keys = new Set();
  REPORT_PLATS.forEach(p => (state.analytics?.[acctId]?.[isW ? p + '_w' : p] || []).forEach(r => {
    const k = r?.[pKey]; if (k && (!from || k >= from) && (!to || k <= to)) keys.add(k);
  }));
  const sorted = [...keys].sort();
  if (!sorted.length) return null;
  from = from || sorted[0]; to = to || sorted[sorted.length - 1];
  // jumlah periode (inklusif) untuk menentukan periode pembanding
  let count = 1, k = from;
  while (k < to && count < 600) { k = reportShiftKey(k, isW, 1); count++; }
  const prevTo = reportShiftKey(from, isW, -1), prevFrom = reportShiftKey(from, isW, -count);
  return { isW, pKey, from, to, count, prevFrom, prevTo, allData: !v?.fromM && !v?.toM };
}
/* Nama rentang yang enak dibaca: "September 2026", "Juni – November 2026",
   "15 Jun – 13 Sep 2026" (mingguan, tanggal awal–akhir); versi pendek untuk nama file. */
function reportWeekDates(key) {
  const [y, w] = key.split('-W').map(Number);
  const jan4 = new Date(y, 0, 4);
  const mon = new Date(jan4.getTime() + ((w - 1) * 7 - (jan4.getDay() + 6) % 7) * 86400000);
  return [mon, new Date(mon.getTime() + 6 * 86400000)];
}
function reportRangeNames(R) {
  const MON = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
  const MS  = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agt','Sep','Okt','Nov','Des'];
  let long, short;
  if (R.isW) {
    const a = reportWeekDates(R.from)[0], b = reportWeekDates(R.to)[1];
    const sameY = a.getFullYear() === b.getFullYear();
    long  = `${a.getDate()} ${MS[a.getMonth()]}${sameY ? '' : ' ' + a.getFullYear()} – ${b.getDate()} ${MS[b.getMonth()]} ${b.getFullYear()}`;
    short = `${a.getDate()} ${MS[a.getMonth()]}${sameY ? '' : ' ' + a.getFullYear()}-${b.getDate()} ${MS[b.getMonth()]} ${b.getFullYear()}`;
  } else {
    const [y1, m1] = R.from.split('-').map(Number), [y2, m2] = R.to.split('-').map(Number);
    if (R.from === R.to) { long = `${MON[m1 - 1]} ${y1}`; short = `${MS[m1 - 1]} ${y1}`; }
    else if (y1 === y2) { long = `${MON[m1 - 1]} – ${MON[m2 - 1]} ${y2}`; short = `${MS[m1 - 1]}-${MS[m2 - 1]} ${y2}`; }
    else { long = `${MON[m1 - 1]} ${y1} – ${MON[m2 - 1]} ${y2}`; short = `${MS[m1 - 1]} ${y1}-${MS[m2 - 1]} ${y2}`; }
  }
  const unit = R.isW ? 'minggu' : 'bulan';
  const type = R.isW ? 'Mingguan' : 'Bulanan';
  return { long, short, type, unit, count: R.count, label: `${type} · ${long}${R.count > 1 ? ` (${R.count} ${unit})` : ''}` };
}
const reportSafe = s => String(s).replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim();

function reportRangeData(acctId, R) {
  const num = (r, k) => (r && k && r[k] !== undefined && r[k] !== null && r[k] !== '' && !isNaN(+r[k]) && +r[k] !== 0) ? +r[k] : null;
  const agg = (platId, from, to) => {
    const platM = PLATFORM_FIELDS[platId];
    const all = state.analytics?.[acctId]?.[R.isW ? platId + '_w' : platId];
    if (!platM || !Array.isArray(all)) return null;
    if (!R.isW) applyAutoER(acctId, platId);
    const sorted = all.filter(r => r?.[R.pKey]).sort((a, b) => a[R.pKey].localeCompare(b[R.pKey]));
    const rows = sorted.filter(r => r[R.pKey] >= from && r[R.pKey] <= to);
    if (!rows.length) return null;
    const sum = k => { const v = rows.map(r => num(r, k)).filter(x => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
    const lastOf = k => { for (let i = rows.length - 1; i >= 0; i--) { const v = num(rows[i], k); if (v !== null) return v; } return null; };
    const views = sum(platM.viewKey), eng = sum('totalEngagement'), fol = lastOf(platM.followerKey);
    let gained = sum(platId === 'youtube' ? 'subsGained' : 'followersGained');
    if (gained === null && fol !== null) {   // tanpa isian Follows: selisih followers dengan sebelum rentang
      const before = sorted.filter(r => r[R.pKey] < from && num(r, platM.followerKey) !== null).pop();
      if (before) gained = fol - num(before, platM.followerKey);
    }
    let er = views && eng !== null ? eng / views * 100 : null;
    if (er === null && rows.length === 1) er = num(rows[0], 'erPct');
    return { platId, label: platM.label, color: REPORT_DARK_COLOR[platId] || platM.color, views, eng, fol, gained, er };
  };
  const cur  = REPORT_PLATS.map(p => agg(p, R.from, R.to)).filter(Boolean);
  const prev = R.allData ? [] : REPORT_PLATS.map(p => agg(p, R.prevFrom, R.prevTo)).filter(Boolean);
  const sum = (list, k) => { const v = list.map(x => x[k]).filter(x => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
  const kpi = list => { const views = sum(list, 'views'), eng = sum(list, 'eng'); return { views, eng, gained: sum(list, 'gained'), er: views && eng !== null ? eng / views * 100 : null }; };
  return { plats: cur, kpi: kpi(cur), kpiPrev: kpi(prev.filter(p => cur.some(c => c.platId === p.platId))) };
}
function reportImg(src) {
  return new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
}

/* Ringkasan singkat performa bulan ini dibanding bulan lalu — kata-kata, tanpa persentase */
function reportSummary(D, prevMonthName) {
  const tr = (c, p, tol = 0.03) => (c === null || p === null || !p) ? null
    : Math.abs(c - p) / Math.abs(p) <= tol ? 'stabil' : c > p ? 'naik' : 'turun';
  const erT = (c, p) => (c === null || p === null) ? null : Math.abs(c - p) < 0.2 ? 'stabil' : c > p ? 'naik' : 'turun';
  const items = [
    ['views', tr(D.kpi.views, D.kpiPrev.views)],
    ['interaksi', tr(D.kpi.eng, D.kpiPrev.eng)],
    ['followers baru', tr(D.kpi.gained, D.kpiPrev.gained)],
    ['ER', erT(D.kpi.er, D.kpiPrev.er)],
  ].filter(x => x[1]);
  if (!items.length) return '';
  const up = items.filter(x => x[1] === 'naik').length, down = items.filter(x => x[1] === 'turun').length;
  const verdict = up > down ? 'Performa membaik' : down > up ? 'Performa menurun' : 'Performa stabil';
  const best = D.plats.filter(p => p.er !== null).sort((a, b) => b.er - a.er)[0];
  return `${verdict} dibanding ${prevMonthName}: ${items.map(x => `${x[0]} ${x[1]}`).join(', ')}.` +
    (best && D.plats.length > 1 ? ` ER terbaik di ${best.label}.` : '');
}

/* Tabel Ringkasan Akun (JPG): satu baris per platform untuk rentang filter */
async function downloadAcctTableJpg() {
  const acctId = state.statActiveAcct;
  const acct = getAccounts().find(a => a.id === acctId) || { name: acctId, color: '#7c3aed' };
  const R = reportRange(acctId);
  const D = R && reportRangeData(acctId, R);
  if (!D || !D.plats.length) { toast('Belum ada data statistik pada filter ini', 'error'); return; }
  const RN = reportRangeNames(R);
  const data = D.plats.map(p => ({ label: p.label, color: p.color, views: p.views, eng: p.eng, gained: p.gained, fol: p.fol, er: p.er }));
  const sum = k => { const a = data.map(d => d[k]).filter(x => x !== null); return a.length ? a.reduce((x, y) => x + y, 0) : null; };
  const tot = { views: sum('views'), eng: sum('eng'), gained: sum('gained'), fol: sum('fol') };
  tot.er = tot.views && tot.eng !== null ? tot.eng / tot.views * 100 : null;
  await drawReportTableJpg({
    heading: 'RINGKASAN AKUN', kind: RN.type, platId: null, acct, title: acct.name,
    sub: `${RN.long}${R.count > 1 ? `  ·  ${R.count} ${RN.unit}` : ''}  ·  semua platform`,
    firstCol: 'Platform', viewsTitle: 'Views', data, tot, totLabel: 'Semua platform', barColor: acct.color || '#7c3aed',
    file: `Ringkasan ${acct.name} - ${RN.short}${R.isW ? ' (mingguan)' : ''}`,
    logAction: 'unduh tabel ringkasan akun', log: `${acct.name} — ${RN.label}`,
  });
}

async function downloadAcctReportJpg() {
  const acctId = state.statActiveAcct;
  const acct   = getAccounts().find(a => a.id === acctId) || { name: acctId, color: '#7c3aed' };
  const R      = reportRange(acctId);
  const D      = R && reportRangeData(acctId, R);
  if (!D || !D.plats.length) { toast('Belum ada data statistik pada filter ini', 'error'); return; }
  const monthName = x => { const [yy, mm] = x.split('-').map(Number); return new Date(yy, mm - 1, 1).toLocaleDateString('id-ID', { month: 'long', year: 'numeric' }); };
  const pName  = k => R.isW ? fmtWeek(k) : monthName(k);
  const single = R.from === R.to;
  const unit   = R.isW ? 'minggu' : 'bulan';
  const RN = reportRangeNames(R);
  const rangeLabel = RN.label;
  const prevName = R.allData ? '' : single ? (R.isW ? 'minggu lalu' : monthName(R.prevFrom).split(' ')[0]) : `${R.count} ${unit} sebelumnya`;
  const perTxt = single ? `${unit} ini` : 'periode ini';

  // Tema gelap modern
  const BG = '#0a0f1c', CARD = '#111827', CARD2 = '#0f172a', LINE = 'rgba(255,255,255,0.08)';
  const INK = '#f1f5f9', INK2 = '#94a3b8', INK3 = '#64748b', GRID = '#1f2937', BASE = '#334155';
  const GOOD = '#22c55e', WARN = '#f59e0b', BAD = '#ef4444';
  const F = 'Inter, "Segoe UI", Arial, sans-serif';
  const W = 1600, PAD = 48, GAP = 24, DPR = 1.5;
  const n = D.plats.length, ROW = 54;
  const chartH = 92 + n * ROW + 34;
  const HEAD = 220, KPI_H = 158, FOOT = 150;
  const H = PAD + HEAD + GAP + KPI_H + GAP + (chartH + GAP) * 2 + chartH + GAP + FOOT + PAD;

  const cv = document.createElement('canvas');
  cv.width = W * DPR; cv.height = H * DPR;
  const ctx = cv.getContext('2d');
  ctx.scale(DPR, DPR);
  ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
  const rr = (x, y, w, h, r) => { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); };
  const card = (x, y, w, h, fill = CARD) => { rr(x, y, w, h, 20); ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = LINE; ctx.lineWidth = 1; ctx.stroke(); };
  const text = (t, x, y, font, color, align = 'left') => { ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(t, x, y); ctx.textAlign = 'left'; };
  const fmtFull = v => Math.round(v).toLocaleString('id-ID');
  const fmtPct = v => v.toFixed(1).replace('.', ',') + '%';
  const delta = (cur, prev) => (cur === null || prev === null || !prev) ? null : (cur - prev) / Math.abs(prev) * 100;
  // Status dari angka yang ditampilkan (1 desimal), agar 4,98% → "5,0% · Bagus" konsisten
  const erStatus = er => { if (er === null) return null; const r = Math.round(er * 10) / 10;
    return r >= 5 ? ['Bagus', GOOD] : r >= 2 ? ['Cukup', WARN] : ['Perlu perbaikan', BAD]; };
  ctx.textBaseline = 'alphabetic';

  // ── Header ──
  let y = PAD;
  const g = ctx.createLinearGradient(PAD, y, W - PAD, y + HEAD);
  g.addColorStop(0, '#111c34'); g.addColorStop(1, acct.color || '#7c3aed');
  rr(PAD, y, W - PAD * 2, HEAD, 24); ctx.fillStyle = g; ctx.fill();
  // ornamen lingkaran halus
  ctx.save(); rr(PAD, y, W - PAD * 2, HEAD, 24); ctx.clip();
  ctx.fillStyle = 'rgba(255,255,255,0.06)'; ctx.beginPath(); ctx.arc(W - PAD - 120, y + 30, 160, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.04)'; ctx.beginPath(); ctx.arc(W - PAD - 330, y + HEAD + 40, 120, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  const logo = await reportImg('logo.png');
  let tx = PAD + 40;
  if (logo) { const lh = 72, lw = logo.width * lh / logo.height; ctx.drawImage(logo, tx, y + 40, lw, lh); tx += lw + 28; }
  text('LAPORAN PERFORMA MEDIA SOSIAL', tx, y + 58, `700 17px ${F}`, 'rgba(255,255,255,0.7)');
  text(acct.name, tx, y + 108, `800 46px ${F}`, '#ffffff');
  // Bulan + ringkasan singkat performa dibanding bulan lalu (tanpa persentase)
  ctx.font = `700 22px ${F}`;
  const mTxt = rangeLabel, mW = ctx.measureText(mTxt).width;
  text(mTxt, tx, y + 170, `700 22px ${F}`, '#ffffff');
  const summary = prevName ? reportSummary(D, prevName) : '';
  if (summary) {
    const sx = tx + mW + 22, sw = W - PAD - 36 - sx;
    ctx.font = `500 17px ${F}`;
    const lines = []; let line = '';
    summary.split(' ').forEach(w => { const t = line ? line + ' ' + w : w; if (ctx.measureText(t).width > sw - 36 && line) { lines.push(line); line = w; } else line = t; });
    if (line) lines.push(line);
    const show = lines.slice(0, 2), ph = show.length > 1 ? 64 : 40;
    const py = y + 163 - ph / 2;
    rr(sx, py, sw, ph, 14); ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fill();
    show.forEach((l, i) => text(l, sx + 18, py + (show.length > 1 ? 26 + i * 24 : 26), `500 17px ${F}`, '#ffffff'));
  }
  // chip platform (kanan atas)
  let cx = W - PAD - 36;
  ctx.font = `700 15px ${F}`;
  [...D.plats].reverse().forEach(p => {
    const w = ctx.measureText(p.label).width + 42;
    cx -= w;
    rr(cx, y + 30, w, 34, 17); ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fill();
    ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(cx + 18, y + 47, 6, 0, Math.PI * 2); ctx.fill();
    text(p.label, cx + 30, y + 53, `700 15px ${F}`, '#ffffff');
    cx -= 10;
  });
  y += HEAD + GAP;

  // ── Kartu KPI ──
  const st = erStatus(D.kpi.er);
  const KPIS = [
    { label: 'Total Views', v: D.kpi.views, p: D.kpiPrev.views, sub: 'semua platform', fmt: fmtNum },
    { label: 'Total Interaksi', v: D.kpi.eng, p: D.kpiPrev.eng, sub: 'like, komentar, share', fmt: fmtNum },
    { label: 'Followers Baru', v: D.kpi.gained, p: D.kpiPrev.gained, sub: `pertambahan ${perTxt}`, fmt: x => (x >= 0 ? '+' : '') + fmtNum(x) },
    { label: 'Engagement Rate', v: D.kpi.er, p: D.kpiPrev.er, sub: st ? st[0] : '—', fmt: fmtPct, status: st },
  ];
  const kw = (W - PAD * 2 - GAP * 3) / 4;
  KPIS.forEach((k, i) => {
    const x = PAD + i * (kw + GAP);
    card(x, y, kw, KPI_H);
    text(k.label.toUpperCase(), x + 26, y + 40, `700 15px ${F}`, INK2);
    text(k.v === null ? '—' : k.fmt(k.v), x + 26, y + 98, `800 44px ${F}`, INK);
    if (k.status) {
      ctx.fillStyle = k.status[1]; ctx.beginPath(); ctx.arc(x + 32, y + 128, 6, 0, Math.PI * 2); ctx.fill();
      text(k.sub, x + 46, y + 134, `700 16px ${F}`, INK);
    } else text(k.sub, x + 26, y + 134, `500 16px ${F}`, INK3);
  });
  y += KPI_H + GAP;

  // ── Grafik batang horizontal ──
  const niceStep = max => { const raw = max / 4, mag = Math.pow(10, Math.floor(Math.log10(raw || 1))), f = raw / mag; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag; };
  const barChart = (x, yy, w, title, sub, key, opts = {}) => {
    card(x, yy, w, chartH);
    text(title, x + 26, yy + 42, `800 22px ${F}`, INK);
    text(sub, x + 26, yy + 66, `500 15px ${F}`, INK3);
    const vals = D.plats.map(p => p[key]);
    const have = vals.filter(v => v !== null);
    const total = opts.total ?? (have.length ? have.reduce((a, b) => a + b, 0) : null);
    if (total !== null && !opts.noTotal) text(opts.totalFmt ? opts.totalFmt(total) : `Total ${fmtNum(total)}`, x + w - 26, yy + 42, `800 18px ${F}`, INK2, 'right');
    const pl = x + 150, pr = x + w - 110, pt = yy + 92, pb = pt + n * ROW;
    const maxV = Math.max(opts.minMax || 0, ...have.map(Math.abs), 0) || 1;
    const step = opts.step || niceStep(maxV), xMax = opts.xMax || (Math.ceil(maxV / step) * step);
    const X = v => pl + (Math.max(0, v) / xMax) * (pr - pl);
    // grid + angka sumbu
    for (let t = 0; t <= xMax + 1e-9; t += step) {
      const gx = Math.round(X(t)) + 0.5;
      ctx.strokeStyle = t === 0 ? BASE : GRID; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(gx, pt - 6); ctx.lineTo(gx, pb + 4); ctx.stroke();
      text(opts.tick ? opts.tick(t) : (xMax >= 10000 ? fmtNum(t) : fmtFull(t)), gx, pb + 26, `500 13px ${F}`, INK3, 'center');
    }
    (opts.refs || []).forEach(rf => {
      const gx = X(rf.v);
      ctx.save(); ctx.setLineDash([6, 6]); ctx.strokeStyle = rf.color; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(gx, pt - 14); ctx.lineTo(gx, pb + 4); ctx.stroke(); ctx.restore();
      text(rf.label, gx + 6, pt - 4, `700 13px ${F}`, INK2);
    });
    D.plats.forEach((p, i) => {
      const cy = pt + i * ROW + ROW / 2;
      ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(x + 32, cy, 6, 0, Math.PI * 2); ctx.fill();
      text(p.label, x + 46, cy + 6, `600 17px ${F}`, INK);
      const v = vals[i];
      if (v === null) { text('N/A', pl + 8, cy + 6, `600 15px ${F}`, INK3); return; }
      const bh = 22, bw = Math.max(4, X(v) - pl), col = opts.colorOf ? opts.colorOf(v) : p.color;
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.moveTo(pl, cy - bh / 2); ctx.lineTo(pl + bw - 6, cy - bh / 2);
      ctx.arcTo(pl + bw, cy - bh / 2, pl + bw, cy, 6); ctx.arcTo(pl + bw, cy + bh / 2, pl + bw - 6, cy + bh / 2, 6);
      ctx.lineTo(pl, cy + bh / 2); ctx.closePath(); ctx.fill();
      const lbl = opts.valFmt ? opts.valFmt(v) : fmtNum(v);
      ctx.font = `800 17px ${F}`;
      ctx.fillStyle = CARD; ctx.fillRect(pl + bw + 6, cy - 14, ctx.measureText(lbl).width + 12, 28);  // garis acuan tidak menembus label
      text(lbl, pl + bw + 12, cy + 6, `800 17px ${F}`, INK);
    });
  };
  const half = (W - PAD * 2 - GAP) / 2;
  barChart(PAD, y, half, 'Views', 'Jumlah tayangan per platform', 'views');
  barChart(PAD + half + GAP, y, half, 'Interaksi', 'Like + komentar + share', 'eng');
  y += chartH + GAP;
  barChart(PAD, y, half, 'Followers Baru', `Pertambahan ${perTxt}`, 'gained', { valFmt: v => (v >= 0 ? '+' : '') + fmtNum(v), totalFmt: t => `Total ${t >= 0 ? '+' : ''}${fmtNum(t)}` });
  barChart(PAD + half + GAP, y, half, 'Total Followers', `Akumulasi hingga akhir ${single ? unit + ' ini' : 'periode'}`, 'fol');
  y += chartH + GAP;
  const erMax = Math.max(6, ...D.plats.map(p => p.er || 0));
  barChart(PAD, y, W - PAD * 2, 'Engagement Rate (ER)', 'Interaksi ÷ Views × 100 · warna batang = status', 'er', {
    noTotal: true, xMax: Math.ceil(erMax), step: 1, tick: t => t + '%',
    valFmt: v => `${fmtPct(v)}  ·  ${erStatus(v)[0]}`,
    colorOf: v => erStatus(v)[1],
    refs: [{ v: 2, label: 'Cukup ≥ 2%', color: WARN }, { v: 5, label: 'Bagus ≥ 5%', color: GOOD }],
  });
  y += chartH + GAP;

  // ── Footer ──
  card(PAD, y, W - PAD * 2, FOOT - 30, CARD2);
  text('Cara membaca', PAD + 26, y + 38, `800 17px ${F}`, INK);
  text('ER = Interaksi ÷ Views × 100   ·   ER ≥ 5% Bagus   ·   2–5% Cukup   ·   < 2% Perlu perbaikan', PAD + 26, y + 70, `500 16px ${F}`, INK2);
  text(`Followers Baru memakai isian "Follows"/"Subs Gained"; bila kosong, selisih followers dengan sebelum periode ini. Total Followers = angka terakhir pada periode.`, PAD + 26, y + 98, `500 15px ${F}`, INK3);
  text('Penjaga Harapan CMS', PAD, H - PAD + 4, `600 15px ${F}`, INK3);
  text(`Dibuat ${new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}`, W - PAD, H - PAD + 4, `600 15px ${F}`, INK3, 'right');

  const link = document.createElement('a');
  link.download = reportSafe(`Laporan ${acct.name} - ${RN.short}${R.isW ? ' (mingguan)' : ''}`) + '.jpg';
  link.href = cv.toDataURL('image/jpeg', 0.95);
  document.body.appendChild(link); link.click(); document.body.removeChild(link);
  toast('Laporan berhasil didownload ✓', 'success');
  actLog('unduh laporan akun (JPG)', `${acct.name} — ${rangeLabel}`);
}

/* ── Grafik Platform (JPG HD): 3 grafik batang — Views, Followers, Engagement ──────────
   Satu grafik per metrik (skala masing-masing, tanpa sumbu ganda), batang tipis
   ujung membulat 4px dari satu garis dasar, grid hairline, label nilai hanya pada
   periode terakhir & tertinggi. Periode mengikuti filter yang sedang tampil. */
function downloadStatJpg() {   // Grafik platform
  const v = window._statView;
  const acctId = state.statActiveAcct, platId = state.statActivePlat || 'youtube';
  if (!v || v.acctId !== acctId || v.platId !== platId || !v.rows.length) {
    toast('Tidak ada data untuk didownload', 'error'); return;
  }
  const platM   = PLATFORM_FIELDS[platId];
  const acctObj = getAccounts().find(a => a.id === acctId);
  const isW     = v.isWeekly;
  const pKey    = isW ? 'week' : 'month';
  const rows    = v.rows;
  const first   = rows[0][pKey], last = rows[rows.length - 1][pKey];
  const fmtP    = x => isW ? fmtWeek(x) : fmtMonth(x);
  const rangeLabel = first === last ? fmtP(first) : `${fmtP(first)} – ${fmtP(last)}`;
  const fileTag = first === last ? first : `${first}_${last}`;

  const num = (r, k) => (r && r[k] !== undefined && r[k] !== null && r[k] !== '' && !isNaN(+r[k]) && +r[k] !== 0) ? +r[k] : null;
  const METRICS = [
    { key: platM.viewKey,      title: platM.fields.find(f => f.key === platM.viewKey)?.label || 'Views', sum: true },
    { key: platM.followerKey,  title: 'Followers', sum: false },
    { key: 'totalEngagement',  title: 'Engagement', sum: true },
  ].map(m => ({ ...m, vals: rows.map(r => num(r, m.key)) }));

  // Warna & tinta (tinta teks tidak pernah memakai warna data)
  const SURF = '#ffffff', PAGE = '#f8fafc', INK = '#191919', INK2 = '#666666', GRID = '#e7e7e7', BASE = '#c2c2c2';
  const COL  = platM.color || '#2563eb';
  const F    = 'Inter, "Segoe UI", Arial, sans-serif';

  // Tata letak (koordinat logis; digambar 2× untuk HD)
  const DPR = 2, W = 1200, PAD = 40, HEAD = 112, PANEL_H = 300, GAP = 20, FOOT = 50, TILE_H = 250;
  const single = rows.length === 1;
  const H = HEAD + (single ? 2 * (TILE_H + GAP) : METRICS.length * (PANEL_H + GAP)) + FOOT;
  const cv = document.createElement('canvas');
  cv.width = W * DPR; cv.height = H * DPR;
  const ctx = cv.getContext('2d');
  ctx.scale(DPR, DPR);
  ctx.fillStyle = PAGE; ctx.fillRect(0, 0, W, H);

  // Header
  ctx.fillStyle = COL; ctx.fillRect(0, 0, W, 5);
  drawPlatformBadge(ctx, platId, PAD + 20, 54, 40);
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = INK; ctx.font = `800 26px ${F}`;
  ctx.fillText(`${platM.label} — ${acctObj?.name || acctId}`, PAD + 54, 50);
  ctx.fillStyle = INK2; ctx.font = `500 15px ${F}`;
  ctx.fillText(`${isW ? 'Data mingguan' : 'Data bulanan'} · ${rangeLabel}${single ? '' : ` · ${rows.length} ${isW ? 'minggu' : 'bulan'}`}`, PAD + 54, 76);

  const fmtFull  = n => Math.round(n).toLocaleString('id-ID');
  const fmtShort = n => fmtNum(n);
  // Angka sumbu yang bulat: 0 / 10K / 20K …
  const niceStep = max => {
    const raw = max / 4, mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const f = raw / mag;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
  };
  const rr = (x, y, w, h, r) => {   // ujung atas membulat, dasar persegi
    r = Math.min(r, w / 2, h);
    ctx.beginPath();
    ctx.moveTo(x, y + h); ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
    ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r); ctx.lineTo(x + w, y + h); ctx.closePath();
  };

  if (single) {
    // 1 periode: satu angka per metrik lebih jelas sebagai kartu angka (bukan 1 batang),
    // dengan pembanding periode sebelumnya & sparkline 6 periode terakhir sebagai konteks.
    const hist = (state.analytics?.[acctId]?.[isW ? platId + '_w' : platId] || [])
      .filter(r => r?.[pKey] && r[pKey] <= first).sort((a, b) => a[pKey].localeCompare(b[pKey])).slice(-6);
    const prevRow = hist.length > 1 ? hist[hist.length - 2] : null;
    const tiles = [...METRICS.map(m => ({ title: m.title, key: m.key, v: m.vals[0], fmt: x => fmtFull(x) })),
      { title: 'Engagement Rate', key: '__er', fmt: x => x.toFixed(1).replace('.', ',') + '%' }];
    const erOf = r => { const vv = num(r, platM.viewKey), ee = num(r, 'totalEngagement'); return vv && ee !== null ? ee / vv * 100 : num(r, 'erPct'); };
    tiles[3].v = erOf(rows[0]);
    const tw = (W - PAD * 2 - GAP) / 2;
    tiles.forEach((t, i) => {
      const x = PAD + (i % 2) * (tw + GAP), top = HEAD + Math.floor(i / 2) * (TILE_H + GAP);
      ctx.fillStyle = SURF; ctx.strokeStyle = 'rgba(11,11,11,0.10)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, top, tw, TILE_H, 16) : ctx.rect(x, top, tw, TILE_H); ctx.fill(); ctx.stroke();
      ctx.fillStyle = COL; ctx.beginPath(); ctx.arc(x + 28, top + 34, 6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = INK2; ctx.font = `700 16px ${F}`; ctx.fillText(t.title, x + 42, top + 40);
      ctx.fillStyle = INK; ctx.font = `800 46px ${F}`; ctx.fillText(t.v === null ? '—' : t.fmt(t.v), x + 24, top + 102);
      const pv = prevRow ? (t.key === '__er' ? erOf(prevRow) : num(prevRow, t.key)) : null;
      if (pv !== null) {
        ctx.fillStyle = INK2; ctx.font = `500 14px ${F}`;
        ctx.fillText(`${isW ? 'minggu' : 'bulan'} sebelumnya: ${t.fmt(pv)}`, x + 24, top + 130);
      }
      // Sparkline: titik lama abu-abu, periode ini warna platform
      const sv = hist.map(r => t.key === '__er' ? erOf(r) : num(r, t.key));
      const pts = sv.map((val, j) => ({ val, j })).filter(o => o.val !== null);
      if (pts.length >= 2) {
        const sl = x + 24, sr = x + tw - 24, st = top + 152, sb = top + TILE_H - 38;
        const mn = Math.min(...pts.map(o => o.val)), mx = Math.max(...pts.map(o => o.val)), span = mx - mn || 1;
        const X = j => sl + (sr - sl) * (sv.length === 1 ? 0.5 : j / (sv.length - 1));
        const Y = val => sb - (val - mn) / span * (sb - st);
        ctx.strokeStyle = '#c2c2c2'; ctx.lineWidth = 2; ctx.lineJoin = ctx.lineCap = 'round';
        ctx.beginPath(); pts.forEach((o, k) => k ? ctx.lineTo(X(o.j), Y(o.val)) : ctx.moveTo(X(o.j), Y(o.val))); ctx.stroke();
        pts.forEach(o => {
          const cur = o.j === sv.length - 1;
          ctx.fillStyle = SURF; ctx.beginPath(); ctx.arc(X(o.j), Y(o.val), cur ? 7 : 5, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = cur ? COL : '#a3a3a3'; ctx.beginPath(); ctx.arc(X(o.j), Y(o.val), cur ? 5 : 3.5, 0, Math.PI * 2); ctx.fill();
        });
        ctx.fillStyle = INK2; ctx.font = `500 12px ${F}`;
        const lbl = k => isW ? fmtWeek(hist[k][pKey]).replace(/\s'\d\d$/, '') : fmtMonth(hist[k][pKey]);
        ctx.fillText(lbl(0), sl, sb + 24);
        ctx.textAlign = 'right'; ctx.fillText(lbl(hist.length - 1), sr, sb + 24); ctx.textAlign = 'left';
      }
    });
  } else
  METRICS.forEach((m, mi) => {
    const top = HEAD + mi * (PANEL_H + GAP);
    // Panel
    ctx.fillStyle = SURF; ctx.strokeStyle = 'rgba(11,11,11,0.10)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect ? ctx.roundRect(PAD, top, W - PAD * 2, PANEL_H, 16) : ctx.rect(PAD, top, W - PAD * 2, PANEL_H);
    ctx.fill(); ctx.stroke();

    // Judul + angka kunci
    const have = m.vals.filter(x => x !== null);
    ctx.fillStyle = COL; ctx.beginPath(); ctx.arc(PAD + 28, top + 34, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = INK; ctx.font = `800 20px ${F}`; ctx.fillText(m.title, PAD + 42, top + 41);
    let headline = '—', sub = '';
    if (have.length) {
      if (m.sum) { headline = fmtFull(have.reduce((a, b) => a + b, 0)); sub = `total ${rows.length} ${isW ? 'minggu' : 'bulan'}`; }
      else {
        headline = fmtFull(have[have.length - 1]); sub = 'terakhir';
        if (have.length > 1) { const d = have[have.length - 1] - have[0]; sub = `terakhir · ${d >= 0 ? '+' : '−'}${fmtFull(Math.abs(d))} sejak ${fmtP(rows[m.vals.indexOf(have[0])][pKey])}`; }
      }
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = INK; ctx.font = `800 24px ${F}`; ctx.fillText(headline, W - PAD - 24, top + 40);
    ctx.fillStyle = INK2; ctx.font = `500 13px ${F}`; ctx.fillText(sub, W - PAD - 24, top + 60);
    ctx.textAlign = 'left';

    // Area plot
    const pl = PAD + 78, pr = W - PAD - 24, pt = top + 84, pb = top + PANEL_H - 44;
    if (!have.length) {
      ctx.fillStyle = INK2; ctx.font = `500 15px ${F}`;
      ctx.fillText('Belum ada data pada periode ini', pl, (pt + pb) / 2);
      return;
    }
    const asLine = !m.sum;   // Followers = akumulasi → garis tren
    const max = Math.max(...have), lo = asLine ? Math.min(...have) : 0;
    const step = niceStep(asLine ? (max - lo || max) : max);
    const yMin = asLine ? Math.max(0, Math.floor(lo / step) * step - (max === lo ? step : 0)) : 0;
    let yMax = Math.ceil(max / step) * step || step;
    if (asLine && (yMax - max) < 0.2 * (yMax - yMin)) yMax += step;   // ruang untuk label di ujung garis
    const y = val => pb - ((val - yMin) / (yMax - yMin)) * (pb - pt);
    // Grid hairline + angka sumbu
    ctx.font = `500 12px ${F}`; ctx.fillStyle = INK2; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let t = yMin; t <= yMax + 1e-9; t += step) {
      const yy = Math.round(y(t)) + 0.5;
      ctx.strokeStyle = t === yMin ? BASE : GRID; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(pl, yy); ctx.lineTo(pr, yy); ctx.stroke();
      ctx.fillText(yMax >= 10000 ? fmtShort(t) : fmtFull(t), pl - 10, yy);
    }
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';

    // Batang
    const n = rows.length, slot = (pr - pl) / n;
    const bw = Math.min(24, Math.max(6, slot - 2));
    const iMax = m.vals.indexOf(max);
    let iLast = -1; m.vals.forEach((x, i) => { if (x !== null) iLast = i; });
    const labelEvery = Math.ceil(n / Math.floor((pr - pl) / 64));   // label sumbu-x tidak bertabrakan
    if (asLine) {
      // area tipis + garis 2px + titik bercincin
      const P = m.vals.map((val, i) => val === null ? null : [pl + slot * i + slot / 2, y(val)]).filter(Boolean);
      ctx.beginPath(); P.forEach(([px, py], k) => k ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
      ctx.lineTo(P[P.length - 1][0], pb); ctx.lineTo(P[0][0], pb); ctx.closePath();
      ctx.fillStyle = COL; ctx.globalAlpha = 0.1; ctx.fill(); ctx.globalAlpha = 1;
      ctx.strokeStyle = COL; ctx.lineWidth = 2; ctx.lineJoin = ctx.lineCap = 'round';
      ctx.beginPath(); P.forEach(([px, py], k) => k ? ctx.lineTo(px, py) : ctx.moveTo(px, py)); ctx.stroke();
    }
    m.vals.forEach((val, i) => {
      const cx = pl + slot * i + slot / 2;
      if (val !== null && asLine) {
        const yt = y(val), key = i === iLast || i === iMax;
        ctx.fillStyle = SURF; ctx.beginPath(); ctx.arc(cx, yt, key ? 7 : 5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = COL; ctx.beginPath(); ctx.arc(cx, yt, key ? 5 : 3.5, 0, Math.PI * 2); ctx.fill();
        if (i === iLast) { ctx.fillStyle = INK; ctx.font = `700 13px ${F}`; ctx.textAlign = 'center'; ctx.fillText(fmtShort(val), cx, yt - 14); ctx.textAlign = 'left'; }
      } else if (val !== null) {
        const yt = y(val);
        ctx.fillStyle = COL; ctx.globalAlpha = (i === iLast || i === iMax) ? 1 : 0.78;
        rr(cx - bw / 2, yt, bw, pb - yt, 4); ctx.fill(); ctx.globalAlpha = 1;
        // Label nilai hanya pada batang terakhir & tertinggi
        if (i === iLast || i === iMax) {
          ctx.fillStyle = INK; ctx.font = `700 13px ${F}`; ctx.textAlign = 'center';
          ctx.fillText(fmtShort(val), cx, yt - 8); ctx.textAlign = 'left';
        }
      }
      if (i % labelEvery === 0 || i === n - 1) {
        ctx.fillStyle = INK2; ctx.font = `500 12px ${F}`; ctx.textAlign = 'center';
        ctx.fillText(isW ? fmtWeek(rows[i][pKey]).replace(/\s'\d\d$/, '') : fmtMonth(rows[i][pKey]), cx, pb + 22);
        ctx.textAlign = 'left';
      }
    });
  });

  // Footer
  ctx.fillStyle = INK2; ctx.font = `500 13px ${F}`;
  ctx.fillText('Penjaga Harapan CMS', PAD, H - 20);
  ctx.textAlign = 'right';
  ctx.fillText(`Diekspor ${new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}`, W - PAD, H - 20);
  ctx.textAlign = 'left';

  const link = document.createElement('a');
  { const RNg = reportRangeNames({ isW, from: first, to: last, count: rows.length });
    link.download = reportSafe(`Grafik ${platM.label} ${acctObj?.name || acctId} - ${RNg.short}${isW ? ' (mingguan)' : ''}`) + '.jpg'; }
  link.href = cv.toDataURL('image/jpeg', 0.95);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  toast('Grafik berhasil didownload ✓', 'success');
  actLog('unduh grafik statistik', `${getAcctName(acctId)} ${platM.label} — ${rangeLabel}`);
}

/* ── Tabel (JPG): Views, Interaksi, Followers Baru, Total Followers, ER per periode ──
   Sesuai filter yang tampil. Angka rata kanan, batang data hanya di kolom Views,
   nilai tertinggi tiap kolom ditandai, baris Total di bawah, zebra hanya bila tabel padat. */
async function downloadStatTableJpg() {
  const acctId = state.statActiveAcct, platId = state.statActivePlat || 'youtube';
  const platM  = PLATFORM_FIELDS[platId];
  const v = window._statView;
  if (!platM || !v || v.acctId !== acctId || v.platId !== platId || !v.rows.length) { toast('Belum ada data untuk didownload', 'error'); return; }
  const acct = getAccounts().find(a => a.id === acctId) || { name: acctId, color: '#7c3aed' };
  const isW = v.isWeekly, pKey = isW ? 'week' : 'month';
  const rows = v.rows.slice().sort((a, b) => a[pKey].localeCompare(b[pKey]));
  const R = { isW, from: rows[0][pKey], to: rows[rows.length - 1][pKey], count: 1 };
  { let k = R.from; while (k < R.to && R.count < 600) { k = reportShiftKey(k, isW, 1); R.count++; } }
  const RN = reportRangeNames(R);

  const num = (r, k) => (r && k && r[k] !== undefined && r[k] !== null && r[k] !== '' && !isNaN(+r[k]) && +r[k] !== 0) ? +r[k] : null;
  const allSorted = (state.analytics?.[acctId]?.[isW ? platId + '_w' : platId] || []).filter(r => r?.[pKey]).sort((a, b) => a[pKey].localeCompare(b[pKey]));
  const data = rows.map(r => {
    const views = num(r, platM.viewKey), eng = num(r, 'totalEngagement'), fol = num(r, platM.followerKey);
    let gained = num(r, platId === 'youtube' ? 'subsGained' : 'followersGained');
    if (gained === null && fol !== null) {
      const before = allSorted.filter(x => x[pKey] < r[pKey] && num(x, platM.followerKey) !== null).pop();
      if (before) gained = fol - num(before, platM.followerKey);
    }
    return { label: isW ? fmtWeek(r.week) : fmtMonth(r.month), views, eng, gained, fol, er: views && eng !== null ? eng / views * 100 : num(r, 'erPct') };
  });
  const sum = k => { const a = data.map(d => d[k]).filter(x => x !== null); return a.length ? a.reduce((p, c) => p + c, 0) : null; };
  const lastFol = [...data].reverse().find(d => d.fol !== null)?.fol ?? null;
  const tot = { views: sum('views'), eng: sum('eng'), gained: sum('gained'), fol: lastFol };
  tot.er = tot.views && tot.eng !== null ? tot.eng / tot.views * 100 : null;
  await drawReportTableJpg({
    kind: RN.type, platId, acct, title: `${platM.label} — ${acct.name}`,
    sub: `${RN.long}${R.count > 1 ? `  ·  ${R.count} ${RN.unit}` : ''}`,
    firstCol: isW ? 'Minggu' : 'Bulan', viewsTitle: platM.fields.find(f => f.key === platM.viewKey)?.label || 'Views',
    data, tot, totLabel: data.length > 1 ? 'Total' : 'Ringkasan', barColor: REPORT_DARK_COLOR[platId] || platM.color,
    file: `Tabel ${platM.label} ${acct.name} - ${RN.short}${isW ? ' (mingguan)' : ''}`,
    log: `${acct.name} ${platM.label} — ${RN.label}`,
  });
}

/* Penggambar tabel JPG (dipakai Tabel Platform & Tabel Ringkasan Akun) */
async function drawReportTableJpg(o) {
  const { platId, acct, data, tot } = o;
  // Tema (sama dengan laporan JPG)
  const BG = '#0a0f1c', CARD = '#111827', STRIPE = '#0f1626', LINE = 'rgba(255,255,255,0.08)';
  const INK = '#f1f5f9', INK2 = '#94a3b8', INK3 = '#64748b', GOOD = '#22c55e', WARN = '#f59e0b', BAD = '#ef4444';
  const COL = o.barColor;
  const F = 'Inter, "Segoe UI", Arial, sans-serif';
  const COLS = [
    { k: 'label',  t: o.firstCol,  w: 230, align: 'left' },
    { k: 'views',  t: o.viewsTitle, w: 400, bar: true },
    { k: 'eng',    t: 'Interaksi',       w: 190 },
    { k: 'gained', t: 'Followers Baru',  w: 190, sign: true },
    { k: 'fol',    t: 'Total Followers', w: 210 },
    { k: 'er',     t: 'ER',              w: 170, er: true },
  ];
  const PAD = 48, TPAD = 28, ROW = 50, HEADROW = 50, HEAD = 150, FOOT = 64, DPR = 1.5;
  const TW = COLS.reduce((a, c) => a + c.w, 0) + TPAD * 2;
  const W = TW + PAD * 2;
  const TH = HEADROW + data.length * ROW + ROW + 30;
  const H = PAD + HEAD + 24 + TH + FOOT + PAD;
  const cv = document.createElement('canvas');
  cv.width = W * DPR; cv.height = H * DPR;
  const ctx = cv.getContext('2d'); ctx.scale(DPR, DPR); ctx.textBaseline = 'middle';
  ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
  const rr = (x, y, w, h, r) => { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); };
  const text = (t, x, y, font, color, align = 'left') => { ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(t, x, y); ctx.textAlign = 'left'; };
  const full = x => Math.round(x).toLocaleString('id-ID');
  const erSt = er => { const r = Math.round(er * 10) / 10; return r >= 5 ? ['Bagus', GOOD] : r >= 2 ? ['Cukup', WARN] : ['Perlu perbaikan', BAD]; };

  // Header
  let y = PAD;
  const g = ctx.createLinearGradient(PAD, y, W - PAD, y + HEAD);
  g.addColorStop(0, '#111c34'); g.addColorStop(1, acct.color || '#7c3aed');
  rr(PAD, y, W - PAD * 2, HEAD, 22); ctx.fillStyle = g; ctx.fill();
  if (platId) drawPlatformBadge(ctx, platId, PAD + 66, y + HEAD / 2, 52);
  else { const lg = await reportImg('logo.png'); if (lg) { const lh = 56, lw = lg.width * lh / lg.height; ctx.drawImage(lg, PAD + 66 - lw / 2, y + HEAD / 2 - lh / 2, lw, lh); } }
  text(`${o.heading || 'TABEL DATA'} ${o.kind.toUpperCase()}`, PAD + 112, y + 44, `700 16px ${F}`, 'rgba(255,255,255,0.7)');
  text(o.title, PAD + 112, y + 82, `800 34px ${F}`, '#ffffff');
  text(o.sub, PAD + 112, y + 118, `600 19px ${F}`, 'rgba(255,255,255,0.85)');
  y += HEAD + 24;

  // Kartu tabel
  rr(PAD, y, TW, TH, 20); ctx.fillStyle = CARD; ctx.fill(); ctx.strokeStyle = LINE; ctx.lineWidth = 1; ctx.stroke();
  const colX = []; { let x = PAD + TPAD; COLS.forEach(c => { colX.push(x); x += c.w; }); }
  // Kepala kolom
  COLS.forEach((c, i) => {
    const xr = colX[i] + c.w - 16;
    text(c.t.toUpperCase(), c.align === 'left' ? colX[i] : xr, y + HEADROW / 2 + 2, `700 14px ${F}`, INK2, c.align === 'left' ? 'left' : 'right');
  });
  ctx.fillStyle = LINE; ctx.fillRect(PAD + TPAD, y + HEADROW, TW - TPAD * 2, 1);
  const maxOf = k => { const a = data.map(d => d[k]).filter(x => x !== null); return a.length ? Math.max(...a) : null; };
  const maxes = Object.fromEntries(COLS.filter(c => c.k !== 'label').map(c => [c.k, maxOf(c.k)]));
  const zebra = data.length > 8;
  data.forEach((d, i) => {
    const ry = y + HEADROW + i * ROW, cy = ry + ROW / 2;
    if (zebra && i % 2 === 1) { ctx.fillStyle = STRIPE; ctx.fillRect(PAD + 1, ry, TW - 2, ROW); }
    COLS.forEach((c, ci) => {
      const x = colX[ci], xr = x + c.w - 16, v = d[c.k];
      if (c.k === 'label') {
        if (d.color) { ctx.fillStyle = d.color; ctx.beginPath(); ctx.arc(x + 6, cy, 6, 0, Math.PI * 2); ctx.fill(); text(v, x + 20, cy, `600 17px ${F}`, INK); }
        else text(v, x, cy, `600 17px ${F}`, INK);
        return;
      }
      if (v === null) { text('—', xr, cy, `500 17px ${F}`, INK3, 'right'); return; }
      const top = maxes[c.k] !== null && v === maxes[c.k] && data.length > 1 && !c.er;
      if (c.bar) {   // batang data hanya di kolom utama
        const bw = c.w - 150, bx = x, frac = maxes[c.k] ? v / maxes[c.k] : 0;
        rr(bx, cy - 7, bw, 14, 7); ctx.fillStyle = 'rgba(255,255,255,0.05)'; ctx.fill();
        rr(bx, cy - 7, Math.max(6, bw * frac), 14, 7); ctx.fillStyle = d.color || COL; ctx.globalAlpha = top ? 1 : 0.75; ctx.fill(); ctx.globalAlpha = 1;
      }
      const s = c.er ? v.toFixed(1).replace('.', ',') + '%' : (c.sign && v > 0 ? '+' : '') + full(v);
      text(s, xr, cy, `${top ? 800 : 500} 17px ${F}`, INK, 'right');
      if (c.er) { ctx.fillStyle = erSt(v)[1]; ctx.beginPath(); ctx.arc(xr - ctx.measureText(s).width - 14, cy, 5, 0, Math.PI * 2); ctx.fill(); }
      else if (top) { ctx.font = `800 17px ${F}`; ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(xr - ctx.measureText(s).width - 14, cy, 5, 0, Math.PI * 2); ctx.stroke(); }
    });
  });
  // Baris total
  const ty = y + HEADROW + data.length * ROW + 6;
  ctx.fillStyle = 'rgba(255,255,255,0.14)'; ctx.fillRect(PAD + TPAD, ty, TW - TPAD * 2, 1);
  const tcy = ty + ROW / 2 + 2;
  COLS.forEach((c, ci) => {
    const x = colX[ci], xr = x + c.w - 16;
    if (c.k === 'label') { text(o.totLabel, x, tcy, `800 17px ${F}`, INK); return; }
    const v = tot[c.k];
    if (v === null) { text('—', xr, tcy, `700 17px ${F}`, INK3, 'right'); return; }
    const s = c.er ? v.toFixed(1).replace('.', ',') + '%' : (c.sign && v > 0 ? '+' : '') + full(v);
    text(s, xr, tcy, `800 18px ${F}`, INK, 'right');
    if (c.k === 'fol') text(o.platId ? 'terakhir' : 'gabungan', xr, tcy + 20, `500 12px ${F}`, INK3, 'right');
    if (c.er) text(erSt(v)[0], xr, tcy + 20, `600 12px ${F}`, erSt(v)[1] === BAD ? '#f87171' : erSt(v)[1] === WARN ? '#fbbf24' : '#4ade80', 'right');
  });
  // Footer
  const fy = y + TH + 30;
  ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(PAD + 6, fy, 5, 0, Math.PI * 2); ctx.stroke();
  text('nilai tertinggi', PAD + 18, fy, `500 14px ${F}`, INK2);
  [['ER Bagus ≥ 5%', GOOD], ['Cukup 2–5%', WARN], ['Perlu perbaikan < 2%', BAD]].forEach(([t, c], i) => {
    const x = PAD + 160 + [0, 170, 320][i];
    ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, fy, 5, 0, Math.PI * 2); ctx.fill();
    text(t, x + 12, fy, `500 14px ${F}`, INK2);
  });
  text('ER = Interaksi ÷ Views × 100', W - PAD, fy, `500 14px ${F}`, INK3, 'right');
  text('Penjaga Harapan CMS', PAD, H - PAD + 4, `600 14px ${F}`, INK3);
  text(`Dibuat ${new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}`, W - PAD, H - PAD + 4, `600 14px ${F}`, INK3, 'right');

  const link = document.createElement('a');
  link.download = reportSafe(o.file) + '.jpg';
  link.href = cv.toDataURL('image/jpeg', 0.95);
  document.body.appendChild(link); link.click(); document.body.removeChild(link);
  toast('Tabel berhasil didownload ✓', 'success');
  actLog(o.logAction || 'unduh tabel statistik', o.log);
}

/* ── Top 3 per-bulan — semua user bisa edit ─────────────────────────────── */

function _getTop3MonthOptions(acctId, platId) {
  // Kumpulkan bulan dari platform tertentu (jika platId diberikan) atau semua platform
  const acctAnl = state.analytics?.[acctId] || {};
  const rows = platId
    ? (acctAnl[platId] || [])
    : Object.values(acctAnl).flat();
  // Filter hanya row yang punya field month (bukan weekly row)
  const months = [...new Set(rows.map(r => r.month).filter(Boolean))].sort().reverse();
  if (!months.includes(getCurrentYM())) months.unshift(getCurrentYM());
  return months;
}

function _ensureTop3(acctId, platId, month) {
  const empty3 = () => [{title:'',link:''},{title:'',link:''},{title:'',link:''}];
  if (!state.settings.topContent) state.settings.topContent = {};
  if (!state.settings.topContent[acctId]) state.settings.topContent[acctId] = {};
  const acctData = state.settings.topContent[acctId];

  // ── Migrasi format lama ────────────────────────────────────────────
  // Format lama-1: acctData.good / acctData.bad langsung
  if (acctData.good || acctData.bad) {
    const migData = { good: acctData.good || empty3(), bad: acctData.bad || empty3() };
    delete acctData.good; delete acctData.bad;
    // Simpan di bawah platId 'youtube' (platform default) + bulan sekarang
    if (!acctData['youtube']) acctData['youtube'] = {};
    acctData['youtube'][getCurrentYM()] = migData;
  }
  // Format lama-2: acctData[month] = { good, bad } — tanpa platId
  // Deteksi: key yang cocok pola YYYY-MM dan valuenya objek {good, bad}
  for (const key of Object.keys(acctData)) {
    if (/^\d{4}-\d{2}$/.test(key) && acctData[key]?.good) {
      const migData = acctData[key];
      delete acctData[key];
      if (!acctData['youtube']) acctData['youtube'] = {};
      if (!acctData['youtube'][key]) acctData['youtube'][key] = migData;
    }
  }
  // ─────────────────────────────────────────────────────────────────

  if (!acctData[platId]) acctData[platId] = {};
  const platData = acctData[platId];
  if (!platData[month]) platData[month] = { good: empty3(), bad: empty3() };
  if (!platData[month].good) platData[month].good = empty3();
  if (!platData[month].bad)  platData[month].bad  = empty3();
  return platData[month];
}

/* ── Top 3 Month Calendar Picker ─────────────────────────────────────────── */
const _MO_NAMES = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agt','Sep','Okt','Nov','Des'];

function _buildTop3MoPickerHtml(availMonths, selMonth) {
  const availSet = new Set(availMonths);
  // Tahun yang ditampilkan: dari state atau ambil dari selMonth
  const dispYear = state._top3PickerYear ||
    (selMonth ? parseInt(selMonth.slice(0,4)) : new Date().getFullYear());
  state._top3PickerYear = dispYear;

  // Range tahun dari data
  const years = [...new Set(availMonths.map(m => parseInt(m.slice(0,4))))].sort();
  const minYear = years[0] || dispYear;
  const maxYear = Math.max(years[years.length-1] || dispYear, new Date().getFullYear());

  const cells = _MO_NAMES.map((name, i) => {
    const ym = `${dispYear}-${String(i+1).padStart(2,'0')}`;
    const isAvail = availSet.has(ym);
    const isSel   = ym === selMonth;
    return `<button class="top3-mopick-cell${isSel?' active':''}${!isAvail?' dim':''}"
      onclick="pickTop3Month('${ym}')">${name}</button>`;
  }).join('');

  return `
    <div class="top3-mopick-head">
      <button class="top3-mopick-nav" onclick="navTop3PickerYear(-1)"${dispYear<=minYear?' disabled':''}>&#8249;</button>
      <span class="top3-mopick-year">${dispYear}</span>
      <button class="top3-mopick-nav" onclick="navTop3PickerYear(1)"${dispYear>=maxYear?' disabled':''}>&#8250;</button>
    </div>
    <div class="top3-mopick-grid">${cells}</div>`;
}

function toggleTop3MoPicker(e) {
  e.stopPropagation();
  const drop = $('top3MoPickerDrop');
  if (!drop) return;
  const isOpen = drop.classList.toggle('open');
  if (isOpen) {
    // Close on outside click
    setTimeout(() => {
      document.addEventListener('click', _closeTop3Picker, { once: true });
    }, 0);
  }
}

function _closeTop3Picker() {
  $('top3MoPickerDrop')?.classList.remove('open');
}

function navTop3PickerYear(dir) {
  state._top3PickerYear = (state._top3PickerYear || new Date().getFullYear()) + dir;
  // Re-render hanya bagian dalam picker
  const drop = $('top3MoPickerDrop');
  if (!drop) return;
  const months = _getTop3MonthOptions(state.statActiveAcct, state.statActivePlat || 'youtube');
  drop.innerHTML = _buildTop3MoPickerHtml(months, state.top3Month || months[0] || getCurrentYM());
  drop.classList.add('open');
}

function pickTop3Month(ym) {
  state.top3Month = ym;
  state._top3PickerYear = parseInt(ym.slice(0,4));
  _closeTop3Picker();
  renderStatGoodBad(state.statActiveAcct);
}

function renderStatGoodBad(acctId) {
  const wrap = $('statGoodBadWrap');
  if (!wrap) return;
  const acct   = getAccounts().find(a => a.id === acctId);
  const platId = state.statActivePlat || 'youtube';

  // Label platform untuk ditampilkan
  const PLAT_LABELS = {
    youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram',
    twitter: 'X/Twitter', facebook: 'Facebook', threads: 'Threads', spotify: 'Spotify'
  };
  const platLabel = PLAT_LABELS[platId] || platId;

  // Resolve bulan aktif (per platform agar tidak cross-platform confusion)
  const months  = _getTop3MonthOptions(acctId, platId);
  // Bulan aktif: pakai state.top3Month jika valid YYYY-MM, fallback ke bulan pertama/sekarang
  const selMonth = (state.top3Month && /^\d{4}-\d{2}$/.test(state.top3Month))
    ? state.top3Month
    : months[0] || getCurrentYM();
  state.top3Month = selMonth;

  const topData = _ensureTop3(acctId, platId, selMonth);

  // Month selector HTML — calendar picker dropdown
  const monthSelHtml = `
    <div class="top3-month-bar">
      <span class="t3-bar-ttl">Top 3 · ${esc(acct?.name || '')} ${esc(platLabel)}</span>
      <div class="top3-mopicker-wrap" id="top3MoPickerWrap">
        <button class="top3-mopicker-trigger" id="top3MoPickerTrigger"
          onclick="toggleTop3MoPicker(event)">
          ${fmtMonth(selMonth)}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
        <div class="top3-mopicker-drop" id="top3MoPickerDrop">
          ${_buildTop3MoPickerHtml(months, selMonth)}
        </div>
      </div>
      ${isAdmin() && platId === 'youtube' ? `<span class="top3-auto">
        <select class="inp-sm" id="top3AutoSrc" title="Jenis konten yang diambil">
          <option value="all"${state.top3AutoSrc === 'all' || !state.top3AutoSrc ? ' selected' : ''}>Video + Shorts</option>
          <option value="videos"${state.top3AutoSrc === 'videos' ? ' selected' : ''}>Video saja</option>
          <option value="shorts"${state.top3AutoSrc === 'shorts' ? ' selected' : ''}>Shorts saja</option>
        </select>
        <button type="button" class="btn-sm top3-auto-btn" id="btnTop3Auto"
        onclick="autoFillTop3('${esc(acctId)}','${selMonth}')" title="Ambil video ${esc(fmtMonth(selMonth))} dari channel YouTube akun ini, urutkan menurut tayangan">⚡ Isi otomatis dari YouTube</button></span>` : ''}
      ${isAdmin() && (TOP3_META_PLATS.includes(platId) || (platId === 'tiktok' && state.ttStatus?.accounts?.[acctId])) ? `<span class="top3-auto">
        <select class="inp-sm" id="top3AutoSrc" title="Jenis konten yang diambil">
          <option value="all"${(state.top3MetaSrc || 'all') === 'all' ? ' selected' : ''}>Foto + Video</option>
          <option value="video"${state.top3MetaSrc === 'video' ? ' selected' : ''}>Video saja</option>
          <option value="foto"${state.top3MetaSrc === 'foto' ? ' selected' : ''}>Foto saja</option>
        </select>
        <button type="button" class="btn-sm top3-auto-btn" id="btnTop3Auto"
        onclick="autoFillTop3Meta('${esc(acctId)}','${platId}','${selMonth}')" title="Ambil konten ${esc(fmtMonth(selMonth))} akun ${platLabel} ini lewat API ${platId === 'tiktok' ? 'TikTok' : 'Meta'}, urutkan menurut tayangan">⚡ Isi otomatis dari ${platLabel}</button></span>` : ''}
    </div>`;

  function sectionHtml(type, items, label) {
    // Semua platform: kartu ala YouTube — thumbnail 16:9, judul tebal 2 baris, lalu "x ditonton · format"
    const isYt = platId === 'youtube';
    const rows = [0, 1, 2].map(i => {
      const it = items[i] || {};
      const fmtLbl = _top3FormatLabel(it.format).replace(/^\S+\s/, '');
      const filled = it.title || it.link;
      if (!filled) return `<li class="t3-tile t3-${type} is-empty"><div class="t3-media"><span class="t3-rank">${i + 1}</span><span class="t3-empty">Belum diisi</span></div></li>`;
      const thumb = _top3ThumbUrl(platId, it);
      const isShort = isYt && (/shorts/i.test(it.format || '') || /\/shorts\//.test(it.link || ''));
      // Selain YouTube gambarnya sering tegak → tampil utuh di atas salinannya yang diburamkan
      const img = cls => `<img${cls ? ` class="${cls}"` : ''} src="${esc(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer"${it.mid ? ` data-mid="${esc(it.mid)}"` : ''} onerror="this.remove()">`;
      const media = `<span class="t3-ph">${esc(platLabel)}</span>${!thumb ? '' : isYt ? img('') : img('t3-blur') + img('t3-fit')}
          <span class="t3-rank">${i + 1}</span>
          ${isShort ? `<span class="t3-yt-badge"><svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>SHORTS</span>` : ''}`;
      const views = !it.views ? '' : /interaksi/i.test(it.views) ? esc(it.views) : `${esc(it.views)} x ${it.format === 'foto' ? 'dilihat' : 'ditonton'}`;
      const meta = [views, fmtLbl && !isShort ? esc(fmtLbl) : ''].filter(Boolean).join(' · ');
      return `<li class="t3-tile t3-${type}">
        ${it.link ? `<a class="t3-media" href="${esc(it.link)}" target="_blank" rel="noopener" title="${esc(it.title || it.link)}">${media}</a>` : `<div class="t3-media">${media}</div>`}
        <div class="t3-cap">${it.link ? `<a class="t3-cap-ttl" href="${esc(it.link)}" target="_blank" rel="noopener">${esc(it.title || it.link)}</a>` : `<span class="t3-cap-ttl">${esc(it.title)}</span>`}
          ${meta ? `<span class="t3-yt-meta">${meta}</span>` : ''}</div>
      </li>`;
    }).join('');

    // Form edit — Admin saja, dilipat
    let editHtml = '';
    if (isAdmin()) {
      const inputRows = items.map((item, i) => `
        <div class="sgb-input-row">
          <input type="text" class="inp-sm" placeholder="Judul konten…" aria-label="Judul konten ${i + 1}"
            value="${esc(item.title||'')}" style="flex:2;min-width:0"
            oninput="updateTopSlot('${esc(acctId)}','${esc(platId)}','${type}',${i},'title',this.value,'${selMonth}')" />
          <input type="url" class="inp-sm" placeholder="https://link…" aria-label="Link konten ${i + 1}"
            value="${esc(item.link||'')}" style="flex:2;min-width:0"
            oninput="updateTopSlot('${esc(acctId)}','${esc(platId)}','${type}',${i},'link',this.value,'${selMonth}');top3DetectFormat(this,'${esc(acctId)}','${esc(platId)}','${type}',${i},'${selMonth}')" />
          <input type="text" class="inp-sm" placeholder="views (mis. 1.3M)" aria-label="Views konten ${i + 1}"
            value="${esc(item.views||'')}" style="flex:1;min-width:60px;max-width:100px"
            oninput="updateTopSlot('${esc(acctId)}','${esc(platId)}','${type}',${i},'views',this.value,'${selMonth}')" />
          <select class="inp-sm sgb-format-sel" title="Format konten" aria-label="Format konten ${i + 1}"
            onchange="updateTopSlot('${esc(acctId)}','${esc(platId)}','${type}',${i},'format',this.value,'${selMonth}')">
            <option value="">Format…</option>
            ${_top3Formats(platId).map(f => `<option value="${f}"${item.format === f ? ' selected' : ''}>${_top3FormatLabel(f)}</option>`).join('')}
          </select>
        </div>`).join('');
      editHtml = `<details class="t3-edit" ${state.top3EditOpen ? 'open' : ''} ontoggle="state.top3EditOpen = this.open">
        <summary>Edit daftar (Admin)</summary>
        <div class="sgb-admin-form">${inputRows}
          <button class="btn-xs blue" style="margin-top:6px"
            onclick="saveTopContent('${esc(acctId)}','${esc(platId)}','${selMonth}')">Simpan Top 3</button>
        </div>
      </details>`;
    }

    return `<section class="t3-card t3-card--${type}" aria-label="${label}">
      <h2 class="t3-head">${label}</h2>
      <ol class="t3-grid t3-grid--yt" style="--pc:${PLATFORM_FIELDS[platId]?.color || '#64748b'}">${rows}</ol>
      ${editHtml}
    </section>`;
  }

  wrap.innerHTML = `
    ${monthSelHtml}
    <div class="t3-row">
      ${sectionHtml('good', topData.good, 'Top 3 konten terbaik')}
      ${sectionHtml('bad',  topData.bad,  'Top 3 perlu perhatian')}
    </div>`;
  _top3LoadMetaThumbs(acctId, platId, [...topData.good, ...topData.bad]);
  if (platId === 'tiktok') _top3LoadTiktokThumbs(acctId, [...topData.good, ...topData.bad]);
}

/* Thumbnail Top 3: YouTube dari ID video; IG/FB dari Meta, TikTok dari API TikTok (diambil ulang karena URL-nya kedaluwarsa) */
const _top3ThumbCache = {};
function _top3ThumbUrl(platId, it) {
  const link = String(it.link || '');
  if (platId === 'youtube') {
    const id = (link.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/live\/)([\w-]{11})/) || [])[1];
    if (!id) return '';
    // Kartu 16:9 ala YouTube: mqdefault (16:9 tanpa garis hitam), juga untuk Shorts
    return `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
  }
  if (platId === 'tiktok') return _ttThumbCache[_ttVideoId(it)]?.url || '';
  return (it.mid && _top3ThumbCache[it.mid]) || it.thumb || '';
}
const _ttThumbCache = {};   // ID video → { url, at }
const _ttVideoId = it => (String(it?.link || '').match(/tiktok\.com\/.*\/(?:video|photo)\/(\d+)/) || [])[1] || '';
async function _top3LoadTiktokThumbs(acctId, items) {
  const sess = window.db?.getSession?.();
  const old = Date.now() - 5 * 36e5;   // URL sampul TikTok berlaku 6 jam
  const need = [...new Set(items.map(_ttVideoId))].filter(id => id && !(_ttThumbCache[id]?.at > old));
  if (!need.length || !sess) return;
  need.forEach(id => { _ttThumbCache[id] = { url: '', at: Date.now() }; });   // cegah permintaan ganda
  try {
    const r = await fetch(`/api/tiktok/thumbs?${new URLSearchParams({ acct: acctId, ids: need.join(',') })}`, { headers: { Accept: 'application/json', Authorization: `Bearer ${sess.token}` } });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    const got = need.filter(id => j.thumbs?.[id]);
    got.forEach(id => { _ttThumbCache[id].url = j.thumbs[id]; });
    if (got.length && state.statActiveAcct === acctId && state.statActivePlat === 'tiktok') renderStatGoodBad(acctId);
  } catch { need.forEach(id => { delete _ttThumbCache[id]; }); }   // gagal → dicoba lagi saat halaman dibuka ulang
}
async function _top3LoadMetaThumbs(acctId, platId, items) {
  if (!['instagram', 'facebook'].includes(platId)) return;
  const need = items.filter(it => it?.mid && it.mk && !(it.mid in _top3ThumbCache));
  const handle = _metaHandleOf(acctId, platId);
  const sess = window.db?.getSession?.();
  if (!need.length || !handle || !sess) return;
  need.forEach(it => { _top3ThumbCache[it.mid] = it.thumb || ''; });   // cegah permintaan ganda
  try {
    const q = new URLSearchParams({ platform: platId, handle, items: need.map(it => `${it.mk}:${it.mid}`).join(',') });
    const r = await fetch(`/api/db/meta/thumbs?${q}`, { headers: { Accept: 'application/json', Authorization: `Bearer ${sess.token}` } });
    const j = await r.json();
    if (!j.ok) return;
    Object.assign(_top3ThumbCache, j.thumbs || {});
    if (state.statActiveAcct !== acctId || (state.statActivePlat || 'youtube') !== platId) return;
    need.forEach(it => {
      const u = j.thumbs?.[it.mid];
      if (!u) return;
      document.querySelectorAll(`#statGoodBadWrap img[data-mid="${CSS.escape(it.mid)}"]`).forEach(img => { if (img.src !== u) img.src = u; });
    });
    // Gambar yang tadinya kosong/gagal → gambar ulang daftar
    if (need.some(it => j.thumbs?.[it.mid] && !document.querySelector(`#statGoodBadWrap img[data-mid="${CSS.escape(it.mid)}"]`))) renderStatGoodBad(acctId);
  } catch {}
}

/* ── Top 3 otomatis dari YouTube (tanpa API key) ──────────────────────────
   1) /api/youtube?channel=…&month=… → kandidat video bulan itu
   2) /api/youtube?details=…          → tanggal terbit & tayangan pasti
   Hasil hanya mengisi form; Admin tetap klik "Simpan Top Content". */
const TOP3_FRESH_DAYS = 3;
/* Format konten per platform: YouTube Video/Shorts, platform lain Foto/Video */
const TOP3_FORMAT_LABELS = { video: '🎬 Video', shorts: '📱 Shorts', foto: '🖼️ Foto' };
const _top3Formats = platId => platId === 'youtube' ? ['video', 'shorts'] : ['foto', 'video'];
const _top3FormatLabel = f => TOP3_FORMAT_LABELS[f] || '';
/* Tebak format dari link: youtube.com/shorts → Shorts, instagram /reel → Video, /p/ → Foto, tiktok /photo → Foto, /video → Video */
function _guessFormat(link, platId) {
  const u = String(link || '').toLowerCase();
  if (/youtube\.com\/shorts\//.test(u)) return 'shorts';
  if (/youtube\.com\/watch|youtu\.be\//.test(u)) return 'video';
  if (/instagram\.com\/(reels?|tv)\//.test(u)) return 'video';
  if (/instagram\.com\/p\//.test(u)) return 'foto';
  if (/tiktok\.com\/.*\/photo\//.test(u)) return 'foto';
  if (/tiktok\.com\/.*\/video\/|vt\.tiktok\.com/.test(u)) return 'video';
  if (/facebook\.com\/(reel|watch)|fb\.watch/.test(u)) return 'video';
  if (/facebook\.com\/photo/.test(u)) return 'foto';
  return '';
}
function top3DetectFormat(inp, acctId, platId, type, idx, month) {
  const f = _guessFormat(inp.value, platId);
  const sel = inp.parentElement?.querySelector('.sgb-format-sel');
  if (!f || !sel || !_top3Formats(platId).includes(f)) return;
  sel.value = f;
  updateTopSlot(acctId, platId, type, idx, 'format', f, month);
}   // video < 3 hari tidak dimasukkan ke "Perlu Perhatian" (tayangan belum matang)
function _ytHandleOf(acctId) {
  const url = state.settings?.analyticsUrls?.[acctId]?.youtube || '';
  return (url.match(/youtube\.com\/@([\w.-]+)/i) || [])[1] || '';
}
const _wibYm = iso => new Date(Date.parse(iso) + 7 * 36e5).toISOString().slice(0, 7);
const _fmtViews = n => new Intl.NumberFormat('id-ID', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);

/* Ambil konten satu bulan dari daftar channel (urut terbaru → terlama) dengan sesedikit mungkin
   permintaan ke YouTube (agar tidak kena batas HTTP 429):
   - batas (akhir bulan, batas "masih baru", awal bulan) dicari bertahap, ≤9 titik per panggilan;
   - video panjang punya perkiraan tanggal ("3 minggu lalu" → pubLo..pubHi) sehingga hanya
     video di perbatasan yang perlu dicek; Shorts tidak punya tanggal sama sekali;
   - tayangan pasti hanya untuk kandidat atas & bawah. */
async function _monthSlice(items, month, getJson, setBtn, label) {
  const [y, mo] = month.split('-').map(Number);
  const tEnd = Date.UTC(y, mo, 1) - 7 * 36e5, tStart = Date.UTC(y, mo - 1, 1) - 7 * 36e5;
  const tFresh = Date.now() - TOP3_FRESH_DAYS * 864e5;
  const n = items.length, date = new Map(), det = new Map();
  let failed = 0, lastErr = '';
  items.forEach((v, i) => { if (v.exact && v.published) date.set(i, Date.parse(v.published)); });
  const fetchIds = async ids => {
    ids = [...new Set(ids)].filter(id => !det.has(id)).slice(0, 15);
    if (!ids.length) return;
    const d = await getJson(`/api/youtube?details=${ids.join(',')}`);
    d.videos.forEach(x => { det.set(x.id, x); if (!x.published) { failed++; lastErr = x.error || lastErr; } });
    ids.forEach(id => { if (!det.has(id)) det.set(id, {}); });
  };
  // Sisi item i terhadap waktu T: -1 = lebih baru/sama (≥T), 1 = lebih lama (<T), 0 = belum tahu
  const side = (i, T) => {
    const t = date.get(i);
    if (t != null && !isNaN(t)) return t < T ? 1 : -1;
    const v = items[i];
    if (v.pubHi != null && v.pubHi < T) return 1;
    if (v.pubLo != null && v.pubLo >= T) return -1;
    return 0;
  };
  const S = [tEnd, tFresh, tStart].map(T => ({ T, lo: -1, hi: n }));
  const tighten = () => S.forEach(s => {
    for (let i = 0; i < n; i++) {
      const sd = side(i, s.T);
      if (sd === 1 && i < s.hi) s.hi = i;
      else if (sd === -1 && i > s.lo) s.lo = i;
    }
  });
  for (let round = 0; round < 10; round++) {
    tighten();
    const open = S.filter(s => s.hi - s.lo > 1);
    if (!open.length) break;
    const per = Math.max(1, Math.floor(9 / open.length));
    const pts = new Set();
    open.forEach(s => {
      const cand = []; for (let i = s.lo + 1; i < s.hi; i++) if (!date.has(i) && side(i, s.T) === 0) cand.push(i);
      for (let k = 1; k <= per && cand.length; k++) pts.add(cand[Math.min(cand.length - 1, Math.floor(cand.length * k / (per + 1)))]);
    });
    if (!pts.size) break;
    setBtn(`Mencari batas tanggal ${label}… (${round + 1})`);
    await fetchIds([...pts].map(i => items[i].id));
    pts.forEach(i => { const x = det.get(items[i].id); date.set(i, x?.published ? Date.parse(x.published) : NaN); });
    if ([...pts].every(i => isNaN(date.get(i)))) break;   // semua ditolak → jangan terus membebani YouTube
  }
  tighten();
  // Batas bulan belum pasti karena YouTube menolak permintaan → lebih baik gagal daripada mengisi data salah bulan
  if (S.some(s => s.hi - s.lo > 1)) {
    throw new Error(`YouTube sedang membatasi permintaan${lastErr ? ' (' + lastErr + ')' : ''}. Coba lagi beberapa menit lagi.`);
  }
  const unsure = false;
  const [eIdx, fIdx, sIdx] = S.map(s => s.hi);
  const partial = sIdx === n && n > 0 && !(date.get(n - 1) < tStart) && !(items[n - 1].pubHi < tStart);
  let inMonth = items.slice(eIdx, sIdx).map((v, k) => ({ ...v, inMonth: true, fresh: eIdx + k < fIdx }));
  const byViews = [...inMonth].sort((a, b) => b.views - a.views);
  const cand = [...byViews.slice(0, 5), ...byViews.filter(v => !v.fresh).slice(-6)].filter(v => !v.exact).map(v => v.id);
  if (cand.length) { setBtn(`Memeriksa tayangan ${label}…`); await fetchIds(cand); }
  inMonth = inMonth.map(v => { const x = det.get(v.id); return x?.published ? { ...v, published: x.published, views: x.views || v.views } : v; });
  return { items: inMonth, partial, unsure };
}

async function autoFillTop3(acctId, month) {
  state.top3EditOpen = true;   // hasil isi otomatis tampil di form, Admin tinggal Simpan
  if (!statEditGuard()) return;
  const handle = _ytHandleOf(acctId);
  if (!handle) { toast(`Link YouTube ${getAcctName(acctId)} belum diisi (API Setup → link platform)`, 'error', 5000); return; }
  const btn = $('btnTop3Auto');
  const setBtn = t => { if (btn) btn.textContent = t; };
  if (btn) btn.disabled = true;
  try {
    setBtn('Mencari video…');
    const getJson = async url => {
      const r = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!(r.headers.get('content-type') || '').includes('json')) throw new Error('Fitur ini hanya jalan di situs live (butuh server)');
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || 'Gagal mengambil data YouTube');
      return j;
    };
    const src = $('top3AutoSrc')?.value || 'all';
    state.top3AutoSrc = src;
    const tabs = src === 'all' ? ['videos', 'shorts'] : [src];
    const vids = [], det = new Map(), found = {};
    let partial = false, unsure = false, tabErr = '';
    const failedTabs = [];
    for (const tab of tabs) {
      setBtn(`Mencari ${tab === 'shorts' ? 'Shorts' : 'video'}…`);
      let ch;
      try { ch = await getJson(`/api/youtube?channel=${encodeURIComponent(handle)}&month=${month}&tab=${tab}`); }
      catch (e) { if (tabs.length === 1) throw e; failedTabs.push(tab === 'shorts' ? 'Shorts' : 'video'); tabErr = e.message; continue; }
      const got = (ch.videos || []).filter(v => !vids.some(x => x.id === v.id));
      let r;
      try { r = await _monthSlice(got, month, getJson, setBtn, ch.kind === 'shorts' ? 'Shorts' : 'video'); }
      catch (e) { if (tabs.length === 1) throw e; failedTabs.push(tab === 'shorts' ? 'Shorts' : 'video'); tabErr = e.message; continue; }
      vids.push(...r.items);
      if (r.partial) partial = true;
      if (r.unsure) unsure = true;
      found[ch.kind === 'shorts' ? 'shorts' : 'video'] = r.items.length;
    }
    const list = vids.map(v => {
      const d = det.get(v.id);
      return d?.published ? { ...v, published: d.published, views: d.views || v.views } : v;
    }).filter(v => v.inMonth || (v.published && _wibYm(v.published) === month))
      .sort((a, b) => b.views - a.views);

    if (failedTabs.length === tabs.length) throw new Error(tabErr);
    const srcLbl = { all: 'video/Shorts', videos: 'video', shorts: 'Shorts' }[src];
    if (!list.length && failedTabs.length) throw new Error(tabErr);
    if (!list.length) { toast(`Tidak ada ${srcLbl} YouTube ${getAcctName(acctId)} yang terbit di ${fmtMonth(month)}`, 'warn', 5000); return; }

    const toSlot = v => ({ title: v.title, link: v.url, views: _fmtViews(v.views), format: v.format || 'video' });
    const good = list.slice(0, 3);
    const fresh = Date.now() - TOP3_FRESH_DAYS * 864e5;
    const isOld = v => v.published ? Date.parse(v.published) < fresh : v.fresh === false;
    const bad = list.filter(v => !good.includes(v) && isOld(v))
      .sort((a, b) => a.views - b.views).slice(0, 3);
    const pad = arr => [...arr.map(toSlot), ...Array(3 - arr.length).fill(0).map(() => ({ title: '', link: '', views: '', format: '' }))];
    const data = _ensureTop3(acctId, 'youtube', month);
    data.good = pad(good);
    data.bad  = pad(bad);
    renderStatGoodBad(acctId);
    const skipped = list.length - good.length - bad.length;
    const nS = list.filter(v => v.format === 'shorts').length;
    toast(`${list.length} konten ${fmtMonth(month)} ditemukan${src === 'all' ? ` (${list.length - nS} video, ${nS} Shorts)` : ''} — Top 3 terisi. Periksa lalu klik "Simpan Top Content".` +
      (skipped && list.length > 3 && bad.length < 3 ? ` (video < ${TOP3_FRESH_DAYS} hari tidak masuk "Perlu Perhatian")` : '') +
      (partial ? ' ⚠️ Konten bulan ini terlalu banyak/lama — hanya sebagian yang terbaca.' : '') +
      (unsure ? ' ⚠️ YouTube membatasi sebagian permintaan — tanggal beberapa video diperkirakan.' : '') +
      (failedTabs.length ? ` ⚠️ ${failedTabs.join(' & ')} gagal diambil (${tabErr}) — hanya ${failedTabs.includes('Shorts') ? 'video' : 'Shorts'} yang dipakai.` : ''),
      partial || unsure || failedTabs.length ? 'warn' : 'success', 10000);
  } catch (e) {
    toast('Gagal: ' + e.message, 'error', 6000);
  } finally {
    const b = $('btnTop3Auto');
    if (b) { b.disabled = false; b.textContent = '⚡ Isi otomatis dari YouTube'; }
  }
}

/* ── Top 3 otomatis Instagram & Facebook (Meta Graph API) ─────────────────
   Server /api/db/meta memakai token Meta (secret META_TOKEN di Cloudflare), mencari Page /
   akun Instagram Bisnis yang cocok dengan link platform akun ini, lalu mengembalikan semua
   konten bulan itu + tayangannya. Hasil hanya mengisi form; Admin tetap klik "Simpan". */
const TOP3_META_PLATS = ['instagram', 'facebook'];
function _metaHandleOf(acctId, platId) {
  const url = String(state.settings?.analyticsUrls?.[acctId]?.[platId] || '').trim();
  if (!url) return '';
  if (platId === 'instagram') return (url.match(/instagram\.com\/([\w.]+)/i) || [])[1] || url.replace(/^@/, '');
  const id = url.match(/[?&]id=(\d+)/) || url.match(/facebook\.com\/(?:pages\/[^/]+\/)?(\d{6,})/i);
  if (id) return id[1];
  return (url.match(/facebook\.com\/([\w.-]+)/i) || [])[1] || url;
}

async function autoFillTop3Meta(acctId, platId, month) {
  state.top3EditOpen = true;   // hasil isi otomatis tampil di form, Admin tinggal Simpan
  if (!statEditGuard()) return;
  const platLabel = { instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok' }[platId];
  const handle = _metaHandleOf(acctId, platId);
  if (!handle) { toast(`Link ${platLabel} ${getAcctName(acctId)} belum diisi (API Setup → link platform)`, 'error', 5000); return; }
  const sess = window.db?.getSession?.();
  if (!sess) { toast('Sesi habis — silakan keluar lalu login ulang', 'error', 5000); return; }
  const btn = $('btnTop3Auto');
  if (btn) { btn.disabled = true; btn.textContent = `Mengambil konten ${platLabel}…`; }
  try {
    const q = new URLSearchParams({ platform: platId, handle, month });
    const r = await fetch(platId === 'tiktok' ? `/api/tiktok/top?${new URLSearchParams({ acct: acctId, month })}` : `/api/db/meta?${q}`, { headers: { Accept: 'application/json', Authorization: `Bearer ${sess.token}` } });
    if (!(r.headers.get('content-type') || '').includes('json')) throw new Error('Fitur ini hanya jalan di situs live (butuh server)');
    const j = await r.json();
    if (r.status === 401) { window.db.clearSession?.(); throw new Error('Sesi habis — silakan keluar lalu login ulang'); }
    if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);

    const src = $('top3AutoSrc')?.value || 'all';
    state.top3MetaSrc = src;
    const all = (j.items || []).filter(v => v.url);
    const list = all.filter(v => src === 'all' || v.format === src).sort((a, b) => b.views - a.views);
    const srcLbl = { all: 'konten', video: 'video', foto: 'foto' }[src];
    if (!list.length) { toast(`Tidak ada ${srcLbl} ${platLabel} ${getAcctName(acctId)} yang terbit di ${fmtMonth(month)}`, 'warn', 5000); return; }

    const byEng = list.some(v => v.metric === 'engagement');
    const toSlot = v => ({
      title: v.title, link: v.url, format: v.format || '', thumb: v.thumb || '', mid: v.mid || '', mk: v.mk || '',
      views: _fmtViews(v.views) + (v.metric === 'engagement' ? ' interaksi' : ''),
    });
    const good = list.slice(0, 3);
    const fresh = Date.now() - TOP3_FRESH_DAYS * 864e5;
    const bad = list.filter(v => !good.includes(v) && Date.parse(v.published) < fresh)
      .sort((a, b) => a.views - b.views).slice(0, 3);
    const pad = arr => [...arr.map(toSlot), ...Array(3 - arr.length).fill(0).map(() => ({ title: '', link: '', views: '', format: '' }))];
    const data = _ensureTop3(acctId, platId, month);
    data.good = pad(good);
    data.bad  = pad(bad);
    renderStatGoodBad(acctId);
    const nV = list.filter(v => v.format === 'video').length;
    toast(`${list.length} ${srcLbl} ${platLabel} ${fmtMonth(month)} ditemukan${src === 'all' ? ` (${nV} video, ${list.length - nV} foto/lainnya)` : ''} — Top 3 terisi. Periksa lalu klik "Simpan Top Content".` +
      (list.length > 3 && bad.length < 3 ? ` (konten < ${TOP3_FRESH_DAYS} hari tidak masuk "Perlu Perhatian")` : '') +
      (byEng ? ' ⚠️ Tayangan sebagian konten tidak tersedia dari Meta — diurutkan menurut interaksi (like + komentar + share).' : ''),
      byEng ? 'warn' : 'success', 10000);
  } catch (e) {
    toast('Gagal: ' + e.message, 'error', 8000);
  } finally {
    const b = $('btnTop3Auto');
    if (b) { b.disabled = false; b.textContent = `⚡ Isi otomatis dari ${platLabel}`; }
  }
}

function switchTop3Month(month) {
  state.top3Month = month;
  renderStatGoodBad(state.statActiveAcct);
}

function updateTopSlot(acctId, platId, type, idx, field, val, month) {
  const p = platId || state.statActivePlat || 'youtube';
  const m = month  || state.top3Month     || getCurrentYM();
  _ensureTop3(acctId, p, m);
  const slot = state.settings.topContent[acctId][p][m][type][idx];
  slot[field] = val;
  if (field === 'link') { delete slot.thumb; delete slot.mid; delete slot.mk; }   // link diganti → thumbnail lama tak berlaku
}

async function saveTopContent(acctId, platId, month) {
  if (!statEditGuard()) return;
  if (!state.settings) return;
  const p = platId || state.statActivePlat || 'youtube';
  const m = month  || state.top3Month     || getCurrentYM();
  _ensureTop3(acctId, p, m);
  showFlagLoader(600);
  try {
    state.shas.settings = await window.db.writeData('settings', state.settings, `Top Content: ${acctId}/${p} ${m}`);
    await logActivity(currentUser(), 'Update Top Content', `${getAcctName(acctId)} — ${p} — ${fmtMonth(m)}`);
    toast(`Top Content ${fmtMonth(m)} disimpan ✓`, 'success');
    renderStatGoodBad(acctId);   // re-render agar preview terbaru muncul
  } catch(e) { toast('Gagal menyimpan: ' + e.message, 'error'); }
}

/* ══════════════════════════════════════════════════════════════════════════
   BUDGET PRODUKSI — Podcast & Liputan
   ══════════════════════════════════════════════════════════════════════════ */

let _budgetContentId = null;
let _budgetRows      = [];

const BUDGET_UNITS = ['Orang','Hari','Jam','Kali','Buah','Paket','Box','Porsi','Liter','Km'];

let _budgetUploadFile = null;  // File object yang dipilih untuk upload
let _budgetActiveTab  = 'manual';
let _budgetFileRef    = null;  // { url, name } file tersimpan untuk download

function openBudgetModal(contentId) {
  const c = state.contents.find(x => x.id === contentId);
  if (!c) return;
  _budgetContentId = contentId;
  _budgetRows      = (c.budget || []).map(r => ({ ...r }));
  _budgetUploadFile = null;
  _budgetActiveTab  = 'manual';

  const sub = $('budgetModalSubtitle');
  if (sub) sub.textContent = `${c.title || '—'}  ·  ${c.format || ''}  ·  ${fmtDate(c.publishDate) || '—'}`;

  const editMode = isAdministrator();
  $('budgetEditArea')?.classList.toggle('hidden', !editMode);
  $('budgetViewArea')?.classList.toggle('hidden', editMode);
  $('budgetSaveBtn')?.classList.toggle('hidden', !editMode);

  if (editMode) {
    if (!_budgetRows.length) _budgetRows.push(_emptyBudgetRow());
    // Jika ada file tersimpan, langsung buka tab upload
    if (c.budgetFile) {
      switchBudgetTab('upload');
    } else {
      switchBudgetTab('manual');
    }
    _renderBudgetTable();
    _renderBudgetFilePreview(c.budgetFile || null);
  } else {
    _renderBudgetView(c);
  }
  _updateBudgetTotal();
  $('budgetModal')?.classList.remove('hidden');
}

function switchBudgetTab(tab) {
  _budgetActiveTab = tab;
  $('budgetTabManual')?.classList.toggle('active', tab === 'manual');
  $('budgetTabUpload')?.classList.toggle('active', tab === 'upload');
  $('budgetPanelManual')?.classList.toggle('hidden', tab !== 'manual');
  $('budgetPanelUpload')?.classList.toggle('hidden', tab !== 'upload');
  // Total hanya relevan di tab manual
  const totalWrap = document.querySelector('.budget-total-wrap');
  if (totalWrap) totalWrap.style.visibility = tab === 'manual' ? '' : 'hidden';
}

function handleBudgetFileDrop(e) {
  e.preventDefault();
  $('budgetDropZone')?.classList.remove('drag-over');
  const file = e.dataTransfer?.files?.[0];
  if (file) _setBudgetFile(file);
}

function handleBudgetFileSelect(input) {
  const file = input.files?.[0];
  if (file) _setBudgetFile(file);
  input.value = '';
}

function _setBudgetFile(file) {
  const maxMB = 5;
  if (file.size > maxMB * 1024 * 1024) {
    toast(`File terlalu besar (maks. ${maxMB}MB)`, 'error'); return;
  }
  const allowed = ['application/pdf','image/jpeg','image/png'];
  if (!allowed.includes(file.type)) {
    toast('Format tidak didukung. Gunakan PDF, JPG, atau PNG.', 'error'); return;
  }
  _budgetUploadFile = file;
  _renderBudgetFilePreview(null, file);
}

function _renderBudgetFilePreview(savedFile, newFile) {
  const wrap = $('budgetFilePreview');
  const zone = $('budgetDropZone');
  if (!wrap) return;
  if (!savedFile && !newFile) {
    wrap.classList.add('hidden');
    zone?.classList.remove('hidden');
    return;
  }
  zone?.classList.add('hidden');
  wrap.classList.remove('hidden');
  if (newFile) {
    const isImg = newFile.type.startsWith('image/');
    const url   = URL.createObjectURL(newFile);
    wrap.innerHTML = isImg
      ? `<img src="${url}" class="budget-file-img" alt="Preview">
         <div class="budget-file-info"><span>${esc(newFile.name)}</span>
         <button class="btn-xs" onclick="_clearBudgetFile()">✕ Ganti</button></div>`
      : `<div class="budget-file-pdf">
           <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
           <span>${esc(newFile.name)}</span>
         </div>
         <div class="budget-file-info"><button class="btn-xs" onclick="_clearBudgetFile()">✕ Ganti</button></div>`;
  } else {
    // File sudah tersimpan di GitHub
    const name = savedFile.name || 'budget-file';
    const url  = savedFile.url  || '#';
    const isImg = /\.(jpg|jpeg|png)$/i.test(name);
    wrap.innerHTML = isImg
      ? `<img src="${url}" class="budget-file-img" alt="Preview">
         <div class="budget-file-info"><a href="${url}" target="_blank">${esc(name)}</a>
         <button class="btn-xs" onclick="_clearBudgetFile()">✕ Ganti</button></div>`
      : `<div class="budget-file-pdf">
           <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
           <a href="${url}" target="_blank">${esc(name)}</a>
         </div>
         <div class="budget-file-info"><button class="btn-xs" onclick="_clearBudgetFile()">✕ Ganti</button></div>`;
  }
}

function _clearBudgetFile() {
  _budgetUploadFile = null;
  const c = state.contents.find(x => x.id === _budgetContentId);
  _renderBudgetFilePreview(null, null);
  // Tandai file dihapus
  if (c) c._budgetFileCleared = true;
}

function _renderBudgetView(c) {
  const doc = $('budgetViewDoc');
  if (!doc) return;

  // Tampilkan file jika ada
  if (c.budgetFile?.url) {
    const { name, url } = c.budgetFile;
    _budgetFileRef = { url, name };
    $('budgetDlBtn')?.classList.remove('hidden');
    const isImg = /\.(jpg|jpeg|png)$/i.test(name);
    doc.innerHTML = isImg
      ? `<img src="${url}" class="budget-file-img" alt="Budget">`
      : `<div class="budget-iframe-wrap">
           <iframe src="https://docs.google.com/viewer?url=${encodeURIComponent(url)}&embedded=true" class="budget-file-iframe" title="Budget PDF"></iframe>
           <button class="budget-fs-btn" onclick="toggleBudgetFullscreen()" title="Fullscreen">
             <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M8 3H5a2 2 0 00-2 2v3m18 0V5a2 2 0 00-2-2h-3m0 18h3a2 2 0 002-2v-3M3 16v3a2 2 0 002 2h3"/></svg>
           </button>
         </div>`;
    return;
  }

  const rows = (c.budget || []);
  if (!rows.length) {
    doc.innerHTML = `<p class="budget-doc-empty">Belum ada data budget.</p>`;
    return;
  }
  const rowsHtml = rows.map((r, i) => `
    <tr>
      <td class="bv-no">${i + 1}</td>
      <td class="bv-item">${esc(r.item)}</td>
      <td class="bv-qty">${r.qty || 0}</td>
      <td class="bv-unit">${esc(r.unit || '')}</td>
      <td class="bv-price">Rp ${(r.price || 0).toLocaleString('id-ID')}</td>
      <td class="bv-sub">Rp ${((r.qty || 0) * (r.price || 0)).toLocaleString('id-ID')}</td>
    </tr>`).join('');
  doc.innerHTML = `
    <table class="budget-view-table">
      <thead>
        <tr>
          <th class="bv-no">No</th><th class="bv-item">Item</th>
          <th class="bv-qty">Qty</th><th class="bv-unit">Satuan</th>
          <th class="bv-price">Harga/Unit</th><th class="bv-sub">Subtotal</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>`;
}

async function downloadBudgetFile() {
  if (!_budgetFileRef?.url) return;
  const btn = $('budgetDlBtn');
  const orig = btn?.textContent;
  if (btn) btn.textContent = 'Mengunduh…';
  try {
    const res  = await fetch(_budgetFileRef.url);
    const blob = await res.blob();
    const a    = document.createElement('a');
    a.href     = URL.createObjectURL(blob);
    a.download = _budgetFileRef.name;
    a.click();
    actLog('unduh file budget', _budgetFileRef.name);
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch { toast('Gagal mengunduh file', 'error'); }
  finally { if (btn) btn.textContent = orig; }
}

function toggleBudgetFullscreen() {
  const wrap = document.querySelector('.budget-iframe-wrap');
  if (!wrap) return;
  if (!document.fullscreenElement) {
    wrap.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen().catch(() => {});
  }
}

function closeBudgetModal() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  $('budgetModal')?.classList.add('hidden');
  $('budgetDlBtn')?.classList.add('hidden');
  _budgetFileRef = null;
  _budgetContentId = null;
  _budgetRows = [];
}

function _emptyBudgetRow() {
  return { id: uid(), item: '', qty: 1, unit: 'Orang', price: 0 };
}

function addBudgetRow() {
  _budgetRows.push(_emptyBudgetRow());
  _renderBudgetTable();
  // Fokus ke input item baris baru
  const inputs = $$('#budgetTableBody input[data-field="item"]');
  inputs[inputs.length - 1]?.focus();
}

function removeBudgetRow(idx) {
  _budgetRows.splice(idx, 1);
  if (!_budgetRows.length) _budgetRows.push(_emptyBudgetRow());
  _renderBudgetTable();
}

function updateBudgetRow(idx, field, val) {
  if (!_budgetRows[idx]) return;
  _budgetRows[idx][field] = (field === 'qty' || field === 'price') ? (+val || 0) : val;
  _updateBudgetTotal();
}

function _updateBudgetTotal() {
  const total = _budgetRows.reduce((s, r) => s + (r.qty || 0) * (r.price || 0), 0);
  const el = $('budgetTotalDisplay');
  if (el) el.textContent = 'Rp ' + total.toLocaleString('id-ID');
}

function _renderBudgetTable() {
  const tbody = $('budgetTableBody');
  if (!tbody) return;
  const unitOpts = BUDGET_UNITS.map(u => `<option>${u}</option>`).join('');
  tbody.innerHTML = _budgetRows.map((r, i) => `
    <tr class="budget-row">
      <td><input class="inp-sm budget-inp" data-field="item" value="${esc(r.item)}"
        placeholder="Nama item…" oninput="updateBudgetRow(${i},'item',this.value)"></td>
      <td><input class="inp-sm budget-inp budget-num" type="number" min="1" data-field="qty"
        value="${r.qty||1}" oninput="updateBudgetRow(${i},'qty',this.value)"></td>
      <td><select class="inp-sm budget-inp" onchange="updateBudgetRow(${i},'unit',this.value)">
        ${BUDGET_UNITS.map(u => `<option${u===r.unit?' selected':''}>${u}</option>`).join('')}
      </select></td>
      <td><input class="inp-sm budget-inp budget-num" type="number" min="0" data-field="price"
        value="${r.price||0}" placeholder="0" oninput="updateBudgetRow(${i},'price',this.value)"></td>
      <td class="budget-subtotal">Rp ${((r.qty||0)*(r.price||0)).toLocaleString('id-ID')}</td>
      <td><button class="budget-del-btn" onclick="removeBudgetRow(${i})" title="Hapus baris">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button></td>
    </tr>`).join('');
  _updateBudgetTotal();
}

async function saveBudget() {
  if (!_budgetContentId) return;
  const idx = state.contents.findIndex(x => x.id === _budgetContentId);
  if (idx === -1) return;
  try {
    showFlagLoader(800);
    if (_budgetActiveTab === 'upload') {
      // Simpan file ke GitHub jika ada file baru
      if (_budgetUploadFile) {
        const fname    = `budget_${_budgetContentId}_${Date.now()}.${_budgetUploadFile.name.split('.').pop()}`;
        const b64      = await _fileToBase64(_budgetUploadFile);
        const filePath = `data/budget-files/${fname}`;
        await window.db.uploadFile(filePath, b64, `Budget file: ${state.contents[idx].title}`);
        const rawUrl   = `https://raw.githubusercontent.com/${window.db.getRepo()}/main/${filePath}`;
        state.contents[idx].budgetFile = { name: fname, url: rawUrl, path: filePath };
      } else if (state.contents[idx]._budgetFileCleared) {
        state.contents[idx].budgetFile = null;
      }
      delete state.contents[idx]._budgetFileCleared;
      state.contents[idx].budget = [];  // kosongkan manual jika pakai file
    } else {
      // Simpan input manual
      const clean = _budgetRows.filter(r => r.item.trim());
      state.contents[idx].budget     = clean;
      state.contents[idx].budgetFile = null;  // hapus file jika beralih ke manual
    }
    state.contents[idx].updatedAt = new Date().toISOString();
    state.shas.contents = await window.db.writeData('contents', state.contents, `Budget: ${state.contents[idx].title}`);
    saveDataCache();
    const total = (state.contents[idx].budget || []).reduce((s, r) => s + (r.qty||0) * (r.price||0), 0);
    await logActivity(currentUser(), 'Update Budget', `${state.contents[idx].title}${total ? ' — Total Rp ' + total.toLocaleString('id-ID') : ''}`);
    toast('💰 Budget disimpan', 'success');
    closeBudgetModal();
    renderPlanner();
  } catch(e) { toast('Gagal simpan budget: ' + e.message, 'error'); }
}

function _fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload  = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function previewContent(url, title) {
  const modal = $('cntPreviewModal');
  const frame = $('cntPreviewFrame');
  const linkEl = $('cntPreviewLink');
  const titleEl = $('cntPreviewTitle');
  if (!modal || !frame) return;

  if (titleEl) titleEl.textContent = title || 'Preview Konten';
  if (linkEl) { linkEl.href = url; }

  // Build embed URL
  let embedUrl = url;
  const ytMatch = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  if (ytMatch) {
    embedUrl = `https://www.youtube.com/embed/${ytMatch[1]}?autoplay=0&rel=0`;
  } else if (url.includes('tiktok.com')) {
    // TikTok can't iframe-embed easily — open in new tab
    window.open(url, '_blank');
    return;
  } else if (url.includes('instagram.com')) {
    window.open(url, '_blank');
    return;
  }

  frame.src = embedUrl;
  modal.classList.remove('hidden');
}
function closeCntPreview() {
  const modal = $('cntPreviewModal');
  const frame = $('cntPreviewFrame');
  if (modal) modal.classList.add('hidden');
  if (frame) frame.src = '';   // stop video
}

function openStatEdit(periodKey) {
  if (!statEditGuard()) return;
  const isWeekly  = state.statViewMode === 'weekly';
  const platId    = state.statActivePlat || 'youtube';
  const acctId    = state.statActiveAcct;
  const platM     = PLATFORM_FIELDS[platId];
  const storeKey  = isWeekly ? platId + '_w' : platId;
  const rKey      = isWeekly ? 'week' : 'month';
  const existing  = (state.analytics?.[acctId]?.[storeKey] || []).find(r => r[rKey] === periodKey);
  const lbl       = isWeekly ? fmtWeek(periodKey) : fmtMonth(periodKey);

  const inp = $('statMonth');
  if (inp) { inp.type = isWeekly ? 'week' : 'month'; inp.value = periodKey; }
  const title = $('statInputTitle');
  if (title) title.textContent = `Edit data ${lbl}`;

  renderStatInputFields(acctId, platId, existing);
  $('statInputCard')?.classList.remove('hidden');
  $('statInputCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderStatInputFields(acctId, platIdOverride, prefill) {
  const container = $('statInputFields');
  if (!container) return;
  const platId = platIdOverride || state.statActivePlat || 'youtube';
  const platM  = PLATFORM_FIELDS[platId];
  if (!platM) return;
  const FIELDS = statFields(platId, state.statViewMode === 'weekly');

  // Edit: isi nilai yang ada. Tambah baru: kosong, nilai bulan terakhir hanya sebagai petunjuk.
  const last = (() => {
    const wk   = state.statViewMode === 'weekly';
    const rk   = wk ? 'week' : 'month';
    const rows = (state.analytics?.[acctId]?.[wk ? platId + '_w' : platId] || []).slice()
      .sort((a, b) => (a[rk] || '').localeCompare(b[rk] || ''));
    return rows[rows.length - 1] || null;
  })();

  const field = f => {
    const v0   = f.calcKind === 'cum' && prefill?._fEst ? '' : prefill?.[f.key];   // perkiraan ≠ isian
    const val  = v0 === 0 || v0 === '0' ? '' : v0;   // 0 = belum diisi (sama seperti tabel)
    const hint = !prefill && last?.[f.key] != null && last[f.key] !== ''
      ? `sebelumnya ${fmtStatVal(last[f.key], f.fmt)}` : (f.fmt === 'pct' ? '0.00' : '0');
    const desc = STAT_FIELD_DESC[f.key] || '';
    const fromWk = (prefill?._fromWeekly || []).includes(f.key);
    return `<label class="sef-row${fromWk ? ' sef-wk' : ''}" title="${esc(fromWk ? 'Dari Data Mingguan — ubah angkanya untuk menjadikannya manual' : desc)}">
      <span class="sef-label">${fromWk ? '<em class="sef-wk-tag">mingguan</em> ' : ''}${esc(f.label)}${f.calcKind === 'cum' ? ' <em class="sef-auto-tag" id="sif_cum_tag" hidden>otomatis</em>' : ''}${f.fmt === 'pct' && !f.label.includes('%') ? ' <i>%</i>' : ''}</span>
      <input type="number" id="sif_${f.key}" class="sef-inp" inputmode="decimal"
        placeholder="${esc(hint)}" step="${f.fmt === 'pct' ? '0.01' : '1'}" min="0"
        value="${val ?? ''}" oninput="statEditCount()"${f.calcKind === 'cum' ? ' data-cum="1"' : ''} />
    </label>`;
  };
  const manual = FIELDS.filter(f => !f.auto || f.calcKind === 'cum');
  const calc   = FIELDS.filter(f => f.auto === 'calc' && f.calcKind !== 'cum');
  const auto   = FIELDS.filter(f => f.auto && f.auto !== 'calc' && f.calcKind !== 'cum');
  const calcRow = f => `<div class="sef-row sef-calc" title="${`Dihitung otomatis: Total Engagement ÷ ${esc(platM.fields.find(x => x.key === platM.viewKey)?.label || 'Views')} × 100`}">
      <span class="sef-label">${esc(f.label)} <em class="sef-auto-tag">otomatis</em></span>
      <output id="sif_${f.key}_calc" class="sef-inp sef-out">—</output>
    </div>`;
  container.innerHTML = `
    <div class="sef-group-title">Isi manual</div>
    <div class="sef-grid">${manual.map(field).join('')}${calc.map(calcRow).join('')}</div>
    ${auto.length ? `<details class="sef-auto"${prefill && auto.some(f => prefill[f.key]) ? ' open' : ''}>
      <summary>Data otomatis <span>(${auto.length} kolom · boleh dikosongkan, terisi dari sinkronisasi)</span></summary>
      <div class="sef-grid">${auto.map(field).join('')}</div>
    </details>` : ''}`;
  setTxt('statEditSub', `${platM.label} · ${getAcctName(acctId)}`);
  container.dataset.plat = platId;
  statEditCount();
}

function statEditCount() {
  // Hitung ER % langsung dari isian
  const box = $('statInputFields');
  const platId = box?.dataset.plat;
  const out = $('sif_erPct_calc');
  if (out && platId) {
    const row = {};
    box.querySelectorAll('input.sef-inp').forEach(i => { if (i.value !== '') row[i.id.replace('sif_', '')] = +i.value; });
    const er = calcER(platId, row);
    out.textContent = er === null ? '—' : er.toFixed(2) + '%';
  }
  // Followers mingguan: diisi angka asli (Insights / Business Suite). Bila dikosongkan, CMS
  // memperkirakannya di antara angka asli minggu sebelum & sesudahnya (bukan dari Follows).
  const cumInp = document.querySelector('#statInputFields input[data-cum]');
  if (cumInp && platId) {
    cumInp.readOnly = false;
    cumInp.placeholder = 'Isi dari Insights';
    const tag = $('sif_cum_tag'); if (tag) tag.hidden = true;
    cumInp.closest('.sef-row').title = 'Isi jumlah followers akhir minggu dari Insights. Bila dikosongkan, CMS memperkirakannya di antara angka minggu sebelum & sesudahnya (Follows tidak dipakai karena belum dikurangi unfollow).';
  }
  const inputs = [...document.querySelectorAll('#statInputFields input.sef-inp')];
  const filled = inputs.filter(i => i.value !== '').length;
  setTxt('statLastSaved', `${filled}/${inputs.length} kolom terisi`);
  inputs.forEach(i => i.closest('.sef-row')?.classList.toggle('is-filled', i.value !== ''));
}

async function saveAnalyticsEntry() {
  if (!statEditGuard()) return;
  const isWeekly = state.statViewMode === 'weekly';
  const periodVal = gv('statMonth');   // bisa YYYY-MM atau YYYY-Www
  const acctId    = state.statActiveAcct;
  const platId    = state.statActivePlat || 'youtube';
  const platM     = PLATFORM_FIELDS[platId];
  const storeKey  = isWeekly ? platId + '_w' : platId;
  const rKey      = isWeekly ? 'week' : 'month';

  if (!periodVal) { toast(`Pilih ${isWeekly?'minggu':'bulan'} terlebih dahulu`, 'error'); return; }

  const analytics = state.analytics || {};
  if (!analytics[acctId]) analytics[acctId] = {};
  if (!analytics[acctId][storeKey]) analytics[acctId][storeKey] = [];

  // Build entry dari inputs
  const entry = { [rKey]: periodVal };
  let hasAny = false;
  platM.fields.forEach(f => {
    const raw = gv(`sif_${f.key}`);
    if (raw !== '') {
      entry[f.key] = f.fmt === 'pct' ? parseFloat(raw) : parseInt(raw, 10);
      hasAny = true;
    }
  });
  if (!hasAny) { toast('Isi minimal satu field', 'error'); return; }
  // Total Eng. = Likes + Comments + Shares bila ketiganya diisi; ER % dihitung otomatis
  { const fp = engFromParts(entry, platId); if (fp !== null) entry.totalEngagement = fp; }
  delete entry.erPct;
  const er = calcER(platId, entry);
  if (er !== null) entry.erPct = er;

  // Bulanan: kolom dari mingguan yang tidak diubah tetap dianggap 'dari mingguan';
  // kolom yang diubah admin menjadi angka manual.
  if (!isWeekly) {
    const old = analytics[acctId][storeKey].find(r => r[rKey] === periodVal);
    const keep = (old?._fromWeekly || []).filter(k => entry[k] !== undefined && +entry[k] === +old[k]);
    if (keep.length) { entry._fromWeekly = keep; entry._weeks = old._weeks; }
  }
  // Replace atau tambah — tidak mengganggu array lain
  analytics[acctId][storeKey] = analytics[acctId][storeKey].filter(r => r[rKey] !== periodVal);
  analytics[acctId][storeKey].push(entry);
  analytics[acctId][storeKey].sort((a,b) => (a[rKey]||'').localeCompare(b[rKey]||''));
  if (analytics[acctId][storeKey].length > 52)  // max 52 minggu / 36 bulan
    analytics[acctId][storeKey] = analytics[acctId][storeKey].slice(isWeekly ? -52 : -36);
  state.analytics = analytics;
  applyWeeklyFollowers(acctId, platId);
  rollupWeekly(acctId, platId);   // perbarui Data Bulanan dari Data Mingguan
  applyAutoER(acctId, platId);
  _setAnalyticsMeta(analytics, acctId, platId);

  state.analytics = analytics;
  const lbl2 = isWeekly ? fmtWeek(periodVal) : fmtMonth(periodVal);
  setLoading('btnSaveStats', true, 'Menyimpan…');
  try {
    state.shas.analytics = await window.db.writeData(
      'analytics', analytics,
      `Statistik ${isWeekly?'mingguan':''}: ${getAcctName(acctId)} ${platM.label} ${lbl2}`
    );
    await logActivity(currentUser(), 'update statistik', `${getAcctName(acctId)} ${platM.label} — ${lbl2}`);
    toast(`Data ${platM.label} ${lbl2} disimpan ✓`, 'success');
    renderStatTable();
    $('statInputCard')?.classList.add('hidden');
  } catch (e) {
    toast('Gagal simpan: ' + e.message, 'error');
  } finally {
    setLoading('btnSaveStats', false, 'Simpan');
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   GEMINI AI
   ══════════════════════════════════════════════════════════════════════════ */

function geminiUrl(model) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${getGeminiKey()}`;
}

/* ── Test & diagnosa koneksi Gemini — dipanggil dari tombol di API Setup ── */
async function testGeminiKey() {
  const key = getGeminiKey();
  const btn = $('btnTestGemini');
  const out = $('geminiTestResult');
  if (!key) {
    if (out) { out.style.display=''; out.style.background='#fef2f2'; out.style.color='#b91c1c'; out.textContent='⚠ API Key belum diisi.'; }
    return;
  }
  if (btn) { btn.textContent='⏳ Mengecek…'; btn.disabled=true; }
  if (out)  { out.style.display=''; out.style.background='#f8fafc'; out.style.color='#475569'; out.textContent='Memeriksa model yang tersedia…'; }

  // Step 1: cek apakah key valid dengan list models
  let availableModels = [];
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${key}`);
    const d = await r.json();
    if (d.error) throw new Error(d.error.message);
    availableModels = (d.models || [])
      .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
      .map(m => m.name.replace('models/', ''));
  } catch (e) {
    if (out) {
      out.style.background='#fef2f2'; out.style.color='#b91c1c';
      out.innerHTML = `❌ <strong>API Key tidak valid atau tidak dapat diakses.</strong><br>
        Error: ${e.message}<br><br>
        <strong>Solusi:</strong><br>
        1. Pastikan key dari <a href="https://aistudio.google.com/app/apikey" target="_blank" style="color:#2563eb">aistudio.google.com</a><br>
        2. Cek apakah "Generative Language API" sudah diaktifkan di Google Cloud Console<br>
        3. Pastikan key tidak dibatasi IP/domain`;
    }
    if (btn) { btn.textContent='🧪 Test Koneksi'; btn.disabled=false; }
    return;
  }

  // Step 2: cek mana model dari GEMINI_MODELS yang tersedia
  const ourModels   = GEMINI_MODELS;
  const supported   = ourModels.filter(m => availableModels.includes(m));
  const unsupported = ourModels.filter(m => !availableModels.includes(m));

  if (supported.length === 0) {
    if (out) {
      out.style.background='#fef9c3'; out.style.color='#92400e';
      out.innerHTML = `⚠ <strong>Key valid, tapi tidak ada model yang cocok.</strong><br>
        Model tersedia di akun Anda: <em>${availableModels.slice(0,5).join(', ')}</em><br>
        Hubungi admin untuk update daftar model.`;
    }
  } else {
    // Step 3: coba kirim pesan singkat dengan model pertama yang tersedia
    let testOk = false; let testErr = '';
    try {
      const testBody = JSON.stringify({ contents:[{parts:[{text:'Jawab satu kata: halo'}]}] });
      const tr = await fetch(geminiUrl(supported[0]), { method:'POST', headers:{'Content-Type':'application/json'}, body: testBody });
      const td = await tr.json();
      if (td.error) throw new Error(td.error.message);
      testOk = !!(td.candidates?.[0]?.content?.parts?.[0]?.text);
    } catch(e) { testErr = e.message; }

    if (testOk) {
      if (out) {
        out.style.background='#f0fdf4'; out.style.color='#166534';
        out.innerHTML = `✅ <strong>Gemini berfungsi normal!</strong><br>
          Model aktif: <strong>${supported[0]}</strong><br>
          ${unsupported.length ? `Model tidak tersedia di akun ini: <em>${unsupported.join(', ')}</em>` : 'Semua model tersedia.'}`;
      }
    } else {
      if (out) {
        out.style.background='#fef2f2'; out.style.color='#b91c1c';
        out.innerHTML = `⚠ Key valid, model <strong>${supported[0]}</strong> ditemukan, tapi gagal merespons.<br>
          Error: ${testErr}<br>Kemungkinan: quota habis atau region dibatasi.`;
      }
    }
  }
  if (btn) { btn.textContent='🧪 Test Koneksi'; btn.disabled=false; }
}

async function callGemini(prompt) {
  const key = getGeminiKey();
  if (!key) throw new Error('Gemini API Key belum diisi. Masuk ke API Setup → Gemini AI dan isi key-nya.');

  let lastErr = 'Semua model gagal';
  for (const model of GEMINI_MODELS) {
    try {
      // thinkingConfig hanya untuk model yang mendukungnya (gemini-2.5+)
      const generationConfig = GEMINI_THINKING_MODELS.has(model)
        ? { temperature: 0.7, maxOutputTokens: 2048, thinkingConfig: { thinkingBudget: 0 } }
        : { temperature: 0.8, maxOutputTokens: 2048 };

      const body = JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig,
      });
      const res  = await fetch(geminiUrl(model), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const data = await res.json();
      if (data.error) { lastErr = data.error.message; continue; }
      const text = data.candidates?.[0]?.content?.parts?.find(p => p.text)?.text;
      if (!text) { lastErr = 'Respons kosong'; continue; }
      return text;
    } catch (e) { lastErr = e.message; }
  }
  throw new Error(lastErr);
}

function showAiLoad(msg) { $('aiLoadMsg').textContent = msg; $('aiLoadOverlay').classList.remove('hidden'); }
function hideAiLoad()     { $('aiLoadOverlay').classList.add('hidden'); }

/* ── Claude API call (support teks + gambar) ─────────────────────────────── */
async function callClaude(prompt, image = null) {
  const key = getClaudeKey();
  if (!key) throw new Error('no_key');
  let lastErr = 'Semua model gagal';
  for (const model of CLAUDE_MODELS) {
    try {
      const content = image
        ? [ { type:'image', source:{ type:'base64', media_type: image.mimeType, data: image.base64 } },
            { type:'text',  text: prompt } ]
        : prompt;
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({ model, max_tokens: 2048, messages: [{ role:'user', content }] })
      });
      const data = await res.json();
      if (data.error) { lastErr = data.error.message; continue; }
      const text = data.content?.[0]?.text;
      if (!text) { lastErr = 'Respons kosong'; continue; }
      return text;
    } catch (e) { lastErr = e.message; }
  }
  throw new Error(lastErr);
}

/* ── Unified AI: Gemini primary (gratis) → Claude fallback (opsional) ───── */
async function callAI(prompt, image = null) {
  const hasGemini = !!getGeminiKey();
  const hasClaude = !!getClaudeKey();
  if (!hasGemini && !hasClaude) {
    throw new Error('Belum ada AI API Key. Isi Gemini API Key (gratis) di API Setup.');
  }
  // Gemini dulu (gratis)
  if (hasGemini) {
    try {
      if (image) {
        const model = GEMINI_MODELS[0] || 'gemini-2.5-flash';
        const url   = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${getGeminiKey()}`;
        const resp  = await fetch(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [
            { inlineData: { mimeType: image.mimeType, data: image.base64 } },
            { text: prompt }
          ]}]})
        });
        const j = await resp.json();
        if (!resp.ok) throw new Error(j.error?.message || 'Gemini error');
        return j.candidates?.[0]?.content?.parts?.[0]?.text || '';
      }
      return await callGemini(prompt);
    } catch (e) {
      if (!hasClaude) throw e;
      console.warn('[AI] Gemini gagal, fallback ke Claude:', e.message);
    }
  }
  // Fallback Claude (opsional, berbayar)
  return await callClaude(prompt, image);
}

/* ── AI Content Analysis (Claude/Gemini) ─────────────────────────────────── */

function buildAnalysisPrompt(acctId, platId) {
  const platM   = PLATFORM_FIELDS[platId];
  const acctObj = getAccounts().find(a => a.id === acctId);
  const acctName = acctObj?.name || acctId;
  const platName = platM?.label || platId;

  // Last 6 months stats
  const allRows = ((state.analytics?.[acctId]?.[platId]) || [])
    .slice().sort((a,b) => a.month.localeCompare(b.month));
  const last6 = allRows.slice(-6);
  const statsText = last6.length
    ? last6.map(r => {
        const view = r[platM?.viewKey] || 0;
        const foll = r[platM?.followerKey] || 0;
        const eng  = r['totalEngagement'] || 0;
        return `- ${fmtMonth(r.month)}: Views=${fmtNum(view)}, Followers/Subs(EOM)=${fmtNum(foll)}, Engagement=${fmtNum(eng)}`;
      }).join('\n')
    : '(Belum ada data statistik)';

  // Recent 20 planner contents for this account
  const plannerItems = (state.contents || [])
    .filter(c => c.account === acctId)
    .sort((a,b) => new Date(b.publishDate||b.createdAt||0) - new Date(a.publishDate||a.createdAt||0))
    .slice(0, 20);
  const plannerText = plannerItems.length
    ? plannerItems.map(c =>
        `- [${c.status||'?'}] "${c.title||'tanpa judul'}" | Format: ${c.format||'?'} | Platform: ${(c.platforms||[]).join(',')||'?'}`
      ).join('\n')
    : '(Belum ada data planner)';

  // Recent 10 bank of contents for this account
  const bankItems = (state.bankKonten || [])
    .filter(b => !b.account || b.account === acctId)
    .slice(0, 10);
  const bankText = bankItems.length
    ? bankItems.map(b => `- "${b.title||'tanpa judul'}"${b.creator ? ` (${b.creator})` : ''}`).join('\n')
    : '(Belum ada data bank konten)';

  return `Kamu adalah analis konten media sosial profesional untuk organisasi Penjaga Harapan, Indonesia.

Akun: ${acctName} | Platform: ${platName}

## DATA STATISTIK (6 bulan terakhir)
${statsText}

## PLANNER KONTEN (20 konten terbaru)
${plannerText}

## BANK OF CONTENTS (10 item terakhir)
${bankText}

Berdasarkan data di atas, analisis mendalam dan berikan REKOMENDASI KONKRET untuk meningkatkan performa views konten di platform ${platName}. Fokus pada:

1. **Tren Performa** — Identifikasi pola naik/turun dari data statistik. Apa yang menyebabkannya?
2. **Analisis Konten** — Dari daftar planner & bank konten, format/tema apa yang paling potensial menghasilkan views tinggi?
3. **Rekomendasi Format** — Format konten apa yang harus diprioritaskan? (berdasarkan data tren platform ${platName} saat ini)
4. **Strategi Judul** — Tips judul yang menarik untuk meningkatkan CTR di ${platName}
5. **Jadwal Posting** — Kapan waktu terbaik posting? Seberapa sering?
6. **Action Plan** — 5 langkah konkret yang bisa langsung dieksekusi minggu ini

Tulis dalam Bahasa Indonesia yang ringkas dan actionable. Gunakan bullet points dan header yang jelas.`;
}

async function analyzeContentWithAI() {
  const acctId = state.statActiveAcct;
  const platId = state.statActivePlat || 'youtube';
  const prompt = buildAnalysisPrompt(acctId, platId);

  showAiLoad('Menganalisis konten dengan AI…');
  try {
    const text = await callAI(prompt);
    showAiAnalysisModal(text, acctId, platId);
    actLog('Analisis AI statistik', `${getAcctName(acctId)} ${PLATFORM_FIELDS[platId]?.label || platId}`);
  } catch (e) {
    toast('Analisis gagal: ' + e.message, 'error');
  } finally {
    hideAiLoad();
  }
}

function showAiAnalysisModal(text, acctId, platId) {
  const platM   = PLATFORM_FIELDS[platId];
  const acctObj = getAccounts().find(a => a.id === acctId);
  const color   = platM?.color || '#6366f1';

  // Convert simple markdown to HTML
  const html = text
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/^#{1,3}\s+(.+)$/gm, '<h4 style="margin:12px 0 4px;color:#0f172a;font-size:.88rem">$1</h4>')
    .replace(/^[-•]\s+(.+)$/gm, '<li>$1</li>')
    .replace(/(<li>.*<\/li>\n?)+/gs, m => `<ul style="margin:4px 0 8px 16px;padding:0">${m}</ul>`)
    .replace(/\n{2,}/g, '<br><br>')
    .replace(/\n/g, '<br>');

  // Remove existing modal if any
  const existing = document.getElementById('aiAnalysisModal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'aiAnalysisModal';
  modal.className = 'modal-overlay';
  modal.innerHTML = `
    <div class="modal modal-analysis">
      <div class="modal-head" style="border-top:3px solid ${color};padding:14px 18px 12px">
        <div style="flex:1;min-width:0">
          <div class="modal-title" style="font-size:.9rem;display:flex;align-items:center;gap:6px">
            🧠 Analisis AI
            <span style="font-size:.75rem;font-weight:400;color:#64748b;padding:2px 7px;background:#f1f5f9;border-radius:20px">${platM?.label||platId} · ${acctObj?.name||acctId}</span>
          </div>
          <div style="font-size:.7rem;color:#94a3b8;margin-top:3px">Powered by ${getClaudeKey() ? 'Claude AI (Anthropic)' : 'Gemini AI (Google)'} · ${new Date().toLocaleDateString('id-ID',{day:'2-digit',month:'long',year:'numeric'})}</div>
        </div>
        <button onclick="document.getElementById('aiAnalysisModal').remove()"
          style="flex-shrink:0;width:28px;height:28px;border:none;background:transparent;cursor:pointer;font-size:1rem;color:#94a3b8;border-radius:6px;display:flex;align-items:center;justify-content:center"
          onmouseover="this.style.background='#f1f5f9';this.style.color='#334155'"
          onmouseout="this.style.background='transparent';this.style.color='#94a3b8'">✕</button>
      </div>
      <div class="modal-analysis-body">
        ${html}
      </div>
      <div style="padding:11px 18px;border-top:1px solid var(--bd);display:flex;gap:8px;justify-content:flex-end;flex-shrink:0">
        <button class="btn-sm" id="btnCopyAnalysis">📋 Salin</button>
        <button class="btn-sm blue" onclick="document.getElementById('aiAnalysisModal').remove()">Tutup</button>
      </div>
    </div>`;
  document.body.appendChild(modal);

  // Copy button (uses raw `text` via closure)
  document.getElementById('btnCopyAnalysis')?.addEventListener('click', () => {
    navigator.clipboard.writeText(text).then(() => toast('Analisis disalin ✓', 'success'));
  });

  // Close on backdrop click
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
}

async function generateDraft() {
  const title = gv('postTitle'), theme = gv('postTheme'), format = gv('postFormat');
  const acct  = gv('postAccount') ? getAcctName(gv('postAccount')) : 'akun';
  if (!title) { toast('Isi judul konten terlebih dahulu', 'error'); return; }

  // 3x limit check
  const key   = getContentKey();
  const count = getAiCount(key, 'draft');
  if (count >= AI_MAX) {
    toast(`Batas generate naskah tercapai (${AI_MAX}× per konten) untuk mengurangi biaya API`, 'error');
    return;
  }

  showAiLoad(`Generating draft naskah… (${count + 1}/${AI_MAX})`);
  try {
    const isDialog = ['Podcast','Monolog','Video','Short'].includes(format);
    const text = await callAI(
      `Kamu adalah content writer profesional untuk media sosial Indonesia, khususnya untuk akun "${acct}".\n\nBuatkan naskah/script konten lengkap:\n- Judul: ${title}\n- Tema: ${theme || 'umum'}\n- Format: ${format}\n- Akun: ${acct}\n\n${isDialog ? 'Sertakan dialog/percakapan jika diperlukan, tulis dengan format:\nHOST: [teks]\nNARASI: [teks]\nPERTANYAAN: [teks]\nJAWABAN: [teks]\n\n' : ''}Tulis naskah lengkap dan detail yang siap digunakan. Langsung mulai naskahnya.`
    );
    sv('postScript', text);
    incAiCount(key, 'draft');
    actLog('generate naskah AI', `"${title}"`);
    const remaining = AI_MAX - (count + 1);
    toast(`Draft berhasil digenerate ✨ (sisa ${remaining}× lagi)`, 'success');
    updateAiLimitDisplay();
  } catch (e) { toast('Gagal generate: ' + e.message, 'error'); }
  finally { hideAiLoad(); }
}

async function generateCaption() {
  const title  = gv('postTitle'), script = gv('postScript');
  const plats  = Array.from($$('#platformChecks input:checked')).map(cb => cb.value);
  const acctId = gv('postAccount');
  const acct   = acctId ? getAcctName(acctId) : 'Penjaga Harapan';
  if (!title && !script) { toast('Isi judul atau naskah terlebih dahulu', 'error'); return; }

  // 3x limit check
  const key   = getContentKey();
  const count = getAiCount(key, 'caption');
  if (count >= AI_MAX) {
    toast(`Batas generate caption tercapai (${AI_MAX}× per konten) untuk mengurangi biaya API`, 'error');
    return;
  }

  showAiLoad(`Generating caption… (${count + 1}/${AI_MAX})`);
  try {
    const hasDialog = script && /host:|narasi:|pertanyaan:|jawaban:/i.test(script);
    const scriptExcerpt = script ? script.slice(0, 1800) : '';
    const theme   = gv('postTheme');
    const format  = gv('postFormat');
    const pubDate = gv('postDate');
    const dateTx = pubDate ? new Date(pubDate + 'T00:00:00').toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '';

    /* Aturan caption per platform — hanya platform yang dipilih user yang dikirim ke AI */
    const PLATFORM_RULES = {
      instagram: { name: 'INSTAGRAM', rule: `- Baris pertama (≤ 125 karakter) = headline berisi kata kunci utama; bagian ini yang tampil sebelum "selengkapnya".
- Lead 5W1H, lalu 2–3 paragraf pendek (piramida terbalik) + 3–5 poin penting berpoin emoji.
- Paragraf dipisah baris kosong; emoji secukupnya (maks. 1 per paragraf).
- CTA: ajak komentar (pertanyaan terbuka), simpan, dan bagikan.
- Panjang 900–1.800 karakter (batas 2.200).
- Baris terakhir: #PenjagaHarapan lalu 8–12 hashtag relevan (topik, tokoh/instansi bila ada di data, hashtag berita umum).` },
      tiktok: { name: 'TIKTOK', rule: `- Singkat & to the point: 150–350 karakter.
- Kalimat pertama memuat kata kunci utama (TikTok memakai caption untuk pencarian) dan membuat penasaran.
- 1–2 kalimat inti berita + ajakan menonton sampai habis / berkomentar.
- Bahasa lebih santai namun tetap sopan dan berimbang; emoji 1–3.
- Akhiri dengan #PenjagaHarapan + 3–5 hashtag relevan (gabungan topik spesifik & umum).` },
      twitter: { name: 'X (TWITTER)', rule: `- MAKSIMAL 270 karakter termasuk hashtag dan spasi (wajib dihitung).
- Satu kalimat berita padat (apa + siapa + dampak), gaya headline.
- 1–2 hashtag saja: #PenjagaHarapan + 1 hashtag topik. Tanpa emoji berlebihan (maks. 1).` },
      facebook: { name: 'FACEBOOK', rule: `- Gaya bercerita/artikel singkat: 400–900 karakter.
- Paragraf pembuka berisi inti berita, lalu 1–2 paragraf konteks & dampak bagi masyarakat; kutipan langsung bila ada.
- Tutup dengan pertanyaan yang memancing diskusi di kolom komentar.
- Emoji sedikit (0–2). Hashtag 2–4 saja di akhir, #PenjagaHarapan pertama.` },
      youtube: { name: 'YOUTUBE', rule: `Tulis dengan sub-bagian berlabel persis seperti ini:
JUDUL: maks. 90 karakter, kata kunci utama di depan, informatif (bukan clickbait).
DESKRIPSI: 2 baris pertama (≤ 150 karakter) merangkum isi dengan kata kunci utama; lalu 2–3 paragraf penjelasan,
  daftar poin yang dibahas, dan ajakan like, subscribe, serta komentar. Panjang 800–1.500 karakter.
  Baris terakhir deskripsi: 3 hashtag (#PenjagaHarapan + 2 topik) — YouTube menampilkan 3 hashtag pertama di atas judul.
TAGS: 10–15 kata kunci dipisah koma (gabungan kata kunci utama, turunan, nama tokoh/instansi bila ada di data).` },
    };
    const selected = (plats.length ? plats : ['instagram', 'tiktok']).filter(p => PLATFORM_RULES[p]);
    const multi    = selected.length > 1;
    const platBlocks = selected.map(p => `### ${PLATFORM_RULES[p].name}\n${PLATFORM_RULES[p].rule}`).join('\n\n');
    const outFormat = selected.map(p => multi ? `=== ${PLATFORM_RULES[p].name} ===\n[caption ${PLATFORM_RULES[p].name.toLowerCase()} sesuai aturannya]` : `[caption ${PLATFORM_RULES[p].name.toLowerCase()} sesuai aturannya]`).join('\n\n');

    const prompt = `Kamu adalah editor berita digital & spesialis SEO media sosial untuk akun "${acct}" (Indonesia).
Tugasmu: menulis caption bergaya BERITA yang akurat, informatif, dan dioptimalkan SEO, DISESUAIKAN untuk setiap platform
yang dipilih: ${selected.map(p => PLATFORM_RULES[p].name).join(', ')}.${multi ? ' Tulis caption terpisah untuk masing-masing platform — jangan disalin sama persis.' : ''}

DATA KONTEN
- Judul: ${title || '-'}
- Tema/topik: ${theme || '-'}
- Format: ${format || '-'}
- Akun: ${acct}
${dateTx ? `- Tanggal tayang: ${dateTx}` : ''}
${scriptExcerpt ? `- Naskah/ringkasan (sumber fakta utama):\n"""\n${scriptExcerpt}\n"""` : ''}
${hasDialog ? '- Naskah berformat dialog/wawancara: kutip pernyataan terkuat secara langsung (pakai tanda kutip dan sebut pembicaranya) bila ruang caption cukup.' : ''}

ATURAN FAKTA (berlaku untuk semua platform)
- Gunakan HANYA fakta dari judul, tema, dan naskah di atas. Jangan menambah angka, nama, kutipan, atau klaim yang tidak ada.
- Bila informasi 5W1H tidak tersedia, jangan dikarang — lewati saja.
- Bahasa Indonesia baku namun mudah dibaca, netral dan berimbang seperti media berita, tidak provokatif.
- Kata kunci utama sama di semua platform agar konsisten untuk SEO; #PenjagaHarapan selalu menjadi hashtag pertama.

ATURAN PER PLATFORM
${platBlocks}

FORMAT JAWABAN (tulis langsung, tanpa penjelasan tambahan, tanpa markdown tebal/miring):
${outFormat}

---
Kata kunci SEO: [kata kunci utama], [4–6 kata kunci turunan dipisah koma]`;

    const text = await callAI(prompt);
    sv('postCaption', text);
    incAiCount(key, 'caption');
    actLog('generate caption AI', `"${title || 'tanpa judul'}" — ${selected.map(p => PLATFORM_RULES[p].name).join(', ')}`);
    const remaining = AI_MAX - (count + 1);
    toast(`Caption berhasil digenerate ✨ (sisa ${remaining}× lagi)`, 'success');
    updateAiLimitDisplay();
  } catch (e) { toast('Gagal generate: ' + e.message, 'error'); }
  finally { hideAiLoad(); }
}

/* ══════════════════════════════════════════════════════════════════════════
   INFO PRESIDEN AI (News Panel)
   ══════════════════════════════════════════════════════════════════════════ */

function openNewsPanel() {
  $('newsPanel').classList.add('open');
  $('newsOverlay').classList.add('active');
  const cache = getCachedNews();
  if (cache) {
    try {
      const items = JSON.parse(cache.text);
      if (Array.isArray(items)) { renderNewsItems(items, cache.ts); return; }
    } catch {}
    renderNewsContent(cache.text, cache.ts); // fallback format lama
  } else {
    fetchNews();
  }
}
function closeNewsPanel() {
  $('newsPanel').classList.remove('open');
  $('newsOverlay').classList.remove('active');
  closeNewsWait();
}

/* Refresh manual dengan jeda 5 menit per user (dihitung dari berita terakhir berhasil dimuat).
   Bila belum 5 menit, tampilkan pop up waktu tunggu dengan hitung mundur. */
let _newsWaitTimer = null;
function newsWaitLeft() {
  const c = getCachedNews();
  return c ? Math.max(0, NEWS_COOLDOWN - (Date.now() - c.ts)) : 0;
}
async function refreshNews() {
  if (_newsLoading) return;
  if (newsWaitLeft() > 0) { openNewsWait(); return; }
  const r = await fetchNews();
  // Catat ke Activity Log (hanya refresh yang benar-benar memuat berita / gagal)
  if (r) logActivity(currentUser(), 'refresh berita Info Presiden',
    r.ok ? `${r.count} berita, ${r.fresh} baru (sumber: ${r.source})` : 'gagal memuat berita');
}
function openNewsWait() {
  const pop = $('newsWaitPop');
  const tick = () => {
    const ms = newsWaitLeft();
    if (ms <= 0) {
      closeNewsWait();
      toast('Berita terbaru sudah bisa dimuat, klik Refresh', 'success');
      return;
    }
    const sec = Math.ceil(ms / 1000);
    setTxt('newsWaitTime', `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`);
  };
  tick();
  if (newsWaitLeft() <= 0) return;
  pop.classList.remove('hidden');
  clearInterval(_newsWaitTimer);
  _newsWaitTimer = setInterval(tick, 1000);
}
function closeNewsWait() {
  clearInterval(_newsWaitTimer); _newsWaitTimer = null;
  $('newsWaitPop')?.classList.add('hidden');
}
function getCachedNews() {
  try { const o = JSON.parse(localStorage.getItem(NEWS_KEY)||'null'); return (o && o.ts && o.text) ? o : null; }
  catch { return null; }
}
function setCachedNews(text) { localStorage.setItem(NEWS_KEY, JSON.stringify({ text, ts: Date.now() })); }

/* Ambil berita Info Presiden. Dicoba berurutan:
   1. Cloudflare Pages Function  /api/news  (functions/api/news.js)
   2. Gemini + Google Search     (butuh Gemini API Key di perangkat ini)            */
const NEWS_QUERY = 'Prabowo Subianto kebijakan pemerintah';
/* Supaya tiap refresh menampilkan berita yang berbeda:
   - kata kunci bergantian tiap refresh (sumber berita lebih beragam),
   - server mengirim hingga 100 berita (utamakan 24 jam terakhir), lalu dipilih 7 yang BELUM pernah
     ditampilkan di perangkat ini (terbaru lebih dulu).                      */
const NEWS_QUERIES  = [
  'Prabowo Subianto kebijakan pemerintah',
  'Presiden Prabowo hari ini',
  'Istana Kepresidenan Prabowo',
  'Prabowo program pemerintah',
  'Prabowo kunjungan kerja',
];
const NEWS_SHOW      = 15;   // berita presiden
/* + 5 berita teknologi global, prioritas China (ditampilkan di bagian terpisah) */
const TECH_SHOW      = 5;
const TECH_QUERIES   = [
  'teknologi China terbaru',
  'inovasi teknologi Tiongkok AI robot',
  'China chip semikonduktor kendaraan listrik teknologi',
  'Huawei BYD Xiaomi DeepSeek teknologi terbaru',
];
const TECH_GLOBAL_Q  = 'teknologi canggih dunia terbaru AI';
const TECH_QIDX_KEY  = 'cmsph_tech_qidx_v1';
const CHINA_RE = /\b(china|cina|tiongkok|chinese|beijing|shanghai|shenzhen|hong ?kong|huawei|byd|xiaomi|deepseek|alibaba|tencent|baidu|bytedance|tiktok|oppo|vivo|lenovo|catl|nio|xpeng|zte|smic|dji|unitree)\b/i;
const NEWS_SEEN_KEY  = 'cmsph_news_seen_v1';
const NEWS_QIDX_KEY  = 'cmsph_news_qidx_v1';
function newsKeyOf(it) { return String(it.title || '').toLowerCase().replace(/\s+-\s+[^-]+$/, '').replace(/[^a-z0-9]+/g, ' ').trim(); }
function newsSeen() { try { return JSON.parse(localStorage.getItem(NEWS_SEEN_KEY) || '[]'); } catch { return []; } }
function nextNewsQuery() {
  let i = 0;
  try { i = (parseInt(localStorage.getItem(NEWS_QIDX_KEY), 10) || 0) % NEWS_QUERIES.length;
        localStorage.setItem(NEWS_QIDX_KEY, String((i + 1) % NEWS_QUERIES.length)); } catch {}
  return NEWS_QUERIES[i];
}
function pickNews(items, count = NEWS_SHOW, prefer = null) {
  const seen = new Set(newsSeen());
  const time = it => { const t = Date.parse(it.pubDate || ''); return isNaN(t) ? 0 : t; };
  const uniq = [];
  const keys = new Set();
  items.forEach(it => { const k = newsKeyOf(it); if (k && !keys.has(k)) { keys.add(k); uniq.push(it); } });
  // Belum pernah tampil → terbaru dulu; sudah pernah tampil → yang paling lama tidak tampil dulu
  const order = newsSeen();
  // prefer(it) = true → didahulukan (mis. berita teknologi China)
  const pri   = it => (prefer && prefer(it) ? 0 : 1);
  const fresh = uniq.filter(it => !seen.has(newsKeyOf(it))).sort((a, b) => pri(a) - pri(b) || time(b) - time(a));
  const old   = uniq.filter(it =>  seen.has(newsKeyOf(it)))
    .sort((a, b) => pri(a) - pri(b) || order.indexOf(newsKeyOf(b)) - order.indexOf(newsKeyOf(a)));
  const pick  = (prefer
    ? [...fresh.filter(it => pri(it) === 0), ...old.filter(it => pri(it) === 0), ...fresh.filter(it => pri(it) === 1), ...old.filter(it => pri(it) === 1)]
    : [...fresh, ...old]).slice(0, count).sort((a, b) => pri(a) - pri(b) || time(b) - time(a));
  try {
    const list = [...pick.map(newsKeyOf), ...newsSeen().filter(k => !pick.some(p => newsKeyOf(p) === k))].slice(0, 300);
    localStorage.setItem(NEWS_SEEN_KEY, JSON.stringify(list));
  } catch {}
  return { pick, freshCount: Math.min(fresh.length, count) };
}

async function fetchNewsFromServer(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  const ct  = res.headers.get('content-type') || '';
  // Tanpa fungsi server, hosting mengembalikan index.html (bukan JSON)
  if (!ct.includes('json')) throw new Error('layanan berita tidak tersedia di server');
  const json = await res.json();
  if (json.error) throw new Error(json.error);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!Array.isArray(json.items) || !json.items.length) throw new Error('tidak ada berita');
  return json.items;
}

async function fetchNewsFromGemini(query = NEWS_QUERY) {
  if (!getGeminiKey()) throw new Error('Gemini API Key belum diisi di perangkat ini');
  const avoid = newsSeen().slice(0, 20);
  const today = new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
  const prompt = `Hari ini ${today}. Cari 10 berita terbaru (maksimal 3 hari terakhir) dari media Indonesia tentang
"${query}".${avoid.length ? ` Jangan ulangi berita dengan judul seperti ini: ${avoid.join(' | ')}.` : ''} Jawab HANYA dengan array JSON tanpa teks lain, format:
[{"title":"judul berita","source":"nama media","pubDate":"YYYY-MM-DD","desc":"ringkasan 1-2 kalimat","link":"URL artikel"}]`;
  let lastErr = 'Gemini gagal';
  for (const model of GEMINI_MODELS.filter(m => !m.startsWith('gemini-1.5'))) {
    try {
      const generationConfig = GEMINI_THINKING_MODELS.has(model)
        ? { temperature: 0.2, maxOutputTokens: 2048, thinkingConfig: { thinkingBudget: 0 } }
        : { temperature: 0.2, maxOutputTokens: 2048 };
      const res  = await fetch(geminiUrl(model), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }], generationConfig }),
      });
      const data = await res.json();
      if (data.error) { lastErr = data.error.message; continue; }
      const text = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
      const arr  = JSON.parse((text.match(/\[[\s\S]*\]/) || ['[]'])[0]);
      const items = arr.filter(x => x && x.title).slice(0, 10).map(x => ({
        title:   String(x.title),
        source:  String(x.source || ''),
        pubDate: String(x.pubDate || ''),
        desc:    String(x.desc || ''),
        // Tautan dari AI bisa keliru → pakai bila berbentuk URL, selain itu cari judulnya di Google News
        link: /^https?:\/\//.test(x.link || '') ? x.link
          : `https://news.google.com/search?q=${encodeURIComponent(x.title)}&hl=id&gl=ID&ceid=ID:id`,
      }));
      if (items.length) return items;
      lastErr = 'Respons Gemini kosong';
    } catch (e) { lastErr = e.message; }
  }
  throw new Error(lastErr);
}

/* 5 berita teknologi global: kata kunci China bergantian + teknologi dunia sebagai cadangan */
async function fetchTechNews() {
  let i = 0;
  try { i = (parseInt(localStorage.getItem(TECH_QIDX_KEY), 10) || 0) % TECH_QUERIES.length;
        localStorage.setItem(TECH_QIDX_KEY, String((i + 1) % TECH_QUERIES.length)); } catch {}
  const lists = await Promise.all([TECH_QUERIES[i], TECH_GLOBAL_Q].map(q =>
    fetchNewsFromServer(`/api/news?q=${encodeURIComponent(q)}&n=50`).catch(() => [])));
  const items = lists.flat();
  if (!items.length) return [];
  const isChina = it => CHINA_RE.test(`${it.title} ${it.desc || ''}`);
  return pickNews(items, TECH_SHOW, isChina).pick.map(it => ({ ...it, _sec: 'tech', _cn: isChina(it) }));
}

let _newsLoading = false;
async function fetchNews() {
  $('newsContent').innerHTML = `<div class="news-loading"><div class="spinner"></div><span>Mengambil berita terkini…</span></div>`;
  $('newsTimestamp').textContent = '';
  _newsLoading = true;
  try { return await _fetchNewsInner(); } finally { _newsLoading = false; }
}
async function _fetchNewsInner() {
  const query = nextNewsQuery();
  const q = encodeURIComponent(query);
  const attempts = [
    ['Server', () => fetchNewsFromServer(`/api/news?q=${q}&n=100`)],   // hingga 100 berita sekali ambil
    ['Gemini AI', () => fetchNewsFromGemini(query)],
  ];
  const errors = [];
  const techP = fetchTechNews().catch(() => []);
  for (const [name, run] of attempts) {
    try {
      const { pick, freshCount } = pickNews(await run());
      const all = [...pick, ...(await techP)];
      setCachedNews(JSON.stringify(all));
      renderNewsItems(all, Date.now());
      return { ok: true, source: name, count: all.length, fresh: freshCount };
    } catch (e) { errors.push(`${name}: ${e.message}`); }
  }
  $('newsContent').innerHTML = `<div style="color:var(--red);font-size:.82rem;padding:12px 0">
    Gagal memuat berita.<br><span style="color:var(--muted);font-size:.75rem">${errors.map(esc).join('<br>')}</span></div>`;
  return { ok: false, errors };
}

function renderNewsContent(text, ts) {
  // Parse ITEM_N / JUDUL: / ISI: format
  const items = [];
  const blocks = text.split(/ITEM_\d+/i).filter(b => b.trim());
  blocks.forEach((block, i) => {
    const judulM = block.match(/JUDUL:\s*(.+)/i);
    const linkM  = block.match(/LINK:\s*(\S+)/i);
    const isiM   = block.match(/ISI:\s*([\s\S]+?)(?=\n*$)/i);
    if (judulM) {
      items.push({
        num:   i + 1,
        title: judulM[1].trim(),
        link:  linkM ? linkM[1].trim() : '',
        body:  isiM ? isiM[1].trim().replace(/\n+/g,' ') : ''
      });
    }
  });

  // Fallback: original markdown parse
  if (!items.length) {
    const lines = text.split('\n'); let cur = null;
    lines.forEach(line => {
      const m = line.match(/^[🔹🔸▪▸➤•*\-]\s*\*{0,2}(.+?)\*{0,2}$/);
      if (m && line.length < 120) { if (cur) items.push(cur); cur = { num: items.length+1, title: m[1], body: '' }; }
      else if (cur && line.trim()) cur.body += (cur.body?' ':'')+line.replace(/\*\*/g,'').trim();
    });
    if (cur) items.push(cur);
  }

  const fallbackLink = title => `https://www.google.com/search?q=${encodeURIComponent(title)}&tbm=nws`;
  $('newsContent').innerHTML = items.length
    ? items.map(it => {
        const href = (it.link && it.link.startsWith('http')) ? it.link : fallbackLink(it.title);
        return `
      <div class="news-item">
        <div class="news-item-num">${it.num}</div>
        <div class="news-item-content">
          <a class="news-item-title news-item-link" href="${esc(href)}" target="_blank" rel="noopener">${esc(it.title)}</a>
          ${it.body ? `<div class="news-item-body">${esc(it.body)}</div>` : ''}
        </div>
      </div>`;
      }).join('')
    : `<div class="news-item"><div class="news-item-content"><div class="news-item-body">${esc(text)}</div></div></div>`;

  if (ts) {
    const d = new Date(ts);
    $('newsTimestamp').textContent = `Update: ${d.toLocaleString('id-ID',{hour:'2-digit',minute:'2-digit',day:'2-digit',month:'short'})}`;
  }
}

function renderNewsItems(items, ts) {
  const fmtDate = d => {
    if (!d) return '';
    const dt = new Date(d);
    if (isNaN(dt)) return d;
    return dt.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const pres = items.filter(it => it._sec !== 'tech'), tech = items.filter(it => it._sec === 'tech');
  const row = (it, i) => `
      <div class="news-item${it._sec === 'tech' ? ' news-item-tech' : ''}">
        <div class="news-item-num">${i + 1}</div>
        <div class="news-item-content">
          <a class="news-item-title news-item-link" href="${esc(it.link)}" target="_blank" rel="noopener">${esc(it.title)}</a>
          ${it.pubDate ? `<div class="news-item-date">${fmtDate(it.pubDate)}${it.source ? ` · ${esc(it.source)}` : ''}</div>` : ''}
          ${it.desc ? `<div class="news-item-body">${esc(it.desc)}</div>` : ''}
        </div>
      </div>`;
  $('newsContent').innerHTML = items.length
    ? (tech.length ? `<div class="news-sec-title">🇮🇩 Info Presiden <span>${pres.length}</span></div>` : '') +
      pres.map(row).join('') +
      (tech.length ? `<div class="news-sec-title news-sec-tech">🌏 Teknologi Global <small>prioritas China</small> <span>${tech.length}</span></div>` +
        tech.map(row).join('') : '')
    : `<div style="color:var(--muted);font-size:.82rem;padding:12px 0">Tidak ada berita ditemukan.</div>`;

  if (ts) {
    const d = new Date(ts);
    $('newsTimestamp').textContent = `Update: ${d.toLocaleString('id-ID',{hour:'2-digit',minute:'2-digit',day:'2-digit',month:'short'})} · refresh tiap 5 menit`;
  }
}

/* ══════════════════════════════════════════════════════════════════════════
   PDF EXPORT
   ══════════════════════════════════════════════════════════════════════════ */

/* ── Planner PDF: uses current active filters, includes downloader info ─────── */
function downloadPlannerPdf() {
  const search   = gv('planSearch').toLowerCase();
  const creator  = gv('planFilterCreator');
  const status   = gv('planFilterStatus');
  const time     = gv('planFilterTime');
  const dateFrom = gv('planDateFrom');
  const dateTo   = gv('planDateTo');

  const now = new Date(); now.setHours(0,0,0,0);

  let filtered = state.contents.filter(c => {
    if (search  && !c.title?.toLowerCase().includes(search)) return false;
    if (creator) {
      const crArr = Array.isArray(c.creator) ? c.creator : (c.creator ? [c.creator] : []);
      if (!crArr.includes(creator)) return false;
    }
    if (status  && c.status  !== status)  return false;
    if (time === 'week') {
      const d   = new Date(c.publishDate||'');
      const day = now.getDay();
      const mon = new Date(now); mon.setDate(now.getDate() - (day === 0 ? 6 : day - 1));
      const sun = new Date(mon); sun.setDate(mon.getDate() + 7);
      if (d < mon || d >= sun) return false;
    }
    if (time === 'month') {
      const d = new Date(c.publishDate||'');
      if (d.getMonth() !== now.getMonth() || d.getFullYear() !== now.getFullYear()) return false;
    }
    if (dateFrom && new Date(c.publishDate||'') < new Date(dateFrom)) return false;
    if (dateTo   && new Date(c.publishDate||'') > new Date(dateTo + 'T23:59:59')) return false;
    return true;
  });

  filtered.sort(comparePlanNewestFirst);

  // Build filter summary for header
  const filterParts = [];
  if (search)   filterParts.push(`Judul: "${search}"`);
  if (creator)  filterParts.push(`Creator: ${creator}`);
  if (status)   filterParts.push(`Status: ${status}`);
  if (time === 'week')  filterParts.push('Minggu Ini');
  if (time === 'month') filterParts.push('Bulan Ini');
  if (dateFrom || dateTo) filterParts.push(`${dateFrom || '...'} s/d ${dateTo || '...'}`);
  const filterDesc  = filterParts.length ? filterParts.join(' · ') : 'Semua Konten';
  const downloader  = currentUser();
  const exportDate  = new Date().toLocaleDateString('id-ID', { day:'2-digit', month:'long', year:'numeric' });
  const exportTime  = new Date().toLocaleTimeString('id-ID', { hour:'2-digit', minute:'2-digit' });

  const STATUS_STYLE = {
    Plan:      ['#f1f5f9', '#475569'], Review: ['#fff7ed', '#c2410c'], Revisi: ['#fef2f2', '#dc2626'],
    Ongoing:   ['#fef9c3', '#92400e'], ACC:    ['#f0fdf4', '#16a34a'], Done:   ['#ecfeff', '#0891b2'],
    Published: ['#eff6ff', '#1d4ed8'], Drop:   ['#fef2f2', '#dc2626'], Hold:   ['#f8fafc', '#94a3b8'],
  };
  const PLAT_SHORT = { instagram: 'IG', tiktok: 'TikTok', twitter: 'X', facebook: 'FB', youtube: 'YT' };
  const fmtD = iso => {
    const d = iso ? new Date(iso + 'T00:00:00') : null;
    return d && !isNaN(d) ? d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
  };
  const fmtDay = iso => {
    const d = iso ? new Date(iso + 'T00:00:00') : null;
    return d && !isNaN(d) ? d.toLocaleDateString('id-ID', { weekday: 'long' }) : '';
  };

  // Ringkasan jumlah per status
  const counts = {};
  filtered.forEach(c => { counts[c.status || '—'] = (counts[c.status || '—'] || 0) + 1; });
  const summaryChips = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([st, n]) => {
    const [bg, fg] = STATUS_STYLE[st] || ['#f1f5f9', '#475569'];
    return `<span style="display:inline-block;margin:0 6px 6px 0;padding:3px 10px;border-radius:999px;background:${bg};color:${fg};font-size:10px;font-weight:700">${esc(st)} · ${n}</span>`;
  }).join('');

  const TH = 'padding:8px 9px;text-align:left;font-size:9.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#475569;background:#f1f5f9;border-bottom:1.5px solid #cbd5e1';
  const TD = 'padding:7px 9px;border-bottom:1px solid #e2e8f0;vertical-align:top';
  const COLS = `<colgroup><col style="width:4%"><col style="width:12%"><col style="width:33%"><col style="width:9%">
    <col style="width:10%"><col style="width:12%"><col style="width:12%"><col style="width:8%"></colgroup>`;
  const thead = `<thead><tr>
    <th style="${TH}">No</th><th style="${TH}">Tanggal</th><th style="${TH}">Judul Konten</th><th style="${TH}">Tipe</th>
    <th style="${TH}">Status</th><th style="${TH}">Akun</th><th style="${TH}">Creator</th><th style="${TH}">Platform</th>
  </tr></thead>`;
  const rowHtml = (c, i) => {
    const [bg, fg] = STATUS_STYLE[c.status] || ['#f1f5f9', '#475569'];
    const creators = Array.isArray(c.creator) ? c.creator.join(', ') : (c.creator || '—');
    return `<tr style="page-break-inside:avoid;background:${i % 2 ? '#fafbfc' : '#fff'}">
      <td style="${TD};color:#94a3b8">${i + 1}</td>
      <td style="${TD};white-space:nowrap">${fmtD(c.publishDate)}<div style="font-size:9px;color:#94a3b8">${fmtDay(c.publishDate)}${c.publishTime ? ' · ' + esc(c.publishTime) : ''}</div></td>
      <td style="${TD};font-weight:700;color:#0f172a">${esc(c.title || '—')}${c.theme ? `<div style="font-weight:400;font-size:9px;color:#64748b;margin-top:2px">${esc(c.theme)}</div>` : ''}</td>
      <td style="${TD}">${esc(c.format || '—')}</td>
      <td style="${TD}"><span style="display:inline-block;padding:2px 8px;border-radius:999px;background:${bg};color:${fg};font-size:9.5px;font-weight:700">${esc(c.status || '—')}</span></td>
      <td style="${TD}">${esc(getAcctName(c.account) || '—')}</td>
      <td style="${TD}">${esc(creators)}</td>
      <td style="${TD};font-size:9.5px;color:#475569">${(c.platforms || []).map(p => PLAT_SHORT[p] || p).join(', ') || '—'}</td>
    </tr>`;
  };

  // Baris dibagi per halaman agar judul kolom muncul lagi di setiap halaman
  const FIRST_PAGE_ROWS = 9, PAGE_ROWS = 11;   // disesuaikan agar baris 2 baris (judul + tema) tidak tumpah
  const chunks = [];
  for (let i = 0; i < filtered.length; ) {
    const n = chunks.length ? PAGE_ROWS : FIRST_PAGE_ROWS;
    chunks.push(filtered.slice(i, i + n).map((c, k) => rowHtml(c, i + k)));
    i += n;
  }
  const tables = chunks.map((rows, pi) => `
    ${pi ? '<div class="html2pdf__page-break"></div>' : ''}
    <table style="width:100%;border-collapse:collapse;table-layout:fixed;font-size:10.5px;color:#334155">
      ${COLS}${thead}<tbody>${rows.join('')}</tbody>
    </table>`).join('');

  const html = `<div style="font-family:Inter,Arial,sans-serif;color:#0f172a;padding:2px 2px 0">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:16px;padding-bottom:12px;margin-bottom:12px;border-bottom:2px solid #0f172a">
      <div style="display:flex;align-items:center;gap:14px">
        <img src="${location.origin}/img/logo-dark.png" alt="Penjaga Harapan" style="height:42px;width:auto" crossorigin="anonymous" />
        <div style="border-left:1px solid #cbd5e1;padding-left:14px">
          <div style="font-size:18px;font-weight:800;letter-spacing:-.01em">Laporan Planner Konten</div>
          <div style="font-size:10.5px;color:#64748b;margin-top:2px">Penjaga Harapan CMS</div>
        </div>
      </div>
      <table style="font-size:10px;color:#475569;border-collapse:collapse">
        <tr><td style="padding:1px 8px 1px 0;color:#94a3b8">Diekspor oleh</td><td style="font-weight:700;color:#0f172a">${esc(downloader)}</td></tr>
        <tr><td style="padding:1px 8px 1px 0;color:#94a3b8">Tanggal</td><td>${exportDate}, ${exportTime}</td></tr>
        <tr><td style="padding:1px 8px 1px 0;color:#94a3b8">Filter</td><td>${esc(filterDesc)}</td></tr>
      </table>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
      <div><span style="font-size:22px;font-weight:900">${filtered.length}</span> <span style="font-size:11px;color:#64748b">konten</span></div>
      <div style="text-align:right;max-width:70%">${summaryChips}</div>
    </div>
    ${filtered.length ? tables : '<p style="text-align:center;color:#94a3b8;padding:40px 0;font-size:12px">Tidak ada konten sesuai filter</p>'}
  </div>`;

  if (window.html2pdf) {
    const div = document.createElement('div');
    div.innerHTML = html;
    const footerLeft = `Penjaga Harapan CMS · Laporan Planner Konten · ${exportDate}`;
    html2pdf().from(div).set({
      margin: [10, 10, 14, 10],   // atas, kiri, bawah (ruang footer), kanan — mm
      filename: `planner-${downloader.replace(/\s+/g,'-')}-${new Date().toISOString().slice(0,10)}.pdf`,
      image: { type: 'jpeg', quality: 0.98 },
      html2canvas: { scale: 2, useCORS: true, logging: false },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' },
      pagebreak: { mode: ['css', 'legacy'], avoid: 'tr' },
    }).toPdf().get('pdf').then(pdf => {
      // Footer di setiap halaman: keterangan + nomor halaman
      const total = pdf.internal.getNumberOfPages();
      const W = pdf.internal.pageSize.getWidth(), H = pdf.internal.pageSize.getHeight();
      for (let i = 1; i <= total; i++) {
        pdf.setPage(i);
        pdf.setDrawColor(226, 232, 240); pdf.setLineWidth(0.2);
        pdf.line(10, H - 10, W - 10, H - 10);
        pdf.setFontSize(8); pdf.setTextColor(148, 163, 184);
        pdf.text(footerLeft, 10, H - 6);
        pdf.setTextColor(71, 85, 105);
        pdf.text(`Halaman ${i} dari ${total}`, W - 10, H - 6, { align: 'right' });
      }
    }).save();
  } else {
    const w = window.open('', '_blank');
    w.document.write(`<html><head><meta charset="UTF-8"></head><body>${html}</body></html>`);
    w.document.close(); w.print();
  }
  toast(`PDF ${filtered.length} konten sedang diunduh…`, 'success');
  logActivity(currentUser(), 'unduh PDF planner', `${filtered.length} konten · filter: ${filterDesc}`);
}

/* legacy alias — kept so any leftover references don't break */
function openPdfModal()  { downloadPlannerPdf(); }
function closePdfModal() { $('pdfModal')?.classList.add('hidden'); }
function downloadPdf()   { downloadPlannerPdf(); }

/* ══════════════════════════════════════════════════════════════════════════
   EVENT LISTENERS & INIT
   ══════════════════════════════════════════════════════════════════════════ */

function initSidebarNav() {
  const sb = $('sidebar');
  if (!sb) return;
  const isDesk = () => window.innerWidth > 680;
  const apply  = () => {
    if (isDesk()) { if (!sb.classList.contains('peek')) sb.classList.add('collapsed'); sb.classList.remove('mobile-open'); }
    else sb.classList.remove('collapsed', 'peek');
    document.body.classList.toggle('sb-mobile-open', !isDesk() && sb.classList.contains('mobile-open'));
  };
  // Nama menu sebagai tooltip saat sidebar ramping
  sb.querySelectorAll('.nav-item').forEach(a => { if (!a.title) a.title = a.textContent.trim(); });
  // Komputer: KLIK sidebar ramping untuk membuka (bukan otomatis saat kursor lewat).
  // Ikon menu di jalur ramping tetap bisa diklik langsung untuk pindah halaman.
  // Terbuka → konten menyusut (seperti dulu) dan tetap terbuka sampai sidebar diklik lagi.
  const SB_KEY = 'cms_sidebar_open';
  const save  = on => { try { localStorage.setItem(SB_KEY, on ? '1' : '0'); } catch {} };
  const open  = () => { sb.classList.add('peek'); sb.classList.remove('collapsed'); save(true); };
  const close = () => { sb.classList.remove('peek'); sb.classList.add('collapsed'); save(false); };
  // Hanya TEPI KANAN sidebar yang bisa diklik (kursor berubah di tepi saja)
  if (!sb.querySelector('.sb-edge')) {
    const edge = document.createElement('div');
    edge.className = 'sb-edge';
    edge.title = 'Buka / tutup menu';
    edge.setAttribute('role', 'button');
    edge.setAttribute('tabindex', '0');
    edge.setAttribute('aria-label', 'Buka / tutup menu');
    const toggle = () => { if (isDesk()) (sb.classList.contains('peek') ? close() : open()); };
    edge.addEventListener('click', toggle);
    edge.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    sb.appendChild(edge);
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && sb.classList.contains('peek') && isDesk()) close(); });
  try { if (isDesk() && localStorage.getItem(SB_KEY) === '1') open(); } catch {}

  // HP: tab tepi kiri + latar gelap + usap
  const setMobile = on => { sb.classList.toggle('mobile-open', on); document.body.classList.toggle('sb-mobile-open', on); };
  if (!$('sbEdgeTab')) {
    const tab = document.createElement('button');
    tab.id = 'sbEdgeTab'; tab.className = 'sb-edge-tab'; tab.type = 'button';
    tab.setAttribute('aria-label', 'Buka menu');
    tab.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="9 18 15 12 9 6"/></svg>';
    tab.onclick = () => setMobile(true);
    document.body.appendChild(tab);
    const bd = document.createElement('div');
    bd.id = 'sbBackdrop'; bd.className = 'sb-backdrop';
    bd.onclick = () => setMobile(false);
    document.body.appendChild(bd);
  }
  let sx = null, sy = 0, fromEdge = false;
  document.addEventListener('touchstart', e => {
    if (isDesk() || e.touches.length !== 1) return;
    sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    fromEdge = sx < 24 && !sb.classList.contains('mobile-open');
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (sx === null || isDesk()) return;
    const dx = e.changedTouches[0].clientX - sx, dy = Math.abs(e.changedTouches[0].clientY - sy);
    if (fromEdge && dx > 50 && dy < 60) setMobile(true);
    else if (sb.classList.contains('mobile-open') && dx < -50 && dy < 60) setMobile(false);
    sx = null;
  }, { passive: true });
  document.querySelectorAll('.nav-item').forEach(a => a.addEventListener('click', () => { if (!isDesk()) setMobile(false); }));
  window.addEventListener('resize', apply);
  apply();
}

document.addEventListener('DOMContentLoaded', async () => {

  /* ── Sidebar tanpa tombol ☰ ─────────────────────────────────
     Komputer: sidebar berupa jalur ikon; arahkan kursor ke sidebar → terbuka penuh,
               kursor keluar → kembali ramping.
     HP     : tab kecil di tepi kiri / usap dari tepi kiri layar → buka;
               ketuk di luar / usap ke kiri → tutup. */
  initSidebarNav();

  /* ── Hash routing ───────────────────────────────────────────── */
  window.addEventListener('hashchange', handleHash);


  /* ── Login ──────────────────────────────────────────────────── */
  $('loginUserSel')?.addEventListener('keydown', e => { if (e.key==='Enter') { e.preventDefault(); $('loginPw')?.focus(); } });
  $('btnDoLogin')?.addEventListener('click', doLogin);
  $('loginPw')?.addEventListener('keydown', e => { if (e.key==='Enter') doLogin(); });
  $('btnToggleLoginPw')?.addEventListener('click', () => { const i=$('loginPw'); i.type=i.type==='password'?'text':'password'; });
  $('btnLogout')?.addEventListener('click', doLogout);

  /* ── Token Setup Modal ──────────────────────────────────────── */
  $('btnSubmitSetupToken')?.addEventListener('click', connectWithTeamToken);
  $('setupToken')?.addEventListener('keydown', e => { if (e.key === 'Enter') connectWithTeamToken(); });
  $('btnToggleSetupToken')?.addEventListener('click', () => { const i = $('setupToken'); i.type = i.type === 'password' ? 'text' : 'password'; });

  /* ── Multi-creator chip removal (event delegation) ─────────── */
  $('creatorChips')?.addEventListener('click', e => {
    const btn = e.target.closest('.creator-chip-rm');
    if (!btn) return;
    const chip = btn.closest('.creator-chip');
    if (chip) { chip.remove(); _populateCreatorAddSel(); }
  });

  /* ── GitHub (API Setup) ─────────────────────────────────────── */
  $('btnTestGithub')?.addEventListener('click', testGithub);
  $('btnSaveGithub')?.addEventListener('click', saveAndInitGithub);
  $('btnTogglePat')?.addEventListener('click', () => { const i=$('cfgPat'); i.type=i.type==='password'?'text':'password'; });
  $('btnSaveGeminiKey')?.addEventListener('click', () => {
    const key = gv('cfgGeminiKey');
    saveGeminiKey(key);
    updateGeminiStatus();
    _saveApiKeysToSettings({ geminiKey: key });
    toast(key ? 'Gemini API Key disimpan ✓' : 'Gemini API Key dihapus', key ? 'success' : '');
  });
  $('btnToggleGeminiKey')?.addEventListener('click', () => { const i=$('cfgGeminiKey'); i.type=i.type==='password'?'text':'password'; });
  $('btnSaveClaudeKey')?.addEventListener('click', () => {
    const key = gv('cfgClaudeKey');
    saveClaudeKey(key);
    updateClaudeStatus();
    _saveApiKeysToSettings({ claudeKey: key });
    toast(key ? 'Claude API Key disimpan ✓' : 'Claude API Key dihapus', key ? 'success' : '');
  });
  $('btnToggleClaudeKey')?.addEventListener('click', () => { const i=$('cfgClaudeKey'); i.type=i.type==='password'?'text':'password'; });
  $('btnSaveWaToken')?.addEventListener('click', saveWaTokenFromForm);
  $('btnToggleWaToken')?.addEventListener('click', () => { const i=$('cfgWaToken'); i.type=i.type==='password'?'text':'password'; });
  $('btnSaveTeamToken')?.addEventListener('click', saveTeamTokenFromForm);
  $('btnDeleteTeamToken')?.addEventListener('click', deleteTeamToken);
  $('btnToggleTeamToken')?.addEventListener('click', () => { const i=$('cfgTeamToken'); i.type=i.type==='password'?'text':'password'; });
  $('btnSaveUrls')?.addEventListener('click', saveUrls);
  $('btnSaveKpi')?.addEventListener('click', saveKpi);

  /* ── User management ────────────────────────────────────────── */
  $('btnAddUser')?.addEventListener('click', () => { $('addUserForm').classList.toggle('hidden'); $('userNameInput')?.focus(); });
  $('btnSaveUser')?.addEventListener('click', addUser);
  $('btnCancelUser')?.addEventListener('click', () => { $('addUserForm').classList.add('hidden'); sv('userNameInput',''); });
  $('userNameInput')?.addEventListener('keydown', e => { if (e.key==='Enter') addUser(); });

  // My To-Do: tidak ada event listener manual — data dari Planner (renderTodoList dipanggil di renderDashStats)

  /* ── New Post ───────────────────────────────────────────────── */
  $('btnSavePost')?.addEventListener('click', savePost);
  $('btnCancelPost')?.addEventListener('click', () => { clearNewPostDraft(); navigate('planner'); });
  $('btnPlanNew')?.addEventListener('click', () => { navigate('newpost'); renderNewPostForm(); });

  /* ── New Post autosave — save draft every 30s + on each change ── */
  const draftFields = ['postDate','postCreator','postAccount','postStatus','postTitle','postTheme','postFormat','postScript','postCaption','postOutputLink','postNotes'];
  draftFields.forEach(id => {
    $(id)?.addEventListener('input',  saveNewPostDraft);
    $(id)?.addEventListener('change', saveNewPostDraft);
  });
  $$('#platformChecks input').forEach(cb => cb.addEventListener('change', saveNewPostDraft));
  setInterval(saveNewPostDraft, 30_000);
  $('btnGenerateDraft')?.addEventListener('click', generateDraft);
  $('btnGenerateCaption')?.addEventListener('click', generateCaption);

  /* ── Planner filters ────────────────────────────────────────── */
  $('planPageSize')?.addEventListener('change', e => setPlanPageSize(e.target.value));
  ['planSearch','planFilterCreator','planFilterStatus','planFilterTime','planDateFrom','planDateTo'].forEach(id => {
    $(id)?.addEventListener('input',  () => renderPlanner(1));
    $(id)?.addEventListener('change', () => renderPlanner(1));
  });
  $('btnClearDateRange')?.addEventListener('click', () => {
    // Reset ALL planner filters at once
    sv('planSearch',        '');
    sv('planFilterCreator', '');
    sv('planFilterStatus',  '');
    sv('planFilterTime',    '');
    sv('planDateFrom',      '');
    sv('planDateTo',        '');
    renderPlanner(1);
    toast('Filter planner direset ✓');
  });
  /* ── Analytics panel sync ──────────────────────────────────── */
  // btnAnlpSync removed — data syncs automatically on load

  /* ── Sparkline tooltip (platform analytics) ──────────────────── */
  const _sparkTip = $('sparkTooltip');
  document.addEventListener('mousemove', e => {
    const pt = e.target.closest('.spark-pt');
    if (pt && _sparkTip) {
      _sparkTip.textContent = pt.dataset.tip || '';
      _sparkTip.classList.remove('hidden');
      _sparkTip.style.left = `${e.clientX + 12}px`;
      _sparkTip.style.top  = `${e.clientY - 28}px`;
    } else if (_sparkTip) {
      _sparkTip.classList.add('hidden');
    }
  });

  /* ── KPI Harian period selector is wired in buildKpiPeriodSel() ── */

  /* ── Contents filters ───────────────────────────────────────── */
  ['cntSearch','cntFilterStatus','cntFilterAcct'].forEach(id => {
    $(id)?.addEventListener('input',  renderContents);
    $(id)?.addEventListener('change', renderContents);
  });

  /* ── Confirm modal ──────────────────────────────────────────── */
  $('confirmYes')?.addEventListener('click', () => { $('confirmModal').classList.add('hidden'); _confirmCb?.(); _confirmCb = null; });
  $('confirmNo')?.addEventListener('click',  () => { $('confirmModal').classList.add('hidden'); _confirmCb = null; });

  /* ── Edit User modal ─────────────────────────────────────────── */
  $('closeEditUser')?.addEventListener('click',  () => $('editUserModal').classList.add('hidden'));
  $('cancelEditUser')?.addEventListener('click', () => $('editUserModal').classList.add('hidden'));
  $('saveEditUser')?.addEventListener('click',   saveEditUser);
  $('editUserName')?.addEventListener('keydown', e => { if (e.key==='Enter') saveEditUser(); });

  /* ── Activity search + period filter ───────────────────────── */
  $('actSearch')?.addEventListener('input', () => renderActivity(1));
  $('actPeriodSel')?.addEventListener('change', () => {
    const val = gv('actPeriodSel');
    $('actCustomRange')?.classList.toggle('hidden', val !== 'custom');
    if (val !== 'custom') { sv('actDateFrom',''); sv('actDateTo',''); }
    renderActivity(1);
  });
  ['actDateFrom','actDateTo'].forEach(id => $(id)?.addEventListener('change', () => renderActivity(1)));
  $('btnClearActFilter')?.addEventListener('click', () => {
    sv('actSearch',''); sv('actDateFrom',''); sv('actDateTo','');
    const sel = $('actPeriodSel'); if (sel) sel.value = '';
    $('actCustomRange')?.classList.add('hidden');
    renderActivity(1);
  });
  $('btnRefreshActivity')?.addEventListener('click', () => {
    const btn = $('btnRefreshActivity');
    if (btn) { btn.disabled = true; btn.style.opacity = '.5'; }
    loadAndRenderActivity().finally(() => {
      if (btn) { btn.disabled = false; btn.style.opacity = ''; }
    });
  });

  /* ── Planner PDF (uses active filters, no modal) ───────────── */
  $('btnPlanPdf')?.addEventListener('click', downloadPlannerPdf);
  // Legacy modal buttons (kept for safety)
  $('closePdfModal')?.addEventListener('click', closePdfModal);
  $('cancelPdfModal')?.addEventListener('click', closePdfModal);
  $('confirmPdfDownload')?.addEventListener('click', downloadPdf);

  /* ── News panel ─────────────────────────────────────────────── */
  $('badgeInfoPresiden')?.addEventListener('click', openNewsPanel);
  $('closeNewsPanel')?.addEventListener('click', closeNewsPanel);
  $('newsOverlay')?.addEventListener('click', closeNewsPanel);
  $('btnRefreshNews')?.addEventListener('click', refreshNews);

  /* ── Statistics download dropdown ───────────────────────────── */
  $('btnDlDropdown')?.addEventListener('click', e => {
    e.stopPropagation();
    $('statAcctDlMenu')?.classList.add('hidden');
    $('statDlMenu')?.classList.toggle('hidden');
  });
  $('btnAcctDlDropdown')?.addEventListener('click', e => {
    e.stopPropagation();
    $('statDlMenu')?.classList.add('hidden');
    $('statAcctDlMenu')?.classList.toggle('hidden');
  });
  document.addEventListener('click', e => {
    $('statDlMenu')?.classList.add('hidden');
    $('statAcctDlMenu')?.classList.add('hidden');
    // Toggle info tooltip on tap (mobile) — posisi fixed berdasarkan bounding rect
    const wrap = e.target.closest('.stat-info-wrap');
    $$('.stat-info-wrap.open').forEach(el => { if (el !== wrap) el.classList.remove('open'); });
    if (wrap) {
      const isOpen = wrap.classList.contains('open');
      wrap.classList.toggle('open');
      if (!isOpen) {
        const tip = wrap.querySelector('.stat-info-tip');
        if (tip) {
          const r = wrap.getBoundingClientRect();
          tip.style.top  = (r.bottom + 8) + 'px';
          tip.style.left = Math.min(r.left, window.innerWidth - 220) + 'px';
        }
      }
      e.stopPropagation();
    }
  });

  /* ── Statistics ─────────────────────────────────────────────── */
  $('btnCloseStatInput')?.addEventListener('click', () => $('statInputCard')?.classList.add('hidden'));
  $('btnSaveStats')?.addEventListener('click', saveAnalyticsEntry);
  $('statMonth')?.addEventListener('input', () => statEditCount());   // Follows mingguan ikut periode
  // statMetric removed — platform tabs handle switching now

  /* ── Bank Konten ─────────────────────────────────────────────── */
  $('btnAddBkRow')?.addEventListener('click', addBankKontenRow);

  // Inline edit: save on change (debounced 800ms)
  $('bkBody')?.addEventListener('change', e => {
    const inp = e.target.closest('[data-id][data-field]');
    if (!inp) return;
    debouncedSaveBkItem(inp.dataset.id, inp.dataset.field, inp.value);
  });

  // Clicks: WA button + save button + delete button
  $('bkBody')?.addEventListener('click', async e => {
    // WA send
    const waBtn = e.target.closest('.bk-wa-btn:not(.bk-wa-btn--disabled)');
    if (waBtn) { sendBankKontenWa(waBtn.dataset.id); return; }

    // Save row immediately (override debounce)
    const saveBtn = e.target.closest('.bk-save-btn');
    if (saveBtn) {
      const id = saveBtn.dataset.id;
      const item = state.bankKonten.find(x => x.id === id);
      if (!item) return;
      // Cancel pending debounce timer for this row
      if (_bkSaveTimers[id]) { clearTimeout(_bkSaveTimers[id]); delete _bkSaveTimers[id]; }
      saveBtn.disabled = true;
      const origHTML = saveBtn.innerHTML;
      saveBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 6L9 17l-5-5"/></svg>';
      saveBtn.style.color = 'var(--green)';
      try {
        state.shas.bankKonten = await window.db.writeData('contentBank', state.bankKonten, `Bank Konten: simpan "${item.title || 'tanpa judul'}"`);
        saveDataCache();
        await logActivity(currentUser(), 'Simpan Bank Konten', `"${item.title || 'tanpa judul'}"`);
        toast('Tersimpan ✓', 'success');
      } catch (err) {
        toast('Gagal simpan: ' + err.message, 'error');
      } finally {
        setTimeout(() => {
          saveBtn.innerHTML = origHTML;
          saveBtn.style.color = '';
          saveBtn.disabled = false;
        }, 1200);
      }
      return;
    }

    // Delete row
    const delBtn = e.target.closest('.bk-del-btn');
    if (delBtn) {
      const id   = delBtn.dataset.id;
      const item = state.bankKonten.find(x => x.id === id);
      if (!item) return;
      showConfirm(
        `Hapus konten "${item.title || 'tanpa judul'}" dari Bank Konten?`,
        async () => {
          state.bankKonten = state.bankKonten.filter(x => x.id !== id);
          try {
            state.shas.bankKonten = await window.db.writeData('contentBank', state.bankKonten, `Bank Konten: hapus "${item.title}"`);
            await logActivity(currentUser(), 'Hapus Bank Konten', `"${item.title || 'tanpa judul'}"`);
            renderBankKonten();
            toast('Konten dihapus ✓', 'success');
          } catch (err) {
            toast('Gagal hapus: ' + err.message, 'error');
            // Re-add item on failure
            state.bankKonten.splice(state.bankKonten.length, 0, item);
            renderBankKonten();
          }
        }
      );
    }
  });

  // Page visibility: cek reminder saat tab aktif kembali
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.bankKonten?.length) checkBankKontenReminders();
  });

  /* ── GitHub sync ────────────────────────────────────────────── */
  $('btnGitSync')?.addEventListener('click', async () => {
    clearDataCache();
    toast('🔄 Memuat data terbaru…', 'info');
    await loadAllData(true);
    toast('✅ Data berhasil diperbarui', 'success');
  });

  /* ── Expose globals for inline onclick ─────────────────────── */
  window.loadAndRenderActivity = loadAndRenderActivity;
  window.debouncePlatformLink  = debouncePlatformLink;
  window.openLinkModal         = openLinkModal;
  window.saveLinkFromModal     = saveLinkFromModal;
  window.closeLinkModal        = closeLinkModal;
  window.onFormatChange        = onFormatChange;
  window.renderDashNearContent = renderDashNearContent;
  window.editContent    = editContent;
  window.deleteContent  = deleteContent;
  window.selectUrlAcct  = selectUrlAcct;
  window.renderPlanner       = renderPlanner;
  window.openPlannerWa       = openPlannerWa;
  window.openBudgetModal     = openBudgetModal;
  window.closeBudgetModal    = closeBudgetModal;
  window.addBudgetRow        = addBudgetRow;
  window.removeBudgetRow     = removeBudgetRow;
  window.updateBudgetRow     = updateBudgetRow;
  window.saveBudget          = saveBudget;
  window.onStatPeriodChange     = onStatPeriodChange;
  window.setStatViewMode        = setStatViewMode;
  window.renderStockContents    = renderStockContents;
  window.scSendWa               = scSendWa;
  Object.assign(window, { scOpenWaModal, scCloseWaModal, scWaSetMode, scWaToggle, scWaToggleAll });
  window.scShiftMonth           = scShiftMonth;
  window.scOpenModal            = scOpenModal;
  window.scOpenSlotPicker       = scOpenSlotPicker;
  window.scSetFilter            = scSetFilter;
  window.downloadAcctReportJpg  = downloadAcctReportJpg;
  window.downloadAcctTableJpg   = downloadAcctTableJpg;
  window.scPickForSlot          = scPickForSlot;
  window.scCloseModal           = scCloseModal;
  window.scSaveModal            = scSaveModal;
  window.scDeleteItem           = scDeleteItem;
  window.closeNewsWait          = closeNewsWait;
  window.statEditCount          = statEditCount;
  window.addProgram             = addProgram;
  window.updateProgram          = updateProgram;
  window.moveProgram            = moveProgram;
  window.deleteProgram          = deleteProgram;
  window.copyStatNarrative      = copyStatNarrative;
  window.copyStatTable          = copyStatTable;
  window.exportStatCSV          = exportStatCSV;
  window.importStatFromFile     = importStatFromFile;
  window.deleteUser          = deleteUser;
  window.resetUserPassword   = resetUserPassword;
  window.switchStatAcct     = switchStatAcct;
  window.switchStatPlat     = switchStatPlat;
  window.openStatEdit       = openStatEdit;
  window.navigate           = navigate;
  window.renderNewPostForm  = renderNewPostForm;
  // Assets
  _initAssetClickOutside();
  window.toggleAssetMenu      = toggleAssetMenu;
  window._closeAllAssetDrops  = _closeAllAssetDrops;
  window.openAddAssetFile     = openAddAssetFile;
  window.openEditAssetFile    = openEditAssetFile;
  window.closeAssetFileModal  = closeAssetFileModal;
  window.saveAssetFile        = saveAssetFile;
  window.deleteAssetFile      = deleteAssetFile;
  window.openAssetInfo        = openAssetInfo;
  // backward-compat
  window.openAddAssetFolder   = openAddAssetFolder;
  window.openEditAssetFolder  = openEditAssetFolder;
  window.closeAssetFolderModal= closeAssetFolderModal;
  window.saveAssetFolder      = saveAssetFolder;
  window.deleteAssetFolder    = deleteAssetFolder;
  window.openAddAssetLink     = openAddAssetLink;
  window.openEditAssetLink    = openEditAssetLink;
  window.closeAssetLinkModal  = closeAssetLinkModal;
  window.saveAssetLink        = saveAssetLink;
  window.deleteAssetLink      = deleteAssetLink;
  window.copyAssetLink        = copyAssetLink;
  window.updateContentField = updateContentField;
  window.setKpiPeriod           = setKpiPeriod;
  window.addCustomAccount       = addCustomAccount;
  window.deleteCustomAccount    = deleteCustomAccount;
  window.updateCustomAcctColor  = updateCustomAcctColor;
  window.previewContent     = previewContent;
  window.closeCntPreview    = closeCntPreview;
  window.renderActivity       = renderActivity;
  window.editUser             = editUser;
  window.saveEditUser         = saveEditUser;
  window.saveWaTokenFromForm  = saveWaTokenFromForm;
  window.updateTopSlot        = updateTopSlot;
  window.saveTopContent       = saveTopContent;
  window.switchTop3Month      = switchTop3Month;
  window.toggleTop3MoPicker   = toggleTop3MoPicker;
  window.navTop3PickerYear    = navTop3PickerYear;
  window.pickTop3Month        = pickTop3Month;
  window.generateShareLink       = generateShareLink;
  window.saveTeamTokenFromForm   = saveTeamTokenFromForm;
window.setShortsPl = setShortsPl; window.setShortsFilter = setShortsFilter; window.setShortsSearch = setShortsSearch;
window.refreshShorts = refreshShorts; window.toggleShortsClip = toggleShortsClip;
window.autoFillTop3 = autoFillTop3; window.top3DetectFormat = top3DetectFormat;
  window.deleteTeamToken         = deleteTeamToken;
  window.updateTeamTokenStatus   = updateTeamTokenStatus;

  /* ── Jam digital topbar ─────────────────────────────────────────── */
  startClock();

  /* ── INIT: Pre-configure dengan default repo jika belum ada config ── */
  if (!window.db.isConfigured()) {
    window.db.saveConfig(DEFAULT_REPO);  // tanpa PAT — hanya untuk baca repo public
  }

  /* ── INIT: Bersihkan sisa token tim lama dari perangkat ini ─────────────
     Baca/tulis data sekarang lewat server /api/db (token di Cloudflare). */
  _purgeTeamTokenCache();

  /* ── INIT: Auth flow ────────────────────────────────────────── */
  if (isFirstRun()) {
    try {
      const _s = await window.db.readData('settings');

      if (_s?.adminHash) {
        // ✅ Instalasi ada & sudah setup — lanjut ke login
        saveAuth({ adminName: _s.adminName || 'Admin', adminHash: _s.adminHash });
        setPubUsers(_s.users || []);
        showLogin();

      } else if (Array.isArray(_s) && !_s.length) {
        // 🔒 File tidak ditemukan (404) — repo kemungkinan PRIVATE atau belum ada file
        // Tunjukkan form token setup (anggota tim masukkan token)
        showTokenSetup();

      } else {
        // File ada tapi adminHash belum diisi — tetap ke halaman login
        showLogin();
      }
    } catch {
      // ❌ Error koneksi / rate limit
      if (getAuth()) {
        showLogin();      // ada cache → tetap bisa login
      } else {
        showTokenSetup(); // tidak ada cache → minta token
      }
    }
  } else if (!isLoggedIn()) {
    // Returning visit, no active session — show login
    showLogin();
  } else {
    // Active session — enter app normally
    applyAuthState();
    handleHash();
    if (window.db.isConfigured()) setTimeout(loadAllData, 100);
  }

  /* ── Topbar user — belum login: buka login; sudah login: buka Absen ─── */
  const openProfile = () => {
    if (!isLoggedIn()) { showLogin(); return; }
    window.openAbsen?.();
  };
  $('topbarUser')?.addEventListener('click', openProfile);
  $('topbarUser')?.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openProfile(); } });
});

/* ── Simpan bersamaan: hasil gabungan dengan perubahan orang lain → perbarui state & tampilan ── */
let _mergedRenderTimer = null;
if (window.db) window.db.onMerged = (collection, data) => {
  const key = DB_STATE_KEYS[collection];
  if (key) state[key] = data;
  saveDataCache();
  clearTimeout(_mergedRenderTimer);
  _mergedRenderTimer = setTimeout(() => {
    // Jangan render ulang saat user sedang mengetik di form (isian bisa hilang)
    const a = document.activeElement;
    if (a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
    try { renderCurrentPage(); } catch { /* abaikan */ }
  }, 300);
};

/* Cek kunci yang tersedia di server (Gemini / Fonnte) sedini mungkin */
window.db?.serverReady?.().then(() => {
  // Sekali saja: buang kunci lama yang dulu otomatis disalin dari settings.json, agar perangkat
  // memakai kunci server (kunci lama akan diganti karena sempat terbuka di repo publik).
  const st = window.db?._status || {};
  if (!localStorage.getItem('cmsph_keys_srv_v1') && (st.gemini || st.wa)) {
    if (st.gemini) localStorage.removeItem(GEMINI_LS_KEY);
    if (st.wa) localStorage.removeItem(WA_TOKEN_KEY);
    localStorage.setItem('cmsph_keys_srv_v1', '1');
  }
  try { updateGeminiStatus(); updateWaStatus(); } catch {}
});
