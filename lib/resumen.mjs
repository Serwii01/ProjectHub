// Respuestas pensadas para gastar pocos tokens: lo que la IA necesita para decidir, y el detalle solo si lo pide.
// También: mapa del proyecto, registro de consumo y sincronización de la carpeta de datos entre equipos.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir, dataFile, ensureData, equipoActual, git, listFiles, parseSessions, projectDiff, projectText, readHandoff, safePath } from "./hub.mjs";

// Aproximación habitual: 1 token ≈ 4 caracteres. Sirve para comparar y poner límites, no para facturar.
export const approxTokens = (text) => Math.ceil(String(text).length / 4);

// Instrucciones del servidor MCP: van en cada conversación de cada cliente, así que cada palabra cuenta
export const INSTRUCTIONS =
  "ProjectHub: los proyectos (repos git) del usuario por su nombre y dónde se quedó cada uno, para seguir en otro chat o equipo. " +
  "Antes de trabajar, get_project_context; atiende el primer aviso o sigue «Ahora». Nombre ambiguo: pregunta. " +
  "Usa search: lo anotado antes que el código. Pide detalle solo al necesitarlo. Anota el cierre con update_status; usa save_handoff para trabajo a medias. " +
  "Commit, push y pull requieren confirmación; nunca force push. Responde en el idioma del usuario.";

const corta = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

// "al día" o lo que haya pendiente respecto al remoto
export function gitLine(p) {
  const partes = [p.behind && `${p.behind} por bajar`, p.ahead && `${p.ahead} sin subir`, p.uncommitted && `${p.uncommitted} sin commit`].filter(Boolean);
  return partes.length ? partes.join(", ") : "al día";
}

const hace = (d) => (d === null || d === undefined ? "—" : d === 0 ? "hoy" : d === 1 ? "ayer" : `hace ${d} d`);
const ORDEN = { alta: 0, media: 1, baja: 2 };

// Proyecto por el que conviene seguir: primero lo que hay que resolver, luego prioridad y actividad. Pura.
export function recomendado(projects) {
  const vivos = projects.filter((p) => p.prioridad !== "archivado");
  const urgente = vivos.find((p) => p.behind || p.otrosEquipos?.length || p.relevo);
  if (urgente) {
    const motivo = urgente.relevo ? "tiene un relevo a medias" : urgente.behind ? "hay commits por bajar" : "hay trabajo sin subir en otro equipo";
    return { name: urgente.name, motivo };
  }
  const alta = vivos.find((p) => p.prioridad === "alta" && p.nextSteps?.length);
  if (alta) return { name: alta.name, motivo: `prioridad alta; siguiente paso: ${corta(alta.nextSteps[0], 100)}` };
  const reciente = vivos.find((p) => p.nextSteps?.length) ?? vivos[0];
  return reciente ? { name: reciente.name, motivo: "es el de actividad más reciente" } : null;
}

// Panorama de todos los proyectos en texto: una línea por proyecto en vez de un objeto con veinte campos. Pura.
export function projectsTable(projects, { noClonados = [], fetchFallido = [] } = {}) {
  const vivos = projects.filter((p) => p.prioridad !== "archivado");
  const archivados = projects.length - vivos.length;
  const filas = [...vivos]
    .sort((a, b) => (ORDEN[a.prioridad] ?? 3) - (ORDEN[b.prioridad] ?? 3))
    .map((p) => [p.name, p.prioridad ?? "—", hace(p.lastCommit?.daysAgo), gitLine(p), p.nextSteps?.[0] ? corta(p.nextSteps[0], 90) : p.hasStatusMd ? "—" : "(sin STATUS.md)"].join(" | "));

  // Solo lo que cambia qué hacer hoy; el resto de avisos llega al retomar el proyecto
  const ver = new Set(["inactivo", "rama_con_otro_nombre"]);
  const avisos = vivos.flatMap((p) => (p.avisos ?? []).filter((a) => a.nivel !== "info" || ver.has(a.codigo)).map((a) => `- ${p.name} [${a.nivel}]: ${a.mensaje}`));

  const out = [
    `${plural(vivos.length, "proyecto", "proyectos")} en este equipo (${equipoActual()})${archivados ? `, más ${plural(archivados, "archivado", "archivados")}` : ""}.`,
    "proyecto | prioridad | último trabajo | git | siguiente paso",
    ...filas,
  ];
  if (avisos.length) out.push("", "Avisos:", ...avisos);
  const rec = recomendado(projects);
  if (rec) out.push("", `Recomendado: ${rec.name} (${rec.motivo}).`);
  if (typeof noClonados === "string") out.push("", noClonados);
  else if (noClonados.length) {
    const recientes = [...noClonados].sort((a, b) => (b.ultimoPush ?? "").localeCompare(a.ultimoPush ?? "")).slice(0, 5).map((r) => r.name);
    out.push("", `En GitHub sin clonar aquí: ${noClonados.length} (${recientes.join(", ")}${noClonados.length > 5 ? "…" : ""}). Se clonan con clone_project.`);
  }
  if (fetchFallido.length) out.push("", `No se pudo consultar el remoto de: ${fetchFallido.join(", ")}. Su estado respecto a él puede estar desfasado.`);
  return out.join("\n");
}

