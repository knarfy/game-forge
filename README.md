# Game Forge — estudio de videojuegos con IA dentro de VS Code

Extensión de VS Code + plugin de Claude Code con **5 servidores MCP**, **10 skills** y **12 agentes especializados** para crear un juego desde cero sin salir del IDE: música, voces, efectos, arte 2D, modelos 3D riggeados, diálogos multilingües doblados e integración con **Godot 4, Unity 6 y Unreal Engine 5**.

Le pides a la IA *"créame la música de la tienda"*, *"escribe los diálogos del tendero en inglés y español y dóblalos"* o *"diseña la tendera, la tienda y una furgoneta de reparto"*, y lo hace: genera los archivos, los revisa (los modelos 3D vienen con un render que la IA mira) y los mete en el motor.

Y si pides *"hazme un juego"* sin dar ninguna idea, el comando **`/new-game`** pone a trabajar a un estudio completo de agentes: investigación de mercado, dirección creativa, diseño, narrativa, dirección de arte, storyboard, audio, 3D, diseño de niveles, programación, beta testers y marketing, con controles de calidad entre fases.

## Qué incluye

| Servidor MCP | Herramientas | Funciona sin conexión |
|---|---|---|
| `gameforge-engine` | **`studio_status`** (en qué fase está el juego), **`quality_audit`** (control de calidad), `project_init`, `engine_status`, `engine_create_project`, `engine_import_assets`, **`scene_build`** (nivel jugable desde JSON), **`scene_lighting`** (ambiente, posprocesado, luces prácticas), **`scene_scatter`** (decorado disperso), **`vfx_create`** (partículas), **`cutscene_build`** (cinemáticas), **`ui_build`** (menús, ajustes, pausa, HUD), **`engine_playtest`** (juega y hace capturas, Godot), **`engine_profile`** (FPS, draw calls, memoria), **`engine_export`** (ejecutable + prueba de arranque), `engine_check`, `engine_run_godot`, `engine_open`, `assets_list` | Sí |
| `gameforge-audio` | **`audio_setup`** (motores gratuitos: estado e instalación), `music_compose` (partitura → WAV + MIDI + stems, con instrumentos reales vía SoundFont), `music_generate` (**ACE-Step 1.5 local** / MusicGen / ElevenLabs / Stable Audio), `cast_set_voice`, `voice_list`, **`voice_audition`**, `voice_speak`, **`voice_verify`** (Whisper), `sfx_generate`, **`ambience_generate`**, **`sound_search`** / **`sound_import`** / **`sound_library_add`** (Freesound, Wikimedia Commons, packs locales), **`credits_generate`**, **`audio_analyze`** (LUFS, picos, silencios, clic en el bucle, espectrograma), `audio_convert` | Sí (todo salvo cloud) |
| `gameforge-3d` | **`model_human`** (personas con anatomía real, piel, pelo, ropa, esqueleto de motor o Mixamo, animaciones y expresiones faciales; CC0), **`model_animate`** (16 animaciones predefinidas y animación por fotogramas clave), **`material_create`** / **`material_apply`** (materiales PBR tileables), **`env_kit`** (kits modulares), **`terrain_generate`**, **`model_optimize`** (polígonos, texturas, LODs), `model_human_assets`, `model_setup`, `model_character` (solo maqueta), `model_building`, `model_vehicle`, `model_prop`, `model_script` (Blender Python), `model_preview`, `model_from_text` / `model_from_image` (Meshy) | Sí (Blender) |
| `gameforge-image` | `image_generate` (SDXL local / OpenAI / Stability), `image_view`, `image_process` | Sí (SDXL en GPU) |
| `gameforge-dialogue` | `dialogue_save`, `dialogue_get`, `dialogue_list`, `dialogue_voice`, `dialogue_export`, **`text_setup`** / **`text_check`** (gramática y ortografía sin conexión con LanguageTool, longitud, glosario) | Sí |

**Skills** (`skills/`): `game-studio` (productor que dirige a los agentes), `game-forge` (orquestador de herramientas), `game-music-composer`, `game-dialogue-writer`, `game-3d-designer`, `game-sfx-designer`, `game-concept-art`, `godot-integration`, `unity-integration`, `unreal-integration`.

