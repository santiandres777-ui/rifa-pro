// Almacenamiento persistente y autenticación de RIFA PRO

export const LOTTERY_INFO = {
  title: "RIFA PRO",
  subtitle: "Formación Profesional",
  prize: "$1.000.000 COP",
  ticketPriceCop: 25000,
  totalTickets: 200,
  storageKey: "rifa_pro_state_v1",
  adminPin: "2026"
};

function padTicketNumber(num, total = LOTTERY_INFO.totalTickets) {
  const width = Math.max(2, String(Math.max(1, Number(total) || 200)).length);
  return String(num).padStart(width, "0");
}

function createInitialTickets(count = LOTTERY_INFO.totalTickets) {
  const total = Math.max(1, Math.min(5000, Number(count) || 200));
  const tickets = [];
  for (let i = 1; i <= total; i++) {
    tickets.push({
      number: i,
      formattedNumber: padTicketNumber(i, total),
      status: "available",
      name: "",
      phone: ""
    });
  }
  return tickets;
}

export class LocalStorageAdapter {
  constructor(key = LOTTERY_INFO.storageKey) {
    this.key = key;
  }

  loadState() {
    try {
      const raw = localStorage.getItem(this.key);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  saveState(state) {
    try {
      localStorage.setItem(this.key, JSON.stringify(state));
    } catch {
      // Ignorar errores de cuota de almacenamiento
    }
    return state;
  }

  clearState() {
    try {
      localStorage.removeItem(this.key);
    } catch {
      // Ignorar errores
    }
  }
}

export class AdminAuthManager {
  constructor(pin = LOTTERY_INFO.adminPin) {
    this.pin = pin;
    this._authenticated = false;
  }

  isAuthenticated() {
    return Boolean(this._authenticated);
  }

  login(inputPin) {
    if (String(inputPin || "").trim() === String(this.pin)) {
      this._authenticated = true;
      return { ok: true };
    }
    return { ok: false, error: "PIN administrativo incorrecto." };
  }

  logout() {
    this._authenticated = false;
  }
}

export class RifaRepository {
  constructor(storage = new LocalStorageAdapter()) {
    this.storage = storage;
    this.auth = new AdminAuthManager();
    this._state = this._loadOrInitialize();
  }

  _normalizeState(raw) {
    const baseLottery = {
      title: LOTTERY_INFO.title,
      subtitle: LOTTERY_INFO.subtitle,
      prize: LOTTERY_INFO.prize,
      ticketPriceCop: LOTTERY_INFO.ticketPriceCop,
      totalTickets: LOTTERY_INFO.totalTickets,
      drawDateStatus: "Pendiente de definir"
    };

    const lottery = {
      ...baseLottery,
      ...(raw && raw.lottery ? raw.lottery : {})
    };

    const configuredTotal = Math.max(
      1,
      Math.min(5000, Number(lottery.totalTickets || (raw && Array.isArray(raw.tickets) ? raw.tickets.length : 0) || LOTTERY_INFO.totalTickets))
    );
    lottery.totalTickets = configuredTotal;
    lottery.ticketPriceCop = Math.max(0, Number(lottery.ticketPriceCop ?? LOTTERY_INFO.ticketPriceCop));
    lottery.prize = String(lottery.prize ?? LOTTERY_INFO.prize).trim() || LOTTERY_INFO.prize;

    const rawTickets = Array.isArray(raw && raw.tickets) ? raw.tickets : [];
    const tickets = [];
    for (let i = 1; i <= configuredTotal; i++) {
      const existing = rawTickets.find((t) => Number(t && t.number) === i) || rawTickets[i - 1];
      const status = existing && ["available", "pending", "paid"].includes(existing.status)
        ? existing.status
        : "available";
      tickets.push({
        number: i,
        formattedNumber: padTicketNumber(i, configuredTotal),
        status,
        name: existing && existing.name ? String(existing.name).trim() : "",
        phone: existing && existing.phone ? String(existing.phone).trim() : ""
      });
    }

    return {
      lottery,
      tickets,
      isClosed: Boolean(raw && raw.isClosed),
      futureRoundCommitment: raw && raw.futureRoundCommitment ? raw.futureRoundCommitment : null,
      listCommitment: raw && raw.listCommitment ? raw.listCommitment : null,
      drawResult: raw && raw.drawResult ? raw.drawResult : null
    };
  }

  _loadOrInitialize() {
    const saved = typeof this.storage.loadState === "function" ? this.storage.loadState() : null;
    const normalized = this._normalizeState(saved);
    if (!saved && typeof this.storage.saveState === "function") {
      this.storage.saveState(normalized);
    }
    return normalized;
  }

  _persist() {
    if (typeof this.storage.saveState === "function") {
      this.storage.saveState(this._state);
    }
  }

  getState() {
    return this._state;
  }

  configureLotterySettings({ prize, ticketPriceCop, totalTickets }) {
    if (this._state.isClosed || this._state.listCommitment) {
      throw new Error("No se puede modificar la configuración después de cerrar y sellar la lista.");
    }

    const nextPrize = String(prize ?? "").trim();
    if (!nextPrize) {
      throw new Error("Debes indicar un premio válido.");
    }

    const nextPrice = Number(ticketPriceCop);
    if (!Number.isFinite(nextPrice) || nextPrice < 0) {
      throw new Error("El precio de la boleta debe ser un número válido mayor o igual a 0.");
    }

    const nextTotal = Number(totalTickets);
    if (!Number.isInteger(nextTotal) || nextTotal < 1 || nextTotal > 5000) {
      throw new Error("La cantidad de participantes debe ser un número entero entre 1 y 5000.");
    }

    const previousTickets = this._state.tickets || [];
    const nextTickets = [];
    for (let i = 1; i <= nextTotal; i++) {
      const prev = previousTickets.find((t) => Number(t.number) === i);
      nextTickets.push({
        number: i,
        formattedNumber: padTicketNumber(i, nextTotal),
        status: prev && ["available", "pending", "paid"].includes(prev.status) ? prev.status : "available",
        name: prev ? prev.name : "",
        phone: prev ? prev.phone : ""
      });
    }

    this._state.lottery = {
      ...this._state.lottery,
      prize: nextPrize,
      ticketPriceCop: nextPrice,
      totalTickets: nextTotal
    };
    this._state.tickets = nextTickets;
    this._state.drawResult = null;
    this._persist();
    return this._state;
  }

  updateTicket(number, { status, name = "", phone = "" }) {
    if (this._state.isClosed || this._state.listCommitment) {
      throw new Error("La rifa ya está cerrada y sellada; no se permiten cambios.");
    }
    const total = this._state.tickets.length;
    const num = Number(number);
    if (!Number.isInteger(num) || num < 1 || num > total) {
      throw new Error(`Número fuera de rango (1 a ${total}).`);
    }
    if (!["available", "pending", "paid"].includes(status)) {
      throw new Error("Estado de boleta inválido.");
    }

    const cleanName = status === "available" ? "" : String(name || "").trim();
    const cleanPhone = status === "available" ? "" : String(phone || "").trim();

    this._state.tickets[num - 1] = {
      number: num,
      formattedNumber: padTicketNumber(num, total),
      status,
      name: cleanName,
      phone: cleanPhone
    };
    this._persist();
    return this._state.tickets[num - 1];
  }

  commitFutureRound(roundNumber, customTimestampMs = null) {
    if (this._state.isClosed || this._state.listCommitment) {
      throw new Error("No se puede fijar ronda después de cerrar la lista.");
    }
    const r = Number(roundNumber);
    if (!Number.isInteger(r) || r < 1) {
      throw new Error("Debes ingresar un número de ronda válido.");
    }
    this._state.futureRoundCommitment = {
      round: r,
      locked: true,
      estimatedDateIso: customTimestampMs ? new Date(customTimestampMs).toISOString() : new Date().toISOString(),
      networkName: this._state.lottery.networkName || "RIFA PRO Local CSPRNG",
      algorithmVersion: "csprng-rejection-sha256-v1"
    };
    this._persist();
    return this._state.futureRoundCommitment;
  }

  async closeAndSealLottery() {
    if (this._state.isClosed && this._state.listCommitment) {
      return this._state.listCommitment;
    }
    if (!this._state.futureRoundCommitment || !this._state.futureRoundCommitment.round) {
      throw new Error("Primero debes fijar una ronda futura antes de cerrar y sellar la lista.");
    }
    const unpaid = this._state.tickets.filter((t) => t.status !== "paid");
    if (unpaid.length > 0) {
      throw new Error(`Faltan ${unpaid.length} boletas por marcar como Pagado para cerrar oficialmente.`);
    }

    const eligibleList = this._state.tickets.filter((t) => t.status === "paid");
    const canonical = JSON.stringify(
      eligibleList.map((t) => ({ number: t.number, name: t.name }))
    );
    const digestBuf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
    const listHash = Array.from(new Uint8Array(digestBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    this._state.isClosed = true;
    this._state.listCommitment = {
      listHash,
      eligibleCount: eligibleList.length,
      committedRound: Number(this._state.futureRoundCommitment.round),
      chainHash: "local-csprng-sha256-v1",
      algorithmVersion: "csprng-rejection-sha256-v1",
      sealedAt: new Date().toISOString()
    };
    this._persist();
    return this._state.listCommitment;
  }

  recordVerifiedDrawResult(drawResult) {
    if (this._state.drawResult && this._state.drawResult.winnerTicket) {
      throw new Error("El sorteo ya fue ejecutado y registrado; no se permite volver a sortear.");
    }
    this._state.drawResult = drawResult;
    this._persist();
    return this._state.drawResult;
  }

  fillAllPaidDemo() {
    if (this._state.isClosed || this._state.listCommitment) {
      throw new Error("La lista ya está cerrada.");
    }
    const total = this._state.tickets.length;
    this._state.tickets = this._state.tickets.map((t, idx) => ({
      number: idx + 1,
      formattedNumber: padTicketNumber(idx + 1, total),
      status: "paid",
      name: t.name || `Participante ${idx + 1}`,
      phone: t.phone || `+57 300 000 ${String(idx + 1).padStart(4, "0")}`
    }));
    this._persist();
  }

  resetDemoState() {
    this._state = this._normalizeState({
      lottery: {
        ...this._state.lottery,
        drawDateStatus: "Pendiente de definir"
      },
      tickets: createInitialTickets(this._state.lottery.totalTickets || LOTTERY_INFO.totalTickets),
      isClosed: false,
      futureRoundCommitment: null,
      listCommitment: null,
      drawResult: null
    });
    this._persist();
  }

  buildPublicAuditReceipt() {
    const eligibleList = this._state.tickets
      .filter((t) => t.status === "paid")
      .map((t) => ({
        number: t.number,
        formattedNumber: t.formattedNumber,
        name: t.name
      }));

    return {
      app: LOTTERY_INFO.title,
      prize: this._state.lottery.prize,
      ticketPriceCop: this._state.lottery.ticketPriceCop,
      totalTickets: this._state.lottery.totalTickets,
      chainHash: this._state.listCommitment ? this._state.listCommitment.chainHash : "local-csprng-sha256-v1",
      committedRound: this._state.listCommitment
        ? this._state.listCommitment.committedRound
        : this._state.futureRoundCommitment
        ? this._state.futureRoundCommitment.round
        : null,
      eligibleCount: eligibleList.length,
      listHash: this._state.listCommitment ? this._state.listCommitment.listHash : null,
      eligibleList,
      verification: this._state.drawResult
        ? {
            randomness: this._state.drawResult.randomness,
            signature: this._state.drawResult.signature,
            winnerNumber: this._state.drawResult.winnerTicket ? this._state.drawResult.winnerTicket.number : null
          }
        : null
    };
  }
}
