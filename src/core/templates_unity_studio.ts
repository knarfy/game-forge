// Unity studio runtime and editor tools (generated into Assets/GameForge): settings, audio buses, save,
// post-processing (built-in pipeline), flickering lights, cutscenes, UI Toolkit menus and the playtest driver.
// Everything is plain C# with the modules every Unity project has: no uGUI, Timeline, URP or Input System needed.

export const UNITY_STUDIO = `// Game Forge studio runtime (generated): GFSettings, GFVolume, GFSave, GFPost, GFFlicker, GFCutscene.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Text;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace GameForge
{
    public enum GFBus { Music, Effects, Voices, Ambience }

    /// <summary>Player settings saved in PlayerPrefs: volumes per bus, language, text size, subtitles, fullscreen.</summary>
    public static class GFSettings
    {
        public static event Action Changed;
        /// <summary>Language or text size changed: menus rebuild their text.</summary>
        public static event Action LayoutChanged;
        static readonly string[] Buses = { "master", "music", "effects", "voices", "ambience" };
        static readonly Dictionary<string, float> Vol = new Dictionary<string, float>();
        static bool _loaded;

        static void Load()
        {
            if (_loaded) return;
            _loaded = true;
            foreach (var b in Buses) Vol[b] = PlayerPrefs.GetFloat("gf_vol_" + b, b == "music" || b == "ambience" ? 0.8f : 1f);
            AudioListener.volume = Vol["master"];
        }

        public static float Volume(string bus) { Load(); return Vol.TryGetValue(bus, out var v) ? v : 1f; }
        public static void SetVolume(string bus, float v)
        {
            Load();
            Vol[bus] = Mathf.Clamp01(v);
            PlayerPrefs.SetFloat("gf_vol_" + bus, Vol[bus]);
            if (bus == "master") AudioListener.volume = Vol[bus];
            Changed?.Invoke();
        }
        public static float BusVolume(GFBus b) => Volume(b.ToString().ToLowerInvariant());

        public static string Language
        {
            get => PlayerPrefs.GetString("gf_lang", "");
            set { PlayerPrefs.SetString("gf_lang", value ?? ""); if (GFDialogueBox.Instance) GFDialogueBox.Instance.language = value ?? ""; Changed?.Invoke(); LayoutChanged?.Invoke(); }
        }
        public static float TextScale { get => PlayerPrefs.GetFloat("gf_text", 1f); set { PlayerPrefs.SetFloat("gf_text", value); Changed?.Invoke(); LayoutChanged?.Invoke(); } }
        public static bool Subtitles { get => PlayerPrefs.GetInt("gf_subs", 1) == 1; set { PlayerPrefs.SetInt("gf_subs", value ? 1 : 0); Changed?.Invoke(); } }
        public static bool Fullscreen { get => Screen.fullScreen; set { Screen.fullScreen = value; PlayerPrefs.SetInt("gf_full", value ? 1 : 0); Changed?.Invoke(); } }

        /// <summary>Text for the current language from parallel lang/text arrays (first entry as fallback).</summary>
        public static string Pick(GFText[] t, string[] languages = null)
        {
            if (t == null || t.Length == 0) return "";
            var l = Lang(languages);
            foreach (var x in t) if (x.lang == l) return x.text;
            return t[0].text;
        }

        public static string Lang(string[] languages = null)
        {
            var l = Language;
            if (!string.IsNullOrEmpty(l)) return l;
            if (GFDialogueBox.Instance && !string.IsNullOrEmpty(GFDialogueBox.Instance.language)) return GFDialogueBox.Instance.language;
            var sys = Application.systemLanguage == SystemLanguage.Spanish ? "es" : "en";
            if (languages == null || languages.Length == 0 || Array.IndexOf(languages, sys) >= 0) return sys;
            return languages[0];
        }

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.BeforeSceneLoad)]
        static void Boot() { Load(); if (PlayerPrefs.HasKey("gf_full")) Screen.fullScreen = PlayerPrefs.GetInt("gf_full") == 1; }
    }

    /// <summary>Scales an AudioSource by its bus volume from the settings.</summary>
    [RequireComponent(typeof(AudioSource))]
    public class GFVolume : MonoBehaviour
    {
        public GFBus bus = GFBus.Effects;
        AudioSource _src; float _base = -1f;
        void Awake() { _src = GetComponent<AudioSource>(); _base = _src.volume; GFSettings.Changed += Apply; Apply(); }
        void OnDestroy() { GFSettings.Changed -= Apply; }
        void Apply() { if (_src) _src.volume = _base * GFSettings.BusVolume(bus); }
    }

    /// <summary>One save slot in persistentDataPath: scene, player position and the dialogue variables.</summary>
    public static class GFSave
    {
        static string FilePath => Path.Combine(Application.persistentDataPath, "gameforge_save.txt");
        public static bool Exists => File.Exists(FilePath);
        static Vector3? _pendingPos;

        public static void Save()
        {
            var sb = new StringBuilder();
            sb.AppendLine("scene\\t" + SceneManager.GetActiveScene().name);
            var p = UnityEngine.Object.FindAnyObjectByType<GFPlayer>();
            if (p) sb.AppendLine("pos\\t" + p.transform.position.x.ToString("R", System.Globalization.CultureInfo.InvariantCulture) + "\\t" + p.transform.position.y.ToString("R", System.Globalization.CultureInfo.InvariantCulture) + "\\t" + p.transform.position.z.ToString("R", System.Globalization.CultureInfo.InvariantCulture));
            foreach (var kv in GFState.Vars)
            {
                string type = kv.Value is bool ? "b" : kv.Value is string ? "s" : "n";
                string val = kv.Value is bool bv ? (bv ? "1" : "0") : kv.Value is string sv ? sv.Replace("\\t", " ").Replace("\\n", " ") : GFExpr.ToNum(kv.Value).ToString("R", System.Globalization.CultureInfo.InvariantCulture);
                sb.AppendLine("var\\t" + kv.Key + "\\t" + type + "\\t" + val);
            }
            File.WriteAllText(FilePath, sb.ToString());
        }

        public static bool Load()
        {
            if (!Exists) return false;
            string scene = null;
            GFState.Vars.Clear();
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            foreach (var line in File.ReadAllLines(FilePath))
            {
                var f = line.Split('\\t');
                if (f[0] == "scene" && f.Length > 1) scene = f[1];
                else if (f[0] == "pos" && f.Length > 3) _pendingPos = new Vector3(float.Parse(f[1], inv), float.Parse(f[2], inv), float.Parse(f[3], inv));
                else if (f[0] == "var" && f.Length > 3) GFState.Vars[f[1]] = f[2] == "b" ? (object)(f[3] == "1") : f[2] == "s" ? (object)f[3] : double.Parse(f[3], inv);
            }
            if (string.IsNullOrEmpty(scene)) return false;
            SceneManager.sceneLoaded -= Place;
            SceneManager.sceneLoaded += Place;
            SceneManager.LoadScene(scene);
            return true;
        }

        static void Place(Scene s, LoadSceneMode m)
        {
            SceneManager.sceneLoaded -= Place;
            if (!_pendingPos.HasValue) return;
            var p = UnityEngine.Object.FindAnyObjectByType<GFPlayer>();
            if (p)
            {
                var cc = p.GetComponent<CharacterController>();
                if (cc) cc.enabled = false;
                p.transform.position = _pendingPos.Value;
                if (cc) cc.enabled = true;
            }
            _pendingPos = null;
        }
    }

    /// <summary>Post-processing for the built-in render pipeline: exposure, tonemapping, bloom, contrast, saturation, vignette.</summary>
    [ExecuteAlways, RequireComponent(typeof(Camera))]
    public class GFPost : MonoBehaviour
    {
        public Material material;
        public int tonemap = 2; // 0 none, 1 reinhard, 2 aces/filmic/agx
        public float exposure = 1f, brightness = 1f, contrast = 1f, saturation = 1f, vignette = 0.25f;
        public float bloom = 0f, bloomThreshold = 1f;

        void OnRenderImage(RenderTexture src, RenderTexture dst)
        {
            if (material == null) { Graphics.Blit(src, dst); return; }
            material.SetFloat("_Exposure", exposure); material.SetFloat("_Brightness", brightness);
            material.SetFloat("_Contrast", contrast); material.SetFloat("_Saturation", saturation);
            material.SetFloat("_Vignette", vignette); material.SetFloat("_Tonemap", tonemap);
            material.SetFloat("_Linear", QualitySettings.activeColorSpace == ColorSpace.Linear ? 1f : 0f);
            material.SetFloat("_Threshold", bloomThreshold); material.SetFloat("_Bloom", bloom);
            RenderTexture bloomTex = null;
            var chain = new List<RenderTexture>();
            if (bloom > 0.001f)
            {
                int w = src.width / 2, h = src.height / 2;
                var cur = RenderTexture.GetTemporary(w, h, 0, src.format);
                Graphics.Blit(src, cur, material, 0);
                chain.Add(cur);
                for (int i = 0; i < 5 && w > 16 && h > 16; i++)
                {
                    w /= 2; h /= 2;
                    var next = RenderTexture.GetTemporary(w, h, 0, src.format);
                    Graphics.Blit(cur, next, material, 1);
                    chain.Add(next); cur = next;
                }
                for (int i = chain.Count - 2; i >= 0; i--) { Graphics.Blit(chain[i + 1], chain[i], material, 2); }
                bloomTex = chain[0];
            }
            material.SetTexture("_BloomTex", bloomTex != null ? (Texture)bloomTex : Texture2D.blackTexture);
            Graphics.Blit(src, dst, material, 3);
            foreach (var rt in chain) RenderTexture.ReleaseTemporary(rt);
        }
    }

    /// <summary>Fire, candle and faulty-neon flicker on a light.</summary>
    [RequireComponent(typeof(Light))]
    public class GFFlicker : MonoBehaviour
    {
        [Range(0, 1)] public float amount = 0.3f;
        public float speed = 9f;
        Light _l; float _base; float _seed;
        void Awake() { _l = GetComponent<Light>(); _base = _l.intensity; _seed = UnityEngine.Random.value * 100f; }
        void Update() { float n = Mathf.PerlinNoise(_seed, Time.time * speed); _l.intensity = _base * (1f - amount + amount * 2f * n); }
    }

    [Serializable] public class GFShot
    {
        public Vector3 fromPos, fromLook, toPos, toLook; public bool hasTo;
        public float duration = 3f, fov; public bool linear;
        public GFText[] caption; public string dialogue; public bool waitDialogue;
        public AudioClip sound; public float fadeIn, fadeOut;
        public string animNode, animName;
    }

    /// <summary>Camera shots with captions, dialogue, sound and fades. Triggers: start, area, event, manual. Esc skips.</summary>
    public class GFCutscene : MonoBehaviour
    {
        public string id = "";
        public string trigger = "manual";
        public float areaRadius = 3f;
        public string eventName = "";
        public bool once = true, letterbox = true;
        public GFShot[] shots = new GFShot[0];
        public static GFCutscene Playing { get; private set; }
        public static readonly List<string> Played = new List<string>();
        public static event Action<string> Finished;
        bool _done; string _caption = ""; float _fade; float _bars;

        public static GFCutscene Find(string id)
        {
            foreach (var c in FindObjectsByType<GFCutscene>(FindObjectsSortMode.None)) if (c.id == id) return c;
            return null;
        }

        void Start()
        {
            if (trigger == "start") StartCoroutine(StartNextFrame());
            if (trigger == "event" && GFDialogueBox.Instance != null)
            {
                if (GFDialogueBox.Instance.onDialogueEvent == null) GFDialogueBox.Instance.onDialogueEvent = new UnityEngine.Events.UnityEvent<string>();
                GFDialogueBox.Instance.onDialogueEvent.AddListener(OnEvent);
            }
        }
        IEnumerator StartNextFrame() { yield return null; Play(); }
        void OnEvent(string e) { if (e == eventName) Play(); }

        void Update()
        {
            if (trigger != "area" || Playing != null || (_done && once)) return;
            var p = FindAnyObjectByType<GFPlayer>();
            if (p && Vector3.Distance(p.transform.position, transform.position) <= areaRadius) Play();
        }

        public void Play()
        {
            if (Playing != null || (_done && once) || shots.Length == 0) return;
            StartCoroutine(Run());
        }

        IEnumerator Run()
        {
            Playing = this; _done = true;
            GFInput.Blocked = true;
            var cam = Camera.main;
            Vector3 p0 = cam ? cam.transform.position : Vector3.zero; Quaternion r0 = cam ? cam.transform.rotation : Quaternion.identity; float f0 = cam ? cam.fieldOfView : 60f;
            bool skip = false;
            foreach (var s in shots)
            {
                if (skip) break;
                if (cam && s.fov > 0) cam.fieldOfView = s.fov;
                _caption = GFSettings.Subtitles ? GFSettings.Pick(s.caption) : "";
                if (s.sound && cam) AudioSource.PlayClipAtPoint(s.sound, cam.transform.position, GFSettings.BusVolume(GFBus.Effects));
                if (!string.IsNullOrEmpty(s.animNode))
                {
                    var n = GameObject.Find(s.animNode);
                    var an = n ? n.GetComponentInChildren<Animation>() : null;
                    if (an) foreach (AnimationState st in an) if (st.name.EndsWith(s.animName, StringComparison.OrdinalIgnoreCase)) { an.CrossFade(st.name, 0.2f); break; }
                }
                if (!string.IsNullOrEmpty(s.dialogue) && GFDialogueBox.Instance) GFDialogueBox.Instance.Play(s.dialogue);
                float t = 0f;
                while (t < s.duration || (s.waitDialogue && GFDialogueBox.Instance && GFDialogueBox.Instance.IsActive))
                {
                    if (GFInput.Down(KeyCode.Escape)) { skip = true; break; }
                    t += Time.deltaTime;
                    float k = Mathf.Clamp01(t / Mathf.Max(0.01f, s.duration));
                    if (!s.linear) k = k * k * (3f - 2f * k);
                    var pos = s.hasTo ? Vector3.Lerp(s.fromPos, s.toPos, k) : s.fromPos;
                    var look = s.hasTo ? Vector3.Lerp(s.fromLook, s.toLook, k) : s.fromLook;
                    if (cam) { cam.transform.position = pos; if ((look - pos).sqrMagnitude > 1e-6f) cam.transform.rotation = Quaternion.LookRotation(look - pos); }
                    _fade = s.fadeIn > 0 && t < s.fadeIn ? 1f - t / s.fadeIn : s.fadeOut > 0 && t > s.duration - s.fadeOut ? (t - (s.duration - s.fadeOut)) / s.fadeOut : 0f;
                    _bars = letterbox ? Mathf.MoveTowards(_bars, 1f, Time.deltaTime * 3f) : 0f;
                    yield return null;
                }
            }
            if (cam) { cam.transform.position = p0; cam.transform.rotation = r0; cam.fieldOfView = f0; }
            _caption = ""; _fade = 0f; _bars = 0f;
            GFInput.Blocked = false;
            Playing = null;
            Played.Add(id);
            Finished?.Invoke(id);
        }

        void OnGUI()
        {
            if (Playing != this) return;
            var black = Texture2D.whiteTexture;
            var prev = GUI.color;
            if (_bars > 0)
            {
                GUI.color = Color.black;
                float h = Screen.height * 0.11f * _bars;
                GUI.DrawTexture(new Rect(0, 0, Screen.width, h), black);
                GUI.DrawTexture(new Rect(0, Screen.height - h, Screen.width, h), black);
            }
            if (!string.IsNullOrEmpty(_caption))
            {
                var st = new GUIStyle(GUI.skin.label) { fontSize = Mathf.RoundToInt(Screen.height / 30f * GFSettings.TextScale), alignment = TextAnchor.MiddleCenter, wordWrap = true };
                var r = new Rect(Screen.width * 0.1f, Screen.height * 0.8f, Screen.width * 0.8f, Screen.height * 0.08f);
                GUI.color = Color.black; GUI.Label(new Rect(r.x + 2, r.y + 2, r.width, r.height), _caption, st);
                GUI.color = Color.white; GUI.Label(r, _caption, st);
            }
            if (_fade > 0) { GUI.color = new Color(0, 0, 0, _fade); GUI.DrawTexture(new Rect(0, 0, Screen.width, Screen.height), black); }
            GUI.color = prev;
        }
    }
}
`;

