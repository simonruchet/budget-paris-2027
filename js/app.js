import {
  LOCAL_PREFS_KEY,
  DEFAULT_FX_REF_DATE,
  PROFILE_COLORS,
  ROLE_LABELS,
  SPLIT_MODE_LABELS,
  FREQUENCY_LABELS,
  STARTER_BUDGET_TEMPLATE,
} from "./config.js";
import {
  formatCents,
  convertToGroupCents,
  convertDisplayCents,
  getExpenseDisplayAmounts,
  computeCategoryDisplay,
  computeBudgetTrackedTotals,
  getLocalISODate,
  computeSplits,
  computeMemberBalances,
  computeMinimalSettlements,
  computeCategoryBudgets,
  computeGlobalBudgetStatus,
  filterExpenses,
  getDueOccurrences,
  advanceRecurringDate,
} from "./finance.js";
import {
  escapeHtml,
  haptic,
  formatDateFR,
  formatDateTimeFR,
  debounce,
  copyToClipboard,
  formatErrorMessage,
} from "./utils.js";
import {
  exportExpensesCSV,
  exportGroupJSON,
  buildWhatsAppSummary,
} from "./export.js";
import * as sbApi from "./supabase-client.js";
import {
  isNetworkError,
  saveGroupSnapshot,
  loadGroupSnapshot,
  deleteGroupSnapshot,
  clearOutboxForGroup,
  getOutbox,
  enqueueOperation,
  applyOutboxToSnapshot,
  replayOutbox,
} from "./offline-queue.js";
import { demoStore } from "./demo-store.js";
import {
  closeModal,
  openConfirmSheet,
  openExpenseModal,
  openMemberProfileModal,
  openAddMemberModal,
  openGlobalBudgetModal,
  openGroupSwitcherModal,
  openSettlementModal,
  openCategoryModal,
  openCategoryDetailModal,
  openRecurringModal,
  openDisplayFxModal,
} from "./modals.js";

class LifeApp {
  constructor() {
    this.session = null;
    this.profile = null;
    this.isDemoMode = false;
    this.authMode = "login";
    this.pendingInviteCode = this.readInviteFromUrl();

    const prefs = this.loadPrefs();
    this.displayCurrency = prefs.displayCurrency || "CHF";
    this.displayFxRate = Number(prefs.displayFxRate) > 0 ? Number(prefs.displayFxRate) : 0.932;
    this.displayFxUpdatedAt = prefs.displayFxUpdatedAt || DEFAULT_FX_REF_DATE;

    this.groups = [];
    this.activeGroupId = null;
    this.activeTab = "overview";
    this.isSyncing = false;
    this.myQuickSelectedColor = "#2cc7c1";

    // Filtres Dépenses strictement séparés
    this.selectedMemberIds = new Set(); // vide = tous les membres
    this.selectedCategoryId = "all"; // "all" ou uuid
    this.expenseSearch = "";
    this.expenseSort = "date_desc";
    this.expensesVisibleLimit = 25;

    // Dernier snapshot serveur brut + vue projetée avec file hors-ligne
    this.lastServerData = null;
    this.data = {
      group: null,
      members: [],
      categories: [],
      expenses: [],
      splits: [],
      settlements: [],
      recurring: [],
      auditLogs: [],
    };

    this.deferredInstallPrompt = null;
    this.toastTimer = null;
    this.debouncedRealtimeRefresh = debounce(() => {
      this.refreshActiveGroup({ silent: true });
    }, 280);
  }

  readInviteFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("join");
    return code ? code.trim().toUpperCase() : null;
  }

  clearInviteFromUrl() {
    const url = new URL(window.location.href);
    if (url.searchParams.has("join")) {
      url.searchParams.delete("join");
      window.history.replaceState({}, "", url.toString());
    }
  }

  loadPrefs() {
    try {
      return JSON.parse(localStorage.getItem(LOCAL_PREFS_KEY) || "{}");
    } catch (_) {
      return {};
    }
  }

  savePrefs(patch) {
    const merged = { ...this.loadPrefs(), ...patch };
    localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(merged));
  }

  /**
   * Indique si la devise d'affichage active diffère de la devise de base du groupe.
   */
  isDisplayConverted() {
    const baseCur = (this.data.group?.base_currency || "CHF").toUpperCase();
    const dispCur = (this.displayCurrency || baseCur).toUpperCase();
    return Boolean(this.data.group) && dispCur !== baseCur;
  }

  /**
   * Formate un montant stocké dans la devise de base du groupe vers la devise d'affichage active (CHF/EUR).
   * Passe `{ approxIfConverted: true }` pour préfixer par `≈ ` lorsqu'il s'agit d'une conversion d'affichage.
   */
  fmtAmount(baseCents, opts = {}) {
    const baseCur = this.data.group?.base_currency || "CHF";
    const dispCur = this.displayCurrency || baseCur;
    const converted = convertDisplayCents(baseCents, baseCur, dispCur, this.displayFxRate);
    const formatted = formatCents(converted, dispCur, opts);
    if (opts.approxIfConverted && this.isDisplayConverted() && converted !== 0) {
      return `≈ ${formatted}`;
    }
    return formatted;
  }

  toast(message, isError = false) {
    const el = document.getElementById("toast");
    el.textContent = message;
    el.className = "toast show" + (isError ? " error" : "");
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove("show"), 3000);
  }

  setSyncStatus(state, title) {
    const btn = document.getElementById("syncStatusBtn");
    btn.className = "sync-dot-btn " + state;
    btn.title = title;
    this.updatePendingBadge();
  }

  updatePendingBadge() {
    const badge = document.getElementById("pendingSyncBadge");
    if (!badge) return;
    if (this.isDemoMode) {
      badge.classList.add("hidden");
      return;
    }
    const count = getOutbox(this.activeGroupId).length;
    if (count > 0) {
      badge.textContent = String(count);
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  }

  getDefaultDisplayName() {
    if (this.isDemoMode) return "Simon";
    return (
      this.profile?.display_name ||
      this.session?.user?.user_metadata?.display_name ||
      this.session?.user?.email?.split("@")[0] ||
      "Membre"
    );
  }

  getMyMember() {
    if (!this.data.members.length) return null;
    if (this.isDemoMode) {
      return this.data.members.find((m) => m.user_id === "demo-user") || this.data.members[0];
    }
    const uid = this.session?.user?.id;
    return this.data.members.find((m) => m.user_id === uid) || null;
  }

  getMyRole() {
    if (this.isDemoMode) return "admin";
    return this.getMyMember()?.role || "viewer";
  }

  canWrite() {
    const r = this.getMyRole();
    return r === "admin" || r === "member";
  }

  isAdmin() {
    return this.getMyRole() === "admin";
  }

  // ==========================================================================
  // DÉMARRAGE & ÉVÉNEMENTS
  // ==========================================================================

  async waitForSupabaseSdk(timeoutMs = 3500) {
    const start = Date.now();
    while (!window.supabase && Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  markBooted() {
    window.__lifeBooted = true;
    document.getElementById("bootLoader")?.classList.add("hidden");
  }

  onId(id, event, handler) {
    const el = document.getElementById(id);
    if (el) el.addEventListener(event, handler);
  }

  async init() {
    this.bindEvents();
    this.syncCurrencySwitchUI();
    const fxEl = document.getElementById("displayFxRateInput");
    if (fxEl) fxEl.value = String(this.displayFxRate);
    this.registerServiceWorker();

    if (this.pendingInviteCode) {
      const banner = document.getElementById("pendingInviteBanner");
      if (banner) {
        banner.textContent = `Code ${this.pendingInviteCode} détecté — connecte-toi pour rejoindre.`;
        banner.classList.remove("hidden");
      }
    }

    try {
      await this.waitForSupabaseSdk();
      const session = await sbApi.getSession();
      this.session = session;
      sbApi.onAuthStateChange((event, newSession) => {
        if (this.isDemoMode) return;
        const prevUid = this.session?.user?.id;
        this.session = newSession;
        if (event === "SIGNED_IN" && newSession?.user?.id !== prevUid) {
          this.bootAuthenticated();
        } else if (event === "SIGNED_OUT") {
          this.showAuthScreen();
        }
      });

      if (session) {
        await this.bootAuthenticated();
      } else {
        this.showAuthScreen();
      }
    } catch (err) {
      this.showAuthScreen();
      this.toast(formatErrorMessage(err), true);
    }
  }

  registerServiceWorker() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  syncCurrencySwitchUI() {
    document.querySelectorAll("#globalCurrencySwitch [data-display-cur]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.displayCur === this.displayCurrency);
    });
  }

  bindEvents() {
    // Fermeture tiroir
    this.onId("modalCloseBtn", "click", closeModal);
    this.onId("modalRoot", "click", (e) => {
      if (e.target.id === "modalRoot") closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeModal();
    });

    // Switch devise CHF / EUR permanent dans la topbar
    document.querySelectorAll("#globalCurrencySwitch [data-display-cur]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextCur = btn.dataset.displayCur;
        if (nextCur === this.displayCurrency) return;
        haptic(8);
        this.displayCurrency = nextCur;
        this.savePrefs({ displayCurrency: nextCur });
        this.syncCurrencySwitchUI();
        if (this.data.group) this.renderAll();
        this.toast(`Affichage en ${nextCur}`);
      });
    });

    // Taux d'affichage 1 EUR = X CHF
    this.onId("displayFxRateInput", "change", (e) => {
      const val = Number(String(e.target.value).replace(",", "."));
      if (val > 0) {
        this.updateDisplayFxRate(val);
      }
    });

    // Auth tabs
    document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.authMode = btn.dataset.authMode;
        document
          .querySelectorAll("[data-auth-mode]")
          .forEach((b) => b.classList.toggle("active", b === btn));
        document
          .getElementById("authNameField")
          ?.classList.toggle("hidden", this.authMode === "login");
        document
          .getElementById("authPasswordField")
          ?.classList.toggle("hidden", this.authMode === "magic");
        const pwdEl = document.getElementById("authPassword");
        if (pwdEl) pwdEl.required = this.authMode !== "magic";
        const subBtn = document.getElementById("authSubmitBtn");
        if (subBtn) {
          subBtn.textContent =
            this.authMode === "login"
              ? "Connexion"
              : this.authMode === "signup"
              ? "Créer le compte"
              : "Envoyer le lien";
        }
        document.getElementById("authFeedback")?.classList.add("hidden");
      });
    });

    this.onId("authForm", "submit", (e) => {
      e.preventDefault();
      this.handleAuthSubmit();
    });

    this.onId("enterDemoBtn", "click", () => this.enterDemoMode());
    this.onId("exitDemoBtn", "click", () => {
      this.isDemoMode = false;
      this.showAuthScreen();
    });

    // Navigation onglets
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic(6);
        this.switchTab(btn.dataset.tab);
      });
    });
    document.querySelectorAll("[data-goto-tab]").forEach((btn) => {
      btn.addEventListener("click", () => this.switchTab(btn.dataset.gotoTab));
    });

    // Topbar : groupe & bouton de reconnexion/synchro complète
    this.onId("openGroupSwitcherBtn", "click", () => openGroupSwitcherModal(this, "list"));

    this.onId("syncStatusBtn", "click", () => {
      haptic(8);
      if (this.isDemoMode) {
        this.toast("Mode démo local");
      } else {
        this.forceReconnectAndSync({ showToast: true });
      }
    });

    this.onId("retryLoadBtn", "click", () => {
      this.bootAuthenticated();
    });
    this.onId("bannerResetCacheBtn", "click", () => {
      this.confirmResetCache();
    });
    this.onId("accountResetCacheBtn", "click", () => {
      this.confirmResetCache();
    });
    this.onId("bannerSignOutBtn", "click", async () => {
      try {
        await sbApi.signOut();
      } catch (_) {}
      this.session = null;
      this.showAuthScreen();
    });

    const triggerAddExpense = () => {
      if (!this.data.group) return;
      if (!this.canWrite()) {
        this.toast("Mode lecture seule", true);
        return;
      }
      haptic(10);
      openExpenseModal(this, null);
    };
    this.onId("homeAddExpBtn", "click", triggerAddExpense);
    this.onId("mobileFabAddBtn", "click", triggerAddExpense);

    this.onId("emptyCreateGroupBtn", "click", () => openGroupSwitcherModal(this, "create"));
    this.onId("emptyJoinGroupBtn", "click", () => openGroupSwitcherModal(this, "join"));

    // Filtres & recherche dépenses
    this.onId("expenseSearchInput", "input", (e) => {
      this.expenseSearch = e.target.value;
      this.expensesVisibleLimit = 25;
      this.renderExpenses();
    });
    this.onId("expenseSortSelect", "change", (e) => {
      this.expenseSort = e.target.value;
      this.expensesVisibleLimit = 25;
      this.renderExpenses();
    });
    this.onId("clearFiltersBtn", "click", () => {
      haptic(8);
      this.selectedMemberIds.clear();
      this.selectedCategoryId = "all";
      this.expenseSearch = "";
      this.expensesVisibleLimit = 25;
      const sEl = document.getElementById("expenseSearchInput");
      if (sEl) sEl.value = "";
      this.renderExpenses();
    });

    // Soldes / Budgets / Récurrents
    this.onId("openManualSettlementBtn", "click", () => {
      if (this.canWrite()) openSettlementModal(this, null);
    });
    this.onId("addCategoryBtn", "click", () => {
      if (this.canWrite()) openCategoryModal(this, null);
    });
    this.onId("applyStarterTemplateBtn", "click", () => {
      this.handleApplyStarterTemplate();
    });
    this.onId("addRecurringBtn", "click", () => {
      if (this.canWrite()) openRecurringModal(this, null);
    });
    this.onId("generateDueBtn", "click", () => {
      this.handleGenerateAllDueRecurring();
    });

    // Groupe → Mon compte (édition rapide pseudo + couleur)
    this.onId("myProfileQuickForm", "submit", async (e) => {
      e.preventDefault();
      const me = this.getMyMember();
      if (!me) return;
      const pseudo = document.getElementById("myQuickPseudo")?.value.trim();
      if (!pseudo) return;
      const btn = document.getElementById("myQuickProfileSaveBtn");
      if (btn) btn.disabled = true;
      try {
        await this.handleUpdateMemberProfile(me, {
          displayName: pseudo,
          color: this.myQuickSelectedColor || me.color,
          initialGrantCents: me.initial_grant_cents || 0,
          role: me.role,
        });
        haptic(12);
      } catch (err) {
        this.toast(formatErrorMessage(err), true);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // Groupe & Exports
    this.onId("copyInviteLinkBtn", "click", async () => {
      if (!this.data.group) return;
      const url = `${window.location.origin}${window.location.pathname}?join=${this.data.group.invite_code}`;
      const ok = await copyToClipboard(url);
      haptic(10);
      this.toast(ok ? "Lien copié ✓" : `Code : ${this.data.group.invite_code}`, !ok);
    });
    this.onId("rotateInviteCodeBtn", "click", async () => {
      if (!this.isAdmin() || this.isDemoMode) return;
      if (!confirm("Créer un nouveau code ? L'ancien ne marchera plus.")) return;
      try {
        await sbApi.rotateInviteCode(this.activeGroupId);
        await this.refreshActiveGroup();
        this.toast("Nouveau code prêt ✓");
      } catch (err) {
        this.toast(formatErrorMessage(err), true);
      }
    });
    this.onId("addMemberBtn", "click", () => {
      if (!this.isAdmin()) {
        this.toast("Réservé aux admins", true);
        return;
      }
      openAddMemberModal(this);
    });
    this.onId("exportCsvBtn", "click", () => {
      if (!this.data.group) return;
      exportExpensesCSV(this.data);
      this.toast("CSV téléchargé ✓");
    });
    this.onId("exportJsonBtn", "click", () => {
      if (!this.data.group) return;
      exportGroupJSON(this.data);
      this.toast("JSON téléchargé ✓");
    });
    this.onId("copyWhatsAppBtn", "click", async () => {
      if (!this.data.group) return;
      const balances = computeMemberBalances(
        this.data.members,
        this.data.expenses,
        this.data.splits,
        this.data.settlements
      );
      const budgets = computeCategoryBudgets(this.data.categories, this.data.expenses);
      const transfers = computeMinimalSettlements(balances);
      const text = buildWhatsAppSummary({
        group: this.data.group,
        balances,
        budgets,
        transfers,
        expenses: this.data.expenses,
      });
      const ok = await copyToClipboard(text);
      this.toast(ok ? "Copié ✓" : "Copie impossible", !ok);
    });
    this.onId("importLegacyBtn", "click", () => {
      if (this.isDemoMode || !this.canWrite()) return;
      openConfirmSheet({
        title: "Importer l'ancien historique ?",
        message: "Importer les anciennes dépenses de `paris_expenses` dans ce groupe ?",
        note: "Aucune dépense actuelle ne sera supprimée.",
        confirmLabel: "Importer",
        cancelLabel: "Annuler",
        onConfirm: async () => {
          try {
            const count = await sbApi.importLegacyParisExpenses(
              this.data.group,
              this.data.members,
              this.data.categories
            );
            await this.refreshActiveGroup();
            this.toast(count > 0 ? `${count} importée(s) ✓` : "Rien à importer");
          } catch (err) {
            this.toast(formatErrorMessage(err), true);
          }
        },
      });
    });
    this.onId("signOutBtn", "click", async () => {
      if (this.isDemoMode) {
        this.isDemoMode = false;
        this.showAuthScreen();
        return;
      }
      const pending = getOutbox().length;
      const doSignOut = async () => {
        try {
          await sbApi.signOut();
          this.session = null;
          this.showAuthScreen();
        } catch (err) {
          this.toast(formatErrorMessage(err), true);
        }
      };
      if (pending > 0) {
        openConfirmSheet({
          title: "Modifications non synchronisées",
          message: `Tu as ${pending} modification(s) hors-ligne en attente d'envoi.`,
          note: "Reconnecte-toi au réseau avant de te déconnecter si tu veux les envoyer maintenant.",
          confirmLabel: "Se déconnecter quand même",
          cancelLabel: "Annuler",
          danger: true,
          onConfirm: doSignOut,
        });
        return;
      }
      await doSignOut();
    });

    // Retour Wi-Fi / 4G & sortie de veille : reconnexion auto + replay file hors-ligne
    window.addEventListener("online", () => {
      if (!this.isDemoMode && this.activeGroupId) {
        this.forceReconnectAndSync({ showToast: true });
      }
    });
    window.addEventListener("offline", () => {
      if (!this.isDemoMode) {
        this.setSyncStatus("offline", "Hors ligne — modifications gardées en local");
        this.toast("Hors ligne : tes ajouts seront synchronisés au retour du réseau");
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (
        document.visibilityState === "visible" &&
        !this.isDemoMode &&
        this.activeGroupId &&
        navigator.onLine !== false
      ) {
        this.forceReconnectAndSync({ showToast: false });
      }
    });

    // Installation PWA
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e;
      document.getElementById("installPwaBtn").style.display = "inline-flex";
    });
    document.getElementById("installPwaBtn").addEventListener("click", async () => {
      if (!this.deferredInstallPrompt) return;
      this.deferredInstallPrompt.prompt();
      await this.deferredInstallPrompt.userChoice;
      this.deferredInstallPrompt = null;
      document.getElementById("installPwaBtn").style.display = "none";
    });
  }

  // ==========================================================================
  // AUTH, RECONNETION COMPLÈTE & FILE HORS-LIGNE
  // ==========================================================================

  showAuthScreen() {
    this.markBooted();
    sbApi.unsubscribeRealtime();
    document.getElementById("authScreen").classList.remove("hidden");
    document.getElementById("appShell").classList.add("hidden");
    document.getElementById("bottomNav").classList.add("hidden");
    document.getElementById("mobileFabAddBtn").classList.add("hidden");
  }

  showAppShell() {
    this.markBooted();
    document.getElementById("authScreen").classList.add("hidden");
    document.getElementById("appShell").classList.remove("hidden");
    document.getElementById("bottomNav").classList.remove("hidden");
    document.getElementById("demoBanner").classList.toggle("hidden", !this.isDemoMode);
    document.getElementById("schemaErrorBanner").classList.add("hidden");
  }

  async handleAuthSubmit() {
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPassword").value;
    const displayName = document.getElementById("authDisplayName").value.trim();
    const btn = document.getElementById("authSubmitBtn");
    const feedback = document.getElementById("authFeedback");

    feedback.classList.add("hidden");
    btn.disabled = true;

    try {
      if (this.authMode === "login") {
        await sbApi.signInWithPassword(email, password);
        this.toast("Connecté ✓");
      } else if (this.authMode === "signup") {
        const res = await sbApi.signUpWithPassword(email, password, displayName);
        if (!res.session) {
          feedback.textContent = "Confirme ton e-mail puis connecte-toi.";
          feedback.classList.remove("hidden");
        } else {
          this.toast("Bienvenue ✓");
        }
      } else {
        await sbApi.signInWithMagicLink(email, displayName);
        feedback.textContent = "Lien envoyé par e-mail !";
        feedback.classList.remove("hidden");
      }
    } catch (err) {
      feedback.textContent = formatErrorMessage(err);
      feedback.classList.remove("hidden");
    } finally {
      btn.disabled = false;
    }
  }

  async enterDemoMode() {
    this.isDemoMode = true;
    this.showAppShell();
    this.setSyncStatus("demo", "Mode démo local");
    this.groups = demoStore.fetchMyGroups();
    await this.selectGroup(this.groups[0].id);
  }

  async bootAuthenticated() {
    this.isDemoMode = false;
    this.showAppShell();
    this.setSyncStatus("syncing", "Chargement…");

    const prefs = this.loadPrefs();

    try {
      if (this.session?.user?.id) {
        this.profile = await sbApi.fetchMyProfile(this.session.user.id).catch(() => null);
      }

      if (this.pendingInviteCode) {
        try {
          const joinedId = await sbApi.joinGroupByCode(
            this.pendingInviteCode,
            this.getDefaultDisplayName()
          );
          this.savePrefs({ activeGroupId: joinedId });
          this.toast("Groupe rejoint ✓");
        } catch (err) {
          this.toast(formatErrorMessage(err), true);
        } finally {
          this.pendingInviteCode = null;
          this.clearInviteFromUrl();
        }
      }

      this.groups = await sbApi.fetchMyGroups();

      if (this.groups.length === 0) {
        this.activeGroupId = null;
        this.data.group = null;
        this.setSyncStatus("live", "Connecté");
        this.renderAll();
        return;
      }

      const targetId =
        this.groups.find((g) => g.id === prefs.activeGroupId)?.id || this.groups[0].id;
      await this.selectGroup(targetId);
    } catch (err) {
      // Si hors-ligne au démarrage et cache local présent : charger immédiatement le cache !
      if (isNetworkError(err) && prefs.activeGroupId) {
        const cached = loadGroupSnapshot(prefs.activeGroupId);
        if (cached && cached.group) {
          this.activeGroupId = prefs.activeGroupId;
          this.groups = [cached.group];
          this.lastServerData = cached;
          this.data = applyOutboxToSnapshot(cached, this.activeGroupId);
          this.setSyncStatus("offline", "Hors ligne — cache local actif");
          this.renderAll();
          this.toast("Hors ligne : affichage des données locales");
          return;
        }
      }

      const msg = String(err?.message || "");
      const banner = document.getElementById("schemaErrorBanner");
      const text = document.getElementById("schemaErrorText");
      this.setSyncStatus("offline", formatErrorMessage(err));
      if (msg.includes("does not exist") || msg.includes("42P01") || msg.includes("schema cache")) {
        text.textContent = "Exécute `supabase/schema.sql` dans Supabase SQL Editor puis réessaie.";
      } else if (msg.includes("permission denied") || msg.includes("42501")) {
        text.textContent = "Relance `supabase/schema.sql` (droits GRANT) puis réessaie.";
      } else {
        text.textContent = formatErrorMessage(err);
      }
      banner.classList.remove("hidden");
    }
  }

  confirmResetCache() {
    const pending = this.isDemoMode ? 0 : getOutbox().length;
    openConfirmSheet({
      title: "Vider le cache de l'app ?",
      message:
        "Cette action recharge uniquement les fichiers de l'application (interface) sur ce téléphone.\nToutes tes dépenses, budgets, catégories et groupes enregistrés sur le serveur sont conservés intacts.",
      note:
        pending > 0
          ? `Attention : ${pending} modification(s) hors-ligne ne sont pas encore envoyées. Synchronise d'abord si possible.`
          : "Aucune donnée enregistrée dans Life ne sera supprimée.",
      confirmLabel: "Vider le cache & recharger",
      cancelLabel: "Annuler",
      danger: pending > 0,
      onConfirm: () => {
        if (typeof window.__lifeHardReset === "function") {
          window.__lifeHardReset();
        }
      },
    });
  }

  async selectGroup(groupId) {
    this.activeGroupId = groupId;
    this.selectedMemberIds.clear();
    this.selectedCategoryId = "all";
    this.expenseSearch = "";
    this.expensesVisibleLimit = 25;
    const searchEl = document.getElementById("expenseSearchInput");
    if (searchEl) searchEl.value = "";
    this.savePrefs({ activeGroupId: groupId });
    await this.forceReconnectAndSync({ showToast: false });
  }

  attachRealtime() {
    if (this.isDemoMode || !this.activeGroupId) return;
    sbApi.subscribeGroupRealtime(
      this.activeGroupId,
      () => {
        this.setSyncStatus("syncing", "Mise à jour…");
        this.debouncedRealtimeRefresh();
      },
      (status) => {
        if (status === "SUBSCRIBED") {
          const pending = getOutbox(this.activeGroupId).length;
          this.setSyncStatus(
            pending > 0 ? "syncing" : "live",
            pending > 0 ? `${pending} modif(s) en attente` : "En direct"
          );
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          this.setSyncStatus("offline", "Temps réel déconnecté — appuie pour reconnecter");
        }
      }
    );
  }

  /**
   * Exécute une opération issue de la file d'attente hors-ligne contre Supabase.
   */
  async executeQueuedOperation(op) {
    const p = op.payload || {};
    if (op.type === "expense_save") {
      await sbApi.saveExpense({ ...p, expenseId: p.expenseId && !String(p.expenseId).startsWith("offline-") ? p.expenseId : null });
    } else if (op.type === "expense_delete") {
      await sbApi.deleteExpense(p.expenseId, p.expectedVersion ?? null);
      if (p.receiptPath) {
        sbApi.deleteReceiptFile(p.receiptPath).catch(() => {});
      }
    } else if (op.type === "settlement_create") {
      await sbApi.createSettlement(p);
    } else if (op.type === "settlement_delete") {
      await sbApi.deleteSettlement(p.settlementId);
    } else if (op.type === "category_save") {
      await sbApi.saveCategory(op.groupId, {
        ...p.cat,
        id: p.cat?.id && !String(p.cat.id).startsWith("offline-") ? p.cat.id : null,
      });
    } else if (op.type === "category_delete") {
      await sbApi.deleteCategory(op.groupId, p.cat);
    } else if (op.type === "member_profile") {
      await sbApi.updateMemberProfile(op.groupId, p.memberId, {
        displayName: p.displayName,
        color: p.color,
        initialGrantCents: p.initialGrantCents,
      });
      if (this.isAdmin() && p.roleChanged && p.role) {
        await sbApi.updateMemberRole(p.memberId, p.role);
      }
    } else if (op.type === "global_budget") {
      await sbApi.updateGroupGlobalBudget(op.groupId, p.globalBudgetCents);
    }
  }

  /**
   * Reconnexion complète déclenchée par le bouton voyant ou le retour du Wi-Fi :
   * 1. Vérifie/rafraîchit la session Auth Supabase
   * 2. Rejoue la file d'attente hors-ligne (FIFO)
   * 3. Ré-abonne Supabase Realtime
   * 4. Recharge les données fraîches du serveur et met à jour le cache local
   * Sépare strictement les erreurs réseau/Supabase du rendu UI.
   */
  async forceReconnectAndSync({ showToast = false } = {}) {
    if (this.isDemoMode) {
      await this.refreshActiveGroup({ showToast });
      return;
    }
    if (!this.activeGroupId) {
      await this.bootAuthenticated();
      return;
    }
    if (this.isSyncing) return;
    this.isSyncing = true;
    this.setSyncStatus("syncing", "Reconnexion…");

    let replayResult = { applied: 0, remaining: 0, networkError: null, conflicts: [], droppedErrors: [] };

    try {
      // 1. Auth fraîche
      this.session = await sbApi.ensureFreshSession();

      // 2. Replay des modifications hors-ligne en attente
      if (getOutbox(this.activeGroupId).length > 0) {
        replayResult = await replayOutbox(
          (op) => this.executeQueuedOperation(op),
          this.activeGroupId
        );
        if (replayResult.networkError) {
          throw replayResult.networkError;
        }
      }

      // 3. Refetch serveur + sauvegarde snapshot cache
      const fresh = await sbApi.fetchGroupData(this.activeGroupId);
      if (fresh.group && fresh.group.global_budget_cents === undefined) {
        const prefs = this.loadPrefs();
        fresh.group.global_budget_cents = prefs.fallbackGlobalBudgets?.[fresh.group.id] || 0;
      }
      this.lastServerData = fresh;
      saveGroupSnapshot(this.activeGroupId, fresh);
      this.data = applyOutboxToSnapshot(fresh, this.activeGroupId);

      const idx = this.groups.findIndex((g) => g.id === fresh.group.id);
      if (idx >= 0) this.groups[idx] = fresh.group;

      document.getElementById("schemaErrorBanner").classList.add("hidden");

      // 4. Ré-abonnement Realtime propre
      this.attachRealtime();
      this.setSyncStatus("live", "En direct");

      if (replayResult.conflicts.length > 0) {
        this.toast(
          `${replayResult.conflicts.length} conflit(s) détecté(s) : version serveur conservée`,
          true
        );
      } else if (replayResult.droppedErrors.length > 0) {
        this.toast(formatErrorMessage(replayResult.droppedErrors[0].message), true);
      } else if (replayResult.applied > 0) {
        this.toast(`${replayResult.applied} modif(s) synchronisée(s) ✓`);
      } else if (showToast) {
        this.toast("Reconnecté & à jour ✓");
      }
    } catch (err) {
      const msg = formatErrorMessage(err);
      this.setSyncStatus("offline", msg);

      // Si on a un cache local, l'afficher sans crasher l'écran
      if (!this.data.group) {
        const cached = loadGroupSnapshot(this.activeGroupId);
        if (cached) {
          this.lastServerData = cached;
          this.data = applyOutboxToSnapshot(cached, this.activeGroupId);
        }
      }

      if (showToast || String(err?.message || "").includes("AUTH_REQUIRED")) {
        this.toast(msg, true);
      }
    } finally {
      this.isSyncing = false;
      this.updatePendingBadge();
    }

    // Rendu UI isolé hors du try/catch réseau : une erreur de rendu ne passe JAMAIS le voyant au rouge !
    this.renderAll();
  }

  async refreshActiveGroup({ silent = false, showToast = false } = {}) {
    if (!this.activeGroupId) return;
    if (this.isDemoMode) {
      this.groups = demoStore.fetchMyGroups();
      this.data = demoStore.fetchGroupData(this.activeGroupId);
      this.renderAll();
      if (showToast) this.toast("À jour ✓");
      return;
    }

    if (!silent) this.setSyncStatus("syncing", "Synchro…");
    try {
      const fresh = await sbApi.fetchGroupData(this.activeGroupId);
      if (fresh.group && fresh.group.global_budget_cents === undefined) {
        const prefs = this.loadPrefs();
        fresh.group.global_budget_cents = prefs.fallbackGlobalBudgets?.[fresh.group.id] || 0;
      }
      this.lastServerData = fresh;
      saveGroupSnapshot(this.activeGroupId, fresh);
      this.data = applyOutboxToSnapshot(fresh, this.activeGroupId);
      const idx = this.groups.findIndex((g) => g.id === fresh.group.id);
      if (idx >= 0) this.groups[idx] = fresh.group;

      const pending = getOutbox(this.activeGroupId).length;
      this.setSyncStatus(
        pending > 0 ? "syncing" : "live",
        pending > 0 ? `${pending} modif(s) en attente` : "En direct"
      );
      if (showToast) this.toast("À jour ✓");
    } catch (err) {
      this.setSyncStatus("offline", formatErrorMessage(err));
      if (!silent) this.toast(formatErrorMessage(err), true);
    }

    // Rendu isolé
    this.renderAll();
  }

  applyOfflineOptimisticUpdate() {
    const base = this.lastServerData || loadGroupSnapshot(this.activeGroupId) || this.data;
    this.data = applyOutboxToSnapshot(base, this.activeGroupId);
    this.setSyncStatus("offline", "Hors ligne — modifications en attente");
    this.renderAll();
  }

  // ==========================================================================
  // ACTIONS MÉTIER (EN LIGNE + FALLBACK HORS-LIGNE PROPRE)
  // ==========================================================================

  async handleCreateGroup(opts) {
    const group = this.isDemoMode ? demoStore.createGroup(opts) : await sbApi.createGroup(opts);
    this.groups = this.isDemoMode ? demoStore.fetchMyGroups() : await sbApi.fetchMyGroups();
    await this.selectGroup(group.id);
    this.toast(`« ${group.name} » créé ✓`);
  }

  async handleUpdateGroup(groupId, patch) {
    const updated = this.isDemoMode
      ? demoStore.updateGroupSettings(groupId, patch)
      : await sbApi.updateGroupSettings(groupId, patch);
    this.groups = this.isDemoMode ? demoStore.fetchMyGroups() : await sbApi.fetchMyGroups();
    if (this.activeGroupId === groupId) {
      if (this.data.group) Object.assign(this.data.group, updated);
      await this.refreshActiveGroup({ silent: true });
    } else {
      this.renderAll();
    }
    this.toast("Groupe mis à jour ✓");
  }

  async handleDeleteGroup(group) {
    const targetId = group.id;
    if (this.isDemoMode) {
      demoStore.deleteGroup(targetId);
    } else {
      await sbApi.deleteGroup(targetId);
    }
    deleteGroupSnapshot(targetId);
    clearOutboxForGroup(targetId);

    this.groups = this.isDemoMode ? demoStore.fetchMyGroups() : await sbApi.fetchMyGroups();
    if (this.activeGroupId === targetId) {
      sbApi.unsubscribeRealtime();
      this.lastServerData = null;
      if (this.groups.length > 0) {
        await this.selectGroup(this.groups[0].id);
      } else {
        this.activeGroupId = null;
        this.savePrefs({ activeGroupId: null });
        this.data = {
          group: null,
          members: [],
          categories: [],
          expenses: [],
          splits: [],
          settlements: [],
          recurring: [],
          auditLogs: [],
        };
        this.renderAll();
      }
    }
    this.toast(`« ${group.name} » supprimé ✓`);
  }

  async handleJoinGroup(code, displayName) {
    const groupId = await sbApi.joinGroupByCode(code, displayName);
    this.groups = await sbApi.fetchMyGroups();
    await this.selectGroup(groupId);
    this.toast("Groupe rejoint ✓");
  }

  async handleUpdateGlobalBudget(globalBudgetCents) {
    if (this.isDemoMode) {
      demoStore.updateGroupGlobalBudget(this.activeGroupId, globalBudgetCents);
      await this.refreshActiveGroup({ silent: true });
      this.toast("Budget max mis à jour ✓");
      return;
    }
    try {
      await sbApi.updateGroupGlobalBudget(this.activeGroupId, globalBudgetCents);
      await this.refreshActiveGroup({ silent: true });
      this.toast("Budget max mis à jour ✓");
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOperation({
          groupId: this.activeGroupId,
          type: "global_budget",
          payload: { globalBudgetCents },
        });
        this.applyOfflineOptimisticUpdate();
        this.toast("Hors ligne — budget max en attente");
        return;
      }
      if (String(err?.message || "").includes("global_budget_cents")) {
        const prefs = this.loadPrefs();
        const map = { ...(prefs.fallbackGlobalBudgets || {}), [this.activeGroupId]: globalBudgetCents };
        this.savePrefs({ fallbackGlobalBudgets: map });
        if (this.data.group) this.data.group.global_budget_cents = globalBudgetCents;
        this.renderAll();
        this.toast("Enregistré en local — relance schema.sql pour synchroniser");
        return;
      }
      throw err;
    }
  }

  async handleSaveExpense(payload) {
    if (this.isDemoMode) {
      demoStore.saveExpense(payload);
      await this.refreshActiveGroup({ silent: true });
      this.toast(payload.expenseId ? "Modifié ✓" : "Ajouté ✓");
      return;
    }
    try {
      if (payload.expenseId && String(payload.expenseId).startsWith("offline-")) {
        throw new Error("Failed to fetch");
      }
      await sbApi.saveExpense(payload);
      // Nettoyage Storage : supprime l'ancien justificatif si remplacé ou retiré (évite les fichiers orphelins)
      if (
        payload.previousReceiptPath &&
        (payload.clearReceipt || (payload.receiptPath && payload.receiptPath !== payload.previousReceiptPath))
      ) {
        sbApi.deleteReceiptFile(payload.previousReceiptPath).catch(() => {});
      }
      await this.refreshActiveGroup({ silent: true });
      this.toast(payload.expenseId ? "Modifié ✓" : "Ajouté ✓");
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOperation({
          groupId: this.activeGroupId,
          type: "expense_save",
          payload,
        });
        this.applyOfflineOptimisticUpdate();
        this.toast("Hors ligne — dépense en attente ⏳");
        return;
      }
      throw err;
    }
  }

  async handleDeleteExpense(expense) {
    if (this.isDemoMode) {
      demoStore.deleteExpense(expense.id);
      await this.refreshActiveGroup({ silent: true });
      this.toast("Supprimé ✓");
      return;
    }
    try {
      if (String(expense.id).startsWith("offline-")) {
        enqueueOperation({
          groupId: this.activeGroupId,
          type: "expense_delete",
          payload: { expenseId: expense.id },
        });
        this.applyOfflineOptimisticUpdate();
        this.toast("Supprimé ✓");
        return;
      }
      await sbApi.deleteExpense(expense.id, expense.version);
      if (expense.receipt_path) {
        sbApi.deleteReceiptFile(expense.receipt_path).catch(() => {});
      }
      await this.refreshActiveGroup({ silent: true });
      this.toast("Supprimé ✓");
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOperation({
          groupId: this.activeGroupId,
          type: "expense_delete",
          payload: {
            expenseId: expense.id,
            expectedVersion: expense.version ?? null,
            receiptPath: expense.receipt_path || null,
          },
        });
        this.applyOfflineOptimisticUpdate();
        this.toast("Hors ligne — suppression en attente ⏳");
        return;
      }
      throw err;
    }
  }

  async handleCreateSettlement(payload) {
    if (this.isDemoMode) {
      demoStore.createSettlement(payload);
      await this.refreshActiveGroup({ silent: true });
      this.toast("Virement enregistré ✓");
      return;
    }
    try {
      await sbApi.createSettlement(payload);
      await this.refreshActiveGroup({ silent: true });
      this.toast("Virement enregistré ✓");
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOperation({
          groupId: this.activeGroupId,
          type: "settlement_create",
          payload,
        });
        this.applyOfflineOptimisticUpdate();
        this.toast("Hors ligne — virement en attente ⏳");
        return;
      }
      throw err;
    }
  }

  async handleDeleteSettlement(settlementId) {
    if (!confirm("Annuler ce virement ?")) return;
    try {
      if (this.isDemoMode) {
        demoStore.deleteSettlement(settlementId);
      } else if (String(settlementId).startsWith("offline-")) {
        enqueueOperation({
          groupId: this.activeGroupId,
          type: "settlement_delete",
          payload: { settlementId },
        });
        this.applyOfflineOptimisticUpdate();
        this.toast("Annulé ✓");
        return;
      } else {
        await sbApi.deleteSettlement(settlementId);
      }
      await this.refreshActiveGroup({ silent: true });
      this.toast("Annulé ✓");
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOperation({
          groupId: this.activeGroupId,
          type: "settlement_delete",
          payload: { settlementId },
        });
        this.applyOfflineOptimisticUpdate();
        this.toast("Hors ligne — annulation en attente ⏳");
        return;
      }
      this.toast(formatErrorMessage(err), true);
    }
  }

  async handleSaveCategory(cat) {
    if (this.isDemoMode) {
      demoStore.saveCategory(this.activeGroupId, cat);
      await this.refreshActiveGroup({ silent: true });
      this.toast("Catégorie enregistrée ✓");
      return;
    }
    try {
      await sbApi.saveCategory(this.activeGroupId, cat);
      await this.refreshActiveGroup({ silent: true });
      this.toast("Catégorie enregistrée ✓");
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOperation({
          groupId: this.activeGroupId,
          type: "category_save",
          payload: { cat },
        });
        this.applyOfflineOptimisticUpdate();
        this.toast("Hors ligne — catégorie en attente ⏳");
        return;
      }
      throw err;
    }
  }

  async handleDeleteCategory(cat) {
    if (this.isDemoMode) {
      demoStore.deleteCategory(this.activeGroupId, cat);
      await this.refreshActiveGroup({ silent: true });
      this.toast("Supprimée ✓");
      return;
    }
    try {
      if (String(cat.id).startsWith("offline-")) {
        enqueueOperation({
          groupId: this.activeGroupId,
          type: "category_delete",
          payload: { cat },
        });
        this.applyOfflineOptimisticUpdate();
        this.toast("Supprimée ✓");
        return;
      }
      await sbApi.deleteCategory(this.activeGroupId, cat);
      await this.refreshActiveGroup({ silent: true });
      this.toast("Supprimée ✓");
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOperation({
          groupId: this.activeGroupId,
          type: "category_delete",
          payload: { cat },
        });
        this.applyOfflineOptimisticUpdate();
        this.toast("Hors ligne — suppression en attente ⏳");
        return;
      }
      throw err;
    }
  }

  handleApplyStarterTemplate() {
    if (!this.canWrite()) return;
    const existingNames = new Set(
      this.data.categories.map((c) => (c.short_label || c.label || "").toLowerCase())
    );
    const toAdd = STARTER_BUDGET_TEMPLATE.filter(
      (t) => !existingNames.has(t.short_label.toLowerCase())
    );
    if (!toAdd.length) {
      this.toast("Les catégories de base sont déjà présentes");
      return;
    }
    const names = toAdd.map((t) => t.short_label).join(", ");
    openConfirmSheet({
      title: "Ajouter les catégories de base ?",
      message: `Ajouter uniquement les catégories manquantes : ${names}.`,
      note: "Aucune catégorie existante, aucun budget ni aucune dépense ne seront supprimés ou modifiés.",
      confirmLabel: `Ajouter (${toAdd.length})`,
      cancelLabel: "Annuler",
      onConfirm: async () => {
        try {
          for (const item of toAdd) {
            if (this.isDemoMode) demoStore.saveCategory(this.activeGroupId, item);
            else await sbApi.saveCategory(this.activeGroupId, item);
          }
          if (!this.data.group.global_budget_cents) {
            const sum = STARTER_BUDGET_TEMPLATE.reduce((s, c) => s + c.budget_cents, 0);
            await this.handleUpdateGlobalBudget(sum);
          } else {
            await this.refreshActiveGroup({ silent: true });
          }
          haptic(14);
          this.toast(`${toAdd.length} catégorie(s) ajoutée(s) ✓`);
        } catch (err) {
          this.toast(formatErrorMessage(err), true);
        }
      },
    });
  }

  async handleSaveRecurring(rule) {
    if (this.isDemoMode) demoStore.saveRecurringRule(this.activeGroupId, rule);
    else await sbApi.saveRecurringRule(this.activeGroupId, rule);
    await this.refreshActiveGroup({ silent: true });
    this.toast("Récurrence enregistrée ✓");
  }

  async handleDeleteRecurring(rule) {
    if (this.isDemoMode) demoStore.deleteRecurringRule(this.activeGroupId, rule);
    else await sbApi.deleteRecurringRule(this.activeGroupId, rule);
    await this.refreshActiveGroup({ silent: true });
    this.toast("Supprimée ✓");
  }

  async handleGenerateAllDueRecurring() {
    if (!this.canWrite()) return;
    const { group, members, recurring } = this.data;
    const baseCur = group.base_currency || "CHF";
    let generatedCount = 0;

    try {
      for (const rule of recurring) {
        const dueDates = getDueOccurrences(rule);
        if (!dueDates.length) continue;

        const amountGroupCents = convertToGroupCents(
          rule.amount_orig_cents,
          rule.fx_rate,
          rule.orig_currency,
          baseCur
        );
        const participants =
          Array.isArray(rule.split_config) && rule.split_config.length > 0
            ? rule.split_config
            : members.map((m) => ({ memberId: m.id, included: true, value: 1 }));

        const splitRes = computeSplits({
          totalCents: amountGroupCents,
          mode: rule.split_mode || "equal",
          participants,
          payerMemberId: rule.payer_member_id,
        });
        if (!splitRes.valid) continue;

        for (const dueDate of dueDates) {
          const payload = {
            groupId: group.id,
            title: rule.title,
            categoryId: rule.category_id,
            payerMemberId: rule.payer_member_id,
            expenseDate: dueDate,
            amountOrigCents: rule.amount_orig_cents,
            origCurrency: rule.orig_currency,
            fxRate: rule.fx_rate,
            amountGroupCents,
            splitMode: rule.split_mode || "equal",
            notes: rule.notes || "Récurrent",
            recurringId: rule.id,
            splits: splitRes.splits,
          };
          if (this.isDemoMode) demoStore.saveExpense(payload);
          else await sbApi.saveExpense(payload);
          generatedCount++;
        }

        const nextDate = advanceRecurringDate(dueDates[dueDates.length - 1], rule.frequency);
        if (this.isDemoMode) demoStore.advanceRecurringRule(group.id, rule.id, nextDate);
        else await sbApi.advanceRecurringRule(group.id, rule.id, nextDate);
      }

      await this.refreshActiveGroup({ silent: true });
      this.toast(generatedCount > 0 ? `${generatedCount} générée(s) ✓` : "Rien d'échu");
    } catch (err) {
      this.toast(formatErrorMessage(err), true);
    }
  }

  async handleAddMember(opts) {
    if (this.isDemoMode) demoStore.addVirtualMember(this.activeGroupId, opts);
    else await sbApi.addVirtualMember(this.activeGroupId, opts);
    await this.refreshActiveGroup({ silent: true });
    this.toast(`${opts.displayName} ajouté ✓`);
  }

  async handleUpdateMemberProfile(member, { displayName, color, initialGrantCents, role }) {
    const roleChanged = Boolean(role && role !== member.role);
    if (this.isDemoMode) {
      demoStore.updateMemberProfile(this.activeGroupId, member.id, {
        displayName,
        color,
        initialGrantCents,
      });
      if (roleChanged) demoStore.updateMemberRole(member.id, role);
      await this.refreshActiveGroup({ silent: true });
      this.toast("Profil mis à jour ✓");
      return;
    }
    try {
      await sbApi.updateMemberProfile(this.activeGroupId, member.id, {
        displayName,
        color,
        initialGrantCents,
      });
      if (this.isAdmin() && roleChanged) {
        await sbApi.updateMemberRole(member.id, role);
      }
      await this.refreshActiveGroup({ silent: true });
      this.toast("Profil mis à jour ✓");
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueOperation({
          groupId: this.activeGroupId,
          type: "member_profile",
          payload: {
            memberId: member.id,
            displayName,
            color,
            initialGrantCents,
            role,
            roleChanged,
          },
        });
        this.applyOfflineOptimisticUpdate();
        this.toast("Hors ligne — profil en attente ⏳");
        return;
      }
      throw err;
    }
  }

  async handleRemoveMember(member) {
    if (this.isDemoMode) demoStore.removeMember(this.activeGroupId, member);
    else await sbApi.removeMember(this.activeGroupId, member);
    await this.refreshActiveGroup({ silent: true });
    this.toast("Membre retiré ✓");
  }

  async uploadReceipt(file) {
    if (navigator.onLine === false) {
      throw new Error("Connexion requise pour envoyer une photo justificative.");
    }
    return sbApi.uploadReceipt(this.activeGroupId, file);
  }

  async getReceiptUrl(path) {
    return sbApi.getReceiptSignedUrl(path);
  }

  // ==========================================================================
  // NAVIGATION & RENDU (ISOLÉ PAR VUE)
  // ==========================================================================

  syncFabVisibility() {
    const hasGroup = Boolean(this.data.group);
    const canWrite = hasGroup && this.canWrite();
    const showFab = canWrite && this.activeTab !== "overview" && this.activeTab !== "group";
    document.getElementById("mobileFabAddBtn")?.classList.toggle("hidden", !showFab);
  }

  switchTab(tabId) {
    this.activeTab = tabId;
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    document.getElementById("view-" + tabId)?.classList.add("active");
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabId);
    });
    this.syncFabVisibility();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  updateDisplayFxRate(val) {
    const clean = Number(Number(val).toFixed(6));
    if (!Number.isFinite(clean) || clean <= 0) return;
    this.displayFxRate = clean;
    this.displayFxUpdatedAt = getLocalISODate();
    this.savePrefs({ displayFxRate: clean, displayFxUpdatedAt: this.displayFxUpdatedAt });
    const fxEl = document.getElementById("displayFxRateInput");
    if (fxEl) fxEl.value = String(clean);
    if (this.data.group) this.renderAll();
    this.toast(`1 € = ${clean} CHF`);
  }

  renderFxRefStrip() {
    const strip = document.getElementById("fxRefStrip");
    const metaEl = document.getElementById("displayFxRefMeta");
    if (metaEl) {
      metaEl.textContent = `Réf. ${formatDateFR(this.displayFxUpdatedAt)} · Affichage uniquement (les dépenses gardent leur taux figé).`;
    }
    if (!strip) return;
    const baseCur = this.data.group?.base_currency || "CHF";
    if (!this.data.group || this.displayCurrency === baseCur) {
      strip.classList.add("hidden");
      strip.innerHTML = "";
      return;
    }
    strip.classList.remove("hidden");
    strip.innerHTML = `
      <span class="num">Affichage ${escapeHtml(this.displayCurrency)} · 1 € = ${escapeHtml(
        String(this.displayFxRate)
      )} CHF <span style="color:var(--muted-light)">(${escapeHtml(
        formatDateFR(this.displayFxUpdatedAt)
      )})</span></span>
      <button type="button" class="fx-reset-link" id="openDisplayFxBtn">Modifier</button>
    `;
    document.getElementById("openDisplayFxBtn")?.addEventListener("click", () => {
      haptic(6);
      openDisplayFxModal(this);
    });
  }

  renderAll() {
    const hasGroup = Boolean(this.data.group);
    document.getElementById("noGroupView").classList.toggle("hidden", hasGroup);
    document.querySelectorAll(".view").forEach((v) => {
      v.style.display = hasGroup ? "" : "none";
    });

    const canWrite = hasGroup && this.canWrite();
    document.getElementById("viewerBanner").classList.toggle("hidden", !hasGroup || canWrite);
    this.syncFabVisibility();
    document.getElementById("homeAddExpBtn").classList.toggle("hidden", !canWrite);

    this.updatePendingBadge();
    this.renderFxRefStrip();

    if (!hasGroup) {
      document.getElementById("topbarGroupName").textContent = "Life";
      return;
    }

    document.getElementById("topbarGroupName").textContent = this.data.group.name;

    // Chaque vue est rendue indépendamment pour qu'une anomalie isolée ne bloque jamais les autres
    const renderers = [
      () => this.renderHome(),
      () => this.renderExpenses(),
      () => this.renderSettlements(),
      () => this.renderBudgets(),
      () => this.renderGroup(),
    ];
    for (const fn of renderers) {
      try {
        fn();
      } catch (err) {
        console.error("[Life render error]", err);
      }
    }
  }

  renderExpenseCardHtml(exp, memberById, catById, splitsByExp) {
    const { group, members } = this.data;
    const baseCur = group.base_currency || "CHF";
    const cat = catById.get(exp.category_id);
    const payer = memberById.get(exp.payer_member_id);
    const expSplits = splitsByExp.get(exp.id) || [];
    const accentColor = exp.color || cat?.color || "#2cc7c1";

    let splitTxt = SPLIT_MODE_LABELS[exp.split_mode] || "";
    if (exp.split_mode === "single" && expSplits[0]) {
      const target = memberById.get(expSplits[0].member_id);
      splitTxt = `→ ${target?.display_name || "?"}`;
    } else if (exp.split_mode === "equal" && expSplits.length < members.length) {
      splitTxt = `${expSplits.length}/${members.length}`;
    }

    const disp = getExpenseDisplayAmounts(exp, baseCur, this.displayCurrency, this.displayFxRate);
    const primaryLabel = `${disp.isConvertedFromOrig ? "≈ " : ""}${formatCents(
      disp.primaryCents,
      disp.primaryCurrency
    )}`;

    let secondaryLabel = "";
    if (disp.isConvertedFromOrig && disp.secondaryCents !== null && disp.secondaryCurrency) {
      secondaryLabel = `Payé ${formatCents(disp.secondaryCents, disp.secondaryCurrency)}${
        disp.fixedRate !== null ? ` · taux ${Number(disp.fixedRate).toFixed(4)}` : ""
      }`;
    } else {
      const subParts = [];
      if (disp.secondaryCents !== null && disp.secondaryCurrency) {
        subParts.push(formatCents(disp.secondaryCents, disp.secondaryCurrency));
      }
      if (disp.fixedRate !== null) {
        subParts.push(`taux ${Number(disp.fixedRate).toFixed(4)}`);
      }
      secondaryLabel = subParts.join(" · ");
    }

    return `
      <div class="exp-card" data-open-expense="${escapeHtml(
        exp.id
      )}" style="border-left-color:${escapeHtml(accentColor)}">
        <div class="exp-main">
          <div class="exp-title">
            <span class="exp-title-text">${escapeHtml(exp.title)}</span>
            ${exp._pending ? `<span title="En attente de synchro">⏳</span>` : ""}
            ${exp.receipt_path ? `<span title="Justificatif">📎</span>` : ""}
          </div>
          <div class="exp-meta">
            <span class="avatar-dot" style="background:${escapeHtml(payer?.color || "#2cc7c1")}"></span>
            <span>${escapeHtml(payer?.display_name || "?")}</span>
            ${
              cat
                ? `<span>•</span><span class="exp-cat-tag"><span class="swatch" style="background:${escapeHtml(
                    cat.color
                  )}"></span>${escapeHtml(cat.short_label || cat.label)}</span>`
                : ""
            }
            ${splitTxt ? `<span>• ${escapeHtml(splitTxt)}</span>` : ""}
            <span>• ${escapeHtml(formatDateFR(exp.expense_date))}</span>
          </div>
        </div>
        <div class="exp-right">
          <div class="exp-amount num ${disp.isConvertedFromOrig ? "is-est" : ""}">${escapeHtml(
            primaryLabel
          )}</div>
          ${
            secondaryLabel
              ? `<div class="exp-orig num ${disp.isConvertedFromOrig ? "is-paid" : ""}">${escapeHtml(
                  secondaryLabel
                )}</div>`
              : ""
          }
        </div>
      </div>
    `;
  }

  renderHome() {
    const { group, members, categories, expenses, splits, settlements } = this.data;
    const memberById = new Map(members.map((m) => [m.id, m]));
    const catById = new Map(categories.map((c) => [c.id, c]));
    const splitsByExp = new Map();
    for (const s of splits) {
      if (!splitsByExp.has(s.expense_id)) splitsByExp.set(s.expense_id, []);
      splitsByExp.get(s.expense_id).push(s);
    }

    const balances = computeMemberBalances(members, expenses, splits, settlements);
    const transfers = computeMinimalSettlements(balances);
    const totalSpentCents = expenses.reduce(
      (s, e) => s + Math.trunc(Number(e.amount_group_cents) || 0),
      0
    );

    let headline = `<span class="pos">À l'équilibre ✓</span>`;
    let subline = `Total : ${this.fmtAmount(totalSpentCents)}`;
    let actionBtn = "";

    if (transfers.length > 0) {
      const top = transfers[0];
      headline = `${escapeHtml(top.fromName)} doit <span class="num" style="color:var(--dark-tiffany)">${escapeHtml(
        this.fmtAmount(top.amountCents)
      )}</span> à ${escapeHtml(top.toName)}`;
      subline =
        transfers.length > 1
          ? `+${transfers.length - 1} autre • Total : ${this.fmtAmount(totalSpentCents)}`
          : `Total : ${this.fmtAmount(totalSpentCents)}`;
      actionBtn = `<button type="button" class="btn btn-on-dark btn-sm" id="homeSettleLink">Solder →</button>`;
    }

    const memberPills = balances
      .map((b) => {
        const cls = b.netCents > 0 ? "pos" : b.netCents < 0 ? "neg" : "";
        return `
        <button type="button" class="member-pill" data-quick-member="${escapeHtml(b.memberId)}">
          <span class="avatar-dot" style="background:${escapeHtml(b.color)}"></span>
          <span>${escapeHtml(b.displayName)}</span>
          <span class="num ${cls}">${escapeHtml(
          this.fmtAmount(b.netCents, { showSign: true, compact: true })
        )}</span>
        </button>`;
      })
      .join("");

    document.getElementById("homeHeroCard").innerHTML = `
      <div class="hero-kicker">
        <span>Équilibre</span>
        ${actionBtn}
      </div>
      <div class="hero-headline">${headline}</div>
      <div class="hero-sub num">${escapeHtml(subline)}</div>
      <div class="member-pills-row">${memberPills}</div>
    `;

    document
      .getElementById("homeSettleLink")
      ?.addEventListener("click", () => this.switchTab("settlements"));

    document.querySelectorAll("[data-quick-member]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = members.find((x) => x.id === btn.dataset.quickMember);
        if (m) openMemberProfileModal(this, m);
      });
    });

    // Carte Budget global (exclut les catégories marquées hors-budget, ex. dépenses perso)
    const baseCur = group.base_currency || "CHF";
    const tracked = computeBudgetTrackedTotals(categories, expenses, baseCur);
    const gb = computeGlobalBudgetStatus(group.global_budget_cents, tracked.includedSpentCents);
    const barColor =
      gb.status === "over"
        ? "var(--rose)"
        : gb.status === "warn"
        ? "var(--amber-vivid)"
        : "var(--tiffany-vivid)";

    const gbCard = document.getElementById("homeGlobalBudgetCard");
    if (gb.capCents > 0) {
      const remLabel =
        gb.remainingCents < 0
          ? `<span class="neg">+${escapeHtml(
              this.fmtAmount(-gb.remainingCents, { approxIfConverted: true })
            )} dépassé</span>`
          : `<span class="pos">${escapeHtml(
              this.fmtAmount(gb.remainingCents, { approxIfConverted: true })
            )} restants</span>`;
      gbCard.innerHTML = `
        <div class="card-header" style="margin-bottom:4px">
          <h2 class="card-title">💰 Budget max</h2>
          <span class="badge ${
            gb.status === "over"
              ? "badge-over"
              : gb.status === "warn"
              ? "badge-warn"
              : "badge-ok"
          }">${gb.pctRaw}%</span>
        </div>
        <div class="budget-big-row">
          <div class="budget-big-val num">${remLabel}</div>
          <span class="card-sub num">${escapeHtml(
            this.fmtAmount(gb.spentCents, { compact: true, approxIfConverted: true })
          )} / ${escapeHtml(
            this.fmtAmount(gb.capCents, { compact: true, approxIfConverted: true })
          )}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${gb.pctBar}%;background:${barColor}"></div>
        </div>
        ${
          tracked.excludedSpentCents > 0
            ? `<div class="card-sub num" style="margin-top:6px">Hors budget : ${escapeHtml(
                this.fmtAmount(tracked.excludedSpentCents, { approxIfConverted: true })
              )}</div>`
            : ""
        }
      `;
    } else {
      gbCard.innerHTML = `
        <div class="card-header" style="margin-bottom:0">
          <div>
            <h2 class="card-title">💰 Budget max</h2>
            <div class="card-sub">Définir un plafond global</div>
          </div>
          <span class="btn btn-sm">Définir</span>
        </div>
      `;
    }
    gbCard.onclick = () => {
      if (this.canWrite()) openGlobalBudgetModal(this);
      else this.switchTab("budgets");
    };

    // Aperçu des 3 dernières dépenses
    const recent = [...expenses]
      .sort(
        (a, b) =>
          String(b.expense_date).localeCompare(String(a.expense_date)) ||
          String(b.created_at || "").localeCompare(String(a.created_at || ""))
      )
      .slice(0, 3);

    const recentEl = document.getElementById("homeRecentList");
    if (!recent.length) {
      recentEl.innerHTML = `<div class="empty-state">Aucune dépense</div>`;
    } else {
      recentEl.innerHTML = recent
        .map((e) => this.renderExpenseCardHtml(e, memberById, catById, splitsByExp))
        .join("");
      recentEl.querySelectorAll("[data-open-expense]").forEach((card) => {
        card.addEventListener("click", () => {
          const exp = expenses.find((x) => x.id === card.dataset.openExpense);
          if (exp) openExpenseModal(this, exp);
        });
      });
    }
  }

  renderExpenses() {
    const { members, categories, expenses, splits } = this.data;
    const memberById = new Map(members.map((m) => [m.id, m]));
    const catById = new Map(categories.map((c) => [c.id, c]));
    const splitsByExp = new Map();
    for (const s of splits) {
      if (!splitsByExp.has(s.expense_id)) splitsByExp.set(s.expense_id, []);
      splitsByExp.get(s.expense_id).push(s);
    }

    // FILTRE 1 : PERSONNE(S) (multi-sélection indépendante)
    const allMembersActive = this.selectedMemberIds.size === 0;
    const memBar = document.getElementById("memberFilterBar");
    memBar.innerHTML = [
      `<button type="button" class="chip ${
        allMembersActive ? "active" : ""
      }" data-mfilter="all">Tous</button>`,
      ...members.map((m) => {
        const active = this.selectedMemberIds.has(m.id);
        return `<button type="button" class="chip ${
          active ? "active" : ""
        }" data-mfilter="${escapeHtml(m.id)}">
          <span class="avatar-dot" style="background:${escapeHtml(m.color)}"></span>
          <span>${escapeHtml(m.display_name)}</span>
        </button>`;
      }),
    ].join("");

    memBar.querySelectorAll("[data-mfilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic(6);
        const val = btn.dataset.mfilter;
        if (val === "all") {
          this.selectedMemberIds.clear();
        } else if (this.selectedMemberIds.has(val)) {
          this.selectedMemberIds.delete(val);
        } else {
          this.selectedMemberIds.add(val);
        }
        this.expensesVisibleLimit = 25;
        this.renderExpenses();
      });
    });

    // FILTRE 2 : CATÉGORIE (indépendant)
    const catBar = document.getElementById("categoryFilterBar");
    catBar.innerHTML = [
      `<button type="button" class="chip ${
        this.selectedCategoryId === "all" ? "active" : ""
      }" data-cfilter="all">Toutes</button>`,
      ...categories.map(
        (c) =>
          `<button type="button" class="chip ${
            this.selectedCategoryId === c.id ? "active" : ""
          }" data-cfilter="${escapeHtml(c.id)}">
            <span class="swatch" style="background:${escapeHtml(c.color)}"></span>
            <span>${escapeHtml(c.short_label || c.label)}</span>
          </button>`
      ),
    ].join("");

    catBar.querySelectorAll("[data-cfilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic(6);
        const val = btn.dataset.cfilter;
        this.selectedCategoryId = this.selectedCategoryId === val ? "all" : val;
        this.expensesVisibleLimit = 25;
        this.renderExpenses();
      });
    });

    // Application des 2 filtres combinés + recherche + tri (BUG CORRIGÉ : categoryById: catById)
    const { items, subtotalCents } = filterExpenses({
      expenses,
      selectedMemberIds: Array.from(this.selectedMemberIds),
      selectedCategoryId: this.selectedCategoryId,
      searchQuery: this.expenseSearch,
      sortBy: this.expenseSort,
      memberById,
      categoryById: catById,
    });

    const hasActiveFilter =
      this.selectedMemberIds.size > 0 ||
      this.selectedCategoryId !== "all" ||
      this.expenseSearch.trim().length > 0;

    document.getElementById("expensesSummaryText").textContent = `${items.length} dépense${
      items.length > 1 ? "s" : ""
    } • ${this.fmtAmount(subtotalCents, { approxIfConverted: true })}`;
    document.getElementById("clearFiltersBtn").classList.toggle("hidden", !hasActiveFilter);

    const listEl = document.getElementById("expensesList");
    if (!items.length) {
      listEl.innerHTML = `<div class="empty-state">Aucune dépense pour ce filtre.</div>`;
      return;
    }

    const visibleItems = items.slice(0, this.expensesVisibleLimit);
    const remainingCount = items.length - visibleItems.length;

    listEl.innerHTML =
      visibleItems
        .map((e) => this.renderExpenseCardHtml(e, memberById, catById, splitsByExp))
        .join("") +
      (remainingCount > 0
        ? `<div class="load-more-bar">
            <button type="button" class="btn btn-sm" id="loadMoreExpensesBtn" style="flex:1">
              Voir plus (${visibleItems.length} / ${items.length})
            </button>
            <button type="button" class="btn btn-sm" id="showAllExpensesBtn">Tout afficher</button>
          </div>`
        : "");

    listEl.querySelectorAll("[data-open-expense]").forEach((card) => {
      card.addEventListener("click", () => {
        const exp = expenses.find((x) => x.id === card.dataset.openExpense);
        if (exp) openExpenseModal(this, exp);
      });
    });

    document.getElementById("loadMoreExpensesBtn")?.addEventListener("click", () => {
      haptic(6);
      this.expensesVisibleLimit += 25;
      this.renderExpenses();
    });

    document.getElementById("showAllExpensesBtn")?.addEventListener("click", () => {
      haptic(6);
      this.expensesVisibleLimit = items.length;
      this.renderExpenses();
    });
  }

  renderSettlements() {
    const { members, expenses, splits, settlements } = this.data;
    const canWrite = this.canWrite();
    const memberById = new Map(members.map((m) => [m.id, m]));
    const balances = computeMemberBalances(members, expenses, splits, settlements);
    const transfers = computeMinimalSettlements(balances);

    document.getElementById("openManualSettlementBtn").classList.toggle("hidden", !canWrite);

    // 1. Situation de chacun
    document.getElementById("settlementBalancesList").innerHTML = balances
      .map((b) => {
        const statusText =
          b.netCents > 0
            ? `<span class="pos num">+${escapeHtml(this.fmtAmount(b.netCents))}</span><div class="card-sub">à recevoir</div>`
            : b.netCents < 0
            ? `<span class="neg num">${escapeHtml(this.fmtAmount(b.netCents))}</span><div class="card-sub">à payer</div>`
            : `<span class="pos">OK ✓</span><div class="card-sub">équilibré</div>`;
        return `
        <div class="transfer-card">
          <div class="member-ident">
            <span class="avatar-dot" style="background:${escapeHtml(b.color)}"></span>
            <div>
              <div class="member-name">${escapeHtml(b.displayName)}</div>
              <div class="card-sub num">Payé ${escapeHtml(this.fmtAmount(b.paidExpensesCents, { compact: true }))}</div>
            </div>
          </div>
          <div style="text-align:right;font-weight:800">${statusText}</div>
        </div>`;
      })
      .join("");

    // 2. Plan d'action direct
    const sugEl = document.getElementById("suggestedTransfersList");
    if (!transfers.length) {
      sugEl.innerHTML = `<div class="empty-state pos">Tout le monde est à l'équilibre ✓</div>`;
    } else {
      sugEl.innerHTML = transfers
        .map((t, idx) => {
          const fromM = memberById.get(t.fromMemberId);
          const toM = memberById.get(t.toMemberId);
          return `
          <div class="transfer-card">
            <div>
              <div class="transfer-route">
                <span class="avatar-dot" style="background:${escapeHtml(fromM?.color || "#2cc7c1")}"></span>
                <strong>${escapeHtml(t.fromName)}</strong>
                <span style="color:var(--dark-muted)">vire à</span>
                <span class="avatar-dot" style="background:${escapeHtml(toM?.color || "#ca377d")}"></span>
                <strong>${escapeHtml(t.toName)}</strong>
              </div>
              <div class="transfer-amount num" style="margin-top:4px">${escapeHtml(
                this.fmtAmount(t.amountCents)
              )}</div>
            </div>
            ${
              canWrite
                ? `<button type="button" class="btn btn-success btn-sm" data-settle-idx="${idx}">Marquer payé ✓</button>`
                : ""
            }
          </div>`;
        })
        .join("");

      sugEl.querySelectorAll("[data-settle-idx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const t = transfers[Number(btn.dataset.settleIdx)];
          openSettlementModal(this, t);
        });
      });
    }

    // 3. Historique des virements enregistrés
    document.getElementById("settlementsCount").textContent = String(settlements.length);
    const histEl = document.getElementById("settlementsHistoryList");
    if (!settlements.length) {
      histEl.innerHTML = `<div class="empty-state">Aucun virement enregistré</div>`;
    } else {
      histEl.innerHTML = settlements
        .map((st) => {
          const from = memberById.get(st.from_member_id);
          const to = memberById.get(st.to_member_id);
          return `
          <div class="transfer-card">
            <div>
              <div class="transfer-route">
                <span>${escapeHtml(from?.display_name || "?")}</span>
                <span class="pos">→</span>
                <span>${escapeHtml(to?.display_name || "?")}</span>
                ${st._pending ? `<span title="En attente de synchro">⏳</span>` : ""}
              </div>
              <div class="card-sub">${escapeHtml(formatDateFR(st.settlement_date))}${
            st.note ? " • " + escapeHtml(st.note) : ""
          }</div>
            </div>
            <div class="btn-row" style="align-items:center">
              <strong class="num pos">${escapeHtml(this.fmtAmount(st.amount_cents))}</strong>
              ${
                canWrite
                  ? `<button type="button" class="btn btn-danger btn-sm" data-del-settlement="${escapeHtml(
                      st.id
                    )}">Annuler</button>`
                  : ""
              }
            </div>
          </div>`;
        })
        .join("");

      histEl.querySelectorAll("[data-del-settlement]").forEach((btn) => {
        btn.addEventListener("click", () =>
          this.handleDeleteSettlement(btn.dataset.delSettlement)
        );
      });
    }
  }

  renderBudgets() {
    const { group, members, categories, expenses, recurring } = this.data;
    const canWrite = this.canWrite();
    const memberById = new Map(members.map((m) => [m.id, m]));
    const budgets = computeCategoryBudgets(categories, expenses);
    const totalSpentCents = expenses.reduce(
      (s, e) => s + Math.trunc(Number(e.amount_group_cents) || 0),
      0
    );

    // 1. Budget max global (carte clé sombre — exclut les catégories hors-budget)
    const baseCur = (group.base_currency || "CHF").toUpperCase();
    const dispCur = (this.displayCurrency || baseCur).toUpperCase();
    const isConv = this.isDisplayConverted();
    const tracked = computeBudgetTrackedTotals(categories, expenses, baseCur);
    const gb = computeGlobalBudgetStatus(group.global_budget_cents, tracked.includedSpentCents);
    const barColor =
      gb.status === "over"
        ? "var(--dark-red)"
        : gb.status === "warn"
        ? "var(--dark-amber)"
        : "var(--dark-tiffany)";

    document.getElementById("budgetGlobalSection").innerHTML = `
      <div class="card-header">
        <h2 class="card-title">💰 Budget max</h2>
        ${
          canWrite
            ? `<button type="button" class="btn btn-on-dark btn-sm" id="editGlobalBudgetBtn">${
                gb.capCents > 0 ? "Modifier" : "Définir"
              }</button>`
            : ""
        }
      </div>
      ${
        gb.capCents > 0
          ? `
            <div class="budget-big-row">
              <div class="budget-big-val num ${gb.remainingCents < 0 ? "neg" : "pos"}">
                ${
                  gb.remainingCents < 0
                    ? "+" +
                      escapeHtml(
                        this.fmtAmount(-gb.remainingCents, { approxIfConverted: true })
                      ) +
                      " dépassé"
                    : escapeHtml(
                        this.fmtAmount(gb.remainingCents, { approxIfConverted: true })
                      ) + " restants"
                }
              </div>
              <span class="badge ${
                gb.status === "over"
                  ? "badge-over"
                  : gb.status === "warn"
                  ? "badge-warn"
                  : "badge-ok"
              }">${gb.pctRaw}%</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${gb.pctBar}%;background:${barColor}"></div>
            </div>
            <div class="cat-foot num" style="flex-wrap:wrap">
              <span>Dépensé : ${escapeHtml(
                this.fmtAmount(gb.spentCents, { approxIfConverted: true })
              )}</span>
              <span>${
                isConv
                  ? `Plafond : ${escapeHtml(formatCents(gb.capCents, baseCur, { compact: true }))}`
                  : `Plafond : ${escapeHtml(this.fmtAmount(gb.capCents, { compact: true }))}`
              }</span>
            </div>
            ${
              tracked.excludedSpentCents > 0
                ? `<div class="cat-foot num" style="margin-top:4px">
                    <span>Hors budget (perso) : ${escapeHtml(
                      this.fmtAmount(tracked.excludedSpentCents, { approxIfConverted: true })
                    )}</span>
                  </div>`
                : ""
            }
          `
          : `<div class="card-sub">Aucun plafond global — dépensé : <strong class="num">${escapeHtml(
              this.fmtAmount(tracked.includedSpentCents, { approxIfConverted: true })
            )}</strong></div>`
      }
    `;

    document
      .getElementById("editGlobalBudgetBtn")
      ?.addEventListener("click", () => openGlobalBudgetModal(this));

    // 2. Bourses / cagnottes (calculées en CHF de référence -> zéro ≈ en vue CHF, ≈ + rappel CHF en EUR)
    const fmtGrant = (baseGrantCents) => {
      const chfCents = convertDisplayCents(baseGrantCents, baseCur, "CHF", this.displayFxRate);
      if (dispCur === "CHF") {
        return { main: formatCents(chfCents, "CHF", { compact: true }), sub: "" };
      }
      const dispCents = convertDisplayCents(baseGrantCents, baseCur, dispCur, this.displayFxRate);
      return {
        main: `${dispCents !== 0 ? "≈ " : ""}${formatCents(dispCents, dispCur, { compact: true })}`,
        sub: chfCents > 0 ? formatCents(chfCents, "CHF", { compact: true }) : "",
      };
    };

    const totalGrantsCents = members.reduce(
      (s, m) => s + Math.trunc(Number(m.initial_grant_cents) || 0),
      0
    );
    const totalGrantDisp = fmtGrant(totalGrantsCents);
    const grantsGapCents = gb.capCents > 0 ? totalGrantsCents - gb.capCents : null;
    const myUid = this.session?.user?.id;

    document.getElementById("budgetGrantsSection").innerHTML = `
      <div class="card-header">
        <div>
          <h2 class="card-title">🎓 Bourses</h2>
          <div class="card-sub num">
            Total : <strong>${escapeHtml(totalGrantDisp.main)}</strong>${
      totalGrantDisp.sub ? ` (${escapeHtml(totalGrantDisp.sub)})` : ""
    }${
      grantsGapCents !== null
        ? ` • Écart vs budget max : <strong class="${grantsGapCents >= 0 ? "pos" : "neg"}">${escapeHtml(
            this.fmtAmount(grantsGapCents, { showSign: true, compact: true, approxIfConverted: true })
          )}</strong>`
        : ""
    }
          </div>
        </div>
      </div>
      <div class="transfer-list">
        ${members
          .map((m) => {
            const canEditM = this.isAdmin() || this.isDemoMode || m.user_id === myUid || (!m.user_id && canWrite);
            const gDisp = fmtGrant(m.initial_grant_cents || 0);
            return `
            <div class="transfer-card">
              <div class="member-ident">
                <span class="avatar-dot" style="background:${escapeHtml(m.color)}"></span>
                <div>
                  <div class="member-name">${escapeHtml(m.display_name)}</div>
                  ${gDisp.sub ? `<div class="card-sub num">${escapeHtml(gDisp.sub)}</div>` : ""}
                </div>
              </div>
              <div class="btn-row" style="align-items:center">
                <strong class="num">${escapeHtml(gDisp.main)}</strong>
                ${
                  canEditM
                    ? `<button type="button" class="btn btn-sm" data-budget-edit-member="${escapeHtml(
                        m.id
                      )}">Modifier</button>`
                    : ""
                }
              </div>
            </div>`;
          })
          .join("")}
      </div>
    `;

    document.querySelectorAll("[data-budget-edit-member]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = members.find((x) => x.id === btn.dataset.budgetEditMember);
        if (m) openMemberProfileModal(this, m);
      });
    });

    // 3. Catégories
    document.getElementById("budgetsCatCount").textContent = String(budgets.length);
    document.getElementById("addCategoryBtn").classList.toggle("hidden", !canWrite);
    document.getElementById("applyStarterTemplateBtn").classList.toggle("hidden", !canWrite);
    document.getElementById("addRecurringBtn").classList.toggle("hidden", !canWrite);
    document.getElementById("generateDueBtn").classList.toggle("hidden", !canWrite);

    const catEl = document.getElementById("manageBudgetsList");
    catEl.innerHTML = budgets.length
      ? budgets
          .map((c) => {
            const cBar =
              c.status === "over"
                ? "var(--rose)"
                : c.status === "warn"
                ? "var(--amber-vivid)"
                : c.color;
            const catExps = expenses.filter((e) => e.category_id === c.id);
            const cd = computeCategoryDisplay(c, catExps, baseCur, dispCur, this.displayFxRate);
            const spentTxt = `${cd.spentIsApprox ? "≈ " : ""}${formatCents(
              cd.spentDisplayCents,
              dispCur
            )}`;
            const capTxt =
              c.budgetCents > 0
                ? `${cd.capIsApprox ? "≈ " : ""}${formatCents(cd.capDisplayCents, dispCur, {
                    compact: true,
                  })}`
                : "";
            const remTxt =
              c.budgetCents > 0
                ? cd.remainingDisplayCents < 0
                  ? `+${cd.remainingIsApprox ? "≈ " : ""}${formatCents(
                      -cd.remainingDisplayCents,
                      dispCur
                    )}`
                  : `Reste ${cd.remainingIsApprox ? "≈ " : ""}${formatCents(
                      cd.remainingDisplayCents,
                      dispCur
                    )}`
                : "";
            return `
            <div class="cat-item status-${c.status}">
              <div class="cat-top">
                <div class="cat-label-wrap">
                  <span class="swatch" style="background:${escapeHtml(c.color)}"></span>
                  <span>${escapeHtml(c.label)}</span>
                  ${
                    cd.excludeFromGlobalBudget
                      ? `<span class="badge badge-muted">Hors budget</span>`
                      : ""
                  }
                  ${c._pending ? `<span title="En attente de synchro">⏳</span>` : ""}
                </div>
                <span class="num" style="font-size:0.86rem">
                  <strong>${escapeHtml(spentTxt)}</strong>${
              capTxt ? ` <span style="color:var(--muted)">/ ${escapeHtml(capTxt)}</span>` : ""
            }
                </span>
              </div>
              ${
                c.budgetCents > 0
                  ? `<div class="progress-track">
                      <div class="progress-fill" style="width:${c.pctBar}%;background:${cBar}"></div>
                    </div>`
                  : ""
              }
              <div class="cat-foot" style="flex-wrap:wrap">
                <span>${c.budgetCents > 0 ? `${c.pctRaw}%` : "Sans plafond"}${
              cd.capIsApprox && cd.capFixedCents > 0
                ? ` · Budget ${escapeHtml(
                    formatCents(cd.capFixedCents, cd.capCurrency, { compact: true })
                  )}`
                : ""
            }</span>
                ${
                  remTxt
                    ? `<span class="num ${cd.remainingDisplayCents < 0 ? "neg" : ""}">${escapeHtml(
                        remTxt
                      )}</span>`
                    : ""
                }
              </div>
              <div class="cat-actions-row">
                <button type="button" class="btn btn-sm" data-detail-cat="${escapeHtml(c.id)}">
                  Dépenses (${catExps.length})
                </button>
                ${
                  canWrite
                    ? `<button type="button" class="btn btn-sm" data-edit-cat="${escapeHtml(
                        c.id
                      )}">Éditer</button>`
                    : ""
                }
              </div>
            </div>`;
          })
          .join("")
      : `<div class="empty-state">Aucune catégorie — appuie sur « Template » ou « + Catégorie ».</div>`;

    catEl.querySelectorAll("[data-detail-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        haptic(6);
        const c = categories.find((x) => x.id === btn.dataset.detailCat);
        if (c) openCategoryDetailModal(this, c);
      });
    });

    catEl.querySelectorAll("[data-edit-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const c = categories.find((x) => x.id === btn.dataset.editCat);
        if (c) openCategoryModal(this, c);
      });
    });

    // 4. Récurrents
    const recEl = document.getElementById("recurringList");
    const totalDue = recurring.reduce((s, r) => s + getDueOccurrences(r).length, 0);
    document.getElementById("generateDueBtn").textContent =
      totalDue > 0 ? `Générer (${totalDue})` : "Générer";

    if (!recurring.length) {
      recEl.innerHTML = `<div class="empty-state">Aucune dépense récurrente</div>`;
    } else {
      recEl.innerHTML = recurring
        .map((r) => {
          const payer = memberById.get(r.payer_member_id)?.display_name || "?";
          const dueCount = getDueOccurrences(r).length;
          return `
          <div class="exp-card" data-edit-rec="${escapeHtml(r.id)}" style="border-left-color:var(--tiffany-vivid)">
            <div class="exp-main">
              <div class="exp-title">
                <span>${escapeHtml(r.title)}</span>
                ${
                  dueCount > 0
                    ? `<span class="badge badge-warn">${dueCount} due(s)</span>`
                    : `<span class="badge badge-muted">${escapeHtml(
                        FREQUENCY_LABELS[r.frequency] || r.frequency
                      )}</span>`
                }
              </div>
              <div class="exp-meta">
                <span>${escapeHtml(payer)}</span>
                <span>• ${escapeHtml(formatDateFR(r.next_due_date))}</span>
              </div>
            </div>
            <div class="exp-right">
              <div class="exp-amount num">${escapeHtml(
                formatCents(r.amount_orig_cents, r.orig_currency)
              )}</div>
            </div>
          </div>`;
        })
        .join("");

      if (canWrite) {
        recEl.querySelectorAll("[data-edit-rec]").forEach((card) => {
          card.addEventListener("click", () => {
            const r = recurring.find((x) => x.id === card.dataset.editRec);
            if (r) openRecurringModal(this, r);
          });
        });
      }
    }
  }

  renderGroup() {
    const { group, members, auditLogs } = this.data;
    const isAdmin = this.isAdmin();
    const myRole = this.getMyRole();
    const me = this.getMyMember();

    document.getElementById("groupInviteCode").textContent = group.invite_code || "--------";
    document.getElementById("myRoleBadge").textContent = ROLE_LABELS[myRole] || myRole;
    document
      .getElementById("rotateInviteCodeBtn")
      .classList.toggle("hidden", !isAdmin || this.isDemoMode);
    document.getElementById("addMemberBtn").classList.toggle("hidden", !isAdmin);
    document
      .getElementById("importLegacyBtn")
      .classList.toggle("hidden", !this.canWrite() || this.isDemoMode);

    document.getElementById("accountEmailLabel").textContent = this.isDemoMode
      ? "Mode démo local"
      : `${this.session?.user?.email || ""}`;

    // Formulaire rapide "Mon compte" (pseudo + couleur)
    const quickForm = document.getElementById("myProfileQuickForm");
    if (me) {
      quickForm.classList.remove("hidden");
      document.getElementById("myQuickPseudo").value = me.display_name || "";
      this.myQuickSelectedColor = me.color || "#2cc7c1";
      const palEl = document.getElementById("myQuickColorPalette");
      palEl.innerHTML = [
        ...PROFILE_COLORS.map(
          (hex) =>
            `<button type="button" class="color-dot-btn ${
              this.myQuickSelectedColor.toLowerCase() === hex.toLowerCase() ? "active" : ""
            }" data-qcolor="${hex}" style="background:${hex}" aria-label="Couleur ${hex}"></button>`
        ),
        `<input type="color" class="color-native-input" id="myQuickColorNative" value="${escapeHtml(
          this.myQuickSelectedColor
        )}" title="Autre couleur" />`,
      ].join("");

      const syncQColor = () => {
        palEl.querySelectorAll("[data-qcolor]").forEach((b) => {
          b.classList.toggle("active", b.dataset.qcolor === this.myQuickSelectedColor);
        });
      };

      palEl.querySelectorAll("[data-qcolor]").forEach((btn) => {
        btn.addEventListener("click", () => {
          haptic(8);
          this.myQuickSelectedColor = btn.dataset.qcolor;
          const nat = document.getElementById("myQuickColorNative");
          if (nat) nat.value = this.myQuickSelectedColor;
          syncQColor();
        });
      });

      document.getElementById("myQuickColorNative")?.addEventListener("input", (e) => {
        this.myQuickSelectedColor = e.target.value;
        syncQColor();
      });
    } else {
      quickForm.classList.add("hidden");
    }

    // Membres & rôles (édition complète pseudo + couleur + bourse CHF/EUR + rôle)
    const memEl = document.getElementById("membersManageList");
    memEl.innerHTML = members
      .map((m) => {
        const isMe = !this.isDemoMode && m.user_id === this.session?.user?.id;
        const canEdit = isAdmin || isMe || this.isDemoMode || (!m.user_id && this.canWrite());
        return `
        <div class="transfer-card">
          <div class="member-ident">
            <span class="avatar-dot" style="background:${escapeHtml(m.color)}"></span>
            <div>
              <div class="member-name">${escapeHtml(m.display_name)} ${
          isMe ? `<span class="badge badge-accent">Toi</span>` : ""
        }</div>
              <div class="card-sub num">
                ${escapeHtml(ROLE_LABELS[m.role] || m.role)}${
          m.initial_grant_cents > 0
            ? ` • Bourse ${escapeHtml(this.fmtAmount(m.initial_grant_cents, { compact: true }))}`
            : ""
        }
              </div>
            </div>
          </div>
          ${
            canEdit
              ? `<button type="button" class="btn btn-sm" data-edit-member="${escapeHtml(
                  m.id
                )}">Modifier</button>`
              : ""
          }
        </div>`;
      })
      .join("");

    memEl.querySelectorAll("[data-edit-member]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = members.find((x) => x.id === btn.dataset.editMember);
        if (m) openMemberProfileModal(this, m);
      });
    });

    const auditEl = document.getElementById("auditLogList");
    if (!auditLogs.length) {
      auditEl.innerHTML = `<div class="empty-state">Aucune activité</div>`;
    } else {
      auditEl.innerHTML = auditLogs
        .slice(0, 15)
        .map(
          (log) => `
        <div class="audit-item">
          <div class="audit-top">
            <span>${escapeHtml(log.summary || `${log.action}`)}</span>
            <span class="badge badge-muted">${escapeHtml(log.action)}</span>
          </div>
          <div class="audit-meta">${escapeHtml(log.actor_name || "Membre")} • ${escapeHtml(
            formatDateTimeFR(log.created_at)
          )}</div>
        </div>`
        )
        .join("");
    }
  }
}

const app = new LifeApp();
window.__lifeApp = app;
app.init().catch((err) => {
  if (typeof window.__lifeShowBootError === "function") {
    window.__lifeShowBootError(err?.message || "Erreur au démarrage");
  }
});
