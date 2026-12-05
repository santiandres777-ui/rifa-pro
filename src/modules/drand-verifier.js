// Módulo oficial de conexión y verificación criptográfica con drand Quicknet (API v2)
import { HttpCachingChain, HttpChainClient, fetchBeacon } from "drand-client";

export const DRAND_QUICKNET_CONFIG = Object.freeze({
  networkName: "drand Quicknet",
  apiVersion: "v2",
  chainHash: "52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971",
  publicKeyHex:
    "83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae89903bdd8b481",
  genesisTime: 1692803367,
  periodSeconds: 3,
  schemeID: "bls-unchained-g1-rfc9380",
  chainUrl: "https://api.drand.sh/v2/chains/52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971",
  packageName: "drand-client"
});

export const DRAND_ERROR_CATEGORIES = Object.freeze({
  CDN: "Error de CDN",
  ESM_IMPORT: "Error de importación ESM",
  API_CONNECTION: "Error de conexión a la API",
  QUICKNET_CONFIG: "Error de configuración de Quicknet",
  SIGNATURE_VERIFICATION: "Error de verificación de firma"
});

export class DrandDiagnosticError extends Error {
  constructor(category, message, details = null) {
    super(message);
    this.name = "DrandDiagnosticError";
    this.category = category;
    this.details = details;
  }
}

export function inspectExecutionEnvironment() {
  const protocol = typeof window !== "undefined" && window.location ? window.location.protocol : "unknown";
  const href = typeof window !== "undefined" && window.location ? window.location.href : "unknown";
  let inIframe = false;
  try {
    inIframe = typeof window !== "undefined" && window.self !== window.top;
  } catch {
    inIframe = true;
  }
  const isBlob = protocol === "blob:";
  const isFile = protocol === "file:";
  const isHttps = protocol === "https:";
  const isHttp = protocol === "http:";

  const warnings = [];
  if (isBlob) {
    warnings.push("El protocolo actual es 'blob:', lo que restringe resoluciones de módulos externos o paquetes CommonJS sin empaquetar.");
  }
  if (isFile) {
    warnings.push("La aplicación se abre desde 'file://'; los módulos ESM y llamadas de red pueden ser bloqueados por el navegador.");
  }
  if (inIframe) {
    warnings.push("La aplicación se ejecuta dentro de un <iframe> con políticas de contexto potencialmente restrictivas.");
  }

  return {
    protocol,
    href,
    inIframe,
    isBlob,
    isFile,
    isHttps,
    isHttp,
    warnings
  };
}

export function estimateRoundForTimestamp(timestampMs) {
  const unixSec = Math.floor(Number(timestampMs) / 1000);
  if (!Number.isFinite(unixSec) || unixSec <= DRAND_QUICKNET_CONFIG.genesisTime) {
    return 1;
  }
  return Math.floor((unixSec - DRAND_QUICKNET_CONFIG.genesisTime) / DRAND_QUICKNET_CONFIG.periodSeconds) + 1;
}

export function estimateTimestampForRound(roundNumber) {
  const r = Number(roundNumber);
  if (!Number.isInteger(r) || r < 1) return null;
  const unixSec = DRAND_QUICKNET_CONFIG.genesisTime + (r - 1) * DRAND_QUICKNET_CONFIG.periodSeconds;
  return unixSec * 1000;
}

export class DrandVerifierModule {
  constructor(config = DRAND_QUICKNET_CONFIG) {
    this.config = config;
    this._cachedModule = null;
  }