export const UNITY_POST_SHADER = `// Game Forge post-processing for the built-in render pipeline (used by GFPost).
Shader "Hidden/GameForge/Post"
{
    Properties { _MainTex ("", 2D) = "black" {} }
    CGINCLUDE
    #include "UnityCG.cginc"
    sampler2D _MainTex; float4 _MainTex_TexelSize; sampler2D _BloomTex;
    float _Threshold, _Bloom, _Exposure, _Contrast, _Saturation, _Brightness, _Vignette, _Tonemap, _Linear;
    half3 Box(float2 uv, float d)
    {
        float4 o = _MainTex_TexelSize.xyxy * float4(-d, -d, d, d);
        return (tex2D(_MainTex, uv + o.xy).rgb + tex2D(_MainTex, uv + o.zy).rgb + tex2D(_MainTex, uv + o.xw).rgb + tex2D(_MainTex, uv + o.zw).rgb) * 0.25;
    }
    half4 FragPre(v2f_img i) : SV_Target
    {
        half3 c = Box(i.uv, 1);
        half br = max(c.r, max(c.g, c.b));
        half soft = clamp(br - _Threshold + 0.5, 0, 1); soft = soft * soft * 0.5;
        half w = max(soft, br - _Threshold) / max(br, 1e-4);
        return half4(c * w, 1);
    }
    half4 FragDown(v2f_img i) : SV_Target { return half4(Box(i.uv, 1), 1); }
    half4 FragUp(v2f_img i) : SV_Target { return half4(Box(i.uv, 0.5), 1); }
    half3 Aces(half3 x) { return saturate((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)); }
    half4 FragFinal(v2f_img i) : SV_Target
    {
        half3 c = tex2D(_MainTex, i.uv).rgb;
        if (_Linear < 0.5) c = GammaToLinearSpace(c);
        c += tex2D(_BloomTex, i.uv).rgb * _Bloom;
        c *= _Exposure;
        if (_Tonemap > 1.5) c = Aces(c); else if (_Tonemap > 0.5) c = c / (1 + c);
        half3 g = LinearToGammaSpace(max(c, 0));
        g *= _Brightness;
        g = (g - 0.5) * _Contrast + 0.5;
        half l = dot(g, half3(0.2126, 0.7152, 0.0722));
        g = lerp(l.xxx, g, _Saturation);
        float2 d = (i.uv - 0.5) * 2; g *= saturate(1 - _Vignette * dot(d, d) * 0.5);
        c = GammaToLinearSpace(max(g, 0));
        if (_Linear < 0.5) c = LinearToGammaSpace(c);
        return half4(c, 1);
    }
    ENDCG
    SubShader
    {
        Cull Off ZWrite Off ZTest Always
        Pass { CGPROGRAM
            #pragma vertex vert_img
            #pragma fragment FragPre
            ENDCG }
        Pass { CGPROGRAM
            #pragma vertex vert_img
            #pragma fragment FragDown
            ENDCG }
        Pass { Blend One One
            CGPROGRAM
            #pragma vertex vert_img
            #pragma fragment FragUp
            ENDCG }
        Pass { CGPROGRAM
            #pragma vertex vert_img
            #pragma fragment FragFinal
            ENDCG }
    }
}
`;

export const UNITY_SKY_SHADER = `// Game Forge gradient sky (top, horizon, ground colours and a sun disc), like Godot's procedural sky.
Shader "GameForge/SkyGradient"
{
    Properties
    {
        _Top ("Top", Color) = (0.23, 0.35, 0.55, 1)
        _Horizon ("Horizon", Color) = (0.75, 0.8, 0.85, 1)
        _Ground ("Ground", Color) = (0.3, 0.27, 0.24, 1)
        _Energy ("Energy", Float) = 1
        _SunColor ("Sun", Color) = (1, 0.95, 0.85, 1)
        _SunDir ("Sun direction", Vector) = (0, 0.5, 0.8, 0)
        _SunSize ("Sun size", Float) = 0.02
    }
    SubShader
    {
        Tags { "Queue" = "Background" "RenderType" = "Background" "PreviewType" = "Skybox" }
        Cull Off ZWrite Off
        Pass
        {
            CGPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "UnityCG.cginc"
            half4 _Top, _Horizon, _Ground, _SunColor; float4 _SunDir; float _Energy, _SunSize;
            struct v2f { float4 pos : SV_POSITION; float3 dir : TEXCOORD0; };
            v2f vert(appdata_base v) { v2f o; o.pos = UnityObjectToClipPos(v.vertex); o.dir = v.vertex.xyz; return o; }
            half4 frag(v2f i) : SV_Target
            {
                float3 d = normalize(i.dir);
                half3 c = d.y >= 0 ? lerp(_Horizon.rgb, _Top.rgb, pow(saturate(d.y), 0.5)) : lerp(_Horizon.rgb, _Ground.rgb, pow(saturate(-d.y), 0.35));
                float s = dot(d, normalize(_SunDir.xyz));
                c += _SunColor.rgb * smoothstep(1 - _SunSize, 1 - _SunSize * 0.5, s) * 4 + _SunColor.rgb * pow(saturate(s), 64) * 0.4;
                return half4(c * _Energy, 1);
            }
            ENDCG
        }
    }
}
`;

