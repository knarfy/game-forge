/** Godot runtime for the studio tools: settings/audio buses/pause (GFGame), UI screens (GFUI), particles (GFVfx),
 *  cutscenes (GFCutscene) and facial animation with lip sync (GFFace). Installed into res://addons/gameforge/. */

export const GODOT_GAME = `class_name GFGame
extends CanvasLayer
## Game Forge game services (generated): audio buses, persistent settings, save/load, pause menu and HUD bindings.
## The scene builder adds one to every level; ui_build adds one to the main menu.

const SETTINGS_PATH := "user://settings.cfg"
const SAVE_PATH := "user://save.json"
const BUSES := ["Music", "SFX", "Voice", "Ambience"]
const DEFAULTS := {"master": 1.0, "music": 0.8, "sfx": 1.0, "voice": 1.0, "ambience": 0.9, "language": "", "text_scale": 1.0, "fullscreen": false, "subtitles": true}

static var settings := {}
var _pause_root: Control
var _hud: Control
var _hud_labels := {}
var _flicker := []
var _time := 0.0

static func ensure_buses() -> void:
	for b in BUSES:
		if AudioServer.get_bus_index(b) == -1:
			AudioServer.add_bus()
			var i := AudioServer.bus_count - 1
			AudioServer.set_bus_name(i, b)
			AudioServer.set_bus_send(i, "Master")
	var v := AudioServer.get_bus_index("Voice")
	var has := false
	for k in AudioServer.get_bus_effect_count(v):
		if AudioServer.get_bus_effect(v, k) is AudioEffectSpectrumAnalyzer:
			has = true
	if not has:
		var fx := AudioEffectSpectrumAnalyzer.new()
		fx.buffer_length = 0.1
		AudioServer.add_bus_effect(v, fx, 0)

## 0..1 loudness of what is playing on the Voice bus (drives lip sync).
static func voice_level() -> float:
	var v := AudioServer.get_bus_index("Voice")
	if v == -1:
		return 0.0
	for k in AudioServer.get_bus_effect_count(v):
		if AudioServer.get_bus_effect(v, k) is AudioEffectSpectrumAnalyzer:
			var inst = AudioServer.get_bus_effect_instance(v, k)
			if inst:
				var m: Vector2 = inst.get_magnitude_for_frequency_range(120.0, 4000.0)
				var db := linear_to_db(max(m.length(), 0.00001))
				return clamp((db + 52.0) / 34.0, 0.0, 1.0)
	return 0.0

static func load_settings() -> Dictionary:
	if not settings.is_empty():
		return settings
	settings = DEFAULTS.duplicate()
	var cf := ConfigFile.new()
	if cf.load(SETTINGS_PATH) == OK:
		for k in DEFAULTS:
			settings[k] = cf.get_value("settings", k, DEFAULTS[k])
	return settings

static func save_settings() -> void:
	var cf := ConfigFile.new()
	for k in settings:
		cf.set_value("settings", k, settings[k])
	cf.save(SETTINGS_PATH)

static func apply_settings() -> void:
	ensure_buses()
	var s := load_settings()
	AudioServer.set_bus_volume_db(0, linear_to_db(max(float(s["master"]), 0.0001)))
	for pair in [["Music", "music"], ["SFX", "sfx"], ["Voice", "voice"], ["Ambience", "ambience"]]:
		var i := AudioServer.get_bus_index(pair[0])
		if i != -1:
			AudioServer.set_bus_volume_db(i, linear_to_db(max(float(s[pair[1]]), 0.0001)))
	if String(s["language"]) != "":
		TranslationServer.set_locale(String(s["language"]))
	if not Engine.is_editor_hint() and DisplayServer.get_name() != "headless":
		DisplayServer.window_set_mode(DisplayServer.WINDOW_MODE_FULLSCREEN if s["fullscreen"] else DisplayServer.WINDOW_MODE_WINDOWED)

## Language for dialogue/UI: the player's setting wins over the scene default.
static func preferred_language(scene_default: String = "") -> String:
	var s := load_settings()
	return String(s["language"]) if String(s["language"]) != "" else scene_default

static func text_scale() -> float:
	return float(load_settings().get("text_scale", 1.0))

## res:// path of a sound asset by name (sfx, music or voice folders; ogg, wav or mp3), "" if missing.
static func find_sound(name: String) -> String:
	if name.begins_with("res://"):
		return name if ResourceLoader.exists(name) else ""
	for d in ["sfx", "sfx/ambience", "music"]:
		for ext in ["ogg", "wav", "mp3"]:
			var p := "res://assets/%s/%s.%s" % [d, name, ext]
			if ResourceLoader.exists(p):
				return p
	return ""

static func save_game(tree: SceneTree) -> void:
	var data := {"scene": tree.current_scene.scene_file_path if tree.current_scene else "", "state": GFDialogue.state}
	var p = tree.get_first_node_in_group("gf_player")
	if p:
		data["player"] = [p.global_position.x, p.global_position.y, p.global_position.z]
	var f := FileAccess.open(SAVE_PATH, FileAccess.WRITE)
	f.store_string(JSON.stringify(data))

static func has_save() -> bool:
	return FileAccess.file_exists(SAVE_PATH)

static func load_game(tree: SceneTree) -> void:
	if not has_save():
		return
	var data = JSON.parse_string(FileAccess.open(SAVE_PATH, FileAccess.READ).get_as_text())
	if typeof(data) != TYPE_DICTIONARY:
		return
	GFDialogue.state = data.get("state", {})
	if String(data.get("scene", "")) != "":
		tree.set_meta("gf_restore_player", data.get("player"))
		tree.change_scene_to_file(String(data["scene"]))

func _ready() -> void:
	layer = 40
	process_mode = Node.PROCESS_MODE_ALWAYS
	apply_settings()
	var tree := get_tree()
	if tree.has_meta("gf_restore_player"):
		var pos = tree.get_meta("gf_restore_player")
		tree.remove_meta("gf_restore_player")
		var p = tree.get_first_node_in_group("gf_player")
		if p and pos:
			p.global_position = Vector3(pos[0], pos[1], pos[2])
	var spec := GFUI.load_spec()
	if spec.has("hud") and get_tree().get_first_node_in_group("gf_main_menu") == null:
		_build_hud(spec["hud"])
	if get_parent():
		for l in get_parent().find_children("*", "Light3D", true, false):
			if l.has_meta("gf_flicker"):
				_flicker.append([l, l.light_energy, float(l.get_meta("gf_flicker")), randf() * 100.0])

func _build_hud(items: Array) -> void:
	_hud = Control.new()
	_hud.set_anchors_preset(Control.PRESET_FULL_RECT)
	_hud.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(_hud)
	var theme := GFUI.make_theme(GFUI.load_spec())
	_hud.theme = theme
	for it in items:
		var l := Label.new()
		l.set_meta("template", it.get("text", {}))
		var corner := String(it.get("corner", "top_right"))
		var presets := {"top_left": Control.PRESET_TOP_LEFT, "top_right": Control.PRESET_TOP_RIGHT, "bottom_left": Control.PRESET_BOTTOM_LEFT, "bottom_right": Control.PRESET_BOTTOM_RIGHT, "top": Control.PRESET_CENTER_TOP, "bottom": Control.PRESET_CENTER_BOTTOM}
		l.set_anchors_and_offsets_preset(presets.get(corner, Control.PRESET_TOP_RIGHT), Control.PRESET_MODE_KEEP_SIZE, 18)
		# grow away from the screen edge it is pinned to, so long text never runs off screen
		if corner.ends_with("right"):
			l.grow_horizontal = Control.GROW_DIRECTION_BEGIN
			l.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
		elif corner == "top" or corner == "bottom":
			l.grow_horizontal = Control.GROW_DIRECTION_BOTH
			l.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
		if corner.begins_with("bottom"):
			l.grow_vertical = Control.GROW_DIRECTION_BEGIN
		l.add_theme_font_size_override("font_size", int(float(it.get("size", 22)) * text_scale()))
		l.add_theme_constant_override("outline_size", 6)
		l.add_theme_color_override("font_outline_color", Color(0, 0, 0, 0.8))
		_hud.add_child(l)
		_hud_labels[l] = it

func _process(d: float) -> void:
	_time += d
	for f in _flicker:
		var n: float = sin(_time * 7.3 + f[3]) * 0.5 + sin(_time * 13.1 + f[3] * 2.0) * 0.3 + sin(_time * 23.7 + f[3]) * 0.2
		f[0].light_energy = f[1] * (1.0 + n * f[2])
	for l in _hud_labels:
		var it: Dictionary = _hud_labels[l]
		var t := GFUI.tr_text(it.get("text", {}))
		for k in GFDialogue.state:
			var v = GFDialogue.state[k]
			if typeof(v) == TYPE_FLOAT and is_equal_approx(v, roundf(v)):
				v = int(v)  # JSON numbers arrive as floats: show 25, not 25.0
			t = t.replace("{" + String(k) + "}", str(v))
		if t.contains("{"):
			var rx := RegEx.create_from_string("\\\\{[A-Za-z_][A-Za-z0-9_]*\\\\}")
			t = rx.sub(t, "0", true)  # variable not set yet: show 0, never the raw {name}
		var show_if := String(it.get("visible_if", ""))
		l.visible = show_if == "" or bool(GFDialogue.state.get(show_if, false))
		l.text = t

func _unhandled_input(e: InputEvent) -> void:
	if e is InputEventKey and e.pressed and not e.echo and e.keycode == KEY_ESCAPE:
		var cs = get_tree().get_first_node_in_group("gf_cutscene_playing")
		if cs:
			return
		if get_tree().get_first_node_in_group("gf_main_menu") != null:
			return
		toggle_pause()
		get_viewport().set_input_as_handled()

func toggle_pause() -> void:
	if _pause_root and is_instance_valid(_pause_root):
		_pause_root.queue_free()
		_pause_root = null
		get_tree().paused = false
		return
	var spec := GFUI.load_spec()
	if not spec.get("screens", {}).has("pause"):
		return
	get_tree().paused = true
	_pause_root = Control.new()
	_pause_root.set_anchors_preset(Control.PRESET_FULL_RECT)
	_pause_root.process_mode = Node.PROCESS_MODE_ALWAYS
	add_child(_pause_root)
	GFUI.build_screen("pause", _pause_root, self)
`;

