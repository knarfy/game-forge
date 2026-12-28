// Unity 6 runtime installed into game projects (Assets/GameForge/Scripts, Assets/GameForge/Editor).

export const UNITY_DATA = `// Game Forge dialogue data (generated). Loaded from Resources/GameForge/Dialogue/<id>.json
using System;

namespace GameForge
{
    [Serializable] public class GFText { public string lang; public string text; }
    [Serializable] public class GFVoice { public string lang; public string path; }
    [Serializable] public class GFChoice { public GFText[] text; public string next; public string condition; public string @event; public string set; }
    [Serializable] public class GFNode
    {
        public string id; public string speaker; public string emotion;
        public GFText[] text; public string next; public GFChoice[] choices;
        public string @event; public bool end; public GFVoice[] voice; public string set;
    }
    [Serializable] public class GFCharacter { public string id; public GFText[] name; }
    [Serializable] public class GFDialogueData
    {
        public string id; public string[] languages; public string start;
        public GFCharacter[] characters; public GFNode[] nodes;
    }
}
`;

export const UNITY_EXPR = `// Game Forge expression evaluator (generated). Conditions like "gold >= 10 and not has_key",
// assignments like "gold -= 10; has_rope = true". Unknown variables are 0 / false.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text.RegularExpressions;

namespace GameForge
{
    /// <summary>Shared game variables used by dialogue conditions and "set" (persist it in your save game).</summary>
    public static class GFState
    {
        public static readonly Dictionary<string, object> Vars = new Dictionary<string, object>();
        public static double Num(string k) => Vars.TryGetValue(k, out var v) ? GFExpr.ToNum(v) : 0;
        public static bool Flag(string k) => Vars.TryGetValue(k, out var v) && GFExpr.Truthy(v);
    }

    public class GFExpr
    {
        readonly string s; int p; readonly Dictionary<string, object> vars;
        GFExpr(string src, Dictionary<string, object> v) { s = src ?? ""; vars = v; }

        public static object Eval(string expr, Dictionary<string, object> vars = null)
        {
            var e = new GFExpr(expr, vars ?? GFState.Vars);
            var r = e.Or();
            e.Ws();
            if (e.p < e.s.Length) throw new FormatException("Unexpected '" + e.s.Substring(e.p) + "' in: " + expr);
            return r;
        }

        public static bool Check(string cond, Dictionary<string, object> vars = null)
        {
            if (string.IsNullOrWhiteSpace(cond)) return true;
            try { return Truthy(Eval(cond, vars)); }
            catch (Exception ex) { UnityEngine.Debug.LogWarning("GFExpr: " + ex.Message); return false; }
        }

        static readonly Regex Assign = new Regex(@"^([A-Za-z_][A-Za-z0-9_]*)\\s*([+\\-*/]?=)\\s*(.+)$");
        public static void Apply(string stmts, Dictionary<string, object> vars = null)
        {
            if (string.IsNullOrWhiteSpace(stmts)) return;
            vars = vars ?? GFState.Vars;
            foreach (var raw in stmts.Split(';'))
            {
                var st = raw.Trim();
                if (st.Length == 0) continue;
                var m = Assign.Match(st);
                if (!m.Success) { UnityEngine.Debug.LogWarning("GFExpr: bad statement '" + st + "'"); continue; }
                var key = m.Groups[1].Value;
                object val;
                try { val = Eval(m.Groups[3].Value, vars); } catch (Exception ex) { UnityEngine.Debug.LogWarning("GFExpr: " + ex.Message); continue; }
                vars.TryGetValue(key, out var cur);
                switch (m.Groups[2].Value)
                {
                    case "=": vars[key] = val; break;
                    case "+=": vars[key] = cur is string || val is string ? (object)(Str(cur) + Str(val)) : ToNum(cur) + ToNum(val); break;
                    case "-=": vars[key] = ToNum(cur) - ToNum(val); break;
                    case "*=": vars[key] = ToNum(cur) * ToNum(val); break;
                    case "/=": vars[key] = ToNum(cur) / ToNum(val); break;
                }
            }
        }

        public static bool Truthy(object v) => v is bool b ? b : v is string str ? str.Length > 0 : v != null && ToNum(v) != 0;
        public static double ToNum(object v)
        {
            switch (v)
            {
                case null: return 0;
                case bool b: return b ? 1 : 0;
                case double d: return d;
                case float f: return f;
                case int i: return i;
                case long l: return l;
                case string str: return double.TryParse(str, NumberStyles.Float, CultureInfo.InvariantCulture, out var r) ? r : 0;
                default: return Convert.ToDouble(v, CultureInfo.InvariantCulture);
            }
        }
        static string Str(object v) => v == null ? "" : v is double d ? d.ToString(CultureInfo.InvariantCulture) : v.ToString();

        void Ws() { while (p < s.Length && char.IsWhiteSpace(s[p])) p++; }
        bool Peek(string t)
        {
            Ws();
            if (string.CompareOrdinal(s, p, t, 0, t.Length) != 0) return false;
            if (char.IsLetter(t[0]) && p + t.Length < s.Length && (char.IsLetterOrDigit(s[p + t.Length]) || s[p + t.Length] == '_')) return false;
            return true;
        }
        bool Eat(string t) { if (!Peek(t)) return false; p += t.Length; return true; }

        object Or() { var l = And(); while (Eat("or") || Eat("||")) { var r = And(); l = Truthy(l) || Truthy(r); } return l; }
        object And() { var l = Not(); while (Eat("and") || Eat("&&")) { var r = Not(); l = Truthy(l) && Truthy(r); } return l; }
        object Not()
        {
            if (Eat("not")) return !Truthy(Not());
            if (Peek("!") && !Peek("!=")) { p++; return !Truthy(Not()); }
            return Cmp();
        }
        object Cmp()
        {
            var l = Add();
            foreach (var op in new[] { "==", "!=", ">=", "<=", ">", "<" })
            {
                if (!Eat(op)) continue;
                var r = Add();
                if (op == "==") return Eq(l, r);
                if (op == "!=") return !Eq(l, r);
                double a = ToNum(l), b = ToNum(r);
                return op == ">=" ? a >= b : op == "<=" ? a <= b : op == ">" ? a > b : a < b;
            }
            return l;
        }
        static bool Eq(object a, object b) => a is string || b is string ? Str(a) == Str(b) : a is bool || b is bool ? Truthy(a) == Truthy(b) : ToNum(a) == ToNum(b);
        object Add()
        {
            var l = Mul();
            while (true)
            {
                if (Eat("+")) { var r = Mul(); l = l is string || r is string ? (object)(Str(l) + Str(r)) : ToNum(l) + ToNum(r); }
                else if (Eat("-")) l = ToNum(l) - ToNum(Mul());
                else return l;
            }
        }
        object Mul()
        {
            var l = Unary();
            while (true)
            {
                if (Eat("*")) l = ToNum(l) * ToNum(Unary());
                else if (Eat("/")) l = ToNum(l) / ToNum(Unary());
                else if (Eat("%")) l = ToNum(l) % ToNum(Unary());
                else return l;
            }
        }
        object Unary() => Eat("-") ? -ToNum(Unary()) : Primary();
        object Primary()
        {
            Ws();
            if (p >= s.Length) throw new FormatException("Unexpected end of: " + s);
            char c = s[p];
            if (Eat("(")) { var v = Or(); if (!Eat(")")) throw new FormatException("Missing ) in: " + s); return v; }
            if (c == '"' || c == '\\'')
            {
                int end = s.IndexOf(c, p + 1);
                if (end < 0) throw new FormatException("Unclosed string in: " + s);
                var str = s.Substring(p + 1, end - p - 1); p = end + 1; return str;
            }
            if (char.IsDigit(c) || c == '.')
            {
                int st = p; while (p < s.Length && (char.IsDigit(s[p]) || s[p] == '.')) p++;
                return double.Parse(s.Substring(st, p - st), CultureInfo.InvariantCulture);
            }
            if (char.IsLetter(c) || c == '_')
            {
                int st = p; while (p < s.Length && (char.IsLetterOrDigit(s[p]) || s[p] == '_')) p++;
                var id = s.Substring(st, p - st);
                if (id == "true") return true;
                if (id == "false") return false;
                return vars.TryGetValue(id, out var v) ? v : 0.0;
            }
            throw new FormatException("Unexpected '" + c + "' in: " + s);
        }
    }
}
`;

