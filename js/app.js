import {
  LOCAL_PREFS_KEY,
  ROLE_LABELS,
  SPLIT_MODE_LABELS,
  FREQUENCY_LABELS,
} from "./config.js";
import {
  formatCents,
  convertToGroupCents,
  convertDisplayCents,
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
import { demoStore } from "./demo-store.js";
import {
  closeModal,
  openExpenseModal,
  openMemberProfileModal,
  openAddMemberModal,
  openGlobalBudgetModal,
  openGroupSwitcherModal,
  openSettlementModal,
  openCategoryModal,
  openRecurringModal,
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

    this.groups = [];
    this.activeGroupId = null;
    this.activeTab = "overview";

    // Filtres Dépenses strictement séparés
    this.selectedMemberIds = new Set(); // vide = tous les membres
    this.selectedCategoryId = "all"; // "all" ou uuid
    this.expenseSearch = "";
    this.expenseSort = "date_desc";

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
   * Formate un montant stocké dans la devise de base du groupe vers la devise d'affichage active (CHF/EUR).
   */
  fmtAmount(baseCents, opts = {}) {
    const baseCur = this.data.group?.base_currency || "CHF";
    const dispCur = this.displayCurrency || baseCur;
    const converted = convertDisplayCents(baseCents, baseCur, dispCur, this.displayFxRate);
    return formatCents(converted, dispCur, opts);
  }

  toast(message, isError = false) {
    const el = document.getElementById("toast");
    el.textContent = message;
    el.className = "toast show" + (isError ? " error" : "");
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  setSyncStatus(state, title) {
    const btn = document.getElementById("syncStatusBtn");
    btn.className = "sync-dot-btn " + state;
    btn.title = title;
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

  async init() {
    this.bindEvents();
    this.syncCurrencySwitchUI();
    document.getElementById("displayFxRateInput").value = String(this.displayFxRate);
    this.registerServiceWorker();

    if (this.pendingInviteCode) {
      const banner = document.getElementById("pendingInviteBanner");
      banner.textContent = `Code ${this.pendingInviteCode} détecté — connecte-toi pour rejoindre.`;
      banner.classList.remove("hidden");
    }

    try {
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
    document.getElementById("modalCloseBtn").addEventListener("click", closeModal);
    document.getElementById("modalRoot").addEventListener("click", (e) => {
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
    document.getElementById("displayFxRateInput").addEventListener("change", (e) => {
      const val = Number(String(e.target.value).replace(",", "."));
      if (val > 0) {
        this.displayFxRate = val;
        this.savePrefs({ displayFxRate: val });
        if (this.data.group) this.renderAll();
        this.toast(`1 € = ${val} CHF`);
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
          .classList.toggle("hidden", this.authMode === "login");
        document
          .getElementById("authPasswordField")
          .classList.toggle("hidden", this.authMode === "magic");
        document.getElementById("authPassword").required = this.authMode !== "magic";
        document.getElementById("authSubmitBtn").textContent =
          this.authMode === "login"
            ? "Connexion"
            : this.authMode === "signup"
            ? "Créer le compte"
            : "Envoyer le lien";
        document.getElementById("authFeedback").classList.add("hidden");
      });
    });

    document.getElementById("authForm").addEventListener("submit", (e) => {
      e.preventDefault();
      this.handleAuthSubmit();
    });

    document.getElementById("enterDemoBtn").addEventListener("click", () => this.enterDemoMode());
    document.getElementById("exitDemoBtn").addEventListener("click", () => {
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

    // Topbar & ajout rapide
    document
      .getElementById("openGroupSwitcherBtn")
      .addEventListener("click", () => openGroupSwitcherModal(this, "list"));

    document.getElementById("syncStatusBtn").addEventListener("click", () => {
      haptic(8);
      if (this.isDemoMode) {
        this.toast("Mode démo local");
      } else {
        this.refreshActiveGroup({ showToast: true });
      }
    });

    document.getElementById("retryLoadBtn").addEventListener("click", () => {
      this.bootAuthenticated();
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
    document.getElementById("homeAddExpBtn").addEventListener("click", triggerAddExpense);
    document.getElementById("mobileFabAddBtn").addEventListener("click", triggerAddExpense);

    document
      .getElementById("emptyCreateGroupBtn")
      .addEventListener("click", () => openGroupSwitcherModal(this, "create"));
    document
      .getElementById("emptyJoinGroupBtn")
      .addEventListener("click", () => openGroupSwitcherModal(this, "join"));

    // Filtres & recherche dépenses
    document.getElementById("expenseSearchInput").addEventListener("input", (e) => {
      this.expenseSearch = e.target.value;
      this.renderExpenses();
    });
    document.getElementById("expenseSortSelect").addEventListener("change", (e) => {
      this.expenseSort = e.target.value;
      this.renderExpenses();
    });
    document.getElementById("clearFiltersBtn").addEventListener("click", () => {
      haptic(8);
      this.selectedMemberIds.clear();
      this.selectedCategoryId = "all";
      this.expenseSearch = "";
      document.getElementById("expenseSearchInput").value = "";
      this.renderExpenses();
    });

    // Soldes / Budgets / Récurrents
    document.getElementById("openManualSettlementBtn").addEventListener("click", () => {
      if (this.canWrite()) openSettlementModal(this, null);
    });
    document.getElementById("addCategoryBtn").addEventListener("click", () => {
      if (this.canWrite()) openCategoryModal(this, null);
    });
    document.getElementById("addRecurringBtn").addEventListener("click", () => {
      if (this.canWrite()) openRecurringModal(this, null);
    });
    document.getElementById("generateDueBtn").addEventListener("click", () => {
      this.handleGenerateAllDueRecurring();
    });

    // Groupe & Exports
    document.getElementById("copyInviteLinkBtn").addEventListener("click", async () => {
      if (!this.data.group) return;
      const url = `${window.location.origin}${window.location.pathname}?join=${this.data.group.invite_code}`;
      const ok = await copyToClipboard(url);
      haptic(10);
      this.toast(ok ? "Lien copié ✓" : `Code : ${this.data.group.invite_code}`, !ok);
    });
    document.getElementById("rotateInviteCodeBtn").addEventListener("click", async () => {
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
    document.getElementById("addMemberBtn").addEventListener("click", () => {
      if (!this.isAdmin()) {
        this.toast("Réservé aux admins", true);
        return;
      }
      openAddMemberModal(this);
    });
    document.getElementById("exportCsvBtn").addEventListener("click", () => {
      if (!this.data.group) return;
      exportExpensesCSV(this.data);
      this.toast("CSV téléchargé ✓");
    });
    document.getElementById("exportJsonBtn").addEventListener("click", () => {
      if (!this.data.group) return;
      exportGroupJSON(this.data);
      this.toast("JSON téléchargé ✓");
    });
    document.getElementById("copyWhatsAppBtn").addEventListener("click", async () => {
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
    document.getElementById("importLegacyBtn").addEventListener("click", async () => {
      if (this.isDemoMode || !this.canWrite()) return;
      if (!confirm("Importer les anciennes dépenses de `paris_expenses` ?")) return;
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
    });
    document.getElementById("signOutBtn").addEventListener("click", async () => {
      if (this.isDemoMode) {
        this.isDemoMode = false;
        this.showAuthScreen();
        return;
      }
      try {
        await sbApi.signOut();
        this.session = null;
        this.showAuthScreen();
      } catch (err) {
        this.toast(formatErrorMessage(err), true);
      }
    });

    // Réseau & sortie de veille
    window.addEventListener("online", () => {
      if (!this.isDemoMode && this.activeGroupId) {
        this.setSyncStatus("syncing", "Reconnexion…");
        this.refreshActiveGroup({ silent: true });
        this.attachRealtime();
      }
    });
    window.addEventListener("offline", () => {
      if (!this.isDemoMode) this.setSyncStatus("offline", "Hors ligne");
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && !this.isDemoMode && this.activeGroupId) {
        this.refreshActiveGroup({ silent: true });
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
  // AUTH & SYNC
  // ==========================================================================

  showAuthScreen() {
    sbApi.unsubscribeRealtime();
    document.getElementById("authScreen").classList.remove("hidden");
    document.getElementById("appShell").classList.add("hidden");
    document.getElementById("bottomNav").classList.add("hidden");
    document.getElementById("mobileFabAddBtn").classList.add("hidden");
  }

  showAppShell() {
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

      const prefs = this.loadPrefs();
      const targetId =
        this.groups.find((g) => g.id === prefs.activeGroupId)?.id || this.groups[0].id;
      await this.selectGroup(targetId);
    } catch (err) {
      const msg = String(err?.message || "");
      const banner = document.getElementById("schemaErrorBanner");
      const text = document.getElementById("schemaErrorText");
      this.setSyncStatus("offline", "SQL requis");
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

  async selectGroup(groupId) {
    this.activeGroupId = groupId;
    this.selectedMemberIds.clear();
    this.selectedCategoryId = "all";
    this.expenseSearch = "";
    const searchEl = document.getElementById("expenseSearchInput");
    if (searchEl) searchEl.value = "";
    this.savePrefs({ activeGroupId: groupId });
    await this.refreshActiveGroup();
    if (!this.isDemoMode) {
      this.attachRealtime();
    }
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
          this.setSyncStatus("live", "Synchronisé en direct");
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          this.setSyncStatus("offline", "Reconnexion…");
        }
      }
    );
  }

  async refreshActiveGroup({ silent = false, showToast = false } = {}) {
    if (!this.activeGroupId) return;
    if (!silent && !this.isDemoMode) {
      this.setSyncStatus("syncing", "Synchro…");
    }
    try {
      if (this.isDemoMode) {
        this.groups = demoStore.fetchMyGroups();
        this.data = demoStore.fetchGroupData(this.activeGroupId);
      } else {
        this.data = await sbApi.fetchGroupData(this.activeGroupId);
        // Si le groupe n'a pas encore la colonne global_budget_cents en base, on récupère l'éventuel fallback local
        if (this.data.group && this.data.group.global_budget_cents === undefined) {
          const prefs = this.loadPrefs();
          this.data.group.global_budget_cents =
            prefs.fallbackGlobalBudgets?.[this.data.group.id] || 0;
        }
        const idx = this.groups.findIndex((g) => g.id === this.data.group.id);
        if (idx >= 0) this.groups[idx] = this.data.group;
        this.setSyncStatus("live", "Synchronisé en direct");
      }
      this.renderAll();
      if (showToast) this.toast("À jour ✓");
    } catch (err) {
      if (!this.isDemoMode) this.setSyncStatus("offline", "Hors ligne");
      if (!silent) this.toast(formatErrorMessage(err), true);
    }
  }

  // ==========================================================================
  // ACTIONS MÉTIER
  // ==========================================================================

  async handleCreateGroup(opts) {
    const group = this.isDemoMode ? demoStore.createGroup(opts) : await sbApi.createGroup(opts);
    this.groups = this.isDemoMode ? demoStore.fetchMyGroups() : await sbApi.fetchMyGroups();
    await this.selectGroup(group.id);
    this.toast(`« ${group.name} » créé ✓`);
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
    } else {
      try {
        await sbApi.updateGroupGlobalBudget(this.activeGroupId, globalBudgetCents);
      } catch (err) {
        // Fallback gracieux si la colonne global_budget_cents n'a pas encore été ajoutée via schema.sql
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
    await this.refreshActiveGroup({ silent: true });
    this.toast("Budget global mis à jour ✓");
  }

  async handleSaveExpense(payload) {
    if (this.isDemoMode) {
      demoStore.saveExpense(payload);
    } else {
      await sbApi.saveExpense(payload);
    }
    await this.refreshActiveGroup({ silent: true });
    this.toast(payload.expenseId ? "Modifié ✓" : "Ajouté ✓");
  }

  async handleDeleteExpense(expense) {
    if (this.isDemoMode) {
      demoStore.deleteExpense(expense.id);
    } else {
      await sbApi.deleteExpense(expense.id, expense.version);
      if (expense.receipt_path) {
        sbApi.deleteReceiptFile(expense.receipt_path).catch(() => {});
      }
    }
    await this.refreshActiveGroup({ silent: true });
    this.toast("Supprimé ✓");
  }

  async handleCreateSettlement(payload) {
    if (this.isDemoMode) {
      demoStore.createSettlement(payload);
    } else {
      await sbApi.createSettlement(payload);
    }
    await this.refreshActiveGroup({ silent: true });
    this.toast("Remboursement validé ✓");
  }

  async handleDeleteSettlement(settlementId) {
    if (!confirm("Annuler ce remboursement ?")) return;
    try {
      if (this.isDemoMode) demoStore.deleteSettlement(settlementId);
      else await sbApi.deleteSettlement(settlementId);
      await this.refreshActiveGroup({ silent: true });
      this.toast("Annulé ✓");
    } catch (err) {
      this.toast(formatErrorMessage(err), true);
    }
  }

  async handleSaveCategory(cat) {
    if (this.isDemoMode) demoStore.saveCategory(this.activeGroupId, cat);
    else await sbApi.saveCategory(this.activeGroupId, cat);
    await this.refreshActiveGroup({ silent: true });
    this.toast("Catégorie enregistrée ✓");
  }

  async handleDeleteCategory(cat) {
    if (this.isDemoMode) demoStore.deleteCategory(this.activeGroupId, cat);
    else await sbApi.deleteCategory(this.activeGroupId, cat);
    await this.refreshActiveGroup({ silent: true });
    this.toast("Supprimée ✓");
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
    if (this.isDemoMode) {
      demoStore.updateMemberProfile(this.activeGroupId, member.id, {
        displayName,
        color,
        initialGrantCents,
      });
      if (role && role !== member.role) demoStore.updateMemberRole(member.id, role);
    } else {
      await sbApi.updateMemberProfile(this.activeGroupId, member.id, {
        displayName,
        color,
        initialGrantCents,
      });
      if (this.isAdmin() && role && role !== member.role) {
        await sbApi.updateMemberRole(member.id, role);
      }
    }
    await this.refreshActiveGroup({ silent: true });
    this.toast("Profil mis à jour ✓");
  }

  async handleRemoveMember(member) {
    if (this.isDemoMode) demoStore.removeMember(this.activeGroupId, member);
    else await sbApi.removeMember(this.activeGroupId, member);
    await this.refreshActiveGroup({ silent: true });
    this.toast("Membre retiré ✓");
  }

  async uploadReceipt(file) {
    return sbApi.uploadReceipt(this.activeGroupId, file);
  }

  async getReceiptUrl(path) {
    return sbApi.getReceiptSignedUrl(path);
  }

  // ==========================================================================
  // NAVIGATION & RENDU
  // ==========================================================================

  switchTab(tabId) {
    this.activeTab = tabId;
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    document.getElementById("view-" + tabId)?.classList.add("active");
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabId);
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  renderAll() {
    const hasGroup = Boolean(this.data.group);
    document.getElementById("noGroupView").classList.toggle("hidden", hasGroup);
    document.querySelectorAll(".view").forEach((v) => {
      v.style.display = hasGroup ? "" : "none";
    });

    const canWrite = hasGroup && this.canWrite();
    document.getElementById("viewerBanner").classList.toggle("hidden", !hasGroup || canWrite);
    document.getElementById("mobileFabAddBtn").classList.toggle("hidden", !canWrite);
    document.getElementById("homeAddExpBtn").classList.toggle("hidden", !canWrite);

    if (!hasGroup) {
      document.getElementById("topbarGroupName").textContent = "Life";
      return;
    }

    document.getElementById("topbarGroupName").textContent = this.data.group.name;

    this.renderHome();
    this.renderExpenses();
    this.renderSettlements();
    this.renderBudgets();
    this.renderGroup();
  }

  renderExpenseCardHtml(exp, memberById, catById, splitsByExp) {
    const { group, members } = this.data;
    const baseCur = group.base_currency || "CHF";
    const cat = catById.get(exp.category_id);
    const payer = memberById.get(exp.payer_member_id);
    const expSplits = splitsByExp.get(exp.id) || [];
    const accentColor = exp.color || cat?.color || "#8f9bb3";

    let splitTxt = SPLIT_MODE_LABELS[exp.split_mode] || "";
    if (exp.split_mode === "single" && expSplits[0]) {
      const target = memberById.get(expSplits[0].member_id);
      splitTxt = `→ ${target?.display_name || "?"}`;
    } else if (exp.split_mode === "equal" && expSplits.length < members.length) {
      splitTxt = `${expSplits.length}/${members.length}`;
    }

    const showOrig = exp.orig_currency && exp.orig_currency !== this.displayCurrency;

    return `
      <div class="exp-card" data-open-expense="${escapeHtml(
        exp.id
      )}" style="border-left-color:${escapeHtml(accentColor)}">
        <div class="exp-main">
          <div class="exp-title">
            <span class="exp-title-text">${escapeHtml(exp.title)}</span>
            ${exp.receipt_path ? `<span title="Justificatif">📎</span>` : ""}
          </div>
          <div class="exp-meta">
            <span class="avatar-dot" style="background:${escapeHtml(payer?.color || "#6ea8fe")}"></span>
            <span>${escapeHtml(payer?.display_name || "?")}</span>
            ${
              cat
                ? `<span>•</span><span style="color:${escapeHtml(cat.color)};font-weight:700">${escapeHtml(
                    cat.short_label || cat.label
                  )}</span>`
                : ""
            }
            ${splitTxt ? `<span>• ${escapeHtml(splitTxt)}</span>` : ""}
            <span>• ${escapeHtml(formatDateFR(exp.expense_date))}</span>
          </div>
        </div>
        <div class="exp-right">
          <div class="exp-amount num">${escapeHtml(this.fmtAmount(exp.amount_group_cents))}</div>
          ${
            showOrig
              ? `<div class="exp-orig num">${escapeHtml(
                  formatCents(exp.amount_orig_cents, exp.orig_currency)
                )}${exp.orig_currency !== baseCur ? ` · ${Number(exp.fx_rate).toFixed(3)}` : ""}</div>`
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

    // 1. Carte Héro Solde (Tricount + Done!)
    let headline = `<span class="pos">À l'équilibre ✓</span>`;
    let subline = `Total dépensé : ${this.fmtAmount(totalSpentCents)}`;
    let actionBtn = "";

    if (transfers.length > 0) {
      const top = transfers[0];
      headline = `${escapeHtml(top.fromName)} doit <span class="num" style="color:var(--accent)">${escapeHtml(
        this.fmtAmount(top.amountCents)
      )}</span> à ${escapeHtml(top.toName)}`;
      subline =
        transfers.length > 1
          ? `+${transfers.length - 1} autre virement • Total : ${this.fmtAmount(totalSpentCents)}`
          : `Total dépensé : ${this.fmtAmount(totalSpentCents)}`;
      actionBtn = `<button type="button" class="btn btn-sm" id="homeSettleLink">Solder →</button>`;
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

    // 2. Carte Budget global
    const gb = computeGlobalBudgetStatus(group.global_budget_cents, totalSpentCents);
    const barColor =
      gb.status === "over"
        ? "var(--red)"
        : gb.status === "warn"
        ? "var(--amber)"
        : "var(--green)";

    const gbCard = document.getElementById("homeGlobalBudgetCard");
    if (gb.capCents > 0) {
      const remLabel =
        gb.remainingCents < 0
          ? `<span class="neg">+${escapeHtml(this.fmtAmount(-gb.remainingCents))} dépassé</span>`
          : `<span class="pos">${escapeHtml(this.fmtAmount(gb.remainingCents))} restants</span>`;
      gbCard.innerHTML = `
        <div class="card-header" style="margin-bottom:4px">
          <h2 class="card-title">💰 Budget global</h2>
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
            this.fmtAmount(gb.spentCents, { compact: true })
          )} / ${escapeHtml(this.fmtAmount(gb.capCents, { compact: true }))}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${gb.pctBar}%;background:${barColor}"></div>
        </div>
      `;
    } else {
      gbCard.innerHTML = `
        <div class="card-header" style="margin-bottom:0">
          <div>
            <h2 class="card-title">💰 Budget global</h2>
            <div class="card-sub">Définir un plafond total</div>
          </div>
          <span class="btn btn-sm">Définir</span>
        </div>
      `;
    }
    gbCard.onclick = () => {
      if (this.canWrite()) openGlobalBudgetModal(this);
      else this.switchTab("budgets");
    };

    // 3. Aperçu des 3 dernières dépenses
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

    // --- FILTRE 1 : PERSONNE(S) (multi-sélection indépendante) ---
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
        } else {
          if (this.selectedMemberIds.has(val)) {
            this.selectedMemberIds.delete(val);
          } else {
            this.selectedMemberIds.add(val);
          }
          // Si tous les membres sont cochés individuellement, on reste sur la sélection claire (équivalent à tous)
          if (this.selectedMemberIds.size === members.length && members.length > 1) {
            // Laisse les deux cochés visuellement pour que "Simon + Jade" soit explicite !
          }
        }
        this.renderExpenses();
      });
    });

    // --- FILTRE 2 : CATÉGORIE (totalement indépendant) ---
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
        this.renderExpenses();
      });
    });

    // Application des 2 filtres combinés + recherche + tri
    const { items, subtotalCents } = filterExpenses({
      expenses,
      selectedMemberIds: Array.from(this.selectedMemberIds),
      selectedCategoryId: this.selectedCategoryId,
      searchQuery: this.expenseSearch,
      sortBy: this.expenseSort,
      memberById,
      categoryById,
    });

    const hasActiveFilter =
      this.selectedMemberIds.size > 0 ||
      this.selectedCategoryId !== "all" ||
      this.expenseSearch.trim().length > 0;

    document.getElementById("expensesSummaryText").textContent = `${items.length} dépense${
      items.length > 1 ? "s" : ""
    } • ${this.fmtAmount(subtotalCents)}`;
    document.getElementById("clearFiltersBtn").classList.toggle("hidden", !hasActiveFilter);

    const listEl = document.getElementById("expensesList");
    if (!items.length) {
      listEl.innerHTML = `<div class="empty-state">Aucune dépense pour ce filtre.</div>`;
      return;
    }

    listEl.innerHTML = items
      .map((e) => this.renderExpenseCardHtml(e, memberById, catById, splitsByExp))
      .join("");

    listEl.querySelectorAll("[data-open-expense]").forEach((card) => {
      card.addEventListener("click", () => {
        const exp = expenses.find((x) => x.id === card.dataset.openExpense);
        if (exp) openExpenseModal(this, exp);
      });
    });
  }

  renderSettlements() {
    const { members, expenses, splits, settlements } = this.data;
    const canWrite = this.canWrite();
    const memberById = new Map(members.map((m) => [m.id, m]));
    const balances = computeMemberBalances(members, expenses, splits, settlements);
    const transfers = computeMinimalSettlements(balances);

    document.getElementById("openManualSettlementBtn").classList.toggle("hidden", !canWrite);

    const sugEl = document.getElementById("suggestedTransfersList");
    if (!transfers.length) {
      sugEl.innerHTML = `<div class="empty-state pos">Tout est soldé ✓</div>`;
    } else {
      sugEl.innerHTML = transfers
        .map(
          (t, idx) => `
        <div class="transfer-card">
          <div class="transfer-route">
            <strong>${escapeHtml(t.fromName)}</strong>
            <span style="color:var(--muted)">→</span>
            <strong>${escapeHtml(t.toName)}</strong>
          </div>
          <div class="btn-row" style="align-items:center">
            <span class="transfer-amount num">${escapeHtml(this.fmtAmount(t.amountCents))}</span>
            ${
              canWrite
                ? `<button type="button" class="btn btn-success btn-sm" data-settle-idx="${idx}">Fait ✓</button>`
                : ""
            }
          </div>
        </div>`
        )
        .join("");

      sugEl.querySelectorAll("[data-settle-idx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const t = transfers[Number(btn.dataset.settleIdx)];
          openSettlementModal(this, t);
        });
      });
    }

    document.getElementById("settlementsCount").textContent = String(settlements.length);
    const histEl = document.getElementById("settlementsHistoryList");
    if (!settlements.length) {
      histEl.innerHTML = `<div class="empty-state">Aucun virement validé</div>`;
    } else {
      histEl.innerHTML = settlements
        .map((st) => {
          const from = memberById.get(st.from_member_id)?.display_name || "?";
          const to = memberById.get(st.to_member_id)?.display_name || "?";
          return `
          <div class="transfer-card">
            <div>
              <div class="transfer-route">
                <span>${escapeHtml(from)}</span>
                <span class="pos">→</span>
                <span>${escapeHtml(to)}</span>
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

    // 1. Section Budget Général
    const gb = computeGlobalBudgetStatus(group.global_budget_cents, totalSpentCents);
    const barColor =
      gb.status === "over"
        ? "var(--red)"
        : gb.status === "warn"
        ? "var(--amber)"
        : "var(--green)";

    document.getElementById("budgetGlobalSection").innerHTML = `
      <div class="card-header">
        <h2 class="card-title">💰 Budget général</h2>
        ${
          canWrite
            ? `<button type="button" class="btn btn-sm" id="editGlobalBudgetBtn">${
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
                    ? "+" + escapeHtml(this.fmtAmount(-gb.remainingCents)) + " dépassé"
                    : escapeHtml(this.fmtAmount(gb.remainingCents)) + " restants"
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
            <div class="cat-foot num">
              <span>Dépensé : ${escapeHtml(this.fmtAmount(gb.spentCents))}</span>
              <span>Plafond : ${escapeHtml(this.fmtAmount(gb.capCents, { compact: true }))}</span>
            </div>
          `
          : `<div class="card-sub">Aucun plafond défini — dépensé : <strong class="num">${escapeHtml(
              this.fmtAmount(totalSpentCents)
            )}</strong></div>`
      }
    `;

    document
      .getElementById("editGlobalBudgetBtn")
      ?.addEventListener("click", () => openGlobalBudgetModal(this));

    // 2. Catégories
    document.getElementById("addCategoryBtn").classList.toggle("hidden", !canWrite);
    document.getElementById("addRecurringBtn").classList.toggle("hidden", !canWrite);
    document.getElementById("generateDueBtn").classList.toggle("hidden", !canWrite);

    const catEl = document.getElementById("manageBudgetsList");
    catEl.innerHTML = budgets.length
      ? budgets
          .map((c) => {
            const cBar =
              c.status === "over"
                ? "var(--red)"
                : c.status === "warn"
                ? "var(--amber)"
                : c.color;
            return `
            <div class="cat-item status-${c.status}">
              <div class="cat-top">
                <div class="cat-label-wrap">
                  <span class="swatch" style="background:${escapeHtml(c.color)}"></span>
                  <span>${escapeHtml(c.label)}</span>
                </div>
                <div class="btn-row" style="align-items:center">
                  <span class="num" style="font-size:0.86rem">
                    <strong>${escapeHtml(this.fmtAmount(c.spentCents))}</strong>${
              c.budgetCents > 0
                ? ` <span style="color:var(--muted)">/ ${escapeHtml(
                    this.fmtAmount(c.budgetCents, { compact: true })
                  )}</span>`
                : ""
            }
                  </span>
                  ${
                    canWrite
                      ? `<button type="button" class="btn btn-sm" data-edit-cat="${escapeHtml(
                          c.id
                        )}">Éditer</button>`
                      : ""
                  }
                </div>
              </div>
              ${
                c.budgetCents > 0
                  ? `<div class="progress-track">
                      <div class="progress-fill" style="width:${c.pctBar}%;background:${cBar}"></div>
                    </div>`
                  : ""
              }
              <div class="cat-foot">
                <span>${c.budgetCents > 0 ? `${c.pctRaw}%` : "Libre"}</span>
                ${
                  c.budgetCents > 0
                    ? `<span class="num ${c.remainingCents < 0 ? "neg" : ""}">${
                        c.remainingCents < 0
                          ? "+" + escapeHtml(this.fmtAmount(-c.remainingCents))
                          : "Reste " + escapeHtml(this.fmtAmount(c.remainingCents))
                      }</span>`
                    : ""
                }
              </div>
            </div>`;
          })
          .join("")
      : `<div class="empty-state">Aucune catégorie</div>`;

    catEl.querySelectorAll("[data-edit-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const c = categories.find((x) => x.id === btn.dataset.editCat);
        if (c) openCategoryModal(this, c);
      });
    });

    // 3. Récurrents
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
          <div class="exp-card" data-edit-rec="${escapeHtml(r.id)}" style="border-left-color:var(--accent)">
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

    const memEl = document.getElementById("membersManageList");
    memEl.innerHTML = members
      .map((m) => {
        const isMe = !this.isDemoMode && m.user_id === this.session?.user?.id;
        const canEdit = isAdmin || isMe || this.isDemoMode;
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
        .slice(0, 25)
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
app.init();
