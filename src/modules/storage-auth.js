// Persistencia en localStorage, autenticación administrativa, carga masiva e historial de rifas

import { DRAND_QUICKNET_CONFIG, estimateTimestampForRound } from "./drand-verifier.js";
import { computeListSha256, sha256Hex } from "./draw-engine.js";

export const STORAGE_KEY = "rifa_pro_state_v1";
export const HISTORY_STORAGE_KEY = "rifa_pro_history_v1";
export const MIN_TICKETS = 2;
export const MAX_TICKETS = 5000;

const DEFAULT_ADMIN_PIN_SHA256 = "158a323a7ba44870f23d96f1516dd70aa48e9a72db4ebb026b0a89e212a208ab";

export const LOTTERY_INFO = Object.freeze({
  prize: "$1.000.000 COP",
  ticketPriceCop: 25000,
  totalTickets: 200
});

function normalizeStatusToken(rawStatus) {
  const s = String(rawStatus ?? "").trim().toLowerCase();
  if (["paid", "pagado", "pagada", "pago"].includes(s)) return "paid";
  if (["pending", "pendiente", "apartado", "reservado", "por confirmar"].includes(s)) return "pending";
  if (["available", "disponible", "libre", "vacio", "vacío"].includes(s)) return "available";
  return null;
}

function createInitialTickets(totalTickets = LOTTERY_INFO.totalTickets) {
  const count = Math.max(MIN_TICKETS, Math.min(MAX_TICKETS, Math.floor(Number(totalTickets) || LOTTERY_INFO.totalTickets)));
  const tickets = [];
  for (let i = 1; i <= count; i++) {
    tickets.push({
      number: i,
      status: "available",
      name: "",
      phone: ""
    });
  }
  return tickets;
}

function createDefaultState() {
  return {
    version: 1,
    lottery: {
      prize: LOTTERY_INFO.prize,
      ticketPriceCop: LOTTERY_INFO.ticketPriceCop,
      totalTickets: LOTTERY_INFO.totalTickets
    },
    tickets: createInitialTickets(LOTTERY_INFO.totalTickets),
    isClosed: false,
    committedRound: null,
    listCommitment: null,
    drawResult: null
  };
}

class AdminAuthController {
  constructor() {
    this._authenticated = false;
  }

  isAuthenticated() {
    return this._authenticated;
  }

  async login(pinInput) {
    const clean = String(pinInput ?? "");
    if (!clean) {
      return { ok: false, error: "Debes ingresar tu clave de administrador." };
    }
    const inputDigest = (await sha256Hex(clean)).toLowerCase();
    const envPin =
      typeof import.meta !== "undefined" &&
      import.meta.env &&
      typeof import.meta.env.VITE_ADMIN_PIN === "string" &&
      import.meta.env.VITE_ADMIN_PIN.length > 0
        ? import.meta.env.VITE_ADMIN_PIN
        : null;

    const expectedDigest = envPin
      ? (await sha256Hex(envPin)).toLowerCase()
      : DEFAULT_ADMIN_PIN_SHA256.toLowerCase();

    if (inputDigest === expectedDigest) {
      this._authenticated = true;
      return { ok: true };
    }
    return { ok: false, error: "Clave de administrador incorrecta." };
  }

  logout() {
    this._authenticated = false;
  }
}

export class RifaRepository {
  constructor(storageKey = STORAGE_KEY, historyKey = HISTORY_STORAGE_KEY) {
    this.storageKey = storageKey;
    this.historyKey = historyKey;
    this.auth = new AdminAuthController();
    this._state = this._load();
    this._history = this._loadHistory();
    this._save();
  }

