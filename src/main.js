// Controlador principal de interfaz y flujo de RIFA PRO – Formación Profesional

import {
  DRAND_QUICKNET_CONFIG,
  DrandVerifierModule,
  estimateRoundForTimestamp,
  inspectExecutionEnvironment
} from "./modules/drand-verifier.js";
import { DrumAnimator, computeListSha256, deriveUnbiasedWinnerIndex } from "./modules/draw-engine.js";
import { LOTTERY_INFO, RifaRepository } from "./modules/storage-auth.js";
import { AuditTestsModule, verifyIndependentReceipt } from "./modules/audit-tests.js";

function formatCop(amount) {
  return new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0
  }).format(Number(amount || 0));
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

class RifaAppController {
  constructor() {
    this.repo = new RifaRepository();
    this.verifier = new DrandVerifierModule(DRAND_QUICKNET_CONFIG);
    this.testsModule = new AuditTestsModule(this.verifier);

    this.publicFilter = "all";
    this.publicSearch = "";
    this.adminSearch = "";
    this._isDrawing = false;

    this.drumCanvas = document.getElementById("drumCanvas");
    this.animator = this.drumCanvas ? new DrumAnimator(this.drumCanvas, { soundEnabled: true }) : null;

    this._bindEvents();
    this._populateTicketSelect();
    this._renderEnvironmentDiagnostic();
    this._renderInitialTestsPlaceholder();
    this.renderAll();

    if (this.animator) {
      this.animator.drawIdle("LISTO PARA VERIFICAR");
    }

    this._startRoundTicker();
  }

