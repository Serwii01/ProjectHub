#!/usr/bin/env node
// Hook Stop: se dispara al final de cada turno. Recuerda al usuario, una sola vez por sesión cada cosa, los
// commits sin anotar en STATUS.md (→ /cerrar) y los commits sin subir (→ push). No bloquea ni interrumpe a Claude.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dataFile, recordatoriosFin, unloggedAt } from "../lib/hub.mjs";
import { leerEntrada } from "./entrada.mjs";

const ESTADO = dataFile("cache", "avisos-stop.json");

try {
  const { cwd = process.cwd(), session_id: sesion = "sin-id" } = await leerEntrada();
  // { sesión: [claves ya avisadas] }; el formato antiguo era una lista de sesiones avisadas de lo de anotar
  const leido = existsSync(ESTADO) ? JSON.parse(readFileSync(ESTADO, "utf8")) : {};
  const estado = Array.isArray(leido) ? Object.fromEntries(leido.map((s) => [s, ["anotar"]])) : leido;
  const dados = estado[sesion] ?? [];
  const nuevos = recordatoriosFin(unloggedAt(cwd), dados);
  if (nuevos.length) {
    estado[sesion] = [...dados, ...nuevos.map((x) => x.clave)];
    mkdirSync(dataFile("cache"), { recursive: true });
    writeFileSync(ESTADO, JSON.stringify(Object.fromEntries(Object.entries(estado).slice(-50))));
    console.log(JSON.stringify({ systemMessage: `ProjectHub: ${nuevos.map((x) => x.texto).join(" ")}` }));
  }
} catch {
  // un recordatorio nunca debe molestar
}
