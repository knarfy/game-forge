// Godot 4 runtime installed into game projects (res://addons/gameforge/).

export const GODOT_DIALOGUE = `class_name GFDialogue
extends RefCounted
## Game Forge dialogue runtime (generated). Usage:
##   var dlg := GFDialogue.load_dialogue("shopkeeper_intro")
##   dlg.language = "es"            # optional, defaults to the OS/project locale
##   GFDialogue.state["gold"] = 25   # game variables used by conditions / set
##   dlg.start(); print(dlg.speaker_name(), ": ", dlg.text())
##   for c in dlg.get_choices(): print(c.index, c.text)   # only choices whose condition passes
##   dlg.choose(c.index)  or  dlg.advance()
## Conditions: any GDScript expression over state variables ("gold >= 10 and not has_key").
## set: "gold -= 10; has_rope = true; visits += 1"  (unknown variables start at 0 / false).

signal line_started(node: Dictionary)
signal choices_presented(choices: Array)
signal event_triggered(event_name: String)
signal finished

const DIALOGUE_DIR := "res://dialogue/"
## Shared game state for every dialogue (persist it in your save game).
static var state: Dictionary = {}

var data: Dictionary = {}
var nodes: Dictionary = {}
var current: Dictionary = {}
var language: String = ""
var variables: Dictionary = GFDialogue.state

static func load_dialogue(id: String) -> GFDialogue:
	var path := DIALOGUE_DIR + id + ".json"
	var f := FileAccess.open(path, FileAccess.READ)
	if f == null:
		push_error("GFDialogue: cannot open " + path)
		return null
	var parsed = JSON.parse_string(f.get_as_text())
	if typeof(parsed) != TYPE_DICTIONARY:
		push_error("GFDialogue: invalid JSON in " + path)
		return null
	var d := GFDialogue.new()
	d.data = parsed
	for n in d.data["nodes"]:
		d.nodes[n["id"]] = n
	return d

func lang() -> String:
	var langs: Array = data.get("languages", ["en"])
	if language != "" and language in langs:
		return language
	var loc := TranslationServer.get_locale().substr(0, 2)
	return loc if loc in langs else langs[0]

# ---------------------------------------------------------------- expressions
const _KEYWORDS := ["and", "or", "not", "true", "false", "null", "in"]

func _idents(expr: String) -> Array:
	var re := RegEx.new()
	re.compile("(?<![\\\\w.\\"'])[A-Za-z_][A-Za-z0-9_]*")
	var out := []
	for m: RegExMatch in re.search_all(expr):
		var w := m.get_string()
		if not (w in _KEYWORDS) and not (w in out):
			out.append(w)
	return out

func eval_expr(expr: String):
	var names := _idents(expr)
	var values := []
	for n in names:
		values.append(variables.get(n, 0))
	var e := Expression.new()
	if e.parse(expr.replace("&&", " and ").replace("||", " or "), PackedStringArray(names)) != OK:
		push_warning("GFDialogue: bad expression '%s': %s" % [expr, e.get_error_text()])
		return null
	var v = e.execute(values, null, false)
	if e.has_execute_failed():
		push_warning("GFDialogue: failed to evaluate '%s'" % expr)
		return null
	return v

static func truthy(v) -> bool:
	match typeof(v):
		TYPE_NIL: return false
		TYPE_BOOL: return v
		TYPE_INT, TYPE_FLOAT: return v != 0
		TYPE_STRING, TYPE_STRING_NAME: return v != ""
	return true

func check(condition: String) -> bool:
	if condition.strip_edges() == "":
		return true
	return truthy(eval_expr(condition))

func apply_set(stmts: String) -> void:
	for raw: String in stmts.split(";", false):
		var s := raw.strip_edges()
		if s == "":
			continue
		var re := RegEx.new()
		re.compile("^([A-Za-z_][A-Za-z0-9_]*)\\\\s*([+\\\\-*/]?=)\\\\s*(.+)$")
		var m := re.search(s)
		if m == null:
			push_warning("GFDialogue: bad set statement '%s'" % s)
			continue
		var key := m.get_string(1)
		var val = eval_expr(m.get_string(3))
		match m.get_string(2):
			"=": variables[key] = val
			"+=": variables[key] = variables.get(key, 0) + val
			"-=": variables[key] = variables.get(key, 0) - val
			"*=": variables[key] = variables.get(key, 0) * val
			"/=": variables[key] = variables.get(key, 0) / val

# ---------------------------------------------------------------- flow
func start(node_id: String = "") -> Dictionary:
	return goto(node_id if node_id != "" else String(data["start"]))

func goto(node_id: String) -> Dictionary:
	if not nodes.has(node_id):
		current = {}
		finished.emit()
		return current
	current = nodes[node_id]
	if String(current.get("set", "")) != "":
		apply_set(current["set"])
	if String(current.get("event", "")) != "":
		event_triggered.emit(current["event"])
	line_started.emit(current)
	if has_choices():
		choices_presented.emit(get_choices())
	return current

func _pick(t: Dictionary) -> String:
	var l := lang()
	if t.has(l):
		return t[l]
	return t.values()[0] if t.size() > 0 else ""

func text(node: Dictionary = current) -> String:
	return _pick(node.get("text", {}))

func speaker(node: Dictionary = current) -> String:
	return node.get("speaker", "")

func speaker_name(node: Dictionary = current) -> String:
	var c: Dictionary = data.get("characters", {}).get(speaker(node), {})
	return _pick(c.get("name", {})) if c.size() > 0 else speaker(node)

func emotion(node: Dictionary = current) -> String:
	return node.get("emotion", "")

func voice(node: Dictionary = current) -> AudioStream:
	var p: String = node.get("voice", {}).get(lang(), "")
	if p != "" and ResourceLoader.exists(p):
		return load(p)
	return null

func has_choices() -> bool:
	return current.has("choices") and current["choices"].size() > 0

## Choices whose condition passes. "index" is the value to pass to choose().
func get_choices() -> Array:
	var out := []
	if not has_choices():
		return out
	var i := 0
	for c in current["choices"]:
		if check(String(c.get("condition", ""))):
			out.append({"index": i, "text": _pick(c["text"]), "next": c["next"], "condition": c.get("condition", ""), "event": c.get("event", "")})
		i += 1
	return out

func choose(index: int) -> Dictionary:
	if not has_choices() or index < 0 or index >= current["choices"].size():
		push_warning("GFDialogue: no choice %d on node '%s'" % [index, current.get("id", "")])
		return current
	var c: Dictionary = current["choices"][index]
	if not check(String(c.get("condition", ""))):
		push_warning("GFDialogue: choice %d is not available (condition '%s')" % [index, c.get("condition", "")])
		return current
	if String(c.get("set", "")) != "":
		apply_set(c["set"])
	if String(c.get("event", "")) != "":
		event_triggered.emit(c["event"])
	return goto(c["next"])

func advance() -> Dictionary:
	if current.is_empty() or current.get("end", false) or not current.has("next"):
		current = {}
		finished.emit()
		return current
	return goto(current["next"])

func is_finished() -> bool:
	return current.is_empty()
`;

