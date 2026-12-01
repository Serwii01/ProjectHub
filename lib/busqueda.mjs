import { basename, extname } from "node:path";
import { git, grepProject, indexedProjects, projectText } from "./hub.mjs";

const fold = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const stopWords = new Set(["como", "con", "del", "donde", "las", "los", "para", "por", "que", "una"]);
const stem = (word) => word.length > 6 ? word.replace(/(?:ar|er|ir|s)$/i, "") : word;
export const shorten = (text, max) => text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;

export function sourceType(file) {
  if (/^(STATUS|HISTORY)\.md$|^\.projecthub\//i.test(file)) return "nota";
  if (/(^|\/)(?:test|tests|spec|__tests__)(?:\/|$)|[._](?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+\.py$/i.test(file)) return "prueba";
  if (/\.(?:md|mdx|rst|adoc|txt|html)$/i.test(file)) return "doc";
  return "codigo";
}

export function evidenceSearch(query, { projects, project, path, type, limit = 6, preferred } = {}) {
  const cleaned = query.trim().slice(0, 400);
  const words = [...new Set(cleaned.match(/[\p{L}\p{N}_-]{2,}/gu) ?? [])]
    .filter((w) => !stopWords.has(fold(w))).slice(0, 8);
  if (!cleaned) throw Error("Indica qué quieres buscar.");
  const patterns = [...new Set([cleaned, ...words, ...words.map(stem)])];
  const terms = words.map((word) => fold(stem(word)));
  const requested = words.map(fold);
  const exact = fold(cleaned);
  const results = [];
  for (const p of projects ?? indexedProjects(project)) {
    const byFile = new Map();
    if (type !== "commit") {
      let matches;
      try {
        matches = grepProject(p, patterns, { path, perFile: 25 });
      } catch (error) {
        if (path && !project) continue;
        throw error;
      }
      for (const { file, line, text } of matches) {
        const tipo = sourceType(file);
        if (type && tipo !== type) continue;
        const excerpt = tipo === "doc" && /\.html$/i.test(file) ? text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() : text.trim();
        const snippet = fold(excerpt);
        const filepath = fold(file);
        const name = basename(filepath, extname(filepath));
        const wordsOnLine = new Set(snippet.match(/[\p{L}\p{N}_-]+/gu) ?? []);
        const score = (snippet.includes(exact) ? 12 : 0) +
          terms.reduce((n, term) => n + (snippet.includes(term) ? 3 : 0) + (filepath.includes(term) ? 4 : 0), 0) +
          requested.filter((w) => wordsOnLine.has(w) || wordsOnLine.has("--" + w)).length * 2 +
          (name === requested[0] ? 4 : 0) +
          (tipo === "prueba" && /^\s*(?:test|it)\(/.test(text) ? 4 : 0);
        const rank = score + (p.name === preferred ? 2 : 0);
        if ((byFile.get(file)?.rank ?? -1) >= rank) continue;
        byFile.set(file, { proyecto: p.name, tipo, ref: `${file}:${line}`, text: shorten(excerpt, 125), rank });
      }
    }
    results.push(...byFile.values());
    if (!path && (!type || type === "commit")) {
      const commits = git(p.path, "log", "-3", "--format=%h %s", "-i", "-F", `--grep=${cleaned}`);
      for (const line of commits.split("\n").filter(Boolean)) {
        const space = line.indexOf(" ");
        if (space !== -1) results.push({ proyecto: p.name, tipo: "commit", ref: line.slice(0, space), text: shorten(line.slice(space + 1), 125), rank: 11 });
      }
    }
  }
  return results.sort((a, b) => b.rank - a.rank || a.ref.localeCompare(b.ref)).slice(0, limit);
}

export function evidenceLine(hit, showProject = true) {
  return `${showProject ? hit.proyecto + " · " : ""}${hit.tipo} ${hit.ref} — ${hit.text}`;
}

export function taskReferences(project, query, dependencies = []) {
  const projects = indexedProjects();
  const local = evidenceSearch(query, { projects: [project], limit: 35, preferred: project.name });
  const linked = new Set([project.fuenteDe, ...(project.fuentes ?? []), ...dependencies.map((key) => key.split("/")[0])].filter(Boolean).map(fold));
  const relatedProjects = projects.filter((p) => p.name !== project.name && (projects.length <= 4 || linked.has(fold(p.name))));
  const related = evidenceSearch(query, { projects: relatedProjects, type: "doc", limit: 1 });
  const docs = related.find((hit) => hit.rank >= 6);
  const note = local.find((hit) => hit.tipo === "nota" && hit.rank >= (docs ? docs.rank + 3 : 8));
  const best = [
    local.find((hit) => hit.tipo === "codigo"),
    local.find((hit) => hit.tipo === "prueba"),
    note ?? docs ?? local.find((hit) => hit.tipo === "doc" || hit.tipo === "commit"),
  ].filter(Boolean);
  return [...new Set([...best, ...local])].slice(0, 3);
}

export function projectChecks(project) {
  const manifest = projectText(project, "package.json");
  if (!manifest) return [];
  try {
    const scripts = JSON.parse(manifest).scripts ?? {};
    return ["test", "typecheck", "lint", "build"].filter((key) => scripts[key]).slice(0, 2).map((key) => key === "test" ? "npm test" : `npm run ${key}`);
  } catch {
    return [];
  }
}