**Extensión VS Code**: registra los MCP para los agentes de VS Code, añade un panel **Assets** (barra lateral), un **visor 3D** para `.glb` (con animaciones, alambre y giro), y los comandos:
- `Game Forge: New Game (wizard)`: asistente para empezar un juego (también con el botón de cohete del panel Assets). Ver abajo.
- `Game Forge: Connect AI Chats (Claude Code, Antigravity, Copilot)`: prepara el proyecto abierto para los tres chats. Útil en proyectos creados con versiones anteriores; los proyectos nuevos ya quedan conectados. Ver *Usar Game Forge desde otros chats*.
- `Game Forge: Review Existing Game`: revisa, mejora o termina un juego que ya tienes, hecho a mano o con otra IA (también con el botón de lista del panel Assets). Ver *Revisar un juego existente*.
- `Game Forge: Initialize Game Project`: crea `gameforge.config.json`, `assets/`, `.mcp.json` y `.claude/skills/` para Claude Code.
- `Game Forge: Set API Key`: ElevenLabs, OpenAI, Stability y Meshy (se guardan en `~/.gameforge/keys.json`).
- `Game Forge: Check Environment`: herramientas detectadas.
- `Game Forge: Install Free Audio Engines (music, voices)`: SoundFont, ACE-Step, Kokoro, Piper, Chatterbox (también desde el chat con `audio_setup`).
- `Game Forge: Install Local AI (MusicGen + SDXL, GPU)`.

## Asistente de nuevo juego

`Game Forge: New Game (wizard)` abre un asistente de 8 pasos: motor (marca los que tienes instalados), tipo de juego (género, 2D/3D, cámara, duración, jugadores), temática y tono (ambientación, tono, estilo visual), lore (idea, protagonista, lugar, conflicto), lo que quieres (una cosa por línea, más referencias de ambiente), lo que no quieres, idiomas y público (idiomas de texto, voz, plataformas, edad) y cómo trabaja el estudio (solo generadores gratuitos o también de pago, parar o no tras el concepto). Cualquier pregunta se puede dejar en **Decide el estudio**.

Al terminar elige la carpeta del juego, prepara todo como *Initialize Game Project*, guarda el brief en `docs/00_brief.json` y `docs/00_brief.md`, y te pregunta qué chat llevará el estudio: Claude Code o Copilot (se abren con `/new-game` ya escrito, solo hay que pulsar Enter), Antigravity en un terminal, o Antigravity IDE u otro chat (prepara la carpeta y te dice qué escribir). Con el ajuste `gameforge.chat` deja de preguntar.

El brief es vinculante para el estudio:
- La investigación de mercado estudia el género y la ambientación que elegiste, en vez de escoger nicho.
- Los tres conceptos cumplen todo lo fijado y solo varían en lo que dejaste abierto; tus nombres, lugares y premisa se respetan.
- El GDD incluye cada "tiene que estar" en una sección *Client must-haves*.
- `quality_audit` avisa si el motor o los idiomas cambian (error), si algo excluido aparece en diálogos o UI (error) o en documentos (aviso), y si falta algún imprescindible en el diseño (aviso).

Si alguien escribe `/new-game` sin brief, el productor hace las mismas preguntas en el chat (como mucho dos rondas, con `brief_questions` y `brief_save`) antes de empezar.

## Revisar un juego existente (`/review-game`)

Para juegos que no ha creado Game Forge: empezados a mano, con otra IA o abandonados a medias. Abre la carpeta del juego y ejecuta `Game Forge: Review Existing Game`, o escribe `/review-game` en Claude Code. Hay tres modos:

| Modo | Qué hace |
|---|---|
| Validar | Solo el informe: nota de 0 a 10 por área, problemas con pruebas (archivo y línea, capturas, medidas) y veredicto. El juego no se toca. |
| Mejorar | El informe y después los arreglos de un plan que apruebas, en la rama de git `gameforge/mejoras`, un commit por arreglo. |
| Terminar | Mejorar y llevarlo hasta el ejecutable, la página de tienda y los créditos. |

