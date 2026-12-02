import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { HUB } from "../lib/hub.mjs";
import { approxTokens } from "../lib/resumen.mjs";

async function fixture(t, { remote = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "projecthub-workflow-"));
  const projects = join(root, "projects");
  const data = join(root, "data");
  const apiLog = join(root, "api.log");
  const gitLog = join(root, "git.log");
  const mode = join(root, "mode");
  const serverSetup = join(root, "setup.cjs");
  const repos = Object.fromEntries(["hub", "landing"].map((name) => {
    const path = join(projects, name);
    mkdirSync(path, { recursive: true });
    execFileSync("git", ["init", "-q", path]);
    return [name, path];
  }));
  writeFileSync(apiLog, "");
  writeFileSync(gitLog, "");
  writeFileSync(mode, "review");
  mkdirSync(data);
  writeFileSync(join(data, "config.json"), JSON.stringify({ github: { user: "fixture" } }));
  writeFileSync(join(data, "local.json"), JSON.stringify({ roots: [projects] }));
  writeFileSync(serverSetup, `
    const fs = require("node:fs");
    const {appendFileSync, readFileSync, renameSync} = fs;
    fs.renameSync = (from, to) => {
      if (require("node:path").basename(to) === "STATUS.md" && readFileSync(process.env.TEST_MODE, "utf8") === "fail-status") {
        throw Error("Fallo de escritura simulado");
      }
      return renameSync(from, to);
    };
    require("node:module").syncBuiltinESMExports();
    globalThis.fetch = async (value, {method = "GET", signal} = {}) => {
      if (method !== "GET" || !signal) throw Error("GET acotado requerido");
      appendFileSync(process.env.TEST_API_LOG, value + "\\n");
      const mode = readFileSync(process.env.TEST_MODE, "utf8");
      if (mode === "offline") throw Error("sin red");
      const path = new URL(value).pathname;
      const sha = "a".repeat(40);
      if (path === "/repos/example/hub/issues/2") return Response.json({state: mode === "merged" ? "closed" : "open"});
      if (path === "/repos/example/hub/pulls/3") return Response.json(mode === "merged"
        ? {merged: true, merged_at: new Date().toISOString(), state: "closed", head: {sha}}
        : {state: "open", merged: false, requested_reviewers: [{login: "reviewer"}], head: {sha}});
      if (path.endsWith("/reviews")) return Response.json([]);
      if (path.endsWith("/check-runs")) return Response.json({total_count: 1, check_runs: [
        {id: 1, name: "test", status: "completed", conclusion: mode === "merged" ? "success" : "failure"}
      ]});
      if (path.endsWith("/status")) return Response.json({state: "pending", statuses: [], total_count: 0});
      throw Error("ruta inesperada");
    };`);
  if (remote) {
    for (const repo of Object.values(repos)) {
      execFileSync("git", ["-C", repo, "remote", "add", "origin", "https://github.com/example/hub.git"]);
    }
  }
  const client = new Client({ name: "workflow", version: "1" });
  t.after(async () => {
    try { await client.close(); } finally { rmSync(root, { recursive: true, force: true }); }
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ["--require", serverSetup, join(HUB, "mcp-server.mjs")],
    env: { ...process.env, HOME: data, USERPROFILE: data, PROJECTHUB_HOME: data, TEST_API_LOG: apiLog, TEST_MODE: mode,
      GIT_TRACE: gitLog, GIT_ALLOW_PROTOCOL: "file" },
    stderr: "ignore",
  }));
  const call = (name, args) => client.callTool({ name, arguments: args });
  const tool = async (name, args) => {
    const response = await call(name, args);
    assert.ok(!response.isError, response.content[0].text);
    return response.content[0].text;
  };
  return { repos, root, data, apiLog, gitLog, mode, call, tool };
}

