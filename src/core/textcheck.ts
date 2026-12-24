/** Localization QA: grammar/spelling through a local LanguageTool server plus length and consistency checks. */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { languageToolDir, gfToolsDir } from "./addons.js";
import { spawnDetached } from "./system.js";
import { listDialogues, loadDialogue } from "./dialogue.js";
import { loadConfig } from "./project.js";
import { engineDir } from "./engine.js";

const PORT = 8081;
const BASE = `http://127.0.0.1:${PORT}/v2`;

function javaExe(): string {
  const jre = path.join(gfToolsDir(), "jre");
  if (fs.existsSync(jre)) {
    const stack = [jre];
    while (stack.length) {
      const d = stack.pop()!;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) stack.push(p);
        else if (/^java(w)?\.exe$/i.test(e.name) && /bin$/i.test(d)) return path.join(d, "java.exe");
      }
    }
  }
  try { execSync("java -version", { stdio: "ignore" }); return "java"; } catch { /* none */ }
  throw new Error("Java not found. Run text_setup install:true (it downloads a Java runtime if needed).");
}

async function alive(): Promise<boolean> {
  try { const r = await fetch(`${BASE}/languages`, { signal: AbortSignal.timeout(1500) }); return r.ok; } catch { return false; }
}

export async function ensureLanguageTool(): Promise<void> {
  if (await alive()) return;
  const dir = languageToolDir();
  if (!dir) throw new Error('LanguageTool is not installed. Call text_setup with install:true (about 260 MB, runs offline), then retry.');
  spawnDetached(javaExe(), ["-Xmx1g", "-cp", path.join(dir, "languagetool-server.jar"), "org.languagetool.server.HTTPServer", "--port", String(PORT), "--allow-origin", "*"], dir);
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await alive()) return;
  }
  throw new Error("LanguageTool server did not start within 90 s (port 8081 busy or Java error).");
}

const LT_LANG: Record<string, string> = { en: "en-US", es: "es", fr: "fr", de: "de-DE", it: "it", pt: "pt-PT", ca: "ca-ES", nl: "nl", pl: "pl-PL", ru: "ru-RU", ja: "ja-JP", zh: "zh-CN", uk: "uk-UA" };

export interface TextItem { where: string; lang: string; text: string; source?: string; speaker?: string }
export interface TextFinding { where: string; lang: string; severity: "error" | "warning"; rule: string; message: string; text: string; context?: string; suggestions?: string[] }