  _load() {
    if (typeof window === "undefined" || !window.localStorage) {
      return createDefaultState();
    }
    try {
      const raw = window.localStorage.getItem(this.storageKey);
      if (!raw) return createDefaultState();
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.tickets) || parsed.tickets.length < MIN_TICKETS) {
        return createDefaultState();
      }
      const totalTickets = Math.min(MAX_TICKETS, parsed.tickets.length);
      const prize = String(parsed.lottery?.prize || LOTTERY_INFO.prize);
      const ticketPriceCop = Math.max(1, Number(parsed.lottery?.ticketPriceCop || LOTTERY_INFO.ticketPriceCop));

      return {
        version: 1,
        lottery: {
          prize,
          ticketPriceCop,
          totalTickets
        },
        tickets: parsed.tickets.slice(0, totalTickets).map((t, idx) => ({
          number: idx + 1,
          status: ["available", "pending", "paid"].includes(t?.status) ? t.status : "available",
          name: String(t?.name || ""),
          phone: String(t?.phone || "")
        })),
        isClosed: Boolean(parsed.isClosed),
        committedRound: parsed.committedRound || null,
        listCommitment: parsed.listCommitment || null,
        drawResult: parsed.drawResult || null
      };
    } catch {
      return createDefaultState();
    }
  }

  _loadHistory() {
    if (typeof window === "undefined" || !window.localStorage) return [];
    try {
      const raw = window.localStorage.getItem(this.historyKey);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.slice(0, 30) : [];
    } catch {
      return [];
    }
  }

  _save() {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(this.storageKey, JSON.stringify(this._state));
    window.localStorage.setItem(this.historyKey, JSON.stringify(this._history.slice(0, 30)));
  }

  getState() {
    return this._state;
  }

  getHistory() {
    return this._history;
  }

  configureLotterySettings({ prize, ticketPriceCop, totalTickets }) {
    if (this._state.isClosed) {
      throw new Error("La lista está cerrada y sellada. Pulsa 'Respaldar y Limpiar para Nueva Rifa' para abrir una rifa nueva.");
    }
    const cleanPrize = String(prize ?? "").trim();
    if (!cleanPrize) {
      throw new Error("Debes indicar el premio de la rifa.");
    }
    const parsedPrice = Number(ticketPriceCop);
    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      throw new Error("El precio por boleta debe ser mayor a 0.");
    }
    const parsedCount = Number(totalTickets);
    if (!Number.isInteger(parsedCount) || parsedCount < MIN_TICKETS || parsedCount > MAX_TICKETS) {
      throw new Error(`El número de participantes debe estar entre ${MIN_TICKETS} y ${MAX_TICKETS}.`);
    }

    const oldTickets = this._state.tickets;
    const nextTickets = [];
    for (let i = 1; i <= parsedCount; i++) {
      const existing = oldTickets[i - 1];
      if (existing) {
        nextTickets.push({ ...existing, number: i });
      } else {
        nextTickets.push({ number: i, status: "available", name: "", phone: "" });
      }
    }

    this._state.lottery = {
      prize: cleanPrize,
      ticketPriceCop: Math.round(parsedPrice),
      totalTickets: parsedCount
    };
    this._state.tickets = nextTickets;
    this._save();
    return this._state;
  }

  updateTicket(number, { status, name, phone }) {
    if (this._state.isClosed) {
      throw new Error("No se pueden modificar boletas porque la lista ya está cerrada y sellada.");
    }
    const idx = Number(number) - 1;
    if (idx < 0 || idx >= this._state.tickets.length) {
      throw new Error("Número de boleta fuera de rango.");
    }
    const cleanStatus = ["available", "pending", "paid"].includes(status) ? status : "available";
    const cleanName = cleanStatus === "available" ? "" : String(name ?? "").trim();
    const cleanPhone = cleanStatus === "available" ? "" : String(phone ?? "").trim();

    if ((cleanStatus === "paid" || cleanStatus === "pending") && !cleanName) {
      throw new Error("Debes escribir el nombre completo del comprador para estados Pagado o Pendiente.");
    }

    this._state.tickets[idx] = {
      number: idx + 1,
      status: cleanStatus,
      name: cleanName,
      phone: cleanPhone
    };
    this._save();
    return this._state.tickets[idx];
  }

  applyBulkRange({ fromNumber, toNumber, status, namePrefix }) {
    if (this._state.isClosed) {
      throw new Error("La lista está cerrada y sellada.");
    }
    const maxN = this._state.tickets.length;
    const from = Number(fromNumber);
    const to = Number(toNumber);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > maxN || from > to) {
      throw new Error(`El rango debe estar entre 1 y ${maxN}, con 'Desde' menor o igual a 'Hasta'.`);
    }
    const cleanStatus = ["available", "pending", "paid"].includes(status) ? status : "paid";
    const prefix = String(namePrefix ?? "").trim() || "Participante";
    const width = Math.max(3, String(maxN).length);

    let updatedCount = 0;
    for (let n = from; n <= to; n++) {
      const numStr = String(n).padStart(width, "0");
      if (cleanStatus === "available") {
        this._state.tickets[n - 1] = { number: n, status: "available", name: "", phone: "" };
      } else {
        this._state.tickets[n - 1] = {
          number: n,
          status: cleanStatus,
          name: `${prefix} ${numStr}`,
          phone: `+57 300 000 ${String(1000 + n).slice(-4)}`
        };
      }
      updatedCount++;
    }
    this._save();
    return { updatedCount, from, to, status: cleanStatus };
  }

  importBulkLines(rawText) {
    if (this._state.isClosed) {
      throw new Error("La lista está cerrada y sellada.");
    }
    const lines = String(rawText ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length === 0) {
      throw new Error("Pega al menos una línea con formato: número, nombre, teléfono, estado.");
    }

    const maxN = this._state.tickets.length;
    let applied = 0;
    const errors = [];

    lines.forEach((line, idx) => {
      const parts = line.split(/[,;\t|]/).map((p) => p.trim());
      const num = Number(String(parts[0] ?? "").replace(/^#/, ""));
      if (!Number.isInteger(num) || num < 1 || num > maxN) {
        errors.push(`Línea ${idx + 1}: número fuera de rango (1..${maxN}).`);
        return;
      }
      const name = String(parts[1] ?? "").trim();
      const phone = String(parts[2] ?? "").trim();
      const rawStatus = parts[3] ?? (name ? "paid" : "available");
      const parsedStatus = normalizeStatusToken(rawStatus);
      if (!parsedStatus) {
        errors.push(`Línea ${idx + 1}: estado '${rawStatus}' no reconocido.`);
        return;
      }
      if ((parsedStatus === "paid" || parsedStatus === "pending") && !name) {
        errors.push(`Línea ${idx + 1}: falta nombre para número ${num}.`);
        return;
      }
      this._state.tickets[num - 1] = {
        number: num,
        status: parsedStatus,
        name: parsedStatus === "available" ? "" : name,
        phone: parsedStatus === "available" ? "" : phone
      };
      applied++;
    });

    this._save();
    return { applied, errors };
  }

  commitFutureRound(roundNumber, customTimestampMs = null) {
    if (this._state.drawResult) {
      throw new Error("El sorteo ya fue ejecutado; no se puede cambiar la ronda comprometida.");
    }
    const parsedRound = Number(roundNumber);
    if (!Number.isInteger(parsedRound) || parsedRound < 1) {
      throw new Error("El número de ronda debe ser un entero positivo.");
    }
    const estimatedMs = Number.isFinite(Number(customTimestampMs)) && Number(customTimestampMs) > 0
      ? Number(customTimestampMs)
      : estimateTimestampForRound(parsedRound);

    this._state.committedRound = {
      round: parsedRound,
      chainHash: DRAND_QUICKNET_CONFIG.chainHash,
      estimatedTimestampMs: estimatedMs,
      committedAt: new Date().toISOString()
    };
    this._save();
    return this._state.committedRound;
  }

  async closeAndSealLottery() {
    if (!this._state.committedRound || !this._state.committedRound.round) {
      throw new Error("Primero debes fijar una ronda futura antes de cerrar y sellar la lista.");
    }
    const computed = await computeListSha256(this._state.tickets);
    if (computed.eligibleList.length === 0) {
      throw new Error("Debe haber al menos una boleta Pagada con nombre para cerrar y sellar la lista.");
    }

    this._state.isClosed = true;
    this._state.listCommitment = {
      listHash: computed.hashHex,
      eligibleCount: computed.eligibleList.length,
      targetRound: this._state.committedRound.round,
      chainHash: DRAND_QUICKNET_CONFIG.chainHash,
      sealedAt: new Date().toISOString()
    };
    this._save();
    return this._state.listCommitment;
  }

  recordDrawResult(drawPayload) {
    if (!this._state.isClosed || !this._state.listCommitment) {
      throw new Error("La lista debe estar cerrada y sellada antes de registrar el sorteo.");
    }
    if (this._state.drawResult) {
      throw new Error("No se permite volver a sortear: ya existe un resultado registrado.");
    }
    this._state.drawResult = { ...drawPayload };
    this._save();
    return this._state.drawResult;
  }

  fillAllPaidDemo() {
    if (this._state.isClosed) {
      throw new Error("La lista está cerrada. Respalda y limpia para una nueva rifa si deseas editar participantes.");
    }
    const width = Math.max(3, String(this._state.tickets.length).length);
    this._state.tickets = this._state.tickets.map((t) => ({
      number: t.number,
      status: "paid",
      name: `Participante Oficial ${String(t.number).padStart(width, "0")}`,
      phone: `+57 300 000 ${String(1000 + t.number).slice(-4)}`
    }));
    this._save();
    return this._state.tickets;
  }

  archiveCurrentAndReset() {
    const receipt = this.buildPublicAuditReceipt();
    const hasActivity =
      this._state.isClosed ||
      Boolean(this._state.drawResult) ||
      this._state.tickets.some((t) => t.status !== "available" || Boolean(t.name));

    if (hasActivity) {
      const paidCount = this._state.tickets.filter((t) => t.status === "paid").length;
      this._history.unshift({
        archivedAt: new Date().toISOString(),
        prize: this._state.lottery.prize,
        ticketPriceCop: this._state.lottery.ticketPriceCop,
        totalTickets: this._state.tickets.length,
        paidCount,
        listHash: this._state.listCommitment?.listHash || "",
        winnerLabel: this._state.drawResult
          ? `#${this._state.drawResult.formattedWinnerNumber} - ${this._state.drawResult.winnerName}`
          : "Sin sorteo",
        receipt
      });
      this._history = this._history.slice(0, 30);
    }

    const currentLottery = { ...this._state.lottery };
    this._state = {
      version: 1,
      lottery: currentLottery,
      tickets: createInitialTickets(currentLottery.totalTickets),
      isClosed: false,
      committedRound: null,
      listCommitment: null,
      drawResult: null
    };
    this._save();
    return { backupReceipt: hasActivity ? receipt : null, state: this._state };
  }

  resetDemoState() {
    return this.archiveCurrentAndReset().state;
  }

  buildPublicAuditReceipt() {
    return {
      app: "RIFA PRO - Formación Profesional",
      exportedAt: new Date().toISOString(),
      lottery: { ...this._state.lottery },
      isClosed: this._state.isClosed,
      committedRound: this._state.committedRound ? { ...this._state.committedRound } : null,
      listCommitment: this._state.listCommitment ? { ...this._state.listCommitment } : null,
      drawResult: this._state.drawResult ? { ...this._state.drawResult } : null,
      tickets: this._state.tickets.map((t) => ({
        number: t.number,
        status: t.status,
        name: t.name
      }))
    };
  }
}