export const GODOT_DIALOGUE_BOX = `extends CanvasLayer
## Game Forge dialogue box (generated). Add to a CanvasLayer, then play("dialogue_id").
## Voice playback, typewriter text, choice buttons (1-9 keys too). Advance with E / Enter / Space / click.

signal dialogue_event(event_name: String)
signal dialogue_finished

@export var language: String = ""
@export var chars_per_second: float = 45.0

var dlg: GFDialogue
var _panel: PanelContainer
var _name: Label
var _body: RichTextLabel
var _choices: VBoxContainer
var _audio: AudioStreamPlayer
var _typing := false
var _tween: Tween

func _ready() -> void:
	add_to_group("gf_dialogue_box")
	layer = 10
	_build_ui()

func _build_ui() -> void:
	if _panel != null:
		return
	_panel = PanelContainer.new()
	_panel.anchor_left = 0.05; _panel.anchor_right = 0.95
	_panel.anchor_top = 0.66; _panel.anchor_bottom = 0.96
	var sb := StyleBoxFlat.new()
	sb.bg_color = Color(0.06, 0.07, 0.1, 0.88)
	sb.set_corner_radius_all(10)
	sb.set_content_margin_all(16)
	sb.border_color = Color(1, 1, 1, 0.15)
	sb.set_border_width_all(2)
	_panel.add_theme_stylebox_override("panel", sb)
	add_child(_panel)
	var v := VBoxContainer.new()
	_panel.add_child(v)
	_name = Label.new()
	_name.add_theme_font_size_override("font_size", 24)
	_name.add_theme_color_override("font_color", Color(1.0, 0.85, 0.45))
	v.add_child(_name)
	_body = RichTextLabel.new()
	_body.fit_content = true
	_body.scroll_active = false
	_body.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_body.add_theme_font_size_override("normal_font_size", 22)
	v.add_child(_body)
	_choices = VBoxContainer.new()
	v.add_child(_choices)
	_audio = AudioStreamPlayer.new()
	GFGame.ensure_buses()
	_audio.bus = "Voice"
	add_child(_audio)
	_panel.visible = false

func is_voice_playing() -> bool:
	return _audio != null and _audio.playing

## Speaker id of the current line ("" when idle).
func current_speaker() -> String:
	return dlg.speaker() if dlg and is_active() else ""

func is_active() -> bool:
	return _panel != null and _panel.visible

func play(id: String) -> void:
	_build_ui()
	dlg = GFDialogue.load_dialogue(id)
	if dlg == null:
		return
	dlg.language = GFGame.preferred_language(language)
	dlg.event_triggered.connect(func(e): dialogue_event.emit(e))
	dlg.finished.connect(_on_finished)
	_panel.visible = true
	_show(dlg.start())

func _show(node: Dictionary) -> void:
	for c in _choices.get_children():
		c.queue_free()
	if node.is_empty():
		return
	_name.text = dlg.speaker_name()
	_body.text = dlg.text()
	_body.visible_ratio = 0.0
	_typing = true
	_audio.stop()
	var stream := dlg.voice()
	if stream and _audio.is_inside_tree():
		_audio.stream = stream
		_audio.play()
	if _tween:
		_tween.kill()
	_tween = create_tween()
	_tween.tween_property(_body, "visible_ratio", 1.0, max(0.05, _body.text.length() / chars_per_second))
	_tween.finished.connect(_finish_typing)

func _finish_typing() -> void:
	if not _typing:
		return
	_typing = false
	if _tween:
		_tween.kill()
	_body.visible_ratio = 1.0
	_show_choices()

func _show_choices() -> void:
	if not dlg.has_choices():
		return
	var n := 1
	for c in dlg.get_choices():
		var b := Button.new()
		b.text = "%d. %s" % [n, c.text]
		b.alignment = HORIZONTAL_ALIGNMENT_LEFT
		b.add_theme_font_size_override("font_size", 20)
		var idx: int = c.index
		b.pressed.connect(func(): _show(dlg.choose(idx)))
		_choices.add_child(b)
		n += 1
	if _choices.get_child_count() > 0:
		_choices.get_child(0).grab_focus()

## Number of the visible choice (1-based) -> pick it.
func pick_choice(n: int) -> void:
	if _typing:
		_finish_typing()
	var list := dlg.get_choices()
	if n >= 1 and n <= list.size():
		_show(dlg.choose(list[n - 1].index))

func advance() -> void:
	if _typing:
		_finish_typing()
	elif not dlg.has_choices():
		_show(dlg.advance())

func _unhandled_input(event: InputEvent) -> void:
	if not is_active() or dlg == null:
		return
	if event is InputEventKey and event.pressed and not event.echo:
		if event.keycode >= KEY_1 and event.keycode <= KEY_9 and dlg.has_choices() and not _typing:
			pick_choice(event.keycode - KEY_0)
			get_viewport().set_input_as_handled()
			return
		if event.keycode in [KEY_E, KEY_ENTER, KEY_SPACE, KEY_KP_ENTER]:
			advance()
			get_viewport().set_input_as_handled()
	elif event is InputEventMouseButton and event.pressed and event.button_index == MOUSE_BUTTON_LEFT and not dlg.has_choices():
		advance()
		get_viewport().set_input_as_handled()

func _on_finished() -> void:
	_panel.visible = false
	_audio.stop()
	dialogue_finished.emit()
`;