  validateQuicknetConfiguration() {
    if (!this.config || this.config.apiVersion !== "v2") {
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.QUICKNET_CONFIG,
        "La configuración de drand debe utilizar apiVersion: 'v2'."
      );
    }
    if (
      typeof this.config.chainHash !== "string" ||
      this.config.chainHash.toLowerCase() !== DRAND_QUICKNET_CONFIG.chainHash
    ) {
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.QUICKNET_CONFIG,
        "El chainHash configurado no coincide con el chainHash oficial de drand Quicknet."
      );
    }
    if (
      typeof this.config.publicKeyHex !== "string" ||
      this.config.publicKeyHex.toLowerCase() !== DRAND_QUICKNET_CONFIG.publicKeyHex
    ) {
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.QUICKNET_CONFIG,
        "La clave pública (publicKey) de Quicknet no coincide con la clave oficial esperada."
      );
    }
    if (!this.config.chainUrl || !this.config.chainUrl.includes(this.config.chainHash)) {
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.QUICKNET_CONFIG,
        "La ruta oficial de cadena de Quicknet v2 es inválida o no incluye el chainHash."
      );
    }
  }

  async loadDrandClientModule() {
    this.validateQuicknetConfiguration();

    if (this._cachedModule) {
      return this._cachedModule;
    }

    const env = inspectExecutionEnvironment();
    let mod;

    try {
      mod = { HttpCachingChain, HttpChainClient, fetchBeacon };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.ESM_IMPORT,
        `No se pudo cargar drand-client desde el paquete del proyecto: ${msg}`,
        { environment: env, cause: msg }
      );
    }

    const requiredExports = ["HttpCachingChain", "HttpChainClient", "fetchBeacon"];
    const missing = requiredExports.filter((fnName) => typeof mod[fnName] !== "function");

    if (missing.length > 0) {
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.ESM_IMPORT,
        `El módulo importado no exporta correctamente las funciones requeridas: ${missing.join(", ")}.`,
        {
          environment: env,
          availableKeys: Object.keys(mod || {})
        }
      );
    }

    this._cachedModule = mod;
    return mod;
  }

  buildChainVerificationParams() {
    this.validateQuicknetConfiguration();
    return {
      chainHash: this.config.chainHash,
      publicKey: this.config.publicKeyHex,
      schemeID: this.config.schemeID
    };
  }

  getClientOptions() {
    this.validateQuicknetConfiguration();
    return {
      apiVersion: "v2",
      disableBeaconVerification: false,
      noCache: false,
      chainVerificationParams: this.buildChainVerificationParams()
    };
  }

  async createClient() {
    const mod = await this.loadDrandClientModule();
    const options = this.getClientOptions();

    try {
      const chain = new mod.HttpCachingChain(this.config.chainUrl, options);
      const client = new mod.HttpChainClient(chain, options);
      return { mod, client, options };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.API_CONNECTION,
        `Error inicializando HttpCachingChain / HttpChainClient para Quicknet: ${msg}`,
        { chainUrl: this.config.chainUrl, options }
      );
    }
  }

  async fetchAndVerifyExactRound(targetRound) {
    if (targetRound === "latest" || typeof targetRound === "string") {
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.QUICKNET_CONFIG,
        "Está prohibido consultar 'latest' o una ronda no numérica; debe especificarse un número entero exacto de ronda."
      );
    }

    const roundNum = Number(targetRound);
    if (!Number.isInteger(roundNum) || roundNum < 1) {
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.QUICKNET_CONFIG,
        `Número de ronda inválido: ${String(targetRound)}.`
      );
    }

    const { mod, client, options } = await this.createClient();

    let beacon;
    try {
      beacon = await mod.fetchBeacon(client, roundNum);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      const isSigErr =
        msg.toLowerCase().includes("signature") ||
        msg.toLowerCase().includes("verify") ||
        msg.toLowerCase().includes("bls") ||
        msg.toLowerCase().includes("invalid");

      throw new DrandDiagnosticError(
        isSigErr ? DRAND_ERROR_CATEGORIES.SIGNATURE_VERIFICATION : DRAND_ERROR_CATEGORIES.API_CONNECTION,
        `Fallo al consultar o verificar la ronda ${roundNum} en Quicknet: ${msg}`,
        { round: roundNum, chainHash: this.config.chainHash, cause: msg }
      );
    }

    if (!beacon || Number(beacon.round) !== roundNum) {
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.API_CONNECTION,
        `La ronda recibida (${beacon ? beacon.round : "ninguna"}) no coincide exactamente con la ronda comprometida (${roundNum}).`
      );
    }

    const signature = beacon.signature || beacon.randomness;
    const randomness = beacon.randomness;

    if (!signature || typeof signature !== "string" || signature.trim().length === 0) {
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.SIGNATURE_VERIFICATION,
        `El beacon de la ronda ${roundNum} no contiene una firma válida.`
      );
    }

    if (!randomness || typeof randomness !== "string" || randomness.trim().length === 0) {
      throw new DrandDiagnosticError(
        DRAND_ERROR_CATEGORIES.SIGNATURE_VERIFICATION,
        `El beacon de la ronda ${roundNum} no contiene un valor de aleatoriedad válido.`
      );
    }

    if (typeof mod.verifyBeacon === "function") {
      let validSig = false;
      try {
        const chainInfo = await client.chain().info();
        validSig = await mod.verifyBeacon(
          beacon,
          undefined,
          chainInfo || this.buildChainVerificationParams()
        );
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        throw new DrandDiagnosticError(
          DRAND_ERROR_CATEGORIES.SIGNATURE_VERIFICATION,
          `La verificación criptográfica BLS12-381 del beacon falló: ${msg}`,
          { round: roundNum }
        );
      }
      if (!validSig) {
        throw new DrandDiagnosticError(
          DRAND_ERROR_CATEGORIES.SIGNATURE_VERIFICATION,
          `La firma del beacon de la ronda ${roundNum} no pasó la verificación criptográfica.`
        );
      }
    }

    return {
      verified: true,
      apiVersion: options.apiVersion,
      disableBeaconVerification: options.disableBeaconVerification,
      chainHash: this.config.chainHash,
      networkName: this.config.networkName,
      round: roundNum,
      signature,
      randomness,
      rawBeacon: beacon,
      verifiedAt: new Date().toISOString()
    };
  }
}