export const UNITY_UI = `// Game Forge UI (generated): main menu, settings, pause and HUD built with UI Toolkit from Resources/GameForge/ui.json.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text.RegularExpressions;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.UIElements;

namespace GameForge
{
    [Serializable] public class GFUiButton { public GFText[] label; public string action; }
    [Serializable] public class GFUiScreen { public string name; public GFText[] title; public GFText[] subtitle; public float title_size; public string background; public string dim; public string layout; public bool settings; public GFUiButton[] buttons; }
    [Serializable] public class GFUiHud { public GFText[] text; public string corner; public float size; public string visible_if; }
    [Serializable] public class GFUiLabel { public string key; public GFText[] text; }
    [Serializable] public class GFUiData
    {
        public string[] languages; public string font; public float font_size = 28f;
        public string text = "#f2efe8", title = "#ffffff", accent = "#e0b060", panel = "#101318d9", button = "#232831e6";
        public float corner_radius = 6f; public string start_scene; public string menu_scene;
        public GFUiScreen[] screens; public GFUiHud[] hud; public GFUiLabel[] settings_labels;
    }

    [RequireComponent(typeof(UIDocument))]
    public class GFUi : MonoBehaviour
    {
        public static GFUi Instance { get; private set; }
        public string startScreen = "";
        public GFUiData Data { get; private set; }
        public string CurrentScreen { get; private set; } = "";
        VisualElement _root, _screenLayer, _hudLayer;
        readonly List<(Label label, GFUiHud hud)> _hud = new List<(Label, GFUiHud)>();
        readonly Stack<string> _back = new Stack<string>();
        bool _paused; float _hudTimer; Font _font;

        void Awake()
        {
            if (Instance != null && Instance != this) { Destroy(gameObject); return; }
            Instance = this;
            DontDestroyOnLoad(gameObject);
            var ta = Resources.Load<TextAsset>("GameForge/ui");
            Data = ta ? JsonUtility.FromJson<GFUiData>(ta.text) : new GFUiData();
            if (!string.IsNullOrEmpty(Data.font)) _font = Resources.Load<Font>(Data.font);
            SceneManager.sceneLoaded += OnScene;
            GFSettings.LayoutChanged += Refresh;
        }

        void OnDestroy() { if (Instance == this) { SceneManager.sceneLoaded -= OnScene; GFSettings.LayoutChanged -= Refresh; Instance = null; } }

        void OnEnable()
        {
            if (Instance != this) return;
            _root = GetComponent<UIDocument>().rootVisualElement;
            _root.Clear();
            _root.style.position = Position.Absolute; _root.style.left = 0; _root.style.top = 0; _root.style.right = 0; _root.style.bottom = 0;
            if (_font) _root.style.unityFontDefinition = FontDefinition.FromFont(_font);
            _hudLayer = Layer(); _hudLayer.pickingMode = PickingMode.Ignore; _root.Add(_hudLayer);
            _screenLayer = Layer(); _screenLayer.pickingMode = PickingMode.Ignore; _root.Add(_screenLayer);
            BuildHud();
            if (!string.IsNullOrEmpty(startScreen)) Show(startScreen); else Hide();
        }

        static VisualElement Layer()
        {
            var e = new VisualElement();
            e.style.position = Position.Absolute; e.style.left = 0; e.style.top = 0; e.style.right = 0; e.style.bottom = 0;
            return e;
        }

        static Color Col(string hex, Color d) => !string.IsNullOrEmpty(hex) && ColorUtility.TryParseHtmlString(hex, out var c) ? c : d;
        string T(GFText[] t) => GFSettings.Pick(t, Data.languages);
        float Size(float s) => s * GFSettings.TextScale;
        bool InMenuScene => !string.IsNullOrEmpty(Data.menu_scene) && SceneManager.GetActiveScene().name == Data.menu_scene;

        GFUiScreen Find(string name)
        {
            foreach (var s in Data.screens ?? new GFUiScreen[0]) if (s.name == name) return s;
            return null;
        }

        string Label(string key, string en)
        {
            foreach (var l in Data.settings_labels ?? new GFUiLabel[0]) if (l.key == key) return T(l.text);
            return en;
        }

        public void Show(string name)
        {
            var s = Find(name);
            if (s == null) { Debug.LogWarning("GF_WARN UI screen not found: " + name); return; }
            if (!string.IsNullOrEmpty(CurrentScreen) && CurrentScreen != name) _back.Push(CurrentScreen);
            CurrentScreen = name;
            _screenLayer.Clear();
            _screenLayer.pickingMode = PickingMode.Position;
            _screenLayer.Add(BuildScreen(s));
            _hudLayer.style.display = DisplayStyle.None;
            UnityEngine.Cursor.lockState = CursorLockMode.None; UnityEngine.Cursor.visible = true;
            GFInput.Blocked = true;
        }

        public void Hide()
        {
            CurrentScreen = ""; _back.Clear();
            if (_screenLayer == null) return;
            _screenLayer.Clear(); _screenLayer.pickingMode = PickingMode.Ignore;
            _hudLayer.style.display = DisplayStyle.Flex;
            if (_paused) { _paused = false; Time.timeScale = 1f; }
            if (GFCutscene.Playing == null) GFInput.Blocked = false;
        }

        void Refresh()
        {
            if (!string.IsNullOrEmpty(CurrentScreen)) { var sc = Find(CurrentScreen); if (sc != null) { _screenLayer.Clear(); _screenLayer.Add(BuildScreen(sc)); } }
            BuildHud();
        }

        VisualElement BuildScreen(GFUiScreen s)
        {
            var e = Layer();
            e.style.backgroundColor = Col(Data.panel, new Color(0.06f, 0.07f, 0.09f, 0.85f));
            if (!string.IsNullOrEmpty(s.background))
            {
                var tex = Resources.Load<Texture2D>(s.background);
                if (tex) { e.style.backgroundImage = new StyleBackground(tex); e.style.backgroundSize = new StyleBackgroundSize(new BackgroundSize(BackgroundSizeType.Cover)); e.style.backgroundColor = Color.black; }
            }
            var dim = Layer(); dim.pickingMode = PickingMode.Ignore;
            dim.style.backgroundColor = Col(s.dim, string.IsNullOrEmpty(s.background) ? new Color(0, 0, 0, 0) : new Color(0, 0, 0, 0.35f));
            e.Add(dim);
            var col = new VisualElement();
            col.style.position = Position.Absolute; col.style.top = 0; col.style.bottom = 0;
            col.style.justifyContent = Justify.Center;
            if (s.layout == "left") { col.style.left = new Length(8, LengthUnit.Percent); col.style.alignItems = Align.FlexStart; col.style.width = new Length(40, LengthUnit.Percent); }
            else { col.style.left = 0; col.style.right = 0; col.style.alignItems = Align.Center; }
            e.Add(col);
            var title = T(s.title);
            if (!string.IsNullOrEmpty(title))
            {
                var t = new Label(title);
                t.style.fontSize = Size(s.title_size > 0 ? s.title_size : Data.font_size * 2.6f);
                t.style.color = Col(Data.title, Color.white);
                t.style.unityFontStyleAndWeight = FontStyle.Bold;
                t.style.marginBottom = 8; t.style.whiteSpace = WhiteSpace.Normal;
                t.style.unityTextAlign = s.layout == "left" ? TextAnchor.MiddleLeft : TextAnchor.MiddleCenter;
                col.Add(t);
            }
            var sub = T(s.subtitle);
            if (!string.IsNullOrEmpty(sub))
            {
                var l = new Label(sub);
                l.style.fontSize = Size(Data.font_size * 1.05f); l.style.color = Col(Data.text, Color.white); l.style.opacity = 0.85f;
                l.style.marginBottom = 28; l.style.whiteSpace = WhiteSpace.Normal;
                l.style.unityTextAlign = s.layout == "left" ? TextAnchor.MiddleLeft : TextAnchor.MiddleCenter;
                col.Add(l);
            }
            else if (!string.IsNullOrEmpty(title)) col.Add(Spacer(24));
            if (s.settings || s.name == "settings") col.Add(SettingsPanel());
            foreach (var b in s.buttons ?? new GFUiButton[0])
            {
                if (b.action == "continue" && !GFSave.Exists) continue;
                col.Add(MakeButton(T(b.label), b.action));
            }
            return e;
        }

        static VisualElement Spacer(float h) { var v = new VisualElement(); v.style.height = h; return v; }

        Button MakeButton(string text, string action)
        {
            var b = new Button(() => Do(action)) { text = text };
            var bg = Col(Data.button, new Color(0.14f, 0.16f, 0.19f, 0.9f));
            var accent = Col(Data.accent, new Color(0.88f, 0.69f, 0.38f));
            b.style.fontSize = Size(Data.font_size);
            b.style.color = Col(Data.text, Color.white);
            b.style.backgroundColor = bg;
            b.style.minWidth = 380; b.style.height = Size(Data.font_size) * 2.1f;
            b.style.marginTop = 6; b.style.marginBottom = 6;
            float r = Data.corner_radius;
            b.style.borderTopLeftRadius = r; b.style.borderTopRightRadius = r; b.style.borderBottomLeftRadius = r; b.style.borderBottomRightRadius = r;
            b.style.borderLeftWidth = 0; b.style.borderRightWidth = 0; b.style.borderTopWidth = 0; b.style.borderBottomWidth = 2;
            b.style.borderBottomColor = new Color(accent.r, accent.g, accent.b, 0.0f);
            b.RegisterCallback<MouseEnterEvent>(_ => { b.style.borderBottomColor = accent; b.style.color = accent; });
            b.RegisterCallback<MouseLeaveEvent>(_ => { b.style.borderBottomColor = new Color(accent.r, accent.g, accent.b, 0f); b.style.color = Col(Data.text, Color.white); });
            b.RegisterCallback<FocusInEvent>(_ => { b.style.borderBottomColor = accent; });
            b.RegisterCallback<FocusOutEvent>(_ => { b.style.borderBottomColor = new Color(accent.r, accent.g, accent.b, 0f); });
            return b;
        }

        VisualElement SettingsPanel()
        {
            var p = new VisualElement();
            p.style.width = 560; p.style.marginBottom = 18;
            p.style.paddingLeft = 24; p.style.paddingRight = 24; p.style.paddingTop = 16; p.style.paddingBottom = 16;
            p.style.backgroundColor = Col(Data.panel, new Color(0.06f, 0.07f, 0.09f, 0.85f));
            float r = Data.corner_radius;
            p.style.borderTopLeftRadius = r; p.style.borderTopRightRadius = r; p.style.borderBottomLeftRadius = r; p.style.borderBottomRightRadius = r;
            foreach (var bus in new[] { ("master", "Master volume"), ("music", "Music"), ("effects", "Effects"), ("voices", "Voices"), ("ambience", "Ambience") })
            {
                var sl = new Slider(Label(bus.Item1, bus.Item2), 0f, 1f) { value = GFSettings.Volume(bus.Item1) };
                var key = bus.Item1;
                sl.RegisterValueChangedCallback(ev => GFSettings.SetVolume(key, ev.newValue));
                Row(sl); p.Add(sl);
            }
            var langs = new List<string>(Data.languages ?? new[] { "en" });
            if (langs.Count > 1)
            {
                var names = new List<string>();
                foreach (var l in langs) names.Add(LangName(l));
                var dd = new DropdownField(Label("language", "Language"), names, Mathf.Max(0, langs.IndexOf(GFSettings.Lang(Data.languages))));
                dd.RegisterValueChangedCallback(ev => GFSettings.Language = langs[names.IndexOf(ev.newValue)]);
                Row(dd); p.Add(dd);
            }
            var ts = new Slider(Label("text_size", "Text size"), 0.8f, 1.6f) { value = GFSettings.TextScale };
            ts.RegisterCallback<PointerCaptureOutEvent>(_ => GFSettings.TextScale = ts.value);
            ts.RegisterCallback<NavigationSubmitEvent>(_ => GFSettings.TextScale = ts.value);
            Row(ts); p.Add(ts);
            var subs = new Toggle(Label("subtitles", "Subtitles")) { value = GFSettings.Subtitles };
            subs.RegisterValueChangedCallback(ev => GFSettings.Subtitles = ev.newValue);
            Row(subs); p.Add(subs);
            var full = new Toggle(Label("fullscreen", "Fullscreen")) { value = Screen.fullScreen };
            full.RegisterValueChangedCallback(ev => GFSettings.Fullscreen = ev.newValue);
            Row(full); p.Add(full);
            return p;
        }

        void Row(VisualElement e)
        {
            e.style.marginTop = 6; e.style.marginBottom = 6;
            e.style.fontSize = Size(Data.font_size * 0.8f);
            e.style.color = Col(Data.text, Color.white);
            var lbl = e.Q<Label>();
            if (lbl != null) { lbl.style.color = Col(Data.text, Color.white); lbl.style.minWidth = 200; lbl.style.fontSize = Size(Data.font_size * 0.8f); }
        }

        static string LangName(string l)
        {
            switch (l) { case "es": return "Español"; case "en": return "English"; case "fr": return "Français"; case "de": return "Deutsch"; case "it": return "Italiano"; case "pt": return "Português"; case "ja": return "日本語"; case "zh": return "中文"; default: return l; }
        }

        public void Do(string action)
        {
            if (string.IsNullOrEmpty(action)) return;
            if (action.StartsWith("screen:")) { Show(action.Substring(7)); return; }
            switch (action)
            {
                case "start": Hide(); GFState.Vars.Clear(); SceneManager.LoadScene(StartScene()); break;
                case "continue": Hide(); if (!GFSave.Load()) Show(startScreen); break;
                case "save": GFSave.Save(); break;
                case "resume": Hide(); break;
                case "main_menu": Hide(); if (!string.IsNullOrEmpty(Data.menu_scene)) SceneManager.LoadScene(Data.menu_scene); break;
                case "quit": Application.Quit(); break;
                case "back": if (_back.Count > 0) { var b = _back.Pop(); CurrentScreen = ""; Show(b); _back.Clear(); } else if (_paused || !InMenuScene) Hide(); break;
                default: Debug.LogWarning("GF_WARN unknown UI action: " + action); break;
            }
        }

        string StartScene()
        {
            if (!string.IsNullOrEmpty(Data.start_scene)) return Data.start_scene;
            for (int i = 0; i < SceneManager.sceneCountInBuildSettings; i++)
            {
                var n = System.IO.Path.GetFileNameWithoutExtension(SceneUtility.GetScenePathByBuildIndex(i));
                if (n != Data.menu_scene) return n;
            }
            return SceneManager.GetActiveScene().name;
        }

        void OnScene(Scene s, LoadSceneMode m)
        {
            if (Instance != this) return;
            if (s.name == Data.menu_scene && Find("main_menu") != null) Show("main_menu"); else Hide();
        }

        void BuildHud()
        {
            if (_hudLayer == null) return;
            _hudLayer.Clear(); _hud.Clear();
            foreach (var h in Data.hud ?? new GFUiHud[0])
            {
                var l = new Label("");
                l.pickingMode = PickingMode.Ignore;
                l.style.position = Position.Absolute;
                l.style.fontSize = Size(h.size > 0 ? h.size : Data.font_size * 0.9f);
                l.style.color = Col(Data.text, Color.white);
                l.style.unityTextOutlineWidth = 0.15f; l.style.unityTextOutlineColor = new Color(0, 0, 0, 0.8f);
                var c = h.corner ?? "top_left";
                if (c.Contains("top")) l.style.top = 18; if (c.Contains("bottom")) l.style.bottom = 18;
                if (c.Contains("left")) l.style.left = 24; else if (c.Contains("right")) l.style.right = 24; else { l.style.left = 0; l.style.right = 0; l.style.unityTextAlign = TextAnchor.MiddleCenter; }
                _hudLayer.Add(l); _hud.Add((l, h));
            }
            UpdateHud();
        }

        static readonly Regex VarRx = new Regex("\\\\{([A-Za-z_][A-Za-z0-9_]*)\\\\}");
        void UpdateHud()
        {
            foreach (var (label, h) in _hud)
            {
                bool vis = string.IsNullOrEmpty(h.visible_if) || GFExpr.Check(h.visible_if);
                label.style.display = vis ? DisplayStyle.Flex : DisplayStyle.None;
                if (!vis) continue;
                label.text = VarRx.Replace(T(h.text), mt =>
                {
                    if (!GFState.Vars.TryGetValue(mt.Groups[1].Value, out var v)) return "0";
                    if (v is bool bv) return bv ? "1" : "0";
                    if (v is string sv) return sv;
                    var d = GFExpr.ToNum(v);
                    return Math.Abs(d - Math.Round(d)) < 1e-9 ? ((long)Math.Round(d)).ToString(CultureInfo.InvariantCulture) : d.ToString("0.##", CultureInfo.InvariantCulture);
                });
            }
        }

        void Update()
        {
            if (Instance != this || _root == null) return;
            _hudLayer.style.display = string.IsNullOrEmpty(CurrentScreen) && GFCutscene.Playing == null && !InMenuScene ? DisplayStyle.Flex : DisplayStyle.None;
            _hudTimer -= Time.unscaledDeltaTime;
            if (_hudTimer <= 0) { _hudTimer = 0.2f; UpdateHud(); }
            if (GFInput.Down(KeyCode.Escape) && !InMenuScene && GFCutscene.Playing == null && !(GFDialogueBox.Instance && GFDialogueBox.Instance.IsActive))
            {
                if (_paused) Hide();
                else if (Find("pause") != null) { Show("pause"); _paused = true; Time.timeScale = 0f; }
            }
        }
    }
}
`;