// Avisos informativos que no cambian cómo se trabaja hoy: en el contexto breve solo se cuentan
const SECUNDARIOS = new Set(["sin_prioridad", "inactivo", "calidad_ficha"]);

export const PASOS_BREVE = 3;
// Topes del contexto breve. «Ahora» va siempre entero: es lo que se va a hacer. Lo demás se corta con «…»
// y el texto entero sigue en STATUS.md, que la IA lee si lo necesita (el texto lo dice al final).
const TOPE = { estado: 450, paso: 150, punto: 170, puntos: 3 };

// Lo justo para retomar un proyecto, sin nada repetido: qué hacer sale del primer aviso que no sea informativo
// o, si no hay, del primer paso. `contexto: true` es para cuando la sesión NO está en la carpeta del proyecto:
// añade la ruta, la descripción, el stack y el archivo de contexto, que el cliente aún no ha cargado.
export function briefContext(project, { contexto = false } = {}) {
  const dir = project.path;
  const leer = (f) => projectText(project, f);
  const avisos = project.avisos.filter((a) => !SECUNDARIOS.has(a.codigo));
  const otros = project.avisos.length - avisos.length;
  const urgente = avisos.some((a) => a.nivel !== "info");
  const relevo = readHandoff(dir)?.text;
  const porBajar = project.behind && project.upstream ? git(dir, "log", "-8", "--format=%cs %an: %s", `HEAD..${project.upstream}`).split("\n").filter(Boolean) : [];
  // La última sesión solo se cuenta entera si es lo más reciente: un relevo o commits sin anotar van después
  const sesion = parseSessions(leer("STATUS.md") ?? "")[0];
  const sesionVieja = Boolean(relevo || project.unloggedCount);
  return {
    // Sin avisos que atender, lo que toca es el primer paso (o preguntar si no hay)
    ...(!urgente && { ahora: project.nextSteps[0] ?? "No hay siguiente paso definido: pregunta al usuario qué quiere hacer." }),
    avisos,
    ...(otros && { otrosAvisos: otros }),
    relevo,
    proyecto: {
      nombre: project.name,
      rama: project.branch,
      git: gitLine(project),
      prioridad: project.prioridad,
      ultimoTrabajo: project.lastCommit?.date ? `${project.lastCommit.date} · ${corta(project.lastCommit.message, 90)}` : undefined,
      ...(contexto && { ruta: project.path, descripcion: project.descripcion, stack: project.stack?.join(", ") || undefined }),
    },
    // «Estado actual» debería ser de 2–4 líneas; si se ha alargado, se corta (entero con detalle "completo")
    estado: project.estadoActual ? corta(project.estadoActual, TOPE.estado) : undefined,
    // Sin avisos, el primer paso ya está en «ahora»
    siguientesPasos: project.nextSteps.slice(urgente ? 0 : 1, PASOS_BREVE + (urgente ? 0 : 1)).map((x) => corta(x, TOPE.paso)),
    masPasos: Math.max(0, project.nextSteps.length - PASOS_BREVE - (urgente ? 0 : 1)),
    ultimaSesion: sesion && (sesionVieja ? { fecha: sesion.fecha } : { fecha: sesion.fecha, puntos: sesion.puntos.slice(0, TOPE.puntos).map((x) => corta(x, TOPE.punto)), masPuntos: Math.max(0, sesion.puntos.length - TOPE.puntos) }),
    ...(project.unloggedCount && { sinAnotar: project.unloggedCommits.slice(0, 12).map((c) => `${c.at.slice(0, 10)} ${corta(c.message, 100)}`), masSinAnotar: Math.max(0, project.unloggedCount - 12) }),
    ...(porBajar.length && { porBajar }),
    ...(contexto && project.contextFile && { contextFile: project.contextFile, contextMd: leer(project.contextFile) }),
  };
}