test("MCP retoma y busca con referencias precisas sin acceder a la red", async (t) => {
  const { repos, apiLog, gitLog, tool } = await fixture(t, { remote: true });
  mkdirSync(join(repos.hub, "test"));
  writeFileSync(join(repos.hub, "install.mjs"), "export function instalarCliente() {}\n");
  writeFileSync(join(repos.hub, "package.json"), '{"scripts":{"test":"node --test"}}\n');
  writeFileSync(join(repos.hub, "test", "install.test.mjs"), 'test("instalarCliente registra el cliente");\n');
  writeFileSync(join(repos.landing, "README.md"), "# Instalación\nUsa instalarCliente para instalar el cliente.\n");
  writeFileSync(join(repos.hub, "HISTORY.md"), "# Historial\n\n### 2026-11-24\n- instalarCliente conserva la configuración.\n");
  assert.match(await tool("list_projects", { actualizar: false }), /Consulta local/);
  const context = await tool("get_project_context", { project: "hub", tarea: "instalarCliente" });
  assert.match(context, /sin fetch registrado/);
  assert.match(context, /install\.mjs:1/);
  assert.match(context, /test\/install\.test\.mjs:1/);
  assert.match(context, /npm test/);
  assert.ok(approxTokens(context) < 230);
  const docs = await tool("search", { query: "instalarCliente", en: "todo", tipo: "doc" });
  assert.match(docs, /^landing · doc README\.md:2/);
  const test = await tool("search", { query: "instalarCliente", project: "hub", ruta: "test", tipo: "prueba" });
  assert.match(test, /^prueba test\/install\.test\.mjs:1/);
  assert.match(await tool("search", { query: "instalarCliente", en: "todo", tipo: "nota" }), /HISTORY\.md:4/);
  assert.equal(readFileSync(apiLog, "utf8"), "");
  assert.doesNotMatch(readFileSync(gitLog, "utf8"), /built-in: git fetch/);

  const stale = await tool("get_project_context", { project: "hub", actualizar: true, detalle: "completo" });
  assert.match(JSON.parse(stale).remoto, /falló la consulta/);
});

test("MCP gestiona dependencias, conserva el relevo ante un fallo y recupera el cierre", async (t) => {
  const { repos, data, mode, call, tool } = await fixture(t);
  const update = (project, tarea) => tool("update_status", { project, tarea });
  await update("hub", { id: "cliente", titulo: "Instalar cliente", criterios: ["El instalador conserva la configuración"], siguiente: "Actualizar el script" });
  await update("landing", { id: "guia", titulo: "Actualizar guía", depende_de: ["hub/cliente"] });
  assert.match(await tool("list_projects", { tareas: true, project: "landing" }), /bloqueada · espera hub\/cliente/);
  const cycle = await call("update_status", { project: "hub", tarea: { id: "cliente", depende_de: ["landing/guia"] } });
  assert.ok(cycle.isError);
  assert.match(cycle.content[0].text, /circular/);
  const olderSessions = [6, 5, 4, 3, 2].map((day) => `### 2024-01-0${day}\n- Registro antiguo ${day}.\n`);
  const statusPath = join(repos.hub, "STATUS.md");
  const historyPath = join(repos.hub, "HISTORY.md");
  const initial = `# Estado\n\n## Última sesión\n\n${olderSessions.join("\n")}`;
  writeFileSync(statusPath, initial);
  await tool("save_handoff", { project: "hub", tarea: "cliente", haciendo: "Registro iniciado", siguiente: "Revisar el test" });
  assert.match(await tool("get_project_context", { project: "hub", tarea: "cliente" }), /Relevo: Revisar el test/);

  const close = { project: "hub", sesion: ["Configuración conservada"], tarea: { id: "cliente", estado: "hecha" },
    pruebas: [{ comando: "npm test", resultado: "ok" }, { comando: "npm run e2e", resultado: "omitida" }],
    decisiones: ["Mantener la configuración previa"], fecha: new Date().toLocaleDateString("sv-SE") };
  writeFileSync(mode, "fail-status");
  const failed = await call("update_status", close);
  assert.ok(failed.isError);
  assert.match(failed.content[0].text, /Fallo de escritura simulado/);
  assert.equal(readFileSync(statusPath, "utf8"), initial);
  const archived = readFileSync(historyPath, "utf8");
  assert.match(archived, /Registro antiguo 2/);
  assert.match(readFileSync(join(repos.hub, ".projecthub", "relevo.md"), "utf8"), /Revisar el test/);
  assert.match(await tool("list_projects", { tareas: true, project: "landing" }), /bloqueada/);
  writeFileSync(mode, "review");

  const lock = join(data, "cache", "escritura.lock");
  writeFileSync(lock, String(process.pid), { flag: "wx" });
  assert.match((await call("update_status", close)).content[0].text, /otra edición/);
  rmSync(lock);
  // Un bloqueo de un proceso que ya no existe no deja el hub sin poder escribir
  writeFileSync(lock, "99999999", { flag: "wx" });
  assert.ok(!(await call("update_status", { project: "hub", decisiones: ["Bloqueo huérfano retirado"] })).isError);
  assert.ok(!existsSync(lock));

  assert.match(await tool("update_status", close), /Relevo borrado/);
  const saved = readFileSync(statusPath, "utf8");
  assert.match(saved, /Prueba registrada \(ok\): npm test/);
  assert.match(saved, /Prueba registrada \(omitida\): npm run e2e/);
  await tool("update_status", close);
  assert.equal(readFileSync(statusPath, "utf8"), saved);
  assert.equal(readFileSync(historyPath, "utf8"), archived);
  assert.match(await tool("list_projects", { tareas: true, project: "landing" }), /media · lista · Actualizar guía/);
  assert.match(await tool("work_report", { tareas: true }), /Trabajo anotado \(1\)/);
});