Cómo trabaja:
1. **`project_adopt`** detecta el motor y su versión (en Godot usa el mismo Godot con el que se hizo, para no actualizar el proyecto sin querer), hace inventario (escenas, scripts, assets, idiomas, primitivas frente a modelos, textos flotantes, tests) y guarda el estado original en git. Todo queda en `docs/00_inventory.md`.
2. El productor pregunta al dueño qué quiere conservar, qué le molesta y qué significa "terminado" (o decide si se le pide).
3. **Línea base:** `engine_check`, los tests propios del juego, `quality_audit` y un primer playtest con capturas. `engine_playtest` funciona con cualquier juego de Godot: encuentra al jugador, lo lleva delante de cualquier nodo, pulsa las acciones del propio juego y lee o cambia su estado (`autoload("GameState").credits`). Lo que Game Forge necesita para el playtest se borra al terminar.
4. El diseñador describe el juego tal como está (`docs/04_gdd.md`) y once especialistas revisan su área sin tocar nada: diseño, narrativa, arte, audio, UI, niveles, código, rendimiento, localización, mercado y beta testers. Cada uno escribe `docs/review/<área>.md` con la misma rúbrica.
5. `docs/review_report.md` resume las notas, lo que hay que conservar y los diez problemas más importantes.
6. En los modos Mejorar y Terminar: plan en `docs/review_plan.md`, arreglos uno a uno verificados con tests, `engine_check` y capturas, y una segunda revisión con las notas antes y después.

`quality_audit` añade para estos juegos tres comprobaciones: escenas hechas con primitivas (cajas, cilindros, nodos CSG), demasiado texto flotante en el mundo (Label3D) y juegos que deben salir en varios idiomas con los textos escritos a mano en el código. `engine_check` explica además los ciclos de carga (un script que precarga la escena que lo usa).

## Usar Game Forge desde otros chats

Al crear o revisar un proyecto, Game Forge deja preparados los ficheros que lee cada chat, así que `/new-game` y `/review-game` funcionan en todos:

| Chat | Qué escribe Game Forge en el proyecto | Estado |
|---|---|---|
| Claude Code | `.mcp.json`, `.claude/skills`, `.claude/agents`, `.claude/commands`, `CLAUDE.md` | Probado de principio a fin |
| Antigravity | `.agents/plugins/game-forge/` (los 22 agentes, las skills y los 5 servidores MCP), `.agents/skills/new-game` y `review-game` (los comandos `/`), `AGENTS.md` | Probado con su CLI: carga el plugin, ejecuta las herramientas MCP, expande `/review-game` y arranca los agentes `gf-*` como subagentes |
| GitHub Copilot | `.github/prompts/*.prompt.md` (los comandos `/`), `.github/agents/*.agent.md` (los agentes), `AGENTS.md`; los servidores MCP los registra la propia extensión | Ficheros generados y comprobados; sin prueba de una partida completa |

En Antigravity el plugin se carga al empezar un chat: si la carpeta se preparó con un chat ya abierto, abre uno **nuevo** antes de escribir `/new-game`. Si escribes `/new-game` en una carpeta que Game Forge aún no ha preparado, no hay nada que cargar: pasa antes el asistente o *Initialize Game Project*. Si el proyecto ya existía, ejecuta antes `Game Forge: Connect AI Chats`. Game Forge nunca sobrescribe un `CLAUDE.md` o `AGENTS.md` que ya tengas.

## Estudio de agentes (`/new-game`)

