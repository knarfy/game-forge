import fs from "node:fs";
import path from "node:path";
import { assetDir, slug } from "./project.js";

export type LText = Record<string, string>;

export interface DChoice {
  text: LText;
  next: string;
  condition?: string;
  event?: string;
  set?: string;
}

export interface DNode {
  id: string;
  speaker: string;
  text: LText;
  emotion?: string;
  next?: string;
  choices?: DChoice[];
  event?: string;
  end?: boolean;
  set?: string;
  voice?: Record<string, string>; // lang -> path relative to assets dir
}

export interface Dialogue {
  id: string;
  title?: string;
  languages: string[];
  characters: Record<string, { name: LText; description?: string }>;
  start: string;
  nodes: DNode[];
}

export function dialoguePath(root: string, id: string): string {
  return path.join(assetDir(root, "dialogue"), `${slug(id)}.json`);
}

export function loadDialogue(root: string, id: string): Dialogue {
  const p = dialoguePath(root, id);
  if (!fs.existsSync(p)) throw new Error(`Dialogue "${id}" not found (${p})`);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

export function listDialogues(root: string): string[] {
  const d = assetDir(root, "dialogue");
  return fs.readdirSync(d).filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, ""));
}

export function validateDialogue(d: Dialogue): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const ids = new Set<string>();
  for (const n of d.nodes) {
    if (ids.has(n.id)) errors.push(`Duplicate node id "${n.id}"`);
    ids.add(n.id);
  }
  if (!ids.has(d.start)) errors.push(`start node "${d.start}" does not exist`);
  const checkText = (t: LText, where: string) => {
    for (const l of d.languages) if (!t?.[l]?.trim()) errors.push(`${where}: missing "${l}" text`);
  };
  for (const n of d.nodes) {
    checkText(n.text, `node ${n.id}`);
    if (!d.characters[n.speaker]) warnings.push(`node ${n.id}: speaker "${n.speaker}" not declared in characters`);
    if (n.next && !ids.has(n.next)) errors.push(`node ${n.id}: next "${n.next}" does not exist`);
    if (n.next && n.choices?.length) warnings.push(`node ${n.id}: has both next and choices (choices win)`);
    n.choices?.forEach((c, i) => {
      checkText(c.text, `node ${n.id} choice ${i}`);
      if (!ids.has(c.next)) errors.push(`node ${n.id} choice ${i}: next "${c.next}" does not exist`);
    });
    if (!n.next && !n.choices?.length && !n.end) warnings.push(`node ${n.id}: no next/choices — treated as end`);
  }
  // conditions / set statements (same mini-language in the Godot and Unity runtimes)
  for (const n of d.nodes) {
    const sErr = checkSet(n.set); if (sErr) errors.push(`node ${n.id} set: ${sErr}`);
    n.choices?.forEach((c, i) => {
      const cErr = checkExpr(c.condition); if (cErr) errors.push(`node ${n.id} choice ${i} condition: ${cErr}`);
      const e2 = checkSet(c.set); if (e2) errors.push(`node ${n.id} choice ${i} set: ${e2}`);
    });
    if (n.choices?.length && n.choices.every((c) => c.condition)) warnings.push(`node ${n.id}: every choice has a condition — the player can get stuck if none passes; add one unconditional choice`);
  }
  for (const [cid, c] of Object.entries(d.characters)) checkText(c.name, `character ${cid} name`);
  // reachability
  const seen = new Set<string>();
  const stack = [d.start];
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id) || !byId.has(id)) continue;
    seen.add(id);
    const n = byId.get(id)!;
    if (n.next) stack.push(n.next);
    n.choices?.forEach((c) => stack.push(c.next));
  }
  for (const n of d.nodes) if (!seen.has(n.id)) warnings.push(`node ${n.id} is unreachable from start`);
  return { errors, warnings };
}

/** Flat localization table: key, speaker, then one column per language. */
export function toCsv(d: Dialogue): string {
  const esc = (s: string) => `"${(s ?? "").replace(/"/g, '""')}"`;
  const rows = [["key", "speaker", ...d.languages].join(",")];
  for (const n of d.nodes) {
    rows.push([esc(`${d.id}.${n.id}`), esc(n.speaker), ...d.languages.map((l) => esc(n.text[l]))].join(","));
    n.choices?.forEach((c, i) => rows.push([esc(`${d.id}.${n.id}.c${i}`), esc("player"), ...d.languages.map((l) => esc(c.text[l]))].join(",")));
  }
  return rows.join("\n") + "\n";
}