export const GODOT_UI = `class_name GFUI
extends Control
## Game Forge UI screens (generated) built at runtime from res://ui/ui.json: main menu, pause, settings and custom screens.
## Theme (font, colours, panels, buttons) comes from the same file so every screen matches the art bible.

@export var screen := "main_menu"
static var _spec_cache := {}

static func load_spec() -> Dictionary:
	if not _spec_cache.is_empty():
		return _spec_cache
	if FileAccess.file_exists("res://ui/ui.json"):
		var d = JSON.parse_string(FileAccess.open("res://ui/ui.json", FileAccess.READ).get_as_text())
		if typeof(d) == TYPE_DICTIONARY:
			_spec_cache = d
	return _spec_cache

static func lang() -> String:
	var langs: Array = load_spec().get("languages", ["en"])
	var pref := GFGame.preferred_language("")
	if pref != "" and pref in langs:
		return pref
	var loc := TranslationServer.get_locale().substr(0, 2)
	return loc if loc in langs else (langs[0] if langs.size() > 0 else "en")

static func tr_text(t) -> String:
	if typeof(t) == TYPE_DICTIONARY:
		var l := lang()
		return String(t.get(l, t.values()[0] if t.size() > 0 else ""))
	return String(t)

static func _c(spec: Dictionary, key: String, d: String) -> Color:
	return Color(String(spec.get("colors", {}).get(key, d)))

static func make_theme(spec: Dictionary) -> Theme:
	var th := Theme.new()
	var fpath := String(spec.get("font", ""))
	if fpath != "" and ResourceLoader.exists(fpath):
		th.default_font = load(fpath)
	var size := int(float(spec.get("font_size", 22)) * GFGame.text_scale())
	th.default_font_size = size
	var text := _c(spec, "text", "#f2ead3")
	var accent := _c(spec, "accent", "#d9a441")
	var panel := _c(spec, "panel", "#1b1a1fdd")
	var button := _c(spec, "button", "#2a2830")
	var radius := int(spec.get("corner_radius", 6))
	for cls in ["Label", "Button", "CheckBox", "OptionButton"]:
		th.set_color("font_color", cls, text)
	th.set_color("font_hover_color", "Button", accent)
	th.set_color("font_focus_color", "Button", accent)
	th.set_color("font_pressed_color", "Button", accent.lightened(0.2))
	var mk := func(bg: Color, border: Color, bw: int) -> StyleBoxFlat:
		var sb := StyleBoxFlat.new()
		sb.bg_color = bg
		sb.border_color = border
		sb.set_border_width_all(bw)
		sb.set_corner_radius_all(radius)
		sb.content_margin_left = 22; sb.content_margin_right = 22
		sb.content_margin_top = 10; sb.content_margin_bottom = 10
		return sb
	th.set_stylebox("normal", "Button", mk.call(button, button.lightened(0.15), 1))
	th.set_stylebox("hover", "Button", mk.call(button.lightened(0.08), accent, 2))
	th.set_stylebox("focus", "Button", mk.call(button.lightened(0.08), accent, 2))
	th.set_stylebox("pressed", "Button", mk.call(button.darkened(0.2), accent, 2))
	th.set_stylebox("panel", "PanelContainer", mk.call(panel, panel.lightened(0.2), 1))
	return th

func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	if screen == "main_menu":
		add_to_group("gf_main_menu")
	var game := GFGame.new()
	add_child(game)
	GFUI.build_screen(screen, self, game)

## Builds screen 'name' into parent. game = the GFGame node (for pause actions).
static func build_screen(name: String, parent: Control, game: Node = null) -> void:
	for c in parent.get_children():
		if not (c is GFGame):
			c.queue_free()
	var spec := load_spec()
	var sc: Dictionary = spec.get("screens", {}).get(name, {})
	parent.theme = make_theme(spec)
	var bg_path := String(sc.get("background", ""))
	if bg_path != "" and ResourceLoader.exists(bg_path):
		var tr := TextureRect.new()
		tr.texture = load(bg_path)
		tr.expand_mode = TextureRect.EXPAND_IGNORE_SIZE
		tr.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_COVERED
		tr.set_anchors_preset(Control.PRESET_FULL_RECT)
		parent.add_child(tr)
	var dim := ColorRect.new()
	dim.color = Color(String(sc.get("dim", "#00000066" if name == "pause" or bg_path != "" else "#00000000")))
	dim.set_anchors_preset(Control.PRESET_FULL_RECT)
	dim.mouse_filter = Control.MOUSE_FILTER_IGNORE
	parent.add_child(dim)
	var box := VBoxContainer.new()
	box.add_theme_constant_override("separation", 14)
	var layout := String(sc.get("layout", "center"))
	if layout == "left":
		box.set_anchors_and_offsets_preset(Control.PRESET_CENTER_LEFT, Control.PRESET_MODE_MINSIZE, 80)
	else:
		box.set_anchors_and_offsets_preset(Control.PRESET_CENTER, Control.PRESET_MODE_MINSIZE)
		box.grow_horizontal = Control.GROW_DIRECTION_BOTH
		box.grow_vertical = Control.GROW_DIRECTION_BOTH
	parent.add_child(box)
	if sc.has("title"):
		var t := Label.new()
		t.text = tr_text(sc["title"])
		t.add_theme_font_size_override("font_size", int(float(sc.get("title_size", 64)) * GFGame.text_scale()))
		t.add_theme_color_override("font_color", _c(spec, "title", String(spec.get("colors", {}).get("text", "#f2ead3"))))
		t.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER if layout != "left" else HORIZONTAL_ALIGNMENT_LEFT
		box.add_child(t)
	if sc.has("subtitle"):
		var st := Label.new()
		st.text = tr_text(sc["subtitle"])
		st.modulate = Color(1, 1, 1, 0.75)
		st.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER if layout != "left" else HORIZONTAL_ALIGNMENT_LEFT
		box.add_child(st)
		var sp := Control.new(); sp.custom_minimum_size = Vector2(0, 18); box.add_child(sp)
	if sc.get("settings", false) or name == "settings":
		_settings_controls(box, spec)
	var first: Button = null
	for b in sc.get("buttons", []):
		var act := String(b.get("action", ""))
		if act == "continue" and not GFGame.has_save():
			continue
		var btn := Button.new()
		btn.text = tr_text(b.get("label", act))
		btn.custom_minimum_size = Vector2(320, 0)
		btn.pressed.connect(func(): GFUI._do(act, parent, game))
		box.add_child(btn)
		if first == null:
			first = btn
	if first:
		first.call_deferred("grab_focus")

static func _do(act: String, parent: Control, game: Node) -> void:
	var tree := parent.get_tree()
	var spec := load_spec()
	match act:
		"start":
			GFDialogue.state = {}
			tree.paused = false
			tree.change_scene_to_file(String(spec.get("start_scene", ProjectSettings.get_setting("application/run/main_scene", ""))))
		"continue":
			tree.paused = false
			GFGame.load_game(tree)
		"save":
			GFGame.save_game(tree)
		"resume":
			if game and game.has_method("toggle_pause"):
				game.toggle_pause()
		"main_menu":
			tree.paused = false
			tree.change_scene_to_file("res://ui/main_menu.tscn")
		"quit":
			tree.quit()
		_:
			if act.begins_with("screen:"):
				build_screen(act.substr(7), parent, game)
			elif act == "back":
				build_screen(String(parent.get_meta("gf_back", "main_menu" if game == null or not tree.paused else "pause")), parent, game)

static func _row(box: Container, label: String) -> HBoxContainer:
	var h := HBoxContainer.new()
	h.add_theme_constant_override("separation", 16)
	var l := Label.new()
	l.text = label
	l.custom_minimum_size = Vector2(260, 0)
	h.add_child(l)
	box.add_child(h)
	return h

static func _settings_controls(box: Container, spec: Dictionary) -> void:
	var s := GFGame.load_settings()
	var labels: Dictionary = spec.get("settings_labels", {})
	var lab := func(k: String, d: Dictionary) -> String: return tr_text(labels.get(k, d))
	for pair in [["master", {"en": "Master volume", "es": "Volumen general"}], ["music", {"en": "Music", "es": "Música"}], ["sfx", {"en": "Effects", "es": "Efectos"}], ["voice", {"en": "Voices", "es": "Voces"}], ["ambience", {"en": "Ambience", "es": "Ambiente"}]]:
		var h := _row(box, lab.call(pair[0], pair[1]))
		var sl := HSlider.new()
		sl.min_value = 0; sl.max_value = 1; sl.step = 0.05
		sl.value = float(s[pair[0]])
		sl.custom_minimum_size = Vector2(260, 24)
		var key: String = pair[0]
		sl.value_changed.connect(func(v): GFGame.settings[key] = v; GFGame.apply_settings(); GFGame.save_settings())
		h.add_child(sl)
	var langs: Array = spec.get("languages", [])
	if langs.size() > 1:
		var h := _row(box, lab.call("language", {"en": "Language", "es": "Idioma"}))
		var ob := OptionButton.new()
		var names := {"en": "English", "es": "Español", "fr": "Français", "de": "Deutsch", "it": "Italiano", "pt": "Português", "ja": "日本語", "zh": "中文"}
		for i in langs.size():
			ob.add_item(String(names.get(langs[i], langs[i])), i)
			if langs[i] == lang():
				ob.select(i)
		ob.item_selected.connect(func(i): GFGame.settings["language"] = langs[i]; GFGame.apply_settings(); GFGame.save_settings(); GFUI.build_screen("settings", box.get_parent(), null))
		h.add_child(ob)
	var h2 := _row(box, lab.call("text_scale", {"en": "Text size", "es": "Tamaño del texto"}))
	var ts := HSlider.new()
	ts.min_value = 0.8; ts.max_value = 1.6; ts.step = 0.1; ts.value = float(s["text_scale"])
	ts.custom_minimum_size = Vector2(260, 24)
	ts.drag_ended.connect(func(_c): GFGame.settings["text_scale"] = ts.value; GFGame.save_settings(); GFUI.build_screen("settings", box.get_parent(), null))
	h2.add_child(ts)
	var h3 := _row(box, lab.call("subtitles", {"en": "Subtitles", "es": "Subtítulos"}))
	var cb := CheckBox.new()
	cb.button_pressed = bool(s["subtitles"])
	cb.toggled.connect(func(v): GFGame.settings["subtitles"] = v; GFGame.save_settings())
	h3.add_child(cb)
	var h4 := _row(box, lab.call("fullscreen", {"en": "Fullscreen", "es": "Pantalla completa"}))
	var fs := CheckBox.new()
	fs.button_pressed = bool(s["fullscreen"])
	fs.toggled.connect(func(v): GFGame.settings["fullscreen"] = v; GFGame.apply_settings(); GFGame.save_settings())
	h4.add_child(fs)
`;