export const UNITY_PLAYTEST = `// Game Forge playtest driver (generated). Runs only when the player is started with -gfPlaytest <plan.json>:
// replays the plan's steps (keys, walking, dialogue choices, UI screens, cutscenes), takes screenshots, probes values,
// profiles frames and writes report.json next to the screenshots, then quits.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using Unity.Profiling;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace GameForge
{
    [Serializable] public class GFPlanVar { public string key; public string type; public string value; }
    [Serializable] public class GFStep { public string op; public string key; public int frames; public string target; public float[] pos; public float stop_distance = 1.2f; public int n; public string name; public string expr; public GFPlanVar[] vars; public int after; public int max_frames = 900; }
    [Serializable] public class GFPlan { public string scene; public string outDir; public float timeout_s = 600f; public GFStep[] steps; }
    [Serializable] public class GFProbeResult { public string expr; public string value; }
    [Serializable] public class GFProfileSample { public string label; public float avg_ms; public float worst_ms; public float fps; public long draw_calls; public long setpass_calls; public long primitives; public long texture_mem_mb; public long used_mem_mb; public int objects; }
    [Serializable] public class GFReport
    {
        public bool ok = true; public string scene;
        public List<string> errors = new List<string>(), failures = new List<string>(), screenshots = new List<string>(), cutscenes = new List<string>(), notes = new List<string>();
        public List<GFProbeResult> probes = new List<GFProbeResult>();
        public List<GFProfileSample> profile = new List<GFProfileSample>();
    }

    public class GFPlaytest : MonoBehaviour
    {
        GFPlan _plan; readonly GFReport _r = new GFReport(); string _out;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.BeforeSceneLoad)]
        static void Boot()
        {
            var a = Environment.GetCommandLineArgs();
            int i = Array.IndexOf(a, "-gfPlaytest");
            if (i < 0 || i + 1 >= a.Length) return;
            Application.runInBackground = true; // the window is not focused when an agent starts the run
            // steps count frames at 60 FPS (as in Godot): without vsync a background window runs at hundreds of FPS
            QualitySettings.vSyncCount = 0; Application.targetFrameRate = 60;
            var go = new GameObject("GFPlaytest");
            DontDestroyOnLoad(go);
            var d = go.AddComponent<GFPlaytest>();
            d._plan = JsonUtility.FromJson<GFPlan>(File.ReadAllText(a[i + 1]));
            d._out = d._plan.outDir;
            Application.logMessageReceived += d.OnLog;
        }

        void OnLog(string msg, string stack, LogType t)
        {
            if (t == LogType.Error || t == LogType.Exception || t == LogType.Assert) _r.errors.Add(msg.Length > 400 ? msg.Substring(0, 400) : msg);
        }

        IEnumerator Start()
        {
            Directory.CreateDirectory(_out);
            GFCutscene.Finished += id => _r.cutscenes.Add(id);
            if (!string.IsNullOrEmpty(_plan.scene) && SceneManager.GetActiveScene().name != _plan.scene) SceneManager.LoadScene(_plan.scene);
            // the first frames of a new window are not presented yet (black screenshots): wait for it to settle
            while (Time.frameCount < 60 || Time.realtimeSinceStartup < 3f) yield return null;
            _r.scene = SceneManager.GetActiveScene().name;
            foreach (var s in _plan.steps ?? new GFStep[0])
            {
                IEnumerator e = null;
                try { e = Run(s); } catch (Exception ex) { Fail(s.op + ": " + ex.Message); }
                if (e != null) while (true)
                {
                    object cur;
                    try { if (!e.MoveNext()) break; cur = e.Current; } catch (Exception ex) { Fail(s.op + ": " + ex.Message); break; }
                    yield return cur;
                }
            }
            Finish();
        }

        void Fail(string m) { _r.failures.Add(m); }

        bool _written;
        void Finish()
        {
            if (_written) return;
            _written = true;
            _r.ok = _r.errors.Count == 0 && _r.failures.Count == 0;
            File.WriteAllText(Path.Combine(_out, "report.json"), JsonUtility.ToJson(_r, true));
            Debug.Log("GF_PLAYTEST_DONE");
            Application.Quit();
        }

        // watchdog: a stuck step still produces a report
        void Update()
        {
            if (!_written && Time.realtimeSinceStartup > _plan.timeout_s) { Fail("playtest watchdog: steps did not finish in " + _plan.timeout_s + " s"); Finish(); }
        }

        static KeyCode Key(string k)
        {
            if (string.IsNullOrEmpty(k)) return KeyCode.None;
            switch (k.ToLowerInvariant())
            {
                case "shift": return KeyCode.LeftShift; case "ctrl": case "control": return KeyCode.LeftControl;
                case "esc": return KeyCode.Escape; case "enter": return KeyCode.Return;
                case "up": return KeyCode.UpArrow; case "down": return KeyCode.DownArrow; case "left": return KeyCode.LeftArrow; case "right": return KeyCode.RightArrow;
                case "interact": return KeyCode.E; case "jump": return KeyCode.Space; case "pause": return KeyCode.Escape;
            }
            return Enum.TryParse<KeyCode>(k, true, out var kc) ? kc : KeyCode.None;
        }

        static Transform FindNode(string name)
        {
            Transform best = null;
            foreach (var t in FindObjectsByType<Transform>(FindObjectsSortMode.None))
                if (string.Equals(t.name, name, StringComparison.OrdinalIgnoreCase)) { if (best == null || t.gameObject.activeInHierarchy) best = t; }
            return best;
        }

        static float Radius(Transform t)
        {
            bool any = false; var b = new Bounds(t.position, Vector3.zero);
            foreach (var r in t.GetComponentsInChildren<Renderer>())
            {
                if (r is ParticleSystemRenderer) continue;
                if (!any) { b = r.bounds; any = true; } else b.Encapsulate(r.bounds);
            }
            if (!any) return 0.4f;
            return Mathf.Min(12f, Mathf.Max(b.extents.x, b.extents.z));
        }

        Vector3? Target(GFStep s)
        {
            if (s.pos != null && s.pos.Length == 3) return new Vector3(s.pos[0], s.pos[1], s.pos[2]);
            var n = FindNode(s.target);
            if (n == null) { Fail(s.op + ": node not found: " + s.target); return null; }
            return n.position;
        }

        static void Teleport(GFPlayer p, Vector3 pos)
        {
            var cc = p.GetComponent<CharacterController>();
            if (cc) cc.enabled = false;
            p.transform.position = pos;
            if (cc) cc.enabled = true;
        }

        IEnumerator Frames(int n) { for (int i = 0; i < Mathf.Max(1, n); i++) yield return null; }

        IEnumerator Run(GFStep s)
        {
            var player = FindAnyObjectByType<GFPlayer>();
            switch (s.op)
            {
                case "wait": yield return Frames(s.frames); break;
                case "hold":
                {
                    var k = Key(s.key); if (k == KeyCode.None) { Fail("hold: unknown key " + s.key); break; }
                    GFInput.VirtualHeld.Add(k); yield return Frames(s.frames > 0 ? s.frames : 30); GFInput.VirtualHeld.Remove(k); break;
                }
                case "tap": case "action":
                {
                    var k = Key(s.key); if (k == KeyCode.None) { Fail(s.op + ": unknown key " + s.key); break; }
                    GFInput.VirtualDown.Add(k); GFInput.VirtualHeld.Add(k); yield return null; GFInput.VirtualDown.Remove(k);
                    yield return Frames(s.frames > 0 ? s.frames : 2); GFInput.VirtualHeld.Remove(k); break;
                }
                case "walk_to":
                {
                    if (player == null) { Fail("walk_to: no GFPlayer in the scene"); break; }
                    var tp = Target(s); if (!tp.HasValue) break;
                    var node = string.IsNullOrEmpty(s.target) ? null : FindNode(s.target);
                    float reach = (node ? Radius(node) : 0f) + s.stop_distance;
                    var from = player.transform.position - tp.Value; from.y = 0;
                    var stand = tp.Value + (from.sqrMagnitude > 1e-4f ? from.normalized : Vector3.back) * reach; stand.y = player.transform.position.y;
                    player.autoTarget = stand;
                    int f = 0;
                    while (player.autoTarget.HasValue && f++ < s.max_frames) yield return null;
                    if (player.autoTarget.HasValue) { player.autoTarget = null; _r.notes.Add("walk_to " + (s.target ?? "point") + ": path blocked, teleported"); Teleport(player, stand); }
                    player.Face(tp.Value); yield return Frames(3); break;
                }
                case "teleport":
                    if (player == null) { Fail("teleport: no GFPlayer"); break; }
                    { var tp = Target(s); if (tp.HasValue) Teleport(player, tp.Value); }
                    yield return Frames(2); break;
                case "look_at":
                    if (player == null) { Fail("look_at: no GFPlayer"); break; }
                    { var tp = Target(s); if (tp.HasValue) player.Face(tp.Value); }
                    yield return Frames(3); break;
                case "choose":
                    if (GFDialogueBox.Instance == null || !GFDialogueBox.Instance.IsActive) { Fail("choose: no dialogue open"); break; }
                    GFDialogueBox.Instance.PickChoice(s.n); yield return Frames(10); break;
                case "advance":
                    if (GFDialogueBox.Instance) GFDialogueBox.Instance.Advance(); yield return Frames(10); break;
                case "set":
                    foreach (var v in s.vars ?? new GFPlanVar[0])
                        GFState.Vars[v.key] = v.type == "b" ? (object)(v.value == "true") : v.type == "s" ? (object)v.value : double.Parse(v.value, CultureInfo.InvariantCulture);
                    yield return null; break;
                case "screenshot":
                {
                    var file = Path.Combine(_out, (string.IsNullOrEmpty(s.name) ? "shot" + _r.screenshots.Count : s.name) + ".png");
                    if (File.Exists(file)) File.Delete(file);
                    ScreenCapture.CaptureScreenshot(file); // written at the end of the frame, UI included
                    int w = 0;
                    while (!File.Exists(file) && w++ < 120) yield return null;
                    for (int k = 0; k < 3; k++) yield return null; // let the file finish writing
                    if (File.Exists(file)) _r.screenshots.Add(file); else Fail("screenshot not written: " + file);
                    break;
                }
                case "probe": _r.probes.Add(new GFProbeResult { expr = s.expr, value = Probe(s.expr) }); yield return null; break;
                case "ui":
                    if (GFUi.Instance == null) { Fail("ui: no GFUi (run ui_build)"); break; }
                    if (string.IsNullOrEmpty(s.name) || s.name == "hide") GFUi.Instance.Hide(); else GFUi.Instance.Show(s.name);
                    yield return Frames(4); break;
                case "ui_action":
                    if (GFUi.Instance == null) { Fail("ui_action: no GFUi"); break; }
                    GFUi.Instance.Do(s.name); yield return Frames(s.frames > 0 ? s.frames : 20); break;
                case "cutscene":
                {
                    var c = GFCutscene.Find(s.name);
                    if (c == null) { Fail("cutscene not found: " + s.name); break; }
                    c.Play(); yield return Frames(s.after > 0 ? s.after : 1); break;
                }
                case "profile": yield return Profile(s.frames > 0 ? s.frames : 300, s.name); break;
                default: Fail("unknown step " + s.op + " (Unity playtest supports wait, hold, tap, action, walk_to, teleport, look_at, choose, advance, set, screenshot, probe, ui, ui_action, cutscene, profile)"); break;
            }
        }

        string Probe(string e)
        {
            if (string.IsNullOrEmpty(e)) return "";
            var box = GFDialogueBox.Instance;
            var player = FindAnyObjectByType<GFPlayer>();
            switch (e)
            {
                case "dialogue_text()": case "dialogue_text": return box && box.IsActive ? box.Dialogue.Text() : "";
                case "dialogue_active": return (box && box.IsActive).ToString();
                case "scene": return SceneManager.GetActiveScene().name;
                case "player_position": case "player().position": return player ? player.transform.position.ToString("F2") : "";
                case "ui_screen": return GFUi.Instance ? GFUi.Instance.CurrentScreen : "";
                case "cutscene_playing": return GFCutscene.Playing ? GFCutscene.Playing.id : "";
                case "fps": return (1f / Mathf.Max(1e-4f, Time.smoothDeltaTime)).ToString("F0", CultureInfo.InvariantCulture);
                case "save_exists": return GFSave.Exists.ToString();
            }
            if (e.StartsWith("var:")) return GFState.Vars.TryGetValue(e.Substring(4), out var v) ? Convert.ToString(v, CultureInfo.InvariantCulture) : "";
            if (e.StartsWith("exists:")) return (FindNode(e.Substring(7)) != null).ToString();
            try { return Convert.ToString(GFExpr.Eval(e), CultureInfo.InvariantCulture); } catch (Exception ex) { return "error: " + ex.Message; }
        }

        IEnumerator Profile(int frames, string label)
        {
            var dc = ProfilerRecorder.StartNew(ProfilerCategory.Render, "Draw Calls Count");
            var bt = ProfilerRecorder.StartNew(ProfilerCategory.Render, "Batches Count");
            var sp = ProfilerRecorder.StartNew(ProfilerCategory.Render, "SetPass Calls Count");
            var tri = ProfilerRecorder.StartNew(ProfilerCategory.Render, "Triangles Count");
            var tex = ProfilerRecorder.StartNew(ProfilerCategory.Memory, "Texture Memory");
            var mem = ProfilerRecorder.StartNew(ProfilerCategory.Memory, "System Used Memory");
            float sum = 0, worst = 0; long dcs = 0, bts = 0, sps = 0, tris = 0; int n = 0;
            for (int i = 0; i < frames; i++)
            {
                yield return null;
                float ms = Time.unscaledDeltaTime * 1000f;
                if (i < 5) continue; // skip the first frames after a change
                sum += ms; worst = Mathf.Max(worst, ms); n++;
                dcs += dc.LastValue; bts += bt.LastValue; sps += sp.LastValue; tris += tri.LastValue;
            }
            n = Mathf.Max(1, n);
            if (dcs == 0) dcs = bts; // some backends only fill the batch counter
            _r.profile.Add(new GFProfileSample
            {
                label = string.IsNullOrEmpty(label) ? "sample" + _r.profile.Count : label,
                avg_ms = sum / n, worst_ms = worst, fps = 1000f / Mathf.Max(0.01f, sum / n),
                draw_calls = dcs / n, setpass_calls = sps / n, primitives = tris / n,
                texture_mem_mb = tex.LastValue / (1024 * 1024), used_mem_mb = mem.LastValue / (1024 * 1024),
                objects = FindObjectsByType<Transform>(FindObjectsSortMode.None).Length,
            });
            if (dcs == 0 && sps == 0) _r.notes.Add("render counters returned 0: they need a development build (engine_playtest builds one)");
            else if (dcs == 0) _r.notes.Add("this Unity player does not publish draw calls or batches; judge render cost by setpass_calls and primitives");
            dc.Dispose(); bt.Dispose(); sp.Dispose(); tri.Dispose(); tex.Dispose(); mem.Dispose();
        }
    }
}
`;