async function ltCheck(text: string, lang: string, disabled: string[], variant?: string): Promise<{ message: string; offset: number; length: number; replacements: { value: string }[]; rule: { id: string; issueType: string; category: { id: string } } }[]> {
  const body = new URLSearchParams({ text, language: variant || LT_LANG[lang] || lang, disabledRules: disabled.join(","), level: "default" });
  const r = await fetch(`${BASE}/check`, { method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  if (!r.ok) throw new Error(`LanguageTool ${r.status}: ${await r.text()}`);
  return ((await r.json()) as { matches: never[] }).matches;
}

/** Collect every player-facing string: dialogue lines, choices and character names; ui.json screens and HUD. */
export function collectTexts(root: string, ids?: string[]): TextItem[] {
  const out: TextItem[] = [];
  for (const id of ids || listDialogues(root)) {
    let d;
    try { d = loadDialogue(root, id); } catch { continue; }
    const src = d.languages[0];
    for (const n of d.nodes) {
      for (const [l, t] of Object.entries(n.text || {})) out.push({ where: `dialogue ${id}:${n.id}`, lang: l, text: t, source: l === src ? undefined : n.text[src], speaker: n.speaker });
      (n.choices || []).forEach((c, i) => {
        for (const [l, t] of Object.entries(c.text || {})) out.push({ where: `dialogue ${id}:${n.id} choice ${i + 1}`, lang: l, text: t, source: l === src ? undefined : c.text[src] });
      });
    }
  }
  const cfg = loadConfig(root);
  const ui = path.join(engineDir(root, cfg), "ui", "ui.json");
  if (fs.existsSync(ui)) {
    const u = JSON.parse(fs.readFileSync(ui, "utf8"));
    const langs: string[] = u.languages || cfg.languages;
    const add = (where: string, t: unknown) => {
      if (t && typeof t === "object") for (const l of langs) if ((t as Record<string, string>)[l]) out.push({ where, lang: l, text: (t as Record<string, string>)[l], source: l === langs[0] ? undefined : (t as Record<string, string>)[langs[0]] });
    };
    for (const [sn, sc] of Object.entries(u.screens || {}) as [string, Record<string, unknown>][]) {
      add(`ui ${sn}.title`, sc.title); add(`ui ${sn}.subtitle`, sc.subtitle);
      for (const b of (sc.buttons as Record<string, unknown>[]) || []) add(`ui ${sn}.button ${b.action}`, b.label);
    }
    (u.hud || []).forEach((h: Record<string, unknown>, i: number) => add(`ui hud ${i + 1}`, h.text));
  }
  return out;
}

/** Per-project choices that survive between checks: words that are deliberate (slang, regional terms, world vocabulary),
 *  LanguageTool rules that clash with a character's voice, and the variant of each language (en-GB, es-MX, pt-BR...). */
export interface TextAccept { words: string[]; rules: string[]; variants: Record<string, string> }
const acceptFile = (root: string) => path.join(root, ".gameforge", "text_accept.json");
export function loadAccept(root: string): TextAccept {
  try { const j = JSON.parse(fs.readFileSync(acceptFile(root), "utf8")); return { words: j.words || [], rules: j.rules || [], variants: j.variants || {} }; } catch { return { words: [], rules: [], variants: {} }; }
}
export function saveAccept(root: string, add: Partial<TextAccept>): TextAccept {
  const a = loadAccept(root);
  const uniq = (x: string[]) => [...new Set(x.map((s) => s.trim()).filter(Boolean))].sort();
  const next: TextAccept = { words: uniq([...a.words, ...(add.words || [])]), rules: uniq([...a.rules, ...(add.rules || []).map((r) => r.replace(/^lt:/, ""))]), variants: { ...a.variants, ...(add.variants || {}) } };
  fs.mkdirSync(path.dirname(acceptFile(root)), { recursive: true });
  fs.writeFileSync(acceptFile(root), JSON.stringify(next, null, 2) + "\n");
  return next;
}

export async function checkTexts(items: TextItem[], o: { grammar: boolean; max_chars: number; expansion: number; glossary?: Record<string, Record<string, string>>; ignore_words?: string[]; disabled_rules?: string[]; variants?: Record<string, string> }) {
  const findings: TextFinding[] = [];
  // length / expansion / punctuation consistency
  for (const it of items) {
    const t = it.text.trim();
    if (o.max_chars && t.length > o.max_chars) findings.push({ ...base(it), severity: "warning", rule: "too-long", message: `${t.length} characters (box fits about ${o.max_chars}); split the line or tighten it.` });
    if (it.source) {
      const ratio = t.length / Math.max(1, it.source.trim().length);
      if (ratio > o.expansion && t.length > 30) findings.push({ ...base(it), severity: "warning", rule: "expansion", message: `Translation is ${ratio.toFixed(2)}x the source length: check it still fits and is not padded.`, context: it.source });
      if (ratio < 0.45 && it.source.length > 30) findings.push({ ...base(it), severity: "warning", rule: "contraction", message: `Translation is ${ratio.toFixed(2)}x the source: something may be missing.`, context: it.source });
      const endS = /[?!.…]$/.exec(it.source.trim())?.[0], endT = /[?!.…]$/.exec(t)?.[0];
      if (endS === "?" && endT !== "?") findings.push({ ...base(it), severity: "warning", rule: "question-mismatch", message: "Source is a question, translation is not.", context: it.source });
      if (/\{[a-z_]+\}/i.test(it.source)) {
        const vs = (it.source.match(/\{[a-z_]+\}/gi) || []).sort().join(), vt = (t.match(/\{[a-z_]+\}/gi) || []).sort().join();
        if (vs !== vt) findings.push({ ...base(it), severity: "error", rule: "placeholder-mismatch", message: `Variables differ: source ${vs || "none"}, translation ${vt || "none"}.`, context: it.source });
      }
    }
    if (it.lang === "es") {
      if (/\?/.test(t) && !/¿/.test(t)) findings.push({ ...base(it), severity: "error", rule: "es-inverted-question", message: "Spanish questions need the opening ¿." });
      if (/!/.test(t) && !/¡/.test(t)) findings.push({ ...base(it), severity: "error", rule: "es-inverted-exclamation", message: "Spanish exclamations need the opening ¡." });
    }
    if (/ {2,}/.test(t)) findings.push({ ...base(it), severity: "warning", rule: "double-space", message: "Double space." });
    if (/\.\.\./.test(t)) findings.push({ ...base(it), severity: "warning", rule: "ellipsis", message: "Use the ellipsis character … (one glyph, wraps correctly)." });
  }
  // glossary: a term in the source must use the agreed translation
  for (const [term, tr] of Object.entries(o.glossary || {})) {
    const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    for (const it of items) {
      if (!it.source || !re.test(it.source)) continue;
      const want = tr[it.lang];
      if (want && !it.text.toLowerCase().includes(want.toLowerCase())) findings.push({ ...base(it), severity: "warning", rule: "glossary", message: `Glossary: "${term}" should be "${want}" in ${it.lang}.`, context: it.source });
    }
  }
  let grammarChecked = 0;
  if (o.grammar) {
    await ensureLanguageTool();
    // glossary terms and their translations are world vocabulary, never misspellings
    const gloss = Object.entries(o.glossary || {}).flatMap(([k, v]) => [k, ...Object.values(v)]).flatMap((w) => w.split(/\s+/));
    const ignore = new Set([...(o.ignore_words || []), ...gloss].map((w) => w.toLowerCase()));
    const disabled = ["WHITESPACE_RULE", "UPPERCASE_SENTENCE_START", "EN_QUOTES", "DASH_RULE", ...(o.disabled_rules || []).map((r) => r.replace(/^lt:/, ""))];
    // batch per language: one request per line keeps offsets simple and LT is fast locally
    for (const it of items) {
      const ms = await ltCheck(it.text, it.lang, disabled, o.variants?.[it.lang]);
      grammarChecked++;
      for (const m of ms) {
        const bad = it.text.substr(m.offset, m.length);
        if (m.rule.issueType === "misspelling" && (ignore.has(bad.toLowerCase()) || /^[A-ZÁÉÍÓÚÑ]/.test(bad))) continue; // names, invented and accepted words
        findings.push({ ...base(it), severity: m.rule.issueType === "misspelling" || m.rule.category.id === "GRAMMAR" ? "error" : "warning", rule: `lt:${m.rule.id}`, message: `${m.message} ("${bad}")`, suggestions: m.replacements.slice(0, 3).map((r) => r.value) });
      }
    }
  }
  const errors = findings.filter((f) => f.severity === "error").length;
  return { checked: items.length, grammarChecked, errors, warnings: findings.length - errors, findings };
}

function base(it: TextItem) {
  return { where: it.where, lang: it.lang, text: it.text };
}
