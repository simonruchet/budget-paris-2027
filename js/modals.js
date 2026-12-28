import {
  CURRENCIES,
  MEMBER_COLORS,
  SPLIT_MODE_LABELS,
  FREQUENCY_LABELS,
  getSuggestedFxRate,
} from "./config.js";
import {
  parseAmountToCents,
  convertToGroupCents,
  formatCents,
  getLocalISODate,
  computeSplits,
} from "./finance.js";
import {
  escapeHtml,
  compressReceiptFile,
  formatErrorMessage,
} from "./utils.js";

const modalRoot = () => document.getElementById("modalRoot");
const modalTitle = () => document.getElementById("modalTitle");
const modalBody = () => document.getElementById("modalBody");

export function closeModal() {
  modalRoot().classList.add("hidden");
  modalBody().innerHTML = "";
}

export function openModal(title, htmlContent) {
  modalTitle().textContent = title;
  modalBody().innerHTML = htmlContent;
  modalRoot().classList.remove("hidden");
}

// ============================================================================
// MODALE : CRÉER / ÉDITER UNE DÉPENSE (Splits avancés, Multi-devises, Justificatif)
// ============================================================================

export function openExpenseModal(app, existingExpense = null) {
  const { group, members, categories, splits } = app.data;
  const canWrite = app.canWrite();
  const isEdit = Boolean(existingExpense);
  const baseCur = group.base_currency || "CHF";

  const existingSplits = isEdit
    ? splits.filter((s) => s.expense_id === existingExpense.id)
    : [];
  const existingSplitMap = new Map(existingSplits.map((s) => [s.member_id, s]));

  let currentMode = existingExpense?.split_mode || "equal";
  const myMember = app.getMyMember();
  const defaultPayerId =
    existingExpense?.payer_member_id || myMember?.id || members[0]?.id || "";
  const defaultOrigCur = existingExpense?.orig_currency || baseCur;
  const defaultFxRate = existingExpense?.fx_rate ?? getSuggestedFxRate(defaultOrigCur, baseCur);
  const defaultAmountStr = isEdit
    ? (existingExpense.amount_orig_cents / 100).toFixed(2)
    : "";
  const defaultDate = existingExpense?.expense_date || getLocalISODate();

  // État local des participants dans le formulaire
  const participantState = members.map((m) => {
    const sp = existingSplitMap.get(m.id);
    if (isEdit) {
      return {
        memberId: m.id,
        name: m.display_name,
        color: m.color,
        included: Boolean(sp),
        value:
          currentMode === "exact"
            ? sp
              ? (sp.share_cents / 100).toFixed(2)
              : "0.00"
            : currentMode === "percentage"
            ? sp
              ? String(Number(sp.split_value))
              : "0"
            : currentMode === "weights"
            ? sp
              ? String(Number(sp.split_value))
              : "1"
            : "1",
      };
    }
    return {
      memberId: m.id,
      name: m.display_name,
      color: m.color,
      included: true,
      value:
        currentMode === "percentage"
          ? (100 / Math.max(1, members.length)).toFixed(2)
          : "1",
    };
  });

  let singleTargetId =
    currentMode === "single"
      ? existingSplits[0]?.member_id || members.find((m) => m.id !== defaultPayerId)?.id || members[0]?.id
      : members.find((m) => m.id !== defaultPayerId)?.id || members[0]?.id;

  let clearReceiptFlag = false;
  let pendingReceiptFile = null;

  const catOptions = [
    `<option value="">Sans catégorie</option>`,
    ...categories.map(
      (c) =>
        `<option value="${escapeHtml(c.id)}" ${
          existingExpense?.category_id === c.id ? "selected" : ""
        }>${escapeHtml(c.label)}</option>`
    ),
  ].join("");

  const curOptions = CURRENCIES.map(
    (c) =>
      `<option value="${c.code}" ${c.code === defaultOrigCur ? "selected" : ""}>${c.code}</option>`
  ).join("");

  const payerOptions = members
    .map(
      (m) =>
        `<option value="${escapeHtml(m.id)}" ${
          m.id === defaultPayerId ? "selected" : ""
        }>${escapeHtml(m.display_name)}</option>`
    )
    .join("");

  const modePills = Object.entries(SPLIT_MODE_LABELS)
    .map(
      ([key, label]) =>
        `<button type="button" class="split-pill ${
          key === currentMode ? "active" : ""
        }" data-split-mode="${key}">${escapeHtml(label)}</button>`
    )
    .join("");

  const html = `
    <form id="expenseModalForm" class="form-grid">
      ${
        isEdit
          ? `<div class="field full" style="flex-direction:row;justify-content:space-between;align-items:center">
              <span class="badge badge-muted">Version serveur v${existingExpense.version || 1}</span>
              ${
                existingExpense.recurring_id
                  ? `<span class="badge badge-accent">Issue d'une récurrence</span>`
                  : ""
              }
            </div>`
          : ""
      }

      <div class="field full">
        <label for="mExpTitle">Titre de la dépense</label>
        <input type="text" id="mExpTitle" value="${escapeHtml(
          existingExpense?.title || ""
        )}" placeholder="Ex: Courses Lidl, Concert, Navigo, Dîner…" required ${
    !canWrite ? "disabled" : ""
  } />
      </div>

      <div class="field">
        <label for="mExpCategory">Catégorie</label>
        <select id="mExpCategory" ${!canWrite ? "disabled" : ""}>${catOptions}</select>
      </div>

      <div class="field">
        <label for="mExpDate">Date</label>
        <input type="date" id="mExpDate" value="${escapeHtml(defaultDate)}" required ${
    !canWrite ? "disabled" : ""
  } />
      </div>

      <div class="field">
        <label for="mExpAmount">Montant payé</label>
        <div class="amount-row">
          <input type="text" inputmode="decimal" id="mExpAmount" value="${escapeHtml(
            defaultAmountStr
          )}" placeholder="0.00" required ${!canWrite ? "disabled" : ""} />
          <select id="mExpCurrency" ${!canWrite ? "disabled" : ""}>${curOptions}</select>
        </div>
      </div>

      <div class="field">
        <label for="mExpPayer">Payé par</label>
        <select id="mExpPayer" ${!canWrite ? "disabled" : ""}>${payerOptions}</select>
      </div>

      <div class="field full ${defaultOrigCur === baseCur ? "hidden" : ""}" id="mFxWrap">
        <label for="mExpFxRate">Taux figé à la transaction (1 <span id="mFxFromLabel">${escapeHtml(
          defaultOrigCur
        )}</span> = ? ${escapeHtml(baseCur)})</label>
        <div class="amount-row">
          <input type="text" inputmode="decimal" id="mExpFxRate" value="${escapeHtml(
            String(defaultFxRate)
          )}" ${!canWrite ? "disabled" : ""} />
          <div class="badge badge-accent num" id="mConvertedPreview" style="justify-content:center">0.00 ${escapeHtml(
            baseCur
          )}</div>
        </div>
      </div>

      <div class="field full">
        <label>Mode de répartition</label>
        <div class="split-mode-pills" id="mSplitModePills">${modePills}</div>
        <div id="mSplitEditorContainer"></div>
        <div class="split-summary-box" id="mSplitSummary"></div>
      </div>

      <div class="field full">
        <label for="mExpNotes">Notes (optionnel)</label>
        <textarea id="mExpNotes" placeholder="Détails, lieu, référence…" ${
          !canWrite ? "disabled" : ""
        }>${escapeHtml(existingExpense?.notes || "")}</textarea>
      </div>

      <div class="field full">
        <label>Justificatif (photo ou PDF, max 5 Mo)</label>
        <div id="mReceiptArea" class="btn-row" style="align-items:center">
          ${
            existingExpense?.receipt_path
              ? `<button type="button" class="btn btn-sm" id="mViewReceiptBtn">Voir le justificatif</button>
                 ${
                   canWrite
                     ? `<button type="button" class="btn btn-danger btn-sm" id="mRemoveReceiptBtn">Retirer</button>`
                     : ""
                 }`
              : `<span class="card-sub">Aucun justificatif attaché</span>`
          }
        </div>
        ${
          canWrite && !app.isDemoMode
            ? `<input type="file" id="mExpReceiptFile" accept="image/*,application/pdf" style="margin-top:6px" />`
            : app.isDemoMode
            ? `<span class="card-sub">L'upload Supabase Storage est actif une fois connecté à Supabase.</span>`
            : ""
        }
      </div>

      ${
        canWrite
          ? `<div class="field full btn-row" style="margin-top:6px">
              <button type="submit" class="btn btn-primary" style="flex:1" id="mSaveExpBtn">
                ${isEdit ? "Enregistrer les modifications" : "Ajouter la dépense"}
              </button>
              ${
                isEdit
                  ? `<button type="button" class="btn btn-danger" id="mDeleteExpBtn">Supprimer</button>`
                  : ""
              }
            </div>`
          : `<div class="field full"><span class="card-sub">Mode lecture seule : aucune modification autorisée.</span></div>`
      }
    </form>
  `;

  openModal(isEdit ? "Détail / Modifier la dépense" : "Nouvelle dépense", html);

  const form = document.getElementById("expenseModalForm");
  const amountInput = document.getElementById("mExpAmount");
  const curSelect = document.getElementById("mExpCurrency");
  const fxWrap = document.getElementById("mFxWrap");
  const fxInput = document.getElementById("mExpFxRate");
  const fxFromLabel = document.getElementById("mFxFromLabel");
  const convPreview = document.getElementById("mConvertedPreview");
  const payerSelect = document.getElementById("mExpPayer");
  const splitContainer = document.getElementById("mSplitEditorContainer");
  const splitSummary = document.getElementById("mSplitSummary");

  function getGroupTotalCents() {
    const origCents = parseAmountToCents(amountInput.value);
    const origCur = curSelect.value;
    const fx = origCur === baseCur ? 1 : Number(String(fxInput.value).replace(",", ".")) || 1;
    return convertToGroupCents(origCents, fx, origCur, baseCur);
  }

  function buildSplitResult() {
    const totalCents = getGroupTotalCents();
    return computeSplits({
      totalCents,
      mode: currentMode,
      participants: participantState,
      payerMemberId: payerSelect.value,
      singleTargetMemberId: singleTargetId,
    });
  }

  function updateConversionUI() {
    const origCur = curSelect.value;
    if (origCur === baseCur) {
      fxWrap.classList.add("hidden");
    } else {
      fxWrap.classList.remove("hidden");
      fxFromLabel.textContent = origCur;
      convPreview.textContent = formatCents(getGroupTotalCents(), baseCur);
    }
  }

  function renderSplitEditor() {
    if (currentMode === "single") {
      const opts = members
        .map(
          (m) =>
            `<option value="${escapeHtml(m.id)}" ${
              m.id === singleTargetId ? "selected" : ""
            }>${escapeHtml(m.display_name)}</option>`
        )
        .join("");
      splitContainer.innerHTML = `
        <div class="field" style="margin-top:8px">
          <label for="mSingleTarget">100 % de la dépense imputé à :</label>
          <select id="mSingleTarget" ${!canWrite ? "disabled" : ""}>${opts}</select>
        </div>
      `;
      document.getElementById("mSingleTarget")?.addEventListener("change", (e) => {
        singleTargetId = e.target.value;
        refreshSplitPreview();
      });
      refreshSplitPreview();
      return;
    }

    const showInput = currentMode !== "equal";
    const unitHint =
      currentMode === "percentage" ? "%" : currentMode === "weights" ? "part" : baseCur;

    splitContainer.innerHTML = `
      <div class="split-rows">
        ${participantState
          .map(
            (p, idx) => `
          <div class="split-participant ${!p.included ? "excluded" : ""}" data-pidx="${idx}">
            <input type="checkbox" class="split-inc-cb" data-pidx="${idx}" ${
              p.included ? "checked" : ""
            } ${!canWrite ? "disabled" : ""} />
            <div class="member-ident">
              <span class="avatar-dot" style="background:${escapeHtml(p.color)}"></span>
              <span class="member-name">${escapeHtml(p.name)}</span>
            </div>
            ${
              showInput
                ? `<div style="display:flex;align-items:center;gap:4px">
                    <input type="text" inputmode="decimal" class="split-val-input" data-pidx="${idx}" value="${escapeHtml(
                      p.value
                    )}" ${!p.included || !canWrite ? "disabled" : ""} />
                    <span class="card-sub">${escapeHtml(unitHint)}</span>
                  </div>`
                : `<span></span>`
            }
            <div class="split-share-preview num" id="mSharePrev-${idx}">—</div>
          </div>
        `
          )
          .join("")}
      </div>
    `;

    splitContainer.querySelectorAll(".split-inc-cb").forEach((cb) => {
      cb.addEventListener("change", (e) => {
        const idx = Number(e.target.dataset.pidx);
        participantState[idx].included = e.target.checked;
        if (currentMode === "percentage") {
          rebalancePercentages();
        }
        renderSplitEditor();
      });
    });

    splitContainer.querySelectorAll(".split-val-input").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        const idx = Number(e.target.dataset.pidx);
        participantState[idx].value = e.target.value;
        refreshSplitPreview();
      });
    });

    refreshSplitPreview();
  }

  function rebalancePercentages() {
    const active = participantState.filter((p) => p.included);
    if (active.length === 0) return;
    const baseBp = Math.floor(10000 / active.length);
    const remBp = 10000 - baseBp * active.length;
    active.forEach((p, idx) => {
      p.value = ((baseBp + (idx < remBp ? 1 : 0)) / 100).toFixed(2);
    });
    participantState.filter((p) => !p.included).forEach((p) => (p.value = "0"));
  }

  function rebalanceExact() {
    const total = getGroupTotalCents();
    const active = participantState.filter((p) => p.included);
    if (active.length === 0 || total <= 0) return;
    const eq = computeSplits({
      totalCents: total,
      mode: "equal",
      participants: active,
      payerMemberId: payerSelect.value,
    });
    const map = new Map(eq.splits.map((s) => [s.member_id, s.share_cents]));
    participantState.forEach((p) => {
      p.value = ((map.get(p.memberId) || 0) / 100).toFixed(2);
    });
  }

  function refreshSplitPreview() {
    updateConversionUI();
    const res = buildSplitResult();
    const shareByMember = new Map(res.splits.map((s) => [s.member_id, s.share_cents]));

    participantState.forEach((p, idx) => {
      const el = document.getElementById(`mSharePrev-${idx}`);
      if (el) {
        const cents = shareByMember.get(p.memberId) || 0;
        el.textContent = p.included ? formatCents(cents, baseCur) : "Exclu";
      }
    });

    if (res.valid) {
      splitSummary.className = "split-summary-box valid";
      splitSummary.textContent = `✓ Total exact : ${formatCents(
        getGroupTotalCents(),
        baseCur
      )} — ${res.residualRule}`;
    } else {
      splitSummary.className = "split-summary-box invalid";
      splitSummary.textContent = res.error || "Répartition incomplète";
    }
  }

  // Événements changement de mode de split
  document.querySelectorAll("#mSplitModePills .split-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!canWrite) return;
      currentMode = btn.dataset.splitMode;
      document
        .querySelectorAll("#mSplitModePills .split-pill")
        .forEach((b) => b.classList.toggle("active", b === btn));

      if (currentMode === "percentage") rebalancePercentages();
      if (currentMode === "exact") rebalanceExact();
      if (currentMode === "weights") {
        participantState.forEach((p) => {
          if (!p.value || Number(p.value) <= 0) p.value = "1";
        });
      }
      renderSplitEditor();
    });
  });

  curSelect.addEventListener("change", () => {
    fxInput.value = String(getSuggestedFxRate(curSelect.value, baseCur));
    refreshSplitPreview();
  });

  amountInput.addEventListener("input", refreshSplitPreview);
  fxInput.addEventListener("input", refreshSplitPreview);
  payerSelect.addEventListener("change", refreshSplitPreview);

  // Justificatif
  document.getElementById("mExpReceiptFile")?.addEventListener("change", (e) => {
    pendingReceiptFile = e.target.files?.[0] || null;
    if (pendingReceiptFile) {
      clearReceiptFlag = false;
    }
  });

  document.getElementById("mViewReceiptBtn")?.addEventListener("click", async () => {
    try {
      const url = await app.getReceiptUrl(existingExpense.receipt_path);
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      app.toast(formatErrorMessage(err), true);
    }
  });

  document.getElementById("mRemoveReceiptBtn")?.addEventListener("click", () => {
    clearReceiptFlag = true;
    pendingReceiptFile = null;
    document.getElementById("mReceiptArea").innerHTML =
      `<span class="card-sub">Justificatif sera supprimé à l'enregistrement.</span>`;
  });

  document.getElementById("mDeleteExpBtn")?.addEventListener("click", async () => {
    if (
      !confirm(
        `Supprimer définitivement la dépense « ${existingExpense.title} » ? Cette action sera tracée dans le journal.`
      )
    ) {
      return;
    }
    const btn = document.getElementById("mDeleteExpBtn");
    btn.disabled = true;
    try {
      await app.handleDeleteExpense(existingExpense);
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!canWrite) return;

    const title = document.getElementById("mExpTitle").value.trim();
    const origCents = parseAmountToCents(amountInput.value);
    const origCurrency = curSelect.value;
    const fxRate =
      origCurrency === baseCur
        ? 1
        : Number(String(fxInput.value).replace(",", "."));
    if (!title || origCents <= 0 || !Number.isFinite(fxRate) || fxRate <= 0) {
      app.toast("Vérifiez le titre, le montant et le taux de change.", true);
      return;
    }

    const groupCents = convertToGroupCents(origCents, fxRate, origCurrency, baseCur);
    const splitRes = buildSplitResult();
    if (!splitRes.valid) {
      app.toast(splitRes.error, true);
      return;
    }

    const saveBtn = document.getElementById("mSaveExpBtn");
    saveBtn.disabled = true;
    saveBtn.textContent = "Enregistrement…";

    try {
      let receiptPath = null;
      if (pendingReceiptFile && !app.isDemoMode) {
        saveBtn.textContent = "Envoi du justificatif…";
        const prepared = await compressReceiptFile(pendingReceiptFile);
        receiptPath = await app.uploadReceipt(prepared);
      }

      await app.handleSaveExpense({
        groupId: group.id,
        expenseId: existingExpense?.id || null,
        expectedVersion: existingExpense?.version ?? null,
        title,
        categoryId: document.getElementById("mExpCategory").value || null,
        payerMemberId: payerSelect.value,
        expenseDate: document.getElementById("mExpDate").value,
        amountOrigCents: origCents,
        origCurrency,
        fxRate,
        amountGroupCents: groupCents,
        splitMode: currentMode,
        notes: document.getElementById("mExpNotes").value.trim(),
        receiptPath,
        clearReceipt: clearReceiptFlag,
        splits: splitRes.splits,
      });

      closeModal();
    } catch (err) {
      saveBtn.disabled = false;
      saveBtn.textContent = isEdit
        ? "Enregistrer les modifications"
        : "Ajouter la dépense";
      app.toast(formatErrorMessage(err), true);
      if (String(err?.message || "").includes("CONFLICT_VERSION")) {
        await app.refreshActiveGroup();
        closeModal();
      }
    }
  });

  renderSplitEditor();
}

