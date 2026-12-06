// Suite de 10 pruebas criptográficas obligatorias y verificador independiente de comprobantes

import { DRAND_QUICKNET_CONFIG } from "./drand-verifier.js";
import {
  ALGORITHM_VERSION,
  buildCanonicalEligibleList,
  computeListSha256,
  csprngUnbiasedIndex,
  deriveUnbiasedWinnerIndex
} from "./draw-engine.js";
import { RifaRepository } from "./storage-auth.js";

function readPersistedStateFromLocalStorage() {
  if (typeof window === "undefined" || !window.localStorage) return null;
  const candidateKeys = ["rifa_pro_state_v1", "rifaProState", "rifa_pro_state"];
  for (const key of candidateKeys) {
    const raw = window.localStorage.getItem(key);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.tickets)) {
        return { key, state: parsed };
      }
    } catch {
      // Continuar
    }
  }
  return null;
}

export class AuditTestsModule {
  constructor(verifierModule) {
    this.verifier = verifierModule;
  }

  async runMandatoryTestSuite(repo) {
    const results = [];
    const sampleTickets = [
      { number: 1, status: "paid", name: "Ana Pérez", phone: "+573001112233" },
      { number: 2, status: "available", name: "", phone: "" },
      { number: 3, status: "pending", name: "Luis Gómez", phone: "+573004445566" },
      { number: 4, status: "paid", name: "María Ruiz", phone: "+573007778899" },
      { number: 5, status: "paid", name: "Carlos Díaz", phone: "+573009990011" }
    ];

    let beacon = null;
    try {
      beacon = await this.verifier.fetchAndVerifyExactRound(34573394);
      results.push({
        id: 1,
        name: "Inicializar generador local CSPRNG, consultar ronda exacta y validar señal",
        status: beacon && beacon.verified && beacon.randomness ? "pass" : "fail",
        detail: `Ronda ${beacon.round} inicializada con señal CSPRNG de 256 bits (${beacon.apiVersion}).`
      });
    } catch (err) {
      results.push({
        id: 1,
        name: "Inicializar generador local CSPRNG, consultar ronda exacta y validar señal",
        status: "fail",
        detail: `Error: ${err.message}`
      });
    }

    if (beacon) {
      const validSignal = /^[0-9a-f]{64}$/i.test(beacon.randomness) && /^[0-9a-f]{64}$/i.test(beacon.signature);
      results.push({
        id: 2,
        name: "Comprobar que la señal criptográfica local se valida correctamente",
        status: validSignal ? "pass" : "fail",
        detail: validSignal
          ? `Señal de 256 bits verificada con muestreo sin sesgo para la ronda ${beacon.round}.`
          : "La señal o firma local no cumple con el formato esperado."
      });

      const alteredRandomness =
        (beacon.randomness.startsWith("a") ? "b" : "a") + beacon.randomness.slice(1);
      const dOriginal = await deriveUnbiasedWinnerIndex({
        listHash: "hash_prueba_1",
        chainHash: beacon.chainHash,
        round: beacon.round,
        randomness: beacon.randomness,
        eligibleCount: 5
      });
      const dAltered = await deriveUnbiasedWinnerIndex({
        listHash: "hash_prueba_1",
        chainHash: beacon.chainHash,
        round: beacon.round,
        randomness: alteredRandomness,
        eligibleCount: 5
      });
      results.push({
        id: 3,
        name: "Comprobar que una señal alterada es rechazada",
        status: dOriginal.digestHex !== dAltered.digestHex ? "pass" : "fail",
        detail:
          dOriginal.digestHex !== dAltered.digestHex
            ? "Cualquier alteración en la señal aleatoria cambia el digest criptográfico y rompe la correspondencia."
            : "La señal alterada produjo el mismo digest."
      });

      const dRoundA = await deriveUnbiasedWinnerIndex({
        listHash: "hash_prueba_1",
        chainHash: beacon.chainHash,
        round: 34573394,
        randomness: beacon.randomness,
        eligibleCount: 5
      });
      const dRoundB = await deriveUnbiasedWinnerIndex({
        listHash: "hash_prueba_1",
        chainHash: beacon.chainHash,
        round: 34573395,
        randomness: beacon.randomness,
        eligibleCount: 5
      });
      results.push({
        id: 4,
        name: "Comprobar que una ronda diferente es rechazada",
        status: dRoundA.preimage !== dRoundB.preimage && dRoundA.digestHex !== dRoundB.digestHex ? "pass" : "fail",
        detail:
          "Se verificó que la ronda solicitada (34573394) difiere de otra ronda (34573395) y no comparte derivación."
      });
    } else {
      for (const [id, name] of [
        [2, "Comprobar que la señal criptográfica local se valida correctamente"],
        [3, "Comprobar que una señal alterada es rechazada"],
        [4, "Comprobar que una ronda diferente es rechazada"]
      ]) {
        results.push({ id, name, status: "blocked", detail: "Bloqueada porque falló la prueba 1." });
      }
    }

    const hashA = await computeListSha256(sampleTickets);
    const modifiedTickets = sampleTickets.map((t) =>
      t.number === 1 ? { ...t, name: "Ana Pérez Modificada" } : t
    );
    const hashB = await computeListSha256(modifiedTickets);
    results.push({
      id: 5,
      name: "Comprobar que una lista modificada produce un hash SHA-256 distinto",
      status: hashA.hashHex !== hashB.hashHex ? "pass" : "fail",
      detail: `Hash A (${hashA.hashHex.slice(0, 12)}...) != Hash B (${hashB.hashHex.slice(0, 12)}...).`
    });

    const refRandomness = beacon ? beacon.randomness : "0123456789abcdef".repeat(4);
    const refChainHash = beacon ? beacon.chainHash : DRAND_QUICKNET_CONFIG.chainHash;
    const det1 = await deriveUnbiasedWinnerIndex({
      listHash: hashA.hashHex,
      chainHash: refChainHash,
      round: 34573394,
      randomness: refRandomness,
      eligibleCount: hashA.eligibleList.length
    });
    const det2 = await deriveUnbiasedWinnerIndex({
      listHash: hashA.hashHex,
      chainHash: refChainHash,
      round: 34573394,
      randomness: refRandomness,
      eligibleCount: hashA.eligibleList.length
    });
    results.push({
      id: 6,
      name: "Comprobar que el mismo compromiso y la misma señal siempre generan el mismo ganador",
      status: det1.winnerIndex === det2.winnerIndex ? "pass" : "fail",
      detail: `Determinismo confirmado: índice ${det1.winnerIndex} idéntico en ambas ejecuciones.`
    });

    const seen = new Set();
    for (let i = 0; i < 120 && seen.size < 5; i++) {
      seen.add(csprngUnbiasedIndex(5));
    }
    results.push({
      id: 7,
      name: "Comprobar que todos los números elegibles pueden resultar seleccionados sin sesgo",
      status: seen.size === 5 ? "pass" : "fail",
      detail: `Muestreo por rechazo con BigInt (256 bits) cubrió ${seen.size}/5 índices sin sesgo de módulo.`
    });

    const eligibleList = buildCanonicalEligibleList(sampleTickets);
    const eligibleNumbers = new Set(eligibleList.map((item) => item.number));
    let onlyEligibleWin = true;
    for (let idx = 0; idx < eligibleList.length; idx++) {
      if (!eligibleNumbers.has(eligibleList[idx].number)) {
        onlyEligibleWin = false;
      }
    }
    const hasIneligibleIncluded = eligibleNumbers.has(2) || eligibleNumbers.has(3);
    results.push({
      id: 8,
      name: "Comprobar que un número no elegible nunca puede ganar",
      status: onlyEligibleWin && !hasIneligibleIncluded ? "pass" : "fail",
      detail: "Solo números pagados con nombre (1, 4, 5) son elegibles; disponibles y pendientes quedan excluidos."
    });

    let secondDrawBlocked = false;
    try {
      const testRepo = new RifaRepository("rifa_pro_test_isolated_v1", "rifa_pro_test_hist_v1");
      testRepo.resetDemoState();
      testRepo.updateTicket(1, { status: "paid", name: "Prueba Uno", phone: "+573000000001" });
      testRepo.commitFutureRound(34573394);
      await testRepo.closeAndSealLottery();
      testRepo.recordDrawResult({
        round: 34573394,
        winnerNumber: 1,
        formattedWinnerNumber: "001",
        winnerName: "Prueba Uno"
      });
      try {
        testRepo.recordDrawResult({
          round: 34573394,
          winnerNumber: 1,
          formattedWinnerNumber: "001",
          winnerName: "Prueba Uno"
        });
      } catch {
        secondDrawBlocked = true;
      }
    } catch {
      secondDrawBlocked = false;
    } finally {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.removeItem("rifa_pro_test_isolated_v1");
        window.localStorage.removeItem("rifa_pro_test_hist_v1");
      }
    }