export const UNITY_RUNNER = `// Game Forge dialogue runner (generated).
// var d = GFDialogue.Load("shopkeeper_intro"); d.Language = "es"; GFState.Vars["gold"] = 25.0;
// d.Start(); Debug.Log(d.SpeakerName() + ": " + d.Text());
// foreach (var c in d.Choices()) Debug.Log(c.index + " " + c.text);   // only choices whose condition passes
// d.Choose(c.index) / d.Advance();
using System;
using System.Collections.Generic;
using UnityEngine;

namespace GameForge
{
    public struct GFChoiceOption { public int index; public string text; }

    public class GFDialogue
    {
        public GFDialogueData Data { get; private set; }
        public GFNode Current { get; private set; }
        public string Language = "";
        public Dictionary<string, object> Variables = GFState.Vars;
        public event Action<GFNode> LineStarted;
        public event Action<string> EventTriggered;
        public event Action Finished;
        readonly Dictionary<string, GFNode> _nodes = new Dictionary<string, GFNode>();

        public static GFDialogue Load(string id)
        {
            var asset = Resources.Load<TextAsset>("GameForge/Dialogue/" + id);
            if (asset == null) { Debug.LogError("GFDialogue: missing Resources/GameForge/Dialogue/" + id + ".json"); return null; }
            var d = new GFDialogue { Data = JsonUtility.FromJson<GFDialogueData>(asset.text) };
            foreach (var n in d.Data.nodes) d._nodes[n.id] = n;
            return d;
        }

        public string Lang()
        {
            var langs = Data.languages;
            if (!string.IsNullOrEmpty(Language) && Array.IndexOf(langs, Language) >= 0) return Language;
            var sys = Application.systemLanguage == SystemLanguage.Spanish ? "es" : Application.systemLanguage == SystemLanguage.English ? "en" : "";
            return Array.IndexOf(langs, sys) >= 0 ? sys : langs[0];
        }

        string Pick(GFText[] t)
        {
            if (t == null || t.Length == 0) return "";
            var l = Lang();
            foreach (var x in t) if (x.lang == l) return x.text;
            return t[0].text;
        }

        public GFNode Start(string nodeId = null) => Goto(string.IsNullOrEmpty(nodeId) ? Data.start : nodeId);

        public GFNode Goto(string nodeId)
        {
            if (string.IsNullOrEmpty(nodeId) || !_nodes.TryGetValue(nodeId, out var n)) { Current = null; Finished?.Invoke(); return null; }
            Current = n;
            GFExpr.Apply(n.set, Variables);
            if (!string.IsNullOrEmpty(n.@event)) EventTriggered?.Invoke(n.@event);
            LineStarted?.Invoke(n);
            return n;
        }

        public string Text(GFNode n = null) => Pick((n ?? Current)?.text);
        public string Speaker(GFNode n = null) => (n ?? Current)?.speaker ?? "";
        public string SpeakerName(GFNode n = null)
        {
            var s = Speaker(n);
            foreach (var c in Data.characters) if (c.id == s) return Pick(c.name);
            return s;
        }
        public bool HasChoices => Current != null && Current.choices != null && Current.choices.Length > 0;
        /// <summary>Choices whose condition passes; pass .index to Choose().</summary>
        public List<GFChoiceOption> Choices()
        {
            var list = new List<GFChoiceOption>();
            if (!HasChoices) return list;
            for (int i = 0; i < Current.choices.Length; i++)
                if (GFExpr.Check(Current.choices[i].condition, Variables)) list.Add(new GFChoiceOption { index = i, text = Pick(Current.choices[i].text) });
            return list;
        }
        public GFNode Choose(int i)
        {
            if (!HasChoices || i < 0 || i >= Current.choices.Length) { Debug.LogWarning("GFDialogue: no choice " + i); return Current; }
            var c = Current.choices[i];
            if (!GFExpr.Check(c.condition, Variables)) { Debug.LogWarning("GFDialogue: choice " + i + " not available (" + c.condition + ")"); return Current; }
            GFExpr.Apply(c.set, Variables);
            if (!string.IsNullOrEmpty(c.@event)) EventTriggered?.Invoke(c.@event);
            return Goto(c.next);
        }
        public GFNode Advance()
        {
            if (Current == null || Current.end || string.IsNullOrEmpty(Current.next)) { Current = null; Finished?.Invoke(); return null; }
            return Goto(Current.next);
        }
        public AudioClip Voice(GFNode n = null)
        {
            var node = n ?? Current;
            if (node?.voice == null) return null;
            foreach (var v in node.voice) if (v.lang == Lang()) return Resources.Load<AudioClip>(v.path);
            return null;
        }
        public bool IsFinished => Current == null;
    }
}
`;