/** Readable script for review, per language. */
export function toScript(d: Dialogue, lang: string): string {
  const name = (s: string) => d.characters[s]?.name?.[lang] || s;
  const out: string[] = [`# ${d.title || d.id} [${lang}]`, ""];
  for (const n of d.nodes) {
    out.push(`[${n.id}]${n.emotion ? ` (${n.emotion})` : ""} ${name(n.speaker)}: ${n.text[lang]}`);
    if (n.set) out.push(`   <set: ${n.set}>`);
    n.choices?.forEach((c, i) => out.push(`   ${i + 1}) ${c.text[lang]}  -> ${c.next}${c.condition ? ` [if ${c.condition}]` : ""}${c.set ? ` <set: ${c.set}>` : ""}${c.event ? ` {${c.event}}` : ""}`));
    if (n.next) out.push(`   -> ${n.next}`);
    if (n.event) out.push(`   {event: ${n.event}}`);
    if (n.end) out.push(`   (end)`);
  }
  return out.join("\n");
}

/** Validate a condition expression: identifiers, numbers, strings, comparisons, and/or/not, + - * / %, parentheses. */
export function checkExpr(e?: string): string | undefined {
  if (!e || !e.trim()) return undefined;
  const tok = /\s*(>=|<=|==|!=|&&|\|\||[()+\-*\/%<>!]|"[^"]*"|'[^']*'|\d+(?:\.\d+)?|[A-Za-z_]\w*)/y;
  const toks: string[] = [];
  let i = 0;
  while (i < e.length) {
    if (/^\s*$/.test(e.slice(i))) break;
    tok.lastIndex = i;
    const m = tok.exec(e);
    if (!m) return `unexpected "${e.slice(i).trim()}" in "${e}"`;
    toks.push(m[1]); i = tok.lastIndex;
  }
  if (toks.includes("=")) return `use == for comparison in "${e}"`;
  let p = 0;
  const peek = () => toks[p];
  const isVal = (t?: string) => !!t && (/^[A-Za-z_\d"']/.test(t)) && !["and", "or", "not"].includes(t);
  // recursive descent mirroring the runtime grammar
  const or = (): boolean => { if (!and()) return false; while (peek() === "or" || peek() === "||") { p++; if (!and()) return false; } return true; };
  const and = (): boolean => { if (!not()) return false; while (peek() === "and" || peek() === "&&") { p++; if (!not()) return false; } return true; };
  const not = (): boolean => { if (peek() === "not" || peek() === "!") { p++; return not(); } return cmp(); };
  const cmp = (): boolean => { if (!add()) return false; if (["==", "!=", ">=", "<=", ">", "<"].includes(peek())) { p++; return add(); } return true; };
  const add = (): boolean => { if (!mul()) return false; while (peek() === "+" || peek() === "-") { p++; if (!mul()) return false; } return true; };
  const mul = (): boolean => { if (!un()) return false; while (["*", "/", "%"].includes(peek())) { p++; if (!un()) return false; } return true; };
  const un = (): boolean => { if (peek() === "-") { p++; return un(); } return prim(); };
  const prim = (): boolean => {
    if (peek() === "(") { p++; if (!or()) return false; if (peek() !== ")") return false; p++; return true; }
    if (isVal(peek())) { p++; return true; }
    return false;
  };
  if (!or() || p !== toks.length) return `invalid expression "${e}"`;
  return undefined;
}

export function checkSet(s?: string): string | undefined {
  if (!s || !s.trim()) return undefined;
  for (const raw of s.split(";")) {
    const st = raw.trim();
    if (!st) continue;
    const m = /^([A-Za-z_]\w*)\s*([+\-*\/]?=)\s*(.+)$/.exec(st);
    if (!m) return `bad statement "${st}" (expected name = value, name += n, name -= n)`;
    const err = checkExpr(m[3]);
    if (err) return err;
  }
  return undefined;
}
