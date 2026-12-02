#!/usr/bin/env node
// Servidor MCP de ProjectHub: intermediario entre una IA y los proyectos del usuario.
// Cualquier cliente MCP lo arranca por stdio (registrado como "project-hub"): Claude Code, Claude Desktop,
// Cursor, VS Code, Windsurf, Gemini CLI, Codex… No depende de ninguno: las instrucciones van en el propio
// servidor (instructions, avisos de cada herramienta y prompts).
// Las respuestas son breves por defecto y en texto: el detalle se da solo si la IA lo pide.
// Las instrucciones y las definiciones de las herramientas van en cada conversación: por eso son pocas
// herramientas, con descripciones cortas (hay un test con su máximo de tokens).

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  VERSION, scanProjects, findProject, getContext, listFiles, readProjectFile, indexedProjects, fetchDate, readHandoff,
  searchProjects, updateStatus, loadConfig, saveConfig, clearHandoff, withHubWrite, projectText,
  remoteOnlyProjects, cloneProject, fetchProjects, workReport, saveHandoff, saveMachineState, searchNotes,
} from "./lib/hub.mjs";
import { avisosHub, codeHash, equiposAtrasados, skillPrompt } from "./lib/instalacion.mjs";
import { INSTRUCTIONS, briefContext, briefText, gitLine, gitText, projectMap, projectsTable, recordUsage, statusText, syncData } from "./lib/resumen.mjs";
import { evidenceLine, evidenceSearch, projectChecks, shorten, taskReferences } from "./lib/busqueda.mjs";
import { blockers, evidence, listTasks, prepareTaskUpdate, taskBoard, taskPatch } from "./lib/tareas.mjs";
import { githubLine, linkedGitHub } from "./lib/github.mjs";

const loadedHash = codeHash();

const server = new McpServer({ name: "project-hub", title: "ProjectHub", version: VERSION }, { instructions: INSTRUCTIONS });

// JSON sin sangría: la IA lo lee igual y ocupa bastante menos
const texto = (data) => (typeof data === "string" ? data : JSON.stringify(data));
const tool = (name, config, handler) =>
  server.registerTool(name, config, async (args) => {
    try {
      const text = texto(await handler(args));
      recordUsage(name, text);
      return { content: [{ type: "text", text }] };
    } catch (e) {
      return { content: [{ type: "text", text: `Error: ${e.message}` }], isError: true };
    }
  });

// La configuración sincronizada entre equipos se baja antes de leer y se sube después de escribir.
// Nunca debe retrasar ni romper una herramienta.
const bajarConfig = () => Promise.race([
  syncData({ push: false }),
  new Promise((resolve) => setTimeout(resolve, 3000, { ok: false }).unref()),
]).catch(() => ({ ok: false }));
const subirConfig = () => void syncData().catch(() => {});

// Avisos del propio hub (servidor viejo, skills sin reinstalar): van delante de los del proyecto
const delHub = () => avisosHub({ loadedHash });
const lineasHub = (avisos) => avisos.map((a) => `[${a.nivel}] ProjectHub: ${a.mensaje} → ${a.accion}`);

const projectArg = z.string().describe("Nombre o prefijo");
const githubMode = z.enum(["cache", "actualizar"]);

function remoteNote(project, failed) {
  const date = fetchDate(project.path);
  return `Git remoto: ${failed ? "falló la consulta; " : ""}${date ? `último fetch registrado ${date.toISOString().slice(0, 16)}Z.` : "sin fetch registrado."}`;
}

