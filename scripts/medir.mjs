#!/usr/bin/env node
// Mide lo que ahorra ProjectHub con los proyectos de este equipo: las cifras de la web salen de aquí.
// Uso: node scripts/medir.mjs [--web <carpeta de la web>]
//   Sin opciones, imprime el resultado. Con --web, lo guarda en <carpeta>/src/medidas.json.
//
// Método (el mismo que explica la web en /ahorro):
// - «Sin el hub» es una estimación de lo mínimo que una IA leería para orientarse: README.md,
//   git log -10 y git status --short (tres llamadas). No es una sesión observada.
// - «Con el hub» es la respuesta breve de get_project_context (una llamada).
// - El archivo de contexto (AGENTS.md, CLAUDE.md…) no cuenta en ningún lado: el cliente lo carga igual.
// - Solo números: ningún nombre de proyecto sale del equipo. 1 token ≈ 4 caracteres.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { HUB, VERSION, scanProjects } from "../lib/hub.mjs";
import { INSTRUCTIONS, approxTokens, briefContext, briefText, projectsTable } from "../lib/resumen.mjs";

const git = (cwd, ...args) => {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 1e8 });
  } catch {
    return "";
  }
};
const leer = (dir, f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "");
const mediana = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
};

const { projects } = scanProjects({ write: false });
const conFicha = projects.filter((p) => p.hasStatusMd);
const pares = conFicha
  .map((p) => [
    approxTokens([leer(p.path, "README.md"), git(p.path, "log", "-10", "--format=%h %cs %s"), git(p.path, "status", "--short")].join("\n")),
    approxTokens(briefText(briefContext(p))),
  ])
  .sort((a, b) => b[0] - a[0]);

// Coste fijo: lo que recibe el cliente al conectar el servidor (definiciones de las herramientas e instrucciones)
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
const client = new Client({ name: "medir", version: "0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(HUB, "mcp-server.mjs")], stderr: "ignore" }));
const definiciones = approxTokens(JSON.stringify((await client.listTools()).tools));
await client.close();

const medidas = {
  fecha: new Date().toLocaleDateString("sv-SE"),
  version: VERSION,
  proyectos: projects.length,
  conFicha: conFicha.length,
  retomar: { sinHub: mediana(pares.map((p) => p[0])), conHub: mediana(pares.map((p) => p[1])) },
  porProyecto: pares,
  panorama: { tokens: approxTokens(projectsTable(projects)), proyectos: projects.length, llamadas: 1 },
  costeFijo: { definiciones, instrucciones: approxTokens(INSTRUCTIONS) },
};

const i = process.argv.indexOf("--web");
if (i !== -1) {
  const destino = join(resolve(process.argv[i + 1] ?? "."), "src", "medidas.json");
  writeFileSync(destino, JSON.stringify(medidas, null, 2) + "\n");
  console.log(`Medidas guardadas en ${destino}`);
}
console.log(JSON.stringify(medidas, null, 2));