export const GODOT_PLAYER = `extends CharacterBody3D
## Game Forge player controller (generated).
## WASD / arrows / gamepad to move, Shift to sprint, Space to jump, right mouse drag (or Q/R) to orbit the camera.
## Any Node3D child (e.g. an imported .glb) is used as the visual model: it faces the movement direction and
## plays "walk"/"idle" animations when it has an AnimationPlayer.

@export var speed := 4.5
@export var sprint_multiplier := 1.7
@export var jump_velocity := 4.5
@export_enum("third_person", "top_down", "first_person") var camera_mode := "third_person"
@export var camera_distance := 6.0
@export var camera_pitch_deg := -22.0
@export var mouse_sensitivity := 0.005
## Initial facing (degrees around Y). The body itself never rotates; the camera and the model do.
@export var start_yaw_deg := 0.0
## Automation (playtests, cutscenes): when set, the player walks to this point by itself.
var auto_target = null

var _cam: Camera3D
var _pivot: Node3D
var _model: Node3D
var _anim: AnimationPlayer
var _yaw := 0.0
var _pitch := 0.0
var _gravity: float = ProjectSettings.get_setting("physics/3d/default_gravity", 9.8)

func _ready() -> void:
	add_to_group("gf_player")
	if get_node_or_null("CollisionShape3D") == null:
		var cs := CollisionShape3D.new()
		var cap := CapsuleShape3D.new()
		cap.radius = 0.35
		cap.height = 1.8
		cs.shape = cap
		cs.position.y = 0.9
		cs.name = "CollisionShape3D"
		add_child(cs)
	for c in get_children():
		if c is Node3D and not (c is CollisionShape3D):
			_model = c
	if _model == null:
		# placeholder body so the player can see themselves; replace by adding a character model as a child
		var mi := MeshInstance3D.new()
		var cm := CapsuleMesh.new()
		cm.radius = 0.32
		cm.height = 1.7
		mi.mesh = cm
		mi.position.y = 0.85
		var mat := StandardMaterial3D.new()
		mat.albedo_color = Color(0.25, 0.55, 0.95)
		mi.material_override = mat
		var nose := MeshInstance3D.new()
		var bm := BoxMesh.new()
		bm.size = Vector3(0.18, 0.1, 0.2)
		nose.mesh = bm
		nose.position = Vector3(0, 0.6, 0.3)
		mi.add_child(nose)
		_model = Node3D.new()
		_model.name = "PlaceholderModel"
		_model.add_child(mi)
		add_child(_model)
	if _model:
		_anim = _model.find_child("AnimationPlayer", true, false)
		GFAnim.setup_loops(_anim)
	_pitch = deg_to_rad(camera_pitch_deg)
	_yaw = rotation.y + deg_to_rad(start_yaw_deg)
	rotation.y = 0.0
	if _model:
		_model.rotation.y = _yaw + PI
	_pivot = Node3D.new()
	_pivot.name = "CameraPivot"
	_pivot.top_level = true
	add_child(_pivot)
	_cam = Camera3D.new()
	_cam.current = true
	_cam.far = 500.0
	_pivot.add_child(_cam)
	if camera_mode == "first_person" and _model:
		_model.visible = false
	_update_camera(1.0)

func _unhandled_input(e: InputEvent) -> void:
	if e is InputEventMouseMotion and (Input.is_mouse_button_pressed(MOUSE_BUTTON_RIGHT) or Input.mouse_mode == Input.MOUSE_MODE_CAPTURED):
		_yaw -= e.relative.x * mouse_sensitivity
		_pitch = clamp(_pitch - e.relative.y * mouse_sensitivity, -1.3, 0.4)

func _dialogue_active() -> bool:
	for b in get_tree().get_nodes_in_group("gf_dialogue_box"):
		if b.has_method("is_active") and b.is_active():
			return true
	return false

func _key(k: Key, action: String) -> float:
	return 1.0 if Input.is_key_pressed(k) or (InputMap.has_action(action) and Input.is_action_pressed(action)) else 0.0

func _physics_process(delta: float) -> void:
	if not is_on_floor():
		velocity.y -= _gravity * delta
	var busy := _dialogue_active()
	var input := Vector2.ZERO
	if not busy:
		input.x = max(_key(KEY_D, "ui_right"), _key(KEY_RIGHT, "ui_right")) - max(_key(KEY_A, "ui_left"), _key(KEY_LEFT, "ui_left"))
		input.y = max(_key(KEY_S, "ui_down"), _key(KEY_DOWN, "ui_down")) - max(_key(KEY_W, "ui_up"), _key(KEY_UP, "ui_up"))
		if Input.is_key_pressed(KEY_Q): _yaw += 2.0 * delta
		if Input.is_key_pressed(KEY_R): _yaw -= 2.0 * delta
		if Input.is_key_pressed(KEY_SPACE) and is_on_floor():
			velocity.y = jump_velocity
	var dir := Vector3(input.x, 0, input.y).rotated(Vector3.UP, _yaw)
	if auto_target != null and not busy:
		var to: Vector3 = auto_target - global_position
		to.y = 0
		if to.length() < 0.6:
			auto_target = null
			dir = Vector3.ZERO
		else:
			dir = to.normalized()
	if dir.length() > 1.0:
		dir = dir.normalized()
	var spd := speed * (sprint_multiplier if Input.is_key_pressed(KEY_SHIFT) else 1.0)
	velocity.x = dir.x * spd
	velocity.z = dir.z * spd
	move_and_slide()
	if _model and dir.length() > 0.05:
		# glTF models face +Z
		_model.rotation.y = lerp_angle(_model.rotation.y, atan2(dir.x, dir.z), clamp(12.0 * delta, 0.0, 1.0))
	if _anim:
		var want := "walk" if dir.length() > 0.05 and is_on_floor() else "idle"
		if want == "walk" and Input.is_key_pressed(KEY_SHIFT) and _anim.has_animation("run"):
			want = "run"
		if _anim.has_animation(want) and _anim.current_animation != want:
			_anim.play(want, 0.2)
	_update_camera(delta)

func _update_camera(delta: float) -> void:
	if _pivot == null:
		return
	var head := global_position + Vector3(0, 1.6, 0)
	match camera_mode:
		"first_person":
			_pivot.global_position = head
			_pivot.rotation = Vector3(_pitch, _yaw, 0)
			_cam.position = Vector3.ZERO
		"top_down":
			_pivot.global_position = _pivot.global_position.lerp(global_position, clamp(8.0 * delta, 0.0, 1.0))
			_pivot.rotation = Vector3(deg_to_rad(-60), _yaw, 0)
			_cam.position = Vector3(0, 0, camera_distance * 2.0)
		_:
			_pivot.global_position = _pivot.global_position.lerp(head, clamp(10.0 * delta, 0.0, 1.0))
			_pivot.rotation = Vector3(_pitch, _yaw, 0)
			_cam.position = Vector3(0, 0, camera_distance)
`;

export const GODOT_NPC = `extends Node3D
## Game Forge NPC (generated). Put a character model (.glb instance) as a child.
## Shows "[E] Talk" when the player is near; E starts dialogue_id in the scene's dialogue box.
## Faces the player and plays "talk" while speaking, "idle" otherwise.

signal talked(dialogue_id: String)

@export var dialogue_id := ""
@export var display_name := ""
@export var idle_animation := "idle"
@export var talk_animation := "talk"
@export var interact_radius := 2.6
@export var face_player := true

var _anim: AnimationPlayer
var _label: Label3D
var _near := false
var _talking := false

func _ready() -> void:
	add_to_group("gf_npc")
	_anim = find_child("AnimationPlayer", true, false)
	GFAnim.setup_loops(_anim)
	_play(idle_animation)
	var body := StaticBody3D.new()
	var bcs := CollisionShape3D.new()
	var cap := CapsuleShape3D.new()
	cap.radius = 0.4
	cap.height = 1.8
	bcs.shape = cap
	bcs.position.y = 0.9
	body.add_child(bcs)
	add_child(body)
	var area := Area3D.new()
	var acs := CollisionShape3D.new()
	var sph := SphereShape3D.new()
	sph.radius = interact_radius
	acs.shape = sph
	acs.position.y = 1.0
	area.add_child(acs)
	add_child(area)
	area.body_entered.connect(_on_enter)
	area.body_exited.connect(_on_exit)
	_label = Label3D.new()
	_label.text = "[E] " + (display_name if display_name != "" else "Talk")
	_label.billboard = BaseMaterial3D.BILLBOARD_ENABLED
	_label.position.y = 2.25
	_label.font_size = 72
	_label.outline_size = 12
	_label.no_depth_test = true
	_label.visible = false
	add_child(_label)

func is_player_near() -> bool:
	return _near

func _on_enter(b: Node) -> void:
	if b.is_in_group("gf_player"):
		_near = true
		_label.visible = not _talking

func _on_exit(b: Node) -> void:
	if b.is_in_group("gf_player"):
		_near = false
		_label.visible = false

func _play(anim: String) -> void:
	if _anim and _anim.has_animation(anim):
		_anim.play(anim, 0.25)

func _unhandled_input(e: InputEvent) -> void:
	if _near and not _talking and e is InputEventKey and e.pressed and not e.echo and e.keycode == KEY_E:
		get_viewport().set_input_as_handled()
		talk()

func talk() -> void:
	var box = get_tree().get_first_node_in_group("gf_dialogue_box")
	if box == null or dialogue_id == "" or box.is_active():
		return
	_talking = true
	_label.visible = false
	if face_player:
		var p = get_tree().get_first_node_in_group("gf_player")
		if p:
			var to: Vector3 = p.global_position - global_position
			rotation.y = atan2(to.x, to.z)
	_play(talk_animation)
	box.dialogue_finished.connect(_on_done, CONNECT_ONE_SHOT)
	box.play(dialogue_id)
	talked.emit(dialogue_id)

func _on_done() -> void:
	_talking = false
	_play(idle_animation)
	_label.visible = _near
`;