export const UNITY_STUDIO_EDITOR = `// Game Forge studio editor tools (generated, editor only): lighting and post-processing, particle effects,
// cutscenes, ambience, colliders and audio buses for scene_build; the menu scene for ui_build.
#if UNITY_EDITOR
using System;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.UIElements;

namespace GameForge.EditorTools
{
    [Serializable] public class XLighting
    {
        public bool set; public string tonemap = "agx"; public float exposure = 1f;
        public string background_color; public string sky_top = "#3b5a8c", sky_horizon = "#c9d3dc", sky_ground = "#4a4038"; public float sky_energy = 1f;
        public bool sun_enabled = true; public string sun_color = "#fff4e0"; public float sun_energy = 1.2f, sun_pitch = -50f, sun_yaw = 35f; public bool sun_shadows = true;
        public string ambient_color; public float ambient_energy = 1f;
        public float glow_intensity, glow_bloom, glow_threshold = 1f;
        public bool fog; public string fog_color = "#c0c8d0"; public float fog_density = 0.01f;
        public float brightness = 1f, contrast = 1f, saturation = 1f, vignette = 0.2f;
    }
    [Serializable] public class XVfx { public string name; public string preset; public float[] position; public float[] rotation; public float intensity = 1f, size_scale = 1f; public string color; public int amount; public float lifetime; public float[] box; public bool light = true; public float light_energy = -1f; }
    [Serializable] public class XShot { public float[] from_pos, from_look, to_pos, to_look; public bool has_to; public float duration = 3f, fov; public bool linear; public GameForge.GFText[] caption; public string dialogue; public bool wait_dialogue; public string sound; public float fade_in, fade_out; public string anim_node, anim_name; }
    [Serializable] public class XCut { public string id; public string trigger = "manual"; public float[] position; public float area_radius = 3f; public string event_name; public bool once = true, letterbox = true; public XShot[] shots; }
    [Serializable] public class XAmb { public string sound; public float[] position; public bool has_position; public float volume_db = -6f, unit_size = 4f, max_distance = 40f; }
    [Serializable] public class XCol { public string name; public float[] position; public float[] size; public float rotation_y; }
    [Serializable] public class XStudio { public XLighting lighting; public XVfx[] vfx; public XCut[] cutscenes; public XAmb[] ambience; public XCol[] colliders; }

    public static class GFStudioBuilder
    {
        const string Gen = "Assets/GameForge/Generated";
        public const string PanelPath = "Assets/GameForge/UI/GFPanel.asset";

        static Color Col(string hex, Color d) => !string.IsNullOrEmpty(hex) && ColorUtility.TryParseHtmlString(hex, out var c) ? c : d;
        static Vector3 V(float[] a, Vector3 d) => a != null && a.Length == 3 ? new Vector3(a[0], a[1], a[2]) : d;
        static bool Urp => GraphicsSettings.defaultRenderPipeline != null;

        /// <summary>Called by GFSceneBuilder before the scene is saved.</summary>
        public static void Apply(string studioJson, string sceneName)
        {
            if (string.IsNullOrEmpty(studioJson) || !File.Exists(studioJson)) { AddUi(); return; }
            var x = JsonUtility.FromJson<XStudio>(File.ReadAllText(studioJson));
            if (x.lighting != null && x.lighting.set) Lighting(x.lighting, sceneName);
            foreach (var v in x.vfx ?? new XVfx[0]) Vfx(v);
            foreach (var c in x.cutscenes ?? new XCut[0]) Cutscene(c);
            foreach (var a in x.ambience ?? new XAmb[0]) Ambience(a);
            foreach (var c in x.colliders ?? new XCol[0])
            {
                var go = new GameObject(string.IsNullOrEmpty(c.name) ? "Collider" : c.name);
                go.transform.position = V(c.position, Vector3.zero);
                go.transform.rotation = Quaternion.Euler(0, c.rotation_y, 0);
                var bc = go.AddComponent<BoxCollider>(); bc.size = V(c.size, Vector3.one); bc.center = new Vector3(0, bc.size.y / 2f, 0);
                go.isStatic = true;
            }
            AddUi();
        }

        // ------------------------------------------------------------ lighting
        static void Lighting(XLighting l, string sceneName)
        {
            var cam = Camera.main;
            Directory.CreateDirectory(Gen);
            var sunLight = RenderSettings.sun;
            if (sunLight == null) { var sg = GameObject.Find("Sun"); if (sg) sunLight = sg.GetComponent<Light>(); }
            // Godot pitch is negative below the horizon (-10 low sun, -90 overhead); Unity rotates the light down by +pitch.
            var sunRot = Quaternion.Euler(-l.sun_pitch, 180f - l.sun_yaw, 0);
            if (sunLight)
            {
                sunLight.gameObject.SetActive(l.sun_enabled);
                sunLight.color = Col(l.sun_color, Color.white);
                sunLight.intensity = l.sun_energy;
                sunLight.shadows = l.sun_shadows ? LightShadows.Soft : LightShadows.None;
                sunLight.transform.rotation = sunRot;
            }
            Color top = Col(l.sky_top, new Color(0.23f, 0.35f, 0.55f)), hor = Col(l.sky_horizon, new Color(0.79f, 0.83f, 0.86f)), gnd = Col(l.sky_ground, new Color(0.29f, 0.25f, 0.22f));
            if (!string.IsNullOrEmpty(l.background_color))
            {
                RenderSettings.skybox = null;
                if (cam) { cam.clearFlags = CameraClearFlags.SolidColor; cam.backgroundColor = Col(l.background_color, Color.black); }
            }
            else
            {
                var sh = Shader.Find("GameForge/SkyGradient");
                if (sh != null)
                {
                    var p = Gen + "/Sky_" + sceneName + ".mat";
                    var m = AssetDatabase.LoadAssetAtPath<Material>(p);
                    if (m == null) { m = new Material(sh); AssetDatabase.CreateAsset(m, p); }
                    m.shader = sh;
                    m.SetColor("_Top", top); m.SetColor("_Horizon", hor); m.SetColor("_Ground", gnd); m.SetFloat("_Energy", l.sky_energy);
                    m.SetColor("_SunColor", l.sun_enabled ? Col(l.sun_color, Color.white) * Mathf.Min(1f, l.sun_energy) : Color.black);
                    m.SetVector("_SunDir", -(sunRot * Vector3.forward));
                    EditorUtility.SetDirty(m);
                    RenderSettings.skybox = m;
                }
                if (cam) cam.clearFlags = CameraClearFlags.Skybox;
            }
            if (!string.IsNullOrEmpty(l.ambient_color))
            {
                RenderSettings.ambientMode = AmbientMode.Flat;
                RenderSettings.ambientLight = Col(l.ambient_color, Color.gray) * l.ambient_energy;
            }
            else
            {
                RenderSettings.ambientMode = AmbientMode.Trilight;
                RenderSettings.ambientSkyColor = top * l.ambient_energy * l.sky_energy;
                RenderSettings.ambientEquatorColor = hor * l.ambient_energy * l.sky_energy * 0.8f;
                RenderSettings.ambientGroundColor = gnd * l.ambient_energy * 0.6f;
            }
            RenderSettings.fog = l.fog;
            if (l.fog) { RenderSettings.fogMode = FogMode.ExponentialSquared; RenderSettings.fogDensity = l.fog_density; RenderSettings.fogColor = Col(l.fog_color, hor); }
            if (cam == null) return;
            cam.allowHDR = true;
            if (Urp) { Debug.LogWarning("GF_WARN URP project: sun, sky, ambient and fog applied; post-processing (tonemap, bloom, grading) needs a URP Volume and was not applied"); return; }
            var post = cam.GetComponent<GameForge.GFPost>() ?? cam.gameObject.AddComponent<GameForge.GFPost>();
            var ps = Shader.Find("Hidden/GameForge/Post");
            if (ps == null) { Debug.LogWarning("GF_WARN post shader missing"); return; }
            var mp = Gen + "/GFPost.mat";
            var mat = AssetDatabase.LoadAssetAtPath<Material>(mp);
            if (mat == null) { mat = new Material(ps); AssetDatabase.CreateAsset(mat, mp); }
            post.material = mat;
            post.tonemap = l.tonemap == "linear" ? 0 : l.tonemap == "reinhard" ? 1 : 2;
            post.exposure = l.exposure; post.brightness = l.brightness; post.contrast = l.contrast; post.saturation = l.saturation; post.vignette = l.vignette;
            post.bloom = l.glow_intensity * (0.25f + l.glow_bloom * 4f); post.bloomThreshold = l.glow_threshold;
        }

        // ------------------------------------------------------------ particles
        struct P { public float rate, life, speed, size, sizeEnd, gravity, noise, stretch; public Color c0, c1; public bool add; public string shape; public float radius, angle; public Vector3 box; public bool down; public Color light; public float lightEnergy; public bool spin; }

        static P Preset(string n)
        {
            var w = Color.white;
            switch (n)
            {
                case "steam": return new P { rate = 12, life = 2.5f, speed = 0.4f, size = 0.35f, sizeEnd = 1.3f, gravity = -0.05f, noise = 0.3f, c0 = new Color(1, 1, 1, 0.35f), c1 = new Color(1, 1, 1, 0), shape = "cone", radius = 0.05f, angle = 10 };
                case "smoke": return new P { rate = 10, life = 4f, speed = 0.6f, size = 0.6f, sizeEnd = 2.4f, gravity = -0.03f, noise = 0.3f, c0 = new Color(0.35f, 0.35f, 0.35f, 0.45f), c1 = new Color(0.25f, 0.25f, 0.25f, 0), shape = "cone", radius = 0.2f, angle = 12 };
                case "fire": return new P { rate = 40, life = 0.8f, speed = 1.2f, size = 0.5f, sizeEnd = 0.1f, gravity = -0.2f, noise = 0.4f, c0 = new Color(1f, 0.6f, 0.2f, 0.9f), c1 = new Color(0.8f, 0.15f, 0.05f, 0), add = true, shape = "cone", radius = 0.25f, angle = 8, light = new Color(1f, 0.6f, 0.3f), lightEnergy = 2.5f };
                case "embers": return new P { rate = 8, life = 2.5f, speed = 1f, size = 0.04f, sizeEnd = 0.02f, gravity = -0.1f, noise = 0.8f, c0 = new Color(1f, 0.55f, 0.2f, 1f), c1 = new Color(1f, 0.3f, 0.1f, 0), add = true, shape = "cone", radius = 0.3f, angle = 20 };
                case "sparks": return new P { rate = 25, life = 0.6f, speed = 4f, size = 0.03f, sizeEnd = 0.01f, gravity = 1f, stretch = 3, c0 = new Color(1f, 0.85f, 0.4f, 1f), c1 = new Color(1f, 0.5f, 0.1f, 0), add = true, shape = "cone", radius = 0.02f, angle = 35 };
                case "rain": return new P { rate = 600, life = 1.2f, speed = 12f, size = 0.025f, sizeEnd = 0.025f, gravity = 0.5f, stretch = 6, c0 = new Color(0.75f, 0.82f, 0.95f, 0.4f), c1 = new Color(0.75f, 0.82f, 0.95f, 0.3f), shape = "box", box = new Vector3(10, 0.1f, 10), down = true };
                case "snow": return new P { rate = 200, life = 6f, speed = 1f, size = 0.06f, sizeEnd = 0.06f, gravity = 0.05f, noise = 0.5f, c0 = new Color(1, 1, 1, 0.9f), c1 = new Color(1, 1, 1, 0.6f), shape = "box", box = new Vector3(10, 0.1f, 10), down = true };
                case "dust": return new P { rate = 15, life = 6f, speed = 0.05f, size = 0.02f, sizeEnd = 0.02f, noise = 0.2f, c0 = new Color(1f, 0.95f, 0.85f, 0.5f), c1 = new Color(1f, 0.95f, 0.85f, 0), add = true, shape = "box", box = new Vector3(3, 2, 3) };
                case "fireflies": return new P { rate = 6, life = 5f, speed = 0.2f, size = 0.06f, sizeEnd = 0.04f, noise = 1f, c0 = new Color(0.85f, 1f, 0.4f, 1f), c1 = new Color(0.6f, 1f, 0.3f, 0), add = true, shape = "box", box = new Vector3(5, 1.5f, 5) };
                case "mist": return new P { rate = 4, life = 8f, speed = 0.1f, size = 3f, sizeEnd = 5f, noise = 0.1f, c0 = new Color(1, 1, 1, 0.12f), c1 = new Color(1, 1, 1, 0), shape = "box", box = new Vector3(8, 0.3f, 8) };
                case "splash": return new P { rate = 20, life = 0.6f, speed = 2.5f, size = 0.05f, sizeEnd = 0.02f, gravity = 1.5f, c0 = new Color(0.85f, 0.92f, 1f, 0.7f), c1 = new Color(0.85f, 0.92f, 1f, 0), shape = "cone", radius = 0.1f, angle = 30 };
                case "magic": return new P { rate = 30, life = 1.5f, speed = 0.5f, size = 0.08f, sizeEnd = 0.02f, noise = 1.2f, c0 = new Color(0.7f, 0.45f, 1f, 1f), c1 = new Color(0.4f, 0.7f, 1f, 0), add = true, shape = "sphere", radius = 0.4f, light = new Color(0.65f, 0.5f, 1f), lightEnergy = 1.5f };
                case "drips": return new P { rate = 3, life = 1f, speed = 0f, size = 0.04f, sizeEnd = 0.04f, gravity = 1f, stretch = 2, c0 = new Color(0.8f, 0.88f, 1f, 0.8f), c1 = new Color(0.8f, 0.88f, 1f, 0.6f), shape = "box", box = new Vector3(0.3f, 0.01f, 0.3f) };
                case "leaves": return new P { rate = 4, life = 7f, speed = 0.5f, size = 0.12f, sizeEnd = 0.12f, gravity = 0.1f, noise = 0.6f, c0 = new Color(0.75f, 0.45f, 0.15f, 1f), c1 = new Color(0.55f, 0.3f, 0.1f, 0.8f), shape = "box", box = new Vector3(6, 0.1f, 6), down = true, spin = true };
            }
            return new P { rate = 10, life = 2, speed = 0.5f, size = 0.2f, sizeEnd = 0.2f, c0 = w, c1 = new Color(1, 1, 1, 0), shape = "cone", radius = 0.1f, angle = 15 };
        }

        static Texture2D SoftTexture()
        {
            Directory.CreateDirectory(Gen);
            var p = Gen + "/GF_particle_soft.png";
            if (!File.Exists(p))
            {
                var t = new Texture2D(64, 64, TextureFormat.RGBA32, false);
                for (int y = 0; y < 64; y++) for (int x = 0; x < 64; x++)
                {
                    float d = Vector2.Distance(new Vector2(x + 0.5f, y + 0.5f), new Vector2(32, 32)) / 32f;
                    float a = Mathf.Clamp01(1f - d); a = a * a * (3 - 2 * a);
                    t.SetPixel(x, y, new Color(1, 1, 1, a));
                }
                File.WriteAllBytes(p, t.EncodeToPNG());
                AssetDatabase.ImportAsset(p);
                if (AssetImporter.GetAtPath(p) is TextureImporter ti) { ti.alphaIsTransparency = true; ti.wrapMode = TextureWrapMode.Clamp; ti.mipmapEnabled = true; ti.SaveAndReimport(); }
            }
            return AssetDatabase.LoadAssetAtPath<Texture2D>(p);
        }

        static Material ParticleMat(bool additive)
        {
            var p = Gen + (additive ? "/M_particles_add.mat" : "/M_particles_alpha.mat");
            var m = AssetDatabase.LoadAssetAtPath<Material>(p);
            if (m != null) return m;
            Shader sh = Urp ? Shader.Find("Universal Render Pipeline/Particles/Unlit") : Shader.Find(additive ? "Legacy Shaders/Particles/Additive" : "Legacy Shaders/Particles/Alpha Blended");
            if (sh == null) sh = Shader.Find("Particles/Standard Unlit");
            m = new Material(sh);
            var tex = SoftTexture();
            m.mainTexture = tex;
            if (m.HasProperty("_BaseMap")) m.SetTexture("_BaseMap", tex);
            if (m.HasProperty("_TintColor")) m.SetColor("_TintColor", new Color(0.5f, 0.5f, 0.5f, 0.5f));
            if (Urp && m.HasProperty("_Surface")) { m.SetFloat("_Surface", 1); m.SetFloat("_Blend", additive ? 2 : 0); m.renderQueue = 3000; }
            AssetDatabase.CreateAsset(m, p);
            return m;
        }

        static void Vfx(XVfx v)
        {
            var p = Preset(v.preset);
            var go = new GameObject(string.IsNullOrEmpty(v.name) ? "VFX_" + v.preset : v.name);
            go.transform.position = V(v.position, Vector3.zero);
            if (v.rotation != null && v.rotation.Length == 3) go.transform.rotation = Quaternion.Euler(v.rotation[0], v.rotation[1], v.rotation[2]);
            var ps = go.AddComponent<ParticleSystem>();
            ps.Stop(true, ParticleSystemStopBehavior.StopEmittingAndClear);
            var main = ps.main;
            float life = v.lifetime > 0 ? v.lifetime : p.life;
            main.duration = 5f; main.loop = true; main.prewarm = true;
            main.startLifetime = new ParticleSystem.MinMaxCurve(life * 0.7f, life);
            main.startSpeed = new ParticleSystem.MinMaxCurve(p.speed * 0.7f, p.speed * 1.2f);
            main.startSize = new ParticleSystem.MinMaxCurve(p.size * v.size_scale * 0.8f, p.size * v.size_scale * 1.2f);
            var c0 = p.c0; var c1 = p.c1;
            if (!string.IsNullOrEmpty(v.color) && ColorUtility.TryParseHtmlString(v.color, out var tint)) { c0 = new Color(tint.r, tint.g, tint.b, c0.a); c1 = new Color(tint.r * 0.8f, tint.g * 0.8f, tint.b * 0.8f, c1.a); }
            main.startColor = c0;
            main.gravityModifier = p.gravity;
            main.simulationSpace = ParticleSystemSimulationSpace.World;
            if (p.spin) main.startRotation = new ParticleSystem.MinMaxCurve(0, Mathf.PI * 2);
            float rate = (v.amount > 0 ? v.amount / Mathf.Max(0.1f, life) : p.rate) * Mathf.Max(0.05f, v.intensity);
            main.maxParticles = Mathf.Max(50, Mathf.CeilToInt(rate * life * 1.5f));
            var em = ps.emission; em.rateOverTime = rate;
            var sh = ps.shape; sh.enabled = true;
            if (p.shape == "box")
            {
                sh.shapeType = ParticleSystemShapeType.Box;
                var half = v.box != null && v.box.Length == 3 ? new Vector3(v.box[0], v.box[1], v.box[2]) : p.box * 0.5f;
                sh.scale = half * 2f;
                if (p.down) sh.rotation = new Vector3(90, 0, 0);
                else sh.rotation = new Vector3(-90, 0, 0);
            }
            else if (p.shape == "sphere") { sh.shapeType = ParticleSystemShapeType.Sphere; sh.radius = p.radius; }
            else { sh.shapeType = ParticleSystemShapeType.Cone; sh.radius = p.radius; sh.angle = p.angle; sh.rotation = new Vector3(-90, 0, 0); }
            var col = ps.colorOverLifetime; col.enabled = true;
            var g = new Gradient();
            g.SetKeys(new[] { new GradientColorKey(c0, 0), new GradientColorKey(c1, 1) }, new[] { new GradientAlphaKey(0, 0), new GradientAlphaKey(c0.a, 0.12f), new GradientAlphaKey(c0.a, 0.6f), new GradientAlphaKey(c1.a, 1) });
            col.color = g;
            var sz = ps.sizeOverLifetime; sz.enabled = true;
            sz.size = new ParticleSystem.MinMaxCurve(1f, AnimationCurve.Linear(0, 1, 1, Mathf.Max(0.05f, p.sizeEnd / Mathf.Max(0.001f, p.size))));
            if (p.noise > 0) { var n = ps.noise; n.enabled = true; n.strength = p.noise; n.frequency = 0.6f; n.scrollSpeed = 0.3f; }
            if (p.spin) { var rol = ps.rotationOverLifetime; rol.enabled = true; rol.z = new ParticleSystem.MinMaxCurve(-1.5f, 1.5f); }
            var r = go.GetComponent<ParticleSystemRenderer>();
            r.sharedMaterial = ParticleMat(p.add);
            r.shadowCastingMode = ShadowCastingMode.Off; r.receiveShadows = false;
            if (p.stretch > 0) { r.renderMode = ParticleSystemRenderMode.Stretch; r.lengthScale = p.stretch; r.velocityScale = 0.02f; }
            ps.Play();
            if (v.light && p.lightEnergy > 0)
            {
                var lg = new GameObject(go.name + "_Light");
                lg.transform.SetParent(go.transform, false);
                lg.transform.localPosition = new Vector3(0, 0.4f, 0);
                var li = lg.AddComponent<Light>(); li.type = LightType.Point; li.color = p.light; li.range = 6f;
                li.intensity = v.light_energy >= 0 ? v.light_energy : p.lightEnergy; li.shadows = LightShadows.Soft;
                lg.AddComponent<GameForge.GFFlicker>().amount = 0.35f;
            }
        }

        // ------------------------------------------------------------ cutscenes, ambience
        static AudioClip Clip(string name, params string[] folders)
        {
            if (string.IsNullOrEmpty(name)) return null;
            if (name.StartsWith("Assets/")) return AssetDatabase.LoadAssetAtPath<AudioClip>(name);
            foreach (var f in folders) foreach (var ext in new[] { ".wav", ".ogg", ".mp3" })
            {
                var c = AssetDatabase.LoadAssetAtPath<AudioClip>("Assets/GameForge/" + f + "/" + name + ext);
                if (c) return c;
            }
            var guid = AssetDatabase.FindAssets(name + " t:AudioClip", new[] { "Assets/GameForge" }).FirstOrDefault();
            return guid != null ? AssetDatabase.LoadAssetAtPath<AudioClip>(AssetDatabase.GUIDToAssetPath(guid)) : null;
        }

        static void Cutscene(XCut c)
        {
            var go = new GameObject("Cutscene_" + c.id);
            go.transform.position = V(c.position, Vector3.zero);
            var cs = go.AddComponent<GameForge.GFCutscene>();
            cs.id = c.id; cs.trigger = c.trigger ?? "manual"; cs.areaRadius = c.area_radius; cs.eventName = c.event_name ?? ""; cs.once = c.once; cs.letterbox = c.letterbox;
            cs.shots = (c.shots ?? new XShot[0]).Select(s =>
            {
                var clip = Clip(s.sound, "SFX", "Ambience", "Music");
                if (!string.IsNullOrEmpty(s.sound) && clip == null) Debug.LogWarning("GF_WARN cutscene sound not found: " + s.sound);
                return new GameForge.GFShot
                {
                    fromPos = V(s.from_pos, Vector3.zero), fromLook = V(s.from_look, Vector3.forward), toPos = V(s.to_pos, Vector3.zero), toLook = V(s.to_look, Vector3.forward), hasTo = s.has_to,
                    duration = s.duration, fov = s.fov, linear = s.linear, caption = s.caption, dialogue = s.dialogue, waitDialogue = s.wait_dialogue,
                    sound = clip, fadeIn = s.fade_in, fadeOut = s.fade_out, animNode = s.anim_node, animName = s.anim_name,
                };
            }).ToArray();
        }

        static void Ambience(XAmb a)
        {
            var clip = Clip(a.sound, "SFX", "Ambience", "Music");
            if (clip == null) { Debug.LogWarning("GF_WARN ambience sound not found: " + a.sound); return; }
            var go = new GameObject("Ambience_" + a.sound);
            go.transform.position = V(a.position, Vector3.zero);
            var src = go.AddComponent<AudioSource>();
            src.clip = clip; src.loop = true; src.playOnAwake = true;
            src.volume = Mathf.Pow(10f, a.volume_db / 20f);
            src.spatialBlend = a.has_position ? 1f : 0f;
            src.minDistance = a.unit_size; src.maxDistance = a.max_distance; src.rolloffMode = AudioRolloffMode.Linear;
            go.AddComponent<GameForge.GFVolume>().bus = GameForge.GFBus.Ambience;
        }

        /// <summary>Music, ambience and dialogue sources follow the volume sliders.</summary>
        public static void TagAudio()
        {
            foreach (var src in UnityEngine.Object.FindObjectsByType<AudioSource>(FindObjectsSortMode.None))
            {
                if (src.GetComponent<GameForge.GFVolume>()) continue;
                var bus = src.gameObject.name == "Music" ? GameForge.GFBus.Music : src.GetComponent<GameForge.GFDialogueBox>() ? GameForge.GFBus.Voices : GameForge.GFBus.Effects;
                src.gameObject.AddComponent<GameForge.GFVolume>().bus = bus;
            }
        }

        // ------------------------------------------------------------ UI
        static void AddUi()
        {
            TagAudio();
            var panel = AssetDatabase.LoadAssetAtPath<PanelSettings>(PanelPath);
            if (panel == null || UnityEngine.Object.FindAnyObjectByType<GameForge.GFUi>()) return;
            var go = new GameObject("GFUi");
            go.AddComponent<UIDocument>().panelSettings = panel;
            go.AddComponent<GameForge.GFUi>().startScreen = "";
        }

        static PanelSettings EnsurePanel()
        {
            Directory.CreateDirectory("Assets/GameForge/UI");
            const string tss = "Assets/GameForge/UI/GFTheme.tss";
            if (!File.Exists(tss)) { File.WriteAllText(tss, "@import url(\\"unity-theme://default\\");\\n"); AssetDatabase.ImportAsset(tss); }
            var theme = AssetDatabase.LoadAssetAtPath<ThemeStyleSheet>(tss);
            var ps = AssetDatabase.LoadAssetAtPath<PanelSettings>(PanelPath);
            if (ps == null) { ps = ScriptableObject.CreateInstance<PanelSettings>(); AssetDatabase.CreateAsset(ps, PanelPath); }
            ps.themeStyleSheet = theme;
            ps.scaleMode = PanelScaleMode.ScaleWithScreenSize;
            ps.referenceResolution = new Vector2Int(1920, 1080);
            ps.screenMatchMode = PanelScreenMatchMode.MatchWidthOrHeight; ps.match = 0.5f;
            ps.sortingOrder = 100;
            EditorUtility.SetDirty(ps);
            if (theme == null) Debug.LogWarning("GF_WARN UI theme not imported; controls use bare styles");
            return ps;
        }

        static string Arg(string name)
        {
            var a = Environment.GetCommandLineArgs();
            int i = Array.IndexOf(a, name);
            return i >= 0 && i + 1 < a.Length ? a[i + 1] : null;
        }

        /// <summary>Unity.exe -batchmode -executeMethod GameForge.EditorTools.GFStudioBuilder.BuildUi -gfMenuScene main_menu [-gfMakeMain]</summary>
        public static void BuildUi()
        {
            try
            {
                AssetDatabase.Refresh();
                var panel = EnsurePanel();
                var menu = Arg("-gfMenuScene") ?? "main_menu";
                bool makeMain = Environment.GetCommandLineArgs().Contains("-gfMakeMain");
                var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
                var camGo = new GameObject("Main Camera"); camGo.tag = "MainCamera";
                var cam = camGo.AddComponent<Camera>(); cam.clearFlags = CameraClearFlags.SolidColor; cam.backgroundColor = Color.black;
                camGo.AddComponent<AudioListener>();
                var ui = new GameObject("GFUi");
                ui.AddComponent<UIDocument>().panelSettings = panel;
                ui.AddComponent<GameForge.GFUi>().startScreen = "main_menu";
                var music = Arg("-gfMenuMusic");
                if (!string.IsNullOrEmpty(music))
                {
                    var clip = Clip(music, "Music");
                    if (clip == null) Debug.LogWarning("GF_WARN menu music not found: " + music);
                    else { var mg = new GameObject("Music"); var src = mg.AddComponent<AudioSource>(); src.clip = clip; src.loop = true; src.playOnAwake = true; src.volume = 0.5f; mg.AddComponent<GameForge.GFVolume>().bus = GameForge.GFBus.Music; }
                }
                Directory.CreateDirectory("Assets/GameForge/Scenes");
                var path = "Assets/GameForge/Scenes/" + menu + ".unity";
                EditorSceneManager.SaveScene(scene, path);
                var list = EditorBuildSettings.scenes.Where(s => s.path != path).ToList();
                if (makeMain) list.Insert(0, new EditorBuildSettingsScene(path, true)); else list.Add(new EditorBuildSettingsScene(path, true));
                EditorBuildSettings.scenes = list.ToArray();
                // pause menu and HUD in every level
                foreach (var g in AssetDatabase.FindAssets("t:Scene", new[] { "Assets/GameForge/Scenes" }))
                {
                    var sp = AssetDatabase.GUIDToAssetPath(g);
                    if (sp == path) continue;
                    var sc = EditorSceneManager.OpenScene(sp, OpenSceneMode.Single);
                    if (UnityEngine.Object.FindAnyObjectByType<GameForge.GFUi>() == null) { AddUi(); EditorSceneManager.SaveScene(sc); }
                }
                AssetDatabase.SaveAssets();
                Debug.Log("GF_UI_OK " + path);
                EditorApplication.Exit(0);
            }
            catch (Exception e) { Debug.LogError("GF_BUILD_FAIL " + e); EditorApplication.Exit(1); }
        }
    }
}
#endif
`;

