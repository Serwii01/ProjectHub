// Núcleo del hub: escaneo de repos, acceso seguro a archivos y manejo de STATUS.md.
// Lo usan scan.mjs (CLI), mcp-server.mjs (Claude) y dashboard.mjs (web).

import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readdirSync, writeFileSync, statSync, lstatSync, realpathSync, mkdirSync, copyFileSync, rmSync, rmdirSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, basename, dirname, isAbsolute, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, hostname } from "node:os";

export const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const VERSION = JSON.parse(readFileSync(join(HUB, "package.json"), "utf8")).version;

// Los datos del usuario viven fuera del código, en ~/.projecthub (o donde diga PROJECTHUB_HOME),
// para que el hub se pueda instalar con npm y actualizar sin perder nada:
//   config.json  común a todos los equipos del usuario: proyectos, exclusiones, usuario de GitHub
//   local.json   propio de cada equipo: carpetas a escanear, dónde clonar, token opcional
//   cache/, projects.json, PROJECTS.md   generados
// Se calcula en cada llamada para que los tests puedan apuntar a una carpeta temporal.
export const dataDir = () => resolve(process.env.PROJECTHUB_HOME || join(homedir(), ".projecthub"));
export const dataFile = (...parts) => join(dataDir(), ...parts);

const toPosix = (p) => p.replace(/\\/g, "/");
const defaultConfig = () => ({ github: { user: "", hideForks: true, ignore: [] }, exclude: [], projects: {} });
const defaultLocal = () => {
  const home = toPosix(homedir());
  const roots = ["Documents", "Documents/Proyectos", "Projects", "projects", "code", "dev", "src"].map((d) => `${home}/${d}`).filter((d) => existsSync(d));
  const cloneDir = roots[0] ?? `${home}/Projects`;
  return { roots: roots.length ? roots : [cloneDir], cloneDir, githubToken: "" };
};

// Crea la carpeta de datos la primera vez. Si el hub se usaba desde su repo (versión 1),
// se trae de allí hub.config.json y hub.local.json.
export function ensureData() {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  const seed = (name, legacy, fallback) => {
    const file = join(dir, name);
    if (existsSync(file)) return;
    if (existsSync(join(HUB, legacy))) return copyFileSync(join(HUB, legacy), file);
    // Si un git pull acaba de borrar el archivo del repo (dejó de versionarse en la versión 2), se recupera del historial
    const borrado = existsSync(join(HUB, ".git")) && git(HUB, "log", "-1", "--diff-filter=D", "--format=%H", "--", legacy);
    const previo = borrado && git(HUB, "show", `${borrado}^:${legacy}`);
    writeFileSync(file, previo ? previo + "\n" : JSON.stringify(fallback(), null, 2) + "\n");
  };
  seed("config.json", "hub.config.json", defaultConfig);
  seed("local.json", "hub.local.json", defaultLocal);
  // Por si el usuario sincroniza esta carpeta con git entre sus equipos
  if (!existsSync(join(dir, ".gitignore"))) writeFileSync(join(dir, ".gitignore"), "local.json\ncache/\nbackups/\nprojects.json\nPROJECTS.md\n");
  return dir;
}

export const loadConfig = () => ({ ...defaultConfig(), ...JSON.parse(readFileSync(join(ensureData(), "config.json"), "utf8")) });
export const saveConfig = (config) => withHubWrite(() => writeAtomic(join(ensureData(), "config.json"), JSON.stringify(config, null, 2) + "\n"));
export const loadLocal = () => ({ ...defaultLocal(), ...JSON.parse(readFileSync(join(ensureData(), "local.json"), "utf8")) });
export const saveLocal = (local) => writeFileSync(join(ensureData(), "local.json"), JSON.stringify(local, null, 2) + "\n");

// Archivo de contexto del proyecto: el que cada IA lee al abrir la carpeta. Se usa el primero que exista.
export const CONTEXT_FILES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".github/copilot-instructions.md", ".cursorrules"];
export const contextFileOf = (dir) => CONTEXT_FILES.find((f) => visibleFile({ path: dir }, f)) ?? null;
// Los commits que solo tocan las fichas no cuentan como trabajo
const NO_FICHAS = [".", ...CONTEXT_FILES.map((f) => `:!${f}`), ":!STATUS.md", ":!HISTORY.md", ":!.projecthub"];

// ---------- Equipos: qué trabajo sin subir hay en cada ordenador del usuario ----------
// Cada equipo anota en datos/equipos/<nombre>.json los proyectos que tiene con commits sin subir o cambios
// sin commit. Si la carpeta de datos se sincroniza (projecthub sync), los demás equipos lo ven y avisan.

export const equipoActual = () => String(loadLocal().equipo || hostname()).trim();
const equipoFile = () => dataFile("equipos", `${equipoActual().replace(/[^\w.-]+/g, "_")}.json`);
const claveDe = (p) => (p.repo || p.name).toLowerCase();

// Anota el estado de estos proyectos. Con replace, lo que no venga se da por limpio.
// La fecha solo cambia si cambia el estado, para no generar cambios en cada escaneo.
// Versión del hub instalada en este equipo: commit del clon si lo es, para saber qué equipo va por detrás
export const hubInfo = () => ({ version: VERSION, commit: (existsSync(join(HUB, ".git")) && git(HUB, "rev-parse", "HEAD")) || null });

export function saveMachineState(projects, { replace = false } = {}) {
  try {
    const previo = readJson(equipoFile());
    const antes = previo?.proyectos ?? {};
    const hub = hubInfo();
    const ahora = replace ? {} : { ...antes };
    for (const p of projects) {
      const k = claveDe(p);
      if (!p.ahead && !p.uncommitted) {
        delete ahora[k];
        continue;
      }
      const e = { name: p.name, branch: p.branch, ahead: p.ahead, uncommitted: p.uncommitted, head: p.head };
      const igual = antes[k] && Object.keys(e).every((c) => antes[k][c] === e[c]);
      ahora[k] = { ...e, at: igual ? antes[k].at : new Date().toISOString() };
    }
    if (JSON.stringify(antes) === JSON.stringify(ahora) && JSON.stringify(previo?.hub) === JSON.stringify(hub)) return;
    mkdirSync(dataFile("equipos"), { recursive: true });
    writeFileSync(equipoFile(), JSON.stringify({ equipo: equipoActual(), hub, proyectos: ahora }, null, 2) + "\n");
  } catch {
    // es información de apoyo: si no se puede escribir, el hub sigue funcionando
  }
}

export function loadOtherMachines() {
  const dir = dataFile("equipos");
  if (!existsSync(dir)) return [];
  const yo = equipoActual();
  return readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => readJson(join(dir, f))).filter((e) => e?.equipo && e.equipo !== yo);
}

// Pura. Trabajo de un proyecto que quedó sin subir en otros equipos. `llego(hash)` dice si ese commit ya está aquí:
// entonces sus commits se subieron después de anotarlo y solo cuentan los cambios sin commit.
export function pendingElsewhere(states, clave, llego = () => false) {
  return states
    .map((s) => ({ equipo: s.equipo, ...s.proyectos?.[clave] }))
    .filter((e) => e.at)
    .map(({ equipo, ahead, uncommitted, head, at }) => ({ equipo, ahead: ahead && llego(head) ? 0 : ahead || 0, uncommitted: uncommitted || 0, at }))
    .filter((e) => e.ahead || e.uncommitted);
}

// ---------- Relevo: lo que estaba a medias cuando se acabó un chat ----------
// Vive en el repo (.projecthub/relevo.md) para que viaje con git, y se borra al cerrar la sesión.

const RELEVO = ".projecthub/relevo.md";

