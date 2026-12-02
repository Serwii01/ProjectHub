# ProjectHub

Intermediario entre las IAs del usuario y todos sus proyectos: un servidor MCP válido para cualquier cliente, una CLI instalable (`projecthub`), un dashboard web local y extras por cliente (en Claude Code, skills, hooks y reglas globales; en Codex, Gemini CLI, Antigravity y Windsurf, reglas y, donde se puede, el hook de inicio).

Es un proyecto público (MIT) pensado para que lo instale cualquiera. El código no contiene datos de ningún usuario: la configuración vive en `~/.projecthub` (o `PROJECTHUB_HOME`). El estado de cada proyecto viaja en su propio repo (`STATUS.md`), así que hay que hacer push al cerrar y pull al retomar.

## Mapa
- `lib/hub.mjs` núcleo · `lib/resumen.mjs` textos breves y consumo · `lib/instalacion.mjs` extras y salud · `lib/clientes.mjs` clientes de IA · `lib/tareas.mjs`, `lib/busqueda.mjs`, `lib/github.mjs`.
- `mcp-server.mjs` (9 herramientas, 4 prompts, 1 recurso) · `bin/projecthub.mjs` CLI · `instalar.mjs` · `dashboard.mjs` + `public/index.html` · `hooks/` · `skills/` · `templates/` · `scripts/medir.mjs` (cifras de la web) · `test/`.
- Qué hace cada archivo y función, los datos de `~/.projecthub` y lo que se guarda en cada repo: [docs/arquitectura.md](docs/arquitectura.md).

## Idioma
- `STATUS.md` puede estar en español o en inglés: los apartados se reconocen en los dos (`SECCIONES` en `lib/hub.mjs`) y una ficha conserva el idioma de sus títulos. `idioma` en `config.json` decide el de las fichas nuevas.
- El resto (avisos, descripciones de herramientas, skills, CLI, dashboard) está en español. `README.en.md` es el resumen en inglés.

## Cómo se trabaja
- **Los tokens son el presupuesto, pero sin perder contexto.** Toda respuesta del servidor es breve por defecto, en texto y sin repetir nada; el detalle se pide aparte. Lo que se corta lleva «…» y el texto dice dónde está entero; lo que la IA va a hacer («Ahora», avisos, reglas) no se corta nunca. Una herramienta o un campo nuevo lleva su test con un máximo de tokens. Lo fijo también cuenta y tiene test: instrucciones, definiciones de las herramientas, bloques de reglas y skills. Antes de añadir una herramienta, mira si cabe como opción de una existente. Las skills llevan solo el procedimiento: lo que depende del estado va en los avisos.
- Nada propio de un usuario o de una IA concreta en el código: ni rutas, ni nombres de proyectos, ni «Claude» en textos que reciben todos los clientes.
- El archivo de contexto de un proyecto es el primero que exista de `CONTEXT_FILES` (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`…).
- La lógica nueva va en `lib/`, con su test. Las funciones de avisos y calidad son puras: reciben datos y no leen disco.
- Una instrucción para la IA que dependa del estado del proyecto va en `computeAvisos` (campo `accion`), no en las skills: así la reciben todos los clientes, el hook y el dashboard.
- Un cliente nuevo o un cambio en dónde guarda algo va en `clientes()` (`lib/clientes.mjs`), comprobado contra su documentación, y en la página «Clientes» de la web.
- Los tests no tocan la carpeta real del usuario: apuntan `PROJECTHUB_HOME` y el home a carpetas temporales.
- El hub nunca hace commit, push ni pull en los proyectos. Eso lo hace la IA con confirmación del usuario. Las dos excepciones son su propia carpeta de datos, con `sync`, y el botón «Sincronizar» del dashboard (`/api/sync`), que solo hace avance rápido tras enseñar el plan y nunca se expone por MCP.
- Tras cambiar `lib/` o `mcp-server.mjs` hay que reiniciar el cliente de IA; tras cambiar `skills/` o `templates/`, volver a instalar. Los avisos `hub_desactualizado` y `hub_sin_instalar` lo dicen en cada respuesta; `npm run doctor`, todo lo demás.
- La web (repo `landingProjectHub`) toma sus cifras de `npm run medir -- --web ../landingProjectHub`: si cambia el método, cambia también su apartado «Cómo se ha medido».

## Comandos
```bash
npm ci && npm run instalar        # en un equipo nuevo, o tras cambiar skills/ o templates/
npm test                          # todos los tests
npm run doctor                    # estado de la instalación
npm run dashboard                 # abrir el dashboard (instalado: projecthub dashboard)
npm run medir                     # cifras de ahorro con los proyectos de este equipo
npm link                          # el comando projecthub apuntando a esta carpeta
```

Publicar en npm (paquete `projecthub-selu`, comando `projecthub`): subir `version` en package.json y package-lock.json, `npm pack --dry-run` para revisar el contenido y `npm publish` con la sesión de npm del usuario (`prepublishOnly` pasa los tests). Lo hace el usuario o la IA con su confirmación.
