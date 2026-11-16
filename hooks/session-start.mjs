#!/usr/bin/env node
// Hook SessionStart: si la sesión se abre en un proyecto del hub, da a Claude su estado, con el mismo texto
// que get_project_context. Así /retomar no tiene que volver a pedirlo (lo dicen las reglas y la skill).
// Nunca debe romper una sesión: ante cualquier problema termina sin decir nada.

import { fetchProjects, projectAt, repoAt } from "../lib/hub.mjs";
import { avisosHub } from "../lib/instalacion.mjs";
import { briefContext, briefText } from "../lib/resumen.mjs";
import { leerEntrada } from "./entrada.mjs";

try {
  const { cwd = process.cwd() } = await leerEntrada();
  const repo = repoAt(cwd);
  if (repo) {
    // Fetch corto y solo si el último tiene más de 10 min: sin conexión, el resumen sale con lo que se sabe en local
    await fetchProjects([{ name: repo.name, path: repo.dir, remote: repo.repo }], { timeout: 6000, reciente: 10 * 60_000 });
    const p = projectAt(cwd);
    const texto = briefText(briefContext(p), { avisosHub: avisosHub() });
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: texto } }));
  }
} catch {
  // sin contexto extra
}
