import fs from "node:fs";
import path from "node:path";
import { loadConfig, saveConfig, configPath, DEFAULT_CONFIG, type Engine } from "./project.js";
import type { Finding } from "./audit.js";

/** The client's brief: what the person who asked for the game fixed, and what they left to the studio.
 *  Written by the New Game wizard (VS Code) or by the producer's interview in chat (brief_save), read by every studio agent.
 *  "decide" (or an empty field) means the studio chooses; anything else is binding. */

export const DECIDE = "decide";

type L = { en: string; es: string };
export interface Choice { id: string; label: L; hint?: L }
export interface Question {
  id: keyof GameBrief;
  step: string;
  label: L;
  help?: L;
  kind: "single" | "multi" | "text" | "longtext" | "list";
  choices?: Choice[];
  placeholder?: L;
  max?: number;
}

const c = (id: string, en: string, es: string, hint?: [string, string]): Choice => ({ id, label: { en, es }, ...(hint ? { hint: { en: hint[0], es: hint[1] } } : {}) });

export const STEPS: { id: string; label: L }[] = [
  { id: "engine", label: { en: "Engine", es: "Motor" } },
  { id: "game", label: { en: "Type of game", es: "Tipo de juego" } },
  { id: "theme", label: { en: "Theme and tone", es: "Temática y tono" } },
  { id: "lore", label: { en: "Lore", es: "Lore" } },
  { id: "details", label: { en: "What you want", es: "Lo que quieres" } },
  { id: "avoid", label: { en: "What you don't want", es: "Lo que no quieres" } },
  { id: "audience", label: { en: "Languages and audience", es: "Idiomas y público" } },
  { id: "studio", label: { en: "How the studio works", es: "Cómo trabaja el estudio" } },
];