  _bindEvents() {
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tabId = btn.dataset.tab;
        document.querySelectorAll(".nav-tab").forEach((b) => {
          b.classList.toggle("active", b === btn);
          b.setAttribute("aria-selected", b === btn ? "true" : "false");
        });
        document.querySelectorAll(".tab-panel").forEach((panel) => {
          panel.classList.toggle("active", panel.id === `tab-${tabId}`);
        });
      });
    });

    const publicSearchInput = document.getElementById("publicSearchInput");
    if (publicSearchInput) {
      publicSearchInput.addEventListener("input", (e) => {
        this.publicSearch = e.target.value.trim().toLowerCase();
        this.renderPublicGrid();
      });
    }

    document.querySelectorAll(".chip-btn[data-filter]").forEach((chip) => {
      chip.addEventListener("click", () => {
        document.querySelectorAll(".chip-btn[data-filter]").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        this.publicFilter = chip.dataset.filter;
        this.renderPublicGrid();
      });
    });

    const adminLoginForm = document.getElementById("adminLoginForm");
    if (adminLoginForm) {
      adminLoginForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const pass = document.getElementById("adminPassInput").value;
        const res = await this.repo.auth.login(pass);
        const errEl = document.getElementById("adminLoginError");
        if (res.ok) {
          if (errEl) errEl.textContent = "";
          document.getElementById("adminPassInput").value = "";
          this.renderAdminView();
        } else if (errEl) {
          errEl.textContent = res.error;
        }
      });
    }

    const btnOpenNewLotteryDirect = document.getElementById("btnOpenNewLotteryDirect");
    if (btnOpenNewLotteryDirect) {
      btnOpenNewLotteryDirect.addEventListener("click", () => {
        const { backupReceipt } = this.repo.archiveCurrentAndReset();
        if (backupReceipt) {
          const stamp = new Date().toISOString().replace(/[:.]/g, "-");
          this._downloadJsonFile(backupReceipt, `rifa-pro-respaldo-${stamp}.json`);
        }
        this._populateTicketSelect();
        this.renderAll();
        if (this.animator) this.animator.drawIdle("LISTO PARA VERIFICAR");
        const digitsEl = document.getElementById("revealDigitsDisplay");
        const winnerEl = document.getElementById("revealWinnerName");
        const statusEl = document.getElementById("revealStatusLabel");
        const feedbackEl = document.getElementById("drawExecutionFeedback");
        const cfgFb = document.getElementById("lotteryConfigFeedback");
        if (digitsEl) digitsEl.textContent = "---";
        if (winnerEl) winnerEl.textContent = "Sin ganador determinado aún";
        if (statusEl) statusEl.textContent = "ESPERANDO RONDA COMPROMETIDA";
        if (feedbackEl) feedbackEl.textContent = "";
        if (cfgFb) cfgFb.textContent = "Nueva rifa abierta en estado 'Lista Abierta' y boletas limpias.";
      });
    }

    const btnLogoutAdmin = document.getElementById("btnLogoutAdmin");
    if (btnLogoutAdmin) {
      btnLogoutAdmin.addEventListener("click", () => {
        this.repo.auth.logout();
        this.renderAdminView();
      });
    }

    const configForm = document.getElementById("lotteryConfigForm");
    if (configForm) {
      configForm.addEventListener("input", () => {
        this._updateConfigTotalPreview();
      });
      configForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const feedback = document.getElementById("lotteryConfigFeedback");
        try {
          const prize = document.getElementById("configPrizeInput").value;
          const ticketPriceCop = Number(document.getElementById("configTicketPriceInput").value);
          const totalTickets = Number(document.getElementById("configTotalTicketsInput").value);
          this.repo.configureLotterySettings({ prize, ticketPriceCop, totalTickets });
          this._populateTicketSelect();
          this.renderAll();
          if (feedback) {
            feedback.textContent = `Configuración guardada: ${totalTickets} participantes a ${formatCop(ticketPriceCop)} (Total potencial: ${formatCop(totalTickets * ticketPriceCop)}).`;
          }
        } catch (err) {
          if (feedback) feedback.textContent = `Error: ${err.message}`;
        }
      });
    }

    const buyerForm = document.getElementById("buyerForm");
    if (buyerForm) {
      buyerForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const feedback = document.getElementById("buyerFormFeedback");
        try {
          const total = this.repo.getState().tickets.length;
          const width = Math.max(3, String(total).length);
          const num = Number(document.getElementById("ticketNumberSelect").value);
          const status = document.getElementById("ticketStatusSelect").value;
          const name = document.getElementById("buyerNameInput").value;
          const phone = document.getElementById("buyerPhoneInput").value;

          this.repo.updateTicket(num, { status, name, phone });
          if (feedback) {
            feedback.textContent = `Número ${String(num).padStart(width, "0")} actualizado correctamente.`;
          }
          this.renderAll();
        } catch (err) {
          if (feedback) feedback.textContent = `Error: ${err.message}`;
        }
      });
    }

    const btnClearTicket = document.getElementById("btnClearTicket");
    if (btnClearTicket) {
      btnClearTicket.addEventListener("click", () => {
        const feedback = document.getElementById("buyerFormFeedback");
        try {
          const total = this.repo.getState().tickets.length;
          const width = Math.max(3, String(total).length);
          const num = Number(document.getElementById("ticketNumberSelect").value);
          this.repo.updateTicket(num, { status: "available", name: "", phone: "" });
          document.getElementById("ticketStatusSelect").value = "available";
          document.getElementById("buyerNameInput").value = "";
          document.getElementById("buyerPhoneInput").value = "";
          if (feedback) {
            feedback.textContent = `Número ${String(num).padStart(width, "0")} liberado (disponible).`;
          }
          this.renderAll();
        } catch (err) {
          if (feedback) feedback.textContent = `Error: ${err.message}`;
        }
      });
    }

    const btnApplyBulkRange = document.getElementById("btnApplyBulkRange");
    if (btnApplyBulkRange) {
      btnApplyBulkRange.addEventListener("click", () => {
        const fb = document.getElementById("bulkImportFeedback");
        try {
          const fromNumber = Number(document.getElementById("bulkRangeFromInput").value);
          const toNumber = Number(document.getElementById("bulkRangeToInput").value);
          const status = document.getElementById("bulkRangeStatusSelect").value;
          const namePrefix = document.getElementById("bulkRangePrefixInput").value;
          const res = this.repo.applyBulkRange({ fromNumber, toNumber, status, namePrefix });
          this.renderAll();
          if (fb) fb.textContent = `Rango aplicado: ${res.updatedCount} números (#${res.from}..#${res.to}) actualizados.`;
        } catch (err) {
          if (fb) fb.textContent = `Error: ${err.message}`;
        }
      });
    }

    const btnImportBulkList = document.getElementById("btnImportBulkList");
    if (btnImportBulkList) {
      btnImportBulkList.addEventListener("click", () => {
        const fb = document.getElementById("bulkImportFeedback");
        try {
          const raw = document.getElementById("bulkPasteTextarea").value;
          const res = this.repo.importBulkLines(raw);
          this.renderAll();
          if (fb) {
            const errMsg = res.errors.length > 0 ? ` Observaciones: ${res.errors.join(" | ")}` : "";
            fb.textContent = `Importación completada: ${res.applied} números actualizados.${errMsg}`;
          }
        } catch (err) {
          if (fb) fb.textContent = `Error: ${err.message}`;
        }
      });
    }

    const setSuggestedRound = (offsetMs) => {
      const targetMs = Date.now() + offsetMs;
      const suggestedRound = estimateRoundForTimestamp(targetMs);
      const roundInput = document.getElementById("targetRoundInput");
      if (roundInput) roundInput.value = suggestedRound;
      const dt = new Date(targetMs);
      const localIso = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      const dateInput = document.getElementById("targetRoundDateInput");
      if (dateInput) dateInput.value = localIso;
    };

    const btn1m = document.getElementById("btnSuggestRound1m");
    const btn5m = document.getElementById("btnSuggestRound5m");
    const btn1h = document.getElementById("btnSuggestRound1h");
    if (btn1m) btn1m.addEventListener("click", () => setSuggestedRound(60 * 1000));
    if (btn5m) btn5m.addEventListener("click", () => setSuggestedRound(5 * 60 * 1000));
    if (btn1h) btn1h.addEventListener("click", () => setSuggestedRound(60 * 60 * 1000));

    const btnCommit = document.getElementById("btnCommitFutureRound");
    if (btnCommit) {
      btnCommit.addEventListener("click", () => {
        try {
          const roundVal = Number(document.getElementById("targetRoundInput").value);
          const dtStr = document.getElementById("targetRoundDateInput").value;
          const customMs = dtStr ? new Date(dtStr).getTime() : null;
          this.repo.commitFutureRound(roundVal, customMs);
          this.renderAll();
        } catch (err) {
          alert(err.message);
        }
      });
    }

    const btnClose = document.getElementById("btnCloseLottery");
    if (btnClose) {
      btnClose.addEventListener("click", async () => {
        try {
          await this.repo.closeAndSealLottery();
          this.renderAll();
        } catch (err) {
          alert(err.message);
        }
      });
    }

    const btnDownloadCommitment = document.getElementById("btnDownloadCommitment");
    if (btnDownloadCommitment) {
      btnDownloadCommitment.addEventListener("click", () => {
        this._downloadJsonFile(this.repo.buildPublicAuditReceipt(), "rifa-pro-comprobante.json");
      });
    }

    const btnDemoFill = document.getElementById("btnDemoFillPaid");
    if (btnDemoFill) {
      btnDemoFill.addEventListener("click", () => {
        try {
          this.repo.fillAllPaidDemo();
          this.renderAll();
        } catch (err) {
          alert(err.message);
        }
      });
    }

    const btnResetDemo = document.getElementById("btnResetDemo");
    if (btnResetDemo) {
      btnResetDemo.addEventListener("click", () => {
        const { backupReceipt } = this.repo.archiveCurrentAndReset();
        if (backupReceipt) {
          const stamp = new Date().toISOString().replace(/[:.]/g, "-");
          this._downloadJsonFile(backupReceipt, `rifa-pro-respaldo-${stamp}.json`);
        }
        this._populateTicketSelect();
        this.renderAll();
        if (this.animator) this.animator.drawIdle("LISTO PARA VERIFICAR");
        const digitsEl = document.getElementById("revealDigitsDisplay");
        const winnerEl = document.getElementById("revealWinnerName");
        const statusEl = document.getElementById("revealStatusLabel");
        const feedbackEl = document.getElementById("drawExecutionFeedback");
        if (digitsEl) digitsEl.textContent = "---";
        if (winnerEl) winnerEl.textContent = "Sin ganador determinado aún";
        if (statusEl) statusEl.textContent = "ESPERANDO RONDA COMPROMETIDA";
        if (feedbackEl) feedbackEl.textContent = "";
      });
    }

    const adminSearchInput = document.getElementById("adminSearchInput");
    if (adminSearchInput) {
      adminSearchInput.addEventListener("input", (e) => {
        this.adminSearch = e.target.value.trim().toLowerCase();
        this.renderAdminParticipantsTable();
      });
    }

    const btnToggleSound = document.getElementById("btnToggleSound");
    if (btnToggleSound && this.animator) {
      btnToggleSound.addEventListener("click", (e) => {
        const next = !this.animator.soundEnabled;
        this.animator.setSoundEnabled(next);
        e.target.textContent = `Sonido: ${next ? "Activado" : "Desactivado"}`;
      });
    }

    const btnExecuteDraw = document.getElementById("btnExecuteDrandDraw");
    if (btnExecuteDraw) {
      btnExecuteDraw.addEventListener("click", async () => {
        await this.executeVerifiedDraw();
      });
    }

    const btnCopyHash = document.getElementById("btnCopyHash");
    if (btnCopyHash) {
      btnCopyHash.addEventListener("click", () => {
        const hash = this.repo.getState().listCommitment ? this.repo.getState().listCommitment.listHash : "";
        if (!hash) {
          this._showAuditFeedback("Aún no se ha generado la huella SHA-256 de la lista cerrada.");
          return;
        }
        this._copyText(hash, "Huella SHA-256 copiada al portapapeles.");
      });
    }

    const btnCopyAuditData = document.getElementById("btnCopyAuditData");
    if (btnCopyAuditData) {
      btnCopyAuditData.addEventListener("click", () => {
        const receipt = this.repo.buildPublicAuditReceipt();
        this._copyText(JSON.stringify(receipt, null, 2), "Datos de auditoría copiados al portapapeles.");
      });
    }

    const btnQueryRound = document.getElementById("btnQueryCommittedRound");
    if (btnQueryRound) {
      btnQueryRound.addEventListener("click", async () => {
        await this.queryCommittedRoundOnly();
      });
    }

    const btnDownloadAudit = document.getElementById("btnDownloadAuditReceipt");
    if (btnDownloadAudit) {
      btnDownloadAudit.addEventListener("click", () => {
        this._downloadJsonFile(this.repo.buildPublicAuditReceipt(), "rifa-pro-auditoria.json");
      });
    }

    const btnRecalc = document.getElementById("btnRecalculateVerify");
    if (btnRecalc) {
      btnRecalc.addEventListener("click", async () => {
        await this.recalculateAndVerifyCurrentState();
      });
    }

    const btnLoadReceipt = document.getElementById("btnLoadCurrentReceiptIntoVerifier");
    if (btnLoadReceipt) {
      btnLoadReceipt.addEventListener("click", () => {
        const receipt = this.repo.buildPublicAuditReceipt();
        document.getElementById("verifierJsonTextarea").value = JSON.stringify(receipt, null, 2);
      });
    }

    const fileInput = document.getElementById("verifierFileInput");
    if (fileInput) {
      fileInput.addEventListener("change", async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const text = await file.text();
        document.getElementById("verifierJsonTextarea").value = text;
      });
    }

    const btnVerifyIndependent = document.getElementById("btnRunIndependentVerification");
    if (btnVerifyIndependent) {
      btnVerifyIndependent.addEventListener("click", async () => {
        const rawText = document.getElementById("verifierJsonTextarea").value;
        const reportEl = document.getElementById("independentVerificationReport");
        reportEl.classList.remove("hidden");
        reportEl.innerHTML = "Verificando comprobante de forma independiente...";

        const outcome = await verifyIndependentReceipt(rawText, this.verifier);
        const listHtml = outcome.checks
          .map(
            (c) =>
              `<li><strong>${escapeHtml(c.step)}:</strong> <span class="badge ${c.passed ? "pass" : "fail"}">${
                c.passed ? "VÁLIDO" : "NO VÁLIDO"
              }</span> — ${escapeHtml(c.detail)}</li>`
          )
          .join("");

        reportEl.innerHTML = `
          <div><strong>${escapeHtml(outcome.summary)}</strong></div>
          <ul style="margin: 8px 0 0; padding-left: 18px;">${listHtml}</ul>
        `;
      });
    }

    const btnRunAllTests = document.getElementById("btnRunAllTests");
    if (btnRunAllTests) {
      btnRunAllTests.addEventListener("click", async () => {
        btnRunAllTests.disabled = true;
        btnRunAllTests.textContent = "Ejecutando pruebas...";
        try {
          const results = await this.testsModule.runMandatoryTestSuite(this.repo);
          this.renderTestsTable(results);
        } finally {
          btnRunAllTests.disabled = false;
          btnRunAllTests.textContent = "Ejecutar las 10 Pruebas Obligatorias";
        }
      });
    }
  }

  _updateConfigTotalPreview() {
    const priceInput = document.getElementById("configTicketPriceInput");
    const countInput = document.getElementById("configTotalTicketsInput");
    const previewEl = document.getElementById("configTotalPreview");
    if (!priceInput || !countInput || !previewEl) return;
    const price = Math.max(0, Number(priceInput.value || 0));
    const count = Math.max(0, Number(countInput.value || 0));
    previewEl.textContent = formatCop(price * count);
  }

  _populateTicketSelect() {
    const sel = document.getElementById("ticketNumberSelect");
    if (!sel) return;
    const total = this.repo.getState().tickets.length || LOTTERY_INFO.totalTickets;
    const width = Math.max(3, String(total).length);
    sel.innerHTML = "";
    for (let i = 1; i <= total; i++) {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = String(i).padStart(width, "0");
      sel.appendChild(opt);
    }
    sel.onchange = () => {
      const num = Number(sel.value);
      const t = this.repo.getState().tickets[num - 1];
      if (t) {
        document.getElementById("ticketStatusSelect").value = t.status;
        document.getElementById("buyerNameInput").value = t.name;
        document.getElementById("buyerPhoneInput").value = t.phone;
      }
    };
  }

  _startRoundTicker() {
    const updateTicker = () => {
      const estRound = estimateRoundForTimestamp(Date.now());
      const el = document.getElementById("adminEstimatedCurrentRound");
      if (el) el.textContent = `#${estRound}`;
    };
    updateTicker();
    setInterval(updateTicker, 3000);
  }

  _renderEnvironmentDiagnostic() {
    const env = inspectExecutionEnvironment();
    const box = document.getElementById("envDiagnosticBox");
    if (!box) return;
    const warnHtml =
      env.warnings.length > 0
        ? `<ul style="margin:6px 0 0;padding-left:18px;">${env.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>`
        : "<div>Entorno de ejecución sin restricciones de protocolo detectadas.</div>";

    box.innerHTML = `
      <div><strong>Diagnóstico de Entorno:</strong> Protocolo <code>${escapeHtml(env.protocol)}</code> | Contexto iframe: <code>${
      env.inIframe ? "sí" : "no"
    }</code></div>
      ${warnHtml}
    `;
  }

  _renderInitialTestsPlaceholder() {
    const tbody = document.getElementById("testsResultsTbody");
    if (!tbody) return;
    const names = [
      "Inicializar generador local CSPRNG, consultar ronda exacta y validar señal",
      "Comprobar que la señal criptográfica local se valida correctamente",
      "Comprobar que una señal alterada es rechazada",
      "Comprobar que una ronda diferente es rechazada",
      "Comprobar que una lista modificada produce un hash SHA-256 distinto",
      "Comprobar que el mismo compromiso y la misma señal siempre generan el mismo ganador",
      "Comprobar que todos los números elegibles pueden resultar seleccionados sin sesgo",
      "Comprobar que un número no elegible nunca puede ganar",
      "Comprobar que no se permite volver a sortear",
      "Comprobar que los datos sobreviven a una recarga de la página"
    ];
    tbody.innerHTML = names
      .map(
        (name, idx) => `
        <tr>
          <td class="mono">${idx + 1}</td>
          <td>${escapeHtml(name)}</td>
          <td><span class="badge available">Pendiente</span></td>
          <td>Aún no ejecutada en esta sesión.</td>
        </tr>
      `
      )
      .join("");
  }

  renderTestsTable(results) {
    const tbody = document.getElementById("testsResultsTbody");
    if (!tbody) return;
    tbody.innerHTML = results
      .map((r) => {
        const badgeClass = r.status === "pass" ? "pass" : r.status === "blocked" ? "blocked" : "fail";
        const label = r.status === "pass" ? "Aprobada" : r.status === "blocked" ? "No ejecutada" : "Fallida";
        return `
          <tr>
            <td class="mono">${r.id}</td>
            <td>${escapeHtml(r.name)}</td>
            <td><span class="badge ${badgeClass}">${label}</span></td>
            <td>${escapeHtml(r.detail)}</td>
          </tr>
        `;
      })
      .join("");
  }

  async queryCommittedRoundOnly() {
    const feedbackEl = document.getElementById("auditActionFeedback");
    const state = this.repo.getState();
    const targetRound = Number(state.committedRound?.round || state.drawResult?.round || 0);
    if (!targetRound || targetRound < 1) {
      this._showAuditFeedback("No hay una ronda comprometida registrada todavía.");
      return;
    }
    try {
      const beacon = await this.verifier.fetchAndVerifyExactRound(targetRound);
      if (feedbackEl) {
        feedbackEl.classList.remove("hidden");
        feedbackEl.textContent = `Ronda #${beacon.round} verificada (${beacon.apiVersion}) • Randomness: ${beacon.randomness.slice(0, 16)}...`;
      } else {
        this._showAuditFeedback(`Ronda #${beacon.round} verificada correctamente.`);
      }
    } catch (err) {
      this._showAuditFeedback(`Error al consultar ronda: ${err.message}`);
    }
  }

  async recalculateAndVerifyCurrentState() {
    const state = this.repo.getState();
    if (!state.listCommitment || !state.listCommitment.listHash) {
      this._showAuditFeedback("Aún no existe un compromiso SHA-256 para recalcular.");
      return;
    }
    try {
      const computed = await computeListSha256(state.tickets);
      const matches = computed.hashHex === state.listCommitment.listHash;
      if (!state.drawResult) {
        this._showAuditFeedback(
          matches
            ? `Hash SHA-256 verificado (${computed.hashHex.slice(0, 16)}...). Sorteo pendiente.`
            : "ALERTA: El hash SHA-256 actual no coincide con la lista sellada."
        );
        return;
      }
      const derivation = await deriveUnbiasedWinnerIndex({
        listHash: state.listCommitment.listHash,
        chainHash: state.drawResult.chainHash,
        round: state.drawResult.round,
        randomness: state.drawResult.randomness,
        eligibleCount: computed.eligibleList.length
      });
      const winnerTicket = computed.eligibleList[derivation.winnerIndex];
      const winnerMatches = winnerTicket && winnerTicket.number === state.drawResult.winnerNumber;
      this._showAuditFeedback(
        matches && winnerMatches
          ? `Verificación íntegra: ganador #${winnerTicket.formattedNumber} (${winnerTicket.name}) confirmado.`
          : "Inconsistencia detectada al recalcular el hash o el índice ganador."
      );
    } catch (err) {
      this._showAuditFeedback(`Error al recalcular: ${err.message}`);
    }
  }

  async executeVerifiedDraw() {
    if (this._isDrawing) return;
    this._isDrawing = true;

    const btn = document.getElementById("btnExecuteDrandDraw");
    const feedbackEl = document.getElementById("drawExecutionFeedback");
    const digitsEl = document.getElementById("revealDigitsDisplay");
    const winnerEl = document.getElementById("revealWinnerName");
    const statusEl = document.getElementById("revealStatusLabel");

    if (btn) btn.disabled = true;
    if (feedbackEl) feedbackEl.textContent = "Generando señal aleatoria local y calculando ganador...";
    if (statusEl) statusEl.textContent = "GENERANDO SEÑAL Y CALCULANDO GANADOR...";

    try {
      const state = this.repo.getState();
      if (!state.isClosed || !state.listCommitment || !state.listCommitment.listHash) {
        throw new Error("Primero debes fijar la ronda futura y cerrar/sellar la lista con SHA-256 en Administración.");
      }
      if (state.drawResult) {
        throw new Error("El sorteo ya fue ejecutado y registrado; no se permite volver a sortear.");
      }

      const targetRound = Number(state.committedRound?.round);
      if (!Number.isInteger(targetRound) || targetRound < 1) {
        throw new Error("No hay una ronda comprometida válida en la rifa.");
      }

      const computed = await computeListSha256(state.tickets);
      const eligibleCount = computed.eligibleList.length;
      if (eligibleCount <= 0) {
        throw new Error("No hay números pagados con nombre de comprador para participar en el sorteo.");
      }

      const beacon = await this.verifier.fetchAndVerifyExactRound(targetRound);
      const derivation = await deriveUnbiasedWinnerIndex({
        listHash: state.listCommitment.listHash,
        chainHash: beacon.chainHash,
        round: beacon.round,
        randomness: beacon.randomness,
        eligibleCount
      });

      const winnerItem = computed.eligibleList[derivation.winnerIndex];
      if (!winnerItem) {
        throw new Error("No se pudo resolver el participante ganador a partir del índice derivado.");
      }

      if (this.animator) {
        await this.animator.revealVerifiedWinner(winnerItem.formattedNumber, (step) => {
          if (digitsEl) digitsEl.textContent = step.digits;
        });
      } else if (digitsEl) {
        digitsEl.textContent = winnerItem.formattedNumber;
      }

      const drawPayload = {
        round: beacon.round,
        chainHash: beacon.chainHash,
        apiVersion: beacon.apiVersion,
        randomness: beacon.randomness,
        signature: beacon.signature,
        listHash: state.listCommitment.listHash,
        eligibleCount,
        winnerIndex: derivation.winnerIndex,
        winnerNumber: winnerItem.number,
        formattedWinnerNumber: winnerItem.formattedNumber,
        winnerName: winnerItem.name,
        algorithmVersion: derivation.algorithmVersion,
        attempts: derivation.attempts,
        drawnAt: new Date().toISOString()
      };

      this.repo.recordDrawResult(drawPayload);

      if (digitsEl) digitsEl.textContent = winnerItem.formattedNumber;
      if (winnerEl) winnerEl.textContent = `Ganador: #${winnerItem.formattedNumber} — ${winnerItem.name}`;
      if (statusEl) statusEl.textContent = `SORTEO VERIFICADO • RONDA #${beacon.round}`;
      if (feedbackEl) {
        feedbackEl.textContent = `Ganador determinado: #${winnerItem.formattedNumber} (${winnerItem.name}) en ronda #${beacon.round}.`;
      }

      this.renderAll();
    } catch (err) {
      if (statusEl) statusEl.textContent = "ERROR EN EJECUCIÓN DEL SORTEO";
      if (feedbackEl) feedbackEl.textContent = `Error: ${err.message}`;
      if (this.animator) {
        this.animator.drawIdle("ERROR EN SORTEO");
      }
    } finally {
      this._isDrawing = false;
      if (btn) btn.disabled = Boolean(this.repo.getState().drawResult);
    }
  }

  _showAuditFeedback(msg) {
    const el = document.getElementById("auditActionFeedback");
    if (!el) {
      alert(msg);
      return;
    }
    el.classList.remove("hidden");
    el.textContent = msg;
  }

  _copyText(text, successMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => this._showAuditFeedback(successMsg))
        .catch(() => this._showAuditFeedback("No se pudo copiar automáticamente al portapapeles."));
    } else {
      this._showAuditFeedback("Portapapeles no disponible en este navegador.");
    }
  }

  _downloadJsonFile(dataObj, filename) {
    const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  renderAll() {
    const state = this.repo.getState();
    const totalTickets = state.tickets.length;
    const pricePerTicket = Number(state.lottery.ticketPriceCop ?? LOTTERY_INFO.ticketPriceCop);
    const totalExpectedCop = totalTickets * pricePerTicket;

    const badge = document.getElementById("headerStatusBadge");
    const statusText = document.getElementById("headerStatusText");
    if (badge && statusText) {
      if (state.isClosed) {
        badge.classList.add("closed");
        statusText.textContent = "Lista Cerrada y Sellada";
      } else {
        badge.classList.remove("closed");
        statusText.textContent = "Lista Abierta";
      }
    }

    const heroPrize = document.getElementById("heroPrizeText");
    if (heroPrize) heroPrize.textContent = state.lottery.prize || LOTTERY_INFO.prize;

    const heroPrice = document.getElementById("heroTicketPriceText");
    if (heroPrice) heroPrice.textContent = `${formatCop(pricePerTicket)} COP`;

    const heroParticipants = document.getElementById("heroParticipantsText");
    if (heroParticipants) heroParticipants.textContent = `${totalTickets} participantes`;

    const heroExpected = document.getElementById("heroExpectedTotalText");
    if (heroExpected) heroExpected.textContent = `${formatCop(totalExpectedCop)} COP`;

    const heroDrawStatus = document.getElementById("heroDrawStatusText");
    if (heroDrawStatus) {
      heroDrawStatus.textContent = state.drawResult
        ? `Ganador #${state.drawResult.formattedWinnerNumber} (${state.drawResult.winnerName})`
        : "Pendiente de definir";
    }

    const paidCount = state.tickets.filter((t) => t.status === "paid").length;
    const pendingCount = state.tickets.filter((t) => t.status === "pending").length;
    const soldCount = paidCount + pendingCount;
    const availableCount = Math.max(0, totalTickets - soldCount);
    const collectedCop = paidCount * pricePerTicket;
    const pendingCop = pendingCount * pricePerTicket;

    const elSold = document.getElementById("statSoldCount");
    const elPaid = document.getElementById("statPaidCount");
    const elAvail = document.getElementById("statAvailableCount");
    const elCollected = document.getElementById("statCollectedCop");
    const elPending = document.getElementById("statPendingCop");

    if (elSold) elSold.textContent = `${soldCount} / ${totalTickets}`;
    if (elPaid) elPaid.textContent = `${paidCount} / ${totalTickets}`;
    if (elAvail) elAvail.textContent = String(availableCount);
    if (elCollected) elCollected.textContent = formatCop(collectedCop);
    if (elPending) elPending.textContent = `Por confirmar: ${formatCop(pendingCop)} · Total posible: ${formatCop(totalExpectedCop)}`;

    const footerEl = document.getElementById("footerLotterySummary");
    if (footerEl) {
      const width = Math.max(3, String(totalTickets).length);
      const firstStr = String(1).padStart(width, "0");
      const lastStr = String(totalTickets).padStart(width, "0");
      footerEl.textContent = `RIFA PRO – Formación Profesional • Premio: ${
        state.lottery.prize || LOTTERY_INFO.prize
      } • Boleta: ${formatCop(pricePerTicket)} • ${totalTickets} Números (${firstStr}..${lastStr}) • Total: ${formatCop(
        totalExpectedCop
      )}`;
    }

    this.renderPublicGrid();
    this.renderAdminView();
    this.renderDrawView();
    this.renderAuditView();
  }

  renderPublicGrid() {
    const grid = document.getElementById("publicTicketsGrid");
    if (!grid) return;
    const state = this.repo.getState();
    const total = state.tickets.length;
    const width = Math.max(3, String(total).length);

    const filtered = state.tickets.filter((t) => {
      const matchesFilter =
        this.publicFilter === "all" ||
        (this.publicFilter === "available" && t.status === "available") ||
        (this.publicFilter === "pending" && t.status === "pending") ||
        (this.publicFilter === "paid" && t.status === "paid");

      if (!matchesFilter) return false;
      if (!this.publicSearch) return true;

      const numStr = String(t.number).padStart(width, "0");
      const nameStr = String(t.name || "").toLowerCase();
      return numStr.includes(this.publicSearch) || String(t.number).includes(this.publicSearch) || nameStr.includes(this.publicSearch);
    });

    grid.innerHTML = filtered
      .map((t) => {
        const numLabel = String(t.number).padStart(width, "0");
        const statusLabel = t.status === "paid" ? "PAGADO" : t.status === "pending" ? "PENDIENTE" : "DISPONIBLE";
        const buyerLabel = t.name ? escapeHtml(t.name) : "Libre";
        return `
          <div class="ticket-tile ${escapeHtml(t.status)}">
            <div class="ticket-num">${numLabel}</div>
            <div class="ticket-status">${statusLabel}</div>
            <div class="ticket-buyer">${buyerLabel}</div>
          </div>
        `;
      })
      .join("");
  }

  renderAdminView() {
    const isAuth = this.repo.auth.isAuthenticated();
    const loginCard = document.getElementById("adminLoginCard");
    const panelEl = document.getElementById("adminPanelContent");

    if (loginCard) loginCard.classList.toggle("hidden", isAuth);
    if (panelEl) panelEl.classList.toggle("hidden", !isAuth);
    if (!isAuth) return;

    const state = this.repo.getState();
    const prizeInput = document.getElementById("configPrizeInput");
    const priceInput = document.getElementById("configTicketPriceInput");
    const countInput = document.getElementById("configTotalTicketsInput");

    if (prizeInput && document.activeElement !== prizeInput) {
      prizeInput.value = state.lottery.prize || LOTTERY_INFO.prize;
    }
    if (priceInput && document.activeElement !== priceInput) {
      priceInput.value = Number(state.lottery.ticketPriceCop ?? LOTTERY_INFO.ticketPriceCop);
    }
    if (countInput && document.activeElement !== countInput) {
      countInput.value = state.tickets.length || LOTTERY_INFO.totalTickets;
    }
    this._updateConfigTotalPreview();

    const chainEl = document.getElementById("adminChainHashText");
    if (chainEl) chainEl.textContent = DRAND_QUICKNET_CONFIG.chainHash;

    const roundInput = document.getElementById("targetRoundInput");
    const dateInput = document.getElementById("targetRoundDateInput");
    if (state.committedRound) {
      if (roundInput && document.activeElement !== roundInput) roundInput.value = state.committedRound.round;
      if (dateInput && document.activeElement !== dateInput && state.committedRound.estimatedTimestampMs) {
        const dt = new Date(state.committedRound.estimatedTimestampMs);
        dateInput.value = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      }
    }

    const sealedBox = document.getElementById("sealedCommitmentBox");
    const sealedHashEl = document.getElementById("sealedListHashCode");
    const sealedRoundEl = document.getElementById("sealedTargetRoundCode");
    if (sealedBox) {
      sealedBox.classList.toggle("hidden", !state.listCommitment);
    }
    if (state.listCommitment) {
      if (sealedHashEl) sealedHashEl.textContent = state.listCommitment.listHash;
      if (sealedRoundEl) sealedRoundEl.textContent = `#${state.listCommitment.targetRound}`;
    }

    this.renderLotteryHistoryTable();
    this.renderAdminParticipantsTable();
  }

  renderLotteryHistoryTable() {
    const tbody = document.getElementById("lotteryHistoryTbody");
    if (!tbody) return;
    const hist = this.repo.getHistory();
    if (!hist || hist.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="muted-text">Aún no hay rifas respaldadas en el historial local.</td></tr>`;
      return;
    }
    tbody.innerHTML = hist
      .map((item) => {
        const dtLabel = new Date(item.archivedAt).toLocaleString("es-CO");
        const hashShort = item.listHash ? `${item.listHash.slice(0, 14)}...` : "Sin sellar";
        return `
          <tr>
            <td class="mono">${escapeHtml(dtLabel)}</td>
            <td>${escapeHtml(item.prize)}</td>
            <td class="mono">${item.paidCount} / ${item.totalTickets}</td>
            <td>${escapeHtml(item.winnerLabel)}</td>
            <td class="mono">${escapeHtml(hashShort)}</td>
          </tr>
        `;
      })
      .join("");
  }

  renderAdminParticipantsTable() {
    const tbody = document.getElementById("adminParticipantsTbody");
    if (!tbody) return;
    const state = this.repo.getState();
    const width = Math.max(3, String(state.tickets.length).length);

    const rows = state.tickets.filter((t) => {
      if (!this.adminSearch) return true;
      const numLabel = String(t.number).padStart(width, "0");
      return (
        numLabel.includes(this.adminSearch) ||
        String(t.number).includes(this.adminSearch) ||
        String(t.name || "").toLowerCase().includes(this.adminSearch) ||
        String(t.phone || "").toLowerCase().includes(this.adminSearch)
      );
    });

    tbody.innerHTML = rows
      .map((t) => {
        const numLabel = String(t.number).padStart(width, "0");
        const badgeLabel = t.status === "paid" ? "Pagado" : t.status === "pending" ? "Pendiente" : "Disponible";
        return `
          <tr>
            <td class="mono">${numLabel}</td>
            <td><span class="badge ${escapeHtml(t.status)}">${badgeLabel}</span></td>
            <td>${escapeHtml(t.name || "—")}</td>
            <td class="mono">${escapeHtml(t.phone || "—")}</td>
            <td><button type="button" class="btn-secondary btn-sm" data-edit-ticket="${t.number}">Editar</button></td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("[data-edit-ticket]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const num = Number(btn.dataset.editTicket);
        const ticket = this.repo.getState().tickets[num - 1];
        if (!ticket) return;
        const sel = document.getElementById("ticketNumberSelect");
        if (sel) sel.value = String(num);
        document.getElementById("ticketStatusSelect").value = ticket.status;
        document.getElementById("buyerNameInput").value = ticket.name || "";
        document.getElementById("buyerPhoneInput").value = ticket.phone || "";
        document.getElementById("buyerForm").scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });
  }

  renderDrawView() {
    const state = this.repo.getState();
    const precheckEl = document.getElementById("drawPrechecksSummary");
    const digitsEl = document.getElementById("revealDigitsDisplay");
    const winnerEl = document.getElementById("revealWinnerName");
    const statusEl = document.getElementById("revealStatusLabel");
    const btnDraw = document.getElementById("btnExecuteDrandDraw");

    const paidEligible = state.tickets.filter((t) => t.status === "paid" && String(t.name || "").trim().length > 0).length;
    const roundNum = state.committedRound ? `#${state.committedRound.round}` : "No definida";
    const listStateLabel = state.isClosed ? "Cerrada y sellada (SHA-256)" : "Abierta (sin sellar)";
    const drawStateLabel = state.drawResult ? "Ejecutado" : "Pendiente";

    if (precheckEl) {
      precheckEl.innerHTML = `
        <div>Lista: ${escapeHtml(listStateLabel)} • Elegibles pagados: <strong>${paidEligible}</strong></div>
        <div>Ronda comprometida: <strong>${escapeHtml(roundNum)}</strong></div>
        <div>Estado del sorteo: <strong>${escapeHtml(drawStateLabel)}</strong></div>
      `;
    }

    if (state.drawResult) {
      if (digitsEl) digitsEl.textContent = state.drawResult.formattedWinnerNumber;
      if (winnerEl) winnerEl.textContent = `Ganador: #${state.drawResult.formattedWinnerNumber} — ${state.drawResult.winnerName}`;
      if (statusEl) statusEl.textContent = `SORTEO VERIFICADO • RONDA #${state.drawResult.round}`;
      if (btnDraw) btnDraw.disabled = true;
    } else if (!this._isDrawing) {
      if (digitsEl && digitsEl.textContent === "") digitsEl.textContent = "---";
      if (statusEl) {
        statusEl.textContent = state.committedRound ? "LISTO PARA EJECUTAR SORTEO" : "ESPERANDO RONDA COMPROMETIDA";
      }
      if (btnDraw) btnDraw.disabled = !state.isClosed;
    }
  }

  renderAuditView() {
    const box = document.getElementById("auditSummaryBox");
    if (!box) return;
    const receipt = this.repo.buildPublicAuditReceipt();
    const state = this.repo.getState();

    box.innerHTML = `
      <div><strong>Rifa:</strong> ${escapeHtml(state.lottery.prize || LOTTERY_INFO.prize)} (${state.tickets.length} boletas)</div>
      <div><strong>Ronda comprometida:</strong> <code>${
        state.committedRound ? `#${state.committedRound.round}` : "No fijada"
      }</code></div>
      <div><strong>Hash SHA-256 de lista:</strong> <code>${
        state.listCommitment ? escapeHtml(state.listCommitment.listHash) : "No generada aún"
      }</code></div>
      <div><strong>Ganador registrado:</strong> <code>${
        state.drawResult
          ? `#${escapeHtml(state.drawResult.formattedWinnerNumber)} — ${escapeHtml(state.drawResult.winnerName)}`
          : "Pendiente"
      }</code></div>
      <div style="margin-top:6px;"><small>Comprobante listo para exportar (${Object.keys(receipt).length} campos).</small></div>
    `;
  }
}

window.addEventListener("DOMContentLoaded", () => {
  window.rifaApp = new RifaAppController();
});