// El contexto breve en texto: lo lee igual una IA y ocupa menos que el JSON (sin claves ni comillas escapadas).
// Lo usan get_project_context y el hook SessionStart, así que los dos dicen exactamente lo mismo.
export function briefText(b, { avisosHub = [] } = {}) {
  const p = b.proyecto;
  const lista = (items) => items.map((x) => `- ${x}`).join("\n");
  const NIVEL = { alto: 0, medio: 1, info: 2 };
  const avisos = [...avisosHub, ...b.avisos].sort((x, y) => NIVEL[x.nivel] - NIVEL[y.nivel]);
  const cabecera = [p.nombre, p.rama && `rama ${p.rama}`, p.git, p.prioridad && `prioridad ${p.prioridad}`, p.ultimoTrabajo && `último trabajo ${p.ultimoTrabajo}`].filter(Boolean).join(" · ");
  const pasos = b.siguientesPasos.length ? `${b.ahora ? "Después" : "Siguientes pasos"}:\n${lista(b.siguientesPasos)}${b.masPasos ? `\n(+${b.masPasos} más)` : ""}` : "";
  const s = b.ultimaSesion;
  const sesion = s && (s.puntos ? `Última sesión (${s.fecha}):\n${lista(s.puntos)}${s.masPuntos ? `\n(+${s.masPuntos} más)` : ""}` : `Última sesión anotada: ${s.fecha}.`);
  // Si algo se ha cortado, se dice dónde está entero: ahorrar no debe dejar a la IA sin contexto
  const cortado = b.masPasos || s?.masPuntos || [b.estado, ...b.siguientesPasos, ...(s?.puntos ?? [])].some((x) => x?.endsWith("…"));
  return [
    `ProjectHub: ${cabecera}`,
    p.ruta && `Ruta: ${p.ruta}${p.stack ? ` · ${p.stack}` : ""}${p.descripcion ? `\n${p.descripcion}` : ""}`,
    avisos.length && `Avisos (atiende el primero antes que nada):\n${lista(avisos.map((a) => `[${a.nivel}] ${a.mensaje}${a.accion && a.accion !== a.mensaje ? ` → ${a.accion}` : ""}`))}`,
    b.otrosAvisos && `(${b.otrosAvisos} aviso${b.otrosAvisos === 1 ? "" : "s"} menor${b.otrosAvisos === 1 ? "" : "es"}: detalle "completo")`,
    b.relevo && `Relevo de un chat anterior:\n${b.relevo.trim()}`,
    b.estado && `Estado: ${b.estado}`,
    b.ahora && `Ahora: ${b.ahora}`,
    pasos,
    b.sinAnotar && `Commits sin anotar en STATUS.md (lo más reciente):\n${lista(b.sinAnotar)}${b.masSinAnotar ? `\n(+${b.masSinAnotar} más)` : ""}`,
    sesion,
    b.porBajar && `Por bajar:\n${lista(b.porBajar)}`,
    cortado && "(Es un resumen: el texto entero está en STATUS.md; si la tarea lo necesita, lee solo el apartado con read_project_file y seccion.)",
    b.contextMd && `--- ${b.contextFile} ---\n${b.contextMd.trim()}`,
  ].filter(Boolean).join("\n");
}

