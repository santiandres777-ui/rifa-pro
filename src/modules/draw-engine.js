// Motor criptográfico SHA-256, derivación determinista sin sesgo (rejection sampling) y balotera visual

export const ALGORITHM_VERSION = "RIFAPRO|v1";
export const TWO_TO_256 = 1n << 256n;

export async function sha256Hex(message) {
  const encoder = new TextEncoder();
  const data = encoder.encode(String(message));
  const hashBuffer = await window.crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function buildCanonicalEligibleList(tickets) {
  if (!Array.isArray(tickets)) return [];
  const maxNumber = tickets.reduce((max, t) => Math.max(max, Number(t?.number) || 0), 0);
  const padWidth = Math.max(3, String(maxNumber).length);

  return tickets
    .filter((t) => t && t.status === "paid" && String(t.name || "").trim().length > 0)
    .map((t) => ({
      number: Number(t.number),
      formattedNumber: String(t.number).padStart(padWidth, "0"),
      name: String(t.name).trim()
    }))
    .sort((a, b) => a.number - b.number);
}

export function buildCanonicalListPayload(eligibleList) {
  return JSON.stringify(
    eligibleList.map((item) => ({
      number: item.number,
      name: item.name
    }))
  );
}

export async function computeListSha256(tickets) {
  const eligibleList = buildCanonicalEligibleList(tickets);
  const canonicalPayload = buildCanonicalListPayload(eligibleList);
  const hashHex = await sha256Hex(canonicalPayload);
  return {
    hashHex,
    eligibleList,
    canonicalPayload
  };
}

export async function deriveUnbiasedWinnerIndex({
  listHash,
  chainHash,
  round,
  randomness,
  eligibleCount
}) {
  const count = Number(eligibleCount);
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error("No existen números elegibles para derivar un ganador.");
  }
  if (!listHash || typeof listHash !== "string") {
    throw new Error("Falta la huella SHA-256 de la lista definitiva.");
  }
  if (!chainHash || typeof chainHash !== "string") {
    throw new Error("Falta el chainHash de la red drand.");
  }
  const parsedRound = Number(round);
  if (!Number.isInteger(parsedRound) || parsedRound < 1) {
    throw new Error("Número de ronda inválido para derivación determinista.");
  }
  if (!randomness || typeof randomness !== "string") {
    throw new Error("Falta el valor de aleatoriedad (randomness) verificado de drand.");
  }

  const bigN = BigInt(count);
  const maxAcceptable = TWO_TO_256 - (TWO_TO_256 % bigN);

  let counter = 0;
  let attempts = 0;
  const maxAttempts = 10000;

  while (attempts < maxAttempts) {
    const preimage = `${ALGORITHM_VERSION}|${listHash}|${chainHash}|${parsedRound}|${randomness}|${counter}`;
    const digestHex = await sha256Hex(preimage);
    const value256 = BigInt("0x" + digestHex);

    if (value256 < maxAcceptable) {
      const winnerIndex = Number(value256 % bigN);
      return {
        winnerIndex,
        counter,
        attempts: attempts + 1,
        preimage,
        digestHex,
        value256Hex: "0x" + value256.toString(16).padStart(64, "0"),
        maxAcceptableHex: "0x" + maxAcceptable.toString(16).padStart(64, "0"),
        algorithmVersion: ALGORITHM_VERSION
      };
    }

    counter += 1;
    attempts += 1;
  }

  throw new Error("Se excedió el límite de intentos de muestreo por rechazo sin sesgo.");
}

export function csprngUnbiasedIndex(eligibleCount) {
  const count = Number(eligibleCount);
  if (!Number.isInteger(count) || count <= 0) {
    throw new Error("Cantidad de elementos inválida para muestreo CSPRNG.");
  }
  const bigN = BigInt(count);
  const maxAcceptable = TWO_TO_256 - (TWO_TO_256 % bigN);
  const bytes = new Uint8Array(32);

  while (true) {
    window.crypto.getRandomValues(bytes);
    const hex = Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const val = BigInt("0x" + hex);
    if (val < maxAcceptable) {
      return Number(val % bigN);
    }
  }
}

