// Persistencia en localStorage, autenticación administrativa y gestión de compromiso / sorteo

import { DRAND_QUICKNET_CONFIG, estimateTimestampForRound } from "./drand-verifier.js";
import { ALGORITHM_VERSION, computeListSha256 } from "./draw-engine.js";

export const LOTTERY_INFO = Object.freeze({
  id: "RIFA-PRO-FORMACION-PROFESIONAL-200",
  name: "Rifa Pro – Formación Profesional",
  prizeCop: 1000000,
  ticketPriceCop: 25000,
  totalTickets: 200,
  drawDateStatus: "Pendiente de definir"
});

export const STORAGE_KEY = "rifa_pro_state_v1";
const ADMIN_PASSCODE = "admin2026";

export function createInitialTickets() {
  const list = [];
  for (let i = 1; i <= LOTTERY_INFO.totalTickets; i++) {
    list.push({
      number: i,
      formattedNumber: String(i).padStart(3, "0"),
      status: "available", // available | pending | paid
      name: "",
      phone: "",
      updatedAt: null
    });
  }
  return list;
}

export function createInitialState() {
  return {
    lottery: { ...LOTTERY_INFO },
    tickets: createInitialTickets(),
    isClosed: false,
    closedAt: null,
    listCommitment: null, // { listHash, eligibleCount, canonicalPayload, closedAt, committedRound, chainHash, networkName, algorithmVersion }
    futureRoundCommitment: null, // { networkName, apiVersion, chainHash, round, estimatedTimestampMs, estimatedDateIso, algorithmVersion, lockedAt }
    drawResult: null // { round, chainHash, networkName, signature, randomness, verified, verifiedAt, calculation, winnerTicket, executedAt }
  };
}

export class LocalStorageAdapter {
  constructor(storageKey = STORAGE_KEY) {
    this.storageKey = storageKey;
  }

  loadState() {
    try {
      const raw = window.localStorage.getItem(this.storageKey);
      if (!raw) return createInitialState();
      const parsed = JSON.parse(raw);
      return this._normalizeState(parsed);
    } catch {
      return createInitialState();
    }
  }

  saveState(state) {
    const normalized = this._normalizeState(state);
    window.localStorage.setItem(this.storageKey, JSON.stringify(normalized));
    return normalized;
  }

  clearState() {
    window.localStorage.removeItem(this.storageKey);
  }

  _normalizeState(raw) {
    const base = createInitialState();
    if (!raw || typeof raw !== "object") return base;

    const normalizedTickets = createInitialTickets();
    if (Array.isArray(raw.tickets)) {
      for (const item of raw.tickets) {
        const num = Number(item && item.number);
        if (Number.isInteger(num) && num >= 1 && num <= LOTTERY_INFO.totalTickets) {
          const validStatus = ["available", "pending", "paid"].includes(item.status) ? item.status : "available";
          normalizedTickets[num - 1] = {
            number: num,
            formattedNumber: String(num).padStart(3, "0"),
            status: validStatus,
            name: typeof item.name === "string" ? item.name : "",
            phone: typeof item.phone === "string" ? item.phone : "",
            updatedAt: item.updatedAt || null
          };
        }
      }
    }

    return {
      lottery: {
        ...base.lottery,
        ...(raw.lottery && typeof raw.lottery === "object" ? raw.lottery : {})
      },
      tickets: normalizedTickets,
      isClosed: Boolean(raw.isClosed),
      closedAt: raw.closedAt || null,
      listCommitment: raw.listCommitment || null,
      futureRoundCommitment: raw.futureRoundCommitment || null,
      drawResult: raw.drawResult || null
    };
  }
}

export class LocalAuthAdapter {
  constructor(passcode = ADMIN_PASSCODE) {
    this.passcode = passcode;
    this._authenticated = false;
  }

  login(password) {
    if (String(password || "") === this.passcode) {
      this._authenticated = true;
      return { ok: true };
    }
    return { ok: false, error: "Clave administrativa incorrecta." };
  }

  logout() {
    this._authenticated = false;
  }

  isAuthenticated() {
    return this._authenticated;
  }
}