// ============================================================================
// MODALE : CHANGER / CRÉER / REJOINDRE UN GROUPE
// ============================================================================

export function openGroupSwitcherModal(app, initialTab = "list") {
  const groups = app.groups || [];
  const activeId = app.activeGroupId;

  const groupRows = groups.length
    ? groups
        .map(
          (g) => `
        <button type="button" class="exp-card" data-select-group="${escapeHtml(
          g.id
        )}" style="width:100%;text-align:left;border-left-color:${
            g.id === activeId ? "var(--accent)" : "var(--border)"
          }">
          <div class="exp-main">
            <div class="exp-title">${escapeHtml(g.name)} ${
            g.id === activeId ? `<span class="badge badge-accent">Actif</span>` : ""
          }</div>
            <div class="exp-meta">
              <span>Devise : ${escapeHtml(g.base_currency)}</span>
              <span>• Code : ${escapeHtml(g.invite_code)}</span>
            </div>
          </div>
          <span>→</span>
        </button>`
        )
        .join("")
    : `<div class="empty-state">Aucun groupe pour le moment. Créez-en un ou entrez un code d'invitation.</div>`;

  const curOpts = CURRENCIES.map(
    (c) => `<option value="${c.code}">${c.label}</option>`
  ).join("");

  const html = `
    <div class="auth-tabs" style="margin-bottom:14px">
      <button type="button" class="auth-tab ${initialTab === "list" ? "active" : ""}" data-gs-tab="list">Mes groupes</button>
      <button type="button" class="auth-tab ${initialTab === "create" ? "active" : ""}" data-gs-tab="create">Créer</button>
      <button type="button" class="auth-tab ${initialTab === "join" ? "active" : ""}" data-gs-tab="join">Rejoindre</button>
    </div>

    <div id="gsTabList" class="${initialTab === "list" ? "" : "hidden"}">
      <div class="exp-list">${groupRows}</div>
    </div>

    <form id="gsCreateForm" class="form-grid ${initialTab === "create" ? "" : "hidden"}">
      <div class="field full">
        <label for="gsName">Nom du groupe</label>
        <input type="text" id="gsName" placeholder="Ex: Paris 2027 • Simon & Jade, Ski entre amis…" required />
      </div>
      <div class="field full">
        <label for="gsDesc">Description / dates (optionnel)</label>
        <input type="text" id="gsDesc" placeholder="Ex: 29 déc. 2026 – 10 avr. 2027 • 43 Rue de Chabrol" />
      </div>
      <div class="field">
        <label for="gsCurrency">Devise principale</label>
        <select id="gsCurrency">${curOpts}</select>
      </div>
      <div class="field">
        <label for="gsPreset">Modèle de départ</label>
        <select id="gsPreset">
          <option value="standard">Budget collaboratif standard</option>
          <option value="paris2027">Paris 2027 • Simon & Jade (bourses & enveloppes)</option>
        </select>
      </div>
      <div class="field full">
        <label for="gsCreatorName">Votre prénom affiché dans ce groupe</label>
        <input type="text" id="gsCreatorName" value="${escapeHtml(
          app.getDefaultDisplayName()
        )}" required />
      </div>
      <div class="field full">
        <button type="submit" class="btn btn-primary btn-block" id="gsCreateSubmitBtn">Créer le groupe</button>
      </div>
    </form>

    <form id="gsJoinForm" class="form-grid ${initialTab === "join" ? "" : "hidden"}">
      <div class="field full">
        <label for="gsInviteCode">Code d'invitation (8 caractères)</label>
        <input type="text" id="gsInviteCode" placeholder="Ex: A1B2C3D4" style="text-transform:uppercase;letter-spacing:0.12em" required />
      </div>
      <div class="field full">
        <label for="gsJoinName">Votre prénom affiché</label>
        <input type="text" id="gsJoinName" value="${escapeHtml(
          app.getDefaultDisplayName()
        )}" required />
      </div>
      <div class="field full">
        <button type="submit" class="btn btn-primary btn-block" id="gsJoinSubmitBtn">Rejoindre le groupe</button>
      </div>
    </form>
  `;

  openModal("Groupes partagés", html);

  const tabs = {
    list: document.getElementById("gsTabList"),
    create: document.getElementById("gsCreateForm"),
    join: document.getElementById("gsJoinForm"),
  };

  document.querySelectorAll("[data-gs-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.gsTab;
      document
        .querySelectorAll("[data-gs-tab]")
        .forEach((b) => b.classList.toggle("active", b === btn));
      Object.entries(tabs).forEach(([k, el]) =>
        el.classList.toggle("hidden", k !== target)
      );
    });
  });

  document.getElementById("gsPreset")?.addEventListener("change", (e) => {
    if (e.target.value === "paris2027") {
      const nameEl = document.getElementById("gsName");
      const descEl = document.getElementById("gsDesc");
      if (!nameEl.value) nameEl.value = "Paris 2027 • Simon & Jade";
      if (!descEl.value) descEl.value = "29 déc. 2026 – 10 avr. 2027 • 43 Rue de Chabrol";
      document.getElementById("gsCurrency").value = "CHF";
    }
  });

  document.querySelectorAll("[data-select-group]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      closeModal();
      await app.selectGroup(btn.dataset.selectGroup);
    });
  });

  document.getElementById("gsCreateForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("gsCreateSubmitBtn");
    btn.disabled = true;
    try {
      await app.handleCreateGroup({
        name: document.getElementById("gsName").value.trim(),
        description: document.getElementById("gsDesc").value.trim(),
        baseCurrency: document.getElementById("gsCurrency").value,
        preset: document.getElementById("gsPreset").value,
        creatorName: document.getElementById("gsCreatorName").value.trim(),
      });
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });

  document.getElementById("gsJoinForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (app.isDemoMode) {
      app.toast("Connectez-vous à Supabase pour rejoindre un groupe par code.", true);
      return;
    }
    const btn = document.getElementById("gsJoinSubmitBtn");
    btn.disabled = true;
    try {
      await app.handleJoinGroup(
        document.getElementById("gsInviteCode").value.trim(),
        document.getElementById("gsJoinName").value.trim()
      );
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}

