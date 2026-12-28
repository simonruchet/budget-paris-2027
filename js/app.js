import {
  LOCAL_PREFS_KEY,
  ROLE_LABELS,
  SPLIT_MODE_LABELS,
  FREQUENCY_LABELS,
} from "./config.js";
import {
  formatCents,
  convertToGroupCents,
  computeSplits,
  computeMemberBalances,
  computeMinimalSettlements,
  computeCategoryBudgets,
  getDueOccurrences,
  advanceRecurringDate,
  parseAmountToCents,
} from "./finance.js";
import {
  escapeHtml,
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
  openGroupSwitcherModal,
  openSettlementModal,
  openCategoryModal,
  openRecurringModal,
  openAddMemberModal,
} from "./modals.js";

class SplitPulseApp {
  constructor() {
    this.session = null;
    this.profile = null;
    this.isDemoMode = false;
    this.authMode = "login";
    this.pendingInviteCode = this.readInviteFromUrl();

    this.groups = [];
    this.activeGroupId = null;
    this.activeTab = "overview";
    this.expenseFilter = "all";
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
    }, 320);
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

  toast(message, isError = false) {
    const el = document.getElementById("toast");
    el.textContent = message;
    el.className = "toast show" + (isError ? " error" : "");
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      el.classList.remove("show");
    }, 3200);
  }

  setSyncStatus(state, label) {
    const pill = document.getElementById("syncStatusBtn");
    const text = document.getElementById("syncStatusLabel");
    pill.className = "status-pill " + state;
    text.textContent = label;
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
  // DÉMARRAGE & ÉVÉNEMENTS GLOBAUX
  // ==========================================================================

  async init() {
    this.bindEvents();
    this.registerServiceWorker();

    if (this.pendingInviteCode) {
      const banner = document.getElementById("pendingInviteBanner");
      banner.textContent = `Invitation détectée : code ${this.pendingInviteCode}. Connectez-vous pour rejoindre le groupe automatiquement.`;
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

  bindEvents() {
    // Fermeture modale
    document.getElementById("modalCloseBtn").addEventListener("click", closeModal);
    document.getElementById("modalRoot").addEventListener("click", (e) => {
      if (e.target.id === "modalRoot") closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeModal();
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
        const pwd = document.getElementById("authPassword");
        pwd.required = this.authMode !== "magic";
        document.getElementById("authSubmitBtn").textContent =
          this.authMode === "login"
            ? "Se connecter"
            : this.authMode === "signup"
            ? "Créer mon compte"
            : "Envoyer le lien magique";
        document.getElementById("authFeedback").classList.add("hidden");
      });
    });

    document.getElementById("authForm").addEventListener("submit", (e) => {
      e.preventDefault();
      this.handleAuthSubmit();
    });

    document.getElementById("enterDemoBtn").addEventListener("click", () => {
      this.enterDemoMode();
    });

    document.getElementById("exitDemoBtn").addEventListener("click", () => {
      this.isDemoMode = false;
      this.showAuthScreen();
    });

    // Navigation onglets
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => this.switchTab(btn.dataset.tab));
    });
    document.querySelectorAll("[data-goto-tab]").forEach((btn) => {
      btn.addEventListener("click", () => this.switchTab(btn.dataset.gotoTab));
    });

    // Topbar & FAB
    document
      .getElementById("openGroupSwitcherBtn")
      .addEventListener("click", () => openGroupSwitcherModal(this, "list"));
    document.getElementById("syncStatusBtn").addEventListener("click", () => {
      if (this.isDemoMode) {
        this.toast("Mode démo local actif (aucune synchro cloud).");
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
        this.toast("Votre rôle (lecture seule) ne permet pas d'ajouter une dépense.", true);
        return;
      }
      openExpenseModal(this, null);
    };
    document.getElementById("desktopAddExpBtn").addEventListener("click", triggerAddExpense);
    document.getElementById("viewAddExpBtn").addEventListener("click", triggerAddExpense);
    document.getElementById("mobileFabAddBtn").addEventListener("click", triggerAddExpense);

    // État sans groupe
    document
      .getElementById("emptyCreateGroupBtn")
      .addEventListener("click", () => openGroupSwitcherModal(this, "create"));
    document
      .getElementById("emptyJoinGroupBtn")
      .addEventListener("click", () => openGroupSwitcherModal(this, "join"));

    // Filtres & recherche dépenses
    document.getElementById("expenseSearchInput").addEventListener("input", (e) => {
      this.expenseSearch = e.target.value.trim().toLowerCase();
      this.renderExpenses();
    });
    document.getElementById("expenseSortSelect").addEventListener("change", (e) => {
      this.expenseSort = e.target.value;
      this.renderExpenses();
    });

    // Remboursements / Budgets / Récurrents
    document.getElementById("openManualSettlementBtn").addEventListener("click", () => {
      if (!this.canWrite()) return;
      openSettlementModal(this, null);
    });
    document.getElementById("addCategoryBtn").addEventListener("click", () => {
      if (!this.canWrite()) return;
      openCategoryModal(this, null);
    });
    document.getElementById("addRecurringBtn").addEventListener("click", () => {
      if (!this.canWrite()) return;
      openRecurringModal(this, null);
    });
    document.getElementById("generateDueBtn").addEventListener("click", () => {
      this.handleGenerateAllDueRecurring();
    });

    // Groupe & Exports
    document.getElementById("copyInviteLinkBtn").addEventListener("click", async () => {
      if (!this.data.group) return;
      const url = `${window.location.origin}${window.location.pathname}?join=${this.data.group.invite_code}`;
      const ok = await copyToClipboard(url);
      this.toast(
        ok ? "Lien d'invitation copié !" : `Code à partager : ${this.data.group.invite_code}`,
        !ok
      );
    });
    document.getElementById("rotateInviteCodeBtn").addEventListener("click", async () => {
      if (!this.isAdmin() || this.isDemoMode) return;
      if (!confirm("Régénérer le code d'invitation ? L'ancien lien ne fonctionnera plus.")) return;
      try {
        await sbApi.rotateInviteCode(this.activeGroupId);
        await this.refreshActiveGroup();
        this.toast("Nouveau code d'invitation généré !");
      } catch (err) {
        this.toast(formatErrorMessage(err), true);
      }
    });
    document.getElementById("addMemberBtn").addEventListener("click", () => {
      if (!this.isAdmin()) {
        this.toast("Seul un administrateur peut ajouter un membre invité.", true);
        return;
      }
      openAddMemberModal(this);
    });
    document.getElementById("exportCsvBtn").addEventListener("click", () => {
      if (!this.data.group) return;
      exportExpensesCSV(this.data);
      this.toast("Export CSV téléchargé !");
    });
    document.getElementById("exportJsonBtn").addEventListener("click", () => {
      if (!this.data.group) return;
      exportGroupJSON(this.data);
      this.toast("Sauvegarde JSON téléchargée !");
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
      this.toast(ok ? "Résumé copié pour WhatsApp !" : "Impossible de copier automatiquement.", !ok);
    });
    document.getElementById("importLegacyBtn").addEventListener("click", async () => {
      if (this.isDemoMode) {
        this.toast("Connectez-vous à Supabase pour importer paris_expenses.", true);
        return;
      }
      if (!this.canWrite()) return;
      if (
        !confirm(
          "Importer les dépenses de l'ancienne table Supabase `paris_expenses` dans ce groupe ? La table d'origine ne sera pas modifiée."
        )
      ) {
        return;
      }
      try {
        const count = await sbApi.importLegacyParisExpenses(
          this.data.group,
          this.data.members,
          this.data.categories
        );
        await this.refreshActiveGroup();
        this.toast(
          count > 0
            ? `${count} dépense(s) importée(s) depuis paris_expenses !`
            : "Aucune dépense trouvée dans paris_expenses."
        );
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
        this.toast("Déconnecté.");
      } catch (err) {
        this.toast(formatErrorMessage(err), true);
      }
    });

    // Résilience réseau & retour de veille smartphone
    window.addEventListener("online", () => {
      if (!this.isDemoMode && this.activeGroupId) {
        this.setSyncStatus("syncing", "Reconnexion…");
        this.refreshActiveGroup({ silent: true });
        this.attachRealtime();
      }
    });
    window.addEventListener("offline", () => {
      if (!this.isDemoMode) {
        this.setSyncStatus("offline", "Hors ligne");
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && !this.isDemoMode && this.activeGroupId) {
        this.refreshActiveGroup({ silent: true });
      }
    });

    // Installation PWA (Android / Chrome / Edge)
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e;
      const btn = document.getElementById("installPwaBtn");
      if (btn) btn.style.display = "inline-flex";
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
  // AUTHENTIFICATION & MODE DÉMO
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
        this.toast("Connexion réussie !");
      } else if (this.authMode === "signup") {
        const res = await sbApi.signUpWithPassword(email, password, displayName);
        if (!res.session) {
          feedback.textContent =
            "Compte créé ! Vérifiez votre boîte e-mail pour confirmer votre adresse, puis connectez-vous.";
          feedback.classList.remove("hidden");
        } else {
          this.toast("Compte créé et connecté !");
        }
      } else {
        await sbApi.signInWithMagicLink(email, displayName);
        feedback.textContent =
          "Lien magique envoyé ! Ouvrez l'e-mail sur ce téléphone pour vous connecter instantanément.";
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
    this.setSyncStatus("demo", "Démo local");
    this.groups = demoStore.fetchMyGroups();
    await this.selectGroup(this.groups[0].id);
    this.toast("Mode démo local activé");
  }

  async bootAuthenticated() {
    this.isDemoMode = false;
    this.showAppShell();
    this.setSyncStatus("syncing", "Chargement…");

    try {
      if (this.session?.user?.id) {
        this.profile = await sbApi.fetchMyProfile(this.session.user.id).catch(() => null);
      }

      // Si un code d'invitation est présent dans l'URL (?join=CODE), rejoindre automatiquement !
      if (this.pendingInviteCode) {
        try {
          const joinedId = await sbApi.joinGroupByCode(
            this.pendingInviteCode,
            this.getDefaultDisplayName()
          );
          this.savePrefs({ activeGroupId: joinedId });
          this.toast("Vous avez rejoint le groupe !");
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
      if (msg.includes("does not exist") || msg.includes("42P01") || msg.includes("schema cache")) {
        this.setSyncStatus("offline", "Schéma SQL requis");
        text.textContent =
          "Les nouvelles tables collaboratives ne sont pas encore installées sur Supabase. Exécutez le script `supabase/schema.sql` dans Supabase SQL Editor puis cliquez sur Réessayer.";
      } else if (msg.includes("permission denied") || msg.includes("42501")) {
        this.setSyncStatus("offline", "Droits SQL requis");
        text.textContent =
          "Droits PostgreSQL manquants pour le rôle `authenticated` (permission denied). Relancez la dernière version de `supabase/schema.sql` dans Supabase SQL Editor puis cliquez sur Réessayer.";
      } else {
        this.setSyncStatus("offline", "Erreur synchro");
        text.textContent = formatErrorMessage(err);
      }
      banner.classList.remove("hidden");
    }
  }

  async selectGroup(groupId) {
    this.activeGroupId = groupId;
    this.expenseFilter = "all";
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
          this.setSyncStatus("live", "En direct");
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
        // Mettre à jour le titre dans la liste locale des groupes
        const idx = this.groups.findIndex((g) => g.id === this.data.group.id);
        if (idx >= 0) this.groups[idx] = this.data.group;
        this.setSyncStatus("live", "En direct");
      }
      this.renderAll();
      if (showToast) this.toast("Données synchronisées !");
    } catch (err) {
      if (!this.isDemoMode) {
        this.setSyncStatus("offline", "Hors ligne");
      }
      if (!silent) this.toast(formatErrorMessage(err), true);
    }
  }

  // ==========================================================================
  // HANDLERS MÉTIER (CLOUD OU DÉMO)
  // ==========================================================================

  async handleCreateGroup(opts) {
    const group = this.isDemoMode
      ? demoStore.createGroup(opts)
      : await sbApi.createGroup(opts);
    this.groups = this.isDemoMode ? demoStore.fetchMyGroups() : await sbApi.fetchMyGroups();
    await this.selectGroup(group.id);
    this.toast(`Groupe « ${group.name} » créé !`);
  }

  async handleJoinGroup(code, displayName) {
    const groupId = await sbApi.joinGroupByCode(code, displayName);
    this.groups = await sbApi.fetchMyGroups();
    await this.selectGroup(groupId);
    this.toast("Groupe rejoint avec succès !");
  }

  async handleSaveExpense(payload) {
    if (this.isDemoMode) {
      demoStore.saveExpense(payload);
    } else {
      await sbApi.saveExpense(payload);
    }
    await this.refreshActiveGroup({ silent: true });
    this.toast(payload.expenseId ? "Dépense mise à jour !" : "Dépense enregistrée !");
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
    this.toast("Dépense supprimée.");
  }

  async handleCreateSettlement(payload) {
    if (this.isDemoMode) {
      demoStore.createSettlement(payload);
    } else {
      await sbApi.createSettlement(payload);
    }
    await this.refreshActiveGroup({ silent: true });
    this.toast("Remboursement validé !");
  }

  async handleDeleteSettlement(settlementId) {
    if (!confirm("Annuler ce remboursement ? Les soldes seront recalculés.")) return;
    try {
      if (this.isDemoMode) {
        demoStore.deleteSettlement(settlementId);
      } else {
        await sbApi.deleteSettlement(settlementId);
      }
      await this.refreshActiveGroup({ silent: true });
      this.toast("Remboursement annulé.");
    } catch (err) {
      this.toast(formatErrorMessage(err), true);
    }
  }

  async handleSaveCategory(cat) {
    if (this.isDemoMode) {
      demoStore.saveCategory(this.activeGroupId, cat);
    } else {
      await sbApi.saveCategory(this.activeGroupId, cat);
    }
    await this.refreshActiveGroup({ silent: true });
    this.toast("Enveloppe enregistrée !");
  }

  async handleDeleteCategory(cat) {
    if (this.isDemoMode) {
      demoStore.deleteCategory(this.activeGroupId, cat);
    } else {
      await sbApi.deleteCategory(this.activeGroupId, cat);
    }
    await this.refreshActiveGroup({ silent: true });
    this.toast("Catégorie supprimée.");
  }

  async handleSaveRecurring(rule) {
    if (this.isDemoMode) {
      demoStore.saveRecurringRule(this.activeGroupId, rule);
    } else {
      await sbApi.saveRecurringRule(this.activeGroupId, rule);
    }
    await this.refreshActiveGroup({ silent: true });
    this.toast("Règle récurrente enregistrée !");
  }

  async handleDeleteRecurring(rule) {
    if (this.isDemoMode) {
      demoStore.deleteRecurringRule(this.activeGroupId, rule);
    } else {
      await sbApi.deleteRecurringRule(this.activeGroupId, rule);
    }
    await this.refreshActiveGroup({ silent: true });
    this.toast("Récurrence supprimée.");
  }

  async handleGenerateAllDueRecurring() {
    if (!this.canWrite()) return;
    const { group, members, recurring } = this.data;
    const baseCur = group.base_currency || "CHF";
    let generatedCount = 0;

    try {
      for (const rule of recurring) {
        const dueDates = getDueOccurrences(rule);
        if (dueDates.length === 0) continue;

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
            notes: rule.notes ? `${rule.notes} (récurrent)` : "Généré automatiquement",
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
      this.toast(
        generatedCount > 0
          ? `${generatedCount} dépense(s) récurrente(s) générée(s) !`
          : "Aucune échéance récurrente arrivée à terme aujourd'hui."
      );
    } catch (err) {
      this.toast(formatErrorMessage(err), true);
    }
  }

  async handleAddMember(opts) {
    if (this.isDemoMode) {
      demoStore.addVirtualMember(this.activeGroupId, opts);
    } else {
      await sbApi.addVirtualMember(this.activeGroupId, opts);
    }
    await this.refreshActiveGroup({ silent: true });
    this.toast(`Membre « ${opts.displayName} » ajouté !`);
  }

  async uploadReceipt(file) {
    return sbApi.uploadReceipt(this.activeGroupId, file);
  }

  async getReceiptUrl(path) {
    return sbApi.getReceiptSignedUrl(path);
  }

  // ==========================================================================
  // NAVIGATION & RENDU DES VUES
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
    document.getElementById("desktopAddExpBtn").classList.toggle("hidden", !canWrite);
    document.getElementById("mobileFabAddBtn").classList.toggle("hidden", !canWrite);

    if (!hasGroup) {
      document.getElementById("topbarGroupName").textContent = "Aucun groupe";
      document.getElementById("topbarGroupSub").textContent = "Créez ou rejoignez un groupe";
      return;
    }

    const { group, members } = this.data;
    document.getElementById("topbarGroupName").textContent = group.name;
    document.getElementById("topbarGroupSub").textContent = `${
      members.length
    } membre${members.length > 1 ? "s" : ""} • ${group.base_currency}${
      group.description ? " • " + group.description : ""
    }`;

    this.renderOverview();
    this.renderExpenses();
    this.renderSettlements();
    this.renderBudgetsAndRecurring();
    this.renderGroupAndAudit();
  }

  renderOverview() {
    const { group, members, categories, expenses, splits, settlements } = this.data;
    const cur = group.base_currency || "CHF";
    const balances = computeMemberBalances(members, expenses, splits, settlements);
    const budgets = computeCategoryBudgets(categories, expenses);
    const transfers = computeMinimalSettlements(balances);

    const totalSpentCents = expenses.reduce(
      (s, e) => s + Math.trunc(Number(e.amount_group_cents) || 0),
      0
    );
    const totalBudgetCents = budgets.reduce((s, b) => s + b.budgetCents, 0);
    const totalGrantsCents = balances.reduce((s, b) => s + b.initialGrantCents, 0);
    const alertCount = budgets.filter((b) => b.status === "warn" || b.status === "over").length;
    const myMember = this.getMyMember();
    const myBal = balances.find((b) => b.memberId === myMember?.id);

    const kpis = [
      {
        label: "Total dépensé",
        val: formatCents(totalSpentCents, cur),
        sub: `${expenses.length} dépense${expenses.length > 1 ? "s" : ""}`,
        cls: "",
      },
      {
        label: totalBudgetCents > 0 ? "Reste sur budget prévu" : "Dépense moyenne / pers.",
        val:
          totalBudgetCents > 0
            ? formatCents(totalBudgetCents - totalSpentCents, cur, { showSign: true })
            : formatCents(Math.round(totalSpentCents / Math.max(1, members.length)), cur),
        sub:
          totalBudgetCents > 0
            ? `Prévu : ${formatCents(totalBudgetCents, cur)}`
            : `Sur ${members.length} membre(s)`,
        cls:
          totalBudgetCents > 0
            ? totalBudgetCents - totalSpentCents >= 0
              ? "pos"
              : "neg"
            : "",
      },
      {
        label: myBal ? `Mon solde (${myBal.displayName})` : "Virements à faire",
        val: myBal
          ? formatCents(myBal.netCents, cur, { showSign: true })
          : String(transfers.length),
        sub: myBal
          ? myBal.netCents > 0
            ? "On vous doit cette somme"
            : myBal.netCents < 0
            ? "Vous devez cette somme"
            : "Parfaitement à l'équilibre"
          : "Pour équilibrer le groupe",
        cls: myBal ? (myBal.netCents > 0 ? "pos" : myBal.netCents < 0 ? "neg" : "") : "",
      },
      {
        label: totalGrantsCents > 0 ? "Bourses cumulées" : "Alertes enveloppes",
        val:
          totalGrantsCents > 0
            ? formatCents(totalGrantsCents, cur)
            : alertCount > 0
            ? `${alertCount} alerte${alertCount > 1 ? "s" : ""}`
            : "Aucune",
        sub:
          totalGrantsCents > 0
            ? `Écart bourses/prévu : ${formatCents(totalGrantsCents - totalBudgetCents, cur, {
                showSign: true,
              })}`
            : alertCount > 0
            ? "Seuil atteint ou dépassé"
            : "Toutes les enveloppes OK",
        cls:
          totalGrantsCents > 0
            ? totalGrantsCents - totalBudgetCents >= 0
              ? "pos"
              : "neg"
            : alertCount > 0
            ? "warn"
            : "pos",
      },
    ];

    document.getElementById("kpiGrid").innerHTML = kpis
      .map(
        (k) => `
      <div class="kpi">
        <div class="kpi-label">${escapeHtml(k.label)}</div>
        <div class="kpi-val num ${k.cls}">${escapeHtml(k.val)}</div>
        <div class="kpi-sub">${escapeHtml(k.sub)}</div>
      </div>`
      )
      .join("");

    // Soldes des membres
    document.getElementById("memberBalancesGrid").innerHTML = balances
      .map((b) => {
        const netCls = b.netCents > 0 ? "pos" : b.netCents < 0 ? "neg" : "";
        return `
        <div class="member-card">
          <div class="member-head">
            <div class="member-ident">
              <span class="avatar-dot" style="background:${escapeHtml(b.color)}"></span>
              <span class="member-name">${escapeHtml(b.displayName)}</span>
            </div>
            <strong class="num ${netCls}">${escapeHtml(
          formatCents(b.netCents, cur, { showSign: true })
        )}</strong>
          </div>
          <div class="stat-row">
            <span>Payé directement :</span>
            <strong class="num">${escapeHtml(formatCents(b.paidExpensesCents, cur))}</strong>
          </div>
          <div class="stat-row">
            <span>Sa part réelle :</span>
            <strong class="num">${escapeHtml(formatCents(b.owedExpensesCents, cur))}</strong>
          </div>
          ${
            b.initialGrantCents > 0
              ? `<div class="stat-row">
                  <span>Reste bourse (${escapeHtml(formatCents(b.initialGrantCents, cur, { compact: true }))}) :</span>
                  <strong class="num ${b.remainingGrantCents < 0 ? "neg" : "pos"}">${escapeHtml(
                  formatCents(b.remainingGrantCents, cur)
                )}</strong>
                </div>`
              : ""
          }
        </div>`;
      })
      .join("");

    // Encart rapide remboursement
    const settleBox = document.getElementById("overviewSettleSummary");
    if (transfers.length === 0) {
      settleBox.innerHTML = `<div class="banner" style="background:var(--green-soft);border:1px solid rgba(52,211,153,0.35);color:var(--green);margin:0">
        <span><strong>Parfaitement à l'équilibre !</strong> Aucun remboursement en attente (0.00 ${escapeHtml(
          cur
        )}).</span>
      </div>`;
    } else {
      const top = transfers[0];
      settleBox.innerHTML = `<div class="transfer-card" style="background:var(--bg)">
        <div class="transfer-route">
          <span>${escapeHtml(top.fromName)}</span>
          <span style="color:var(--muted)">→</span>
          <span>${escapeHtml(top.toName)}</span>
          ${
            transfers.length > 1
              ? `<span class="badge badge-muted">+${transfers.length - 1} autre(s)</span>`
              : ""
          }
        </div>
        <div class="btn-row" style="align-items:center">
          <span class="transfer-amount num">${escapeHtml(formatCents(top.amountCents, cur))}</span>
          <button type="button" class="btn btn-sm" id="gotoSettlementsFromOverview">Voir & valider</button>
        </div>
      </div>`;
      document
        .getElementById("gotoSettlementsFromOverview")
        ?.addEventListener("click", () => this.switchTab("settlements"));
    }

    // Enveloppes catégories
    const listEl = document.getElementById("overviewBudgetsList");
    if (budgets.length === 0) {
      listEl.innerHTML = `<div class="empty-state">Aucune catégorie configurée.</div>`;
    } else {
      listEl.innerHTML = budgets
        .map((c) => {
          const barColor =
            c.status === "over"
              ? "var(--red)"
              : c.status === "warn"
              ? "var(--amber)"
              : c.color;
          const statusBadge =
            c.status === "over"
              ? `<span class="badge badge-over">Dépassé (${c.pctRaw}%)</span>`
              : c.status === "warn"
              ? `<span class="badge badge-warn">Alerte ${c.pctRaw}%</span>`
              : c.budgetCents > 0
              ? `<span class="badge badge-ok">${c.pctRaw}%</span>`
              : "";

          return `
          <div class="cat-item status-${c.status}">
            <div class="cat-top">
              <div class="cat-label-wrap">
                <span class="swatch" style="background:${escapeHtml(c.color)}"></span>
                <span>${escapeHtml(c.label)}</span>
                ${statusBadge}
              </div>
              <div class="num">
                <strong>${escapeHtml(formatCents(c.spentCents, cur))}</strong>
                ${
                  c.budgetCents > 0
                    ? `<span style="color:var(--muted)"> / ${escapeHtml(
                        formatCents(c.budgetCents, cur, { compact: true })
                      )}</span>`
                    : ""
                }
              </div>
            </div>
            ${
              c.budgetCents > 0
                ? `<div class="progress-track">
                    <div class="progress-fill" style="width:${c.pctBar}%;background:${barColor}"></div>
                  </div>`
                : ""
            }
            <div class="cat-foot">
              <span>${escapeHtml(c.hint || "")}</span>
              ${
                c.budgetCents > 0
                  ? `<span class="num ${c.remainingCents < 0 ? "neg" : ""}">${
                      c.remainingCents < 0
                        ? "Dépassement : +" + escapeHtml(formatCents(-c.remainingCents, cur))
                        : "Reste : " + escapeHtml(formatCents(c.remainingCents, cur))
                    }</span>`
                  : `<span>Sans plafond</span>`
              }
            </div>
          </div>`;
        })
        .join("");
    }
  }

  renderExpenses() {
    const { group, members, categories, expenses, splits } = this.data;
    const cur = group.base_currency || "CHF";
    const memberById = new Map(members.map((m) => [m.id, m]));
    const catById = new Map(categories.map((c) => [c.id, c]));
    const splitsByExp = new Map();
    for (const s of splits) {
      if (!splitsByExp.has(s.expense_id)) splitsByExp.set(s.expense_id, []);
      splitsByExp.get(s.expense_id).push(s);
    }

    // Barre de filtres
    const filters = [
      { id: "all", label: "Tout" },
      ...members.map((m) => ({ id: "payer:" + m.id, label: `Payé par ${m.display_name}` })),
      ...categories.map((c) => ({ id: "cat:" + c.id, label: c.short_label || c.label })),
    ];

    const filterBar = document.getElementById("expenseFilterBar");
    filterBar.innerHTML = filters
      .map(
        (f) =>
          `<button type="button" class="chip ${
            this.expenseFilter === f.id ? "active" : ""
          }" data-exp-filter="${escapeHtml(f.id)}">${escapeHtml(f.label)}</button>`
      )
      .join("");
    filterBar.querySelectorAll("[data-exp-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.expenseFilter = btn.dataset.expFilter;
        this.renderExpenses();
      });
    });

    // Filtrage + recherche + tri
    let list = [...expenses];
    if (this.expenseFilter.startsWith("payer:")) {
      const mid = this.expenseFilter.slice(6);
      list = list.filter((e) => e.payer_member_id === mid);
    } else if (this.expenseFilter.startsWith("cat:")) {
      const cid = this.expenseFilter.slice(4);
      list = list.filter((e) => e.category_id === cid);
    }

    if (this.expenseSearch) {
      const q = this.expenseSearch;
      list = list.filter((e) => {
        const cat = catById.get(e.category_id);
        const payer = memberById.get(e.payer_member_id);
        return (
          (e.title || "").toLowerCase().includes(q) ||
          (e.notes || "").toLowerCase().includes(q) ||
          (e.orig_currency || "").toLowerCase().includes(q) ||
          (cat?.label || "").toLowerCase().includes(q) ||
          (payer?.display_name || "").toLowerCase().includes(q)
        );
      });
    }

    list.sort((a, b) => {
      if (this.expenseSort === "date_asc") {
        return String(a.expense_date).localeCompare(String(b.expense_date));
      }
      if (this.expenseSort === "amount_desc") {
        return Number(b.amount_group_cents) - Number(a.amount_group_cents);
      }
      if (this.expenseSort === "amount_asc") {
        return Number(a.amount_group_cents) - Number(b.amount_group_cents);
      }
      return (
        String(b.expense_date).localeCompare(String(a.expense_date)) ||
        String(b.created_at || "").localeCompare(String(a.created_at || ""))
      );
    });

    document.getElementById("expensesCount").textContent = String(list.length);
    const listEl = document.getElementById("expensesList");

    if (list.length === 0) {
      listEl.innerHTML = `<div class="empty-state">Aucune dépense trouvée. Appuyez sur « + Dépense » pour en ajouter une.</div>`;
      return;
    }

    listEl.innerHTML = list
      .map((exp) => {
        const cat = catById.get(exp.category_id);
        const payer = memberById.get(exp.payer_member_id);
        const expSplits = splitsByExp.get(exp.id) || [];
        const isForeign = exp.orig_currency && exp.orig_currency !== cur;

        let splitLabel = SPLIT_MODE_LABELS[exp.split_mode] || exp.split_mode;
        if (exp.split_mode === "single" && expSplits[0]) {
          const target = memberById.get(expSplits[0].member_id);
          splitLabel = `Imputé à ${target?.display_name || "?"}`;
        } else if (exp.split_mode === "equal" && expSplits.length < members.length) {
          splitLabel = `Égal (${expSplits.length}/${members.length} pers.)`;
        }

        return `
        <div class="exp-card" data-open-expense="${escapeHtml(
          exp.id
        )}" style="border-left-color:${escapeHtml(cat?.color || "#93a0b8")}">
          <div class="exp-main">
            <div class="exp-title">
              <span class="exp-title-text">${escapeHtml(exp.title)}</span>
              ${exp.receipt_path ? `<span title="Justificatif attaché">📎</span>` : ""}
            </div>
            <div class="exp-meta">
              <span class="badge" style="background:${escapeHtml(
                payer?.color || "#6ea8fe"
              )}24;color:${escapeHtml(payer?.color || "#6ea8fe")}">${escapeHtml(
          payer?.display_name || "?"
        )}</span>
              <span style="color:${escapeHtml(cat?.color || "#93a0b8")};font-weight:700">${escapeHtml(
          cat?.short_label || "Autre"
        )}</span>
              <span>• ${escapeHtml(splitLabel)}</span>
              <span>• ${escapeHtml(formatDateFR(exp.expense_date))}</span>
            </div>
          </div>
          <div class="exp-right">
            <div class="exp-amount num">${escapeHtml(
              formatCents(exp.amount_group_cents, cur)
            )}</div>
            ${
              isForeign
                ? `<div class="exp-orig num">${escapeHtml(
                    formatCents(exp.amount_orig_cents, exp.orig_currency)
                  )} @ ${escapeHtml(Number(exp.fx_rate).toFixed(4))}</div>`
                : ""
            }
          </div>
        </div>`;
      })
      .join("");

    listEl.querySelectorAll("[data-open-expense]").forEach((card) => {
      card.addEventListener("click", () => {
        const exp = this.data.expenses.find((e) => e.id === card.dataset.openExpense);
        if (exp) openExpenseModal(this, exp);
      });
    });
  }

  renderSettlements() {
    const { group, members, expenses, splits, settlements } = this.data;
    const cur = group.base_currency || "CHF";
    const canWrite = this.canWrite();
    const memberById = new Map(members.map((m) => [m.id, m]));
    const balances = computeMemberBalances(members, expenses, splits, settlements);
    const transfers = computeMinimalSettlements(balances);

    document.getElementById("openManualSettlementBtn").classList.toggle("hidden", !canWrite);

    const sugEl = document.getElementById("suggestedTransfersList");
    if (transfers.length === 0) {
      sugEl.innerHTML = `<div class="empty-state pos">Tous les comptes du groupe sont parfaitement soldés !</div>`;
    } else {
      sugEl.innerHTML = transfers
        .map(
          (t, idx) => `
        <div class="transfer-card">
          <div>
            <div class="transfer-route">
              <strong>${escapeHtml(t.fromName)}</strong>
              <span style="color:var(--muted)">vire à</span>
              <strong>${escapeHtml(t.toName)}</strong>
            </div>
            <div class="card-sub">Virement simplifié #${idx + 1}</div>
          </div>
          <div class="btn-row" style="align-items:center">
            <span class="transfer-amount num">${escapeHtml(formatCents(t.amountCents, cur))}</span>
            ${
              canWrite
                ? `<button type="button" class="btn btn-success btn-sm" data-settle-idx="${idx}">Valider</button>`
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
    if (settlements.length === 0) {
      histEl.innerHTML = `<div class="empty-state">Aucun remboursement validé pour le moment.</div>`;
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
                <span style="color:var(--green)">→</span>
                <span>${escapeHtml(to)}</span>
              </div>
              <div class="card-sub">${escapeHtml(formatDateFR(st.settlement_date))}${
            st.note ? " • " + escapeHtml(st.note) : ""
          }</div>
            </div>
            <div class="btn-row" style="align-items:center">
              <strong class="num pos">${escapeHtml(formatCents(st.amount_cents, cur))}</strong>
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

  renderBudgetsAndRecurring() {
    const { group, members, categories, expenses, recurring } = this.data;
    const cur = group.base_currency || "CHF";
    const canWrite = this.canWrite();
    const memberById = new Map(members.map((m) => [m.id, m]));
    const budgets = computeCategoryBudgets(categories, expenses);

    document.getElementById("addCategoryBtn").classList.toggle("hidden", !canWrite);
    document.getElementById("addRecurringBtn").classList.toggle("hidden", !canWrite);
    document.getElementById("generateDueBtn").classList.toggle("hidden", !canWrite);

    const catEl = document.getElementById("manageBudgetsList");
    catEl.innerHTML = budgets.length
      ? budgets
          .map(
            (c) => `
          <div class="cat-item status-${c.status}">
            <div class="cat-top">
              <div class="cat-label-wrap">
                <span class="swatch" style="background:${escapeHtml(c.color)}"></span>
                <span>${escapeHtml(c.label)}</span>
              </div>
              <div class="btn-row" style="align-items:center">
                <span class="num" style="font-size:0.86rem">
                  ${escapeHtml(formatCents(c.spentCents, cur))} / ${
              c.budgetCents > 0 ? escapeHtml(formatCents(c.budgetCents, cur, { compact: true })) : "∞"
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
            <div class="cat-foot">
              <span>Alerte dès ${c.threshold}%${c.hint ? " • " + escapeHtml(c.hint) : ""}</span>
              <span class="${c.status === "over" ? "neg" : c.status === "warn" ? "warn" : ""}">
                ${c.budgetCents > 0 ? `${c.pctRaw}% consommé` : "Suivi libre"}
              </span>
            </div>
          </div>`
          )
          .join("")
      : `<div class="empty-state">Aucune catégorie. Ajoutez-en une pour suivre vos enveloppes.</div>`;

    catEl.querySelectorAll("[data-edit-cat]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const c = categories.find((x) => x.id === btn.dataset.editCat);
        if (c) openCategoryModal(this, c);
      });
    });

    // Dépenses récurrentes
    const recEl = document.getElementById("recurringList");
    const totalDue = recurring.reduce((s, r) => s + getDueOccurrences(r).length, 0);
    document.getElementById("generateDueBtn").textContent =
      totalDue > 0 ? `Générer (${totalDue} due${totalDue > 1 ? "s" : ""})` : "Vérifier échéances";

    if (recurring.length === 0) {
      recEl.innerHTML = `<div class="empty-state">Aucune dépense récurrente configurée (ex. loyer mensuel, pass Navigo, abonnements).</div>`;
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
                <span>Payé par ${escapeHtml(payer)}</span>
                <span>• Prochaine : ${escapeHtml(formatDateFR(r.next_due_date))}</span>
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

  renderGroupAndAudit() {
    const { group, members, auditLogs } = this.data;
    const isAdmin = this.isAdmin();
    const myRole = this.getMyRole();
    const cur = group.base_currency || "CHF";

    document.getElementById("groupInviteCode").textContent = group.invite_code || "--------";
    document.getElementById("myRoleBadge").textContent = ROLE_LABELS[myRole] || myRole;
    document.getElementById("rotateInviteCodeBtn").classList.toggle("hidden", !isAdmin || this.isDemoMode);
    document.getElementById("addMemberBtn").classList.toggle("hidden", !isAdmin);
    document.getElementById("importLegacyBtn").classList.toggle("hidden", !this.canWrite() || this.isDemoMode);

    document.getElementById("accountEmailLabel").textContent = this.isDemoMode
      ? "Mode démo hors-ligne actif (non connecté à Supabase Auth)"
      : `Connecté en tant que : ${this.session?.user?.email || ""} (${this.getDefaultDisplayName()})`;

    // Liste membres & rôles
    const memEl = document.getElementById("membersManageList");
    memEl.innerHTML = members
      .map((m) => {
        const isMe = !this.isDemoMode && m.user_id === this.session?.user?.id;
        return `
        <div class="transfer-card">
          <div class="member-ident">
            <span class="avatar-dot" style="background:${escapeHtml(m.color)}"></span>
            <div>
              <div class="member-name">${escapeHtml(m.display_name)} ${
          isMe ? `<span class="badge badge-accent">Vous</span>` : ""
        } ${!m.user_id ? `<span class="badge badge-muted">Invité</span>` : ""}</div>
              <div class="card-sub">Bourse initiale : ${escapeHtml(
                formatCents(m.initial_grant_cents || 0, cur)
              )}</div>
            </div>
          </div>
          <div class="btn-row" style="align-items:center">
            ${
              isAdmin
                ? `<select class="role-select" data-member-id="${escapeHtml(
                    m.id
                  )}" style="width:auto;min-height:36px;padding:6px 10px;font-size:14px">
                    <option value="admin" ${m.role === "admin" ? "selected" : ""}>Admin</option>
                    <option value="member" ${m.role === "member" ? "selected" : ""}>Membre</option>
                    <option value="viewer" ${m.role === "viewer" ? "selected" : ""}>Lecture seule</option>
                  </select>
                  <button type="button" class="btn btn-sm" data-edit-grant="${escapeHtml(
                    m.id
                  )}">Bourse</button>
                  ${
                    !isMe
                      ? `<button type="button" class="btn btn-danger btn-sm" data-del-member="${escapeHtml(
                          m.id
                        )}">Retirer</button>`
                      : ""
                  }`
                : `<span class="badge badge-muted">${escapeHtml(ROLE_LABELS[m.role] || m.role)}</span>`
            }
          </div>
        </div>`;
      })
      .join("");

    memEl.querySelectorAll(".role-select").forEach((sel) => {
      sel.addEventListener("change", async (e) => {
        const memberId = sel.dataset.memberId;
        const newRole = e.target.value;
        try {
          if (this.isDemoMode) demoStore.updateMemberRole(memberId, newRole);
          else await sbApi.updateMemberRole(memberId, newRole);
          await this.refreshActiveGroup({ silent: true });
          this.toast("Rôle mis à jour !");
        } catch (err) {
          this.toast(formatErrorMessage(err), true);
          this.renderGroupAndAudit();
        }
      });
    });

    memEl.querySelectorAll("[data-edit-grant]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const m = members.find((x) => x.id === btn.dataset.editGrant);
        if (!m) return;
        const raw = prompt(
          `Bourse / budget individuel de ${m.display_name} (${cur}) :`,
          ((m.initial_grant_cents || 0) / 100).toFixed(2)
        );
        if (raw === null) return;
        const cents = Math.max(0, parseAmountToCents(raw));
        try {
          if (this.isDemoMode) demoStore.updateMemberGrant(group.id, m.id, cents);
          else await sbApi.updateMemberGrant(group.id, m.id, cents);
          await this.refreshActiveGroup({ silent: true });
          this.toast("Bourse mise à jour !");
        } catch (err) {
          this.toast(formatErrorMessage(err), true);
        }
      });
    });

    memEl.querySelectorAll("[data-del-member]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const m = members.find((x) => x.id === btn.dataset.delMember);
        if (!m) return;
        if (
          !confirm(
            `Retirer « ${m.display_name} » du groupe ? (Impossible s'il est encore lié à des dépenses.)`
          )
        ) {
          return;
        }
        try {
          if (this.isDemoMode) demoStore.removeMember(group.id, m);
          else await sbApi.removeMember(group.id, m);
          await this.refreshActiveGroup({ silent: true });
          this.toast("Membre retiré.");
        } catch (err) {
          this.toast(formatErrorMessage(err), true);
        }
      });
    });

    // Journal d'audit
    const auditEl = document.getElementById("auditLogList");
    if (!auditLogs.length) {
      auditEl.innerHTML = `<div class="empty-state">Aucune entrée dans le journal d'activité.</div>`;
    } else {
      auditEl.innerHTML = auditLogs
        .slice(0, 40)
        .map(
          (log) => `
        <div class="audit-item">
          <div class="audit-top">
            <span>${escapeHtml(log.summary || `${log.action} ${log.entity_type}`)}</span>
            <span class="badge badge-muted">${escapeHtml(log.action)}</span>
          </div>
          <div class="audit-meta">
            Par ${escapeHtml(log.actor_name || "Membre")} • ${escapeHtml(
            formatDateTimeFR(log.created_at)
          )}
          </div>
        </div>`
        )
        .join("");
    }
  }
}

const app = new SplitPulseApp();
window.__splitPulseApp = app;
app.init();
