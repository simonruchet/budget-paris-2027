// Configuration Supabase conservée telle quelle depuis index.html (clé publique anon uniquement)
export const SUPABASE_URL = "https://pkyaxlagvfttdjhaizir.supabase.co";
export const SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBreWF4bGFndmZ0dGRqaGFpemlyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY5MDQxNjYsImV4cCI6MjExMjQ4MDE2Nn0.D2MoCpGLHGrrIzG6AWwqIg9xzqJArkhMPCncC0x7Y0k";

export const APP_NAME = "Life";
export const APP_VERSION = "2.1.0";
export const LOCAL_PREFS_KEY = "life_prefs_v2";
export const DEMO_STATE_KEY = "life_demo_state_v2";
export const LEGACY_STORAGE_KEY = "paris_2027_simon_jade_v2";

export const CURRENCIES = [
  { code: "CHF", symbol: "CHF", label: "Franc suisse (CHF)", suffix: true },
  { code: "EUR", symbol: "€", label: "Euro (EUR)", suffix: true },
  { code: "USD", symbol: "$", label: "Dollar US (USD)", suffix: false },
  { code: "GBP", symbol: "£", label: "Livre sterling (GBP)", suffix: false },
  { code: "CAD", symbol: "CA$", label: "Dollar canadien (CAD)", suffix: true },
  { code: "JPY", symbol: "¥", label: "Yen japonais (JPY)", suffix: false },
  { code: "SEK", symbol: "kr", label: "Couronne suédoise (SEK)", suffix: true },
  { code: "NOK", symbol: "kr", label: "Couronne norvégienne (NOK)", suffix: true },
];

// Taux indicatifs par défaut vers CHF (l'utilisateur peut saisir le montant réel débité ou le taux exact figé sur chaque dépense)
export const DEFAULT_FX_REF_DATE = "2026-12-29";

export const DEFAULT_RATES_TO_CHF = {
  CHF: 1.0,
  EUR: 0.932,
  USD: 0.885,
  GBP: 1.115,
  CAD: 0.635,
  JPY: 0.0059,
  SEK: 0.082,
  NOK: 0.08,
};

// Palette allégée et vive pour les profils (turquoise exact + rose #ca377d, zéro brun/doublon)
export const PROFILE_COLORS = [
  "#2cc7c1", // Turquoise vif
  "#ca377d", // Rose Jade
  "#3b82f6", // Bleu électrique
  "#8b5cf6", // Violet vif
  "#f97316", // Orange vif
  "#10b981", // Menthe vive
];

// Alias rétro-compatible
export const MEMBER_COLORS = PROFILE_COLORS;

// Palette variée et vive réservée aux catégories (8 couleurs nettement distinctes)
export const CATEGORY_COLORS = [
  "#2cc7c1", // Turquoise
  "#ca377d", // Rose
  "#3b82f6", // Bleu électrique
  "#8b5cf6", // Violet
  "#10b981", // Émeraude vif
  "#f97316", // Orange mandarine
  "#ef4444", // Rouge corail
  "#f59e0b", // Jaune solaire
];

export const ROLE_LABELS = {
  admin: "Admin",
  member: "Membre",
  viewer: "Lecture seule",
};

export const SPLIT_MODE_LABELS = {
  equal: "Égal",
  percentage: "%",
  weights: "Parts",
  exact: "Fixe",
  single: "Pour 1 pers.",
};

export const QUICK_CURRENCIES = ["CHF", "EUR"];

export const STARTER_BUDGET_TEMPLATE = [
  { label: "Logement", short_label: "Logement", color: "#2cc7c1", budget_cents: 100000, hint: "Loyer, Airbnb" },
  { label: "Courses & restos", short_label: "Courses", color: "#10b981", budget_cents: 40000, hint: "Supermarchés, repas" },
  { label: "Transports", short_label: "Transport", color: "#ca377d", budget_cents: 15000, hint: "Train, métro" },
  { label: "Sorties", short_label: "Sorties", color: "#f97316", budget_cents: 20000, hint: "Bars, concerts, ciné" },
  { label: "Divers", short_label: "Divers", color: "#8b5cf6", budget_cents: 15000, hint: "Imprévus" },
];

export const FREQUENCY_LABELS = {
  weekly: "Hebdomadaire",
  monthly: "Mensuel",
  yearly: "Annuel",
};

export function getSuggestedFxRate(fromCurrency, toCurrency) {
  const from = (fromCurrency || "CHF").toUpperCase();
  const to = (toCurrency || "CHF").toUpperCase();
  if (from === to) return 1;
  const fromChf = DEFAULT_RATES_TO_CHF[from];
  const toChf = DEFAULT_RATES_TO_CHF[to];
  if (!fromChf || !toChf) return 1;
  return Number((fromChf / toChf).toFixed(6));
}