export function readHandoff(dir) {
  const text = projectText({ path: dir }, RELEVO)?.trim();
  if (!text) return null;
  const m = text.match(/^# Relevo — (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) · equipo (.+?) · rama (\S+)/);
  return { fecha: m?.[1] ?? null, equipo: m?.[2] ?? null, text };
}

export const saveHandoff = (project, data, options) => withHubWrite(() => writeHandoff(project, data, options));

function writeHandoff(project, { haciendo, hecho = [], siguiente, notas, tarea, pruebas = [] } = {}, { ahora = new Date() } = {}) {
  if (!haciendo?.trim() || !siguiente?.trim()) throw new Error("Hacen falta «haciendo» (qué se estaba haciendo) y «siguiente» (el paso inmediato).");
  const dir = project.path;
  const file = projectWritePath(project, RELEVO);
  const sinCommit = git(dir, "status", "--short").split("\n").filter(Boolean);
  const head = git(dir, "rev-parse", "--short", "HEAD");
  const lista = (items) => items.map((x) => `- ${x}`).join("\n");
  const text = [
    `# Relevo — ${ahora.toLocaleDateString("sv-SE")} ${ahora.toTimeString().slice(0, 5)} · equipo ${equipoActual()} · rama ${project.branch || "?"}${head ? ` @ ${head}` : ""}`,
    `## Haciendo\n${haciendo.trim()}`,
    tarea && `## Tarea\n${tarea}`,
    hecho.length ? `## Hecho\n${lista(hecho)}` : "",
    pruebas.length ? `## Pruebas registradas\n${lista(pruebas.map(testEvidence))}` : "",
    `## Siguiente\n${siguiente.trim()}`,
    sinCommit.length ? `## Archivos sin commit en ${equipoActual()}\n${lista(sinCommit.slice(0, 30))}${sinCommit.length > 30 ? `\n- … y ${sinCommit.length - 30} más` : ""}` : "",
    notas?.trim() ? `## Notas\n${notas.trim()}` : "",
  ].filter(Boolean).join("\n\n");
  mkdirSync(dirname(file), { recursive: true });
  writeAtomic(file, text + "\n");
  return { file: RELEVO, sinCommit: sinCommit.length, ahead: project.ahead ?? 0 };
}

// Lo último que escribió el usuario, sacado del transcript JSONL de Claude Code. Pura: recibe el texto.
// Se saltan resultados de herramientas, mensajes del sistema, subagentes y bloques <etiqueta>…</etiqueta>.
export function pedidosDelTranscript(jsonl, n = 3) {
  const out = [];
  for (const linea of jsonl.split("\n")) {
    let m;
    try {
      m = JSON.parse(linea);
    } catch {
      continue;
    }
    if (m?.type !== "user" || m.isMeta || m.isSidechain || m.message?.role !== "user") continue;
    const c = m.message.content;
    const partes = typeof c === "string" ? [c] : Array.isArray(c) && !c.some((b) => b.type === "tool_result") ? c.filter((b) => b.type === "text").map((b) => b.text) : [];
    const texto = partes.join("\n").replace(/<([\w-]+)[^>]*>[\s\S]*?<\/\1>/g, "").replace(/\s+/g, " ").trim();
    if (texto) out.push(texto.length > 300 ? `${texto.slice(0, 299)}…` : texto);
  }
  return out.slice(-n);
}

// Relevo sin IA, para el hook PreCompact: lo que hay en git y lo último que pidió el usuario. No pisa un relevo
// escrito por la IA (con /relevo), que siempre es mejor; sí uno automático anterior.
export const RELEVO_AUTO = "automático, antes de compactar";
export function autoHandoff(project, pedidos = [], opts) {
  const previo = readHandoff(project.path);
  if (previo && !previo.text.includes(RELEVO_AUTO)) return null;
  const hoy = git(project.path, "log", "--since=midnight", "-8", "--format=%h %s").split("\n").filter(Boolean);
  return saveHandoff(project, {
    haciendo: pedidos.length ? `Lo último que pidió el usuario:\n${pedidos.map((x) => `- «${x}»`).join("\n")}` : "No consta: la conversación se compactó sin mensajes del usuario a mano.",
    hecho: hoy.map((x) => `commit ${x}`),
    siguiente: "Sigue con lo último que pidió el usuario si está claro por el contexto; si no, pregúntale. Revisa antes los archivos sin commit.",
    notas: `Relevo ${RELEVO_AUTO}: lo escribió el hub sin IA. Al cerrar con /cerrar se borra solo.`,
  }, opts);
}

export const clearHandoff = (project) => withHubWrite(() => removeHandoff(project));

function removeHandoff(project) {
  const file = projectWritePath(project, RELEVO);
  if (!existsSync(file)) return false;
  rmSync(file);
  try {
    rmdirSync(join(project.path, ".projecthub")); // solo si quedó vacía
  } catch {
    // tiene más cosas
  }
  return true;
}

// "https://github.com/Serwii01/geohub.git" -> "geohub"
export const repoSlug = (remote) => remote?.match(/github\.com[/:][^/]+\/([^/]+?)(\.git)?\/?$/i)?.[1] ?? null;

// Datos manuales de un proyecto: por nombre de carpeta o por nombre del repo en GitHub,
// para que coincidan aunque la carpeta se llame distinto en cada equipo
function metaFor(config, folder, slug) {
  const entries = Object.entries(config.projects ?? {});
  const lower = slug?.toLowerCase();
  // 1) el repo coincide con el declarado; 2) la carpeta coincide con el nombre y no declara otro repo
  const hit =
    (lower && entries.find(([, m]) => m.repo?.toLowerCase() === lower)) ||
    entries.find(([name, m]) => name.toLowerCase() === folder.toLowerCase() && (!m.repo || !lower));
  return hit ?? [folder, {}];
}

export const git = (cwd, ...args) => {
  try {
    return execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", cwd, ...args], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024, timeout: 5000,
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    }).trimEnd();
  } catch {
    return "";
  }
};

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

// ---------- Escaneo ----------

// Detecta tecnologías en la raíz y un nivel por debajo (p. ej. BackEnd/, angular/)
function detectStack(dir) {
  const stack = new Set();
  const dirs = [dir];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (!entry.startsWith(".") && visiblePath({ path: dir }, entry) && statSafe(p)?.isDirectory()) dirs.push(p);
  }
  for (const d of dirs) {
    const text = (name) => projectText({ path: dir }, relative(dir, join(d, name)));
    const json = (name) => {
      try { return JSON.parse(text(name)); } catch { return null; }
    };
    const pkg = json("package.json");
    if (pkg) {
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps["@angular/core"]) stack.add("Angular");
      if (deps.react) stack.add("React");
      if (deps.vue) stack.add("Vue");
      if (deps.astro) stack.add("Astro");
      if (deps.next) stack.add("Next.js");
      if (deps.nuxt) stack.add("Nuxt");
      if (deps.svelte || deps["@sveltejs/kit"]) stack.add("Svelte");
      if (deps.express) stack.add("Express");
      if (deps["drizzle-orm"]) stack.add("Drizzle");
      if (deps.firebase) stack.add("Firebase");
      if (deps.leaflet) stack.add("Leaflet");
      if (deps.three) stack.add("Three.js");
      if (deps.vite) stack.add("Vite");
      if (deps.typescript) stack.add("TypeScript");
      if (deps["@supabase/supabase-js"]) stack.add("Supabase");
      if (deps.tailwindcss) stack.add("Tailwind");
    }
    if (existsSync(join(d, "composer.json"))) {
      const composer = json("composer.json");
      stack.add(composer?.require?.["laravel/framework"] ? "Laravel" : "PHP");
    }
    if (existsSync(join(d, "pom.xml"))) {
      const pom = text("pom.xml");
      if (pom !== null) stack.add(pom.includes("spring-boot") ? "Spring Boot" : "Java/Maven");
    }
    const has = (...names) => names.some((n) => existsSync(join(d, n)));
    if (has("pyproject.toml", "requirements.txt", "setup.py")) {
      const py = ["pyproject.toml", "requirements.txt"].map((n) => text(n)?.toLowerCase() ?? "").join("\n");
      stack.add(py.includes("django") ? "Django" : py.includes("fastapi") ? "FastAPI" : py.includes("flask") ? "Flask" : "Python");
    }
    if (has("go.mod")) stack.add("Go");
    if (has("Cargo.toml")) stack.add("Rust");
    if (has("pubspec.yaml")) stack.add("Flutter");
    if (has("Gemfile")) stack.add("Ruby");
    if (has("build.gradle", "build.gradle.kts")) stack.add("Gradle");
    if (has("docker-compose.yml", "compose.yaml", "Dockerfile")) stack.add("Docker");
    if (existsSync(join(d, "vercel.json"))) stack.add("Vercel");
    if (existsSync(join(d, "supabase"))) stack.add("Supabase");
  }
  if (stack.size === 0 && existsSync(join(dir, "index.html"))) stack.add("HTML/JS");
  return [...stack];
}

