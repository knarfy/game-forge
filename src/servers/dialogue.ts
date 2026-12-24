import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { createServer, start, safe, textResult } from "../core/mcp.js";
import { projectRoot, loadConfig, assetDir, registerAsset, slug, LICENSES, writeFileAtomic, withLock, type VoiceCast } from "../core/project.js";
import { dialoguePath, loadDialogue, listDialogues, validateDialogue, toScript, type Dialogue } from "../core/dialogue.js";
import { speakVerified } from "../core/providers.js";
import { exportDialogues } from "../core/engine.js";
import { collectTexts, checkTexts, loadAccept, saveAccept } from "../core/textcheck.js";
import { addonStatus, startInstall } from "../core/addons.js";

const server = createServer(
  "gameforge-dialogue",
  `Game Forge dialogue: branching, multilingual NPC dialogue (e.g. a shopkeeper in English and Spanish), voiced automatically and exported to Godot, Unity or Unreal with a ready-to-use runtime.
Workflow: 1) write the dialogue yourself and save it with dialogue_save (every text has one entry per language; write natural, idiomatic lines in each language rather than literal translations); 2) cast voices per character+language with cast_set_voice (gameforge-audio); 3) dialogue_voice to record every line; 4) dialogue_export to put data + runtime in the engine project (then engine_import_assets to copy the audio).`,
);

const projectDir = z.string().optional().describe("Game project root. Defaults to the current project.");
const ltext = z.record(z.string(), z.string()).describe('Text per language, e.g. {"en": "Welcome!", "es": "¡Bienvenido!"}');

const dialogueSchema = z.object({
  id: z.string().describe("snake_case id, e.g. shopkeeper_intro"),
  title: z.string().optional(),
  languages: z.array(z.string()).min(1).describe('e.g. ["en","es"]'),
  characters: z.record(z.string(), z.object({ name: ltext, description: z.string().optional().describe("Personality/voice notes for actors and TTS") })),
  start: z.string(),
  nodes: z.array(z.object({
    id: z.string(),
    speaker: z.string().describe("Character id (use 'player' for the player's lines)"),
    text: ltext,
    emotion: z.string().optional().describe("happy, sad, angry, excited, scared, calm, tired, whisper, neutral"),
    next: z.string().optional(),
    choices: z.array(z.object({ text: ltext, next: z.string(), condition: z.string().optional().describe("Shown only if true, e.g. 'gold >= 10 and not has_rope' (variables default to 0/false)"), event: z.string().optional(), set: z.string().optional().describe("Variables changed when picked, e.g. 'gold -= 10; has_rope = true'") })).optional(),
    event: z.string().optional().describe("Game event fired when this line starts, e.g. open_shop"),
    set: z.string().optional().describe("Variables changed when this line starts, e.g. 'met_marta = true; visits += 1'"),
    end: z.boolean().optional(),
  })).min(1),
});

server.registerTool(
  "dialogue_save",
  {
    title: "Save (create/replace) a dialogue",
    description: "Validate and save a branching multilingual dialogue to assets/dialogue/<id>.json. Returns problems plus a readable script per language for review. Existing voice paths are kept for unchanged nodes.",
    inputSchema: { dialogue: dialogueSchema, project_dir: projectDir },
  },
  safe(async ({ dialogue, project_dir }) => {
    const root = projectRoot(project_dir);
    const d = { ...dialogue, id: slug(dialogue.id) } as Dialogue;
    const v = validateDialogue(d);
    if (v.errors.length) return textResult({ ok: false, errors: v.errors, warnings: v.warnings });
    const p = dialoguePath(root, d.id);
    if (fs.existsSync(p)) {
      const old: Dialogue = JSON.parse(fs.readFileSync(p, "utf8"));
      const oldById = new Map(old.nodes.map((n) => [n.id, n]));
      for (const n of d.nodes) {
        const o = oldById.get(n.id);
        if (o?.voice && JSON.stringify(o.text) === JSON.stringify(n.text) && o.speaker === n.speaker) n.voice = o.voice;
      }
    }
    writeFileAtomic(p, JSON.stringify(d, null, 2) + "\n");
    registerAsset(root, { absPath: p, type: "dialogue", name: d.id, provider: "author", license: "Written for this game." });
    return textResult({ ok: true, file: p, warnings: v.warnings, lines: d.nodes.length, scripts: Object.fromEntries(d.languages.map((l) => [l, toScript(d, l)])) });
  }),
);

server.registerTool(
  "dialogue_get",
  {
    title: "Read a dialogue",
    description: "Return a dialogue as JSON or as a readable script in one language.",
    inputSchema: { id: z.string(), format: z.enum(["json", "script"]).default("script"), language: z.string().optional(), project_dir: projectDir },
  },
  safe(async ({ id, format, language, project_dir }) => {
    const d = loadDialogue(projectRoot(project_dir), id);
    if (format === "json") return textResult(d);
    const langs = language ? [language] : d.languages;
    return textResult(langs.map((l) => toScript(d, l)).join("\n\n"));
  }),
);