export const UNITY_BUILD = `using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEngine;
using System.Linq;
namespace GameForge.EditorTools {
  public static class GFBuild {
    // Unity.exe -batchmode -quit -projectPath <p> -executeMethod GameForge.EditorTools.GFBuild.Windows -gfOut <exe> [-gfDevelopment]
    public static void Windows() {
      string outPath = null;
      var args = System.Environment.GetCommandLineArgs();
      for (int i = 0; i < args.Length - 1; i++) if (args[i] == "-gfOut") outPath = args[i + 1];
      bool dev = args.Contains("-gfDevelopment");
      PlayerSettings.runInBackground = true;
      var scenes = EditorBuildSettings.scenes.Where(s => s.enabled).Select(s => s.path).ToArray();
      if (scenes.Length == 0) scenes = AssetDatabase.FindAssets("t:Scene", new[] { "Assets/GameForge/Scenes" }).Select(AssetDatabase.GUIDToAssetPath).ToArray();
      // a playtest may start any Game Forge scene: include them all in development builds
      if (dev) scenes = scenes.Concat(AssetDatabase.FindAssets("t:Scene", new[] { "Assets/GameForge/Scenes" }).Select(AssetDatabase.GUIDToAssetPath)).Distinct().ToArray();
      var report = BuildPipeline.BuildPlayer(new BuildPlayerOptions { scenes = scenes, locationPathName = outPath, target = BuildTarget.StandaloneWindows64, options = dev ? BuildOptions.Development : BuildOptions.None });
      Debug.Log("GF_EXPORT " + report.summary.result + " size=" + report.summary.totalSize + " errors=" + report.summary.totalErrors);
      EditorApplication.Exit(report.summary.result == BuildResult.Succeeded ? 0 : 1);
    }
  }
}
`;