test("MCP consulta GitHub por enlaces, informa de CI y usa la última consulta si falla la red", async (t) => {
  const { apiLog, mode, tool } = await fixture(t);
  const project = "hub";
  await tool("update_status", { project, tarea: { id: "cliente", titulo: "Instalar cliente",
    issue: "https://github.com/example/hub/issues/2", pr: "https://github.com/example/hub/pull/3" } });
  const context = (github) => tool("get_project_context", { project, tarea: "cliente", github });
  assert.match(await context("cache"), /sin caché/);
  assert.equal(readFileSync(apiLog, "utf8"), "");
  const open = await context("actualizar");
  assert.match(open, /issues\/2 · abierta/);
  assert.match(open, /pull\/3 · abierto · revisión solicitada · CI con fallos/);
  const calls = readFileSync(apiLog, "utf8");
  assert.match(await context("cache"), /caché/);
  assert.equal(readFileSync(apiLog, "utf8"), calls);
  writeFileSync(mode, "merged");
  assert.match(await context("actualizar"), /pull\/3 · fusionado · CI registrada satisfactoria/);
  assert.match(await tool("work_report", { tareas: true }), /PR fusionados en caché \(1\)/);
  writeFileSync(mode, "offline");
  assert.match(await context("actualizar"), /fusionado · CI registrada satisfactoria · caché anterior .* · conexión no disponible/);
});

test("MCP comprueba los destinos reales de lecturas, contexto, mapas y búsquedas", async (t) => {
  const { repos, root, call, tool } = await fixture(t);
  const repo = repos.hub;
  const outside = join(root, "outside.md");
  writeFileSync(outside, "texto confidencial");
  writeFileSync(join(repo, ".env"), "texto confidencial");
  writeFileSync(join(repo, ".env.example"), "CONFIGURA_ESTO=ejemplo\n");
  try {
    symlinkSync(outside, join(repo, "AGENTS.md"));
    symlinkSync(outside, join(repo, "outside.md"));
    symlinkSync(join(repo, ".env"), join(repo, "alias.md"));
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    t.skip("Este equipo requiere permisos para crear enlaces simbólicos.");
    return;
  }
  for (const path of ["outside.md", "alias.md", ".env", ".git/config"]) {
    assert.ok((await call("read_project_file", { project: "hub", path })).isError);
  }
  assert.match(await tool("read_project_file", { project: "hub", path: ".env.example" }), /CONFIGURA_ESTO/);
  const full = JSON.parse(await tool("get_project_context", { project: "hub", actualizar: false, detalle: "completo" }));
  assert.equal(full.contextMd, null);
  const map = await tool("get_project_map", { project: "hub", path: "" });
  assert.doesNotMatch(map, /AGENTS\.md|alias\.md|outside\.md/);
  assert.equal(await tool("search", { project: "hub", query: "texto confidencial", en: "todo" }), "Sin referencias.");
});
