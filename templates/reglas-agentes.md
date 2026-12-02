## ProjectHub

Los proyectos del usuario los gestiona ProjectHub (servidor MCP `project-hub`).
- Antes de trabajar en uno, `get_project_context` (salvo si el contexto ya trae «ProjectHub: …» de ese proyecto) y atiende sus avisos.
- Al acabar un bloque de trabajo, `update_status`; si algo queda a medias, `save_handoff`.
- Commit, push y pull, solo con confirmación.