export const UNITY_BOX = `// Game Forge dialogue box (generated). Add to any GameObject and call Play("dialogue_id").
// Zero-setup IMGUI box: voice playback, typewriter, choices (click or 1-9), E/Space/Enter/click to continue.
using UnityEngine;
using UnityEngine.Events;

namespace GameForge
{
    [RequireComponent(typeof(AudioSource))]
    public class GFDialogueBox : MonoBehaviour
    {
        public static GFDialogueBox Instance { get; private set; }
        public string language = "";
        public string playOnStart = "";
        public float charsPerSecond = 45f;
        public UnityEvent<string> onDialogueEvent;
        public UnityEvent onFinished;
        public event System.Action Finished;
        public GFDialogue Dialogue => _d;
        GFDialogue _d;
        AudioSource _audio;
        float _shown;
        GUIStyle _name, _body, _btn;

        void Awake() { Instance = this; _audio = GetComponent<AudioSource>(); }
        void Start() { if (!string.IsNullOrEmpty(playOnStart)) Play(playOnStart); }
        public bool IsActive => _d != null && !_d.IsFinished;

        public void Play(string id)
        {
            _d = GFDialogue.Load(id);
            if (_d == null) return;
            _d.Language = language;
            _d.EventTriggered += e => onDialogueEvent?.Invoke(e);
            _d.Finished += () => { _audio.Stop(); onFinished?.Invoke(); Finished?.Invoke(); };
            _d.LineStarted += n => { _shown = 0; var c = _d.Voice(n); _audio.Stop(); if (c) _audio.PlayOneShot(c); };
            _d.Start();
        }

        bool Typing => _d != null && _shown < _d.Text().Length;

        public void Advance()
        {
            if (!IsActive) return;
            if (Typing) { _shown = 9999; return; }
            if (!_d.HasChoices) _d.Advance();
        }

        /// <summary>Pick the n-th visible choice (1-based).</summary>
        public void PickChoice(int n)
        {
            if (!IsActive) return;
            var list = _d.Choices();
            if (n >= 1 && n <= list.Count) _d.Choose(list[n - 1].index);
        }

        void Update() { if (IsActive) _shown += Time.unscaledDeltaTime * charsPerSecond; }

        void OnGUI()
        {
            if (!IsActive) return;
            if (_name == null)
            {
                _name = new GUIStyle(GUI.skin.label) { fontSize = 24, fontStyle = FontStyle.Bold };
                _name.normal.textColor = new Color(1f, 0.85f, 0.45f);
                _body = new GUIStyle(GUI.skin.label) { fontSize = 21, wordWrap = true };
                _btn = new GUIStyle(GUI.skin.button) { fontSize = 19, alignment = TextAnchor.MiddleLeft };
            }
            float w = Screen.width * 0.9f, h = Screen.height * 0.3f;
            var r = new Rect(Screen.width * 0.05f, Screen.height - h - 20, w, h);
            var old = GUI.color; GUI.color = new Color(0.06f, 0.07f, 0.1f, 0.9f);
            GUI.DrawTexture(r, Texture2D.whiteTexture); GUI.color = old;
            GUI.Label(new Rect(r.x + 18, r.y + 10, w - 36, 32), _d.SpeakerName(), _name);
            var text = _d.Text();
            GUI.Label(new Rect(r.x + 18, r.y + 46, w - 36, h * 0.42f), text.Substring(0, Mathf.Min(text.Length, (int)_shown)), _body);
            var e = Event.current;
            if (_d.HasChoices && !Typing)
            {
                var ch = _d.Choices();
                for (int i = 0; i < ch.Count; i++)
                    if (GUI.Button(new Rect(r.x + 18, r.y + h * 0.5f + i * 32, w - 36, 28), (i + 1) + ". " + ch[i].text, _btn)) { _d.Choose(ch[i].index); return; }
                if (e.type == EventType.KeyDown && e.keyCode >= KeyCode.Alpha1 && e.keyCode <= KeyCode.Alpha9) { PickChoice(e.keyCode - KeyCode.Alpha0); e.Use(); }
            }
            else if (e.type == EventType.MouseDown || (e.type == EventType.KeyDown && (e.keyCode == KeyCode.Space || e.keyCode == KeyCode.Return || e.keyCode == KeyCode.E)))
            {
                Advance();
                e.Use();
            }
        }
    }
}
`;

