// Controlador principal de interfaz y flujo de RIFA PRO – Formación Profesional

import {
  DRAND_QUICKNET_CONFIG,
  DrandVerifierModule,
  estimateRoundForTimestamp,
  estimateTimestampForRound,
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
    this.animator = new DrumAnimator(this.drumCanvas, { soundEnabled: true });

    this._bindEvents();
    this._populateTicketSelect();
    this._renderEnvironmentDiagnostic();
    this._renderInitialTestsPlaceholder();
    this.renderAll();
    this.animator.drawIdle("LISTO PARA VERIFICAR");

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
    document.getElementById("publicSearchInput").addEventListener("input", (e) => {
      this.publicSearch = e.target.value.trim().toLowerCase();
      this.renderPublicGrid();
    });

    document.querySelectorAll(".chip-btn[data-filter]").forEach((chip) => {
      chip.addEventListener("click", () => {
        document.querySelectorAll(".chip-btn[data-filter]").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        this.publicFilter = chip.dataset.filter;
        this.renderPublicGrid();
      });
    });

    // Acceso administrativo
    document.getElementById("adminLoginForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const pass = document.getElementById("adminPassInput").value;
      const res = this.repo.auth.login(pass);
      const errEl = document.getElementById("adminLoginError");
      if (res.ok) {
        errEl.textContent = "";
        document.getElementById("adminPassInput").value = "";
        this.renderAdminView();
      } else {
        errEl.textContent = res.error;
      }
    });

    document.getElementById("btnLogoutAdmin").addEventListener("click", () => {
      this.repo.auth.logout();
      this.renderAdminView();
    });

    // Formulario de boleta
    document.getElementById("buyerForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const feedback = document.getElementById("buyerFormFeedback");
      try {
        const num = Number(document.getElementById("ticketNumberSelect").value);
        const status = document.getElementById("ticketStatusSelect").value;
        const name = document.getElementById("buyerNameInput").value;
        const phone = document.getElementById("buyerPhoneInput").value;

        this.repo.updateTicket(num, { status, name, phone });
        feedback.textContent = `Número ${String(num).padStart(3, "0")} actualizado correctamente.`;
        this.renderAll();
      } catch (err) {
        feedback.textContent = `Error: ${err.message}`;
      }
    });

    document.getElementById("btnClearTicket").addEventListener("click", () => {
      const feedback = document.getElementById("buyerFormFeedback");
      try {
        const num = Number(document.getElementById("ticketNumberSelect").value);
        this.repo.updateTicket(num, { status: "available", name: "", phone: "" });
        document.getElementById("ticketStatusSelect").value = "available";
        document.getElementById("buyerNameInput").value = "";
        document.getElementById("buyerPhoneInput").value = "";
        feedback.textContent = `Número ${String(num).padStart(3, "0")} liberado (disponible).`;
        this.renderAll();
      } catch (err) {
        feedback.textContent = `Error: ${err.message}`;
      }
    });

    // Sugerencias de ronda futura
    const setSuggestedRound = (offsetMs) => {
      const targetMs = Date.now() + offsetMs;
      const suggestedRound = estimateRoundForTimestamp(targetMs);
      document.getElementById("targetRoundInput").value = suggestedRound;
      const dt = new Date(targetMs);
      const localIso = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      document.getElementById("targetRoundDateInput").value = localIso;
    };

    document.getElementById("btnSuggestRound1m").addEventListener("click", () => setSuggestedRound(60 * 1000));
    document.getElementById("btnSuggestRound5m").addEventListener("click", () => setSuggestedRound(5 * 60 * 1000));
    document.getElementById("btnSuggestRound1h").addEventListener("click", () => setSuggestedRound(60 * 60 * 1000));

    document.getElementById("btnCommitFutureRound").addEventListener("click", () => {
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

    // Cierre definitivo SHA-256 y descarga de comprobante
    document.getElementById("btnCloseLottery").addEventListener("click", async () => {
      try {
        await this.repo.closeAndSealLottery();
        this.renderAll();
      } catch (err) {
        alert(err.message);
      }
    });

    document.getElementById("btnDownloadCommitment").addEventListener("click", () => {
      this._downloadJsonFile(this.repo.buildPublicAuditReceipt(), "rifa-pro-comprobante.json");
    });

    // Demo y restablecimiento
    document.getElementById("btnDemoFillPaid").addEventListener("click", () => {
      try {
        this.repo.fillAllPaidDemo();
        this.renderAll();
      } catch (err) {
        alert(err.message);
      }
    });

    document.getElementById("btnResetDemo").addEventListener("click", () => {
      this.repo.resetDemoState();
      this.renderAll();
      this.animator.drawIdle("LISTO PARA VERIFICAR");
      document.getElementById("revealDigitsDisplay").textContent = "---";
      document.getElementById("revealWinnerName").textContent = "Sin ganador determinado aún";
      document.getElementById("revealStatusLabel").textContent = "ESPERANDO RONDA COMPROMETIDA";
    });

    // Búsqueda privada en administración
    document.getElementById("adminSearchInput").addEventListener("input", (e) => {
      this.adminSearch = e.target.value.trim().toLowerCase();
      this.renderAdminParticipantsTable();
    });

    // Sonido balotera
    document.getElementById("btnToggleSound").addEventListener("click", (e) => {
      const next = !this.animator.soundEnabled;
      this.animator.setSoundEnabled(next);
      e.target.textContent = `Sonido: ${next ? "Activado" : "Desactivado"}`;
    });

    // Ejecutar sorteo drand
    document.getElementById("btnExecuteDrandDraw").addEventListener("click", () => {
      this.executeVerifiedDraw();
    });

    // Acciones de Auditoría Pública
    document.getElementById("btnCopyHash").addEventListener("click", () => {
      const hash = this.repo.getState().listCommitment ? this.repo.getState().listCommitment.listHash : "";
      if (!hash) {
        this._showAuditFeedback("Aún no se ha generado la huella SHA-256 de la lista cerrada.");
        return;
      }
      this._copyText(hash, "Huella SHA-256 copiada al portapapeles.");
    });

    document.getElementById("btnCopyAuditData").addEventListener("click", () => {
      const receipt = this.repo.buildPublicAuditReceipt();
      this._copyText(JSON.stringify(receipt, null, 2), "Datos de auditoría copiados al portapapeles.");
    });

    document.getElementById("btnQueryCommittedRound").addEventListener("click", async () => {
      await this.queryCommittedRoundOnly();
    });

    document.getElementById("btnDownloadAuditReceipt").addEventListener("click", () => {
      this._downloadJsonFile(this.repo.buildPublicAuditReceipt(), "rifa-pro-auditoria.json");
    });

    document.getElementById("btnRecalculateVerify").addEventListener("click", async () => {
      await this.recalculateAndVerifyCurrentState();
    });

    // Verificador Independiente
    document.getElementById("btnLoadCurrentReceiptIntoVerifier").addEventListener("click", () => {
      const receipt = this.repo.buildPublicAuditReceipt();
      document.getElementById("verifierJsonTextarea").value = JSON.stringify(receipt, null, 2);
    });

    document.getElementById("verifierFileInput").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const text = await file.text();
      document.getElementById("verifierJsonTextarea").value = text;
    });

    document.getElementById("btnRunIndependentVerification").addEventListener("click", async () => {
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

    // Suite de Pruebas Obligatorias
    document.getElementById("btnRunAllTests").addEventListener("click", async () => {
      const btn = document.getElementById("btnRunAllTests");
      btn.disabled = true;
      btn.textContent = "Ejecutando pruebas...";
      try {
        const results = await this.testsModule.runMandatoryTestSuite(this.repo);
        this.renderTestsTable(results);
      } finally {
        btn.disabled = false;
        btn.textContent = "Ejecutar las 10 Pruebas Obligatorias";
      }
    });
  }

  _populateTicketSelect() {
    const sel = document.getElementById("ticketNumberSelect");
    sel.innerHTML = "";
    for (let i = 1; i <= LOTTERY_INFO.totalTickets; i++) {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = String(i).padStart(3, "0");
      sel.appendChild(opt);
    }
    sel.addEventListener("change", () => {
      const num = Number(sel.value);
      const t = this.repo.getState().tickets[num - 1];
      if (t) {
        document.getElementById("ticketStatusSelect").value = t.status;
        document.getElementById("buyerNameInput").value = t.name;
        document.getElementById("buyerPhoneInput").value = t.phone;
      }
    });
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
    const names = [
      "Importar drand-client, conectar a Quicknet, consultar ronda exacta y validar beacon",
      "Comprobar que la firma BLS12-381 se verifica correctamente",
      "Comprobar que una firma alterada es rechazada",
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

    // Estado general
    const badge = document.getElementById("headerStatusBadge");
    const statusText = document.getElementById("headerStatusText");
    if (state.isClosed) {
      badge.classList.add("closed");
      statusText.textContent = "Lista Cerrada y Sellada";
    } else {
      badge.classList.remove("closed");
      statusText.textContent = "Lista Abierta";
    }

    document.getElementById("heroDrawDate").textContent = state.lottery.drawDateStatus || "Pendiente de definir";

    // Estadísticas
    const paidTickets = state.tickets.filter((t) => t.status === "paid");
    const pendingTickets = state.tickets.filter((t) => t.status === "pending");
    const availableTickets = state.tickets.filter((t) => t.status === "available");
    const soldCount = paidTickets.length + pendingTickets.length;
    const raisedCop = paidTickets.length * LOTTERY_INFO.ticketPriceCop;
    const pendingCop = pendingTickets.length * LOTTERY_INFO.ticketPriceCop;

    document.getElementById("statSoldCount").textContent = `${soldCount} / 200`;
    document.getElementById("statPaidCount").textContent = `${paidTickets.length} / 200`;
    document.getElementById("statAvailableCount").textContent = String(availableTickets.length);
    document.getElementById("statRaisedAmount").textContent = formatCop(raisedCop);
    document.getElementById("statPendingAmount").textContent = `Por confirmar: ${formatCop(pendingCop)}`;

    this.renderPublicGrid();
    this.renderAdminView();
    this.renderDrawPrecheck();
    this.renderAuditView();
  }

  renderPublicGrid() {
    const state = this.repo.getState();
    const grid = document.getElementById("publicNumbersGrid");
    const banner = document.getElementById("publicWinnerBanner");
    const winnerNum = state.drawResult && state.drawResult.winnerTicket ? state.drawResult.winnerTicket.number : null;

    if (state.drawResult && state.drawResult.winnerTicket) {
      banner.classList.remove("hidden");
      banner.textContent = `Ganador Verificado de Rifa Pro: Número #${state.drawResult.winnerTicket.formattedNumber} — ${state.drawResult.winnerTicket.name} (Ronda drand #${state.drawResult.round}).`;
    } else {
      banner.classList.add("hidden");
      banner.textContent = "";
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
    document.getElementById("adminLoginCard").classList.toggle("hidden", isAuth);
    document.getElementById("adminWorkspace").classList.toggle("hidden", !isAuth);

    if (!isAuth) return;

    document.getElementById("adminChainHashText").textContent = DRAND_QUICKNET_CONFIG.chainHash;

    const locked = Boolean(state.isClosed || state.listCommitment);
    document.getElementById("btnSaveTicket").disabled = locked;
    document.getElementById("btnClearTicket").disabled = locked;
    document.getElementById("btnDemoFillPaid").disabled = locked;
    document.getElementById("btnCommitFutureRound").disabled =
      locked || Boolean(state.futureRoundCommitment && state.futureRoundCommitment.locked);
    document.getElementById("btnCloseLottery").disabled = locked;

    const summaryEl = document.getElementById("roundCommitmentSummary");
    if (state.futureRoundCommitment) {
      const fr = state.futureRoundCommitment;
      const dateStr = fr.estimatedDateIso ? new Date(fr.estimatedDateIso).toLocaleString("es-CO") : "No estimada";
      summaryEl.innerHTML = `
        <div><strong>Ronda Futura Bloqueada:</strong> #${fr.round} (${fr.networkName})</div>
        <div><strong>Fecha/Hora Estimada:</strong> ${dateStr}</div>
        <div><strong>Algoritmo:</strong> <code>${fr.algorithmVersion}</code></div>
      `;
      if (!document.getElementById("targetRoundInput").value) {
        document.getElementById("targetRoundInput").value = fr.round;
      }
    } else {
      summaryEl.textContent = "Sin ronda futura fijada todavía.";
    }

    const hashBox = document.getElementById("closedHashBox");
    if (state.listCommitment && state.listCommitment.listHash) {
      hashBox.classList.remove("hidden");
      document.getElementById("closedSha256Value").textContent = state.listCommitment.listHash;
    } else {
      hashBox.classList.add("hidden");
      document.getElementById("closedSha256Value").textContent = "";
    }

    this.renderAdminParticipantsTable();
  }

  renderAdminParticipantsTable() {
    const state = this.repo.getState();
    const tbody = document.getElementById("adminParticipantsTbody");
    const locked = Boolean(state.isClosed || state.listCommitment);

    const rows = state.tickets.filter((t) => {
      if (!this.adminSearch) return true;
      return (
        t.formattedNumber.includes(this.adminSearch) ||
        String(t.number) === this.adminSearch ||
        (t.name && t.name.toLowerCase().includes(this.adminSearch)) ||
        (t.phone && t.phone.toLowerCase().includes(this.adminSearch)) ||
        t.status.toLowerCase().includes(this.adminSearch)
      );
    });

    const labelMap = {
      available: "Disponible",
      pending: "Pendiente",
      paid: "Pagado"
    };

    tbody.innerHTML = rows
      .map(
        (t) => `
        <tr>
          <td class="mono"><strong>${t.formattedNumber}</strong></td>
          <td><span class="badge ${t.status}">${labelMap[t.status]}</span></td>
          <td>${t.name || "—"}</td>
          <td>${t.phone || "—"}</td>
          <td>
            <button type="button" class="btn btn-outline btn-sm edit-ticket-btn" data-num="${t.number}" ${
          locked ? "disabled" : ""
        }>
              Editar
            </button>
          </td>
        </tr>
      `
      )
      .join("");

    tbody.querySelectorAll(".edit-ticket-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const num = Number(btn.dataset.num);
        const ticket = this.repo.getState().tickets[num - 1];
        document.getElementById("ticketNumberSelect").value = String(num);
        document.getElementById("ticketStatusSelect").value = ticket.status;
        document.getElementById("buyerNameInput").value = ticket.name;
        document.getElementById("buyerPhoneInput").value = ticket.phone;
        document.getElementById("buyerFormFeedback").textContent = `Editando número ${ticket.formattedNumber}.`;
      });
    });
  }

  renderDrawPrecheck() {
    const state = this.repo.getState();
    const box = document.getElementById("drawPrecheckBox");
    const btn = document.getElementById("btnExecuteDrandDraw");

    const committedRound = state.listCommitment
      ? state.listCommitment.committedRound
      : state.futureRoundCommitment
      ? state.futureRoundCommitment.round
      : null;

    const alreadyDrawn = Boolean(state.drawResult && state.drawResult.winnerTicket);

    box.innerHTML = `
      <div><strong>Lista:</strong> ${state.isClosed ? "Cerrada y sellada (SHA-256)" : "Abierta (requiere cierre con 200 pagados)"}</div>
      <div><strong>Ronda comprometida:</strong> ${committedRound ? `#${committedRound}` : "No fijada"}</div>
      <div><strong>Estado del sorteo:</strong> ${alreadyDrawn ? "Ejecutado y registrado (bloqueado)" : "Pendiente"}</div>
    `;

    btn.disabled = !state.isClosed || !committedRound || alreadyDrawn;
  }

  renderAuditView() {
    const state = this.repo.getState();
    const commitment = state.listCommitment;
    const futureRound = state.futureRoundCommitment;
    const draw = state.drawResult;

    const committedRound = commitment
      ? commitment.committedRound
      : futureRound
      ? futureRound.round
      : null;

    const estDateIso = commitment
      ? commitment.estimatedRoundDateIso
      : futureRound
      ? futureRound.estimatedDateIso
      : committedRound
      ? new Date(estimateTimestampForRound(committedRound)).toISOString()
      : null;

    document.getElementById("auditListState").textContent = state.isClosed ? "Cerrada" : "Abierta";
    document.getElementById("auditCommitmentState").textContent = commitment ? "Confirmado" : "Pendiente";
    document.getElementById("auditListHash").textContent = commitment ? commitment.listHash : "No generado";
    document.getElementById("auditEligibleCount").textContent = String(
      commitment ? commitment.eligibleCount : state.tickets.filter((t) => t.status === "paid").length
    );
    document.getElementById("auditNetworkName").textContent = `${DRAND_QUICKNET_CONFIG.networkName} (apiVersion: ${DRAND_QUICKNET_CONFIG.apiVersion})`;
    document.getElementById("auditChainHash").textContent = DRAND_QUICKNET_CONFIG.chainHash;
    document.getElementById("auditCommittedRound").textContent = committedRound ? `#${committedRound}` : "No fijada";
    document.getElementById("auditRoundDate").textContent = estDateIso
      ? new Date(estDateIso).toLocaleString("es-CO")
      : "Pendiente";

    if (draw && draw.verified) {
      document.getElementById("auditVerificationStatus").textContent = "Verificada criptográficamente (BLS12-381)";
      document.getElementById("auditCalculationResult").textContent =
        `Índice elegible: ${draw.calculation.winnerIndex} | Contador rechazo: ${draw.calculation.counter} | Algoritmo: ${draw.calculation.algorithmVersion}`;
      document.getElementById("auditSignature").textContent = draw.signature;
      document.getElementById("auditRandomness").textContent = draw.randomness;
      document.getElementById("auditWinnerNumber").textContent =
        `#${draw.winnerTicket.formattedNumber} — ${draw.winnerTicket.name}`;
    } else {
      document.getElementById("auditVerificationStatus").textContent = "Pendiente de consulta o sorteo";
      document.getElementById("auditCalculationResult").textContent = "Sin ejecutar";
      document.getElementById("auditSignature").textContent = "No disponible";
      document.getElementById("auditRandomness").textContent = "No disponible";
      document.getElementById("auditWinnerNumber").textContent = "---";
    }
  }

  async executeVerifiedDraw() {
    const errBanner = document.getElementById("drawErrorBanner");
    const logEl = document.getElementById("drawExecutionLog");
    errBanner.classList.add("hidden");
    errBanner.textContent = "";

    const state = this.repo.getState();
    if (!state.isClosed || !state.listCommitment) {
      errBanner.classList.remove("hidden");
      errBanner.textContent = "La lista debe cerrarse primero con los 200 números pagados y su compromiso SHA-256.";
      return;
    }
    if (state.drawResult && state.drawResult.winnerTicket) {
      errBanner.classList.remove("hidden");
      errBanner.textContent = "Este sorteo ya fue ejecutado y no puede repetirse.";
      return;
    }

    const committedRound = Number(state.listCommitment.committedRound);

    try {
      logEl.textContent = `Consultando y verificando firma BLS12-381 de la ronda #${committedRound} en Quicknet...`;
      const verifiedBeacon = await this.verifier.fetchAndVerifyExactRound(committedRound);

      const recomputed = await computeListSha256(state.tickets);
      if (recomputed.hashHex !== state.listCommitment.listHash) {
        throw new Error(
          "La huella SHA-256 actual de la lista no coincide con el compromiso sellado al cierre. Sorteo detenido."
        );
      }

      const calc = await deriveUnbiasedWinnerIndex({
        listHash: state.listCommitment.listHash,
        chainHash: DRAND_QUICKNET_CONFIG.chainHash,
        round: committedRound,
        randomness: verifiedBeacon.randomness,
        eligibleCount: recomputed.eligibleList.length
      });

      const winnerTicket = recomputed.eligibleList[calc.winnerIndex];
      if (!winnerTicket) {
        throw new Error("El índice derivado no corresponde a un participante elegible.");
      }

      this.repo.recordVerifiedDrawResult({
        ...verifiedBeacon,
        calculation: calc,
        winnerTicket
      });

      document.getElementById("revealStatusLabel").textContent = `GANADOR VERIFICADO • RONDA #${committedRound}`;
      document.getElementById("revealWinnerName").textContent = `${winnerTicket.name} (#${winnerTicket.formattedNumber})`;

      await this.animator.revealVerifiedWinner(winnerTicket.formattedNumber, ({ digits }) => {
        document.getElementById("revealDigitsDisplay").textContent = digits;
      });

      logEl.textContent =
        `Sorteo verificado y completado.
` +
        `• Ronda: #${committedRound}
` +
        `• Ganador: #${winnerTicket.formattedNumber} (${winnerTicket.name})
` +
        `• Derivación: ${calc.algorithmVersion} (índice ${calc.winnerIndex}, contador ${calc.counter})
` +
        `• Hash lista: ${state.listCommitment.listHash}`;

      this.renderAll();
    } catch (err) {
      errBanner.classList.remove("hidden");
      errBanner.textContent = `${err.category ? `[${err.category}] ` : ""}${err.message}`;
      logEl.textContent = "Sorteo detenido por error de red, ronda no disponible o verificación criptográfica.";
    }
  }

  async queryCommittedRoundOnly() {
    const state = this.repo.getState();
    const round = state.listCommitment
      ? state.listCommitment.committedRound
      : state.futureRoundCommitment
      ? state.futureRoundCommitment.round
      : null;

    if (!round) {
      this._showAuditFeedback("No hay ninguna ronda comprometida fijada para consultar.");
      return;
    }

    try {
      this._showAuditFeedback(`Consultando ronda #${round} en drand Quicknet...`);
      const beacon = await this.verifier.fetchAndVerifyExactRound(Number(round));
      document.getElementById("auditVerificationStatus").textContent =
        `Beacon #${beacon.round} verificado (${new Date(beacon.verifiedAt).toLocaleTimeString("es-CO")})`;
      document.getElementById("auditSignature").textContent = beacon.signature;
      document.getElementById("auditRandomness").textContent = beacon.randomness;
      this._showAuditFeedback(`Ronda #${beacon.round} consultada y verificada criptográficamente.`);
    } catch (err) {
      this._showAuditFeedback(`Error al consultar ronda #${round}: ${err.message}`);
    }
  }

  async recalculateAndVerifyCurrentState() {
    const state = this.repo.getState();
    if (!state.listCommitment || !state.drawResult || !state.drawResult.randomness) {
      this._showAuditFeedback("Aún no existe un cierre SHA-256 y un beacon verificado para recalcular.");
      return;
    }

    try {
      const recomputed = await computeListSha256(state.tickets);
      const hashOk = recomputed.hashHex === state.listCommitment.listHash;
      const calc = await deriveUnbiasedWinnerIndex({
        listHash: recomputed.hashHex,
        chainHash: DRAND_QUICKNET_CONFIG.chainHash,
        round: Number(state.drawResult.round),
        randomness: state.drawResult.randomness,
        eligibleCount: recomputed.eligibleList.length
      });
      const expected = recomputed.eligibleList[calc.winnerIndex];
      const matchesRecorded =
        expected &&
        state.drawResult.winnerTicket &&
        expected.number === state.drawResult.winnerTicket.number;

      this._showAuditFeedback(
        hashOk && matchesRecorded
          ? `Recálculo verificado: coincide exactamente con el ganador #${expected.formattedNumber} (${expected.name}).`
          : `Atención: discrepancia detectada en recálculo (hashOk=${hashOk}, matchesRecorded=${matchesRecorded}).`
      );
    } catch (err) {
      this._showAuditFeedback(`Error al recalcular: ${err.message}`);
    }
  }

  _showAuditFeedback(msg) {
    const el = document.getElementById("auditFeedbackBanner");
    el.classList.remove("hidden");
    el.textContent = msg;
  }

  _copyText(text, successMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => this._showAuditFeedback(successMsg),
        () => this._fallbackCopy(text, successMsg)
      );
    } else {
      this._fallbackCopy(text, successMsg);
    }
  }

  _fallbackCopy(text, successMsg) {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    this._showAuditFeedback(successMsg);
  }

  _downloadJsonFile(dataObj, filename) {
    const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  window.rifaApp = new RifaAppController();
});
