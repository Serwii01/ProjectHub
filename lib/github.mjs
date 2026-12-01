import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dataFile, loadLocal, writeAtomic } from "./hub.mjs";

const TTL = 5 * 60_000;
const LINK = /^https:\/\/github\.com\/([a-z0-9][a-z0-9-]*)\/(?!\.{1,2}\/)([\w.-]+)\/(issues|pull)\/([1-9]\d{0,14})$/i;
export const githubLink = (url, type) => LINK.exec(url)?.[3] === type;
const checksOk = new Set(["success", "neutral", "skipped"]);

async function get(path, token, signal, request) {
  const response = await request(`https://api.github.com/${path}`, {
    signal, redirect: "error",
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "project-hub",
      ...(token && { Authorization: `Bearer ${token}` }),
    },
  });
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  return await response.json();
}

function reviewSummary(pr, reviews) {
  const latest = new Map();
  for (const review of reviews) {
    if (!review.user?.login || !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) continue;
    const previous = latest.get(review.user.login);
    if (!previous || review.id > previous.id) latest.set(review.user.login, review);
  }
  if ([...latest.values()].some((review) => review.state === "CHANGES_REQUESTED")) return "cambios solicitados en las revisiones visibles";
  if (pr.requested_reviewers?.length || pr.requested_teams?.length) return "revisión solicitada";
  if ([...latest.values()].some((review) => review.state === "APPROVED")) return "aprobación registrada";
  return "sin aprobación registrada";
}

function checkSummary(runs, status) {
  const latest = new Map();
  for (const run of runs?.check_runs ?? []) {
    const key = `${run.app?.id ?? ""}/${run.name}`;
    if (!latest.has(key) || run.id > latest.get(key).id) latest.set(key, run);
  }
  const checks = [...latest.values()];
  if (status?.state === "failure" || status?.state === "error" ||
      checks.some((c) => c.status === "completed" && c.conclusion && !checksOk.has(c.conclusion))) return "CI con fallos";
  if (!Array.isArray(runs?.check_runs) || !Array.isArray(status?.statuses) ||
      runs.total_count > runs.check_runs.length || status.total_count > status.statuses.length) return "CI parcialmente visible";
  if (checks.some((c) => c.status !== "completed" || !c.conclusion) || (status.total_count && status.state === "pending")) return "CI pendiente";
  if (checks.some((c) => c.conclusion === "success") || status.state === "success") return "CI registrada satisfactoria";
  if (checks.length) return "CI omitida o neutra";
  return "sin comprobaciones registradas";
}

async function remoteState(match, token, signal, request) {
  const [, owner, repo, type, number] = match;
  const root = `repos/${owner}/${repo}`;
  if (type === "issues") {
    const issue = await get(`${root}/issues/${number}`, token, signal, request);
    if (issue.pull_request || !["open", "closed"].includes(issue.state)) throw Error("referencia de incidencia no válida");
    return { estado: issue.state === "closed" ? "cerrada" : "abierta" };
  }
  const pr = await get(`${root}/pulls/${number}`, token, signal, request);
  if (!["open", "closed"].includes(pr.state)) throw Error("respuesta de PR no válida");
  const estado = pr.merged ? "fusionado" : pr.state === "closed" ? "cerrado sin fusionar" : pr.draft ? "borrador" : "abierto";
  const sha = pr.head?.sha;
  if (!/^[\da-f]{40}$/i.test(sha ?? "")) return { estado, ci: "CI sin datos" };
  const lookup = (path) => get(`${root}/${path}`, token, signal, request).catch(() => null);
  const [reviews, runs, status] = await Promise.all([
    estado === "abierto" ? lookup(`pulls/${number}/reviews?per_page=100`) : null,
    lookup(`commits/${sha}/check-runs?per_page=100`),
    lookup(`commits/${sha}/status?per_page=100`),
  ]);
  return {
    estado,
    ...(pr.merged_at && { fusionado: pr.merged_at }),
    ...(estado === "abierto" && { revision: Array.isArray(reviews) && reviews.length < 100 ? reviewSummary(pr, reviews) : "revisiones parcialmente visibles" }),
    ci: checkSummary(runs, status),
  };
}

export async function linkedGitHub(tasks, mode, { request = fetch, token = loadLocal().githubToken, now = Date.now() } = {}) {
  const urls = [...new Set(tasks.flatMap((t) => [t.issue, t.pr]).filter(Boolean))];
  if (!urls.length) return new Map();
  const dir = dataFile("cache", "github-tareas");
  const signal = AbortSignal.timeout(3500);
  const entries = await Promise.all(urls.map(async (url) => {
    const match = LINK.exec(url);
    if (!match) return [url, { error: "referencia no válida" }];
    // Una consulta con otras credenciales no reutiliza datos de repositorios privados.
    const key = createHash("sha256").update(url).update("\0").update(token || "").digest("hex");
    const file = `${dir}/${key}.json`;
    let cached;
    try { cached = JSON.parse(readFileSync(file, "utf8")); } catch { /* caché prescindible */ }
    if (mode === "cache") return [url, cached ? { ...cached, cache: true, antigua: now - cached.at >= TTL } : { error: "sin caché" }];
    try {
      const state = { ...await remoteState(match, token, signal, request), at: now };
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeAtomic(file, JSON.stringify(state));
      } catch { /* la consulta sigue siendo válida */ }
      return [url, state];
    } catch (error) {
      const reason = /^HTTP \d{3}$/.test(error.message) ? error.message : "conexión no disponible";
      return [url, { ...cached, error: reason, ...(cached && { cache: true, antigua: true }) }];
    }
  }));
  return new Map(entries);
}

export function githubLine(url, state) {
  const at = state.at === undefined ? "" : new Date(state.at).toISOString().slice(0, 16) + "Z";
  const freshness = state.cache ? `caché${state.antigua ? " anterior" : ""} ${at}` : at;
  return [url, state.estado, state.revision, state.ci, freshness, state.error].filter(Boolean).join(" · ");
}