// Estado git en texto (get_project_context con detalle "git")
export function gitText(project, { diff = false } = {}) {
  const dir = project.path;
  const estado = git(dir, "status", "--short");
  const ramas = git(dir, "branch", "--format=%(refname:short)").split("\n").filter(Boolean);
  const cambios = diff && estado && projectDiff(project);
  return [
    `${project.name} · rama ${project.branch}${project.upstream ? ` → ${project.upstream}` : ""} · ${gitLine(project)}`,
    ramas.length > 1 && `Ramas: ${ramas.join(", ")}`,
    estado && `Sin commit:\n${estado}`,
    `Últimos commits:\n${git(dir, "log", "-10", "--format=%h %cs %s")}`,
    cambios && `Diff:\n${cambios}`,
  ].filter(Boolean).join("\n");
}

// Resultado de update_status en pocas líneas: solo lo que la IA tiene que revisar o contar
export function statusText(project, cambios, pendientes, avisosGit = []) {
  const c = cambios;
  const hecho = [
    c.sesion && `sesión ${c.sesion}`,
    c.pasosQuitados.length && `${plural(c.pasosQuitados.length, "paso quitado", "pasos quitados")}`,
    c.pasosAnadidos.length && `${plural(c.pasosAnadidos.length, "paso añadido", "pasos añadidos")}`,
    c.estado && "estado reescrito",
    c.decisiones && plural(c.decisiones, "decisión", "decisiones"),
    c.problemas && plural(c.problemas, "problema", "problemas"),
  ].filter(Boolean);
  return [
    `STATUS.md de ${project.name} guardado${hecho.length ? `: ${hecho.join(", ")}` : ""}. Quedan ${plural(pendientes, "paso", "pasos")}.`,
    c.noEncontrados.length && `No encontrados (no se han quitado; repite con otro fragmento): ${c.noEncontrados.join(" | ")}`,
    c.ambiguos.length && `Ambiguos (encajan con varios pasos; no se han quitado): ${c.ambiguos.join(" | ")}`,
    c.sesionesDescartadas && `${plural(c.sesionesDescartadas, "sesión antigua pasada", "sesiones antiguas pasadas")} a HISTORY.md.`,
    c.relevoBorrado && "Relevo borrado.",
    ...avisosGit.map((a) => `Git: ${a.mensaje} ${a.accion}`),
  ].filter(Boolean).join("\n");
}

// ---------- Mapa del proyecto ----------