export const GODOT_VFX = `class_name GFVfx
extends RefCounted
## Game Forge particle effects (generated). GFVfx.make("steam", {...}) -> GPUParticles3D ready to add to a scene.
## Presets: steam, smoke, fire, embers, sparks, rain, snow, dust, fireflies, mist, splash, magic, drips, leaves.

static func _soft_texture() -> Texture2D:
	var g := Gradient.new()
	g.set_color(0, Color(1, 1, 1, 1))
	g.set_color(1, Color(1, 1, 1, 0))
	var t := GradientTexture2D.new()
	t.gradient = g
	t.fill = GradientTexture2D.FILL_RADIAL
	t.fill_from = Vector2(0.5, 0.5)
	t.fill_to = Vector2(0.5, 0.0)
	t.width = 64; t.height = 64
	return t

static func _ramp(colors: Array) -> GradientTexture1D:
	var g := Gradient.new()
	g.offsets = PackedFloat32Array()
	g.colors = PackedColorArray()
	for i in colors.size():
		g.add_point(float(i) / max(1, colors.size() - 1), Color(colors[i]))
	var t := GradientTexture1D.new()
	t.gradient = g
	return t

static func _curve(points: Array) -> CurveTexture:
	var c := Curve.new()
	for p in points:
		c.add_point(Vector2(p[0], p[1]))
	var t := CurveTexture.new()
	t.curve = c
	return t

const PRESETS := {
	"steam": {"amount": 24, "lifetime": 2.6, "box": [0.08, 0.02, 0.08], "dir": [0, 1, 0], "spread": 12, "vel": [0.25, 0.45], "grav": [0, 0.05, 0], "size": [0.12, 0.22], "grow": 3.0, "colors": ["#ffffff00", "#f4f1ea66", "#ffffff00"], "turb": 0.4, "blend": "mix"},
	"smoke": {"amount": 40, "lifetime": 5.0, "box": [0.2, 0.05, 0.2], "dir": [0, 1, 0], "spread": 15, "vel": [0.4, 0.8], "grav": [0.1, 0.05, 0], "size": [0.3, 0.5], "grow": 4.0, "colors": ["#3a3a3a00", "#4a4a4a88", "#5a5a5a00"], "turb": 0.6, "blend": "mix"},
	"fire": {"amount": 60, "lifetime": 0.9, "box": [0.18, 0.02, 0.18], "dir": [0, 1, 0], "spread": 10, "vel": [0.6, 1.2], "grav": [0, 0.8, 0], "size": [0.18, 0.3], "grow": 0.2, "colors": ["#fff2a8ff", "#ff9a2bdd", "#c2350f88", "#20202000"], "turb": 0.8, "blend": "add", "light": "#ff8a3a"},
	"embers": {"amount": 30, "lifetime": 2.5, "box": [0.2, 0.05, 0.2], "dir": [0, 1, 0], "spread": 25, "vel": [0.4, 1.0], "grav": [0, 0.3, 0], "size": [0.015, 0.03], "grow": 0.6, "colors": ["#ffd27aff", "#ff6a1fcc", "#ff2a0000"], "turb": 1.2, "blend": "add"},
	"sparks": {"amount": 40, "lifetime": 0.7, "box": [0.02, 0.02, 0.02], "dir": [0, 1, 0], "spread": 60, "vel": [2.0, 4.0], "grav": [0, -9.8, 0], "size": [0.01, 0.02], "grow": 0.5, "colors": ["#fff6d0ff", "#ffb84aff", "#ff700000"], "blend": "add", "explosive": 0.6},
	"rain": {"amount": 900, "lifetime": 1.2, "box": [12, 0.1, 12], "offset": [0, 9, 0], "dir": [0, -1, 0], "spread": 3, "vel": [9.0, 11.0], "grav": [0, -4, 0], "size": [0.012, 0.016], "stretch": 30.0, "colors": ["#c8d4e066", "#c8d4e066"], "blend": "mix"},
	"snow": {"amount": 500, "lifetime": 6.0, "box": [12, 0.1, 12], "offset": [0, 8, 0], "dir": [0, -1, 0], "spread": 20, "vel": [0.5, 1.0], "grav": [0, -0.6, 0], "size": [0.02, 0.04], "colors": ["#ffffffdd", "#ffffffaa"], "turb": 0.5, "blend": "mix"},
	"dust": {"amount": 80, "lifetime": 8.0, "box": [3, 1.5, 3], "offset": [0, 1.5, 0], "dir": [0, 1, 0], "spread": 180, "vel": [0.02, 0.06], "grav": [0, 0, 0], "size": [0.006, 0.012], "colors": ["#fff2d000", "#fff2d088", "#fff2d000"], "turb": 0.2, "blend": "add"},
	"fireflies": {"amount": 30, "lifetime": 6.0, "box": [6, 1.2, 6], "offset": [0, 1.0, 0], "dir": [0, 1, 0], "spread": 180, "vel": [0.1, 0.3], "grav": [0, 0, 0], "size": [0.02, 0.035], "colors": ["#d8ff7000", "#e6ff8aff", "#d8ff7000"], "turb": 0.8, "blend": "add"},
	"mist": {"amount": 30, "lifetime": 10.0, "box": [8, 0.2, 8], "offset": [0, 0.3, 0], "dir": [1, 0, 0], "spread": 180, "vel": [0.05, 0.15], "grav": [0, 0, 0], "size": [1.5, 2.5], "grow": 1.5, "colors": ["#dfe6ee00", "#dfe6ee30", "#dfe6ee00"], "turb": 0.2, "blend": "mix"},
	"splash": {"amount": 40, "lifetime": 0.8, "box": [0.1, 0.02, 0.1], "dir": [0, 1, 0], "spread": 35, "vel": [1.5, 3.0], "grav": [0, -9.8, 0], "size": [0.02, 0.04], "colors": ["#d6e8f5cc", "#d6e8f500"], "blend": "mix", "explosive": 0.8},
	"magic": {"amount": 50, "lifetime": 1.6, "sphere": 0.4, "dir": [0, 1, 0], "spread": 180, "vel": [0.2, 0.6], "grav": [0, 0.4, 0], "size": [0.03, 0.06], "grow": 0.3, "colors": ["#b8a6ff00", "#c9b8ffff", "#7fd3ff00"], "turb": 1.0, "blend": "add", "light": "#a090ff"},
	"drips": {"amount": 6, "lifetime": 1.2, "box": [0.5, 0.01, 0.05], "dir": [0, -1, 0], "spread": 2, "vel": [0.0, 0.1], "grav": [0, -9.8, 0], "size": [0.01, 0.014], "stretch": 3.0, "colors": ["#c8d8e6cc", "#c8d8e6cc"], "blend": "mix"},
	"leaves": {"amount": 20, "lifetime": 7.0, "box": [6, 0.1, 6], "offset": [0, 6, 0], "dir": [0, -1, 0], "spread": 30, "vel": [0.3, 0.6], "grav": [0.2, -0.4, 0], "size": [0.05, 0.08], "colors": ["#a0682aff", "#c58b3aff"], "turb": 0.8, "blend": "mix", "spin": 180},
}

static func make(preset: String, p: Dictionary = {}) -> GPUParticles3D:
	var d: Dictionary = PRESETS.get(preset, PRESETS["steam"]).duplicate(true)
	for k in p:
		d[k] = p[k]
	var gp := GPUParticles3D.new()
	gp.name = String(p.get("name", preset)).to_pascal_case()
	var k := float(p.get("intensity", 1.0))
	gp.amount = max(1, int(float(d["amount"]) * k))
	gp.lifetime = float(d["lifetime"])
	gp.preprocess = float(d["lifetime"])
	gp.explosiveness = float(d.get("explosive", 0.0))
	gp.randomness = 0.5
	gp.visibility_aabb = AABB(Vector3(-15, -5, -15), Vector3(30, 25, 30))
	var m := ParticleProcessMaterial.new()
	if d.has("sphere"):
		m.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_SPHERE
		m.emission_sphere_radius = float(d["sphere"])
	else:
		m.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_BOX
		var b: Array = d.get("box", [0.1, 0.1, 0.1])
		m.emission_box_extents = Vector3(b[0], b[1], b[2])
	if d.has("offset"):
		m.emission_shape_offset = Vector3(d["offset"][0], d["offset"][1], d["offset"][2])
	m.direction = Vector3(d["dir"][0], d["dir"][1], d["dir"][2])
	m.spread = float(d.get("spread", 10))
	m.initial_velocity_min = float(d["vel"][0])
	m.initial_velocity_max = float(d["vel"][1])
	m.gravity = Vector3(d["grav"][0], d["grav"][1], d["grav"][2])
	var sz: Array = d.get("size", [0.1, 0.2])
	var scale := float(p.get("size_scale", 1.0))
	m.scale_min = float(sz[0]) * scale
	m.scale_max = float(sz[1]) * scale
	var grow := float(d.get("grow", 1.0))
	m.scale_curve = _curve([[0.0, min(1.0, 0.4 if grow > 1.0 else 1.0)], [1.0, clamp(grow / max(grow, 1.0), 0.05, 1.0)]]) if grow != 1.0 else null
	if d.has("colors"):
		m.color_ramp = _ramp(d["colors"])
	if p.has("color"):
		m.color = Color(String(p["color"]))
	if d.has("turb"):
		m.turbulence_enabled = true
		m.turbulence_noise_strength = float(d["turb"])
		m.turbulence_noise_scale = 4.0
	if d.has("spin"):
		m.angular_velocity_min = -float(d["spin"])
		m.angular_velocity_max = float(d["spin"])
	m.damping_min = 0.0
	m.damping_max = 0.2
	gp.process_material = m
	var q := QuadMesh.new()
	q.size = Vector2(1, float(d.get("stretch", 1.0)))
	var mat := StandardMaterial3D.new()
	mat.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	mat.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	mat.blend_mode = BaseMaterial3D.BLEND_MODE_ADD if String(d.get("blend", "mix")) == "add" else BaseMaterial3D.BLEND_MODE_MIX
	mat.vertex_color_use_as_albedo = true
	mat.albedo_texture = _soft_texture()
	mat.billboard_mode = BaseMaterial3D.BILLBOARD_FIXED_Y if d.has("stretch") else BaseMaterial3D.BILLBOARD_PARTICLES
	mat.billboard_keep_scale = true
	mat.particles_anim_h_frames = 1
	mat.particles_anim_v_frames = 1
	q.material = mat
	gp.draw_pass_1 = q
	if d.has("light") and p.get("light", true):
		var l := OmniLight3D.new()
		l.name = "Glow"
		l.light_color = Color(String(d["light"]))
		l.light_energy = float(p.get("light_energy", 1.6)) * k
		l.omni_range = float(p.get("light_range", 4.0))
		l.position.y = 0.3
		gp.add_child(l)
	return gp
`;