export const QUESTIONS: Question[] = [
  { id: "name", step: "engine", kind: "text", label: { en: "Working title", es: "Título provisional" }, help: { en: "Leave it empty and the studio will propose names.", es: "Déjalo vacío y el estudio propondrá nombres." }, max: 60 },
  { id: "engine", step: "engine", kind: "single", label: { en: "Engine", es: "Motor gráfico" }, choices: [
    c("godot", "Godot 4", "Godot 4", ["Free, light, everything is text: the studio can test the most here", "Libre, ligero y todo en texto: aquí el estudio puede probar más cosas"]),
    c("unity", "Unity 6", "Unity 6", ["C#, huge asset ecosystem", "C#, enorme ecosistema de assets"]),
    c("unreal", "Unreal Engine 5", "Unreal Engine 5", ["Best realism; heavier, C++ and Blueprints", "Máximo realismo; más pesado, C++ y Blueprints"]),
  ] },
  { id: "genre", step: "game", kind: "multi", max: 3, label: { en: "Genre (up to 3)", es: "Género (hasta 3)" }, choices: [
    c("adventure", "Adventure", "Aventura"), c("action", "Action", "Acción"), c("rpg", "RPG", "RPG"), c("platformer", "Platformer", "Plataformas"),
    c("puzzle", "Puzzle", "Puzles"), c("horror", "Horror", "Terror"), c("survival", "Survival", "Supervivencia"), c("simulation", "Simulation / management", "Simulación / gestión"),
    c("cozy", "Cozy / life sim", "Cozy / vida tranquila"), c("strategy", "Strategy", "Estrategia"), c("racing", "Racing / driving", "Carreras / conducción"), c("shooter", "Shooter", "Disparos"),
    c("stealth", "Stealth", "Sigilo"), c("narrative", "Narrative / walking sim", "Narrativo"), c("roguelike", "Roguelike / roguelite", "Roguelike / roguelite"), c("sports", "Sports", "Deportes"),
    c("incremental", "Incremental / idle", "Incremental / idle"), c("metroidvania", "Metroidvania", "Metroidvania"), c("soulslike", "Soulslike", "Soulslike"), c("hack_slash", "Hack and slash / beat 'em up", "Hack and slash / beat 'em up"),
    c("fighting", "Fighting", "Lucha"), c("deckbuilder", "Card game / deckbuilder", "Cartas / deckbuilder"), c("tower_defense", "Tower defense", "Tower defense"), c("city_builder", "City builder", "Construcción de ciudades"),
    c("tycoon", "Tycoon / business", "Tycoon / negocios"), c("farming", "Farming", "Granja"), c("sandbox", "Sandbox / crafting", "Sandbox / crafteo"), c("open_world", "Open world", "Mundo abierto"),
    c("mystery", "Mystery / detective", "Misterio / detective"), c("point_click", "Point and click", "Point and click"), c("visual_novel", "Visual novel", "Novela visual"), c("rhythm", "Rhythm / music", "Ritmo / musical"),
    c("bullet_hell", "Bullet hell / shoot 'em up", "Bullet hell / shoot 'em up"), c("party", "Party / minigames", "Party / minijuegos"), c("physics", "Physics sandbox", "Físicas"), c("educational", "Educational", "Educativo"),
  ] },
  { id: "genre_other", step: "game", kind: "text", label: { en: "Another genre or mix", es: "Otro género o mezcla" }, help: { en: "If your genre is not in the list, or to describe the mix (e.g. \"cozy roguelike with deckbuilding\").", es: "Si tu género no está en la lista, o para describir la mezcla (p. ej. \"roguelike tranquilo con cartas\")." }, max: 200 },
  { id: "dimension", step: "game", kind: "single", label: { en: "2D or 3D", es: "2D o 3D" }, choices: [c("3d", "3D", "3D"), c("2d", "2D", "2D"), c("2.5d", "2.5D (3D world, 2D movement)", "2.5D (mundo 3D, movimiento 2D)")] },
  { id: "camera", step: "game", kind: "single", label: { en: "Camera", es: "Cámara" }, choices: [
    c("first_person", "First person", "Primera persona"), c("third_person", "Third person", "Tercera persona"), c("top_down", "Top-down", "Cenital"),
    c("isometric", "Isometric", "Isométrica"), c("side", "Side view", "Vista lateral"), c("fixed", "Fixed cinematic cameras", "Cámaras fijas cinematográficas"),
  ] },
  { id: "length", step: "game", kind: "single", label: { en: "Length of a full playthrough", es: "Duración de una partida completa" }, choices: [
    c("short", "Short (under 1 hour)", "Corta (menos de 1 hora)"), c("medium", "Medium (2 to 5 hours)", "Media (de 2 a 5 horas)"), c("long", "Long (10+ hours)", "Larga (más de 10 horas)"), c("endless", "Endless / replayable", "Infinita / rejugable"),
  ] },
  { id: "players", step: "game", kind: "single", label: { en: "Players", es: "Jugadores" }, choices: [
    c("single", "Single player", "Un jugador"), c("local_coop", "Local co-op", "Cooperativo local"), c("online", "Online multiplayer", "Multijugador online"),
  ] },
  { id: "setting", step: "theme", kind: "text", max: 200, label: { en: "Setting: where and when", es: "Ambientación: dónde y cuándo" }, placeholder: { en: "A fishing town on the Galician coast in the 1950s", es: "Un pueblo pesquero de la costa gallega en los años 50" } },
  { id: "tone", step: "theme", kind: "multi", max: 3, label: { en: "Tone (up to 3)", es: "Tono (hasta 3)" }, choices: [
    c("cozy", "Cozy", "Acogedor"), c("melancholic", "Melancholic", "Melancólico"), c("dark", "Dark", "Oscuro"), c("humorous", "Humorous", "Con humor"),
    c("epic", "Epic", "Épico"), c("tense", "Tense", "Tenso"), c("mysterious", "Mysterious", "Misterioso"), c("hopeful", "Hopeful", "Esperanzador"),
    c("satirical", "Satirical", "Satírico"), c("scary", "Scary", "Terrorífico"), c("whimsical", "Whimsical", "Fantasioso"), c("gritty", "Gritty / realistic", "Crudo / realista"),
  ] },
  { id: "art_style", step: "theme", kind: "single", label: { en: "Visual style", es: "Estilo visual" }, choices: [
    c("realistic", "Realistic", "Realista"), c("stylized", "Stylized (hand-made look)", "Estilizado (aspecto artesanal)"), c("painterly", "Painterly", "Pictórico"),
    c("low_poly", "Low poly with good lighting", "Low poly con buena iluminación"), c("cel_shaded", "Cel-shaded", "Cel shading"), c("noir", "Noir / monochrome", "Noir / monocromo"),
  ] },
  { id: "premise", step: "lore", kind: "longtext", max: 1200, label: { en: "Premise in a few lines", es: "La idea en pocas líneas" }, placeholder: { en: "What is going on and why it matters to the player.", es: "Qué está pasando y por qué le importa al jugador." } },
  { id: "protagonist", step: "lore", kind: "text", max: 300, label: { en: "Protagonist", es: "Protagonista" }, placeholder: { en: "Who they are, what they do for a living, what they want", es: "Quién es, de qué vive, qué quiere" } },
  { id: "place", step: "lore", kind: "text", max: 300, label: { en: "Main place", es: "Lugar principal" } },
  { id: "conflict", step: "lore", kind: "text", max: 300, label: { en: "Central conflict", es: "Conflicto central" } },
  { id: "must_have", step: "details", kind: "list", max: 40, label: { en: "Things that must be in the game (one per line)", es: "Cosas que tienen que estar en el juego (una por línea)" }, help: { en: "Mechanics, characters, places, vehicles, items, scenes...", es: "Mecánicas, personajes, lugares, vehículos, objetos, escenas..." }, placeholder: { en: "A shop where you can buy and sell\nA delivery van you can drive\nThe shopkeeper is grumpy but fair", es: "Una tienda donde comprar y vender\nUna furgoneta de reparto que se pueda conducir\nLa tendera es gruñona pero justa" } },
  { id: "references", step: "details", kind: "longtext", max: 600, label: { en: "References and feel (music, films, books, games)", es: "Referencias y sensaciones (música, películas, libros, juegos)" }, help: { en: "Used for mood only: the studio never copies names, characters, art or music from them.", es: "Solo para el ambiente: el estudio nunca copia nombres, personajes, arte ni música de ellas." } },
  { id: "avoid", step: "avoid", kind: "list", max: 40, label: { en: "Things the game must NOT have (one per line)", es: "Cosas que el juego NO debe tener (una por línea)" }, placeholder: { en: "zombies\nexplicit gore\nmicrotransactions", es: "zombis\nviolencia explícita\nmicropagos" } },
  { id: "languages", step: "audience", kind: "multi", label: { en: "Text languages", es: "Idiomas de los textos" }, choices: [
    c("en", "English", "Inglés"), c("es", "Spanish", "Español"), c("fr", "French", "Francés"), c("de", "German", "Alemán"), c("it", "Italian", "Italiano"),
    c("pt", "Portuguese", "Portugués"), c("ja", "Japanese", "Japonés"), c("zh", "Chinese", "Chino"), c("ko", "Korean", "Coreano"), c("ru", "Russian", "Ruso"),
  ] },
  { id: "voice", step: "audience", kind: "single", label: { en: "Voiced dialogue", es: "Diálogos con voz" }, choices: [
    c("all", "All dialogue voiced", "Todo con voz"), c("key", "Key lines only", "Solo frases clave"), c("none", "Text only", "Solo texto"),
  ] },
  { id: "platforms", step: "audience", kind: "multi", label: { en: "Platforms", es: "Plataformas" }, choices: [c("windows", "Windows", "Windows"), c("linux", "Linux", "Linux"), c("macos", "macOS", "macOS")] },
  { id: "audience", step: "audience", kind: "single", label: { en: "Audience", es: "Público" }, choices: [
    c("everyone", "Everyone", "Todos los públicos"), c("teen", "Teen (12+)", "Adolescentes (12+)"), c("mature", "Adults (18+)", "Adultos (18+)"),
  ] },
  { id: "providers", step: "studio", kind: "single", label: { en: "Asset generators", es: "Generadores de assets" }, choices: [
    c("free", "Free and local only", "Solo gratuitos y locales", ["Blender, MakeHuman, Kokoro, ACE-Step, SoundFonts...: commercial-friendly where the licence allows", "Blender, MakeHuman, Kokoro, ACE-Step, SoundFonts...: uso comercial donde la licencia lo permite"]),
    c("paid", "Paid APIs allowed when a key is configured", "Permitir APIs de pago si hay clave configurada", ["ElevenLabs, OpenAI, Stability, Meshy", "ElevenLabs, OpenAI, Stability, Meshy"]),
  ] },
  { id: "autonomy", step: "studio", kind: "single", label: { en: "Checkpoints", es: "Puntos de control" }, choices: [
    c("ask_concept", "Show me the concept before production", "Enséñame el concepto antes de producir", ["The producer stops once after the concept phase", "El productor para una vez tras la fase de concepto"]),
    c("decide_all", "Decide everything, show me the result", "Decidid todo y enseñadme el resultado"),
  ] },
];