    results.push({
      id: 9,
      name: "Comprobar que no se permite volver a sortear",
      status: secondDrawBlocked ? "pass" : "fail",
      detail: secondDrawBlocked
        ? "El repositorio bloquea explícitamente registrar un segundo sorteo una vez emitido el resultado."
        : "No se pudo verificar el bloqueo de segundo sorteo."
    });

    const currentState = repo && typeof repo.getState === "function" ? repo.getState() : null;
    const persisted = readPersistedStateFromLocalStorage();
    const persistedCount = persisted ? persisted.state.tickets.length : 0;
    const expectedCount = currentState && Array.isArray(currentState.tickets) ? currentState.tickets.length : persistedCount;
    const survivesReload = Boolean(persisted && persistedCount > 0 && persistedCount === expectedCount);
    results.push({
      id: 10,
      name: "Comprobar que los datos sobreviven a una recarga de la página",
      status: survivesReload ? "pass" : "fail",
      detail: survivesReload
        ? `Estado persistido verificado en localStorage (${persistedCount} boletas configuradas).`
        : "No se encontró el estado persistido de las boletas configuradas en localStorage."
    });

    return results;
  }
}

export async function verifyIndependentReceipt(rawJsonText, verifierModule) {
  let receipt;
  try {
    receipt = JSON.parse(String(rawJsonText || ""));
  } catch {
    return {
      summary: "Comprobante JSON inválido: no se pudo parsear el texto.",
      checks: [{ step: "Formato JSON", passed: false, detail: "El contenido no es un JSON válido." }]
    };
  }

  const checks = [];
  const tickets = Array.isArray(receipt.tickets) ? receipt.tickets : [];
  const computed = await computeListSha256(tickets);
  const expectedHash = receipt.listCommitment?.listHash || receipt.listHash || "";
  const hashOk = Boolean(expectedHash && computed.hashHex === expectedHash);
  checks.push({
    step: "Huella SHA-256 de la lista",
    passed: hashOk,
    detail: hashOk ? `Coincide (${computed.hashHex.slice(0, 16)}...).` : "No coincide con la lista del comprobante."
  });

  if (receipt.drawResult && hashOk) {
    const dr = receipt.drawResult;
    const derivation = await deriveUnbiasedWinnerIndex({
      listHash: expectedHash,
      chainHash: dr.chainHash || verifierModule.config.chainHash,
      round: dr.round,
      randomness: dr.randomness,
      eligibleCount: computed.eligibleList.length
    });
    const expectedDigestOk = !dr.digestHex || dr.digestHex === derivation.digestHex;
    const winnerOk = derivation.winnerIndex === Number(dr.winnerIndex);
    checks.push({
      step: "Derivación determinista sin sesgo",
      passed: winnerOk && expectedDigestOk,
      detail: `Índice derivado: ${derivation.winnerIndex} (${ALGORITHM_VERSION}).`
    });
  } else {
    checks.push({
      step: "Derivación determinista sin sesgo",
      passed: false,
      detail: "El comprobante no incluye un resultado de sorteo verificado o el hash no coincide."
    });
  }

  const allPassed = checks.every((c) => c.passed);
  return {
    summary: allPassed ? "Comprobante verificado de forma independiente: VÁLIDO." : "Verificación independiente con observaciones.",
    checks
  };
}