/**
 * Unity serializes a MonoBehaviour in a scene only when its file has the class's name; in the editor a mismatch
 * still works, but the built player reads a corrupted level. Split every MonoBehaviour of a generated source into
 * <Class>.cs (same usings and namespace); the rest stays in the original file.
 */
export function splitMonoBehaviours(src: string, keep = ""): { rest: string; files: Record<string, string> } {
  const ns = /^namespace\s+([\w.]+)\s*\{/m.exec(src);
  if (!ns) return { rest: src, files: {} };
  const head = src.slice(0, ns.index);
  const bodyStart = ns.index + ns[0].length;
  // find the namespace's closing brace and the top-level members, skipping strings, chars and comments
  const spans: { start: number; end: number }[] = [];
  let depth = 1, i = bodyStart, memberStart = -1;
  const isSpace = (c: string) => /\s/.test(c);
  while (i < src.length && depth > 0) {
    const c = src[i], n = src[i + 1];
    if (c === "/" && n === "/") { i = src.indexOf("\n", i); if (i < 0) i = src.length; continue; }
    if (c === "/" && n === "*") { i = src.indexOf("*/", i + 2) + 2; continue; }
    if (c === "@" && n === '"') { i += 2; while (i < src.length) { if (src[i] === '"' && src[i + 1] === '"') { i += 2; continue; } if (src[i] === '"') { i++; break; } i++; } continue; }
    if (c === '"') { i++; while (i < src.length && src[i] !== '"') { if (src[i] === "\\") i++; i++; } i++; continue; }
    if (c === "'") { i++; while (i < src.length && src[i] !== "'") { if (src[i] === "\\") i++; i++; } i++; continue; }
    if (depth === 1 && memberStart < 0 && !isSpace(c) && c !== "}") memberStart = i;
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 1 && memberStart >= 0) { spans.push({ start: memberStart, end: i + 1 }); memberStart = -1; }
      if (depth === 0) break;
    } else if (c === ";" && depth === 1 && memberStart >= 0) { spans.push({ start: memberStart, end: i + 1 }); memberStart = -1; }
    i++;
  }
  const nsEnd = i;
  const files: Record<string, string> = {};
  let rest = src.slice(0, bodyStart);
  let cursor = bodyStart;
  for (const sp of spans) {
    // include the comment lines just above the member
    let start = sp.start;
    const text = src.slice(start, sp.end);
    const m = /^(?:\s*\[[^\]]*\]\s*)*public\s+(?:sealed\s+|abstract\s+)?(?:partial\s+)?class\s+(\w+)\s*:\s*MonoBehaviour\b/.exec(text);
    if (!m || m[1] === keep) continue;
    const before = src.slice(cursor, start);
    const doc = /((?:[ \t]*\/\/\/[^\n]*\n)+)[ \t]*$/.exec(before);
    if (doc) start -= doc[1].length + (before.length - before.lastIndexOf(doc[1]) - doc[1].length);
    rest += src.slice(cursor, start);
    files[m[1]] = `${head}namespace ${ns[1]}\n{\n    ${src.slice(start, sp.end).trim()}\n}\n`;
    cursor = sp.end;
  }
  rest += src.slice(cursor);
  void nsEnd;
  return { rest, files };
}
