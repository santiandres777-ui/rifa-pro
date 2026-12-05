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

class RifaAppController {
  constructor() {
    this.repo = new RifaRepository();
    this.verifier = new DrandVerifierModule(DRAND_QUICKNET_CONFIG);
    this.testsModule = new AuditTestsModule(this.verifier);

    this.publicFilter = "all";
    this.publicSearch = "";
    this.adminSearch = "";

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
    // Pestañas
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

    // Búsqueda y filtros públicos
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

    // Acceso administrativo
    const adminLoginForm = document.getElementById("adminLoginForm");
    if (adminLoginForm) {
      adminLoginForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const pass = document.getElementById("adminPassInput").value;
        const res = this.repo.auth.login(pass);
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

    const btnLogoutAdmin = document.getElementById("btnLogoutAdmin");
    if (btnLogoutAdmin) {
      btnLogoutAdmin.addEventListener("click", () => {
        this.repo.auth.logout();
        this.renderAdminView();
      });
    }

    // Configuración de premio, precio y cantidad de participantes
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

    // Formulario de boleta
    const buyerForm = document.getElementById("buyerForm");
    if (buyerForm) {
      buyerForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const feedback = document.getElementById("buyerFormFeedback");
        try {
          const total = this.repo.getState().tickets.length;
          const width = Math.max(2, String(total).length);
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
          const width = Math.max(2, String(total).length);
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

    // Sugerencias de ronda futura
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

    // Cierre definitivo SHA-256 y descarga de comprobante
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

    // Demo y restablecimiento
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
        this.repo.resetDemoState();
        this._populateTicketSelect();
        this.renderAll();
        if (this.animator) this.animator.drawIdle("LISTO PARA VERIFICAR");
        const digitsEl = document.getElementById("revealDigitsDisplay");
        const winnerEl = document.getElementById("revealWinnerName");
        const statusEl = document.getElementById("revealStatusLabel");
        if (digitsEl) digitsEl.textContent = "---";
        if (winnerEl) winnerEl.textContent = "Sin ganador determinado aún";
        if (statusEl) statusEl.textContent = "ESPERANDO RONDA COMPROMETIDA";
      });
    }

    // Búsqueda privada en administración
    const adminSearchInput = document.getElementById("adminSearchInput");
    if (adminSearchInput) {
      adminSearchInput.addEventListener("input", (e) => {
        this.adminSearch = e.target.value.trim().toLowerCase();
        this.renderAdminParticipantsTable();
      });
    }

    // Sonido balotera
    const btnToggleSound = document.getElementById("btnToggleSound");
    if (btnToggleSound && this.animator) {
      btnToggleSound.addEventListener("click", (e) => {
        const next = !this.animator.soundEnabled;
        this.animator.setSoundEnabled(next);
        e.target.textContent = `Sonido: ${next ? "Activado" : "Desactivado"}`;
      });
    }

    // Ejecutar sorteo local verificado
    const btnExecuteDraw = document.getElementById("btnExecuteDrandDraw");
    if (btnExecuteDraw) {
      btnExecuteDraw.addEventListener("click", () => {
        this.executeVerifiedDraw();
      });
    }

    // Acciones de Auditoría Pública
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

    // Verificador Independiente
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
              `<li><strong>${c.step}:</strong> <span class="badge ${c.passed ? "pass" : "fail"}">${
                c.passed ? "VÁLIDO" : "NO VÁLIDO"
              }</span> — ${c.detail}</li>`
          )
          .join("");