// Commits con trabajo real posteriores al último commit que tocó STATUS.md, es decir,
// lo que se hizo sin pasar por /cerrar. Si STATUS.md tiene cambios sin commit, se da por recién actualizado.
function unloggedCommits(dir) {
  if (git(dir, "status", "--porcelain", "--", "STATUS.md")) return { since: new Date().toISOString(), commits: [] };
  const [hash, since] = git(dir, "log", "-1", "--format=%H%x00%cI", "--", "STATUS.md").split("\0");
  if (!hash) return { since: null, commits: [] };
  const commits = git(dir, "log", "--no-merges", "--format=%h%x00%cI%x00%s", `${hash}..HEAD`, "--", ...NO_FICHAS)
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [h, at, message] = l.split("\0");
      return { hash: h, at, message };
    });
  return { since, commits };
}

function scanRepo(dir, config, otros = loadOtherMachines()) {
  const remote = origenDe(dir) || null;
  const relevo = readHandoff(dir);
  const [name, meta] = metaFor(config, basename(dir), repoSlug(remote));
  // Último commit con trabajo real: ignora los que solo tocan CLAUDE.md / STATUS.md
  const [lastDate = "", lastMsg = "", lastAt = ""] = (
    git(dir, "log", "-1", "--format=%cs%x00%s%x00%cI", "--", ...NO_FICHAS) || git(dir, "log", "-1", "--format=%cs%x00%s%x00%cI")
  ).split("\0");
  const dirty = git(dir, "status", "--porcelain").split("\n").filter(Boolean).length;
  // Sin upstream configurado, compara con origin/<rama> si existe
  const branch = git(dir, "branch", "--show-current");
  const base = git(dir, "rev-parse", "--abbrev-ref", "@{upstream}") || (git(dir, "rev-parse", "--verify", "--quiet", `origin/${branch}`) && `origin/${branch}`);
  const upstream = base ? git(dir, "rev-list", "--left-right", "--count", `${base}...HEAD`).split(/\s+/) : [];
  // Días naturales en hora local (la fecha del commit, sin hora, se leería como UTC y podría dar -1)
  const daysAgo = lastDate ? Math.max(0, Math.floor((Date.now() - new Date(`${lastDate}T00:00:00`)) / 86400000)) : null;
  const status = readStatus(dir);
  const unlogged = status ? unloggedCommits(dir) : { since: null, commits: [] };
  const contextFile = contextFileOf(dir);
  const contextMd = contextFile ? projectText({ path: dir }, contextFile) : null;
  const project = {
    name,
    path: toPosix(dir),
    remote,
    repo: repoSlug(remote),
    branch,
    branches: git(dir, "branch", "--format=%(refname:short)").split("\n").filter(Boolean),
    lastCommit: { date: lastDate, message: lastMsg, daysAgo, at: lastAt },
    // Ficha desactualizada: commits con trabajo hechos después de la última vez que se guardó STATUS.md
    statusUpdatedAt: unlogged.since,
    statusStale: unlogged.commits.length > 0,
    unloggedCount: unlogged.commits.length,
    unloggedCommits: unlogged.commits.slice(0, 40),
    uncommitted: dirty,
    ahead: Number(upstream[1] || 0),
    behind: Number(upstream[0] || 0),
    upstream: base || null,
    defaultBranch: git(dir, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").replace(/^origin\//, "") || null,
    stack: detectStack(dir),
    contextFile,
    hasContextFile: contextFile !== null,
    // El archivo de contexto se carga entero en cada sesión: su tamaño es coste fijo
    contextTokens: contextMd === null ? 0 : Math.ceil(contextMd.length / 4),
    hasStatusMd: status !== null,
    estadoActual: status?.estado ?? "",
    nextSteps: status?.steps.filter((s) => !s.done).map((s) => s.text) ?? [],
    ...meta,
    // Repos que son fuente de este proyecto (p. ej. los diseños de drogedex)
    fuentes: Object.entries(config.projects ?? {}).filter(([, m]) => m.fuenteDe === name).map(([n]) => n),
    head: git(dir, "rev-parse", "HEAD") || null,
    // Trabajo a medias que dejó un chat anterior (el texto se lee aparte, con readHandoff)
    relevo: relevo && { fecha: relevo.fecha, equipo: relevo.equipo },
    ...(toPosix(resolve(dir)).toLowerCase() === toPosix(HUB).toLowerCase() && { esHub: true }),
  };
  // Trabajo de este proyecto que quedó sin subir en otro equipo del usuario
  project.otrosEquipos = pendingElsewhere(otros, claveDe(project), (hash) => Boolean(hash) && git(dir, "cat-file", "-t", hash) === "commit");
  project.calidad = [...(status ? lintStatus(status) : []), ...(contextMd !== null ? lintContext(contextMd, contextFile) : [])];
  project.avisos = computeAvisos(project);
  project.siguienteAccion = siguienteAccion(project);
  return project;
}

// URL de origin leída de .git/config: lanzar git por cada repo cuesta ~40 ms en Windows y el índice se recorre a menudo.
// Si .git no es una carpeta normal (worktree, submódulo) o no se entiende, se pregunta a git.
export function origenDe(dir) {
  try {
    const m = readFileSync(join(dir, ".git", "config"), "utf8").match(/\[remote "origin"\][^[]*?^\s*url\s*=\s*(.+?)\s*$/m);
    return m ? m[1] : "";
  } catch {
    return git(dir, "remote", "get-url", "origin");
  }
}

// Índice ligero de repos (sin leer su estado): nombre, carpeta y repo de GitHub
function repoIndex() {
  const config = loadConfig();
  const seen = new Set();
  const index = [];
  for (const root of loadLocal().roots) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root)) {
      const dir = join(root, entry);
      if (entry.startsWith(".") || config.exclude?.includes(entry) || seen.has(dir) || !existsSync(join(dir, ".git"))) continue;
      seen.add(dir);
      const remote = origenDe(dir) || null;
      const repo = repoSlug(remote);
      index.push({ name: metaFor(config, entry, repo)[0], dir, repo, remote });
    }
  }
  return index;
}

export function scanProjects({ write = true } = {}) {
  const config = loadConfig();
  const otros = loadOtherMachines();
  const projects = repoIndex().map((r) => scanRepo(r.dir, config, otros));
  projects.sort((a, b) => (b.lastCommit.date || "").localeCompare(a.lastCommit.date || ""));
  const registry = { generatedAt: new Date().toISOString(), projects };
  if (write) {
    saveMachineState(projects, { replace: true });
    writeFileSync(dataFile("projects.json"), JSON.stringify(registry, null, 2) + "\n");
    writeFileSync(dataFile("PROJECTS.md"), renderMarkdown(projects));
  }
  return registry;
}

export function renderMarkdown(projects) {
  const rows = projects.map((p) => {
    const flags = [p.uncommitted && `${p.uncommitted} sin commit`, p.ahead && `${p.ahead} sin push`, p.behind && `${p.behind} por bajar`].filter(Boolean).join(", ");
    const age = p.lastCommit.daysAgo === null ? "—" : p.lastCommit.daysAgo === 0 ? "hoy" : `hace ${p.lastCommit.daysAgo} d`;
    return `| **${p.name}** | ${p.prioridad ?? "—"} | ${p.stack.join(", ")} | ${age} — ${p.lastCommit.message} | ${p.branch} | ${flags || "limpio"} | ${p.nextSteps[0] ?? (p.hasStatusMd ? "—" : "_sin STATUS.md_")} |`;
  });
  return `# Mis proyectos

_Generado por \`scan.mjs\` el ${new Date().toLocaleString("es-ES")}_

| Proyecto | Prioridad | Stack | Último commit | Rama | Git | Siguiente paso |
|---|---|---|---|---|---|---|
${rows.join("\n")}
`;
}

// Resuelve un nombre: exacto (también por repo de GitHub), luego prefijo y luego subcadena.
// Si varios encajan por igual no elige: pide concretar.
export function resolveName(list, name) {
  const q = String(name).toLowerCase();
  const low = (s) => (s ?? "").toLowerCase();
  const exact = list.find((p) => low(p.name) === q) ?? list.find((p) => low(p.repo) === q);
  if (exact) return exact;
  for (const test of [(p) => low(p.name).startsWith(q), (p) => low(p.name).includes(q)]) {
    const hits = list.filter(test);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) throw new Error(`"${name}" es ambiguo: ${hits.map((p) => p.name).join(", ")}. Pregunta al usuario cuál quiere.`);
  }
  throw new Error(`No hay ningún proyecto llamado "${name}" en este equipo. Proyectos: ${list.map((p) => p.name).join(", ")}. Si existe en GitHub, usa clone_project.`);
}

export function findProject(name) {
  return scanRepo(resolveName(repoIndex(), name).dir, loadConfig());
}