export const GODOT_ANIM = `class_name GFAnim
extends RefCounted
## Animation helpers (generated).
const LOOPING := ["idle", "walk", "run", "talk", "sit", "cross_arms", "lean_counter", "wipe", "stir"]

static func setup_loops(ap: AnimationPlayer) -> void:
	if ap == null:
		return
	for n in ap.get_animation_list():
		if String(n).get_basename() in LOOPING or String(n) in LOOPING:
			ap.get_animation(n).loop_mode = Animation.LOOP_LINEAR
`;

/** Headless builder: reads res://scenes/<name>.scene.json and writes the generated base res://scenes/generated/<name>.gen.tscn. */
export const GODOT_SCENE_BUILDER = `extends SceneTree
## Game Forge scene builder (generated). godot --headless --path <proj> --script res://addons/gameforge/gf_scene_builder.gd -- res://scenes/x.scene.json

var spec: Dictionary
var level: Node3D
var log_lines := []

func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	if args.is_empty():
		push_error("GF_BUILD_FAIL missing spec path")
		quit(1)
		return
	var f := FileAccess.open(args[0], FileAccess.READ)
	if f == null:
		push_error("GF_BUILD_FAIL cannot open " + args[0])
		quit(1)
		return
	spec = JSON.parse_string(f.get_as_text())
	level = Node3D.new()
	level.name = String(spec.get("name", "Level")).to_pascal_case()
	get_root().add_child(level)
	_environment()
	_ground()
	for o in spec.get("objects", []):
		_object(o)
	for c in spec.get("colliders", []):
		_collider(c)
	for l in spec.get("lights", []):
		_light(l)
	var has_npc: bool = spec.get("npcs", []).size() > 0
	for n in spec.get("npcs", []):
		_npc(n)
	if spec.has("player") and spec["player"] != null:
		_player(spec["player"])
	elif spec.has("camera"):
		_camera(spec["camera"])
	if has_npc or spec.get("dialogue_box", false):
		var box := CanvasLayer.new()
		box.name = "DialogueBox"
		box.set_script(load("res://addons/gameforge/gf_dialogue_box.gd"))
		box.set("language", String(spec.get("language", "")))
		_own(level, box)
	for v in spec.get("vfx", []):
		_vfx(v)
	for c in spec.get("cutscenes", []):
		var cs := Node3D.new()
		cs.name = "Cutscene" + String(c.get("id", "")).to_pascal_case()
		cs.set_script(load("res://addons/gameforge/gf_cutscene.gd"))
		cs.set("data", c)
		cs.position = _v3(c.get("position"))
		_own(level, cs)
	for a in spec.get("ambience", []):
		var apath := GFGame.find_sound(String(a.get("sound", "")))
		if apath == "":
			log_lines.append("WARN ambience not found: " + String(a.get("sound", "")))
			continue
		var an: Node
		if a.has("position"):
			var a3 := AudioStreamPlayer3D.new()
			a3.position = _v3(a["position"])
			a3.unit_size = float(a.get("unit_size", 4.0))
			a3.max_distance = float(a.get("max_distance", 30.0))
			a3.volume_db = float(a.get("volume_db", 0.0))
			a3.bus = "Ambience"
			a3.stream = load(apath)
			a3.autoplay = true
			an = a3
		else:
			var a2 := AudioStreamPlayer.new()
			a2.volume_db = float(a.get("volume_db", -8.0))
			a2.bus = "Ambience"
			a2.stream = load(apath)
			a2.autoplay = true
			an = a2
		an.name = "Amb" + String(a.get("sound", "")).to_pascal_case()
		_loop_stream(an.get("stream"))
		_own(level, an)
	var game := CanvasLayer.new()
	game.name = "Game"
	game.set_script(load("res://addons/gameforge/gf_game.gd"))
	_own(level, game)
	if String(spec.get("music", "")) != "":
		var path := "res://assets/music/%s.ogg" % spec["music"]
		if ResourceLoader.exists(path):
			var mp := AudioStreamPlayer.new()
			mp.name = "Music"
			mp.stream = load(path)
			mp.bus = "Music"
			mp.autoplay = true
			mp.volume_db = float(spec.get("music_volume_db", -6.0))
			_own(level, mp)
		else:
			log_lines.append("WARN music not found: " + path)
	if String(spec.get("hud_hint", "")) != "":
		var hud := CanvasLayer.new()
		hud.name = "HUD"
		var lab := Label.new()
		lab.name = "Hint"
		lab.text = spec["hud_hint"]
		lab.position = Vector2(16, 12)
		lab.add_theme_font_size_override("font_size", 18)
		lab.add_theme_color_override("font_outline_color", Color.BLACK)
		lab.add_theme_constant_override("outline_size", 6)
		hud.add_child(lab)
		_own(level, hud)
	# The generated base goes to scenes/generated/; scenes/<name>.tscn is an inherited scene that holds hand edits (written by Game Forge).
	var sname := String(spec.get("name", "level")).to_snake_case()
	var out := "res://scenes/generated/%s.gen.tscn" % sname
	var main_path := "res://scenes/%s.tscn" % sname
	DirAccess.make_dir_recursive_absolute("res://scenes/generated")
	var ps := PackedScene.new()
	var err := ps.pack(level)
	if err != OK:
		push_error("GF_BUILD_FAIL pack error %d" % err)
		quit(1)
		return
	DirAccess.make_dir_recursive_absolute("res://scenes")
	err = ResourceSaver.save(ps, out)
	if err != OK:
		push_error("GF_BUILD_FAIL save error %d" % err)
		quit(1)
		return
	if spec.get("main", false):
		ProjectSettings.set_setting("application/run/main_scene", main_path)
		ProjectSettings.save()
	for l in log_lines:
		print(l)
	print("GF_BUILD_OK ", main_path, " nodes=", _count(level))
	quit()

## true for a non-empty settings dictionary or boolean true (JSON fields that accept either).
func _on(v) -> bool:
	return (typeof(v) == TYPE_DICTIONARY) or (typeof(v) == TYPE_BOOL and v)

func _loop_stream(st) -> void:
	if st is AudioStreamOggVorbis or st is AudioStreamMP3:
		st.loop = true
	elif st is AudioStreamWAV:
		st.loop_mode = AudioStreamWAV.LOOP_FORWARD
		st.loop_end = int(st.get_length() * st.mix_rate)

func _vfx(v: Dictionary) -> void:
	var gp: GPUParticles3D = GFVfx.make(String(v.get("preset", "steam")), v)
	gp.position = _v3(v.get("position"))
	gp.rotation_degrees = _v3(v.get("rotation"))
	_own(level, gp)

func _add_face(model: Node) -> void:
	for mi in model.find_children("*", "MeshInstance3D", true, false):
		if mi.mesh and mi.mesh.get_blend_shape_count() > 0:
			for i in mi.mesh.get_blend_shape_count():
				if String(mi.mesh.get_blend_shape_name(i)) == "mouth_open":
					var f := Node.new()
					f.name = "Face"
					f.set_script(load("res://addons/gameforge/gf_face.gd"))
					model.add_child(f)
					f.owner = level
					return

func _material(name: String, uv_scale: float) -> StandardMaterial3D:
	var dir := "res://assets/materials/%s/" % name
	var mat := StandardMaterial3D.new()
	if not ResourceLoader.exists(dir + "albedo.png"):
		log_lines.append("WARN material not found: " + dir)
		return mat
	mat.albedo_texture = load(dir + "albedo.png")
	if ResourceLoader.exists(dir + "normal.png"):
		mat.normal_enabled = true
		mat.normal_texture = load(dir + "normal.png")
	if ResourceLoader.exists(dir + "roughness.png"):
		mat.roughness_texture = load(dir + "roughness.png")
		mat.roughness = 1.0
	if ResourceLoader.exists(dir + "ao.png"):
		mat.ao_enabled = true
		mat.ao_texture = load(dir + "ao.png")
	mat.uv1_scale = Vector3(uv_scale, uv_scale, uv_scale)
	mat.texture_filter = BaseMaterial3D.TEXTURE_FILTER_LINEAR_WITH_MIPMAPS_ANISOTROPIC
	return mat

func _count(n: Node) -> int:
	var c := 1
	for ch in n.get_children():
		c += _count(ch)
	return c

## Add n to parent and make it (and the children it had before entering the tree) part of the saved scene.
## Children that scripts create in _ready() stay unowned, so they are re-created at runtime instead of duplicated.
func _own(parent: Node, n: Node) -> void:
	var pre := []
	_collect(n, pre)
	parent.add_child(n)
	for x in pre:
		x.owner = level

func _collect(n: Node, out: Array) -> void:
	out.append(n)
	if n.scene_file_path != "":
		return  # instanced scene: its internals belong to the sub-scene
	for c in n.get_children():
		_collect(c, out)

func _v3(a, d := Vector3.ZERO) -> Vector3:
	if a == null:
		return d
	return Vector3(float(a[0]), float(a[1]), float(a[2]))

func _place(n: Node3D, o: Dictionary) -> void:
	n.position = _v3(o.get("position"))
	n.rotation_degrees = _v3(o["rotation"]) if o.has("rotation") else Vector3(0, float(o.get("rotation_y", 0.0)), 0)
	var s = o.get("scale", 1.0)
	n.scale = _v3(s) if typeof(s) == TYPE_ARRAY else Vector3.ONE * float(s)

func _model_scene(model: String) -> PackedScene:
	var path := model if model.begins_with("res://") else "res://assets/models/%s/%s.glb" % [model, model]
	if not ResourceLoader.exists(path):
		log_lines.append("WARN model not found: " + path)
		return null
	return load(path)

func _color(c, d := Color.WHITE) -> Color:
	return Color(String(c)) if c != null else d

func _object(o: Dictionary) -> void:
	var node: Node3D
	if o.has("primitive"):
		node = _primitive(o)
	else:
		var ps := _model_scene(String(o.get("model", "")))
		if ps == null:
			return
		node = ps.instantiate()
	node.name = String(o.get("name", o.get("model", o.get("primitive", "Object")))).to_pascal_case()
	_place(node, o)
	_own(level, node)
	if String(o.get("material", "")) != "":
		var mat := _material(String(o["material"]), float(o.get("uv_scale", 1.0)))
		for mi in node.find_children("*", "MeshInstance3D", true, false):
			mi.material_override = mat
	var col = o.get("collision", true)
	if o.has("primitive"):
		pass
	elif typeof(col) == TYPE_STRING and col == "box":
		_add_box_collision(node)
	elif col:
		_add_collision(node)

## Invisible blocker or walkable surface (box), e.g. a floor slab, a ramp, a wall the mesh lacks.
func _collider(c: Dictionary) -> void:
	var body := StaticBody3D.new()
	body.name = String(c.get("name", "Collider")).to_pascal_case()
	var cs := CollisionShape3D.new()
	var bs := BoxShape3D.new()
	bs.size = _v3(c.get("size"), Vector3.ONE)
	cs.shape = bs
	body.add_child(cs)
	_place(body, c)
	_own(level, body)

func _add_box_collision(inst: Node3D) -> void:
	var aabb := AABB()
	var first := true
	for mi in inst.find_children("*", "MeshInstance3D", true, false):
		if mi.mesh == null:
			continue
		var b: AABB = _rel_xform(mi, inst) * mi.mesh.get_aabb()
		aabb = b if first else aabb.merge(b)
		first = false
	if first:
		return
	var body := StaticBody3D.new()
	body.name = "Collision"
	inst.add_child(body)
	body.owner = level
	var cs := CollisionShape3D.new()
	var bs := BoxShape3D.new()
	bs.size = aabb.size
	cs.shape = bs
	cs.position = aabb.get_center()
	body.add_child(cs)
	cs.owner = level

func _primitive(o: Dictionary) -> Node3D:
	var body := StaticBody3D.new()
	var mi := MeshInstance3D.new()
	var shape_node := CollisionShape3D.new()
	var size := _v3(o.get("size"), Vector3.ONE)
	var mat := StandardMaterial3D.new()
	mat.albedo_color = _color(o.get("color"), Color(0.7, 0.7, 0.7))
	match String(o["primitive"]):
		"cylinder":
			var m := CylinderMesh.new(); m.top_radius = size.x / 2; m.bottom_radius = size.x / 2; m.height = size.y
			var s := CylinderShape3D.new(); s.radius = size.x / 2; s.height = size.y
			mi.mesh = m; shape_node.shape = s
		"sphere":
			var m := SphereMesh.new(); m.radius = size.x / 2; m.height = size.x
			var s := SphereShape3D.new(); s.radius = size.x / 2
			mi.mesh = m; shape_node.shape = s
		_:
			var m := BoxMesh.new(); m.size = size
			var s := BoxShape3D.new(); s.size = size
			mi.mesh = m; shape_node.shape = s
	mi.material_override = mat
	mi.position.y = size.y / 2
	shape_node.position.y = size.y / 2
	body.add_child(mi)
	body.add_child(shape_node)
	return body

## Transform of node relative to ancestor (works before the tree is running, unlike global_transform).
func _rel_xform(node: Node, ancestor: Node) -> Transform3D:
	var t := Transform3D.IDENTITY
	var n := node
	while n != null and n != ancestor:
		if n is Node3D:
			t = n.transform * t
		n = n.get_parent()
	return t

func _add_collision(inst: Node3D) -> void:
	var body := StaticBody3D.new()
	body.name = "Collision"
	inst.add_child(body)
	body.owner = level
	for mi in inst.find_children("*", "MeshInstance3D", true, false):
		if mi.mesh == null:
			continue
		var cs := CollisionShape3D.new()
		cs.shape = mi.mesh.create_trimesh_shape()
		cs.transform = _rel_xform(mi, inst)
		body.add_child(cs)
		cs.owner = level

func _environment() -> void:
	var env_spec: Dictionary = spec.get("environment", {})
	var preset := String(env_spec.get("sky", "day"))
	var p = {
		"day": [Color("#3d7fd6"), Color("#bcd6ef"), Color("#fff4e0"), 1.3, -50.0, 0.6],
		"sunset": [Color("#2e3a78"), Color("#f2a65a"), Color("#ffb070"), 1.0, -12.0, 0.45],
		"night": [Color("#02040c"), Color("#16203a"), Color("#9fb4ff"), 0.25, -40.0, 0.25],
		"overcast": [Color("#7d8794"), Color("#b5bcc4"), Color("#e6e9ee"), 0.6, -60.0, 0.7],
	}.get(preset, null)
	if p == null:
		p = [Color("#3d7fd6"), Color("#bcd6ef"), Color("#fff4e0"), 1.3, -50.0, 0.6]
	var we := WorldEnvironment.new()
	we.name = "WorldEnvironment"
	var env := Environment.new()
	var sky := Sky.new()
	var sm := ProceduralSkyMaterial.new()
	sm.sky_top_color = p[0]
	sm.sky_horizon_color = p[1]
	sm.ground_horizon_color = p[1]
	sm.ground_bottom_color = p[1].darkened(0.5)
	sky.sky_material = sm
	env.background_mode = Environment.BG_SKY
	env.sky = sky
	env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	env.ambient_light_energy = p[5]
	env.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	if env_spec.get("fog", false):
		env.fog_enabled = true
		env.fog_light_color = p[1]
		env.fog_density = float(env_spec.get("fog_density", 0.01))
	var L: Dictionary = spec.get("lighting", {})
	var sky_o: Dictionary = L.get("sky", {})
	if sky_o.has("top"): sm.sky_top_color = Color(String(sky_o["top"]))
	if sky_o.has("horizon"):
		sm.sky_horizon_color = Color(String(sky_o["horizon"])); sm.ground_horizon_color = sm.sky_horizon_color
	if sky_o.has("ground"): sm.ground_bottom_color = Color(String(sky_o["ground"]))
	if sky_o.has("energy"): sm.sky_energy_multiplier = float(sky_o["energy"])
	if L.has("background_color"):
		env.background_mode = Environment.BG_COLOR
		env.background_color = Color(String(L["background_color"]))
	var tm := {"linear": Environment.TONE_MAPPER_LINEAR, "reinhard": Environment.TONE_MAPPER_REINHARDT, "filmic": Environment.TONE_MAPPER_FILMIC, "aces": Environment.TONE_MAPPER_ACES, "agx": Environment.TONE_MAPPER_AGX}
	env.tonemap_mode = tm.get(String(L.get("tonemap", "filmic")), Environment.TONE_MAPPER_FILMIC)
	env.tonemap_exposure = float(L.get("exposure", 1.0))
	env.tonemap_white = float(L.get("white", 1.0 if env.tonemap_mode == Environment.TONE_MAPPER_LINEAR else 6.0))
	var amb: Dictionary = L.get("ambient", {})
	if amb.has("color"):
		env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
		env.ambient_light_color = Color(String(amb["color"]))
	if amb.has("energy"): env.ambient_light_energy = float(amb["energy"])
	if amb.has("sky_contribution"): env.ambient_light_sky_contribution = float(amb["sky_contribution"])
	var gl = L.get("glow", null)
	if _on(gl):
		var g: Dictionary = gl if typeof(gl) == TYPE_DICTIONARY else {}
		env.glow_enabled = true
		env.glow_intensity = float(g.get("intensity", 0.8))
		env.glow_strength = float(g.get("strength", 1.0))
		env.glow_bloom = float(g.get("bloom", 0.05))
		env.glow_hdr_threshold = float(g.get("threshold", 1.0))
		env.glow_blend_mode = Environment.GLOW_BLEND_MODE_SOFTLIGHT
	if _on(L.get("ssao", false)):
		var a: Dictionary = L["ssao"] if typeof(L["ssao"]) == TYPE_DICTIONARY else {}
		env.ssao_enabled = true
		env.ssao_radius = float(a.get("radius", 1.0)); env.ssao_intensity = float(a.get("intensity", 2.0))
	if _on(L.get("ssil", false)):
		env.ssil_enabled = true
	if _on(L.get("ssr", false)):
		env.ssr_enabled = true
	if _on(L.get("sdfgi", false)):
		env.sdfgi_enabled = true
		env.sdfgi_use_occlusion = true
	var vf = L.get("volumetric_fog", null)
	if _on(vf):
		var d: Dictionary = vf if typeof(vf) == TYPE_DICTIONARY else {}
		env.volumetric_fog_enabled = true
		env.volumetric_fog_density = float(d.get("density", 0.02))
		env.volumetric_fog_albedo = Color(String(d.get("albedo", "#ffffff")))
		env.volumetric_fog_emission = Color(String(d.get("emission", "#000000")))
		env.volumetric_fog_anisotropy = float(d.get("anisotropy", 0.3))
		env.volumetric_fog_length = float(d.get("length", 64.0))
	var fg = L.get("fog", null)
	if _on(fg):
		var d2: Dictionary = fg if typeof(fg) == TYPE_DICTIONARY else {}
		env.fog_enabled = true
		env.fog_light_color = Color(String(d2.get("color", p[1].to_html())))
		env.fog_density = float(d2.get("density", 0.01))
		env.fog_sky_affect = float(d2.get("sky_affect", 0.5))
		if d2.has("height"):
			env.fog_height = float(d2["height"]); env.fog_height_density = float(d2.get("height_density", 0.5))
	var adj: Dictionary = L.get("adjustments", {})
	if not adj.is_empty():
		env.adjustment_enabled = true
		env.adjustment_brightness = float(adj.get("brightness", 1.0))
		env.adjustment_contrast = float(adj.get("contrast", 1.0))
		env.adjustment_saturation = float(adj.get("saturation", 1.0))
		if String(adj.get("lut", "")) != "" and ResourceLoader.exists(String(adj["lut"])):
			env.adjustment_color_correction = load(String(adj["lut"]))
	we.environment = env
	_own(level, we)
	var sun_o: Dictionary = L.get("sun", {})
	if sun_o.get("enabled", true):
		var sun := DirectionalLight3D.new()
		sun.name = "Sun"
		sun.light_color = Color(String(sun_o["color"])) if sun_o.has("color") else p[2]
		sun.light_energy = float(sun_o.get("energy", p[3]))
		sun.shadow_enabled = bool(sun_o.get("shadows", true))
		sun.light_angular_distance = float(sun_o.get("softness", 0.5))
		sun.directional_shadow_max_distance = float(sun_o.get("shadow_distance", 60.0))
		sun.rotation_degrees = Vector3(float(sun_o.get("pitch", p[4])), float(sun_o.get("yaw", env_spec.get("sun_yaw", 35.0))), 0)
		if L.has("volumetric_fog"):
			sun.light_volumetric_fog_energy = float(sun_o.get("fog_energy", 1.0))
		_own(level, sun)

func _ground() -> void:
	var g = spec.get("ground", {"size": 60, "color": "#6f9a4f"})
	if g == null or g.is_empty():
		return
	var size := float(g.get("size", 60))
	var body := StaticBody3D.new()
	body.name = "Ground"
	var mi := MeshInstance3D.new()
	var pm := PlaneMesh.new()
	pm.size = Vector2(size, size)
	mi.mesh = pm
	var mat := StandardMaterial3D.new()
	if String(g.get("material", "")) != "":
		mat = _material(String(g["material"]), float(g.get("uv_scale", size / 4.0)))
	else:
		mat.albedo_color = _color(g.get("color"), Color("#6f9a4f"))
		mat.roughness = 1.0
	mi.material_override = mat
	body.add_child(mi)
	var cs := CollisionShape3D.new()
	var bs := BoxShape3D.new()
	bs.size = Vector3(size, 0.2, size)
	cs.shape = bs
	cs.position.y = -0.1
	body.add_child(cs)
	_own(level, body)

func _light(l: Dictionary) -> void:
	var t := String(l.get("type", "omni"))
	var light: Light3D = SpotLight3D.new() if t == "spot" else OmniLight3D.new()
	light.name = String(l.get("name", "Light"))
	light.position = _v3(l.get("position"))
	light.light_color = _color(l.get("color"), Color("#ffd9a0"))
	light.light_energy = float(l.get("energy", 2.0))
	light.shadow_enabled = bool(l.get("shadows", false))
	light.light_size = float(l.get("size", 0.0))
	light.light_volumetric_fog_energy = float(l.get("fog_energy", 1.0))
	if l.has("flicker"):
		light.set_meta("gf_flicker", float(l["flicker"]))
	if light is OmniLight3D:
		light.set("omni_range", float(l.get("range", 8.0)))
	else:
		light.set("spot_range", float(l.get("range", 10.0)))
		light.set("spot_angle", float(l.get("angle", 45.0)))
		light.rotation_degrees = _v3(l.get("rotation"), Vector3(-90, 0, 0))
	_own(level, light)

func _npc(n: Dictionary) -> void:
	var npc := Node3D.new()
	npc.name = String(n.get("name", n.get("model", "NPC"))).to_pascal_case()
	npc.set_script(load("res://addons/gameforge/gf_npc.gd"))
	npc.set("dialogue_id", String(n.get("dialogue", "")))
	npc.set("display_name", String(n.get("display_name", "")))
	npc.set("interact_radius", float(n.get("interact_radius", 2.6)))
	npc.set("idle_animation", String(n.get("idle_animation", "idle")))
	npc.set("talk_animation", String(n.get("talk_animation", "talk")))
	_place(npc, n)
	_own(level, npc)
	var ps := _model_scene(String(n.get("model", "")))
	if ps:
		var m := ps.instantiate()
		m.name = "Model"
		npc.add_child(m)
		m.owner = level
		_add_face(m)

func _player(p: Dictionary) -> void:
	var pl := CharacterBody3D.new()
	pl.name = "Player"
	pl.set_script(load("res://addons/gameforge/gf_player.gd"))
	pl.set("camera_mode", String(p.get("camera", "third_person")))
	pl.set("speed", float(p.get("speed", 4.5)))
	pl.set("camera_distance", float(p.get("camera_distance", 6.0)))
	pl.position = _v3(p.get("position"), Vector3(0, 0, 6))
	pl.set("start_yaw_deg", float(p.get("rotation_y", 0.0)))
	_own(level, pl)
	if String(p.get("model", "")) != "":
		var ps := _model_scene(String(p["model"]))
		if ps:
			var m := ps.instantiate()
			m.name = "Model"
			pl.add_child(m)
			m.owner = level
			_add_face(m)

func _camera(c: Dictionary) -> void:
	var cam := Camera3D.new()
	cam.name = "Camera"
	cam.transform = Transform3D(Basis(), _v3(c.get("position"), Vector3(0, 8, 14))).looking_at(_v3(c.get("look_at"), Vector3.ZERO), Vector3.UP)
	cam.current = true
	_own(level, cam)
`;