export const GODOT_CUTSCENE = `class_name GFCutscene
extends Node3D
## Game Forge cutscene (generated). Plays camera shots with captions, dialogue, sounds and fades, then returns control.
## data = {id, trigger: start|area|event|manual, area_radius, event, once, letterbox, shots: [...]}.
## Shot: {from: {position, look_at}, to: {position, look_at}, fov, duration, ease, caption: {en, es}, dialogue, wait_dialogue,
##        sound, fade_in, fade_out, animate: {node, animation}}

signal cutscene_finished(id: String)

@export var data: Dictionary = {}
var _cam: Camera3D
var _layer: CanvasLayer
var _caption: Label
var _fade: ColorRect
var _bars := []
var _skip := false
var _playing := false

func _ready() -> void:
	add_to_group("gf_cutscene")
	var trig := String(data.get("trigger", "manual"))
	if trig == "start":
		play.call_deferred()
	elif trig == "area":
		var a := Area3D.new()
		var cs := CollisionShape3D.new()
		var s := SphereShape3D.new()
		s.radius = float(data.get("area_radius", 3.0))
		cs.shape = s
		a.add_child(cs)
		add_child(a)
		a.body_entered.connect(func(b): if b.is_in_group("gf_player"): play())
	elif trig == "event":
		var box = get_tree().get_first_node_in_group("gf_dialogue_box")
		if box:
			box.dialogue_event.connect(func(e): if e == String(data.get("event", "")): play())

func is_playing() -> bool:
	return _playing

func _v(a, d := Vector3.ZERO) -> Vector3:
	return Vector3(float(a[0]), float(a[1]), float(a[2])) if a != null else d

func play() -> void:
	var id := String(data.get("id", name))
	if _playing or (data.get("once", true) and GFDialogue.state.get("cutscene_" + id, false)):
		return
	_playing = true
	_skip = false
	add_to_group("gf_cutscene_playing")
	var player = get_tree().get_first_node_in_group("gf_player")
	var prev_cam := get_viewport().get_camera_3d()
	if player:
		player.process_mode = Node.PROCESS_MODE_DISABLED
	_cam = Camera3D.new()
	add_child(_cam)
	_cam.current = true
	_build_overlay()
	for shot in data.get("shots", []):
		if _skip:
			break
		await _shot(shot)
	if _fade:
		_fade.color.a = 0.0
	_layer.queue_free()
	_cam.queue_free()
	if prev_cam and is_instance_valid(prev_cam):
		prev_cam.current = true
	if player:
		player.process_mode = Node.PROCESS_MODE_INHERIT
	GFDialogue.state["cutscene_" + id] = true
	remove_from_group("gf_cutscene_playing")
	_playing = false
	cutscene_finished.emit(id)

func _build_overlay() -> void:
	_layer = CanvasLayer.new()
	_layer.layer = 30
	add_child(_layer)
	if data.get("letterbox", true):
		for top in [true, false]:
			var bar := ColorRect.new()
			bar.color = Color.BLACK
			bar.anchor_right = 1.0
			if top:
				bar.anchor_bottom = 0.0; bar.offset_bottom = 0.0
			else:
				bar.anchor_top = 1.0; bar.anchor_bottom = 1.0; bar.offset_top = 0.0
			_layer.add_child(bar)
			_bars.append(bar)
		var tw := create_tween().set_parallel(true)
		var h := get_viewport().get_visible_rect().size.y * 0.11
		tw.tween_property(_bars[0], "offset_bottom", h, 0.5)
		tw.tween_property(_bars[1], "offset_top", -h, 0.5)
	_caption = Label.new()
	_caption.anchor_left = 0.1; _caption.anchor_right = 0.9
	_caption.anchor_top = 0.82; _caption.anchor_bottom = 0.95
	_caption.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_caption.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_caption.add_theme_font_size_override("font_size", int(26 * GFGame.text_scale()))
	_caption.add_theme_constant_override("outline_size", 8)
	_caption.add_theme_color_override("font_outline_color", Color.BLACK)
	_layer.add_child(_caption)
	_fade = ColorRect.new()
	_fade.color = Color(0, 0, 0, 0)
	_fade.set_anchors_preset(Control.PRESET_FULL_RECT)
	_fade.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_layer.add_child(_fade)

func _unhandled_input(e: InputEvent) -> void:
	if _playing and e is InputEventKey and e.pressed and not e.echo and e.keycode == KEY_ESCAPE:
		_skip = true
		get_viewport().set_input_as_handled()

func _shot(s: Dictionary) -> void:
	var f: Dictionary = s.get("from", {})
	var t: Dictionary = s.get("to", f)
	var p0 := _v(f.get("position"), Vector3(0, 2, 5)); var l0 := _v(f.get("look_at"))
	var p1 := _v(t.get("position"), p0); var l1 := _v(t.get("look_at"), l0)
	_cam.fov = float(s.get("fov", 50.0))
	var dur := float(s.get("duration", 3.0))
	_caption.text = GFUI.tr_text(s.get("caption", "")) if GFGame.load_settings().get("subtitles", true) or not s.has("dialogue") else ""
	if s.has("sound"):
		var path := GFGame.find_sound(String(s["sound"]))
		if path != "":
			var ap := AudioStreamPlayer.new()
			ap.stream = load(path)
			ap.bus = "SFX"
			add_child(ap)
			ap.play()
			ap.finished.connect(ap.queue_free)
	if s.has("animate"):
		var n = get_tree().current_scene.find_child(String(s["animate"].get("node", "")), true, false)
		if n:
			var ap: AnimationPlayer = n.find_child("AnimationPlayer", true, false)
			if ap and ap.has_animation(String(s["animate"].get("animation", ""))):
				ap.play(String(s["animate"]["animation"]), 0.3)
	if float(s.get("fade_in", 0)) > 0:
		_fade.color.a = 1.0
		create_tween().tween_property(_fade, "color:a", 0.0, float(s["fade_in"]))
	var box = null
	if s.has("dialogue"):
		box = get_tree().get_first_node_in_group("gf_dialogue_box")
		if box and not box.is_active():
			box.play(String(s["dialogue"]))
	var ease := String(s.get("ease", "smooth"))
	var tt := 0.0
	var fo := float(s.get("fade_out", 0))
	while tt < dur and not _skip:
		var a := tt / dur
		if ease == "smooth":
			a = a * a * (3.0 - 2.0 * a)
		_cam.global_position = p0.lerp(p1, a)
		var la := l0.lerp(l1, a)
		if not _cam.global_position.is_equal_approx(la):
			_cam.look_at(la, Vector3.UP)
		if fo > 0 and tt > dur - fo:
			_fade.color.a = (tt - (dur - fo)) / fo
		await get_tree().process_frame
		tt += get_process_delta_time()
	if box and s.get("wait_dialogue", true):
		while box.is_active() and not _skip:
			await get_tree().process_frame
`;