export const UNITY_GAMEPLAY = `// Game Forge gameplay components (generated): GFInput (works with the old and new Input System),
// GFPlayer (CharacterController + third-person / top-down / first-person camera), GFNpc ("[E] Talk"), GFHud.
using System;
using UnityEngine;
#if !ENABLE_LEGACY_INPUT_MANAGER && ENABLE_INPUT_SYSTEM
using UnityEngine.InputSystem;
#endif

namespace GameForge
{
    public static class GFInput
    {
        // keys pressed by the playtest driver (GFPlaytest) or any script; read together with the real keyboard
        public static readonly System.Collections.Generic.HashSet<KeyCode> VirtualHeld = new System.Collections.Generic.HashSet<KeyCode>();
        public static readonly System.Collections.Generic.HashSet<KeyCode> VirtualDown = new System.Collections.Generic.HashSet<KeyCode>();
        public static bool Held(KeyCode k) => VirtualHeld.Contains(k) || RealHeld(k);
        public static bool Down(KeyCode k) => VirtualDown.Contains(k) || RealDown(k);
        /// <summary>Frozen while a cutscene or a menu owns the screen.</summary>
        public static bool Blocked;
#if ENABLE_LEGACY_INPUT_MANAGER
        static bool RealHeld(KeyCode k) => Input.GetKey(k);
        static bool RealDown(KeyCode k) => Input.GetKeyDown(k);
        public static Vector2 MouseDelta => new Vector2(Input.GetAxisRaw("Mouse X"), Input.GetAxisRaw("Mouse Y")) * 8f;
        public static bool RightMouse => Input.GetMouseButton(1);
#elif ENABLE_INPUT_SYSTEM
        static Key Map(KeyCode k)
        {
            if (k == KeyCode.Return) return Key.Enter;
            if (k >= KeyCode.Alpha0 && k <= KeyCode.Alpha9) return Key.Digit0 + (k - KeyCode.Alpha0);
            return Enum.TryParse<Key>(k.ToString(), out var key) ? key : Key.None;
        }
        static bool RealHeld(KeyCode k) { var kb = Keyboard.current; var m = Map(k); return kb != null && m != Key.None && kb[m].isPressed; }
        static bool RealDown(KeyCode k) { var kb = Keyboard.current; var m = Map(k); return kb != null && m != Key.None && kb[m].wasPressedThisFrame; }
        public static Vector2 MouseDelta => Mouse.current != null ? Mouse.current.delta.ReadValue() : Vector2.zero;
        public static bool RightMouse => Mouse.current != null && Mouse.current.rightButton.isPressed;
#else
        static bool RealHeld(KeyCode k) => false;
        static bool RealDown(KeyCode k) => false;
        public static Vector2 MouseDelta => Vector2.zero;
        public static bool RightMouse => false;
#endif
        public static Vector2 Move()
        {
            float x = (Held(KeyCode.D) || Held(KeyCode.RightArrow) ? 1 : 0) - (Held(KeyCode.A) || Held(KeyCode.LeftArrow) ? 1 : 0);
            float y = (Held(KeyCode.W) || Held(KeyCode.UpArrow) ? 1 : 0) - (Held(KeyCode.S) || Held(KeyCode.DownArrow) ? 1 : 0);
            return Vector2.ClampMagnitude(new Vector2(x, y), 1f);
        }
    }

    static class GFAnimUtil
    {
        public static void Play(Animation a, string name, float fade = 0.2f)
        {
            if (a == null) return;
            foreach (AnimationState st in a)
                if (st.name.Equals(name, StringComparison.OrdinalIgnoreCase) || st.name.EndsWith("|" + name, StringComparison.OrdinalIgnoreCase))
                {
                    if (!a.IsPlaying(st.name)) a.CrossFade(st.name, fade);
                    return;
                }
        }
    }

    [RequireComponent(typeof(CharacterController))]
    public class GFPlayer : MonoBehaviour
    {
        public enum CameraMode { ThirdPerson, TopDown, FirstPerson }
        public CameraMode cameraMode = CameraMode.ThirdPerson;
        public float speed = 4.5f, sprintMultiplier = 1.7f, jumpSpeed = 4.5f, gravity = 9.8f;
        public float cameraDistance = 6f, cameraPitch = 22f, mouseSensitivity = 0.15f;
        public Transform model;
        [NonSerialized] public Vector3? autoTarget;
        CharacterController _cc; Camera _cam; Animation _anim;
        float _yaw, _pitch, _vy;

        void Start()
        {
            _cc = GetComponent<CharacterController>();
            _cam = Camera.main;
            if (_cam == null) { var go = new GameObject("Main Camera"); go.tag = "MainCamera"; _cam = go.AddComponent<Camera>(); go.AddComponent<AudioListener>(); }
            if (model == null && transform.childCount > 0) model = transform.GetChild(0);
            if (model) _anim = model.GetComponentInChildren<Animation>();
            _yaw = transform.eulerAngles.y; _pitch = cameraPitch;
            transform.rotation = Quaternion.identity;
            if (model) model.rotation = Quaternion.Euler(0, _yaw, 0);
            if (cameraMode == CameraMode.FirstPerson && model) model.gameObject.SetActive(false);
            UpdateCamera(1f);
        }

        static bool DialogueActive => GFDialogueBox.Instance != null && GFDialogueBox.Instance.IsActive;

        void Update()
        {
            bool busy = DialogueActive || GFInput.Blocked;
            if (GFInput.Blocked) return; // a cutscene or menu drives the camera
            if (GFInput.RightMouse) { var d = GFInput.MouseDelta * mouseSensitivity; _yaw += d.x; _pitch = Mathf.Clamp(_pitch - d.y, -20f, 75f); }
            if (GFInput.Held(KeyCode.Q)) _yaw -= 120f * Time.deltaTime;
            if (GFInput.Held(KeyCode.R)) _yaw += 120f * Time.deltaTime;
            var input = busy ? Vector2.zero : GFInput.Move();
            var dir = Quaternion.Euler(0, _yaw, 0) * new Vector3(input.x, 0, input.y);
            if (autoTarget.HasValue && !busy)
            {
                var to = autoTarget.Value - transform.position; to.y = 0;
                if (to.magnitude < 0.6f) { autoTarget = null; dir = Vector3.zero; } else dir = to.normalized;
            }
            if (_cc.isGrounded) { _vy = -1f; if (!busy && GFInput.Down(KeyCode.Space)) _vy = jumpSpeed; }
            else _vy -= gravity * Time.deltaTime;
            float spd = speed * (GFInput.Held(KeyCode.LeftShift) ? sprintMultiplier : 1f);
            _cc.Move((dir * spd + Vector3.up * _vy) * Time.deltaTime);
            if (model && dir.sqrMagnitude > 0.0025f)
                model.rotation = Quaternion.Slerp(model.rotation, Quaternion.LookRotation(dir), Mathf.Clamp01(12f * Time.deltaTime));
            GFAnimUtil.Play(_anim, dir.sqrMagnitude > 0.0025f ? "walk" : "idle");
            UpdateCamera(Time.deltaTime);
        }

        /// <summary>Turn the player and the camera towards a point (used by cutscenes and the playtest driver).</summary>
        public void Face(Vector3 p)
        {
            var to = p - transform.position; to.y = 0;
            if (to.sqrMagnitude < 1e-4f) return;
            _yaw = Quaternion.LookRotation(to).eulerAngles.y;
            if (model) model.rotation = Quaternion.Euler(0, _yaw, 0);
            UpdateCamera(1f);
        }

        void UpdateCamera(float dt)
        {
            if (_cam == null) return;
            var head = transform.position + Vector3.up * 1.6f;
            Quaternion rot; Vector3 pos;
            switch (cameraMode)
            {
                case CameraMode.FirstPerson: rot = Quaternion.Euler(_pitch - cameraPitch, _yaw, 0); pos = head; break;
                case CameraMode.TopDown: rot = Quaternion.Euler(60f, _yaw, 0); pos = transform.position - rot * Vector3.forward * cameraDistance * 2f; break;
                default: rot = Quaternion.Euler(_pitch, _yaw, 0); pos = head - rot * Vector3.forward * cameraDistance; break;
            }
            float k = Mathf.Clamp01(10f * dt);
            _cam.transform.position = Vector3.Lerp(_cam.transform.position, pos, k);
            _cam.transform.rotation = Quaternion.Slerp(_cam.transform.rotation, rot, k);
        }
    }

    public class GFNpc : MonoBehaviour
    {
        public string dialogueId = "";
        public string displayName = "";
        public float interactRadius = 2.6f;
        public string idleAnimation = "idle", talkAnimation = "talk";
        public bool facePlayer = true;
        public event Action<string> Talked;
        Animation _anim; Transform _player; bool _talking;
        public bool PlayerNear => _player != null && Vector3.Distance(_player.position, transform.position) <= interactRadius;

        void Start()
        {
            _anim = GetComponentInChildren<Animation>();
            var p = FindAnyObjectByType<GFPlayer>();
            if (p) _player = p.transform;
            GFAnimUtil.Play(_anim, idleAnimation, 0f);
        }

        void Update()
        {
            if (!_talking && !GFInput.Blocked && PlayerNear && GFInput.Down(KeyCode.E) && !(GFDialogueBox.Instance && GFDialogueBox.Instance.IsActive)) Talk();
        }

        public void Talk()
        {
            var box = GFDialogueBox.Instance;
            if (box == null || string.IsNullOrEmpty(dialogueId) || box.IsActive) return;
            _talking = true;
            if (facePlayer && _player)
            {
                var to = _player.position - transform.position; to.y = 0;
                if (to.sqrMagnitude > 0.01f) transform.rotation = Quaternion.LookRotation(to);
            }
            GFAnimUtil.Play(_anim, talkAnimation);
            Action done = null;
            done = () => { box.Finished -= done; _talking = false; GFAnimUtil.Play(_anim, idleAnimation); };
            box.Finished += done;
            box.Play(dialogueId);
            Talked?.Invoke(dialogueId);
        }

        void OnGUI()
        {
            if (_talking || GFInput.Blocked || !PlayerNear || Camera.main == null) return;
            var sp = Camera.main.WorldToScreenPoint(transform.position + Vector3.up * 2.25f);
            if (sp.z < 0) return;
            var style = new GUIStyle(GUI.skin.label) { fontSize = 20, fontStyle = FontStyle.Bold, alignment = TextAnchor.MiddleCenter };
            var label = "[E] " + (string.IsNullOrEmpty(displayName) ? "Talk" : displayName);
            var r = new Rect(sp.x - 120, Screen.height - sp.y - 16, 240, 32);
            style.normal.textColor = Color.black; GUI.Label(new Rect(r.x + 2, r.y + 2, r.width, r.height), label, style);
            style.normal.textColor = Color.white; GUI.Label(r, label, style);
        }
    }

    public class GFHud : MonoBehaviour
    {
        [TextArea] public string hint = "";
        void OnGUI()
        {
            if (string.IsNullOrEmpty(hint)) return;
            var s = new GUIStyle(GUI.skin.label) { fontSize = 18 };
            s.normal.textColor = Color.black; GUI.Label(new Rect(18, 14, 900, 30), hint, s);
            s.normal.textColor = Color.white; GUI.Label(new Rect(16, 12, 900, 30), hint, s);
        }
    }
}
`;

