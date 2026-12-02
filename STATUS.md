# Estado del proyecto

> Lo mantiene Claude con `/cerrar`. Es la memoria de trabajo: dónde se quedó y qué viene después.

## Estado actual
Versión 2.0 en GitHub (`Serwii01/ProjectHub`, MIT), con dos rondas de ahorro de tokens: 9 herramientas, contexto breve en texto con topes (lo que se corta dice dónde está entero), skills y reglas globales mínimas, avisos del propio hub y hook de inicio de medio segundo. Instalada en el equipo de clase; falta actualizar el otro equipo. La sincronización entre equipos (`projecthub sync`) sigue sin activar.

## Siguientes pasos
- [ ] Confirmar las prioridades de roam, drogedex, cinearchive, drogedex-nave, drogedex-beton y ProjectHub, y ocultar el repo antiguo `PlanifyPlus` (JavaFX) de la lista de no clonados
- [ ] Activar la sincronización entre equipos: crear un repo privado vacío y ejecutar `projecthub sync --remote <url>` en clase y en casa; poner nombre a cada equipo con `projecthub instalar --equipo`
- [ ] Acortar los STATUS.md de cinearchive, adminscinearchive y roam, que pasan del presupuesto de 1.500 tokens
- [ ] Traducir al inglés la CLI, el dashboard, los avisos y las descripciones de las herramientas
- [ ] Borrar la rama local `version-2`, ya fusionada en main
- [ ] En el otro equipo: `git pull`, `npm ci`, `npm run instalar` y reiniciar el cliente de IA
- [ ] Informe semanal: crear una tarea programada (viernes 14:00) que llame a `work_report` con 7 días; la creación la bloqueó el control de permisos
- [ ] Tras una semana de uso, revisar `projecthub uso` y recortar la herramienta que más tokens devuelva
- [ ] Comprobar en una sesión real que el hook `Stop` recuerda `/cerrar` cuando hay commits sin anotar
- [ ] Abrir Claude Desktop y VS Code y comprobar que `project-hub` aparece (Desktop se volvió a registrar el 16 nov)
- [ ] Comprobar en una sesión real que al compactar aparece `.projecthub/relevo.md` y que tras compactar Claude lo recibe del hook `SessionStart`
- [ ] Recortar el CLAUDE.md de ProjectHub (~1.850 tokens) a menos de 1.200, pasando a docs/ lo que no haga falta en cada sesión
- [ ] En el otro equipo: `npm install -g projecthub-selu` y `projecthub instalar` (o, si se usa desde el código, `git pull`, `npm ci`, `npm run instalar` y `npm link`)

## Última sesión

### 2026-11-16
- Contexto breve con topes sin perder contexto: «Ahora», avisos y reglas enteros; estado a 450 caracteres, pasos a 150 y 3 puntos de la última sesión, con una línea que dice que el texto entero está en STATUS.md. Las reglas ya no repiten su texto como acción. roam 705→450 tokens, media ~355→~310.
- Hook de inicio de 2,5 s a 0,5 s: no repite `git fetch` si el último tiene menos de 10 min (`fetchReciente`; 2 min en el servidor), escanea el repo una sola vez (`repoAt`) y lee el remoto de `.git/config` sin lanzar git (`origenDe`).
- `doctor` y el instalador comparan solo la entrada del servidor, no el archivo entero: Claude Code reescribe `~/.claude.json` y salía como «sin registrar». Reinstalado: Claude Desktop había perdido el servidor y vuelve a tenerlo.
- Ficha de ProjectHub dentro del presupuesto: las sesiones del 27 oct al 5 nov pasan a `HISTORY.md`. 55 tests.
- Aviso `contexto_largo`: el archivo de contexto (CLAUDE.md…) se carga entero en cada sesión; pasa de 1.200 tokens en ProjectHub, cinearchive y PlanifyPlus.
- `read_project_file` con `seccion`: lee un solo apartado de un Markdown (vale en los dos idiomas de STATUS.md). El resumen breve lo sugiere cuando corta algo.
- `update_status` mantiene la ficha en presupuesto: pasa más sesiones a `HISTORY.md` si hace falta, dejando siempre las 2 últimas.
- Hook `PreCompact`: antes de compactar deja un relevo automático con git y lo último que pidió el usuario (sacado del transcript); no pisa uno de `/relevo`. El hook `Stop` recuerda también los commits sin subir, una vez por sesión. 59 tests; reinstalado.
- Paquete npm preparado como `projecthub-selu` 2.1.0 (el comando sigue siendo `projecthub`; «projecthub» choca con «project-hub»): `prepublishOnly` con los tests, README.en.md incluido y npx registrado con el nombre del paquete. Probado instalado desde el tarball en una carpeta temporal.
- `projecthub dashboard --puerto N`; `npm link` en este equipo para tener `projecthub` en la terminal. Los equipos instalados con npm se comparan por versión para el aviso de equipo atrasado.
- Publicado en npm `projecthub-selu` 2.1.0 (cuenta selusevi, verificación en dos pasos con llave de acceso). Comprobado instalándolo desde el registro en una carpeta temporal.