// Para búsquedas y tareas basta el índice ligero; no hace falta calcular el estado Git de todos.
export function indexedProjects(name) {
  const index = repoIndex();
  return (name ? [resolveName(index, name)] : index).map(({ name, dir, repo, remote }) => ({ name, path: dir, repo, remote }));
}

// Proyecto registrado que contiene una carpeta (lo usan los hooks). Null si no es uno de los del hub.
// Entrada del índice del repo que contiene `dir` (barato: no escanea). Sirve para hacer el fetch antes del escaneo.
export function repoAt(dir) {
  const top = git(dir, "rev-parse", "--show-toplevel");
  if (!top) return null;
  return repoIndex().find((r) => toPosix(resolve(r.dir)).toLowerCase() === toPosix(resolve(top)).toLowerCase()) ?? null;
}

export function projectAt(dir) {
  const hit = repoAt(dir);
  return hit ? scanRepo(hit.dir, loadConfig()) : null;
}

// Comprobación barata para el hook de fin de turno: commits sin anotar y commits sin subir (sin fetch)
export function unloggedAt(dir) {
  const top = git(dir, "rev-parse", "--show-toplevel");
  if (!top || !existsSync(join(top, "STATUS.md"))) return null;
  const inRoot = loadLocal().roots.some((r) => toPosix(resolve(r)).toLowerCase() === toPosix(dirname(resolve(top))).toLowerCase());
  if (!inRoot) return null;
  const ahead = Number(git(top, "rev-list", "--count", "@{upstream}..HEAD")) || 0;
  return { name: basename(top), commits: unloggedCommits(top).commits, ahead };
}

// Recordatorios del hook Stop: cada uno, una vez por sesión. Pura: recibe lo que devuelve unloggedAt y los ya dados.
export function recordatoriosFin(r, dados = []) {
  if (!r) return [];
  const out = [];
  const n = r.commits.length;
  if (n && !dados.includes("anotar")) out.push({ clave: "anotar", texto: `${r.name} tiene ${n} ${n === 1 ? "commit" : "commits"} sin anotar en STATUS.md. Cuando acabes, usa /cerrar.` });
  // Sin anotar va primero: /cerrar ya pregunta por el push al final
  else if (r.ahead && !dados.includes("subir")) out.push({ clave: "subir", texto: `${r.name} tiene ${r.ahead} ${r.ahead === 1 ? "commit" : "commits"} sin subir: el otro equipo no los verá hasta hacer push.` });
  return out;
}

// ---------- Avisos: qué debe hacer Claude según el estado del proyecto ----------

