// Unity runtime checks that need no Unity install: one MonoBehaviour per file (a built
// player cannot load a MonoBehaviour from a file named differently), balanced braces in
// every generated C# file, and the scene-spec conversion the editor builder reads.
import { build } from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gf-unity-"));
const out = path.join(tmp, "unity.mjs");
await build({
  stdin: {
    contents: `export * from "./src/core/templates_unity_studio.ts"; export * from "./src/core/templates_unity.ts"; export { unityStudioSpec, unitySteps, unityLightingWarnings, toUnityPos } from "./src/core/unity_studio.ts";`,
    resolveDir: process.cwd(), loader: "ts",
  },
  bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "error",
  banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
});
const m = await import(pathToFileURL(out).href);

let failed = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); if (!ok) failed++; };

// one pass, so "//" inside a string is not taken for a comment
const strip = (s) => s.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|@"(?:[^"]|"")*"|\$?"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])'/g, (t) => (t[0] === "/" ? "" : '""'));
const balanced = (s) => { let d = 0; for (const c of strip(s)) { if (c === "{") d++; else if (c === "}" && --d < 0) return false; } return d === 0; };
const behaviours = (s) => [...strip(s).matchAll(/class\s+(\w+)\s*:\s*MonoBehaviour\b/g)].map((x) => x[1]);

const sources = { GFDialogueData: m.UNITY_DATA, GFDialogue: m.UNITY_RUNNER, GFDialogueBox: m.UNITY_BOX, GFExpr: m.UNITY_EXPR, GFGameplay: m.UNITY_GAMEPLAY, GFStudio: m.UNITY_STUDIO, GFUi: m.UNITY_UI, GFPlaytest: m.UNITY_PLAYTEST };
for (const [file, code] of Object.entries(sources)) {
  if (typeof code !== "string") { check(`${file} template exists`, false); continue; }
  const { rest, files } = m.splitMonoBehaviours(code, file);
  const all = { [file]: rest, ...files };
  const wrong = Object.entries(all).flatMap(([f, c]) => behaviours(c).filter((b) => b !== f).map((b) => `${b} in ${f}.cs`));
  check(`${file}: every MonoBehaviour in its own file`, wrong.length === 0, wrong.join(", "));
  const unbalanced = Object.entries(all).filter(([, c]) => !balanced(c)).map(([f]) => f);
  check(`${file}: split files have balanced braces`, unbalanced.length === 0, unbalanced.join(", "));
  const lost = behaviours(code).filter((b) => !Object.values(all).some((c) => behaviours(c).includes(b)));
  check(`${file}: no class lost in the split`, lost.length === 0, lost.join(", "));
  for (const [f, c] of Object.entries(files)) if (!/namespace\s+GameForge/.test(c)) check(`${f}.cs keeps the GameForge namespace`, false);
}
for (const [n, c] of Object.entries({ UNITY_STUDIO_EDITOR: m.UNITY_STUDIO_EDITOR, UNITY_BUILD: m.UNITY_BUILD, UNITY_POST_SHADER: m.UNITY_POST_SHADER, UNITY_SKY_SHADER: m.UNITY_SKY_SHADER }))
  check(`${n} balanced braces`, typeof c === "string" && balanced(c));

const spec = m.unityStudioSpec({
  environment: { sun_yaw: 20 },
  lighting: { preset: "night", sun: { pitch: -30 }, glow: true, fog: { density: 0.02 }, ssao: true },
  vfx: [{ name: "Fire", preset: "fire", position: [1, 0, 2] }],
  cutscenes: [{ id: "intro", trigger: "start", shots: [{ from: { position: [0, 2, 5], look_at: [0, 1, 0] }, duration: 2, caption: { en: "Hi", es: "Hola" } }] }],
  ambience: [{ sound: "rain", position: [0, 0, -4] }],
});
check("lighting converted", spec.lighting.set === true && spec.lighting.sun_pitch === -30 && spec.lighting.sun_yaw === 20 && spec.lighting.glow_intensity > 0 && spec.lighting.fog === true);
check("positions mirror Z", JSON.stringify(spec.vfx[0].position) === "[1,0,-2]" && JSON.stringify(spec.ambience[0].position) === "[0,0,4]");
check("cutscene shots and captions", spec.cutscenes[0].shots[0].caption.length === 2 && JSON.stringify(spec.cutscenes[0].shots[0].from_pos) === "[0,2,-5]");
check("unsupported lighting warned", m.unityLightingWarnings({ ssao: true }).some((w) => /ssao/.test(w)));
const st = m.unitySteps([{ wait: 10 }, { walk_to: "Fountain" }, { call: "foo" }, { screenshot: "a" }]);
check("playtest steps converted, call skipped with a note", st.steps.length === 3 && st.notes.length === 1);

fs.rmSync(tmp, { recursive: true, force: true });
if (failed) { console.log(`${failed} FAILED`); process.exit(1); }
console.log("ALL PASSED");