export class DrumAnimator {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext("2d") : null;
    this.soundEnabled = options.soundEnabled !== undefined ? options.soundEnabled : true;
    this._audioCtx = null;
  }

  setSoundEnabled(enabled) {
    this.soundEnabled = Boolean(enabled);
  }

  _playTick(freq = 560, duration = 0.045) {
    if (!this.soundEnabled || typeof window === "undefined") return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    try {
      if (!this._audioCtx) {
        this._audioCtx = new AudioContextClass();
      }
      if (this._audioCtx.state === "suspended") {
        this._audioCtx.resume();
      }
      const osc = this._audioCtx.createOscillator();
      const gain = this._audioCtx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, this._audioCtx.currentTime);
      gain.gain.setValueAtTime(0.06, this._audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this._audioCtx.currentTime + duration);
      osc.connect(gain);
      gain.connect(this._audioCtx.destination);
      osc.start();
      osc.stop(this._audioCtx.currentTime + duration);
    } catch {
      // Ignorar si el navegador bloquea audio sin interacción
    }
  }

  drawIdle(labelText = "LISTO PARA VERIFICAR") {
    if (!this.ctx) return;
    const { width, height } = this.canvas;
    this.ctx.clearRect(0, 0, width, height);

    const grad = this.ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, "#09112b");
    grad.addColorStop(1, "#040712");
    this.ctx.fillStyle = grad;
    this.ctx.fillRect(0, 0, width, height);

    const cx = width / 2;
    const cy = height / 2;
    const r = 96;

    this.ctx.strokeStyle = "rgba(212, 175, 55, 0.55)";
    this.ctx.lineWidth = 4;
    this.ctx.beginPath();
    this.ctx.arc(cx, cy, r, 0, Math.PI * 2);
    this.ctx.stroke();

    const balls = [
      { dx: -36, dy: -22, c: "#d4af37" },
      { dx: 34, dy: -16, c: "#3b82f6" },
      { dx: -14, dy: 34, c: "#22c55e" },
      { dx: 26, dy: 28, c: "#f2cf5b" }
    ];
    balls.forEach((b, idx) => {
      this.ctx.fillStyle = b.c;
      this.ctx.beginPath();
      this.ctx.arc(cx + b.dx, cy + b.dy, 15, 0, Math.PI * 2);
      this.ctx.fill();
      this.ctx.fillStyle = "#050814";
      this.ctx.font = "bold 11px JetBrains Mono, monospace";
      this.ctx.textAlign = "center";
      this.ctx.textBaseline = "middle";
      this.ctx.fillText(String((idx + 1) * 42).padStart(3, "0"), cx + b.dx, cy + b.dy);
    });

    this.ctx.fillStyle = "#9fb0d4";
    this.ctx.font = "600 12px Inter, sans-serif";
    this.ctx.textAlign = "center";
    this.ctx.fillText(labelText, cx, height - 20);
  }

  async revealVerifiedWinner(formattedWinnerNumber, onStep) {
    const rawStr = String(formattedWinnerNumber);
    const targetStr = rawStr.length > 3 ? rawStr : rawStr.padStart(3, "0");
    if (!this.ctx) {
      if (onStep) onStep({ phase: "done", digits: targetStr });
      return;
    }

    const totalFrames = 48;
    const { width, height } = this.canvas;
    const cx = width / 2;
    const cy = height / 2;

    for (let frame = 0; frame < totalFrames; frame++) {
      const progress = frame / totalFrames;
      const currentDigits = targetStr
        .split("")
        .map((ch, idx) => {
          const revealAt = Math.floor(((idx + 1) / targetStr.length) * (totalFrames - 2));
          return frame >= revealAt ? ch : String((frame * (idx * 4 + 3) + idx + 1) % 10);
        })
        .join("");

      this.ctx.clearRect(0, 0, width, height);
      const grad = this.ctx.createLinearGradient(0, 0, width, height);
      grad.addColorStop(0, "#0c183d");
      grad.addColorStop(1, "#040712");
      this.ctx.fillStyle = grad;
      this.ctx.fillRect(0, 0, width, height);

      for (let i = 0; i < 10; i++) {
        const angle = progress * Math.PI * 6 + (i * Math.PI * 2) / 10;
        const orbitR = 64 + Math.sin(progress * Math.PI * 4 + i) * 18;
        const bx = cx + Math.cos(angle) * orbitR;
        const by = cy + Math.sin(angle) * orbitR;

        this.ctx.fillStyle = i % 2 === 0 ? "rgba(212, 175, 55, 0.85)" : "rgba(59, 130, 246, 0.78)";
        this.ctx.beginPath();
        this.ctx.arc(bx, by, 13, 0, Math.PI * 2);
        this.ctx.fill();
      }

      this.ctx.strokeStyle = "#f2cf5b";
      this.ctx.lineWidth = 3;
      this.ctx.beginPath();
      this.ctx.arc(cx, cy, 94, 0, Math.PI * 2);
      this.ctx.stroke();

      this.ctx.fillStyle = "#f8fafc";
      this.ctx.font = "800 34px JetBrains Mono, monospace";
      this.ctx.textAlign = "center";
      this.ctx.textBaseline = "middle";
      this.ctx.fillText(currentDigits, cx, cy);

      if (frame % 4 === 0) {
        this._playTick(480 + (frame % 6) * 65, 0.035);
      }

      if (onStep) {
        onStep({ phase: "revealing", digits: currentDigits, progress });
      }

      await new Promise((resolve) => setTimeout(resolve, 38));
    }

    this.drawIdle(`GANADOR VERIFICADO: ${targetStr}`);
    this._playTick(880, 0.14);
    if (onStep) {
      onStep({ phase: "done", digits: targetStr });
    }
  }
}