        reportEl.innerHTML = `
          <div><strong>${outcome.summary}</strong></div>
          <ul style="margin: 8px 0 0; padding-left: 18px;">${listHtml}</ul>
        `;
      });
    }

    // Suite de Pruebas Obligatorias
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
    const width = Math.max(2, String(total).length);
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
        ? `<ul style="margin:6px 0 0;padding-left:18px;">${env.warnings.map((w) => `<li>${w}</li>`).join("")}</ul>`
        : "<div>Entorno de ejecución sin restricciones de protocolo detectadas.</div>";

    box.innerHTML = `
      <div><strong>Diagnóstico de Entorno:</strong> Protocolo <code>${env.protocol}</code> | Contexto iframe: <code>${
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
          <td>${name}</td>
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
            <td>${r.name}</td>
            <td><span class="badge ${badgeClass}">${label}</span></td>
            <td>${r.detail}</td>
          </tr>
        `;
      })
      .join("");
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

    const heroPrice = document.getElementById("heroTicketPrice");
    if (heroPrice) heroPrice.textContent = formatCop(pricePerTicket);

    const heroTotal = document.getElementById("heroTotalParticipants");
    if (heroTotal) heroTotal.textContent = `${totalTickets} participantes`;

    const heroExpected = document.getElementById("heroExpectedTotal");
    if (heroExpected) heroExpected.textContent = formatCop(totalExpectedCop);

    const heroDrawDate = document.getElementById("heroDrawDate");
    if (heroDrawDate) heroDrawDate.textContent = state.lottery.drawDateStatus || "Pendiente de definir";

    const paidTickets = state.tickets.filter((t) => t.status === "paid");
    const pendingTickets = state.tickets.filter((t) => t.status === "pending");
    const availableTickets = state.tickets.filter((t) => t.status === "available");
    const soldCount = paidTickets.length + pendingTickets.length;
    const raisedCop = paidTickets.length * pricePerTicket;
    const pendingCop = pendingTickets.length * pricePerTicket;

    const statSoldCount = document.getElementById("statSoldCount");
    if (statSoldCount) statSoldCount.textContent = `${soldCount} / ${totalTickets}`;

    const statPaidCount = document.getElementById("statPaidCount");
    if (statPaidCount) statPaidCount.textContent = `${paidTickets.length} / ${totalTickets}`;

    const statAvailableCount = document.getElementById("statAvailableCount");
    if (statAvailableCount) statAvailableCount.textContent = String(availableTickets.length);

    const statRaisedAmount = document.getElementById("statRaisedAmount");
    if (statRaisedAmount) statRaisedAmount.textContent = formatCop(raisedCop);

    const statPendingAmount = document.getElementById("statPendingAmount");
    if (statPendingAmount) {
      statPendingAmount.textContent = `Por confirmar: ${formatCop(pendingCop)} · Total posible: ${formatCop(totalExpectedCop)}`;
    }

    const footerInfo = document.getElementById("footerLotterySummary");
    if (footerInfo) {
      footerInfo.textContent = `${LOTTERY_INFO.title} – ${LOTTERY_INFO.subtitle} • Premio: ${state.lottery.prize} • Boleta: ${formatCop(pricePerTicket)} • ${totalTickets} Números (01..${String(totalTickets).padStart(Math.max(2, String(totalTickets).length), "0")}) • Total: ${formatCop(totalExpectedCop)}`;
    }

    this.renderPublicGrid();
    this.renderAdminView();
    this.renderDrawPrecheck();
    this.renderAuditView();
  }

  renderPublicGrid() {
    const state = this.repo.getState();
    const grid = document.getElementById("publicNumbersGrid");
    if (!grid) return;
    const banner = document.getElementById("publicWinnerBanner");
    const winnerNum = state.drawResult && state.drawResult.winnerTicket ? state.drawResult.winnerTicket.number : null;

    if (banner) {
      if (state.drawResult && state.drawResult.winnerTicket) {
        banner.classList.remove("hidden");
        banner.textContent = `Ganador Verificado de Rifa Pro: Número #${state.drawResult.winnerTicket.formattedNumber} — ${state.drawResult.winnerTicket.name} (Ronda #${state.drawResult.round}).`;
      } else {
        banner.classList.add("hidden");
        banner.textContent = "";
      }
    }

    const filtered = state.tickets.filter((t) => {
      if (this.publicFilter !== "all" && t.status !== this.publicFilter) return false;
      if (this.publicSearch) {
        const matchNum = t.formattedNumber.includes(this.publicSearch) || String(t.number) === this.publicSearch;
        const matchName = t.name && t.name.toLowerCase().includes(this.publicSearch);
        return matchNum || matchName;
      }
      return true;
    });

    const stateLabels = {
      available: "Disponible",
      pending: "Pendiente",
      paid: "Pagado"
    };

    grid.innerHTML = filtered
      .map((t) => {
        const isWinner = winnerNum !== null && t.number === winnerNum;
        const holderText = t.name ? t.name : "Libre";
        return `
          <div class="ticket-tile ${t.status} ${isWinner ? "winner-highlight" : ""}" title="Número ${t.formattedNumber} - ${stateLabels[t.status]}">
            <span class="ticket-num">${t.formattedNumber}</span>
            <span class="ticket-state">${stateLabels[t.status]}</span>
            <span class="ticket-holder">${holderText}</span>
          </div>
        `;
      })
      .join("");
  }

  renderAdminView() {
    const state = this.repo.getState();
    const isAuth = this.repo.auth.isAuthenticated();
    const loginCard = document.getElementById("adminLoginCard");
    const workspace = document.getElementById("adminWorkspace");
    if (loginCard) loginCard.classList.toggle("hidden", isAuth);
    if (workspace) workspace.classList.toggle("hidden", !isAuth);

    if (!isAuth) return;

    const prizeInput = document.getElementById("configPrizeInput");
    const priceInput = document.getElementById("configTicketPriceInput");
    const countInput = document.getElementById("configTotalTicketsInput");
    if (prizeInput && document.activeElement !== prizeInput) prizeInput.value = state.lottery.prize || "";
    if (priceInput && document.activeElement !== priceInput) priceInput.value = state.lottery.ticketPriceCop ?? 0;
    if (countInput && document.activeElement !== countInput) countInput.value = state.tickets.length;
    this._updateConfigTotalPreview();

    const chainHashEl = document.getElementById("adminChainHashText");
    if (chainHashEl) chainHashEl.textContent = DRAND_QUICKNET_CONFIG.chainHash;

    const locked = Boolean(state.isClosed || state.listCommitment);
    const btnSaveConfig = document.getElementById("btnSaveLotteryConfig");
    const btnSaveTicket = document.getElementById("btnSaveTicket");
    const btnClearTicket = document.getElementById("btnClearTicket");
    const btnDemoFill = document.getElementById("btnDemoFillPaid");
    const btnCommit = document.getElementById("btnCommitFutureRound");
    const btnClose = document.getElementById("btnCloseLottery");

    if (btnSaveConfig) btnSaveConfig.disabled = locked;
    if (btnSaveTicket) btnSaveTicket.disabled = locked;
    if (btnClearTicket) btnClearTicket.disabled = locked;
    if (btnDemoFill) btnDemoFill.disabled = locked;
    if (btnCommit) btnCommit.disabled = locked || Boolean(state.futureRoundCommitment && state.futureRoundCommitment.locked);
    if (btnClose) btnClose.disabled = locked;

    const closeRequirementText = document.getElementById("closeRequirementText");
    if (closeRequirementText) {
      closeRequirementText.textContent = `Para cerrar oficialmente la rifa, los ${state.tickets.length} números deben estar en estado Pagado y debe existir una ronda futura fijada.`;
    }

    const summaryEl = document.getElementById("roundCommitmentSummary");
    if (summaryEl) {
      if (state.futureRoundCommitment) {
        const fr = state.futureRoundCommitment;
        const dateStr = fr.estimatedDateIso ? new Date(fr.estimatedDateIso).toLocaleString("es-CO") : "No estimada";
        summaryEl.innerHTML = `
          <div><strong>Ronda Futura Bloqueada:</strong> #${fr.round} (${fr.networkName})</div>
          <div><strong>Fecha/Hora Estimada:</strong> ${dateStr}</div>
          <div><strong>Algoritmo:</strong> <code>${fr.algorithmVersion}</code></div>
        `;
        const targetInput = document.getElementById("targetRoundInput");
        if (targetInput && !targetInput.value) {
          targetInput.value = fr.round;
        }
      } else {
        summaryEl.textContent = "Sin ronda futura fijada todavía.";
      }
    }

    const hashBox = document.getElementById("closedHashBox");
    if (hashBox) {
      if (state.listCommitment && state.listCommitment.listHash) {
        hashBox.classList.remove("hidden");
        const shaEl = document.getElementById("closedSha256Value");
        if (shaEl) shaEl.textContent = state.listCommitment.listHash;
      } else {
        hashBox.classList.add("hidden");
      }
    }

    this.renderAdminParticipantsTable();
  }

  renderAdminParticipantsTable() {
    const tbody = document.getElementById("adminParticipantsTbody");
    if (!tbody) return;
    const state = this.repo.getState();
    const labels = { available: "Disponible", pending: "Pendiente", paid: "Pagado" };

    const rows = state.tickets.filter((t) => {
      if (!this.adminSearch) return true;
      return (
        t.formattedNumber.includes(this.adminSearch) ||
        String(t.number).includes(this.adminSearch) ||
        (t.name && t.name.toLowerCase().includes(this.adminSearch)) ||
        (t.phone && t.phone.toLowerCase().includes(this.adminSearch)) ||
        labels[t.status].toLowerCase().includes(this.adminSearch)
      );
    });

    tbody.innerHTML = rows
      .map(
        (t) => `
        <tr>
          <td class="mono">${t.formattedNumber}</td>
          <td><span class="badge ${t.status}">${labels[t.status]}</span></td>
          <td>${t.name || "—"}</td>
          <td>${t.phone || "—"}</td>
          <td><button type="button" class="btn-secondary btn-sm" data-edit-ticket="${t.number}">Editar</button></td>
        </tr>
      `
      )
      .join("");

    tbody.querySelectorAll("button[data-edit-ticket]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const num = Number(btn.dataset.editTicket);
        const ticket = state.tickets[num - 1];
        if (!ticket) return;
        const sel = document.getElementById("ticketNumberSelect");
        if (sel) sel.value = String(num);
        document.getElementById("ticketStatusSelect").value = ticket.status;
        document.getElementById("buyerNameInput").value = ticket.name;
        document.getElementById("buyerPhoneInput").value = ticket.phone;
      });
    });
  }

  renderDrawPrecheck() {
    const el = document.getElementById("drawPrecheckSummary");
    if (!el) return;
    const state = this.repo.getState();
    const sealed = Boolean(state.isClosed && state.listCommitment);
    const round = state.listCommitment ? state.listCommitment.committedRound : null;
    const statusText = state.drawResult && state.drawResult.winnerTicket ? "Completado" : "Pendiente";

    el.innerHTML = `
      <div><strong>Lista:</strong> ${sealed ? `Cerrada y sellada (SHA-256)` : "Abierta / sin sellar"}</div>
      <div><strong>Ronda comprometida:</strong> ${round ? `#${round}` : "No definida"}</div>
      <div><strong>Estado del sorteo:</strong> ${statusText}</div>
    `;
  }

  renderAuditView() {
    const state = this.repo.getState();
    const box = document.getElementById("auditSummaryBox");
    if (!box) return;
    const commitment = state.listCommitment;
    const result = state.drawResult;

    box.innerHTML = `
      <div><strong>Premio:</strong> ${state.lottery.prize} | <strong>Boleta:</strong> ${formatCop(state.lottery.ticketPriceCop)} | <strong>Participantes:</strong> ${state.tickets.length}</div>
      <div><strong>Hash SHA-256 de lista:</strong> <code>${commitment ? commitment.listHash : "Pendiente de cierre"}</code></div>
      <div><strong>Ronda comprometida:</strong> ${commitment ? `#${commitment.committedRound}` : "Pendiente"}</div>
      <div><strong>Ganador:</strong> ${
        result && result.winnerTicket
          ? `#${result.winnerTicket.formattedNumber} — ${result.winnerTicket.name}`
          : "Aún no sorteado"
      }</div>
    `;
  }

  async executeVerifiedDraw() {
    const feedback = document.getElementById("drawExecutionFeedback");
    const state = this.repo.getState();

    if (state.drawResult && state.drawResult.winnerTicket) {
      if (feedback) feedback.textContent = "Este sorteo ya fue ejecutado y no puede repetirse.";
      return;
    }
    if (!state.isClosed || !state.listCommitment) {
      if (feedback) feedback.textContent = "Debes cerrar y sellar la lista con SHA-256 en Administración antes de sortear.";
      return;
    }

    const roundNum = Number(state.listCommitment.committedRound);
    const paidTickets = state.tickets.filter((t) => t.status === "paid");
    if (paidTickets.length === 0) {
      if (feedback) feedback.textContent = "No hay boletas pagadas elegibles para sortear.";
      return;
    }

    if (feedback) feedback.textContent = "Generando señal aleatoria local y calculando ganador...";
    const beacon = await this.verifier.fetchAndVerifyExactRound(roundNum);
    const calc = await deriveUnbiasedWinnerIndex({
      listHash: state.listCommitment.listHash,
      chainHash: beacon.chainHash,
      round: roundNum,
      randomness: beacon.randomness,
      eligibleCount: paidTickets.length
    });

    const winner = paidTickets[calc.winnerIndex];
    const drawRecord = {
      round: roundNum,
      randomness: beacon.randomness,
      signature: beacon.signature,
      winnerIndex: calc.winnerIndex,
      counter: calc.counter,
      winnerTicket: winner,
      executedAt: new Date().toISOString()
    };

    if (this.animator) {
      await this.animator.animateToWinner(winner.formattedNumber);
    }

    this.repo.recordVerifiedDrawResult(drawRecord);
    const digitsEl = document.getElementById("revealDigitsDisplay");
    const winnerEl = document.getElementById("revealWinnerName");
    const statusEl = document.getElementById("revealStatusLabel");
    if (digitsEl) digitsEl.textContent = winner.formattedNumber;
    if (winnerEl) winnerEl.textContent = `${winner.name} (${formatCop(state.lottery.ticketPriceCop)}/boleta)`;
    if (statusEl) statusEl.textContent = "GANADOR VERIFICADO";
    if (feedback) {
      feedback.textContent = `Ganador determinado: #${winner.formattedNumber} (${winner.name}) en ronda #${roundNum}.`;
    }
    this.renderAll();
  }

  async queryCommittedRoundOnly() {
    const state = this.repo.getState();
    const roundNum = state.listCommitment ? state.listCommitment.committedRound : null;
    if (!roundNum) {
      this._showAuditFeedback("No hay ronda comprometida sellada todavía.");
      return;
    }
    const beacon = await this.verifier.fetchAndVerifyExactRound(roundNum);
    this._showAuditFeedback(`Señal validada para ronda #${roundNum}: ${beacon.randomness.slice(0, 24)}...`);
  }

  async recalculateAndVerifyCurrentState() {
    const receipt = this.repo.buildPublicAuditReceipt();
    const outcome = await verifyIndependentReceipt(receipt, this.verifier);
    this._showAuditFeedback(outcome.summary);
  }

  _showAuditFeedback(msg) {
    const el = document.getElementById("auditActionFeedback");
    if (el) {
      el.classList.remove("hidden");
      el.textContent = msg;
    }
  }

  _copyText(text, okMessage) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => this._showAuditFeedback(okMessage));
    } else {
      this._showAuditFeedback(text);
    }
  }

  _downloadJsonFile(obj, filename) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  window.rifaApp = new RifaAppController();
});
