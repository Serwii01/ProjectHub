# Historial de sesiones

> Sesiones antiguas de STATUS.md, de más reciente a más antigua. No hace falta leerlo al retomar.

### 2026-11-12
- Menos tokens fijos: instrucciones del servidor ~400→170, definiciones de herramientas ~3.500→1.600, bloque global ~420→145 y skills ~1.200→~340, todo con test de máximo.
- De 14 a 9 herramientas: `git_summary`, `list_project_files`, `search_notes`/`search_projects`, `set_project_info` y `hub_health` pasan a opciones de `get_project_context` (detalle), `get_project_map` (path), `search` (en), `update_status` (prioridad, descripcion) y avisos del hub.
- Contexto breve en texto (`briefText`): primero los avisos o «Ahora», 3 pasos, estado cortado; media de 525→354 tokens. El hook `SessionStart` da el mismo texto y `/retomar` no lo repite. `update_status` y `save_handoff` responden en 2–4 líneas.
- Avisos del hub: `hub_desactualizado` (servidor más viejo que su código) y `hub_sin_instalar`; cada equipo anota su versión del hub y `doctor`/`list_projects` avisan de equipos atrasados. `projecthub uso` enseña el coste fijo.
- Documentación con `npm ci`. CI comprobado en verde en Linux, Windows y macOS (Node 20 y 22). 53 tests; reinstalado en este equipo.

### 2026-11-10
- Versión 2.0: datos del usuario en `~/.projecthub`, CLI `projecthub` e instalador que registra el MCP en Claude Code, Claude Desktop, Cursor, VS Code, Windsurf, Gemini CLI, Antigravity y Codex.
- Menos tokens: contexto breve por defecto, panorama en tabla, `get_project_map`, lecturas por rango, presupuesto de STATUS.md con `HISTORY.md` y `projecthub uso`. En los 23 proyectos: panorama de ~13.500 a ~1.300 tokens; retomar, de ~2.100 a ~400 de media.
- Continuidad: `save_handoff` y `/relevo`, aviso `sin_subir_en_otro_equipo`, `projecthub sync` y `search_notes` (decisiones y sesiones de todos los proyectos).
- Dashboard: botón «Sincronizar» (plan, confirmación, solo avance rápido), aviso de trabajo sin bajar y soporte de macOS y Linux. `work_report` y `projecthub informe`.
- Fichas en español o inglés (`--idioma en`), `README.en.md`, licencia MIT y CI en tres sistemas. 48 tests. Instalado en este equipo y subido a main.

### 2026-11-05
- Reglas globales en `~/.claude/CLAUDE.md` y hooks `SessionStart` y `Stop`: el hub ya no depende de que se use una skill.
- `computeAvisos` y `siguienteAccion`: cada situación trae su instrucción exacta, y la reciben MCP, hook y dashboard.
- `list_projects` hace `git fetch`; nombres ambiguos ya no se resuelven al azar; `update_status` informa de pasos no encontrados o ambiguos.
- Nueva herramienta `hub_health`; relaciones `fuenteDe`, `noEditar` y `reglas` en `hub.config.json`; ProjectHub entra en su propio registro.
- Skills reescritas con tablas de casos y formato fijo. 20 tests del núcleo (`npm test`). Fichas de drogedex-nave y drogedex-beton.
- Rendimiento: `list_projects` de 14 a 6 s; caché de 5 s en el dashboard.

### 2026-10-28
- Arreglada la lectura de STATUS.md con saltos de línea CRLF (los pasos no salían en rukujack y cinearchive; en casa habría afectado a todos).
- Detección de fichas desactualizadas: `statusStale` / `unloggedCommits` en el núcleo y el MCP, aviso en tarjeta y detalle del dashboard, y `/retomar` y `/cerrar` las tienen en cuenta.
- `update_status` acepta `fecha` para anotar sesiones de días anteriores (une entradas del mismo día y ordena por fecha).
- Dashboard: última actividad real en git con día y hora, separada de la última sesión anotada.
- Puesta al día de la ficha de cinearchive con los 18 commits del 27 oct hechos sin `/cerrar`.
- Fusionada la exclusión de la carpeta `TFG` hecha desde el otro equipo.
- Detección de stacks ampliada: Astro, Next.js, Nuxt, Svelte, Express, Drizzle, Firebase, Leaflet y Three.js (cinearchive, CreaFlow y drogedex ya salen con su stack completo).
- Usado en un caso real: `/retomar drogedex` → fichas creadas y fusión de los tres diseños de drogedex publicada (el trabajo está anotado en el STATUS.md de drogedex).

### 2026-10-27
- Creado el hub: núcleo `lib/hub.mjs`, escáner, servidor MCP, skills y dashboard.
- `CLAUDE.md` y `STATUS.md` creados en GeoHub, PlanifyPlus, CreaFlow, PrestArte, ropa y rukujack, y subidos (con merge del trabajo de otro equipo en PrestArte y rukujack).
- Uso en varios equipos: `hub.config.json` común + `hub.local.json` por equipo, repos de GitHub no clonados con «Clonar aquí» / `clone_project`, `git fetch` al actualizar y al retomar, e instalador `npm run instalar`.
- README completo y repo publicado en GitHub.