export interface GameBrief {
  version: 1;
  updated: string;
  source: "wizard" | "chat";
  name?: string;
  engine?: string;
  genre?: string[];
  genre_other?: string;
  dimension?: string;
  camera?: string;
  length?: string;
  players?: string;
  setting?: string;
  tone?: string[];
  art_style?: string;
  premise?: string;
  protagonist?: string;
  place?: string;
  conflict?: string;
  must_have?: string[];
  references?: string;
  avoid?: string[];
  languages?: string[];
  voice?: string;
  platforms?: string[];
  audience?: string;
  providers?: string;
  autonomy?: string;
  notes?: string;
}

const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{20E3}]/gu;
const clean = (s: unknown, max = 2000) => (typeof s === "string" ? s.replace(EMOJI, "").replace(/\s+\n/g, "\n").trim().slice(0, max) : "");
const isOpen = (v: unknown) => v === undefined || v === null || v === "" || v === DECIDE || (Array.isArray(v) && (v.length === 0 || v.includes(DECIDE)));

/** Validate and tidy raw input (from the webview or the MCP tool). Unknown choice ids are kept only for free-text fields. */
export function normalizeBrief(raw: Record<string, unknown>, source: GameBrief["source"]): { brief: GameBrief; errors: string[] } {
  const errors: string[] = [];
  const b: GameBrief = { version: 1, updated: new Date().toISOString(), source };
  for (const q of QUESTIONS) {
    const v = raw[q.id as string];
    if (isOpen(v)) continue;
    const ids = q.choices?.map((x) => x.id);
    if (q.kind === "single") {
      const s = String(v).trim();
      if (ids && !ids.includes(s)) { errors.push(`${q.id}: "${s}" is not one of ${ids.join(", ")} (or "${DECIDE}")`); continue; }
      (b as any)[q.id] = s;
    } else if (q.kind === "multi") {
      const arr = (Array.isArray(v) ? v : String(v).split(",")).map((x) => String(x).trim()).filter(Boolean);
      const bad = ids ? arr.filter((x) => !ids.includes(x)) : [];
      if (bad.length) errors.push(`${q.id}: unknown ${bad.join(", ")} (choose from ${ids!.join(", ")})`);
      const ok = [...new Set(arr.filter((x) => !ids || ids.includes(x)))].slice(0, q.max || 99);
      if (ok.length) (b as any)[q.id] = ok;
    } else if (q.kind === "list") {
      const arr = (Array.isArray(v) ? v : String(v).split(/\r?\n/)).map((x) => clean(String(x).replace(/^\s*[-*\d.)]+\s*/, ""), 200)).filter(Boolean);
      if (arr.length) (b as any)[q.id] = [...new Set(arr)].slice(0, q.max || 40);
    } else {
      const s = clean(v, q.max || 2000);
      if (s) (b as any)[q.id] = s;
    }
  }
  const notes = clean(raw.notes, 2000);
  if (notes) b.notes = notes;
  return { brief: b, errors };
}