server.registerTool(
  "dialogue_list",
  { title: "List dialogues", description: "List saved dialogues with line counts and voice coverage.", inputSchema: { project_dir: projectDir } },
  safe(async ({ project_dir }) => {
    const root = projectRoot(project_dir);
    return textResult(listDialogues(root).map((id) => {
      const d = loadDialogue(root, id);
      const voiced = Object.fromEntries(d.languages.map((l) => [l, d.nodes.filter((n) => n.voice?.[l]).length]));
      return { id, title: d.title, languages: d.languages, lines: d.nodes.length, voiced };
    }));
  }),
);

server.registerTool(
  "dialogue_voice",
  {
    title: "Voice a dialogue (TTS for every line)",
    description: "Record every line of a dialogue in each language with the voices cast in gameforge.config.json (cast_set_voice). Files go to assets/voice/<lang>/<dialogue>/<node>.wav and are linked in the dialogue. Player lines are skipped by default.",
    inputSchema: {
      id: z.string(),
      languages: z.array(z.string()).optional(),
      skip_speakers: z.array(z.string()).default(["player"]),
      overwrite: z.boolean().default(false),
      verify: z.boolean().default(false).describe("Transcribe every line with Whisper; mismatching lines are re-recorded automatically (new seed) and the best take is kept"),
      retries: z.number().int().min(0).max(5).default(2),
      project_dir: projectDir,
    },
  },
  safe(async ({ id, languages, skip_speakers, overwrite, verify, retries, project_dir }) => {
    const root = projectRoot(project_dir);
    const cfg = loadConfig(root);
    const d = loadDialogue(root, id);
    const langs = languages?.length ? languages : d.languages;
    const missing = new Set<string>();
    for (const n of d.nodes) for (const l of langs) if (!skip_speakers.includes(n.speaker) && !cfg.cast[n.speaker]?.[l]) missing.add(`${n.speaker}/${l}`);
    if (missing.size) throw new Error(`No voice cast for: ${[...missing].join(", ")}. Call cast_set_voice for each (character, language) first.`);
    const done: string[] = [];
    const skipped: string[] = [];
    const failed: { line: string; error: string }[] = [];
    const jobs: { n: (typeof d.nodes)[number]; l: string; out: string; cast: VoiceCast }[] = [];
    for (const n of d.nodes) {
      if (skip_speakers.includes(n.speaker)) continue;
      for (const l of langs) {
        const dir = assetDir(root, "voice", path.join(l, d.id));
        const out = path.join(dir, `${slug(n.id)}.wav`);
        if (!overwrite && fs.existsSync(out) && n.voice?.[l]) { skipped.push(`${l}/${n.id}`); continue; }
        const cast = { ...cfg.cast[n.speaker][l] };
        if (cast.provider === "chatterbox" && cast.voice && !path.isAbsolute(cast.voice)) cast.voice = path.join(root, cast.voice);
        jobs.push({ n, l, out, cast });
      }
    }
    // local neural engines record the whole dialogue in one batch (model loads once); verify re-records mismatching lines
    const res = await speakVerified(jobs.map((j) => ({ o: { ...j.cast, text: j.n.text[j.l], emotion: j.n.emotion, language: j.l }, out: j.out })), { verify, retries });
    const flagged: { line: string; expected: string; heard: string; accuracy: number; takes: number }[] = [];
    jobs.forEach((j, i) => {
      const r = res[i];
      if (!r.ok) { failed.push({ line: `${j.l}/${j.n.id}`, error: r.error || "failed" }); return; }
      j.n.voice = { ...(j.n.voice || {}), [j.l]: path.relative(path.join(root, cfg.assetsDir), j.out).split(path.sep).join("/") };
      registerAsset(root, { absPath: j.out, type: "voice", name: `${d.id}.${j.n.id}.${j.l}`, provider: j.cast.provider, prompt: j.n.text[j.l], params: { ...j.cast, dialogue: d.id, node: j.n.id, language: j.l }, license: r.license ?? LICENSES[j.cast.provider] ?? "", commercial: r.commercial ?? (["kokoro", "chatterbox"].includes(j.cast.provider) ? true : "check"), attribution: r.attribution, ...(r.check ? { extra: { whisper: r.check } } : {}) });
      done.push(`${j.l}/${j.n.id}`);
      if (r.check && !r.check.ok) flagged.push({ line: `${j.l}/${j.n.id}`, expected: j.n.text[j.l], heard: r.check.heard, accuracy: r.check.accuracy, takes: r.check.takes });
    });
    const verification = verify ? { checked: res.filter((r) => r.check).length, retaken: res.filter((r) => (r.check?.takes ?? 1) > 1).length, flagged } : undefined;
    withLock(dialoguePath(root, d.id), () => writeFileAtomic(dialoguePath(root, d.id), JSON.stringify(d, null, 2) + "\n"));
    return textResult({ ok: !failed.length, recorded: done.length, skipped: skipped.length, lines: done, ...(failed.length ? { failed } : {}), ...(verification ? { verification } : {}) });
  }),
);

