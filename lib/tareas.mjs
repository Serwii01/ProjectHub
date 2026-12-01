import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { indexedProjects, projectText, projectWritePath, writeAtomic } from "./hub.mjs";
import { githubLink } from "./github.mjs";

const FILE = ".projecthub/tareas.json";
const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/);
const line = (max) => z.string().trim().min(1).max(max).regex(/^[^\r\n]+$/);
const link = (type) => z.url().refine((url) => githubLink(url, type), "Usa un enlace de GitHub al issue o PR.");
const taskFields = {
  titulo: line(160),
  estado: z.enum(["pendiente", "en_curso", "bloqueada", "en_revision", "hecha"]),
  prioridad: z.enum(["alta", "media", "baja"]),
  siguiente: line(200),
  bloqueo: line(200),
  criterios: z.array(line(180)).max(8),
  depende_de: z.array(z.string().regex(/^[^/\r\n]+\/[a-z0-9][a-z0-9-]{0,47}$/).max(130)).max(10),
  issue: link("issues").nullable(),
  pr: link("pull").nullable(),
};
export const taskPatch = z.object(taskFields).partial().extend({ id });
export const evidence = z.array(z.object({ comando: line(200), resultado: z.enum(["ok", "fallo", "omitida"]) })).max(12);

const taskData = taskPatch.extend({ titulo: taskFields.titulo, estado: taskFields.estado, prioridad: taskFields.prioridad });
const keyOf = (project, id) => `${project}/${id}`;
const priority = { alta: 0, media: 1, baja: 2 };

function readTasks(project) {
  const raw = projectText(project, FILE);
  if (raw === null) return [];
  try {
    const tasks = z.array(taskData).parse(JSON.parse(raw));
    if (new Set(tasks.map((t) => t.id)).size !== tasks.length) throw Error("ID repetido");
    return tasks;
  } catch {
    throw Error(`${project.name}: formato de tareas no válido en ${FILE}.`);
  }
}

// Mientras una dependencia no figure como hecha, el trabajo dependiente espera.
export function taskBoard(projects = indexedProjects()) {
  const tasks = new Map();
  for (const project of projects) {
    for (const task of readTasks(project)) {
      const key = keyOf(project.name, task.id);
      if (tasks.has(key.toLowerCase())) throw Error(`Hay más de una tarea con la referencia ${key}.`);
      tasks.set(key.toLowerCase(), { ...task, proyecto: project.name, key });
    }
  }
  return tasks;
}

export function blockers(task, board) {
  if (task.estado === "hecha") return [];
  const blocked = task.estado === "bloqueada" ? [task.bloqueo ?? "bloqueo sin describir"] : [];
  for (const dependency of task.depende_de ?? []) {
    const target = board.get(dependency.toLowerCase());
    if (target?.estado !== "hecha") blocked.push(target ? `espera ${target.key}` : `no consta ${dependency}`);
  }
  return blocked;
}

export function listTasks(board, { detail, project, limit = 8 } = {}) {
  const active = [...board.values()].filter((task) => (!project || task.proyecto === project) && (detail || task.estado !== "hecha"));
  const ordered = active.map((task) => ({ ...task, bloqueos: blockers(task, board) })).sort((a, b) =>
    Number(Boolean(a.bloqueos.length)) - Number(Boolean(b.bloqueos.length)) || priority[a.prioridad] - priority[b.prioridad] || a.key.localeCompare(b.key));
  if (detail) return { total: ordered.length, tareas: ordered.slice(0, limit) };
  if (!ordered.length) return "Sin tareas abiertas.";
  const rows = ordered.slice(0, limit).map((t) => {
    const status = t.bloqueos.length ? `bloqueada · ${t.bloqueos[0]}${t.bloqueos.length > 1 ? ` (+${t.bloqueos.length - 1})` : ""}` :
      ({ pendiente: "lista", en_curso: "en curso", en_revision: "en revisión" })[t.estado];
    return `${t.key} · ${t.prioridad} · ${status} · ${t.titulo}${!t.bloqueos.length && t.siguiente ? ` → ${t.siguiente}` : ""}`;
  });
  return [...rows, ordered.length > limit && `+${ordered.length - limit} tareas. Acota con project.`].filter(Boolean).join("\n");
}

export function prepareTaskUpdate(project, patch, board) {
  const tasks = readTasks(project);
  const old = tasks.find((t) => t.id === patch.id);
  if (!old && !patch.titulo) throw Error("Una tarea nueva necesita titulo.");
  const task = { estado: "pendiente", prioridad: "media", ...old, ...patch };
  const key = keyOf(project.name, task.id).toLowerCase();
  const pending = [...(task.depende_de ?? [])];
  const visited = new Set();
  while (pending.length) {
    const dependency = pending.pop().toLowerCase();
    if (dependency === key) throw Error("Dependencia circular entre tareas.");
    if (visited.has(dependency)) continue;
    visited.add(dependency);
    pending.push(...(board.get(dependency)?.depende_de ?? []));
  }
  const file = projectWritePath(project, FILE);
  return () => {
    mkdirSync(dirname(file), { recursive: true });
    writeAtomic(file, JSON.stringify([...tasks.filter((t) => t.id !== task.id), task].sort((a, b) => a.id.localeCompare(b.id)), null, 2) + "\n");
    return `Tarea ${keyOf(project.name, task.id)} · ${task.estado}.`;
  };
}