const title = (q: Question) => q.label.en.replace(/\s*\((up to \d+|one per line)\)/i, "");
const label = (q: Question, id: string, lang: "en" | "es" = "en") => q.choices?.find((x) => x.id === id)?.label[lang] ?? id;

/** Markdown version the agents read (docs/00_brief.md). Binding items first, open items listed so nobody mistakes silence for a decision. */
export function briefMarkdown(b: GameBrief): string {
  const fixed: string[] = [];
  const open: string[] = [];
  for (const q of QUESTIONS) {
    const v = (b as any)[q.id];
    if (isOpen(v)) { open.push(`- ${title(q)}`); continue; }
    if (q.kind === "list") fixed.push(`- **${title(q)}**\n${(v as string[]).map((x) => `  - ${x}`).join("\n")}`);
    else if (q.kind === "multi") fixed.push(`- **${title(q)}**: ${(v as string[]).map((x) => label(q, x)).join(", ")}`);
    else if (q.kind === "single") fixed.push(`- **${title(q)}**: ${label(q, v)}`);
    else fixed.push(`- **${title(q)}**: ${String(v).replace(/\n/g, "\n  ")}`);
  }
  return `# Client brief

Written by the ${b.source === "wizard" ? "New Game wizard" : "producer's interview"} on ${b.updated.slice(0, 10)}. Source of truth: docs/00_brief.json.

## Binding decisions
Everything in this section was chosen by the client. No agent may change, reinterpret or "improve" it. If a binding decision makes a phase impossible, stop and tell the producer, who asks the client.

${fixed.length ? fixed.join("\n") : "- (none: the client left everything to the studio)"}
${b.notes ? `\n## Notes from the client\n${b.notes}\n` : ""}
## Left to the studio
The client did not decide these. Choose them in the phase that owns them, consistent with the binding decisions, and write down the choice and the reason.

${open.length ? open.join("\n") : "- (nothing: every question was answered)"}

## How to use this brief
- Market research studies the genre, setting and audience given here instead of picking a niche from scratch; it may suggest an angle inside those limits.
- Concepts must all satisfy every binding decision; they differ in the open questions.
- Every item under "Things that must be in the game" appears in the GDD section "Client must-haves", copied exactly as the client wrote it (whatever language the documents use), followed by how it works and whether it is in the vertical slice or in the backlog with a reason.
- Nothing under "Things the game must NOT have" may appear in any document, dialogue, asset or store text, in any of the game's languages.
- References set the mood only: never reuse their names, characters, art, music or levels.
`;
}

export const briefJson = (root: string) => path.join(root, "docs", "00_brief.json");
export const briefMd = (root: string) => path.join(root, "docs", "00_brief.md");

export function loadBrief(root: string): GameBrief | null {
  try { return JSON.parse(fs.readFileSync(briefJson(root), "utf8")); } catch { return null; }
}

/** Write docs/00_brief.{json,md} and carry the binding engine, name and languages into gameforge.config.json. */
export function saveBrief(root: string, b: GameBrief): { json: string; md: string; config: { engine: string; name: string; languages: string[] } } {
  fs.mkdirSync(path.join(root, "docs"), { recursive: true });
  fs.writeFileSync(briefJson(root), JSON.stringify(b, null, 2) + "\n");
  fs.writeFileSync(briefMd(root), briefMarkdown(b));
  const cfg = fs.existsSync(configPath(root)) ? loadConfig(root) : structuredClone(DEFAULT_CONFIG);
  if (!fs.existsSync(configPath(root))) cfg.name = path.basename(root);
  if (b.engine) cfg.engine = b.engine as Engine;
  if (b.name) cfg.name = b.name;
  if (b.languages?.length) cfg.languages = b.languages;
  if (b.providers === "free") {
    cfg.providers.image = "sdxl";
    if (["elevenlabs", "openai"].includes(cfg.providers.voice)) cfg.providers.voice = "kokoro";
    if (["elevenlabs", "stability"].includes(cfg.providers.music)) cfg.providers.music = "procedural";
    if (cfg.providers.sfx === "elevenlabs") cfg.providers.sfx = "procedural";
    if (cfg.providers.model3d === "meshy") cfg.providers.model3d = "blender";
  }
  saveConfig(root, cfg);
  return { json: path.relative(root, briefJson(root)), md: path.relative(root, briefMd(root)), config: { engine: cfg.engine, name: cfg.name, languages: cfg.languages } };
}

// ------------------------------------------------------------------ compliance (part of quality_audit)

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
/** Stem a word for loose matching across singular/plural and en/es spelling ("zombis" ~ "zombie", "zombies"). */
const stem = (w: string) => { const f = fold(w); return f.length > 5 ? f.replace(/(es|s)$/, "") : f; };
const STOP = new Set("the and with that this from for you your una uno unos unas los las del con que por para como pero sin sobre must have tiene tienen debe juego game player jugador where donde can puede".split(" "));
const FORBID = /\b(no|not|never|avoid|avoids|without|banned|bans?|forbid|forbids|forbidden|prohibits?|rules? out|ruled out|don't|do not|exclude[ds]?|exclusions?|nunca|evitar|evita|prohib[eí][a-z]*|sin|jam[aá]s|excluid[oa]s?|excluye[n]?|exclusi[oó]n|nada de|negative|negativo|negative prompt)\b/i;

function termRegex(term: string): RegExp | null {
  const words = fold(term).split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 4 && !STOP.has(w));
  if (!words.length) return null;
  // all significant words of the term, each as a word prefix of its stem, in any order on the same line
  return new RegExp(words.map((w) => `(?=.*\\b${stem(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`).join(""));
}

function walkFiles(dir: string, exts: string[], out: string[] = [], depth = 0): string[] {
  if (!fs.existsSync(dir) || depth > 6) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, exts, out, depth + 1);
    else if (exts.includes(path.extname(e.name).toLowerCase()) && !e.name.endsWith(".meta.json")) out.push(p);
  }
  return out;
}

/** Check the project against the client's brief: engine and languages kept, excluded things absent, must-haves designed. */
export function checkBrief(root: string): Finding[] {
  const b = loadBrief(root);
  if (!b) return [];
  const out: Finding[] = [];
  const rel = (f: string) => path.relative(root, f).split(path.sep).join("/");
  const cfg = loadConfig(root);
  if (b.engine && cfg.engine !== b.engine) out.push({ severity: "error", rule: "brief-engine", file: "gameforge.config.json", detail: `the client chose ${b.engine} but the project is set to ${cfg.engine}` });
  for (const l of b.languages || []) if (!cfg.languages.includes(l)) out.push({ severity: "error", rule: "brief-language", file: "gameforge.config.json", detail: `the client asked for "${l}" text but the project languages are ${cfg.languages.join(", ")}` });

  // excluded things: player-facing files are errors, documents are warnings (unless the line is a "not this" rule)
  const docs = walkFiles(path.join(root, "docs"), [".md", ".txt"]).filter((f) => !/00_brief|QUALITY_BAR/i.test(f));
  const facing = [...walkFiles(path.join(root, cfg.assetsDir, "dialogue"), [".json"]), ...walkFiles(path.join(root, cfg.engineProjectDir, "ui"), [".json"]), ...["CREDITS.md"].map((f) => path.join(root, f)).filter((f) => fs.existsSync(f))];
  for (const term of b.avoid || []) {
    const re = termRegex(term);
    if (!re) continue;
    for (const [files, severity] of [[facing, "error"], [docs, "warning"]] as const) {
      for (const f of files) {
        let lines: string[];
        try { lines = fs.readFileSync(f, "utf8").split(/\r?\n/); } catch { continue; }
        // a rule line ("no zombies", a negative prompt) may wrap: look back up to 6 lines within the same paragraph
        const forbidding = (i: number) => {
          for (let k = i; k >= Math.max(0, i - 6); k--) {
            if (k < i && !lines[k].trim()) break;
            if (FORBID.test(lines[k])) return true;
            if (/^\s*(#|[-*+] |\d+[.)] )/.test(lines[k])) break; // a heading or list item starts the paragraph
          }
          return false;
        };
        const hit = lines.findIndex((ln, i) => re.test(fold(ln)) && !(severity === "warning" && forbidding(i)));
        if (hit < 0 || out.some((o) => o.rule === "brief-excluded" && o.file === rel(f) && o.line === hit + 1)) continue;
        // show the sentence that matched, not a whole JSON line
        const ln = lines[hit];
        const parts = ln.split(/(?<=[.!?])\s+|"\s*[,:}\]]\s*"?/).filter((x) => re.test(fold(x)));
        out.push({ severity, rule: "brief-excluded", file: rel(f), line: hit + 1, detail: `the client excluded "${term}": ${(parts[0] || ln).replace(/^[\s"{[]+/, "").trim().slice(0, 120)}` });
      }
    }
  }

  // must-haves: once a GDD exists, each one needs to be designed in it (or in the vision / levels docs)
  const design = ["docs/04_gdd.md", "docs/03_vision.md", "docs/09_levels.md"].map((f) => path.join(root, f)).filter((f) => fs.existsSync(f));
  if (design.length && fs.existsSync(path.join(root, "docs/04_gdd.md"))) {
    const text = fold(design.map((f) => fs.readFileSync(f, "utf8")).join("\n"));
    for (const item of b.must_have || []) {
      // the GDD lists each must-have verbatim in its "Client must-haves" section (works whatever language the docs use)
      if (text.includes(fold(item).replace(/\s+/g, " ").trim())) continue;
      const words = fold(item).split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 4 && !STOP.has(w));
      if (!words.length) continue;
      const found = words.filter((w) => new RegExp(`\\b${stem(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text)).length;
      if (found / words.length < 0.5) out.push({ severity: "warning", rule: "brief-must-have", file: "docs/04_gdd.md", detail: `client must-have not found in the design documents: "${item}". Add it, copied exactly as the client wrote it, to the GDD section "Client must-haves" with where and how it is designed, or why it moved to the backlog` });
    }
  }
  // name fixed by the client
  if (b.name && cfg.name !== b.name) out.push({ severity: "warning", rule: "brief-name", file: "gameforge.config.json", detail: `the client's working title is "${b.name}" but the project is named "${cfg.name}"` });
  return out;
}

/** Short summary for chat/status: which questions the client fixed and which are open. */
export function briefSummary(b: GameBrief | null): { exists: boolean; fixed?: string[]; open?: string[] } {
  if (!b) return { exists: false };
  const fixed: string[] = [], open: string[] = [];
  for (const q of QUESTIONS) (isOpen((b as any)[q.id]) ? open : fixed).push(q.id as string);
  return { exists: true, fixed, open };
}
