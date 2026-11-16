#!/usr/bin/env node
// Hook PreCompact: justo antes de que Claude Code resuma la conversación, deja un relevo con lo que hay en git
// y lo último que pidió el usuario. Tras compactar, el hook SessionStart lo vuelve a dar a Claude, y si la
// sesión se corta, el siguiente chat (o el otro equipo) lo encuentra. No pisa un relevo escrito con /relevo.
// Nunca debe romper una sesión: ante cualquier problema termina sin decir nada.

import { readFileSync } from "node:fs";
import { autoHandoff, pedidosDelTranscript, projectAt } from "../lib/hub.mjs";
import { leerEntrada } from "./entrada.mjs";

try {
  const { cwd = process.cwd(), transcript_path: transcript } = await leerEntrada();
  const p = projectAt(cwd);
  if (p) {
    let pedidos = [];
    try {
      pedidos = pedidosDelTranscript(readFileSync(transcript, "utf8"));
    } catch {
      // sin transcript, el relevo sale solo con git
    }
    autoHandoff(p, pedidos);
  }
} catch {
  // sin relevo
}