const FUENTE = /\.(m?[jt]sx?|vue|svelte|astro|py|go|rs|java|kt|php|rb|cs|dart|swift|c|cc|cpp|h|sql|css|scss|html)$/i;
const comentario = (text) => {
  for (const l of text.split(/\r?\n/).slice(0, 12)) {
    const m = l.match(/^\s*(?:\/\/+|#(?!!)|\/\*+|\*|<!--|--)\s*(.{8,})$/);
    if (m && !/eslint|prettier|@ts-|copyright|license|coding[:=]/i.test(m[1])) return corta(m[1].replace(/\s*(\*\/|-->)\s*$/, "").trim(), 110);
  }
  return "";
};

// Estructura del repo en pocas líneas: carpetas con su tamaño, scripts y los archivos de código principales
// con su primera línea de comentario. Evita explorar el proyecto a ciegas. Se guarda por commit.
export function projectMap(project) {
  const head = git(project.path, "rev-parse", "--short", "HEAD") || "sin-commits";
  const key = createHash("sha256").update(project.path).digest("hex").slice(0, 20);
  const cache = dataFile("cache", "mapas", `rutas-${key}-${head}.txt`);
  if (!project.uncommitted && existsSync(cache)) return readFileSync(cache, "utf8");

  const { files, total } = listFiles(project, "", 20_000);
  const carpetas = new Map();
  const raiz = [];
  for (const f of files) {
    const partes = f.split("/");
    if (partes.length === 1) raiz.push(f);
    else {
      // Dos niveles en las carpetas de código habituales, uno en el resto
      const clave = partes.length > 2 && /^(src|app|lib|packages|apps|server|client|backend|frontend)$/i.test(partes[0]) ? `${partes[0]}/${partes[1]}/` : `${partes[0]}/`;
      const c = carpetas.get(clave) ?? { n: 0, ext: {} };
      c.n++;
      const ext = f.match(/\.([\w]+)$/)?.[1] ?? "";
      if (ext) c.ext[ext] = (c.ext[ext] ?? 0) + 1;
      carpetas.set(clave, c);
    }
  }
  const lineasCarpetas = [...carpetas].sort((a, b) => b[1].n - a[1].n).slice(0, 30).map(([dir, c]) => {
    const exts = Object.entries(c.ext).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([e]) => e).join(", ");
    return `  ${dir} — ${plural(c.n, "archivo", "archivos")}${exts ? ` (${exts})` : ""}`;
  });

  const principales = files
    .filter((f) => FUENTE.test(f) && !/(^|\/)(dist|build|out|coverage|\.next)\//.test(f) && !/\.(min|d)\.\w+$/.test(f))
    .map((f) => {
      const st = statSync(safePath(project, f), { throwIfNoEntry: false });
      return { f, size: st?.isFile() ? st.size : 0 };
    })
    .filter((x) => x.size > 0 && x.size < 400_000)
    .sort((a, b) => b.size - a.size)
    .slice(0, 15)
    .map(({ f }) => {
      const text = projectText(project, f) ?? "";
      const nota = comentario(text);
      return `  ${f} (${text.split("\n").length} líneas)${nota ? ` — ${nota}` : ""}`;
    });

  let scripts = "";
  try {
    const pkg = JSON.parse(projectText(project, "package.json"));
    scripts = Object.keys(pkg?.scripts ?? {}).join(", ");
  } catch {
    // no es un proyecto de Node o no tiene scripts
  }

  const mapa = [
    `Mapa de ${project.name} (${total} archivos, commit ${head}). Stack: ${project.stack?.join(", ") || "sin detectar"}.`,
    `Raíz: ${raiz.slice(0, 25).join(", ")}${raiz.length > 25 ? "…" : ""}`,
    scripts && `Scripts de npm: ${scripts}`,
    lineasCarpetas.length && `Carpetas:\n${lineasCarpetas.join("\n")}`,
    principales.length && `Archivos de código más grandes:\n${principales.join("\n")}`,
    "Para ver una carpeta, get_project_map con path; para leer, read_project_file (admite desde y hasta).",
  ].filter(Boolean).join("\n");
  if (!project.uncommitted) {
    mkdirSync(dataFile("cache", "mapas"), { recursive: true });
    writeFileSync(cache, mapa);
  }
  return mapa;
}

// ---------- Consumo: cuántos tokens devuelve cada herramienta ----------

const usoFile = () => dataFile("cache", "uso.json");
const leerUso = () => {
  try {
    return JSON.parse(readFileSync(usoFile(), "utf8"));
  } catch {
    return {};
  }
};

export function recordUsage(tool, text) {
  try {
    const uso = leerUso();
    const u = (uso[tool] ??= { llamadas: 0, tokens: 0, max: 0 });
    const t = approxTokens(text);
    u.llamadas++;
    u.tokens += t;
    u.max = Math.max(u.max, t);
    // Por día, para la gráfica del dashboard; solo los últimos 30 para que el archivo no crezca
    const hoy = new Date().toLocaleDateString("sv-SE");
    u.dias = { ...u.dias, [hoy]: (u.dias?.[hoy] ?? 0) + t };
    for (const d of Object.keys(u.dias).sort().slice(0, -30)) delete u.dias[d];
    mkdirSync(dataFile("cache"), { recursive: true });
    writeFileSync(usoFile(), JSON.stringify(uso));
  } catch {
    // medir nunca debe hacer fallar una herramienta
  }
}

export function usageReport() {
  return Object.entries(leerUso())
    .map(([tool, u]) => ({ tool, llamadas: u.llamadas, tokens: u.tokens, media: Math.round(u.tokens / u.llamadas), max: u.max }))
    .sort((a, b) => b.tokens - a.tokens);
}

// Tokens devueltos cada día de los últimos `dias` (incluido hoy), sumando todas las herramientas
export function usageDaily({ dias = 14, hoy = new Date() } = {}) {
  const uso = leerUso();
  return Array.from({ length: dias }, (_, i) => {
    const fecha = new Date(hoy.getTime() - (dias - 1 - i) * 86400000).toLocaleDateString("sv-SE");
    return { fecha, tokens: Object.values(uso).reduce((s, u) => s + (u.dias?.[fecha] ?? 0), 0) };
  });
}

// ---------- Sincronización de la carpeta de datos entre equipos ----------
// Si ~/.projecthub es un repo git con remoto (projecthub sync --remote <url>), aquí se guarda, se baja y se sube.
// Es la configuración del propio hub, no un proyecto del usuario: por eso sí hace commit y push él solo.

const run = (args, timeout = 20_000) =>
  new Promise((ok) => execFile("git", ["-C", dataDir(), ...args], { timeout }, (err, out, errOut) => ok({ ok: !err, out: String(out ?? "").trim(), err: String(errOut || err?.message || "").trim() })));

// Identidad para los commits de la carpeta de datos si el usuario no tiene una configurada
async function identidad() {
  return (await run(["config", "user.email"])).out ? [] : ["-c", "user.name=ProjectHub", "-c", "user.email=projecthub@localhost"];
}

export const syncActivo = () => existsSync(dataFile(".git"));

export async function syncData({ pull = true, push = true } = {}) {
  if (!syncActivo()) return { activo: false };
  ensureData(); // garantiza el .gitignore que deja fuera local.json y la caché
  const id = await identidad();
  await run(["add", "-A"]);
  let guardado = false;
  if ((await run(["status", "--porcelain"])).out) guardado = (await run([...id, "commit", "-q", "-m", `ProjectHub: cambios desde ${equipoActual()}`])).ok;
  if (!(await run(["remote"])).out) return { activo: true, remoto: false, guardado };
  const rama = (await run(["branch", "--show-current"])).out || "main";
  if (pull) {
    const r = await run([...id, "pull", "--no-rebase", "--no-edit", "-q", "origin", rama]);
    // Remoto vacío (primer equipo) no es un error; un conflicto sí: se deshace y se avisa
    if (!r.ok && !/couldn't find remote ref|no such ref/i.test(r.err)) {
      await run(["merge", "--abort"]);
      return { activo: true, ok: false, guardado, error: `No se pudo bajar la configuración: ${corta(r.err, 200)}` };
    }
  }
  if (push) {
    const r = await run(["push", "-q", "-u", "origin", rama]);
    if (!r.ok) return { activo: true, ok: false, guardado, error: `No se pudo subir la configuración: ${corta(r.err, 200)}` };
  }
  return { activo: true, ok: true, guardado };
}

// Primera vez: convierte la carpeta de datos en un repo y la une al remoto. Si el remoto ya tiene configuración
// (segundo equipo), gana la del remoto en lo que choque: la de este equipo queda en el historial de git.
export async function syncSetup(url) {
  ensureData(); // crea la carpeta y el .gitignore que deja fuera local.json y la caché
  if (!syncActivo()) await run(["init", "-q", "-b", "main"]);
  const id = await identidad();
  const remoto = (await run(["remote", "get-url", "origin"])).out;
  if (!remoto) await run(["remote", "add", "origin", url]);
  else if (remoto !== url) await run(["remote", "set-url", "origin", url]);
  await run(["add", "-A"]);
  if ((await run(["status", "--porcelain"])).out) await run([...id, "commit", "-q", "-m", `ProjectHub: configuración de ${equipoActual()}`]);
  const rama = (await run(["branch", "--show-current"])).out || "main";
  const f = await run(["fetch", "-q", "origin"], 30_000);
  if (!f.ok) return { ok: false, error: `No se pudo conectar con ${url}: ${corta(f.err, 200)}` };
  if ((await run(["rev-parse", "--verify", "--quiet", `origin/${rama}`])).ok) {
    const m = await run([...id, "merge", "-q", "--no-edit", "--allow-unrelated-histories", "-X", "theirs", `origin/${rama}`]);
    if (!m.ok) {
      await run(["merge", "--abort"]);
      return { ok: false, error: `No se pudo unir con la configuración del remoto: ${corta(m.err, 200)}` };
    }
  }
  const p = await run(["push", "-q", "-u", "origin", rama], 30_000);
  return p.ok ? { ok: true, rama } : { ok: false, error: `No se pudo subir: ${corta(p.err, 200)}` };
}