export class RifaRepository {
  constructor(storageAdapter = new LocalStorageAdapter(), authAdapter = new LocalAuthAdapter()) {
    this.storage = storageAdapter;
    this.auth = authAdapter;
    this.state = this.storage.loadState();
  }

  getState() {
    return this.state;
  }

  _persist() {
    this.state = this.storage.saveState(this.state);
    return this.state;
  }

  updateTicket(number, { status, name, phone }) {
    if (this.state.isClosed || this.state.listCommitment) {
      throw new Error("La rifa ya fue cerrada y sellada con SHA-256. No se permiten modificaciones.");
    }

    const num = Number(number);
    if (!Number.isInteger(num) || num < 1 || num > LOTTERY_INFO.totalTickets) {
      throw new Error("El número debe estar entre 001 y 200.");
    }

    if (!["available", "pending", "paid"].includes(status)) {
      throw new Error("Estado de boleta no válido.");
    }

    const cleanName = String(name || "").trim();
    const cleanPhone = String(phone || "").trim();

    if (status !== "available" && cleanName.length === 0) {
      throw new Error("Debes registrar el nombre del comprador para marcar el número como pendiente o pagado.");
    }

    const targetIndex = num - 1;
    if (status === "available") {
      this.state.tickets[targetIndex] = {
        number: num,
        formattedNumber: String(num).padStart(3, "0"),
        status: "available",
        name: "",
        phone: "",
        updatedAt: new Date().toISOString()
      };
    } else {
      this.state.tickets[targetIndex] = {
        number: num,
        formattedNumber: String(num).padStart(3, "0"),
        status,
        name: cleanName,
        phone: cleanPhone,
        updatedAt: new Date().toISOString()
      };
    }

    return this._persist();
  }

  commitFutureRound(roundNumber, customTimestampMs = null) {
    if (this.state.isClosed || this.state.listCommitment) {
      throw new Error("La lista ya está cerrada; no se puede modificar la ronda comprometida.");
    }
    if (this.state.futureRoundCommitment && this.state.futureRoundCommitment.locked) {
      throw new Error("La ronda futura de drand ya fue fijada y bloqueada previamente.");
    }

    const r = Number(roundNumber);
    if (!Number.isInteger(r) || r < 1) {
      throw new Error("Debes ingresar un número entero válido de ronda futura de drand.");
    }

    const estMs = customTimestampMs ? Number(customTimestampMs) : estimateTimestampForRound(r);
    const estIso = estMs ? new Date(estMs).toISOString() : null;

    this.state.futureRoundCommitment = {
      networkName: DRAND_QUICKNET_CONFIG.networkName,
      apiVersion: DRAND_QUICKNET_CONFIG.apiVersion,
      chainHash: DRAND_QUICKNET_CONFIG.chainHash,
      round: r,
      estimatedTimestampMs: estMs,
      estimatedDateIso: estIso,
      algorithmVersion: ALGORITHM_VERSION,
      locked: true,
      lockedAt: new Date().toISOString()
    };

    return this._persist();
  }

  async closeAndSealLottery() {
    if (this.state.isClosed && this.state.listCommitment) {
      throw new Error("La rifa ya se encuentra cerrada y sellada.");
    }

    const paidCount = this.state.tickets.filter((t) => t.status === "paid").length;
    if (paidCount !== LOTTERY_INFO.totalTickets) {
      throw new Error(
        `Solo se puede cerrar la lista cuando los ${LOTTERY_INFO.totalTickets} números estén pagados. Actualmente hay ${paidCount} pagados.`
      );
    }

    if (!this.state.futureRoundCommitment || !Number.isInteger(Number(this.state.futureRoundCommitment.round))) {
      throw new Error("Debes fijar una ronda futura de drand Quicknet antes de cerrar definitivamente la rifa.");
    }

    const { hashHex, eligibleList } = await computeListSha256(this.state.tickets);
    const closedAt = new Date().toISOString();
    const round = Number(this.state.futureRoundCommitment.round);

    this.state.isClosed = true;
    this.state.closedAt = closedAt;
    this.state.listCommitment = {
      lotteryId: this.state.lottery.id,
      lotteryName: this.state.lottery.name,
      listHash: hashHex,
      eligibleCount: eligibleList.length,
      eligibleNumbers: eligibleList.map((x) => x.number),
      committedRound: round,
      estimatedRoundDateIso: this.state.futureRoundCommitment.estimatedDateIso || null,
      chainHash: DRAND_QUICKNET_CONFIG.chainHash,
      networkName: DRAND_QUICKNET_CONFIG.networkName,
      apiVersion: DRAND_QUICKNET_CONFIG.apiVersion,
      algorithmVersion: ALGORITHM_VERSION,
      closedAt
    };

    return this._persist();
  }