// ============================================================================
// MODALE : VALIDER UN REMBOURSEMENT
// ============================================================================

export function openSettlementModal(app, preset = null) {
  const { group, members } = app.data;
  const fromId = preset?.fromMemberId || members[0]?.id || "";
  const toId =
    preset?.toMemberId || members.find((m) => m.id !== fromId)?.id || members[0]?.id || "";
  const amtStr = preset?.amountCents ? (preset.amountCents / 100).toFixed(2) : "";

  const memberOpts = (selected) =>
    members
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}" ${
            m.id === selected ? "selected" : ""
          }>${escapeHtml(m.display_name)}</option>`
      )
      .join("");

  const html = `
    <form id="settlementModalForm" class="form-grid">
      <div class="field">
        <label for="stFrom">Payé par (débiteur)</label>
        <select id="stFrom">${memberOpts(fromId)}</select>
      </div>
      <div class="field">
        <label for="stTo">Reçu par (créancier)</label>
        <select id="stTo">${memberOpts(toId)}</select>
      </div>
      <div class="field">
        <label for="stAmount">Montant (${escapeHtml(group.base_currency)})</label>
        <input type="text" inputmode="decimal" id="stAmount" value="${escapeHtml(
          amtStr
        )}" placeholder="0.00" required />
      </div>
      <div class="field">
        <label for="stDate">Date du virement</label>
        <input type="date" id="stDate" value="${escapeHtml(getLocalISODate())}" required />
      </div>
      <div class="field full">
        <label for="stNote">Note (ex: TWINT, Revolut, virement IBAN)</label>
        <input type="text" id="stNote" placeholder="Ex: Virement TWINT" />
      </div>
      <div class="field full">
        <button type="submit" class="btn btn-primary btn-block" id="stSubmitBtn">
          Valider le remboursement
        </button>
      </div>
    </form>
  `;

  openModal("Enregistrer un remboursement", html);

  document.getElementById("settlementModalForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fromMemberId = document.getElementById("stFrom").value;
    const toMemberId = document.getElementById("stTo").value;
    const amountCents = parseAmountToCents(document.getElementById("stAmount").value);
    if (fromMemberId === toMemberId) {
      app.toast("Le payeur et le bénéficiaire doivent être différents.", true);
      return;
    }
    if (amountCents <= 0) {
      app.toast("Le montant doit être positif.", true);
      return;
    }
    const btn = document.getElementById("stSubmitBtn");
    btn.disabled = true;
    try {
      await app.handleCreateSettlement({
        groupId: group.id,
        fromMemberId,
        toMemberId,
        amountCents,
        settlementDate: document.getElementById("stDate").value,
        note: document.getElementById("stNote").value.trim(),
      });
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}

// ============================================================================
// MODALE : CATÉGORIE / ENVELOPPE BUDGÉTAIRE
// ============================================================================

export function openCategoryModal(app, category = null) {
  const { group } = app.data;
  const isEdit = Boolean(category);

  const colorSwatches = MEMBER_COLORS.map(
    (hex) =>
      `<option value="${hex}" ${
        (category?.color || "#6ea8fe") === hex ? "selected" : ""
      }>${hex}</option>`
  ).join("");

  const html = `
    <form id="categoryModalForm" class="form-grid">
      <div class="field full">
        <label for="catLabel">Nom de la catégorie</label>
        <input type="text" id="catLabel" value="${escapeHtml(
          category?.label || ""
        )}" placeholder="Ex: Restaurants & cafés" required />
      </div>
      <div class="field">
        <label for="catShort">Nom court (filtres)</label>
        <input type="text" id="catShort" value="${escapeHtml(
          category?.short_label || ""
        )}" placeholder="Ex: Restos" maxlength="24" required />
      </div>
      <div class="field">
        <label for="catColor">Couleur</label>
        <input type="color" id="catColor" value="${escapeHtml(
          category?.color || "#6ea8fe"
        )}" style="height:44px;padding:4px" />
      </div>
      <div class="field">
        <label for="catBudget">Enveloppe plafond (${escapeHtml(
          group.base_currency
        )}, 0 = illimité)</label>
        <input type="text" inputmode="decimal" id="catBudget" value="${escapeHtml(
          category ? (category.budget_cents / 100).toFixed(2) : "0.00"
        )}" />
      </div>
      <div class="field">
        <label for="catThreshold">Seuil d'alerte (%)</label>
        <input type="number" id="catThreshold" min="10" max="100" value="${
          category?.alert_threshold_pct ?? 80
        }" />
      </div>
      <div class="field full">
        <label for="catHint">Repère / mémo (optionnel)</label>
        <input type="text" id="catHint" value="${escapeHtml(
          category?.hint || ""
        )}" placeholder="Ex: ~66 CHF / pers. / semaine" />
      </div>
      <div class="field full btn-row">
        <button type="submit" class="btn btn-primary" style="flex:1" id="catSaveBtn">
          ${isEdit ? "Mettre à jour" : "Ajouter la catégorie"}
        </button>
        ${
          isEdit
            ? `<button type="button" class="btn btn-danger" id="catDelBtn">Supprimer</button>`
            : ""
        }
      </div>
    </form>
  `;

  openModal(isEdit ? "Modifier l'enveloppe" : "Nouvelle enveloppe", html);

  document.getElementById("catDelBtn")?.addEventListener("click", async () => {
    if (
      !confirm(
        `Supprimer la catégorie « ${category.label} » ? Les dépenses existantes seront conservées sans catégorie.`
      )
    ) {
      return;
    }
    try {
      await app.handleDeleteCategory(category);
      closeModal();
    } catch (err) {
      app.toast(formatErrorMessage(err), true);
    }
  });

  document.getElementById("categoryModalForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("catSaveBtn");
    btn.disabled = true;
    try {
      await app.handleSaveCategory({
        id: category?.id || null,
        label: document.getElementById("catLabel").value.trim(),
        short_label: document.getElementById("catShort").value.trim(),
        color: document.getElementById("catColor").value,
        budget_cents: Math.max(0, parseAmountToCents(document.getElementById("catBudget").value)),
        alert_threshold_pct: Math.min(
          100,
          Math.max(10, Number(document.getElementById("catThreshold").value) || 80)
        ),
        hint: document.getElementById("catHint").value.trim(),
      });
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}

// ============================================================================
// MODALE : DÉPENSE RÉCURRENTE
// ============================================================================

export function openRecurringModal(app, rule = null) {
  const { group, members, categories } = app.data;
  const isEdit = Boolean(rule);
  const baseCur = group.base_currency || "CHF";
  const curVal = rule?.orig_currency || baseCur;
  const fxVal = rule?.fx_rate ?? getSuggestedFxRate(curVal, baseCur);

  const catOpts = [
    `<option value="">Sans catégorie</option>`,
    ...categories.map(
      (c) =>
        `<option value="${escapeHtml(c.id)}" ${
          rule?.category_id === c.id ? "selected" : ""
        }>${escapeHtml(c.label)}</option>`
    ),
  ].join("");

  const payerOpts = members
    .map(
      (m) =>
        `<option value="${escapeHtml(m.id)}" ${
          (rule?.payer_member_id || members[0]?.id) === m.id ? "selected" : ""
        }>${escapeHtml(m.display_name)}</option>`
    )
    .join("");

  const curOpts = CURRENCIES.map(
    (c) => `<option value="${c.code}" ${c.code === curVal ? "selected" : ""}>${c.code}</option>`
  ).join("");

  const freqOpts = Object.entries(FREQUENCY_LABELS)
    .map(
      ([k, v]) =>
        `<option value="${k}" ${(rule?.frequency || "monthly") === k ? "selected" : ""}>${v}</option>`
    )
    .join("");

  const includedSet = new Set(
    rule?.split_config?.length
      ? rule.split_config.filter((x) => x.included !== false).map((x) => x.memberId)
      : members.map((m) => m.id)
  );

  const html = `
    <form id="recModalForm" class="form-grid">
      <div class="field full">
        <label for="recTitle">Titre de la dépense récurrente</label>
        <input type="text" id="recTitle" value="${escapeHtml(
          rule?.title || ""
        )}" placeholder="Ex: Loyer, Pass Navigo, Abonnement fibre…" required />
      </div>
      <div class="field">
        <label for="recCat">Catégorie</label>
        <select id="recCat">${catOpts}</select>
      </div>
      <div class="field">
        <label for="recPayer">Payé par</label>
        <select id="recPayer">${payerOpts}</select>
      </div>
      <div class="field">
        <label for="recAmount">Montant</label>
        <div class="amount-row">
          <input type="text" inputmode="decimal" id="recAmount" value="${escapeHtml(
            rule ? (rule.amount_orig_cents / 100).toFixed(2) : ""
          )}" placeholder="0.00" required />
          <select id="recCurrency">${curOpts}</select>
        </div>
      </div>
      <div class="field">
        <label for="recFx">Taux vers ${escapeHtml(baseCur)}</label>
        <input type="text" inputmode="decimal" id="recFx" value="${escapeHtml(
          String(fxVal)
        )}" />
      </div>
      <div class="field">
        <label for="recFreq">Fréquence</label>
        <select id="recFreq">${freqOpts}</select>
      </div>
      <div class="field">
        <label for="recNextDate">Prochaine échéance</label>
        <input type="date" id="recNextDate" value="${escapeHtml(
          rule?.next_due_date || getLocalISODate()
        )}" required />
      </div>
      <div class="field full">
        <label for="recEndDate">Date de fin (optionnel)</label>
        <input type="date" id="recEndDate" value="${escapeHtml(rule?.end_date || "")}" />
      </div>
      <div class="field full">
        <label>Participants inclus (parts égales)</label>
        <div class="btn-row">
          ${members
            .map(
              (m) => `
            <label class="chip" style="display:inline-flex;align-items:center;gap:6px">
              <input type="checkbox" class="rec-member-cb" value="${escapeHtml(m.id)}" ${
                includedSet.has(m.id) ? "checked" : ""
              } style="width:16px;height:16px;min-height:16px" />
              <span>${escapeHtml(m.display_name)}</span>
            </label>`
            )
            .join("")}
        </div>
      </div>
      <div class="field full">
        <label for="recNotes">Notes</label>
        <input type="text" id="recNotes" value="${escapeHtml(rule?.notes || "")}" />
      </div>
      <div class="field full btn-row">
        <button type="submit" class="btn btn-primary" style="flex:1" id="recSaveBtn">
          ${isEdit ? "Enregistrer" : "Créer la récurrence"}
        </button>
        ${
          isEdit
            ? `<button type="button" class="btn btn-danger" id="recDelBtn">Supprimer</button>`
            : ""
        }
      </div>
    </form>
  `;

  openModal(isEdit ? "Modifier la récurrence" : "Nouvelle dépense récurrente", html);

  document.getElementById("recCurrency").addEventListener("change", (e) => {
    document.getElementById("recFx").value = String(
      getSuggestedFxRate(e.target.value, baseCur)
    );
  });

  document.getElementById("recDelBtn")?.addEventListener("click", async () => {
    if (!confirm(`Supprimer la règle récurrente « ${rule.title} » ?`)) return;
    try {
      await app.handleDeleteRecurring(rule);
      closeModal();
    } catch (err) {
      app.toast(formatErrorMessage(err), true);
    }
  });

  document.getElementById("recModalForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const amountOrigCents = parseAmountToCents(document.getElementById("recAmount").value);
    const origCurrency = document.getElementById("recCurrency").value;
    const fxRate =
      origCurrency === baseCur
        ? 1
        : Number(String(document.getElementById("recFx").value).replace(",", "."));
    const selectedIds = Array.from(document.querySelectorAll(".rec-member-cb:checked")).map(
      (el) => el.value
    );
    if (amountOrigCents <= 0 || !fxRate || fxRate <= 0 || selectedIds.length === 0) {
      app.toast("Vérifiez le montant, le taux et les participants.", true);
      return;
    }

    const btn = document.getElementById("recSaveBtn");
    btn.disabled = true;
    try {
      await app.handleSaveRecurring({
        id: rule?.id || null,
        title: document.getElementById("recTitle").value.trim(),
        category_id: document.getElementById("recCat").value || null,
        payer_member_id: document.getElementById("recPayer").value,
        amount_orig_cents: amountOrigCents,
        orig_currency: origCurrency,
        fx_rate: fxRate,
        split_mode: "equal",
        split_config: selectedIds.map((memberId) => ({
          memberId,
          included: true,
          value: 1,
        })),
        frequency: document.getElementById("recFreq").value,
        next_due_date: document.getElementById("recNextDate").value,
        end_date: document.getElementById("recEndDate").value || null,
        is_active: true,
        notes: document.getElementById("recNotes").value.trim(),
      });
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}

// ============================================================================
// MODALE : AJOUTER UN MEMBRE INVITÉ (avant qu'il ne crée son compte)
// ============================================================================

export function openAddMemberModal(app) {
  const { group, members } = app.data;
  const nextColor = MEMBER_COLORS[members.length % MEMBER_COLORS.length];

  const html = `
    <form id="addMemberForm" class="form-grid">
      <div class="field full">
        <label for="amName">Prénom / Pseudo</label>
        <input type="text" id="amName" placeholder="Ex: Jade, Léo, Camille…" required />
      </div>
      <div class="field">
        <label for="amRole">Rôle</label>
        <select id="amRole">
          <option value="member">Membre (ajout / édition)</option>
          <option value="viewer">Lecture seule</option>
          <option value="admin">Admin</option>
        </select>
      </div>
      <div class="field">
        <label for="amColor">Couleur</label>
        <input type="color" id="amColor" value="${nextColor}" style="height:44px;padding:4px" />
      </div>
      <div class="field full">
        <label for="amGrant">Bourse / budget initial individuel (${escapeHtml(
          group.base_currency
        )}, optionnel)</label>
        <input type="text" inputmode="decimal" id="amGrant" value="0.00" />
      </div>
      <div class="field full">
        <button type="submit" class="btn btn-primary btn-block" id="amSubmitBtn">Ajouter le membre</button>
      </div>
    </form>
  `;

  openModal("Ajouter un membre au groupe", html);

  document.getElementById("addMemberForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = document.getElementById("amSubmitBtn");
    btn.disabled = true;
    try {
      await app.handleAddMember({
        displayName: document.getElementById("amName").value.trim(),
        role: document.getElementById("amRole").value,
        color: document.getElementById("amColor").value,
        initialGrantCents: Math.max(
          0,
          parseAmountToCents(document.getElementById("amGrant").value)
        ),
      });
      closeModal();
    } catch (err) {
      btn.disabled = false;
      app.toast(formatErrorMessage(err), true);
    }
  });
}