server.registerTool(
  "dialogue_export",
  {
    title: "Export dialogues to the game engine",
    description: "Write dialogue data in the engine's format plus a ready runtime: Godot (res://dialogue/*.json + addons/gameforge/gf_dialogue.gd + gf_dialogue_box.gd), Unity (Resources/GameForge/Dialogue + GFDialogue.cs + GFDialogueBox.cs), Unreal (Content/GameForge/Dialogue + GFDialogueSubsystem C++ when the project has a Source module). Also writes a CSV string table for translators. Run engine_import_assets afterwards to copy the voice audio.",
    inputSchema: { ids: z.array(z.string()).optional().describe("Default: all dialogues"), project_dir: projectDir },
  },
  safe(async ({ ids, project_dir }) => textResult(await exportDialogues(projectRoot(project_dir), ids))),
);

server.registerTool(
  "text_setup",
  {
    title: "Grammar checker setup (LanguageTool)",
    description: "Show whether the offline grammar/spelling checker (LanguageTool, 30+ languages, runs locally) is installed; install:true downloads it in the background (~260 MB, plus a Java runtime if Java is missing). Call again to follow progress.",
    inputSchema: { install: z.boolean().default(false) },
  },
  safe(async ({ install }) => {
    const st = addonStatus().filter((a) => a.id === "languagetool");
    const started = install && !st[0]?.installed ? startInstall("languagetool") : undefined;
    return textResult({ status: st, started });
  }),
);

server.registerTool(
  "text_check",
  {
    title: "Localization QA (grammar, spelling, length, consistency)",
    description: `Localization tool: check every player-facing string (dialogue lines, choices, UI screens, HUD) in every language.
Grammar and spelling with LanguageTool offline (gender/number agreement like "este agua", accents, typos, punctuation); Spanish ¿ ¡; translations much longer or shorter than the source; questions that stop being questions; {variables} lost in translation; lines too long for the dialogue box; "..." instead of the … glyph; glossary terms translated inconsistently.
Names and invented words: capitalised words are skipped by the speller; add others to ignore_words. Fix every error and re-run until it passes.`,
    inputSchema: {
      dialogues: z.array(z.string()).optional().describe("Dialogue ids (default: all, plus the UI)"),
      texts: z.array(z.object({ text: z.string(), lang: z.string(), where: z.string().optional(), source: z.string().optional() })).optional().describe("Extra strings to check (store text, item names, marketing copy)"),
      grammar: z.boolean().default(true),
      max_chars: z.number().int().default(180).describe("Longest line the dialogue box shows comfortably"),
      expansion: z.number().default(1.45).describe("Warn when a translation is longer than this ratio of the source"),
      glossary: z.record(z.string(), z.record(z.string(), z.string())).optional().describe('World terms and their fixed translation, e.g. {"ferry": {"es": "transbordador"}}'),
      ignore_words: z.array(z.string()).optional().describe("Deliberate words (slang, regional or period terms, world vocabulary) not to flag as misspellings"),
      variants: z.record(z.string(), z.string()).optional().describe('Language variant per game language, e.g. {"en":"en-GB","es":"es","pt":"pt-BR"} (default en-US)'),
      accept: z.boolean().default(false).describe("Save ignore_words, disabled_rules and variants in .gameforge/text_accept.json so every later check (localization, QA) uses them. Accept only real stylistic choices, each with a reason in docs/16_glossary.md"),
      disabled_rules: z.array(z.string()).optional().describe("LanguageTool rule ids to skip (stylistic choices of a character's voice)"),
      max_findings: z.number().int().default(150),
      project_dir: z.string().optional(),
    },
  },
  safe(async ({ dialogues, texts, grammar, max_chars, expansion, glossary, ignore_words, disabled_rules, variants, accept, max_findings, project_dir }) => {
    const root = projectRoot(project_dir);
    const saved = accept ? saveAccept(root, { words: ignore_words, rules: disabled_rules, variants }) : loadAccept(root);
    ignore_words = [...new Set([...(ignore_words || []), ...saved.words])];
    disabled_rules = [...new Set([...(disabled_rules || []), ...saved.rules])];
    variants = { ...saved.variants, ...(variants || {}) };
    const items = [...collectTexts(root, dialogues), ...(texts || []).map((t, i) => ({ where: t.where || `text ${i + 1}`, lang: t.lang, text: t.text, source: t.source }))];
    if (!items.length) throw new Error("No texts found: write dialogues first (dialogue_save) or pass texts.");
    const r = await checkTexts(items, { grammar, max_chars, expansion, glossary, ignore_words, disabled_rules, variants });
    const sorted = [...r.findings].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1));
    return textResult({ passed: r.errors === 0, accepted: saved, ...r, findings: sorted.slice(0, max_findings), truncated: Math.max(0, sorted.length - max_findings) });
  }),
);

await start(server);