  recordVerifiedDrawResult(drawPayload) {
    if (!this.state.isClosed || !this.state.listCommitment) {
      throw new Error("La lista debe estar cerrada y comprometida con SHA-256 antes de ejecutar el sorteo.");
    }
    if (this.state.drawResult && this.state.drawResult.winnerTicket) {
      throw new Error("El sorteo ya fue ejecutado y registrado. No se permite volver a sortear.");
    }

    this.state.drawResult = {
      ...drawPayload,
      executedAt: new Date().toISOString()
    };
    this.state.lottery = {
      ...this.state.lottery,
      drawDateStatus: new Date().toLocaleString("es-CO")
    };

    return this._persist();
  }

  fillAllPaidDemo() {
    if (this.state.isClosed) {
      throw new Error("La lista ya está cerrada.");
    }
    this.state.tickets = this.state.tickets.map((t) => ({
      number: t.number,
      formattedNumber: t.formattedNumber,
      status: "paid",
      name: `Participante Oficial ${t.formattedNumber}`,
      phone: `+57 300 000 ${String(1000 + t.number).padStart(4, "0")}`,
      updatedAt: new Date().toISOString()
    }));
    return this._persist();
  }

  resetDemoState() {
    this.state = createInitialState();
    this.storage.saveState(this.state);
    return this.state;
  }

  buildPublicAuditReceipt() {
    const commitment = this.state.listCommitment;
    const futureRound = this.state.futureRoundCommitment;
    const draw = this.state.drawResult;

    const eligibleTickets = this.state.tickets
      .filter((t) => t.status === "paid" && String(t.name || "").trim().length > 0)
      .sort((a, b) => a.number - b.number)
      .map((t) => ({
        number: t.number,
        name: String(t.name).trim()
      }));

    return {
      schema: "RIFAPRO-AUDIT-RECEIPT-v1",
      lotteryId: this.state.lottery.id,
      lotteryName: this.state.lottery.name,
      prizeCop: this.state.lottery.prizeCop,
      ticketPriceCop: this.state.lottery.ticketPriceCop,
      listState: this.state.isClosed ? "cerrada" : "abierta",
      commitmentState: commitment ? "confirmado" : "pendiente",
      closedAt: this.state.closedAt,
      listHash: commitment ? commitment.listHash : null,
      eligibleCount: commitment ? commitment.eligibleCount : eligibleTickets.length,
      eligibleList: eligibleTickets,
      networkName: DRAND_QUICKNET_CONFIG.networkName,
      apiVersion: DRAND_QUICKNET_CONFIG.apiVersion,
      chainHash: DRAND_QUICKNET_CONFIG.chainHash,
      committedRound: commitment
        ? commitment.committedRound
        : futureRound
        ? Number(futureRound.round)
        : null,
      estimatedRoundDateIso: commitment
        ? commitment.estimatedRoundDateIso
        : futureRound
        ? futureRound.estimatedDateIso
        : null,
      algorithmVersion: commitment
        ? commitment.algorithmVersion
        : futureRound
        ? futureRound.algorithmVersion
        : ALGORITHM_VERSION,
      verification: draw
        ? {
            verified: Boolean(draw.verified),
            round: draw.round,
            signature: draw.signature,
            randomness: draw.randomness,
            verifiedAt: draw.verifiedAt,
            calculation: draw.calculation,
            winnerNumber: draw.winnerTicket ? draw.winnerTicket.number : null,
            winnerFormattedNumber: draw.winnerTicket ? draw.winnerTicket.formattedNumber : null,
            winnerName: draw.winnerTicket ? draw.winnerTicket.name : null
          }
        : null
    };
  }
}
