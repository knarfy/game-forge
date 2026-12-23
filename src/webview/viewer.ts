import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

declare global {
  interface Window { GF_MODEL: string }
}

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x2a2c31);
const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.01, 5000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;

scene.add(new THREE.HemisphereLight(0xdde8ff, 0x4a4036, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
scene.add(sun);

const info = document.getElementById("info")!;
const animSel = document.getElementById("anim") as HTMLSelectElement;
let mixer: THREE.AnimationMixer | null = null;
let model: THREE.Object3D | null = null;
let turntable = false;
let wire = false;
const clock = new THREE.Clock();

new GLTFLoader().load(
  window.GF_MODEL,
  (gltf) => {
    model = gltf.scene;
    scene.add(model);
    let tris = 0;
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.receiveShadow = true;
        const g = m.geometry;
        tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
      }
    });
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, 0.01);
    camera.position.copy(center).add(new THREE.Vector3(radius * 1.4, radius * 0.9, radius * 1.8));
    controls.target.copy(center);
    sun.position.copy(center).add(new THREE.Vector3(radius * 2, radius * 3, radius * 1.5));
    sun.target.position.copy(center);
    scene.add(sun.target);
    const s = sun.shadow.camera as THREE.OrthographicCamera;
    s.left = s.bottom = -radius * 2;
    s.right = s.top = radius * 2;
    s.far = radius * 10;
    s.updateProjectionMatrix();
    const ground = new THREE.Mesh(new THREE.CircleGeometry(radius * 4, 48), new THREE.MeshStandardMaterial({ color: 0x55585e, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = box.min.y - 0.001;
    ground.receiveShadow = true;
    scene.add(ground);
    const grid = new THREE.GridHelper(radius * 8, 16, 0x777777, 0x444444);
    grid.position.y = box.min.y;
    scene.add(grid);
    info.textContent = `${Math.round(tris)} tris · ${size.x.toFixed(2)} × ${size.y.toFixed(2)} × ${size.z.toFixed(2)} m · ${gltf.animations.length} animations`;
    if (gltf.animations.length) {
      mixer = new THREE.AnimationMixer(model);
      for (const a of gltf.animations) {
        const o = document.createElement("option");
        o.value = a.name;
        o.textContent = a.name;
        animSel.appendChild(o);
      }
      animSel.onchange = () => {
        mixer!.stopAllAction();
        const clip = gltf.animations.find((a) => a.name === animSel.value);
        if (clip) mixer!.clipAction(clip).play();
      };
      const idle = gltf.animations.find((a) => a.name === "idle") || gltf.animations[0];
      animSel.value = idle.name;
      mixer.clipAction(idle).play();
    }
  },
  undefined,
  (err) => (info.textContent = "Failed to load: " + String(err)),
);

document.getElementById("wire")!.onclick = () => {
  wire = !wire;
  model?.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) (Array.isArray(m.material) ? m.material : [m.material]).forEach((mt) => ((mt as THREE.MeshStandardMaterial).wireframe = wire));
  });
};
document.getElementById("rot")!.onclick = () => (turntable = !turntable);

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  mixer?.update(dt);
  if (turntable && model) model.rotation.y += dt * 0.6;
  controls.update();
  renderer.render(scene, camera);
});