// Calidad de STATUS.md. Pura: recibe lo que devuelve readStatus.
export function lintStatus(status) {
  const out = [];
  const pending = status.steps.filter((s) => !s.done);
  if (!status.estado) out.push("«Estado actual» está vacío.");
  if (!pending.length) out.push("No hay siguientes pasos pendientes.");
  for (const s of pending) {
    if (s.text.replace(/[`*]/g, "").trim().split(/\s+/).length < 3) out.push(`Paso demasiado vago: «${s.text}».`);
  }
  if (/AAAA-MM-DD/.test(status.text)) out.push("Sigue la entrada de ejemplo de la plantilla en «Última sesión».");
  // La ficha se relee en cada sesión: lo que pese aquí se paga siempre
  const tokens = Math.ceil(status.text.length / 4);
  if (tokens > STATUS_BUDGET) out.push(`STATUS.md ocupa unos ${tokens} tokens (lo razonable son ${STATUS_BUDGET}): resume las sesiones en viñetas cortas; el detalle ya está en git.`);
  else if (status.text.split("\n").some((l) => /^\s*[-*]\s/.test(l) && l.length > 500)) out.push("Hay viñetas de más de 500 caracteres en STATUS.md: una línea o dos por viñeta bastan.");
  return out;
}

export function lintContext(text, file = "El archivo de contexto") {
  return /comando|command|npm run|```/i.test(text) ? [] : [`${file} no explica cómo arrancar o compilar el proyecto.`];
}

export const STATUS_BUDGET = 1500; // tokens aproximados
export const CONTEXT_BUDGET = 1200; // el archivo de contexto se carga entero en cada sesión
const NIVEL = { alto: 0, medio: 1, info: 2 };
const commits = (n) => `${n} ${n === 1 ? "commit" : "commits"}`;
const archivos = (n) => `${n} ${n === 1 ? "archivo" : "archivos"}`;

// Avisos ordenados por urgencia. Pura: solo mira los campos de scanRepo; `accion` es la instrucción para Claude.
export function computeAvisos(p) {
  const a = [];
  const add = (nivel, codigo, mensaje, accion) => a.push({ nivel, codigo, mensaje, accion });
  const upstreamBranch = p.upstream?.replace(/^origin\//, "");

  if (p.behind && p.ahead) {
    add("alto", "ramas_divergidas", `${commits(p.behind)} en GitHub y ${p.ahead} aquí sin subir.`,
      "Revisa qué archivos tocan ambos lados (git log y git diff). Propón git pull --no-rebase; nunca hagas force push.");
  } else if (p.behind) {
    add("alto", "commits_por_bajar", `${commits(p.behind)} por bajar: hay trabajo de otro equipo.`,
      (p.uncommitted
        ? "Hay cambios locales sin commit: pregunta al usuario cómo seguir antes de hacer git pull."
        : "Propón git pull antes de nada. El STATUS.md bueno es el que llega con el pull.") +
        // El propio hub: el código nuevo no se usa hasta reinstalar y reiniciar el cliente
        (p.esHub ? " Después del pull, en la carpeta del hub: npm ci y npm run instalar (con confirmación), y que el usuario reinicie su cliente de IA." : ""));
  }
  for (const e of p.otrosEquipos ?? []) {
    const que = [e.ahead && `${commits(e.ahead)} sin subir`, e.uncommitted && `${archivos(e.uncommitted)} sin commit`].filter(Boolean).join(" y ");
    add("alto", "sin_subir_en_otro_equipo", `En el equipo ${e.equipo} quedó trabajo que no está aquí: ${que} (visto el ${e.at.slice(0, 10)}).`,
      "Dilo antes de trabajar: lo que se haga aquí puede chocar con ello. Lo mejor es subirlo desde aquel equipo primero; si el usuario decide seguir, que sea en otros archivos.");
  }
  if (p.relevo) {
    add("alto", "relevo_pendiente", `Hay un relevo${p.relevo.fecha ? ` del ${p.relevo.fecha}` : ""}${p.relevo.equipo ? ` (equipo ${p.relevo.equipo})` : ""}: un chat anterior dejó trabajo a medias.`,
      "Continúa desde el relevo: es más reciente que «Última sesión». Si cita archivos sin commit que aquí no están, se quedaron en el otro equipo: dilo. Al cerrar la sesión con update_status se borra solo.");
  }
  if (p.statusStale) {
    add("medio", "ficha_desactualizada", `STATUS.md no recoge ${commits(p.unloggedCount)} posterior${p.unloggedCount === 1 ? "" : "es"}.`,
      "No des «Última sesión» por lo último hecho. Resume esos commits y ofrece anotarlos con update_status, con la fecha real de cada día.");
  }
  if (!p.hasStatusMd) add("medio", "sin_status", "No tiene STATUS.md.", "Ofrece crearlo analizando el repo.");
  if (!p.hasContextFile) add("medio", "sin_contexto", "No tiene archivo de contexto (AGENTS.md o CLAUDE.md).", "Ofrece crearlo analizando el repo, con el nombre que lea la IA que se está usando.");
  if (p.uncommitted) add("medio", "cambios_sin_commit", `${archivos(p.uncommitted)} sin commit.`, "Dilo al usuario y pregúntale antes de hacer commit.");
  if (p.ahead && !p.behind) add("medio", "commits_sin_subir", `${commits(p.ahead)} sin subir.`, "Recuérdalo al cerrar: sin push, el otro equipo no los ve. Pregunta antes de hacer push.");
  if (upstreamBranch && p.branch && upstreamBranch !== p.branch) {
    add("info", "rama_con_otro_nombre", `La rama ${p.branch} sigue a ${p.upstream}.`, `git push a secas falla: usa git push origin HEAD:${upstreamBranch}, y solo con confirmación.`);
  } else if (p.defaultBranch && p.branch && p.branch !== p.defaultBranch) {
    add("info", "rama_secundaria", `Estás en ${p.branch}, no en ${p.defaultBranch}.`, "Tenlo presente al publicar: lo que se despliega suele salir de la rama principal.");
  }
  if (p.fuenteDe) {
    add("info", "fuente_de_otro", `Este repo es una fuente de ${p.fuenteDe}.`, `Los cambios no llegan solos a ${p.fuenteDe}: hay que reimportarlos allí. Avísalo tras subirlos.`);
  }
  if (p.fuentes?.length) add("info", "tiene_fuentes", `Partes de este proyecto vienen de: ${p.fuentes.join(", ")}.`, "Los cambios de esas partes se hacen en su repo, no aquí.");
  if (p.noEditar?.length) add("info", "no_editar", `No editar a mano: ${p.noEditar.join(", ")}.`, "Son archivos generados y se pierden al regenerarlos. Nunca los edites; cambia su origen.");
  for (const r of p.reglas ?? []) add("info", "regla", r, r);
  if (!p.prioridad) add("info", "sin_prioridad", "No tiene prioridad en el hub.", "Si el usuario la indica, guárdala con update_status (prioridad).");
  if (p.prioridad !== "archivado" && (p.lastCommit?.daysAgo ?? 0) > 30) add("info", "inactivo", `${p.lastCommit.daysAgo} días sin tocar.`, "Pregunta si sigue activo o se archiva.");
  for (const c of p.calidad ?? []) add("info", "calidad_ficha", c, "Corrígelo con update_status al cerrar la sesión.");
  // No es secundario: se paga en cada sesión y solo se arregla si alguien lo propone
  if (p.contextTokens > CONTEXT_BUDGET) {
    add("info", "contexto_largo", `${p.contextFile} ocupa unos ${p.contextTokens} tokens y se carga entero en cada sesión (lo razonable son ${CONTEXT_BUDGET}).`,
      `Al cerrar, ofrece pasar a docs/ lo que no haga falta en cada sesión (historia, detalles de una parte concreta), dejando un enlace. Nunca quites comandos, convenciones ni reglas, y no lo toques sin confirmación.`);
  }
  return a.sort((x, y) => NIVEL[x.nivel] - NIVEL[y.nivel]);
}

export function siguienteAccion(p) {
  const urgente = p.avisos?.find((x) => x.nivel !== "info");
  if (urgente) return urgente.accion;
  return p.nextSteps?.length ? `Seguir con: ${p.nextSteps[0]}` : "No hay siguiente paso definido: pregunta al usuario qué quiere hacer.";
}

// ---------- Acceso seguro a archivos ----------

const BLOCKED = [/(^|\/)\.env(?:$|\.(?!example(?:\/|$)))/i, /(^|\/)(?:node_modules|\.git|vendor)(?:\/|$)/i, /\.(pem|key|p12|pfx|jks)$/i];
const inside = (root, path) => {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
};

export function safePath(project, rel = "") {
  const root = resolve(project.path);
  const full = resolve(root, rel);
  const check = (base, path) => {
    if (!inside(base, path)) {
      throw new Error("Ruta fuera del proyecto.");
    }
    if (BLOCKED.some((re) => re.test(toPosix(relative(base, path))))) {
      throw new Error(`Acceso bloqueado por seguridad: ${rel}`);
    }
  };
  check(root, full);
  const realRoot = realpathSync(root);
  // Si el archivo aún no existe, comprueba el directorio real en el que se crearía.
  let parent = full;
  while (parent !== root && !lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent);
  check(realRoot, resolve(realpathSync(parent), relative(parent, full)));
  return full;
}

function visiblePath(project, rel) {
  try { return safePath(project, rel); } catch { return null; }
}

function visibleFile(project, rel) {
  const file = visiblePath(project, rel);
  return file && statSafe(file)?.isFile() ? file : null;
}

export function projectText(project, rel) {
  const file = visibleFile(project, rel);
  return file ? readText(file) : null;
}

export function projectWritePath(project, rel) {
  const file = safePath(project, rel);
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (st && !st.isFile()) throw new Error(`${rel} debe ser un archivo normal para escribir.`);
  return file;
}

export function writeAtomic(file, text) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const mode = lstatSync(file, { throwIfNoEntry: false })?.mode & 0o777;
    writeFileSync(temporary, text, { flag: "wx", mode: mode || 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

// MCP, hooks y dashboard pueden escribir desde procesos distintos. Las secciones
// críticas son síncronas y pueden llamar a otras escrituras del mismo hub.
let editing = false;
// Un bloqueo sin dueño vivo, o de hace más de un minuto, es de un proceso que murió a mitad
function lockHuerfano(lock, ahora = Date.now()) {
  try {
    if (ahora - statSync(lock).mtimeMs > 60_000) return true;
    const pid = Number(readFileSync(lock, "utf8"));
    if (!pid) return false; // recién creado: aún no ha escrito su pid
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // EPERM: el proceso existe pero es de otro usuario. Cualquier otro error (ESRCH, un pid fuera de
    // rango según el sistema, o el bloqueo ya retirado) es que no queda dueño.
    return error.code !== "EPERM";
  }
}
export function withHubWrite(operation) {
  if (editing) return operation();
  const dir = dataFile("cache");
  const lock = join(dir, "escritura.lock");
  mkdirSync(dir, { recursive: true });
  let fd;
  // Espera un poco a otra escritura (son de milisegundos) y retira el bloqueo de un proceso que ya no existe
  for (let intento = 0; fd === undefined; intento++) {
    try {
      fd = openSync(lock, "wx", 0o600);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (lockHuerfano(lock)) { rmSync(lock, { force: true }); continue; }
      if (intento >= 15) throw Error(`Hay otra edición del hub en curso. Reintenta cuando termine (${lock}).`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  editing = true;
  try {
    writeFileSync(fd, String(process.pid));
    return operation();
  } finally {
    editing = false;
    try { closeSync(fd); } finally { rmSync(lock, { force: true }); }
  }
}

const statSafe = (p) => {
  try {
    return statSync(p);
  } catch {
    return null;
  }
};

// Lista archivos versionados o no ignorados (respeta .gitignore)
export function listFiles(project, sub = "", limit = 400) {
  const dir = safePath(project, sub);
  const out = git(project.path, "--literal-pathspecs", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", relative(project.path, dir) || ".");
  const files = [...new Set(out.split("\0"))].filter((f) => f && visiblePath(project, f));
  return { total: files.length, files: files.slice(0, limit), truncated: files.length > limit };
}

// Lee un archivo entero o solo un rango de líneas (desde/hasta, empezando en 1). Sin rango, corta a maxBytes
// y dice cómo pedir el resto, para no gastar contexto en archivos grandes.
// `seccion`: en un Markdown, solo el apartado «## …» cuyo título empieza así (los de STATUS.md valen también
// en el otro idioma). Leer «Decisiones» cuesta una fracción de leer la ficha entera.
export function readProjectFile(project, rel, { maxBytes = 60_000, desde, hasta, seccion } = {}) {
  const full = safePath(project, rel);
  const st = statSafe(full);
  if (!st) throw new Error(`No existe: ${rel}`);
  if (st.isDirectory()) throw new Error(`${rel} es una carpeta; lístala con get_project_map y path.`);
  if (!st.isFile()) throw new Error(`${rel} debe ser un archivo normal.`);
  const buf = readFileSync(full);
  if (buf.subarray(0, 8000).includes(0)) throw new Error(`${rel} parece binario.`);
  if (seccion) {
    const sections = splitSections(buf.toString("utf8").replace(/\r\n/g, "\n")).filter((s) => s.title !== null);
    const clave = Object.entries(SECCIONES).find(([es, en]) => [es, en].some((n) => n.toLowerCase().startsWith(seccion.toLowerCase())))?.[0];
    const s = (clave && findSection(sections, clave)) || sections.find((x) => x.title.toLowerCase().startsWith(seccion.toLowerCase()));
    if (!s) throw new Error(`${rel} no tiene el apartado «${seccion}». Tiene: ${sections.map((x) => x.title).join(", ") || "ninguno"}.`);
    return `## ${s.title}\n${s.body.trimEnd()}`;
  }
  if (desde || hasta) {
    const lines = buf.toString("utf8").split(/\r?\n/);
    const a = Math.max(1, desde ?? 1);
    const b = Math.min(lines.length, hasta ?? a + 399);
    if (a > lines.length) throw new Error(`${rel} solo tiene ${lines.length} líneas.`);
    return `[${rel}: líneas ${a}–${b} de ${lines.length}]\n${lines.slice(a - 1, b).join("\n")}`;
  }
  if (st.size <= maxBytes) return buf.toString("utf8");
  const text = buf.subarray(0, maxBytes).toString("utf8");
  const vistas = text.split("\n").length - 1;
  return `${text.slice(0, text.lastIndexOf("\n"))}\n\n[… cortado en la línea ${vistas}: el archivo ocupa ${st.size} bytes. Pide el resto con desde=${vistas + 1}, o busca con search (en="codigo").]`;
}

// Por proyecto se devuelven pocas coincidencias (más si se busca en uno solo); `total` dice cuántas hay
export function grepProject(project, patterns, { regex = false, path = "", perFile, mayusculas = false, excluir = [] } = {}) {
  const scope = relative(project.path, safePath(project, path));
  const out = git(project.path, "grep", "-n", "-z", "-I", "--untracked", regex ? "-E" : "-F", ...(mayusculas ? [] : ["-i"]),
    ...(perFile ? ["-m", String(perFile)] : []), ...patterns.flatMap((p) => ["-e", p]), "--",
    scope ? `:(top,literal)${toPosix(scope)}` : ".", ":!*lock*", ":!*.min.*", ":!dist", ":!*.map", ...excluir.map((e) => `:!${e}`));
  const allowed = new Map();
  const hits = [];
  for (const [, file, line, text] of out.matchAll(/([^\0]+)\0(\d+)\0([^\n]*)(?:\n|$)/g)) {
    if (!allowed.has(file)) allowed.set(file, Boolean(visibleFile(project, file)));
    if (allowed.get(file)) hits.push({ file, line: Number(line), text });
  }
  return hits;
}

export function searchProjects(query, { project, regex = false, max, path } = {}) {
  const targets = indexedProjects(project);
  const maxPerProject = max ?? (project ? 25 : 8);
  const results = [];
  for (const p of targets) {
    const lines = grepProject(p, [query], { regex, path }).map(({ file, line, text }) => `${file}:${line}:${text}`);
    if (lines.length) results.push({ project: p.name, total: lines.length, matches: lines.slice(0, maxPerProject).map((l) => (l.length > 200 ? `${l.slice(0, 200)}…` : l)) });
  }
  return results;
}

// ---------- Git ----------

// git fetch en paralelo para saber si hay commits nuevos subidos desde otro equipo
// `reciente` (ms): se salta el fetch si el último fue hace menos de eso. Hace que abrir una sesión sea instantáneo
// sin perder los avisos de commits por bajar: el remoto no cambia en unos minutos.
export const fetchReciente = (dir, ms, ahora = Date.now()) => {
  const fecha = fetchDate(dir);
  return fecha !== null && ahora - fecha.getTime() < ms;
};

export function fetchDate(dir) {
  try {
    const direct = join(dir, ".git", "FETCH_HEAD");
    const path = existsSync(join(dir, ".git", "config")) ? direct : git(dir, "rev-parse", "--git-path", "FETCH_HEAD");
    return path ? statSync(resolve(dir, path)).mtime : null;
  } catch {
    return null;
  }
}

export async function fetchProjects(projects = indexedProjects(), { timeout = 30_000, reciente = 0 } = {}) {
  const { execFile } = await import("node:child_process");
  const run = (p) =>
    reciente && fetchReciente(p.path, reciente)
      ? { project: p.name, ok: true, saltado: true }
      : new Promise((ok) =>
          execFile("git", ["-C", p.path, "fetch", "--quiet", "--prune"], { timeout }, (err) => ok({ project: p.name, ok: !err })),
        );
  return Promise.all(projects.filter((p) => p.remote).map(run));
}

export function gitSummary(project, { diff = false } = {}) {
  const dir = project.path;
  const summary = {
    branch: project.branch,
    ahead: project.ahead,
    behind: project.behind,
    status: git(dir, "status", "--short"),
    branches: git(dir, "branch", "-vv"),
    log: git(dir, "log", "-15", "--format=%h %cs %s"),
  };
  if (diff) summary.diff = projectDiff(project);
  return summary;
}

export function projectDiff(project) {
  const dir = project.path;
  const files = git(dir, "diff", "--no-renames", "--name-only", "-z").split("\0").filter((f) => f && visiblePath(project, f));
  if (!files.length) return "";
  const args = ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-renames"];
  return git(dir, ...args, "--stat", "--", ...files) + "\n\n" + git(dir, ...args, "--", ...files).slice(0, 30_000);
}

// Comentarios TODO, FIXME y HACK en el código: en mayúsculas y detrás de un marcador de comentario.
// Sin eso, «todo» en español sale en cualquier texto. La documentación no cuenta.
// Sin \b: git grep -E usa el ERE del sistema y el de macOS no lo admite.
export const TODO_RE = "(//|#|/\\*|\\*|<!--|--|;)[[:space:]]*(TODO|FIXME|HACK)([^[:alnum:]_]|$)";
export function todos(project, limit = 20) {
  return grepProject(project, [TODO_RE], { regex: true, perFile: limit, mayusculas: true, excluir: ["*.md", "*.txt"] })
    .slice(0, limit).map(({ file, line, text }) => `${file}:${line}:${text}`);
}

// ---------- STATUS.md ----------

// Git en Windows (autocrlf) deja los archivos con CRLF: se normaliza a LF para que los regex por línea funcionen
const readText = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const STATUS_TEMPLATE = (idioma = "es") => readText(join(HUB, "templates", idioma === "en" ? "STATUS.en.md" : "STATUS.md"));

function splitSections(text) {
  // [{ title, body }] — el primer elemento (title null) es la cabecera antes del primer "## "
  const parts = text.split(/^## /m);
  return [{ title: null, body: parts[0] }, ...parts.slice(1).map((p) => {
    const nl = p.indexOf("\n");
    return { title: p.slice(0, nl === -1 ? undefined : nl).trim(), body: nl === -1 ? "" : p.slice(nl + 1) };
  })];
}

const joinSections = (sections) => sections.map((s) => (s.title === null ? s.body : `## ${s.title}\n${s.body}`)).join("");
// Los apartados de STATUS.md se reconocen en español y en inglés; internamente se nombran en español
const SECCIONES = {
  "Estado actual": "Current status",
  "Siguientes pasos": "Next steps",
  "Última sesión": "Last session",
  "Decisiones": "Decisions",
  "Problemas conocidos": "Known issues",
};
const findSection = (sections, name) => {
  const nombres = [name, SECCIONES[name]].filter(Boolean).map((n) => n.toLowerCase());
  return sections.find((s) => nombres.some((n) => s.title?.toLowerCase().startsWith(n)));
};
// Una ficha está en inglés si usa alguno de los títulos ingleses
const enIngles = (sections) => sections.some((s) => Object.values(SECCIONES).some((n) => s.title?.toLowerCase().startsWith(n.toLowerCase())));

export function readStatus(dir) {
  const text = projectText({ path: dir }, "STATUS.md");
  if (text === null) return null;
  const sections = splitSections(text);
  const estado = (findSection(sections, "Estado actual")?.body ?? "").replace(/<!--[\s\S]*?-->/g, "").trim();
  const steps = (findSection(sections, "Siguientes pasos")?.body ?? "")
    .split("\n")
    .map((l) => l.match(/^\s*[-*]\s*(?:\[( |x|X)\]\s*)?(.*)$/))
    .filter((m) => m && m[2].trim())
    .map((m) => ({ done: m[1]?.toLowerCase() === "x", text: m[2].trim() }));
  return { text, estado, steps };
}

// Aplica cambios a STATUS.md: estado, sesión nueva, pasos completados/nuevos
// `idioma` ("es" o "en") solo cuenta al crear la ficha: una que ya existe conserva el idioma de sus títulos.
export const testEvidence = ({ comando, resultado }) => `Prueba registrada (${resultado}): ${comando}`;

export const updateStatus = (project, changes, options) => withHubWrite(() => writeStatus(project, changes, options));

function writeStatus(project, { estado, sesion = [], fecha, completados = [], nuevosPasos = [], decisiones = [], problemas = [], idioma = "es", pruebas = [] }, { deferHandoff = false } = {}) {
  if (fecha && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new Error(`Fecha no válida: ${fecha}. Usa AAAA-MM-DD.`);
  if (!estado && !sesion.length && !pruebas.length && !completados.length && !nuevosPasos.length && !decisiones.length && !problemas.length) {
    throw new Error("No hay nada que actualizar.");
  }
  const cambios = { pasosQuitados: [], pasosAnadidos: [], noEncontrados: [], ambiguos: [], sesionesDescartadas: 0 };
  const file = projectWritePath(project, "STATUS.md");
  const sections = splitSections(existsSync(file) ? readText(file) : STATUS_TEMPLATE(idioma));
  const ingles = enIngles(sections);
  const ensure = (name) => {
    let s = findSection(sections, name);
    if (!s) sections.push((s = { title: ingles ? SECCIONES[name] : name, body: "\n" }));
    return s;
  };

  if (estado) ensure("Estado actual").body = `${estado.trim()}\n\n`;

  const pasos = ensure("Siguientes pasos");
  if (completados.length || nuevosPasos.length) {
    let lines = pasos.body.split("\n").filter((l) => l.trim() && !/^\s*[-*]\s*(\[ \]\s*)?$/.test(l));
    // Lo completado se quita: el histórico ya queda en "Última sesión" y en git.
    // Un fragmento debe señalar un único paso: si no, no se toca nada y se informa.
    for (const c of completados) {
      const hits = lines.filter((l) => /^\s*[-*]\s/.test(l) && l.toLowerCase().includes(c.toLowerCase()));
      if (hits.length === 1) {
        lines = lines.filter((l) => l !== hits[0]);
        cambios.pasosQuitados.push(hits[0].replace(/^\s*[-*]\s*(\[[ xX]\]\s*)?/, ""));
      } else (hits.length ? cambios.ambiguos : cambios.noEncontrados).push(c);
    }
    for (const p of nuevosPasos) {
      if (lines.some((l) => l.toLowerCase().includes(p.toLowerCase()))) continue;
      lines.push(`- [ ] ${p}`);
      cambios.pasosAnadidos.push(p);
    }
    pasos.body = lines.join("\n") + "\n\n";
  }

  let sesiones = null;
  if (sesion.length || pruebas.length) {
    const s = ensure("Última sesión");
    // Fecha local (no UTC) salvo que se indique otra, p. ej. al anotar commits de un día anterior
    const day = fecha ?? new Date().toLocaleDateString("sv-SE");
    const entries = s.body.split(/^(?=### )/m).filter((e) => e.startsWith("### ") && !/AAAA-MM-DD/.test(e));
    // Si ya hay una entrada de ese día, se añaden las viñetas a ella en vez de duplicarla
    const i = entries.findIndex((e) => e.startsWith(`### ${day}\n`) || e.startsWith(`### ${day} `));
    const previo = i === -1 ? "" : entries[i].trimEnd();
    const bullets = uniqueBullets([...sesion, ...pruebas.map(testEvidence)], previo);
    cambios.sesion = day;
    if (i !== -1 && bullets) entries[i] = `${previo}
${bullets}

`;
    else if (i === -1) entries.push(`### ${day}
${bullets}

`);
    // Más reciente primero (las cabeceras empiezan por la fecha AAAA-MM-DD)
    entries.sort((a, b) => b.slice(4, 14).localeCompare(a.slice(4, 14)));
    sesiones = { s, entries };
  }

  const append = (name, items) => {
    if (!items.length) return;
    const s = ensure(name);
    const previo = s.body.replace(/<!--[\s\S]*?-->\n?/g, "").trimEnd();
    const bullets = uniqueBullets(items, previo);
    if (bullets) s.body = previo + "\n" + bullets + "\n\n";
  };
  append("Decisiones", decisiones);
  append("Problemas conocidos", problemas);
  if (estado) cambios.estado = true;
  if (decisiones.length) cambios.decisiones = decisiones.length;
  if (problemas.length) cambios.problemas = problemas.length;

  // Quedan como mucho 5 sesiones, y menos si la ficha pasa del presupuesto (siempre al menos las 2 últimas,
  // para no perder el hilo). Las demás pasan a HISTORY.md, que no se relee en cada sesión pero se busca con search.
  if (sesiones) {
    const { s, entries } = sesiones;
    const cuerpo = (n) => "\n" + entries.slice(0, n).map((e) => e.trimEnd() + "\n\n").join("");
    let n = Math.min(5, entries.length);
    const ocupa = () => {
      s.body = cuerpo(n);
      return Math.ceil(joinSections(sections).length / 4);
    };
    while (n > 2 && ocupa() > STATUS_BUDGET) n--;
    s.body = cuerpo(n);
    const viejas = entries.slice(n);
    cambios.sesionesDescartadas = viejas.length;
    if (viejas.length) {
      const hist = projectWritePath(project, "HISTORY.md");
      const previo = existsSync(hist) ? readText(hist).replace(/^# .*\n+(?:>.*\n+)?/, "") : "";
      // Si falló el guardado de STATUS.md, el historial puede contener ya estas sesiones.
      const nuevas = viejas.filter((e) => !previo.includes(e.trimEnd()));
      if (nuevas.length) writeAtomic(hist, `# Historial de sesiones\n\n> Sesiones antiguas de STATUS.md, de más reciente a más antigua. No hace falta leerlo al retomar.\n\n${nuevas.map((e) => e.trimEnd() + "\n\n").join("")}${previo}`.trimEnd() + "\n");
      cambios.historial = "HISTORY.md";
    }
  }

  writeAtomic(file, joinSections(sections).trimEnd() + "\n");
  if (sesion.length && !deferHandoff && clearHandoff(project)) cambios.relevoBorrado = true;
  return { ...readStatus(project.path), cambios };
}

function uniqueBullets(items, previo) {
  const bullets = new Set(previo.split(/\n(?=- |### )/).map((part) => part.trimEnd()));
  return [...new Set(items.map((item) => "- " + item.trimEnd()))].filter((item) => !bullets.has(item)).join("\n");
}

// Marca o desmarca un paso concreto (lo usa el dashboard)
export const toggleStep = (project, text, done) => withHubWrite(() => writeStep(project, text, done));

function writeStep(project, text, done) {
  const file = projectWritePath(project, "STATUS.md");
  const lines = readText(file).split("\n");
  const i = lines.findIndex((l) => /^\s*[-*]\s*\[( |x|X)\]/.test(l) && l.includes(text));
  if (i === -1) throw new Error("Paso no encontrado.");
  lines[i] = lines[i].replace(/\[( |x|X)\]/, done ? "[x]" : "[ ]");
  writeAtomic(file, lines.join("\n"));
  return readStatus(project.path);
}

export function addStep(project, text) {
  return updateStatus(project, { nuevosPasos: [text] });
}

// ---------- GitHub: repos que existen en la cuenta pero no están clonados en este equipo ----------

export async function githubRepos({ force = false } = {}) {
  const config = loadConfig();
  const user = config.github?.user;
  if (!user) return [];
  const cacheFile = dataFile("cache", "github.json");
  if (!force && existsSync(cacheFile)) {
    const cache = JSON.parse(readFileSync(cacheFile, "utf8"));
    if (cache.user === user && Date.now() - cache.at < 15 * 60_000) return cache.repos;
  }
  const { githubToken } = loadLocal();
  // Con token se ven también los privados (/user/repos); sin token, solo los públicos
  const url = githubToken
    ? "https://api.github.com/user/repos?per_page=100&sort=pushed&affiliation=owner"
    : `https://api.github.com/users/${encodeURIComponent(user)}/repos?per_page=100&sort=pushed`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(3000),
    headers: { Accept: "application/vnd.github+json", "User-Agent": "project-hub", ...(githubToken && { Authorization: `Bearer ${githubToken}` }) },
  });
  if (!res.ok) throw new Error(`GitHub respondió ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const repos = (await res.json()).map((r) => ({
    repo: r.name,
    description: r.description ?? "",
    url: r.html_url,
    cloneUrl: r.clone_url,
    private: r.private,
    fork: r.fork,
    archived: r.archived,
    language: r.language,
    pushedAt: r.pushed_at,
  }));
  mkdirSync(dirname(cacheFile), { recursive: true });
  writeFileSync(cacheFile, JSON.stringify({ user, at: Date.now(), repos }, null, 2));
  return repos;
}

export async function remoteOnlyProjects({ force = false } = {}) {
  const config = loadConfig();
  const ignore = new Set((config.github?.ignore ?? []).map((x) => x.toLowerCase()));
  const cloned = new Set(repoIndex().map((p) => p.repo?.toLowerCase()).filter(Boolean));
  return (await githubRepos({ force }))
    .filter((r) => !cloned.has(r.repo.toLowerCase()) && !ignore.has(r.repo.toLowerCase()) && !(r.fork && config.github?.hideForks !== false))
    .map((r) => {
      const [name, meta] = metaFor(config, r.repo, r.repo);
      return { name, ...r, ...meta };
    });
}

// Oculta un repo de GitHub de la lista de "no clonados" (en todos los equipos)
export function hideRepo(repoName) {
  const config = loadConfig();
  config.github ??= {};
  config.github.ignore = [...new Set([...(config.github.ignore ?? []), repoName])];
  saveConfig(config);
  return config.github.ignore;
}

// Clona un repo de la cuenta en la carpeta de clonado de este equipo
export async function cloneProject(repoName) {
  const repos = await githubRepos();
  const repo = repos.find((r) => r.repo.toLowerCase() === String(repoName).toLowerCase())
    ?? repos.find((r) => metaFor(loadConfig(), r.repo, r.repo)[0].toLowerCase() === String(repoName).toLowerCase());
  if (!repo) throw new Error(`"${repoName}" no está en tu cuenta de GitHub.`);
  const { cloneDir } = loadLocal();
  const target = join(cloneDir, repo.repo);
  if (existsSync(target)) throw new Error(`Ya existe la carpeta ${toPosix(target)}.`);
  mkdirSync(cloneDir, { recursive: true });
  try {
    execFileSync("git", ["clone", repo.cloneUrl, target], { stdio: ["ignore", "pipe", "pipe"], timeout: 10 * 60_000 });
  } catch (e) {
    throw new Error(`No se pudo clonar: ${e.stderr?.toString().trim() || e.message}`);
  }
  scanProjects();
  return findProject(repo.repo);
}

export function getContext(project) {
  const read = (f) => projectText(project, f);
  const { avisos, siguienteAccion, ...datos } = project;
  return {
    // Lo primero: qué hacer ahora y qué tener en cuenta
    siguienteAccion,
    avisos,
    relevo: readHandoff(project.path)?.text ?? null,
    project: datos,
    // Archivo de contexto del proyecto (AGENTS.md, CLAUDE.md…): cómo está hecho
    contextFile: project.contextFile,
    contextMd: project.contextFile ? read(project.contextFile) : null,
    statusMd: read("STATUS.md"),
    git: gitSummary(project),
    todos: todos(project),
  };
}

// ---------- Informe: qué se ha hecho en los últimos días ----------

// Entradas de «Última sesión» de un STATUS.md. Pura: [{ fecha, puntos }]
const vinetas = (body) => body.split("\n").map((l) => l.match(/^\s*[-*]\s+(?:\[[ xX]\]\s*)?(.*\S)/)?.[1]).filter(Boolean);
const sesionesDe = (body) =>
  body
    .split(/^(?=### )/m)
    .map((e) => {
      const fecha = e.match(/^### (\d{4}-\d{2}-\d{2})/)?.[1];
      const puntos = vinetas(e.split("\n").slice(1).join("\n"));
      return fecha && puntos.length ? { fecha, puntos } : null;
    })
    .filter(Boolean);

export function parseSessions(text) {
  return sesionesDe(findSection(splitSections(text.replace(/\r\n/g, "\n")), "Última sesión")?.body ?? "");
}

// ---------- Memoria: decisiones, problemas y sesiones de todos los proyectos ----------

const norm = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// Lo anotado en las fichas de un proyecto, como notas sueltas. Pura: recibe los textos.
export function notesOf(statusText = "", historyText = "") {
  const sections = splitSections(statusText.replace(/\r\n/g, "\n"));
  const de = (name) => findSection(sections, name)?.body.replace(/<!--[\s\S]*?-->/g, "") ?? "";
  const estado = de("Estado actual").trim();
  return [
    ...vinetas(de("Decisiones")).map((t) => ({ tipo: "Decisión", texto: t })),
    ...vinetas(de("Problemas conocidos")).map((t) => ({ tipo: "Problema", texto: t })),
    ...(estado ? [{ tipo: "Estado", texto: estado.replace(/\s+/g, " ") }] : []),
    ...[...sesionesDe(de("Última sesión")), ...sesionesDe(historyText.replace(/\r\n/g, "\n"))].flatMap((s) => s.puntos.map((t) => ({ tipo: `Sesión ${s.fecha}`, texto: t }))),
  ];
}

// Busca en lo que ya está escrito sobre los proyectos (decisiones, problemas, sesiones), sin leer código.
// Encaja la nota que contiene todas las palabras, sin distinguir mayúsculas ni acentos.
export function searchNotes(query, { project, max = 5, projects } = {}) {
  const palabras = norm(query).split(/\s+/).filter((w) => w.length > 1);
  if (!palabras.length) throw new Error("Indica al menos una palabra de dos letras o más.");
  const targets = projects ?? indexedProjects(project);
  const leer = (p, f) => projectText(p, f) ?? "";
  const results = [];
  for (const p of targets) {
    const hits = notesOf(leer(p, "STATUS.md"), leer(p, "HISTORY.md")).filter((n) => palabras.every((w) => norm(n.texto).includes(w)));
    if (hits.length) results.push({ project: p.name, total: hits.length, notas: hits.slice(0, project ? max * 3 : max).map((n) => `${n.tipo}: ${n.texto.length > 320 ? `${n.texto.slice(0, 320)}…` : n.texto}`) });
  }
  return results;
}

// ---------- Sincronizar todo: bajar y subir lo que se pueda sin riesgo ----------

// Qué se haría en cada proyecto. Pura. Solo avance rápido: lo que necesite una decisión se deja y se dice por qué.
export function syncPlan(projects) {
  const acciones = [];
  const omitidos = [];
  for (const p of projects) {
    if (!p.behind && !p.ahead) continue;
    const otraRama = p.upstream && p.branch && p.upstream.replace(/^origin\//, "") !== p.branch;
    if (p.behind && p.ahead) omitidos.push({ name: p.name, motivo: `ramas divergidas (${p.behind} por bajar y ${p.ahead} sin subir)` });
    else if (p.behind && p.uncommitted) omitidos.push({ name: p.name, motivo: `${p.behind} por bajar, pero hay ${p.uncommitted} archivos sin commit` });
    else if (p.behind) acciones.push({ name: p.name, path: p.path, accion: "pull", n: p.behind });
    else if (otraRama) omitidos.push({ name: p.name, motivo: `la rama ${p.branch} sigue a ${p.upstream}` });
    else acciones.push({ name: p.name, path: p.path, accion: "push", n: p.ahead });
  }
  return { acciones, omitidos };
}

export async function runSyncPlan(acciones, { timeout = 60_000 } = {}) {
  const { execFile } = await import("node:child_process");
  const run = (a) =>
    new Promise((ok) =>
      execFile("git", ["-C", a.path, ...(a.accion === "pull" ? ["pull", "--ff-only", "--quiet"] : ["push", "--quiet"])], { timeout }, (err, _out, errOut) =>
        ok({ name: a.name, accion: a.accion, n: a.n, ok: !err, ...(err && { error: String(errOut || err.message).trim().split("\n").slice(-2).join(" ").slice(0, 200) }) }),
      ),
    );
  return Promise.all(acciones.map(run));
}

// Sesiones anotadas y commits sin anotar de todos los proyectos desde hace `dias` días
export function workReport({ dias = 7, projects = scanProjects({ write: false }).projects, hoy = new Date() } = {}) {
  const desde = new Date(hoy.getTime() - dias * 86400000).toLocaleDateString("sv-SE");
  const proyectos = [];
  for (const p of projects) {
    const status = projectText(p, "STATUS.md") ?? "";
    const sessions = [...parseSessions(status), ...sesionesDe(projectText(p, "HISTORY.md") ?? "")].filter((s) => s.fecha >= desde);
    const sesiones = [...new Set(sessions.map((s) => s.fecha))].sort().reverse().map((fecha) => ({
      fecha,
      puntos: [...new Set(sessions.filter((s) => s.fecha === fecha).flatMap((s) => s.puntos))],
    }));
    const sinAnotar = (p.unloggedCommits ?? []).filter((c) => c.at.slice(0, 10) >= desde).map((c) => `${c.at.slice(0, 10)} ${c.message}`);
    if (sesiones.length || sinAnotar.length) proyectos.push({ project: p.name, sesiones, ...(sinAnotar.length && { commitsSinAnotar: sinAnotar }) });
  }
  const dias_ = new Set(proyectos.flatMap((p) => p.sesiones.map((s) => s.fecha)));
  return { desde, hasta: hoy.toLocaleDateString("sv-SE"), diasConSesion: dias_.size, proyectos };
}
