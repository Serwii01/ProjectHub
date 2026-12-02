# Estado del proyecto

> Lo mantiene Claude con `/cerrar`. Es la memoria de trabajo: dónde se quedó y qué viene después.

## Estado actual
Versión 2.2.0 publicada en npm (`projecthub-selu`) y en GitHub con CI verde en Ubuntu, Windows y macOS. Funciona en cualquier cliente MCP; en Codex, Gemini CLI, Antigravity y Windsurf instala además reglas y, donde se puede, hook de inicio. Dashboard con vistas de proyectos, tareas, actividad e instalación. La web (repo `landingProjectHub`, Vercel: projecthub-selu.vercel.app) toma sus cifras de `npm run medir`.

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
- [ ] En cada equipo: `npm.cmd install -g projecthub-selu@2.2.0 --prefer-online`, `projecthub instalar` y reiniciar la IA; en Codex, marcar el hook como de confianza en `/hooks`
- [ ] Comprobar en Codex y Gemini CLI reales que el hook de inicio inyecta «ProjectHub: …» y que las reglas globales se leen

## Última sesión

### 2026-12-02
- Fuera de Claude Code: reglas y hook de inicio para Codex, Gemini CLI, Antigravity y Windsurf (Cursor, a mano) y recurso MCP `projecthub://{proyecto}/estado`
- Dashboard renovado: vistas Tareas, Actividad (consumo e informe) e Instalación, tema claro/oscuro, atajos; los TODO pasan a la pestaña Tareas (solo comentarios, sin «todo» en español) y las tarjetas se alinean con subgrid
- Web (landingProjectHub) rediseñada en ES/EN con páginas propias, cifras de `npm run medir -- --web`, página de clientes y de dashboard; adaptable de 320 a 1440 px y desplegada en Vercel
- CI en macOS arreglada: regex de TODO sin `\b` y bloqueo huérfano portable; test de sync con `--git-dir` (safe.bareRepository=explicit)
- projecthub-selu 2.2.0 publicado en npm; CLAUDE.md recortado a ~1.160 tokens con docs/arquitectura.md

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
- En la terminal de este equipo, `npm` no corre por la política de scripts de PowerShell: usar `npm.cmd`
- Las regex de `git grep -E` no pueden usar `\b` (el ERE de macOS no lo admite)

## Problemas conocidos
- El repo es público. `hub.config.json` (lista de proyectos, sin rutas ni tokens) ya no se versiona, pero sigue en el historial de git.
- No verificado: los botones «Abrir en VS Code / carpeta / terminal / GitHub» del dashboard.
- La pestaña Git del detalle solo enseña los últimos 15 commits.
- Sin token, la API de GitHub limita a 60 peticiones por hora (hay caché de 15 min).
- Los hooks solo actúan si la sesión está en la carpeta del proyecto; desde otra carpeta quedan las reglas globales y los avisos del MCP.
- Sin verificar en real: la sincronización entre los dos equipos, el botón «Sincronizar» sobre repos reales, y las rutas de configuración de Cursor, Windsurf, Codex y Antigravity (salen de su documentación).
- El inglés es parcial: solo las fichas y el README.
- Sin verificar en clientes reales los hooks de Codex y Gemini (solo probados con un HOME temporal)