/** Windowed playtest runner: loads a scene, replays input steps, saves screenshots, prints probes. */
export const GODOT_PLAYTEST = `extends SceneTree
## Game Forge playtest (generated). godot --path <proj> --script res://addons/gameforge/gf_playtest.gd -- <steps.json>

var steps: Dictionary

func _initialize() -> void:
	_run.call_deferred()

func _press(code: Key, pressed: bool) -> void:
	var ev := InputEventKey.new()
	ev.keycode = code
	ev.physical_keycode = code
	ev.pressed = pressed
	Input.parse_input_event(ev)

func _frames(n: int) -> void:
	for i in n:
		await process_frame

func _shot(name: String) -> void:
	await RenderingServer.frame_post_draw
	var img := get_root().get_texture().get_image()
	var path: String = steps.get("out_dir", "user://") + "/" + name + ".png"
	img.save_png(path)
	print("GF_SHOT ", path)

func _probe(expr: String) -> void:
	var e := Expression.new()
	if e.parse(expr) != OK:
		print("GF_PROBE ", expr, " => PARSE ERROR ", e.get_error_text())
		return
	var v = e.execute([], self, false)
	print("GF_PROBE ", expr, " => ", v)

## The player: the gf_player group, a "player"/"Player" group, or the first CharacterBody3D/2D in the scene (any game).
func player() -> Node:
	for g in ["gf_player", "player", "Player"]:
		var p = get_first_node_in_group(g)
		if p: return p
	if current_scene:
		for cls in ["CharacterBody3D", "CharacterBody2D"]:
			var found := current_scene.find_children("*", cls, true, false)
			if found.size() > 0: return found[0]
	return null

## Global singletons (autoloads) of any game: autoload("GameState").credits
func autoload(n: String) -> Node:
	return get_root().get_node_or_null(n)

## Game Forge dialogue state without a hard dependency (the script exists only in Game Forge projects).
func _gf_state() -> Variant:
	if not ResourceLoader.exists("res://addons/gameforge/gf_dialogue.gd"):
		return null
	return load("res://addons/gameforge/gf_dialogue.gd").state

func _target_pos(target) -> Variant:
	if typeof(target) == TYPE_STRING:
		var n = node(target)
		if n == null or not ("global_position" in n):
			print("GF_FAIL node not found ", target)
			return null
		return n.global_position
	return Vector3(target[0], target[1], target[2])

## Horizontal radius of what a node shows (merged AABB of its meshes/CSG/sprites), to stop in front of big objects.
func _radius(n: Node) -> float:
	var r := 0.0
	var items: Array = [n] + n.find_children("*", "GeometryInstance3D", true, false)
	for v in items:
		# meshes, CSG and sprites only: lights, particles and fog volumes report their range, not their shape
		if v is GeometryInstance3D and v.is_visible_in_tree() and not (v is GPUParticles3D or v is CPUParticles3D):
			var box: AABB = v.global_transform * v.get_aabb()
			for c in [box.position, box.end]:
				r = maxf(r, Vector2(c.x - n.global_position.x, c.z - n.global_position.z).length())
	return minf(r, 12.0)

## Turn the player (body yaw) and its camera (pitch) to look at a point.
func _face(p: Node, pos: Vector3) -> void:
	var cam := get_root().get_camera_3d()
	var from: Vector3 = cam.global_position if cam else p.global_position
	var d := pos - from
	if d.length() < 0.01: return
	var yaw := atan2(-d.x, -d.z)
	p.rotation.y = yaw
	if cam and cam != p:
		cam.global_rotation = Vector3(atan2(d.y, Vector2(d.x, d.z).length()), yaw, 0.0)

func dialogue_box() -> Node:
	return get_first_node_in_group("gf_dialogue_box")

func dialogue_text() -> String:
	var b = dialogue_box()
	return b.dlg.text() if b and b.is_active() and b.dlg else ""

func node(path: String) -> Node:
	return current_scene.find_child(path, true, false) if current_scene else null

func _run() -> void:
	var args := OS.get_cmdline_user_args()
	steps = JSON.parse_string(FileAccess.open(args[0], FileAccess.READ).get_as_text())
	var scene_path: String = steps.get("scene", ProjectSettings.get_setting("application/run/main_scene", ""))
	if scene_path == "":
		print("GF_FAIL no scene")
		quit(1)
		return
	change_scene_to_file(scene_path)
	await _frames(int(steps.get("warmup_frames", 20)))
	for s in steps.get("steps", []):
		if s.has("wait"):
			await _frames(int(s["wait"]))
		elif s.has("hold"):
			var code := OS.find_keycode_from_string(String(s["hold"]))
			_press(code, true)
			await _frames(int(s.get("frames", 30)))
			_press(code, false)
			await _frames(2)
		elif s.has("tap"):
			var code := OS.find_keycode_from_string(String(s["tap"]))
			_press(code, true)
			await _frames(2)
			_press(code, false)
			await _frames(int(s.get("after", 10)))
		elif s.has("walk_to"):
			var p = player()
			if p == null:
				print("GF_FAIL walk_to: no player (group gf_player/player or a CharacterBody)")
				continue
			var tp = _target_pos(s["walk_to"])
			if tp == null: continue
			var pos: Vector3 = tp
			if typeof(s["walk_to"]) == TYPE_STRING:
				var away: Vector3 = p.global_position - tp
				away.y = 0.0
				if away.length() < 0.01: away = Vector3(0, 0, 1)
				# stop_distance counts from the object's edge, not its centre (big machines, buildings)
				pos = tp + away.normalized() * (_radius(node(s["walk_to"])) + float(s.get("stop_distance", 1.2)))
			if not ("auto_target" in p):
				# not a Game Forge player: place it in front of the target and face it
				p.global_position = Vector3(pos.x, p.global_position.y, pos.z)
				_face(p, tp)
				await _frames(int(s.get("after", 10)))
				print("GF_WALK teleported pos=", p.global_position)
				continue
			p.auto_target = pos
			var limit := int(s.get("max_frames", 600))
			while p.auto_target != null and limit > 0:
				await process_frame
				limit -= 1
			print("GF_WALK reached=", p.auto_target == null, " pos=", p.global_position)
		elif s.has("teleport"):
			var p = player()
			var tp = _target_pos(s["teleport"])
			if p and tp != null:
				p.global_position = tp
				await _frames(int(s.get("after", 5)))
				print("GF_WALK teleported pos=", p.global_position)
		elif s.has("look_at"):
			var p = player()
			var tp = _target_pos(s["look_at"])
			if p and tp != null:
				_face(p, tp)
				await _frames(int(s.get("after", 5)))
		elif s.has("call"):
			# run an expression for its side effect: {"call": "autoload('GameState').add_credits(100)"}
			_probe(String(s["call"]))
			await _frames(int(s.get("after", 5)))
		elif s.has("action"):
			# press an input action of the game by name (its own keys are used): {"action": "interact", "frames": 30}
			var a := String(s["action"])
			if not InputMap.has_action(a):
				print("GF_FAIL unknown input action ", a)
				continue
			Input.action_press(a)
			await _frames(int(s.get("frames", 2)))
			Input.action_release(a)
			await _frames(int(s.get("after", 10)))
		elif s.has("screenshot"):
			await _shot(String(s["screenshot"]))
		elif s.has("probe"):
			_probe(String(s["probe"]))
		elif s.has("set"):
			var st = _gf_state()
			if st == null:
				print("GF_FAIL set needs Game Forge dialogue; use call/probe with autoload() in other games")
				continue
			for k in s["set"]:
				st[k] = s["set"][k]
			print("GF_SET ", s["set"])
		elif s.has("profile"):
			var n := int(s["profile"])
			var t0 := Time.get_ticks_usec()
			var worst: float = 0.0
			var last := t0
			for i in n:
				await process_frame
				var now := Time.get_ticks_usec()
				worst = maxf(worst, (now - last) / 1000.0)
				last = now
			var avg: float = (Time.get_ticks_usec() - t0) / 1000.0 / maxf(1.0, float(n))
			var rs := RenderingServer
			print("GF_PROFILE ", JSON.stringify({"frames": n, "avg_ms": snappedf(avg, 0.01), "worst_ms": snappedf(worst, 0.01), "fps": snappedf(1000.0 / maxf(avg, 0.001), 0.1),
				"draw_calls": rs.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_DRAW_CALLS_IN_FRAME),
				"primitives": rs.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_PRIMITIVES_IN_FRAME),
				"objects": rs.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_OBJECTS_IN_FRAME),
				"video_mem_mb": snappedf(rs.get_rendering_info(RenderingServer.RENDERING_INFO_VIDEO_MEM_USED) / 1048576.0, 0.1),
				"texture_mem_mb": snappedf(rs.get_rendering_info(RenderingServer.RENDERING_INFO_TEXTURE_MEM_USED) / 1048576.0, 0.1),
				"static_mem_mb": snappedf(OS.get_static_memory_usage() / 1048576.0, 0.1),
				"nodes": Performance.get_monitor(Performance.OBJECT_NODE_COUNT)}))
		elif s.has("cutscene"):
			var cs = null
			for c in get_nodes_in_group("gf_cutscene"):
				if String(c.data.get("id", c.name)) == String(s["cutscene"]):
					cs = c
			if cs == null:
				print("GF_FAIL cutscene not found ", s["cutscene"])
			else:
				var st = _gf_state()
				if st != null: st.erase("cutscene_" + String(s["cutscene"]))
				cs.play()
				await _frames(int(s.get("after", 30)))
				print("GF_CUTSCENE playing=", cs.is_playing())
		elif s.has("choose"):
			var b = dialogue_box()
			if b: b.pick_choice(int(s["choose"]))
			await _frames(int(s.get("after", 10)))
	print("GF_PLAYTEST_DONE")
	quit()
`;