| Agente | Qué hace | Entrega |
|---|---|---|
| `gf-market-researcher` | Tendencias, nichos con datos (Steam, SteamDB, itch.io, Reddit), comparables, quejas de jugadores | `docs/01_market_research.md` con fuentes |
| `gf-creative-director` | Tres conceptos distintos, elige uno, visión con pilares y lista de "esto no"; revisa el trabajo de los demás | `docs/02_concepts.md`, `docs/03_vision.md` |
| `gf-game-designer` | GDD con números: controles, mecánicas, economía, progresión, onboarding, accesibilidad | `docs/04_gdd.md`, `docs/balance.json` |
| `gf-narrative-designer` | Mundo, biblia de personajes, misiones y diálogos ramificados en todos los idiomas | `docs/05_narrative.md`, diálogos |
| `gf-art-director` | Biblia de arte (paleta hex, formas, materiales, luz, UI y fuentes), concept art, personajes con `model_human` | `docs/06_art_bible.md`, imágenes, personajes |
| `gf-storyboard-artist` | Viñetas de la intro, los diez primeros minutos y el tráiler | `docs/07_storyboard.md`, viñetas |
| `gf-audio-director` | Plan de audio, leitmotivs, música, casting y doblaje verificado, SFX, ambientes, créditos | `docs/08_audio.md`, audio |
| `gf-3d-artist` | Edificios, vehículos, props y vegetación según la biblia de arte | modelos |
| `gf-materials-artist` | Biblioteca de materiales PBR tileables con la paleta del juego, aplicados a escala real | `docs/11_materials.md`, materiales |
| `gf-environment-artist` | Escenarios y decorados: kits modulares, terreno con mesetas jugables, props, dispersión de vegetación y objetos | `docs/21_environment.md`, kits |
| `gf-level-designer` | Diseño de niveles con coordenadas, decorado y escenas jugables probadas | `docs/09_levels.md`, escenas |
| `gf-animator` | Lenguaje corporal: idle propio de cada personaje, gestos para cada momento, caras (parpadeo y lip sync) | `docs/14_animation.md`, animaciones |
| `gf-lighting-artist` | Iluminación y etalonaje por escena: luz principal, prácticas, niebla, bloom, legibilidad | `docs/13_lighting.md` |
| `gf-vfx-artist` | Partículas con motivo: vapor, humo, fuego, lluvia, polvo, luciérnagas... | `docs/17_vfx.md` |
| `gf-cinematographer` | Cinemáticas a partir del storyboard: planos, movimientos de cámara, subtítulos, diálogos | `docs/18_cutscenes.md` |
| `gf-ui-designer` | Menú principal, ajustes, pausa, HUD, tipografías OFL, contraste y accesibilidad | `docs/15_ui.md`, `ui/` |
| `gf-gameplay-programmer` | Mecánicas, guardado y lógica en Godot, Unity o Unreal, con tests | código |
| `gf-localization` | Adaptación nativa de cada idioma, glosario, gramática y ortografía revisadas, longitudes | `docs/16_glossary.md` |
| `gf-technical-artist` | Rendimiento: perfilado por escena, optimización de modelos y texturas, presupuestos | `docs/20_performance.md` |
| `gf-playtester` | Beta test con seis perfiles de jugador, informe de diversión y lista de bugs reproducibles | `docs/qa/` |
| `gf-build-engineer` | Ejecutable exportado, prueba de arranque, checklist de publicación | `docs/19_release.md`, `build/` |
| `gf-marketing` | Ficha de tienda, tags y precio, briefs de cápsulas, guion de tráiler, kit de prensa | `docs/12_store_page.md` |

La skill `game-studio` hace de productor: lanza cada agente con su briefing, revisa la entrega, la devuelve si no cumple, ejecuta `quality_audit` y te consulta una vez (el concepto elegido) salvo que le digas que decida todo. `studio_status` permite retomar el proyecto en otra sesión.

**Barra de calidad** (`docs/QUALITY_BAR.md`, comprobada con `quality_audit`): sin emojis en ningún sitio, sin primitivas ni maniquíes de bloques como personajes (las personas se hacen con `model_human`), sin texto de relleno, sin nombres ni frases típicas de IA ("Elara", "Kael", "en un mundo donde", "un tapiz"...), traducciones completas, escenas decoradas y licencias en regla. `scene_build` rechaza un jugador sin modelo de personaje.

### Qué hace cada herramienta nueva en cada motor