export const GODOT_FACE = `extends Node
## Game Forge face driver (generated): blinking and lip sync from the Voice bus on characters made with model_human
## (blend shapes mouth_open, blink, smile, brows_up, brows_down). Added by the scene builder to NPCs and the player.

@export var blink_interval := Vector2(2.2, 5.5)
var _meshes := []
var _t_blink := 0.0
var _blink := 0.0
var _mouth := 0.0
var _owner_npc: Node
var _is_player := false

func _ready() -> void:
	var model := get_parent()
	for mi in model.find_children("*", "MeshInstance3D", true, false):
		if mi.mesh and mi.mesh.get_blend_shape_count() > 0:
			_meshes.append(mi)
	var n := model
	while n:
		if n.is_in_group("gf_npc") or n.has_method("talk"):
			_owner_npc = n
			break
		if n.is_in_group("gf_player"):
			_is_player = true
			break
		n = n.get_parent()
	_t_blink = randf_range(blink_interval.x, blink_interval.y)
	set_process(_meshes.size() > 0)

func _shape(shape: String, v: float) -> void:
	for mi in _meshes:
		var i: int = mi.find_blend_shape_by_name(shape)
		if i >= 0:
			mi.set_blend_shape_value(i, v)

func express(shape: String, v: float) -> void:
	_shape(shape, v)

func _speaking() -> bool:
	var box = get_tree().get_first_node_in_group("gf_dialogue_box")
	if box == null or not box.is_active() or not box.has_method("is_voice_playing") or not box.is_voice_playing():
		return false
	var spk: String = box.current_speaker()
	if _is_player:
		return spk == "player"
	return _owner_npc != null and bool(_owner_npc.get("_talking")) and spk != "player"

func _process(delta: float) -> void:
	_t_blink -= delta
	if _t_blink <= 0.0:
		_blink = 1.0
		_t_blink = randf_range(blink_interval.x, blink_interval.y)
	_blink = max(0.0, _blink - delta * 9.0)
	_shape("blink", clamp(_blink * 1.6, 0.0, 1.0))
	var target := GFGame.voice_level() if _speaking() else 0.0
	_mouth = lerp(_mouth, target, clamp(delta * 18.0, 0.0, 1.0))
	_shape("mouth_open", _mouth * 0.85)
`;