async function focusedContext(project, query, github, failed, contexto) {
  const key = query.startsWith(project.name + "/") ? query : `${project.name}/${query}`;
  const task = taskBoard([project]).get(key.toLowerCase());
  const references = taskReferences(project, task?.titulo ?? query, task?.depende_de);
  const checks = projectChecks(project);
  const pending = task ? blockers(task, task.depende_de?.length ? taskBoard() : new Map()) : [];
  const handoff = task && readHandoff(project.path)?.text;
  const resume = handoff?.match?.(/^## Tarea\n([^\n]+)$/m)?.[1] === task?.id
    ? handoff?.match?.(/^## Siguiente\n([^\n]+)/m)?.[1] : null;
  const alerts = [...lineasHub(delHub()), ...project.avisos.filter((a) => a.nivel !== "info" && a.codigo !== "relevo_pendiente").map((a) => a.accion)];
  const state = github && task ? await linkedGitHub([task], github) : null;
  const instructions = contexto && project.contextFile && projectText(project, project.contextFile);
  return [
    `${project.name} · ${project.branch ? `rama ${project.branch} · ` : ""}${gitLine(project)}`,
    contexto && `Ruta: ${project.path}`,
    remoteNote(project, failed),
    task ? `${task.key} · ${task.estado} · ${task.titulo}` : `Tarea a localizar: ${shorten(query, 160)}`,
    task?.criterios?.length && `Criterios: ${task.criterios.slice(0, 3).map((text) => shorten(text, 100)).join(" | ")}${task.criterios.length > 3 ? " · más en .projecthub/tareas.json" : ""}`,
    pending.length && `Bloqueos: ${pending.join(" | ")}`,
    ...alerts,
    project.relevo && (resume ? `Relevo: ${resume}` : "Hay un relevo en .projecthub/relevo.md."),
    !pending.length && task?.estado !== "hecha" && !resume && `Siguiente: ${task?.siguiente ?? (task ? "revisar los criterios y el estado de la tarea" : references.length ? "revisar las referencias candidatas" : "concretar el objetivo con el usuario")}.`,
    references.length && `Referencias candidatas:\n${references.map((hit) => `- ${evidenceLine(hit, hit.proyecto !== project.name)}`).join("\n")}`,
    checks.length && `Validación disponible (package.json): ${checks.join(", ")}.`,
    ...(state ? [...state].map(([url, data]) => githubLine(url, data)) : task ? [task.issue, task.pr] : []),
    instructions && `--- ${project.contextFile} ---\n${instructions.trim()}`,
  ].filter(Boolean).join("\n");
}

tool(
  "list_projects",
  {
    title: "Listar proyectos",
    description: "Panorama de proyectos. tareas=true muestra trabajo y bloqueos.",
    inputSchema: {
      actualizar: z.boolean().optional().describe("false: solo local"),
      detalle: z.boolean().optional().describe("JSON"),
      tareas: z.boolean().optional(),
      project: projectArg.optional(),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ actualizar = true, detalle = false, tareas, project }) => {
    if (tareas) {
      const filter = project ? indexedProjects(project)[0].name : undefined;
      return listTasks(taskBoard(), { detail: detalle, project: filter });
    }
    const configSync = actualizar && await bajarConfig();
    const targets = project ? indexedProjects(project) : undefined;
    const fetchFallido = actualizar ? (await fetchProjects(targets, { reciente: 120_000, timeout: 3500 })).filter((r) => !r.ok).map((r) => r.project) : [];
    const projects = targets ? [findProject(targets[0].name)] : scanProjects({ write: actualizar }).projects;
    let noClonados = [];
    if (actualizar && !project) try {
      noClonados = (await remoteOnlyProjects()).map(({ name, repo, description, descripcion, pushedAt, private: priv }) => ({
        name, repo, descripcion: descripcion || description, ultimoPush: pushedAt?.slice(0, 10), privado: priv,
      }));
    } catch (e) {
      noClonados = `No se pudo consultar GitHub: ${e.message}`;
    }
    const remoto = !actualizar ? "Consulta local; remoto sin actualizar." : configSync?.ok === false ? "Configuración del hub sin actualizar." : "";
    if (detalle) {
      const clonados = projects.map(({ branches, remote, unloggedCommits, calidad, head, ...p }) => p);
      return { clonados, noClonadosEnEsteEquipo: noClonados, ...(fetchFallido.length && { fetchFallido }), ...(remoto && { remoto }) };
    }
    const hub = [
      ...lineasHub(delHub()),
      ...equiposAtrasados().map((e) => `[info] ProjectHub: el equipo ${e.equipo} tiene una versión anterior (${e.version}) → allí: git pull en el hub, npm ci, npm run instalar y reiniciar el cliente.`),
    ];
    const tabla = projectsTable(projects, { noClonados, fetchFallido });
    return [...hub, tabla, remoto].filter(Boolean).join("\n");
  },
);

tool(
  "clone_project",
  {
    title: "Clonar proyecto",
    description: "Clona en este equipo un repo de la cuenta de GitHub del usuario y lo añade al hub.",
    inputSchema: { repo: z.string().describe("Repo de GitHub o proyecto del hub") },
  },
  async ({ repo }) => {
    const p = await cloneProject(repo);
    return `Clonado ${p.name} en ${p.path}.${p.hasStatusMd ? "" : " No tiene STATUS.md."}${p.nextSteps[0] ? ` Siguiente paso: ${p.nextSteps[0]}` : ""}`;
  },
);

tool(
  "get_project_context",
  {
    title: "Contexto de un proyecto",
    description: "Retoma un proyecto. contexto=true si la sesión no está en su carpeta. detalle: git o completo (caro). tarea enfoca el resumen.",
    inputSchema: {
      project: projectArg,
      contexto: z.boolean().optional().describe("Añade ruta y contexto"),
      detalle: z.enum(["breve", "git", "completo"]).optional(),
      diff: z.boolean().optional(),
      tarea: z.string().trim().min(1).max(200).optional().describe("ID o tema"),
      actualizar: z.boolean().optional().describe("false: solo local"),
      github: githubMode.optional(),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ project, contexto = false, detalle = "breve", diff = false, tarea, actualizar = !tarea, github }) => {
    const [entry] = indexedProjects(project);
    const [results, sync] = actualizar ? await Promise.all([
      fetchProjects([entry], { reciente: 120_000, timeout: 3500 }),
      bajarConfig(),
    ]) : [[], null];
    const actual = findProject(entry.name);
    if (actualizar) saveMachineState([actual]);
    const failed = results.some((r) => !r.ok) && Boolean(actual.remote);
    const freshness = !actualizar || failed ? remoteNote(actual, failed) : "";
    const syncWarning = sync?.ok === false ? "Configuración del hub sin actualizar." : "";
    if (detalle === "completo") return { ...getContext(actual), ...(freshness && { remoto: freshness }), ...(syncWarning && { sincronizacion: syncWarning }) };
    const answer = detalle === "git" ? gitText(actual, { diff }) : tarea
      ? await focusedContext(actual, tarea, github, failed, contexto)
      : briefText(briefContext(actual, { contexto }), { avisosHub: delHub() });
    return [answer, (!tarea || detalle === "git") && freshness, syncWarning].filter(Boolean).join("\n");
  },
);

tool(
  "get_project_map",
  {
    title: "Mapa de un proyecto",
    description: "Carpetas, scripts y archivos principales. path lista una subcarpeta.",
    inputSchema: { project: projectArg, path: z.string().optional().describe("Subcarpeta a listar") },
    annotations: { readOnlyHint: true },
  },
  ({ project, path }) => {
    const p = findProject(project);
    if (path === undefined) return projectMap(p);
    const r = listFiles(p, path);
    return `${r.total} archivos${r.truncated ? ` (se muestran ${r.files.length}; acota con path)` : ""}:\n${r.files.join("\n")}`;
  },
);

tool(
  "read_project_file",
  {
    title: "Leer archivo",
    description: "Lee texto por rango de líneas o apartado Markdown.",
    inputSchema: {
      project: projectArg,
      path: z.string().describe("Ruta relativa al proyecto"),
      desde: z.number().int().min(1).optional(),
      hasta: z.number().int().min(1).optional(),
      seccion: z.string().optional(),
    },
    annotations: { readOnlyHint: true },
  },
  ({ project, path, desde, hasta, seccion }) => readProjectFile(findProject(project), path, { desde, hasta, seccion }),
);

tool(
  "search",
  {
    title: "Buscar",
    description: "Busca notas (por defecto, lo barato), código o todo.",
    inputSchema: {
      query: z.string(),
      en: z.enum(["notas", "codigo", "todo"]).optional(),
      project: projectArg.optional(),
      regex: z.boolean().optional(),
      max: z.number().int().min(1).max(200).optional(),
      ruta: z.string().optional(),
      tipo: z.enum(["codigo", "prueba", "doc", "nota", "commit"]).optional(),
    },
    annotations: { readOnlyHint: true },
  },
  ({ query, en, project, regex, max, ruta, tipo }) => {
    en ??= tipo || ruta ? "todo" : "notas";
    if (en === "todo") {
      if (regex) throw Error("Para regex usa en=\"codigo\".");
      const hits = evidenceSearch(query, { project, path: ruta, type: tipo, limit: Math.min(max ?? 6, 30) });
      return hits.length ? hits.map((hit) => evidenceLine(hit, !project)).join("\n") : "Sin referencias.";
    }
    const cabecera = (r, n, total) => `## ${r.project} (${total}${total > n ? `, se muestran ${n}` : ""})`;
    if (en === "notas") {
      const results = searchNotes(query, { project });
      if (!results.length) return "Nada anotado con esas palabras. Prueba con menos palabras o con en=\"codigo\".";
      return results.map((r) => `${cabecera(r, r.notas.length, r.total)}\n${r.notas.map((n) => `- ${n}`).join("\n")}`).join("\n\n");
    }
    const results = searchProjects(query, { project, regex, max, path: ruta });
    if (!results.length) return "Sin resultados.";
    return results.map((r) => `${cabecera(r, r.matches.length, r.total)}\n${r.matches.join("\n")}`).join("\n\n");
  },
);

tool(
  "update_status",
  {
    title: "Actualizar STATUS.md",
    description: "Guarda progreso, pruebas registradas o una tarea. Cerrar sesión retira el relevo. Usa viñetas breves.",
    inputSchema: {
      project: projectArg,
      sesion: z.array(z.string()).optional(),
      fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      completados: z.array(z.string()).optional().describe("Fragmentos únicos"),
      nuevos_pasos: z.array(z.string()).optional(),
      estado: z.string().optional(),
      decisiones: z.array(z.string()).optional(),
      problemas: z.array(z.string()).optional(),
      prioridad: z.enum(["alta", "media", "baja", "archivado"]).optional(),
      descripcion: z.string().optional(),
      tarea: taskPatch.optional(),
      pruebas: evidence.optional(),
    },
  },
  ({ project, nuevos_pasos, prioridad, descripcion, tarea, ...rest }) => withHubWrite(() => {
    const p = findProject(project);
    const out = [];
    const writeTask = tarea && prepareTaskUpdate(p, tarea, taskBoard());
    const hayFicha = Object.values(rest).some((v) => (Array.isArray(v) ? v.length : v)) || nuevos_pasos?.length;
    const status = hayFicha || !(prioridad || descripcion || tarea)
      ? updateStatus(p, { ...rest, nuevosPasos: nuevos_pasos ?? [], idioma: loadConfig().idioma }, { deferHandoff: true }) : null;
    if (prioridad || descripcion) {
      const config = loadConfig();
      config.projects ??= {};
      config.projects[p.name] = { ...config.projects[p.name], ...(descripcion && { descripcion }), ...(prioridad && { prioridad }) };
      saveConfig(config);
      out.push(`Hub: ${p.name}${prioridad ? ` con prioridad ${prioridad}` : ""}${descripcion ? `, descripción «${descripcion}»` : ""}.`);
    }
    if (writeTask) out.push(writeTask());
    if (status) {
      if (rest.sesion?.length && clearHandoff(p)) status.cambios.relevoBorrado = true;
      const actual = findProject(p.name);
      saveMachineState([actual]);
      const avisosGit = actual.avisos.filter((a) => ["cambios_sin_commit", "commits_sin_subir"].includes(a.codigo));
      out.push(statusText(p, status.cambios, status.steps.filter((s) => !s.done).length, avisosGit));
    }
    subirConfig();
    return out.join("\n");
  }),
);

tool(
  "save_handoff",
  {
    title: "Guardar relevo",
    description: "Deja el punto de reanudación, cambios y pruebas registradas para otro chat.",
    inputSchema: {
      project: projectArg,
      haciendo: z.string().describe("Qué y en qué punto quedó, para quien no vio el chat"),
      siguiente: z.string().describe("Paso inmediato concreto"),
      hecho: z.array(z.string()).optional(),
      notas: z.string().optional(),
      tarea: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/).optional(),
      pruebas: evidence.optional(),
    },
  },
  ({ project, ...datos }) => withHubWrite(() => {
    const p = findProject(project);
    if (datos.tarea && !taskBoard([p]).has(`${p.name}/${datos.tarea}`.toLowerCase())) throw Error("Tarea desconocida.");
    const r = saveHandoff(p, datos);
    saveMachineState([findProject(p.name)]);
    subirConfig();
    return `Relevo guardado en ${p.path}/${r.file}. En otro chat de este equipo ya se puede seguir. ` +
      (r.sinCommit + r.ahead
        ? `Para otro equipo hay que subirlo junto con ${r.sinCommit} archivos sin commit: propón commit (en wip/<tema> si no es para la rama principal) y push, solo si lo confirma.`
        : "Para otro equipo hay que hacer commit y push del relevo: propónselo.");
  }),
);

tool(
  "work_report",
  {
    title: "Informe de trabajo",
    description: "Informe de sesiones y commits. tareas=true resume bloqueos y fusiones en caché.",
    inputSchema: { dias: z.number().int().min(1).max(365).optional(), tareas: z.boolean().optional() },
    annotations: { readOnlyHint: true },
  },
  async ({ dias = 7, tareas }) => {
    const report = workReport({ dias });
    if (!tareas) return report;
    const board = taskBoard();
    const linked = [...board.values()].filter((task) => task.pr);
    const remote = await linkedGitHub(linked, "cache");
    const merged = [...remote].filter(([, state]) => state.fusionado?.slice(0, 10) >= report.desde);
    const blocked = [...board.values()].filter((task) => task.estado !== "hecha" && blockers(task, board).length);
    const section = (heading, rows) => `${heading} (${rows.length}):\n${rows.length ? rows.slice(0, 5).join("\n") : "—"}${rows.length > 5 ? "\n… más resultados" : ""}`;
    return [
      `${report.desde} a ${report.hasta}`,
      section("Trabajo anotado", report.proyectos.filter((p) => p.sesiones.length).map((p) =>
        `${p.project} · ${p.sesiones.length} sesiones (STATUS.md/HISTORY.md) · ${shorten(p.sesiones[0].puntos[0], 95)}`)),
      section("PR fusionados en caché", merged.map(([url, state]) => githubLine(url, state))),
      section("Bloqueos actuales", blocked.map((task) => `${task.key} · ${blockers(task, board)[0]}`)),
    ].join("\n");
  },
);

// Prompts: los mismos procedimientos que las skills de Claude Code, para cualquier cliente MCP.
// Se leen al pedirlos, así que un cambio en skills/ no exige reiniciar.
const prompt = (name, title, argsSchema, intro) =>
  server.registerPrompt(name, { title, description: skillPrompt(name).description, argsSchema }, (args) => ({
    messages: [{ role: "user", content: { type: "text", text: `${intro(args ?? {})}\n\n${skillPrompt(name).body}` } }],
  }));

prompt("proyectos", "Panorama de mis proyectos", {}, () => "Dame el panorama de mis proyectos siguiendo este procedimiento.");
prompt(
  "retomar",
  "Retomar un proyecto",
  { proyecto: z.string().optional().describe("Nombre del proyecto (vale un prefijo)") },
  ({ proyecto }) => (proyecto ? `Retomemos el proyecto «${proyecto}» siguiendo este procedimiento.` : "Quiero retomar un proyecto. Sigue este procedimiento."),
);
prompt("cerrar", "Cerrar la sesión de trabajo", {}, () => "Cerramos la sesión de trabajo. Guarda el progreso siguiendo este procedimiento.");
prompt("relevo", "Dejar un relevo para otro chat o equipo", {}, () => "Voy a seguir en otro chat o en otro equipo. Deja un relevo siguiendo este procedimiento.");

// Recursos: el estado de cada proyecto para adjuntarlo a mano en los clientes que lo permiten (sin gastar una llamada).
// Mismo texto que get_project_context breve, sin fetch para que sea instantáneo.
server.registerResource(
  "estado",
  new ResourceTemplate("projecthub://{proyecto}/estado", {
    list: () => ({ resources: indexedProjects().map((p) => ({ uri: `projecthub://${encodeURIComponent(p.name)}/estado`, name: `${p.name} · estado` })) }),
    complete: { proyecto: (v) => indexedProjects().map((p) => p.name).filter((n) => n.toLowerCase().startsWith(String(v ?? "").toLowerCase())) },
  }),
  { title: "Estado de un proyecto", description: "Dónde se quedó, avisos y siguiente paso", mimeType: "text/plain" },
  (uri, { proyecto }) => {
    const [entry] = indexedProjects(decodeURIComponent(String(proyecto)));
    const text = briefText(briefContext(findProject(entry.name)), { avisosHub: delHub() });
    recordUsage("recurso:estado", text);
    return { contents: [{ uri: uri.href, mimeType: "text/plain", text }] };
  },
);

await server.connect(new StdioServerTransport());