| Herramienta | Godot | Unity | Unreal |
|---|---|---|---|
| Materiales, kits, terreno, optimización, animaciones, caras (Blender) | Sí | Sí (FBX) | Sí (FBX) |
| `scene_lighting` | Completo | Sol, cielo, ambiente, niebla, sombras, bloom, tonemap, viñeta, luces con parpadeo (sin SSAO, SSIL, SDFGI ni LUT) | Sol, niebla, exposición, contraste, saturación, bloom |
| `scene_scatter` | Sí | Sí | Sí |
| `vfx_create`, `cutscene_build`, ambientes | Sí | Sí (ParticleSystem, cámaras con subtítulos y fundidos, audio en bucle) | No (se documenta) |
| Lip sync | Sí | No | No |
| `ui_build` | Sí | Sí (UI Toolkit en C#: menú, ajustes, pausa, HUD, guardado) | No (spec para UMG) |
| `engine_playtest`, `engine_profile` | Sí | Sí (build de desarrollo en caché) | No |
| `engine_export` | Sí, con prueba de arranque | Sí (BuildPipeline) | Sí (RunUAT, sin probar) |
| `text_check` | Independiente del motor | | |

## Personajes con anatomía real (`model_human`)

Usa **MPFB 2** (MakeHuman para Blender) en un perfil de Blender aislado (`~/.gameforge/tools/blender_user`; tu Blender no se toca). Se instala con `model_setup {"install":"humans"}` (unos 330 MB, sin GPU). Cuerpo por parámetros (sexo, edad, musculatura, peso, altura exacta, proporciones, etnia), piel acorde a edad y etnia, ojos, cejas, pestañas, 10 peinados, 20 prendas recoloreables a la paleta del juego, esqueleto `game_engine` (nombres al estilo Unreal) o `mixamo` (acepta cualquier animación de Mixamo), animaciones idle, walk, talk y wave (más run, nod, shake_head, shrug, point, bow, cross_arms, lean_counter, wipe, pour, stir y sit con `model_animate`), expresiones faciales (boca, parpadeo, sonrisa, cejas) que Godot usa para parpadear y mover la boca con la voz, unos 25 000 triángulos en calidad de juego. Todo lo generado es CC0.

## Audio gratuito y local

| Motor | Para qué | Licencia del resultado | Tamaño / GPU |
|---|---|---|---|
| **SoundFont** (FluidSynth + GeneralUser GS) | `music_compose` con 128 instrumentos reales sampleados + baterías | Tuyo, uso comercial | 35 MB / no |
| **ACE-Step 1.5** | Música realista desde texto: bucles instrumentales y canciones con letra (50+ idiomas), 10 s–10 min, ~10 s por pista en RTX | MIT, uso comercial | ~10 GB / NVIDIA recomendada |
| **Kokoro-82M** | Voces naturales (es, en-US, en-GB, fr, it, pt, ja, zh, hi); mezcla de voces | Apache 2.0, uso comercial | ~3 GB / no |
| **Chatterbox Multilingual** | La voz más expresiva: intensidad emocional y clonación desde un clip de referencia (misma voz en cada idioma) | MIT, uso comercial (marca de agua inaudible) | ~6 GB / NVIDIA recomendada |
| **Piper** | 100+ voces y acentos, muy rápido | Según la voz (se indica) | 60 MB por voz / no |
| **Whisper** (verificación) | Transcribe cada frase y regraba las que no coinciden | — | incluido |
| Ambientes procedurales | lluvia, tormenta, viento, fuego, mar, río, bosque, noche, cueva, room tone | Tuyo | — |
| Bibliotecas | Freesound (clave gratuita), Wikimedia Commons (sin clave), packs locales (Kenney CC0, Sonniss GDC…) | La de cada sonido (se registra; `credits_generate`) | — |

Herramientas en `~/.gameforge/tools`, entornos Python en `%LOCALAPPDATA%\game-forge\venvs`. Toda la música y los ambientes se normalizan por sonoridad (música -16 LUFS, ambientes -24, voces -18).

## Requisitos

- Node 20+ y VS Code 1.101+.
- **Blender 4.2+** (probado con 5.1) para el 3D.
- **ffmpeg** en el PATH para convertir audio y aplicar efectos de voz.
- Los motores que uses: Godot 4.x, Unity 6 o Unreal 5.x (se detectan automáticamente; se pueden fijar en los ajustes `gameforge.*Path` o en `gameforge.config.json → tools`).
- Opcional: GPU NVIDIA para MusicGen y SDXL locales (entorno en `%LOCALAPPDATA%\game-forge\venv`).

## Puesta en marcha

```bash
npm install
npm run build        # dist/ (servidores, extensión, visor) + plugin/
npm test             # prueba de extremo a extremo con Godot (usa GAMEFORGE_GODOT si no se detecta)
```

**Como extensión**: abre esta carpeta en VS Code y pulsa **F5**. En la ventana de desarrollo, abre la carpeta de tu juego y ejecuta `Game Forge: Initialize Game Project`. Para instalarla de forma permanente, descarga el `.vsix` de [Releases](https://github.com/knarfy/game-forge/releases) (o genéralo con `npm run package`) e instálalo con *Extensions: Install from VSIX...*.

**Como plugin de Claude Code**:
```
git clone https://github.com/knarfy/game-forge
cd game-forge && npm install && npm run build
```
Después, en Claude Code:
```
/plugin marketplace add <ruta donde clonaste game-forge>
/plugin install game-forge@game-forge-marketplace
```
Si ya has usado *Initialize Game Project* en la carpeta del juego, Claude Code verá los servidores mediante `.mcp.json` y las skills mediante `.claude/skills/`, sin necesidad del plugin.

## Flujo típico (lo que hace la IA)

1. `project_init` → `engine_create_project` (Godot, Unity o Unreal).
2. Música: `music_compose` con una partitura diseñada para el ambiente (bucle sin cortes, MIDI editable, instrumentos reales) o `music_generate` con ACE-Step (bucle cortado en compases exactos, o canción con letra).
3. Diálogos: `dialogue_save` escrito de forma nativa en cada idioma → `voice_audition` → `cast_set_voice` por personaje e idioma → `dialogue_voice` con `verify` (Whisper regraba las frases defectuosas) → `dialogue_export` (datos + runtime del motor).
4. Sonido: `sfx_generate`, `ambience_generate` por localización, `sound_search` + `sound_import` para grabaciones reales; `credits_generate` antes de publicar.
5. 3D: `model_character` / `model_building` / `model_vehicle` → mira el render → refina con `model_script` (`base` = mismo modelo).
6. `engine_import_assets` → **`scene_build`**: monta el nivel (cielo, suelo, modelos con colisiones, jugador en tercera persona, NPC con "[E] Hablar", caja de diálogo con voz, música y HUD).
7. `engine_check` → **`engine_playtest`** (Godot y Unity): camina hasta el NPC, pulsa E, elige opciones, navega por los menús y devuelve capturas que la IA mira para encontrar fallos. En Unity juega sobre una build de desarrollo que se reutiliza mientras no cambie el proyecto. En Unreal genera el nivel estático.

Diálogos con **variables y condiciones** (iguales en Godot y Unity): `"condition": "gold >= 10 and not has_rope"` muestra una opción solo si se cumple; `"set": "gold -= 10; has_rope = true"` cambia el estado del juego. `dialogue_save` valida la sintaxis.

Runtime que se instala en el juego:
- **Godot** (`addons/gameforge/`): `GFDialogue` (condiciones, `set`, eventos, voz), `gf_dialogue_box.gd` (voz, efecto de escritura, opciones con ratón o teclas 1-9), `gf_player.gd` (CharacterBody3D: tercera persona, cenital o primera persona), `gf_npc.gd` (aviso "[E] Nombre", mira al jugador, animaciones idle/talk).
- **Unity**: `GameForge.GFDialogue`, `GFDialogueBox` (IMGUI), `GFExpr`/`GFState`, `GFPlayer` (CharacterController), `GFNpc`, `GFHud`, `GFInput` (Input Manager antiguo y nuevo Input System) y el constructor de escenas del editor.
- **Unreal**: `UGFDialogueSubsystem` (C++, usable desde Blueprint) + importación automática de FBX/WAV/PNG con Python.

## Licencias de lo generado

Cada asset queda registrado en `assets/manifest.json` con su proveedor y licencia:
- **Procedural, SoundFont y Blender**: tuyos, uso comercial libre.
- **ACE-Step, Kokoro y Chatterbox**: uso comercial permitido (MIT / Apache 2.0). Clona solo voces sobre las que tengas derechos.
- **Piper**: según la voz (cada asset guarda la licencia del dataset).
- **Sonidos de bibliotecas**: los de cada archivo; por defecto solo se buscan CC0. `credits_generate` escribe `CREDITS.md` y avisa de lo que no puede usarse comercialmente.
- **MusicGen**: los pesos son CC-BY-NC, así que úsalo solo para prototipos.
- **Voces de Windows (SAPI)**: para prototipado.
- **ElevenLabs, OpenAI, Stability y Meshy**: según tu plan.

## Estructura del repositorio

```
src/core/        lógica compartida (síntesis, compositor, SFX, proveedores, diálogos, motores, plantillas)
src/servers/     los 5 servidores MCP
src/extension/   extensión VS Code     src/webview/  visor 3D (three.js)
python/blender/  librería y runner de Blender (gf_lib.py)
python/musicgen, python/sdxl   IA local en GPU
python/tts/      voces locales (Kokoro, Piper, Chatterbox) y verificación con Whisper
skills/          skills para Claude
plugin/          plugin de Claude Code (se ensambla en el build)
test/smoke.mjs   prueba de extremo a extremo
```