### 2026-11-12
- Menos tokens fijos: instrucciones del servidor ~400→170, definiciones de herramientas ~3.500→1.600, bloque global ~420→145 y skills ~1.200→~340, todo con test de máximo.
- De 14 a 9 herramientas: `git_summary`, `list_project_files`, `search_notes`/`search_projects`, `set_project_info` y `hub_health` pasan a opciones de `get_project_context` (detalle), `get_project_map` (path), `search` (en), `update_status` (prioridad, descripcion) y avisos del hub.
- Contexto breve en texto (`briefText`): primero los avisos o «Ahora», 3 pasos, estado cortado; media de 525→354 tokens. El hook `SessionStart` da el mismo texto y `/retomar` no lo repite. `update_status` y `save_handoff` responden en 2–4 líneas.
- Avisos del hub: `hub_desactualizado` (servidor más viejo que su código) y `hub_sin_instalar`; cada equipo anota su versión del hub y `doctor`/`list_projects` avisan de equipos atrasados. `projecthub uso` enseña el coste fijo.
- Documentación con `npm ci`. CI comprobado en verde en Linux, Windows y macOS (Node 20 y 22). 53 tests; reinstalado en este equipo.

## Decisiones
- Las fichas viven dentro de cada repo (no en el hub) para que viajen con él por GitHub entre equipos.
- Toda la lógica en `lib/hub.mjs`, compartida por MCP, dashboard y CLI, para que vean los mismos datos.
- El hub nunca hace commit, push ni borrados en los proyectos; eso lo hace la IA preguntando. Excepciones: su carpeta de datos (`sync`) y el botón «Sincronizar» del dashboard (solo avance rápido, tras confirmación, nunca por MCP).
- Cada carpeta se empareja con su ficha por el nombre del repo en GitHub (campo `repo`), no por el nombre de la carpeta.
- Una ficha está desactualizada si hay commits con trabajo posteriores al último commit que tocó STATUS.md; si STATUS.md tiene cambios sin commit, se da por recién actualizada.
- Sin `gh` CLI: la lista de repos sale de la API pública de GitHub (token opcional en `local.json` para los privados).
- Las instrucciones que dependen del estado van en `computeAvisos`, no en las skills, para que las reciban también el hook y el dashboard.
- El hook `Stop` avisa una vez por sesión y nunca bloquea: se dispara en cada turno y más sería ruido.
- Un fragmento de `completados` que encaja con varios pasos no quita ninguno: se informa para evitar borrar el paso equivocado.
- La configuración sale del repo y vive en `~/.projecthub`: así el hub se instala con npm y el repo público no lleva datos de nadie. Entre equipos se sincroniza con `projecthub sync` (un repo privado del usuario).
- Reducir tokens es un objetivo, no una optimización, pero sin quitar contexto: respuestas breves y en texto, detalle aparte; lo cortado lleva «…» y dice dónde está entero; «Ahora», avisos y reglas no se cortan. Todo lo que se devuelve y lo fijo tiene test con máximo, y cada herramienta nueva cabe primero como opción de una existente.
- El relevo vive en `.projecthub/relevo.md` dentro del repo y no en STATUS.md, para que guardarlo no haga pasar por anotados los commits pendientes.
- El contexto breve es texto, no JSON: el primer aviso o la línea «Ahora» dicen qué hacer, sin campo `siguienteAccion` aparte.
- Paquete npm `projecthub-selu` («projecthub» choca con «project-hub»); el comando sigue siendo `projecthub`. Publicar: subir versión y `npm publish` desde la cuenta del usuario.

## Problemas conocidos
- El repo es público. `hub.config.json` (lista de proyectos, sin rutas ni tokens) ya no se versiona, pero sigue en el historial de git.
- No verificado: los botones «Abrir en VS Code / carpeta / terminal / GitHub» del dashboard.
- La pestaña Git del detalle solo enseña los últimos 15 commits.
- Sin token, la API de GitHub limita a 60 peticiones por hora (hay caché de 15 min).
- Los hooks solo actúan si la sesión está en la carpeta del proyecto; desde otra carpeta quedan las reglas globales y los avisos del MCP.
- Sin verificar en real: la sincronización entre los dos equipos, el botón «Sincronizar» sobre repos reales, y las rutas de configuración de Cursor, Windsurf, Codex y Antigravity (salen de su documentación).
- El inglés es parcial: solo las fichas y el README.
