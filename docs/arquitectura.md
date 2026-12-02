# Arquitectura de ProjectHub

Detalle de cada archivo y de los datos. Lo imprescindible para trabajar está en `CLAUDE.md`.

## Archivos
- `bin/projecthub.mjs` — CLI: `instalar`, `mcp`, `dashboard`, `proyectos`, `informe`, `sync`, `uso`, `clientes`, `doctor`.
- `lib/hub.mjs` — núcleo compartido: carpeta de datos (`dataDir`, `ensureData`), escaneo, resolución de nombres, avisos (`computeAvisos`, `siguienteAccion`), calidad de fichas, acceso seguro a archivos, búsqueda, git, lectura y escritura de `STATUS.md`, GitHub, informe (`workReport`), relevo (`saveHandoff`, `readHandoff`, y el automático: `autoHandoff`, `pedidosDelTranscript`), recordatorios del hook Stop (`recordatoriosFin`), estado de cada equipo (`saveMachineState`, `pendingElsewhere`), búsqueda en lo anotado (`searchNotes`) y plan de sincronización (`syncPlan`, `runSyncPlan`).
- `lib/busqueda.mjs` — `search` con `en: "todo"` y referencias de una tarea.
- `lib/tareas.mjs` — tareas y dependencias en `.projecthub/tareas.json` (`taskBoard`, `listTasks`, `prepareTaskUpdate`).
- `lib/github.mjs` — estado de PR e issues enlazados a tareas, con caché.
- `lib/clientes.mjs` — clientes de IA conocidos: dónde guarda cada uno sus servidores MCP (`file`), su archivo de reglas globales (`reglas`, o `reglasManual` si no tiene archivo) y su hook de inicio (`hook`, con el formato de Codex y Gemini CLI). Registro del servidor con copia de seguridad.
- `lib/resumen.mjs` — lo que ahorra tokens: instrucciones del servidor (`INSTRUCTIONS`), contexto breve (`briefContext` y su texto, `briefText`), estado git (`gitText`), resultado de `update_status` (`statusText`), panorama en tabla (`projectsTable`), mapa del proyecto (`projectMap`), registro de consumo por herramienta y por día (`recordUsage`, `usageReport`, `usageDaily`) y sincronización de la carpeta de datos (`syncData`, `syncSetup`).
- `lib/instalacion.mjs` — extras: en Claude Code, skills, bloque global y tres hooks (`mergeHooks`); en los demás clientes, reglas (`reglasBlock`) y hook de inicio (`mergeSessionHook`). Prompts MCP a partir de las skills, `hubHealth`, `estadoClientes` (para el dashboard), los avisos del propio hub (`avisosHub`) y los equipos con una versión anterior (`equiposAtrasados`).
- `mcp-server.mjs` — servidor MCP `project-hub` (stdio). Herramientas (9, a propósito pocas): `list_projects`, `clone_project`, `get_project_context` (con `detalle` breve, git o completo), `get_project_map` (con `path`, lista una carpeta), `read_project_file`, `search` (notas o código), `update_status` (también prioridad, descripción y tareas), `save_handoff`, `work_report`. Prompts: `proyectos`, `retomar`, `cerrar`, `relevo`. Recurso: `projecthub://<proyecto>/estado`, el texto breve de `get_project_context` sin fetch.
- `hooks/` — `session-start.mjs` da el estado del proyecto con el mismo texto que `get_project_context` (lo usan Claude Code, Codex y Gemini CLI: los tres leen `hookSpecificOutput.additionalContext`) y no repite el `git fetch` si el último tiene menos de 10 min; `stop.mjs` recuerda, una vez por sesión cada cosa, `/cerrar` si hay commits sin anotar y el push si hay commits sin subir; `pre-compact.mjs` deja un relevo automático antes de compactar, sin pisar uno escrito con `/relevo`. Nunca deben romper una sesión: ante un error terminan sin decir nada.
- `skills/` — procedimientos de `/proyectos`, `/retomar`, `/cerrar` y `/relevo`. Son a la vez las skills de Claude Code y los prompts MCP (`{{HUB}}` = carpeta del código, `{{DATA}}` = carpeta de datos).
- `templates/` — plantillas de las fichas (`STATUS.md` y `STATUS.en.md`), `claude-global.md` (reglas globales de Claude Code) y `reglas-agentes.md` (las de los demás clientes, sin nada propio de uno).
- `instalar.mjs` — instalador: carpeta de datos, servidor MCP en los clientes detectados y extras. Se puede repetir.
- `dashboard.mjs` + `public/index.html` — dashboard en http://localhost:4310 (solo localhost; las escrituras exigen la cabecera `X-Hub: 1`). Vistas: proyectos, tareas, actividad (consumo e informe) e instalación (con botón para volver a instalar).
- `scan.mjs` — genera `projects.json` y `PROJECTS.md` en la carpeta de datos.
- `scripts/medir.mjs` — mide el ahorro con los proyectos del equipo y, con `--web`, guarda `src/medidas.json` en la web. No va en el paquete de npm.
- `test/` — `hub.test.mjs` (núcleo e instalación), `multi.test.mjs` (datos, clientes, informe y el servidor MCP por stdio), `ahorro.test.mjs` (presupuestos de tokens, relevo, equipos, sync y consumo), `memoria.test.mjs` (búsqueda en lo anotado, sincronizar todo y fichas en inglés) y `mcp-workflow.test.mjs` (tareas, GitHub, bloqueo de escritura y rutas seguras).

## Datos del usuario (`~/.projecthub`)
- `config.json` — común a los equipos del usuario: cuenta de GitHub, repos ocultos, carpetas excluidas y datos por proyecto (`repo`, `descripcion`, `prioridad`, `fuenteDe`, `noEditar`, `reglas`). Se casa con cada carpeta por el nombre del repo.
- `local.json` — de cada equipo: `roots`, `cloneDir`, `equipo` (nombre con el que lo ven los demás) y `githubToken` opcional.
- `equipos/<nombre>.json` — proyectos con trabajo sin subir en cada equipo. Se sincroniza.
- `cache/` (GitHub, mapas, consumo), `backups/`, `projects.json`, `PROJECTS.md` — generados.
- Si la carpeta es un repo git (`projecthub sync --remote`), el servidor la baja al retomar y la sube al cerrar.
- `hub.config.json` y `hub.local.json` en la raíz del repo son restos de la versión 1: `ensureData` los copia la primera vez y ya no se leen.

## En cada repo del usuario
- `STATUS.md` — estado, siguientes pasos y las 5 últimas sesiones. Las anteriores pasan a `HISTORY.md`.
- `.projecthub/relevo.md` — trabajo a medias de un chat; se borra al cerrar la sesión.
- `.projecthub/tareas.json` — tareas con estado, prioridad, dependencias y enlaces a GitHub.

## Fuera del hub
- Clientes de IA: el instalador toca sus archivos de configuración MCP, de reglas y de hooks, siempre con copia en `~/.projecthub/backups`. Qué toca en cada uno: `clientes()` en `lib/clientes.mjs` y la página «Clientes» de la web.