/** Editor-only scene builder: -executeMethod GameForge.EditorTools.GFSceneBuilder.Build -gfSpec <json> */
export const UNITY_SCENE_BUILDER = `// Game Forge scene builder (generated, editor only).
// Unity.exe -batchmode -projectPath <proj> -executeMethod GameForge.EditorTools.GFSceneBuilder.Build -gfSpec <spec.json> -quit
#if UNITY_EDITOR
using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;

namespace GameForge.EditorTools
{
    [Serializable] public class SObj { public string name; public string model; public string primitive; public float[] position; public float rotation_y; public float[] scale; public float[] size; public string color; public bool collision = true; }
    [Serializable] public class SNpc { public string name; public string model; public string dialogue; public string display_name; public float[] position; public float rotation_y; public float[] scale; public float interact_radius = 2.6f; }
    [Serializable] public class SPlayer { public bool enabled; public string model; public float[] position; public float rotation_y; public string camera = "third_person"; public float camera_distance = 6f; public float speed = 4.5f; }
    [Serializable] public class SLight { public string name; public string type = "omni"; public float[] position; public float[] rotation; public string color; public float energy = 2f; public float range = 8f; public float angle; public bool shadows; public float flicker; }
    [Serializable] public class SSpec
    {
        public string name; public string sky = "day"; public bool fog; public float fog_density = 0.01f; public float sun_yaw = 35f;
        public bool has_ground = true; public float ground_size = 60f; public string ground_color = "#6f9a4f";
        public string music; public float music_volume_db = -6f; public string language; public string hud_hint; public bool main = true;
        public SPlayer player; public float[] camera_position; public float[] camera_look_at;
        public SObj[] objects; public SNpc[] npcs; public SLight[] lights;
        public string preview;
    }

    public static class GFSceneBuilder
    {
        const string Gen = "Assets/GameForge/Generated";

        static string Arg(string name)
        {
            var a = Environment.GetCommandLineArgs();
            int i = Array.IndexOf(a, name);
            return i >= 0 && i + 1 < a.Length ? a[i + 1] : null;
        }

        public static void Build()
        {
            try
            {
                var path = Arg("-gfSpec");
                var spec = JsonUtility.FromJson<SSpec>(File.ReadAllText(path));
                var scenePath = BuildScene(spec);
                if (!string.IsNullOrEmpty(spec.preview)) Preview(spec.preview);
                Debug.Log("GF_BUILD_OK " + scenePath);
                EditorApplication.Exit(0);
            }
            catch (Exception e)
            {
                Debug.LogError("GF_BUILD_FAIL " + e);
                EditorApplication.Exit(1);
            }
        }

        static Color Col(string hex, Color d) => !string.IsNullOrEmpty(hex) && ColorUtility.TryParseHtmlString(hex, out var c) ? c : d;
        static Vector3 V(float[] a, Vector3 d) => a != null && a.Length == 3 ? new Vector3(a[0], a[1], a[2]) : d;
        static Vector3 S(float[] a) => a == null || a.Length == 0 ? Vector3.one : a.Length == 1 ? Vector3.one * a[0] : new Vector3(a[0], a[1], a[2]);

        static Material Mat(string key, Color c)
        {
            Directory.CreateDirectory(Gen);
            var p = Gen + "/M_" + key + ".mat";
            var m = AssetDatabase.LoadAssetAtPath<Material>(p);
            if (m == null)
            {
                var sh = GraphicsSettings.defaultRenderPipeline != null ? Shader.Find("Universal Render Pipeline/Lit") : Shader.Find("Standard");
                m = new Material(sh ?? Shader.Find("Standard"));
                AssetDatabase.CreateAsset(m, p);
            }
            m.color = c;
            if (m.HasProperty("_BaseColor")) m.SetColor("_BaseColor", c);
            if (m.HasProperty("_Glossiness")) m.SetFloat("_Glossiness", 0.1f);
            EditorUtility.SetDirty(m);
            return m;
        }

        static string ModelPath(string model)
        {
            if (model.StartsWith("Assets/")) return model;
            foreach (var ext in new[] { ".fbx", ".glb", ".gltf", ".prefab" })
            {
                var p = "Assets/GameForge/Models/" + model + "/" + model + ext;
                if (File.Exists(p)) return p;
            }
            return null;
        }

        /// <summary>Legacy animation with looping idle/walk/talk clips, so GFPlayer/GFNpc can play them by name.</summary>
        static void PrepareModel(string p)
        {
            if (!(AssetImporter.GetAtPath(p) is ModelImporter mi)) return;
            var clips = mi.defaultClipAnimations;
            if (clips.Length == 0) return;
            bool changed = mi.animationType != ModelImporterAnimationType.Legacy;
            mi.animationType = ModelImporterAnimationType.Legacy;
            var cur = mi.clipAnimations.Length > 0 ? mi.clipAnimations : clips;
            foreach (var c in cur)
            {
                var n = c.name.Split('|').Last().ToLowerInvariant();
                bool loop = n.StartsWith("idle") || n.StartsWith("walk") || n.StartsWith("run") || n.StartsWith("talk");
                var wrap = loop ? WrapMode.Loop : WrapMode.Once;
                if (c.wrapMode != wrap || c.loopTime != loop) { c.wrapMode = wrap; c.loopTime = loop; changed = true; }
            }
            if (changed) { mi.clipAnimations = cur; mi.SaveAndReimport(); }
        }

        static GameObject Instance(string model, Transform parent, string warnCtx)
        {
            var p = ModelPath(model);
            if (p == null) { Debug.LogWarning("GF_WARN model not found: " + model + " (" + warnCtx + ")"); return null; }
            PrepareModel(p);
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(p);
            var go = (GameObject)PrefabUtility.InstantiatePrefab(prefab);
            if (parent) go.transform.SetParent(parent, false);
            return go;
        }

        static void Place(Transform t, float[] pos, float rotY, float[] scale)
        {
            t.position = V(pos, Vector3.zero);
            t.rotation = Quaternion.Euler(0, rotY, 0);
            t.localScale = S(scale);
        }

        static string BuildScene(SSpec spec)
        {
            var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
            // sky + sun
            var presets = new System.Collections.Generic.Dictionary<string, (Color tint, Color ground, Color sun, float energy, float pitch, float exposure)>
            {
                ["day"] = (new Color(0.5f, 0.6f, 0.75f), new Color(0.45f, 0.45f, 0.4f), new Color(1f, 0.96f, 0.88f), 1.2f, 50f, 1.3f),
                ["sunset"] = (new Color(0.9f, 0.55f, 0.4f), new Color(0.35f, 0.3f, 0.3f), new Color(1f, 0.69f, 0.44f), 1.0f, 12f, 1.1f),
                ["night"] = (new Color(0.1f, 0.12f, 0.25f), new Color(0.05f, 0.05f, 0.08f), new Color(0.62f, 0.7f, 1f), 0.25f, 40f, 0.25f),
                ["overcast"] = (new Color(0.6f, 0.62f, 0.65f), new Color(0.5f, 0.5f, 0.5f), new Color(0.9f, 0.91f, 0.93f), 0.6f, 60f, 0.9f),
            };
            if (!presets.TryGetValue(spec.sky ?? "day", out var pr)) pr = presets["day"];
            Directory.CreateDirectory(Gen);
            var skyPath = Gen + "/Sky_" + spec.sky + ".mat";
            var sky = AssetDatabase.LoadAssetAtPath<Material>(skyPath);
            if (sky == null) { sky = new Material(Shader.Find("Skybox/Procedural")); AssetDatabase.CreateAsset(sky, skyPath); }
            sky.SetColor("_SkyTint", pr.tint); sky.SetColor("_GroundColor", pr.ground); sky.SetFloat("_Exposure", pr.exposure);
            RenderSettings.skybox = sky;
            RenderSettings.ambientMode = AmbientMode.Skybox;
            RenderSettings.fog = spec.fog;
            if (spec.fog) { RenderSettings.fogMode = FogMode.ExponentialSquared; RenderSettings.fogDensity = spec.fog_density; RenderSettings.fogColor = pr.tint; }
            var sunGo = new GameObject("Sun");
            var sun = sunGo.AddComponent<Light>();
            sun.type = LightType.Directional; sun.color = pr.sun; sun.intensity = pr.energy; sun.shadows = LightShadows.Soft;
            sunGo.transform.rotation = Quaternion.Euler(pr.pitch, spec.sun_yaw, 0);
            RenderSettings.sun = sun;
            // ground
            if (spec.has_ground)
            {
                var g = GameObject.CreatePrimitive(PrimitiveType.Plane);
                g.name = "Ground";
                g.transform.localScale = new Vector3(spec.ground_size / 10f, 1, spec.ground_size / 10f);
                g.GetComponent<Renderer>().sharedMaterial = Mat("ground", Col(spec.ground_color, new Color(0.44f, 0.6f, 0.31f)));
                g.isStatic = true;
            }
            // objects
            foreach (var o in spec.objects ?? new SObj[0])
            {
                GameObject go;
                if (!string.IsNullOrEmpty(o.primitive))
                {
                    var type = o.primitive == "sphere" ? PrimitiveType.Sphere : o.primitive == "cylinder" ? PrimitiveType.Cylinder : PrimitiveType.Cube;
                    var root = new GameObject(o.name ?? o.primitive);
                    var prim = GameObject.CreatePrimitive(type);
                    prim.transform.SetParent(root.transform, false);
                    var size = V(o.size, Vector3.one);
                    prim.transform.localScale = type == PrimitiveType.Cylinder ? new Vector3(size.x, size.y / 2f, size.x) : type == PrimitiveType.Sphere ? Vector3.one * size.x : size;
                    prim.transform.localPosition = new Vector3(0, size.y / 2f, 0);
                    prim.GetComponent<Renderer>().sharedMaterial = Mat((o.color ?? "grey").Replace("#", ""), Col(o.color, Color.gray));
                    if (!o.collision) UnityEngine.Object.DestroyImmediate(prim.GetComponent<Collider>());
                    go = root;
                }
                else
                {
                    // wrapper keeps the FBX root's own axis-conversion rotation intact
                    go = new GameObject(string.IsNullOrEmpty(o.name) ? o.model : o.name);
                    if (Instance(o.model, go.transform, "object") == null) { UnityEngine.Object.DestroyImmediate(go); continue; }
                    if (o.collision)
                        foreach (var mf in go.GetComponentsInChildren<MeshFilter>())
                            if (mf.sharedMesh && !mf.GetComponent<Collider>()) mf.gameObject.AddComponent<MeshCollider>().sharedMesh = mf.sharedMesh;
                }
                Place(go.transform, o.position, o.rotation_y, o.scale);
                go.isStatic = true;
            }
            // lights
            foreach (var l in spec.lights ?? new SLight[0])
            {
                var lg = new GameObject(string.IsNullOrEmpty(l.name) ? "Light" : l.name);
                var li = lg.AddComponent<Light>();
                if (l.angle > 0) li.spotAngle = l.angle * 2f;
                if (l.flicker > 0) lg.AddComponent<GameForge.GFFlicker>().amount = l.flicker;
                li.type = l.type == "spot" ? LightType.Spot : LightType.Point;
                li.color = Col(l.color, new Color(1f, 0.85f, 0.63f));
                li.intensity = l.energy; li.range = l.range;
                li.shadows = l.shadows ? LightShadows.Soft : LightShadows.None;
                lg.transform.position = V(l.position, Vector3.zero);
                if (l.rotation != null && l.rotation.Length == 3) lg.transform.rotation = Quaternion.Euler(l.rotation[0], l.rotation[1], l.rotation[2]);
            }
            // NPCs
            bool anyNpc = false;
            foreach (var n in spec.npcs ?? new SNpc[0])
            {
                var go = new GameObject(n.name ?? n.model);
                var npc = go.AddComponent<GameForge.GFNpc>();
                npc.dialogueId = n.dialogue; npc.displayName = n.display_name ?? ""; npc.interactRadius = n.interact_radius;
                var cap = go.AddComponent<CapsuleCollider>(); cap.center = new Vector3(0, 0.9f, 0); cap.height = 1.8f; cap.radius = 0.4f;
                Instance(n.model, go.transform, "npc " + n.name);
                Place(go.transform, n.position, n.rotation_y, n.scale);
                anyNpc = true;
            }
            // player or static camera
            var camGo = new GameObject("Main Camera");
            camGo.tag = "MainCamera";
            var cam = camGo.AddComponent<Camera>();
            cam.farClipPlane = 500f;
            camGo.AddComponent<AudioListener>();
            if (spec.player != null && spec.player.enabled)
            {
                var pg = new GameObject("Player");
                var cc = pg.AddComponent<CharacterController>();
                cc.center = new Vector3(0, 0.9f, 0); cc.height = 1.8f; cc.radius = 0.35f;
                var pl = pg.AddComponent<GameForge.GFPlayer>();
                pl.cameraMode = spec.player.camera == "top_down" ? GameForge.GFPlayer.CameraMode.TopDown : spec.player.camera == "first_person" ? GameForge.GFPlayer.CameraMode.FirstPerson : GameForge.GFPlayer.CameraMode.ThirdPerson;
                pl.cameraDistance = spec.player.camera_distance; pl.speed = spec.player.speed;
                if (!string.IsNullOrEmpty(spec.player.model))
                {
                    var m = Instance(spec.player.model, pg.transform, "player");
                    if (m) pl.model = m.transform;
                }
                Place(pg.transform, spec.player.position, spec.player.rotation_y, null);
                var rot = Quaternion.Euler(22f, spec.player.rotation_y, 0);
                camGo.transform.position = pg.transform.position + Vector3.up * 1.6f - rot * Vector3.forward * spec.player.camera_distance;
                camGo.transform.rotation = rot;
            }
            else
            {
                camGo.transform.position = V(spec.camera_position, new Vector3(0, 8, -14));
                camGo.transform.LookAt(V(spec.camera_look_at, Vector3.zero));
            }
            // dialogue box, music, HUD
            if (anyNpc)
            {
                var box = new GameObject("DialogueBox");
                box.AddComponent<AudioSource>();
                box.AddComponent<GameForge.GFDialogueBox>().language = spec.language ?? "";
            }
            if (!string.IsNullOrEmpty(spec.music))
            {
                var clip = AssetDatabase.LoadAssetAtPath<AudioClip>("Assets/GameForge/Music/" + spec.music + ".ogg")
                           ?? AssetDatabase.LoadAssetAtPath<AudioClip>("Assets/GameForge/Music/" + spec.music + ".wav");
                if (clip == null) Debug.LogWarning("GF_WARN music not found: " + spec.music);
                else
                {
                    var mg = new GameObject("Music");
                    var src = mg.AddComponent<AudioSource>();
                    src.clip = clip; src.loop = true; src.playOnAwake = true; src.spatialBlend = 0f;
                    src.volume = Mathf.Pow(10f, spec.music_volume_db / 20f);
                }
            }
            if (!string.IsNullOrEmpty(spec.hud_hint)) new GameObject("HUD").AddComponent<GameForge.GFHud>().hint = spec.hud_hint;
            GFStudioBuilder.Apply(Arg("-gfStudio"), spec.name);

            Directory.CreateDirectory("Assets/GameForge/Scenes");
            var scenePath = "Assets/GameForge/Scenes/" + spec.name + ".unity";
            EditorSceneManager.SaveScene(scene, scenePath);
            var list = EditorBuildSettings.scenes.Where(s => s.path != scenePath).ToList();
            if (spec.main) list.Insert(0, new EditorBuildSettingsScene(scenePath, true)); else list.Add(new EditorBuildSettingsScene(scenePath, true));
            EditorBuildSettings.scenes = list.ToArray();
            AssetDatabase.SaveAssets();
            return scenePath;
        }

        /// <summary>Render the main camera to a PNG (needs a graphics device: run without -nographics).</summary>
        static void Preview(string png)
        {
            var cam = Camera.main;
            if (cam == null) return;
            var rt = new RenderTexture(1280, 720, 24);
            cam.targetTexture = rt;
            cam.Render();
            RenderTexture.active = rt;
            var tex = new Texture2D(1280, 720, TextureFormat.RGB24, false);
            tex.ReadPixels(new Rect(0, 0, 1280, 720), 0, 0);
            tex.Apply();
            File.WriteAllBytes(png, tex.EncodeToPNG());
            cam.targetTexture = null; RenderTexture.active = null;
            UnityEngine.Object.DestroyImmediate(rt);
            Debug.Log("GF_SHOT " + png);
        }
    }
}
#endif
`;
