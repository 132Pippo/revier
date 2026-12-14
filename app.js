import { buoyMarks } from './tonnen.js';
import { onResume } from './wetter.js';
import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { initWind, preloadCfd } from './wind.js';
import { initCurrent } from './current.js';
import { initCourse } from './course.js';
import { initAreas } from './areas.js';
import { initRivers } from './fluesse.js';
import { initRoads } from './strassen.js';
import { initGestures } from './gesten.js';
import { initStation } from './stationmarke.js';
import { initRevierwahl } from './revierwahl.js';
import { initLayers } from './ebenen.js';
import { keepOffline } from './offline.js';

const $ = (id) => document.getElementById(id);
let base = 'data/';
const bin = async (file, Type) => {
  const r = await fetch(`${base}${file}`);
  if (!r.ok) throw new Error(`${file}: ${r.status}`);
  return new Type(await r.arrayBuffer());
};

// Tiefenfarben: flach = hell, tief = dunkel
const DEPTH = [[0, '#d9f6ee'], [2, '#a8e6df'], [5, '#74cfd8'], [10, '#49acd0'], [20, '#2c82bd'], [30, '#1f609f'], [50, '#17407a'], [80, '#0e2654']];
const LAND = [[0, '#e8dcb5'], [3, '#d6cf9f'], [40, '#bdbb85'], [120, '#a99e72'], [300, '#8f7f62']];
const LAND_LAKE = [[0, '#c5d29a'], [10, '#b1c183'], [50, '#a2a877'], [150, '#8f8a68']]; // Flachland: gruener
const LAKE_COLOR = '#5f9fc7';
// Flache Seen mit vermessener Tiefe (scripts/17_tiefen.py): alles zwischen 0 und 3 m
const DEPTH_LAKE = [[0, '#eef8e4'], [0.5, '#c6ecdc'], [1, '#8fd6d8'], [1.5, '#55b3d2'], [2, '#3286bd'], [2.5, '#205d9b'], [3.5, '#112f63']];
// Tiefe Seen (Schwerin: bis 44 m)
const DEPTH_DEEP = [[0, '#eef8e4'], [1, '#c6ecdc'], [3, '#8fd6d8'], [6, '#55b3d2'], [10, '#3286bd'], [20, '#205d9b'], [45, '#112f63']];
const lakeScale = (meta) => (meta.zmin < -8 ? DEPTH_DEEP : DEPTH_LAKE);
// Gebirge: gruene Taeler, braune Haenge, grauer Fels, oben hell
const LAND_ALP = [[0, '#b9c78f'], [150, '#94a870'], [600, '#8a8a62'], [1100, '#93856a'], [1600, '#a8a29a'], [2200, '#e6e4e0']];

// Himmel: oben kraeftiger blau, zum Horizont hin heller und dunstig
function skyTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 2; canvas.height = 256;
  const g = canvas.getContext('2d'), gradient = g.createLinearGradient(0, 0, 0, 256);
  gradient.addColorStop(0, '#7fa9d3');
  gradient.addColorStop(0.55, '#b9d3e8');
  gradient.addColorStop(1, '#e4edf3');
  g.fillStyle = gradient;
  g.fillRect(0, 0, 2, 256);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// Farbverlauf: schreibt in ein vorhandenes Color-Objekt (je Zelle neue Objekte und Farbtexte zu lesen war der Hauptkostenpunkt)
const parsedStops = new Map();
function rampInto(out, stops, v) {
  let p = parsedStops.get(stops);
  if (!p) { p = stops.map(([a, hex]) => [a, new THREE.Color(hex)]); parsedStops.set(stops, p); }
  if (v <= p[0][0]) return out.copy(p[0][1]);
  for (let i = 1; i < p.length; i++) {
    const [b, cb] = p[i], [a, ca] = p[i - 1];
    if (v <= b) return out.copy(ca).lerp(cb, (v - a) / (b - a));
  }
  return out.copy(p.at(-1)[1]);
}

// Revier waehlen: Adresse (?site=...), sonst zuletzt benutzt, sonst das erste
function chooseSite(sites) {
  let saved = null;
  try { saved = localStorage.getItem('revier'); } catch { /* ohne Speicher weiter */ }
  const wanted = new URLSearchParams(location.search).get('site') || saved;
  return sites.find((s) => s.id === wanted) ?? sites.find((s) => s.id === 'duemmer') ?? sites[0];
}

// Aktueller Wasserstand aus dem Pegel-Dashboard (sites.json "pegel"): letzte Zeile "Zeit,cm" der CSV-Datei.
// Ohne Netz oder bei unplausiblem Wert bleibt es beim gerechneten Stand aus meta.json.
async function fetchPegel({ url, nullNN }) {
  try {
    const r = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    const [time, cm] = (await r.text()).trim().split('\n').at(-1).split(',');
    const level = nullNN + Number(cm) / 100, at = new Date(time);
    return cm && level > nullNN + 0.5 && level < nullNN + 4 && !Number.isNaN(+at) ? { level, at } : null;
  } catch { return null; }
}

// Tiefen auf diesen Wasserstand umrechnen: vermessenes Wasser steht als z = -(depthOffset + Tiefe)
function applyLevel(z, meta, level) {
  const delta = level - meta.level, off = meta.depthOffset;
  for (let i = 0; i < z.length; i++) {
    if (z[i] >= 0 || Math.abs(z[i] + 1) < 0.004) continue;            // Land bzw. nicht vermessen
    const v = -(off + Math.max(0.03, -z[i] - off + delta));
    z[i] = Math.abs(v + 1) < 0.006 ? -1.01 : v;                        // genau -1 heisst "nicht vermessen"
  }
  meta.level = level;
}

async function main() {
  const { sites } = await (await fetch('data/sites.json', { cache: 'no-cache' })).json();
  const site = chooseSite(sites);
  try { localStorage.setItem('revierNamen', JSON.stringify(Object.fromEntries(sites.map((s) => [s.id, s.name])))); } catch { /* egal */ }
  base = `data/${site.id}/`;
  keepOffline(site.id);
  // Dateien schon jetzt anfordern: sie laden dann waehrend die Seite rechnet, nicht erst danach
  for (const f of ['roads.json', 'rivers.json']) fetch(`${base}${f}`, { cache: 'no-cache' }).catch(() => {});
  let wishSat = false;
  try { wishSat = localStorage.getItem('luftbild') === '1'; } catch { /* aus */ }
  if (wishSat) fetch(`${base}ortho.webp`).catch(() => {});
  initRevierwahl($('siteButtons'), sites, site, (s) => {
    try { localStorage.setItem('revier', s.id); } catch { /* egal */ }
    saveView();
    const zeit = +document.body.dataset.zeit;
    location.search = `?site=${s.id}${zeit ? `&t=${zeit}` : ''}`;
  });
  $('sources').innerHTML = [...site.attribution,
    'Gebäude: © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap-Mitwirkende</a> (ODbL).',
    'Wetter: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0).',
    'Geländewirkung: eigene Rechnung mit OpenFOAM. 3D-Darstellung: <a href="vendor/LICENSE" target="_blank" rel="noopener">three.js (MIT)</a>.',
  ].join('<br>');
  document.title = `Revieranalyse 3D – ${site.name}`;
  $('home').href = `./?site=${site.id}`;

  const meta = await (await fetch(`${base}meta.json`)).json();
  preloadCfd(site.id);          // Windrichtungen der Gelaenderechnung schon waehrend der Rechnung laden
  const pegelPromise = site.pegel && meta.depthOffset ? fetchPegel(site.pegel) : null;
  const [z, canopy, source, buildings, shadeFile] = await Promise.all([
    // Gelaende und Kronen liegen als ganze Zahlen vor (scripts/16_ganzzahlen.py); ohne diese Dateien die Fliesskomma-Fassung
    meta.zscale ? bin('terrain.q.bin', Int16Array).then((q) => Float32Array.from(q, (v) => v * meta.zscale)) : bin('terrain.bin', Float32Array),
    meta.cscale ? bin('canopy.q.bin', Uint8Array).then((q) => Float32Array.from(q, (v) => v * meta.cscale)) : bin('canopy.bin', Float32Array),
    bin('source.bin', Uint8Array),
    (await fetch(`${base}buildings.json`)).json(),
    bin('shade.bin', Uint8Array).catch(() => null),      // vorberechnet mit scripts/15_schatten.py
  ]);
  const pegel = await pegelPromise;
  if (pegel) {
    applyLevel(z, meta, pegel.level);
    const stand = `${pegel.level.toFixed(2).replace('.', ',')} m ü. NN`;
    const wann = pegel.at.toLocaleString('de-DE', { timeZone: site.timezone, day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
    meta.sources = meta.sources.map((s) => s.replace(/gerechnet für .*$/, `gerechnet für den Pegel ${stand} (${wann} Uhr)`));
    $('wPegel').hidden = false;
    $('wPegel').innerHTML = `Pegel Dümmer: <b>${stand}</b> (${wann} Uhr). Die Wassertiefen sind darauf umgerechnet.`;
  }
  // Erst die Seite zeichnen lassen (Revierknopf, Ladehinweis), dann die lange Rechnung. Hoechstens kurz warten, falls der Tab im Hintergrund ist.
  await Promise.race([new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))), new Promise((r) => setTimeout(r, 150))]);
  const { width: W, height: H, res } = meta;
  const sizeX = (W - 1) * res, sizeY = (H - 1) * res;

  const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = skyTexture();
  const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 5, 100000);
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.zoomToCursor = true;     // dorthin zoomen, wo der Zeiger ist
  controls.minDistance = 80;
  // Wie bei Google Maps: links bzw. ein Finger verschiebt; Mausrad gedrueckt, rechts oder Umschalt+links dreht und kippt
  controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.ROTATE };
  controls.touches = { ONE: THREE.TOUCH.PAN, TWO: null };      // zwei Finger: siehe gesten.js
  controls.screenSpacePanning = false;                          // ueber die Karte schieben, nicht in die Luft
  initGestures({ dom: renderer.domElement, camera, controls });
  controls.keyPanSpeed = 40;
  controls.listenToKeyEvents(window);
  // Pfeiltasten in Reglern und Auswahllisten sollen nicht zusaetzlich die Karte verschieben
  document.querySelectorAll('.panel').forEach((el) => el.addEventListener('keydown', (e) => e.stopPropagation()));
  addEventListener('contextmenu', (e) => e.preventDefault());
  scene.add(new THREE.HemisphereLight('#f4f8ff', '#6b6455', 1.05));
  const sun = new THREE.DirectionalLight('#fff4e2', 2.5);
  sun.position.set(-1, 1, 0.75); // Licht aus Nordwest, tief genug fuer Relief
  scene.add(sun);

  // Alles, was ueberhoeht wird, haengt an dieser Gruppe
  const world = new THREE.Group();
  scene.add(world);

  // Gelaendenetz; Zeile 0 der Daten ist der Norden
  const geo = new THREE.PlaneGeometry(sizeX, sizeY, W - 1, H - 1);
  const pos = geo.attributes.position;
  const colors = new Float32Array(W * H * 3);
  const elev = new Float32Array(W * H);
  const coarse = new Float32Array(W * H);
  const green = new THREE.Color('#4f7d45');
  for (let i = 0; i < W * H; i++) {
    elev[i] = z[i];
    coarse[i] = source[i] === 2 ? 1 : 0;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('elev', new THREE.BufferAttribute(elev, 1));
  geo.setAttribute('coarse', new THREE.BufferAttribute(coarse, 1));

  const band = 0;   // frueher ein Rand, der in den Dunst uebergeht; abgeschafft, Baeume und Haeuser laufen bis zum Rand
  const uniforms = { uContours: { value: meta.hasDepth ? 1 : 0 }, uDepthOff: { value: meta.depthOffset ?? 0 }, uStep: { value: meta.depthOffset && meta.zmin >= -8 ? 0.25 : 5 }, uQuality: { value: 0 }, uTime: { value: 0 }, uReserve: { value: 0 },
    uSat: { value: null }, uSatMix: { value: 0 }, uWaterFlat: { value: 0 }, uHalf: { value: new THREE.Vector2(sizeX / 2, sizeY / 2) }, uBand: { value: band }, uSky: { value: new THREE.Color('#dfe9f1') } };
  const open = new Float32Array(W * H);
  geo.setAttribute('open', new THREE.BufferAttribute(open, 1));
  if (!meta.hasDepth) { // See ohne Tiefendaten: keine Tiefenlinien, keine Datenguete-Markierung
    for (const id of ['contours', 'quality']) $(id).closest('label').hidden = true;
  }
  if (meta.depthOffset) $('quality').closest('label').hidden = true;     // keine groben Daten zu markieren
  const closed = new Float32Array(W * H);     // Naturschutzgebiet, je Gitterpunkt (siehe revierEbenen)
  geo.setAttribute('closed', new THREE.BufferAttribute(closed, 1));
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = 'attribute float elev; attribute float coarse; attribute float open; attribute float closed; varying float vClosed; varying float vElev; varying float vCoarse; varying float vOpen; varying vec2 vXY; varying vec2 vUvS;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vElev = elev; vCoarse = coarse; vOpen = open; vClosed = closed; vXY = position.xy; vUvS = uv;');
    shader.fragmentShader = 'uniform float uContours; uniform float uReserve; varying float vClosed; uniform float uQuality; uniform float uTime; uniform vec2 uHalf; uniform float uBand; uniform vec3 uSky; uniform sampler2D uSat; uniform float uSatMix; uniform float uWaterFlat; uniform float uDepthOff; uniform float uStep; varying vec2 vUvS; varying float vElev; varying float vCoarse; varying float vOpen; varying vec2 vXY;\n' +
      'float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }\n' +
      'float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);\n' +
      '  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y); }\n' +
      shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        if (vOpen > 0.5) {   // Wiesen und Felder: grosse und kleine Flecken, dazu leichte Streifen wie Pflugspuren
          float blotch = vnoise(vXY * 0.004) * 0.6 + vnoise(vXY * 0.02) * 0.4;
          float field = step(0.62, vnoise(vXY * 0.0016 + 7.0));
          diffuseColor.rgb *= 0.9 + 0.2 * blotch;
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.07, 1.04, 0.86), field * 0.4);
          diffuseColor.rgb *= 1.0 - field * 0.05 * step(0.5, fract(vXY.x * 0.03 + vXY.y * 0.012));
        }
        if (vElev < -0.5 && uContours > 0.5) {
          float f = (vElev + uDepthOff) / uStep;
          float line = 1.0 - smoothstep(0.0, 1.2, abs(fract(f - 0.5) - 0.5) / max(fwidth(f), 1e-5));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.01, 0.04, 0.10), line * 0.55);
        }
        if (uQuality > 0.5 && vCoarse > 0.5) {
          float stripe = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 10.0));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.35, 0.05), 0.25 + 0.35 * stripe);
        }
        if (uSatMix > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(uSat, vUvS).rgb * 1.12, uSatMix * texture2D(uSat, vUvS).a);   // Luftbild ersetzt die Farben
        // Unter einer Windfarbflaeche ist das Wasser einheitlich hell: Luftbild, Tiefenfarben und Bildraender mischen sich sonst in die Farben
        if (uWaterFlat > 0.5 && vElev < -0.5) diffuseColor.rgb = vec3(0.90, 0.93, 0.96);
        if (uReserve > 0.5 && vClosed > 0.5) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.27, 0.07), 0.55);`);
  };
  world.add(new THREE.Mesh(geo, material));
  const terrain = world.children[0];

  // Siedlungsflaechen aus den Gebaeuden: Zellen in der Naehe eines Hauses
  const urban = new Uint8Array(W * H);
  {
    const reach = Math.max(1, Math.round(14 / res));
    for (const { p } of buildings) {
      let sx = 0, sy = 0;
      for (const [x, y] of p) { sx += x; sy += y; }
      const col = Math.round(sx / p.length / res + (W - 1) / 2), row = Math.round((H - 1) / 2 - sy / p.length / res);
      for (let r = row - reach; r <= row + reach; r++) {
        for (let c = col - reach; c <= col + reach; c++) if (r >= 0 && c >= 0 && r < H && c < W) urban[r * W + c] = 1;
      }
    }
  }
  const rnd = (i) => { const s = Math.sin(i * 12.9898) * 43758.5453; return s - Math.floor(s); };
  // Schatten von Huegeln, Wald und Haengen: je Zelle ein Strahl zur Sonne (Nordwest, 26 Grad hoch), einmal beim Laden
  const shade = new Float32Array(W * H).fill(1);
  if (shadeFile && shadeFile.length === W * H) {
    for (let i = 0; i < W * H; i++) shade[i] = shadeFile[i] / 255;
  } else {
    const surfaceAt = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) surfaceAt[i] = Math.max(0, z[i]) + canopy[i];
    const dx = -Math.SQRT1_2, dy = Math.SQRT1_2, tilt = Math.tan(26 * Math.PI / 180);
    const stepM = Math.max(res, 10), steps = Math.min(40, Math.round(450 / stepM));
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const i = r * W + c, h0 = surfaceAt[i];
        if (z[i] < 0) continue;            // auf dem Wasser nicht noetig, dort wird nichts beschattet
        let worst = 0;
        for (let s = 1; s <= steps; s++) {
          const d = s * stepM;
          const cc = Math.round(c + dx * d / res), rr = Math.round(r - dy * d / res);
          if (cc < 0 || rr < 0 || cc >= W || rr >= H) break;
          const over = surfaceAt[rr * W + cc] - (h0 + d * tilt);
          if (over > worst) worst = over;
        }
        shade[i] = 1 - 0.42 * Math.min(1, worst / 5);
      }
    }
  }
  const SHORE = new THREE.Color('#b9b57f'), TOWN = new THREE.Color('#c8c1b4');
  const FOREST = [new THREE.Color('#7f9b55'), new THREE.Color('#4a7a3f'), new THREE.Color('#2f5a37')];
  // Mit Luftbild: Kronenhoehe geglaettet und in Siedlungen weggelassen (dort stehen die Haeuser als eigene Koerper),
  // damit das Foto auf dem Wald plastisch liegt, ohne in Zacken gezogen zu werden
  const soft = new Float32Array(W * H);
  {
    const flat = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) flat[i] = urban[i] ? 0 : Math.min(canopy[i], 16);
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        let sum = 0, n = 0;
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr, cc = c + dc;
          if (rr >= 0 && cc >= 0 && rr < H && cc < W) { sum += flat[rr * W + cc]; n++; }
        }
        soft[r * W + c] = sum / n;
      }
    }
  }
  // Jede Oberflaeche (ohne Kronen, mit Kronen, mit geglaetteten Kronen) wird nur einmal berechnet; danach genuegt Kopieren
  const surfaceCache = new Map();
  function applySurface(withCanopy, smooth = false) {
    const key = withCanopy ? (smooth ? 'weich' : 'kronen') : 'flach';
    const hit = surfaceCache.get(key);
    if (hit) {
      pos.array.set(hit.pos); colors.set(hit.col); open.set(hit.open); geo.attributes.normal.array.set(hit.normal);
      for (const a of ['position', 'color', 'open', 'normal']) geo.attributes[a].needsUpdate = true;
      placeTrees();
      treeMesh.visible = withCanopy;
      return;
    }
    const c = new THREE.Color(), forest = new THREE.Color(), lakeColor = new THREE.Color(LAKE_COLOR);
    const landStops = meta.zmax > 600 ? LAND_ALP : meta.waterKind === 'lake' ? LAND_LAKE : LAND;
    for (let i = 0; i < W * H; i++) {
      const h = z[i], veg = withCanopy ? (smooth ? soft[i] : canopy[i]) : 0;
      pos.setZ(i, h + veg);
      if (h < 0) { if (meta.depthOffset && Math.abs(h + 1) > 0.004) rampInto(c, lakeScale(meta), -h - meta.depthOffset); else if (meta.hasDepth && !meta.depthOffset) rampInto(c, DEPTH, -h); else c.copy(lakeColor); } else rampInto(c, landStops, h);
      let isOpen = 0;
      if (h >= 0) {
        if (veg > 1.5) {   // Wald und Gebuesch: nach Hoehe von hell nach dunkel, je Zelle etwas anders
          const f = Math.min(1, (veg - 1.5) / 18) * 2;
          if (f < 1) forest.copy(FOREST[0]).lerp(FOREST[1], f); else forest.copy(FOREST[1]).lerp(FOREST[2], f - 1);
          forest.multiplyScalar(0.88 + 0.24 * rnd(i));
          c.lerp(forest, 0.92);
        } else {
          if (urban[i]) c.lerp(TOWN, 0.55);
          else {
            isOpen = 1;
            if (meta.waterKind === 'lake' && h < 0.7) { c.lerp(SHORE, 0.65 * (1 - h / 0.7)); isOpen = 0; }   // Schilf- und Sandsaum am Ufer
          }
        }
      }
      open[i] = isOpen;
      if (h >= 0) c.multiplyScalar(shade[i]);
      c.toArray(colors, i * 3);
    }
    geo.attributes.open.needsUpdate = true;
    placeTrees();
    treeMesh.visible = withCanopy;
    pos.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    surfaceCache.set(key, { pos: pos.array.slice(), col: colors.slice(), open: open.slice(), normal: geo.attributes.normal.array.slice() });
  }
  // Baeume: kleine Kegel auf den bewachsenen Zellen, ueber die geschlossene Kronenflaeche hinaus
  const treeSpots = [];
  {
    let stride = Math.max(1, Math.round(34 / res));
    const count = () => { let n = 0; for (let r = 0; r < H; r += stride) for (let c = 0; c < W; c += stride) if (canopy[r * W + c] > 3 && z[r * W + c] >= 0) n++; return n; };
    while (count() > 16000) stride++;
    for (let r = 0; r < H; r += stride) {
      for (let c = 0; c < W; c += stride) {
        const i = r * W + c, veg = canopy[i];
        if (veg <= 3 || z[i] < 0) continue;
        if (Math.abs((c - (W - 1) / 2) * res) > sizeX / 2 - band * 0.9 || Math.abs(((H - 1) / 2 - r) * res) > sizeY / 2 - band * 0.9) continue;
        const jx = (rnd(i * 3.1) - 0.5) * stride * res, jy = (rnd(i * 5.7) - 0.5) * stride * res;
        treeSpots.push({ x: (c - (W - 1) / 2) * res + jx, y: ((H - 1) / 2 - r) * res + jy, base: z[i] + veg, veg, k: rnd(i * 7.3), i });
      }
    }
  }
  const cone = new THREE.ConeGeometry(1, 1, 6);
  cone.rotateX(Math.PI / 2);
  cone.translate(0, 0, 0.5);
  const treeMesh = new THREE.InstancedMesh(cone, new THREE.MeshLambertMaterial({ flatShading: true }), Math.max(1, treeSpots.length));
  // Baeume stehen auf der Oberflaeche, die gerade gezeigt wird (mit oder ohne geglaettete Kronen)
  function placeTrees() {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), t = new THREE.Vector3();
    const col = new THREE.Color();
    treeSpots.forEach((tr, n) => {
      const height = Math.min(20, 4 + tr.veg * 0.45), width = Math.max(4, height * (0.4 + 0.2 * tr.k));
      t.set(tr.x, tr.y, pos.getZ(tr.i) - height * 0.55);
      s.set(width, width, height);
      m.compose(t, q, s);
      treeMesh.setMatrixAt(n, m);
      col.set(tr.k < 0.35 ? '#2d5233' : tr.k < 0.75 ? '#3f6e3b' : '#5c8346').multiplyScalar(0.85 + 0.3 * rnd(n));
      treeMesh.setColorAt(n, col);
    });
    treeMesh.count = treeSpots.length;
    treeMesh.instanceMatrix.needsUpdate = true;
    if (treeMesh.instanceColor) treeMesh.instanceColor.needsUpdate = true;
  }
  world.add(treeMesh);
  applySurface(true);

  // Gebaeude als Prismen in einem gemeinsamen Netz: helle Waende, Daecher in Ziegel- und Grautoenen
  const verts = [], vcols = [];
  const ROOF = ['#a8503c', '#8e4a3b', '#6f6c6e', '#7d6c60', '#b36a4a', '#5f5a5c'].map((c) => new THREE.Color(c));
  const WALL = ['#ece6dc', '#e3dccf', '#f0ebe3'].map((c) => new THREE.Color(c));
  let nb = 0;
  for (const { p, base, h } of buildings) {
    if (Math.abs(p[0][0]) > sizeX / 2 - band * 0.9 || Math.abs(p[0][1]) > sizeY / 2 - band * 0.9) continue;
    const ring = p.map(([x, y]) => new THREE.Vector2(x, y));
    if (THREE.ShapeUtils.isClockWise(ring)) ring.reverse();
    const top = base + h;
    const roof = ROOF[Math.floor(rnd(++nb) * ROOF.length)], wall = WALL[Math.floor(rnd(nb * 2.3) * WALL.length)];
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(ring, [])) {
      for (const k of [a, b, c]) { verts.push(ring[k].x, ring[k].y, top); vcols.push(roof.r, roof.g, roof.b); }
    }
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      verts.push(a.x, a.y, base, b.x, b.y, base, b.x, b.y, top, a.x, a.y, base, b.x, b.y, top, a.x, a.y, top);
      for (let k = 0; k < 6; k++) vcols.push(wall.r, wall.g, wall.b);
    });
  }
  const bGeo = new THREE.BufferGeometry();
  bGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  bGeo.setAttribute('color', new THREE.Float32BufferAttribute(vcols, 3));
  bGeo.computeVertexNormals();
  const houses = new THREE.Mesh(bGeo, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, flatShading: true }));
  world.add(houses);

  const water = new THREE.Mesh(new THREE.PlaneGeometry(sizeX, sizeY),
    new THREE.MeshBasicMaterial({ color: '#4aa3d8', transparent: true, opacity: 0.28, depthWrite: false }));
  water.visible = false;
  world.add(water);

  const setExag = (v) => { world.scale.z = v; $('exVal').textContent = `${v}×`; };
  $('exag').oninput = (e) => { $('exag').dataset.touched = '1'; setExag(+e.target.value); };
  if (site.exaggeration) $('exag').value = site.exaggeration;     // Bergreviere brauchen weniger
  setExag(+$('exag').value);
  $('contours').onchange = (e) => { uniforms.uContours.value = +e.target.checked; };
  $('quality').onchange = (e) => { uniforms.uQuality.value = +e.target.checked; };
  $('water').onchange = (e) => { water.visible = e.target.checked; };
  $('buildings').onchange = (e) => { houses.visible = e.target.checked; };
  // Mit Luftbild bleiben Wald, Baeume und Haeuser dreidimensional; nur die Strassen aus OpenStreetMap entfallen,
  // denn im Foto sind sie ohnehin zu sehen
  let rivers = null;
  const refresh = () => {
    const sat = uniforms.uSatMix.value > 0;
    if (rivers) rivers.visible = !sat;      // im Foto sind auch die Fluesse zu sehen
    applySurface($('canopy').checked, sat);
    houses.visible = $('buildings').checked;
    const roads = $('roads');
    if (!roads.closest('label').hidden && roads.checked === sat) { roads.checked = !sat; roads.dispatchEvent(new Event('change')); }
  };
  $('canopy').onchange = refresh;
  // Die anderen Oberflaechen (ohne Baeume, mit Luftbild) im Hintergrund vorrechnen, damit das erste Umschalten sofort geht
  const warm = () => {
    const todo = [() => applySurface(false)];
    if (uniforms.uSat.value) todo.push(() => applySurface(true, true));
    const step = () => {
      const job = todo.shift();
      if (!job) { refresh(); return; }
      job();
      setTimeout(step, 400);
    };
    step();
  };
  setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(warm, { timeout: 4000 }) : warm()), 6000);
  // Luftbild (scripts/14_luftbild.py): nur wo vorhanden
  {
    const box = $('sat'), label = box.closest('label');
    label.hidden = true;
    // WebP (scripts/14_luftbild.py), aeltere Staende haben noch JPEG
    const loadSat = (file = 'ortho.webp') => new THREE.TextureLoader().load(`${base}${file}`, (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      uniforms.uSat.value = tex;
      label.hidden = false;
      const apply = () => { uniforms.uSatMix.value = +box.checked; refresh(); };
      try { box.checked = localStorage.getItem('luftbild') === '1'; } catch { /* ohne Speicher aus */ }
      box.onchange = () => { try { localStorage.setItem('luftbild', box.checked ? '1' : '0'); } catch { /* egal */ } apply(); };
      apply();
    }, undefined, () => { if (file === 'ortho.webp') loadSat('ortho.jpg'); });
    if (wishSat) loadSat(); else setTimeout(loadSat, 4000);   // ohne Wunsch erst nach dem Start im Hintergrund, spart Daten und Zeit
  }

  // Dreh- und Schiebepunkt auf das Gelaende legen, auf das man gerade schaut. Sonst richtet sich das Tempo
  // beim Verschieben nach einem Punkt in der Kartenmitte, und herangezoomt kommt man kaum vom Fleck.
  const groundAt = (x, y) => {
    const col = Math.round(x / res + (W - 1) / 2), row = Math.round((H - 1) / 2 - y / res);
    return col < 0 || row < 0 || col >= W || row >= H ? 0 : Math.max(0, z[row * W + col]) * world.scale.z;
  };
  const gaze = new THREE.Vector3(), probe = new THREE.Vector3();
  function anchor() {
    if (!controls.enableRotate) return;               // beim Versetzen der Bahn haengt die Bahn am Drehpunkt
    camera.getWorldDirection(gaze);
    if (gaze.z > -0.02) return;                       // flach zum Horizont: so lassen
    const far = Math.min((camera.position.z + 50) / -gaze.z, 80000);
    for (let r = 20; r <= far; r += Math.max(15, r * 0.01)) {   // Strahl entlang der Blickrichtung abschreiten
      probe.copy(camera.position).addScaledVector(gaze, r);
      if (probe.z <= groundAt(probe.x, probe.y)) {
        if (r >= controls.minDistance) controls.target.copy(probe);   // liegt auf der Blickachse: Bild bleibt gleich
        return;
      }
    }
  }
  controls.addEventListener('start', anchor);
  controls.addEventListener('end', anchor);

  const CHECKS = ['wLines', 'wColors', 'wTurb', 'rShow', 'rZones', 'areas', 'contours', 'water', 'buildings', 'canopy', 'quality'];
  function saveView() {
    try {
      const k = Math.max(sizeX, sizeY), o = camera.position.clone().sub(controls.target);
      const checks = {};
      for (const id of CHECKS) if ($(id)) checks[id] = $(id).checked;
      sessionStorage.setItem('ansicht3d', JSON.stringify({
        at: Date.now(), tab, checks, cam: [o.x / k, o.y / k, o.z / k],
        exag: $('exag').dataset.touched ? +$('exag').value : null,
      }));
    } catch { /* ohne Speicher bleibt alles beim Alten */ }
  }
  const view = (top) => {
    controls.target.set(0, 0, 0);
    const d = Math.max(sizeX / Math.max(camera.aspect, 0.95), sizeY) * 1.45; // im Hochformat Raender anschneiden
    if (top) camera.position.set(0, -1, d);
    else camera.position.set(0, -d * 0.8, d * 0.6);
    controls.update();
  };
  $('top').onclick = () => view(true);
  $('persp').onclick = () => view(false);
  view(false);

  $('legend').hidden = !meta.hasDepth;
  $('legend').innerHTML = '<b>Tiefe (m)</b>' + (meta.depthOffset ? lakeScale(meta) : DEPTH.filter(([d]) => d <= Math.max(5, -meta.zmin) * 1.4))
    .map(([d, c]) => `<span><span class="sw" style="background:${c}"></span>${String(d).replace('.', ',')}</span>`).join('')
    + (meta.level ? `<span><small>bei ${meta.level.toFixed(2).replace('.', ',')} m NHN</small></span>` : '');

  let wind = null, current = null, layer = 'wind';
  // Karte zeigt entweder Wind oder Stroemung; in "Bahn" und "Karte" bleibt, was zuletzt zu sehen war
  function showLayer(name) {
    layer = name;
    const sea = name === 'current';
    wind?.setVisible(!sea);
    current?.setVisible(sea);
  }

  // ---- vier Themen: immer nur eines offen
  const dock = $('dock'), phone = matchMedia('(max-width: 700px)');
  let tab = 'wind', courseOffered = false;
  const setSheet = (state) => { dock.classList.remove('s-peek', 's-half', 's-full'); dock.classList.add(`s-${state}`); };
  const sheet = () => ['peek', 'half', 'full'].find((s) => dock.classList.contains(`s-${s}`));
  function showTab(name) {
    if (name === tab) { if (phone.matches) setSheet(sheet() === 'peek' ? 'half' : 'peek'); return; }
    tab = name;
    dock.dataset.view = name;
    for (const b of $('tabs').children) b.setAttribute('aria-pressed', String(b.dataset.tab === name));
    for (const p of document.querySelectorAll('[data-pane]')) p.hidden = p.dataset.pane !== name;
    $('body').scrollTop = 0;
    if (sheet() === 'peek' && name === 'map') setSheet('half');
    if (name === 'wind' || name === 'current') showLayer(name);
    if (name !== 'course') course?.stopMoving();
    else if (!courseOffered && course) { courseOffered = true; if (!$('rShow').checked) $('rShow').click(); }
  }
  for (const b of $('tabs').children) b.onclick = () => showTab(b.dataset.tab);

  // Blatt am Handy: am Griff hoch- und runterziehen oder antippen
  let gripY = null;
  $('grip').addEventListener('pointerdown', (e) => { gripY = e.clientY; $('grip').setPointerCapture(e.pointerId); });
  $('grip').addEventListener('pointerup', (e) => {
    if (gripY === null) return;
    const dy = e.clientY - gripY, order = ['peek', 'half', 'full'], i = order.indexOf(sheet());
    gripY = null;
    if (Math.abs(dy) < 25) setSheet(i === 1 ? 'peek' : 'half');
    else setSheet(order[Math.max(0, Math.min(2, i + (dy < 0 ? 1 : -1) * (Math.abs(dy) > 250 ? 2 : 1)))]);
  });

  // Blickmitte in den sichtbaren Teil der Karte ruecken (neben der Leiste bzw. ueber dem Blatt)
  function fitView() {
    camera.aspect = innerWidth / innerHeight;
    const box = dock.getBoundingClientRect();
    const left = phone.matches ? 0 : box.right;
    const bottom = phone.matches ? Math.min(innerHeight - box.top, innerHeight * 0.55) : 0;
    camera.setViewOffset(innerWidth, innerHeight, -left / 2, bottom / 2, innerWidth, innerHeight);
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(fitView).observe(dock);
  fitView();
  initAreas({ scene, meta, site });
  initRivers({ world, site }).then((mesh) => { rivers = mesh ?? null; refresh(); }).catch((e) => console.error(e));
  initRoads({ world, site, meta, checkbox: $('roads') }).catch((e) => console.error(e));
  initStation({ scene, world, meta, z, site }).catch((e) => console.error(e));
  initLayers();
  let course = null;
  const windReady = initWind({ world, meta, z, canopy, site, setWaterFlat: (on) => { uniforms.uWaterFlat.value = +on; } }).then((w) => { wind = w; wind.setVisible(layer === 'wind'); }).catch((e) => console.error(e));
  const currentReady = initCurrent({ world, meta, z, site }).then((c) => { current = c; $('tabCurrent').hidden = !c; }).catch((e) => console.error(e));
  const courseReady = initCourse({ scene, camera, dom: renderer.domElement, controls, meta, z, site, getWind: () => wind, getCurrent: () => current })
    .then(async (c) => {
      course = c;
      await Promise.all([windReady, currentReady]);
      // Zeitregler oder Modellwechsel: Stroemung auf denselben Zeitpunkt, Bahn neu auslegen
      wind?.onUpdate(() => { current?.setTime(wind.time()); course.update(); });
      current?.setTime(wind?.time() ?? null);
      current?.onUpdate(() => course.update());
      course.update();                             // falls die Bahn schon vor den Wetterdaten angehakt wurde
      if (tab === 'course' && !courseOffered) { courseOffered = true; if (!$('rShow').checked) $('rShow').click(); }
    }).catch((e) => console.error(e));

  onResume(() => { wind?.reload(); current?.reload(); });   // nach laengerer Pause am Handy

  // Revierwechsel innerhalb der 3D-Karte: Ebenen, Reiter, Kippwinkel, Abstand und (falls verstellt) Ueberhoehung bleiben.
  // Beim Oeffnen vom Wetter oder beim Neuladen gilt das nicht: dort sind Windlinien und Windfarben an.
  Promise.all([windReady, currentReady, courseReady]).then(() => {
    let snap = null;
    try { snap = JSON.parse(sessionStorage.getItem('ansicht3d')); sessionStorage.removeItem('ansicht3d'); } catch { /* ohne */ }
    if (!snap || Date.now() - snap.at > 60000) return;
    if (snap.tab && (snap.tab !== 'current' || !$('tabCurrent').hidden)) showTab(snap.tab);
    for (const [id, on] of Object.entries(snap.checks)) {
      const box = $(id);
      if (box && !box.closest('label')?.hidden && box.checked !== on) box.click();
    }
    if (snap.exag) { $('exag').value = snap.exag; setExag(+snap.exag); }
    if (snap.cam) {
      const k = Math.max(sizeX, sizeY);
      controls.target.set(0, 0, 0);
      camera.position.set(snap.cam[0] * k, snap.cam[1] * k, snap.cam[2] * k);
      controls.update();
    }
  });

  // Klick (ohne Ziehen) liest Tiefe bzw. Hoehe ab
  const ray = new THREE.Raycaster();
  const marker = new THREE.Mesh(new THREE.SphereGeometry(35), new THREE.MeshBasicMaterial({ color: '#e74c3c' }));
  marker.visible = false;
  scene.add(marker);
  let down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = e.isPrimary ? [e.clientX, e.clientY] : null; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || e.button !== 0 || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
    ray.setFromCamera(new THREE.Vector2(e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2), camera);
    scene.updateMatrixWorld();
    let hit = ray.intersectObject(terrain)[0];
    if (!hit && layer === 'current' && current) { // Radarflaeche oestlich des Modells
      const point = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3());
      if (point && point.x > sizeX / 2 && point.x < current.eastEnd && Math.abs(point.y) < sizeY / 2) current.pick(point);
      return;
    }
    if (!hit) return;
    marker.position.copy(hit.point);
    marker.visible = true;
    // In "Bahn" zaehlt der angetippte Punkt fuer die Segelhinweise
    const tip = tab === 'course' ? course?.describe(hit.point) : null;
    if (tip) { $('info').classList.add('filled'); $('info').innerHTML = `${tip}<br><small>antippen zum Schließen</small>`; return; }
    if (layer === 'wind') wind?.pick(hit.point); else current?.pick(hit.point);
    const col = Math.round((hit.point.x + sizeX / 2) / res), row = Math.round((sizeY / 2 - hit.point.y) / res);
    const i = row * W + col, u = col / (W - 1), v = row / (H - 1);
    const mix = (k) => {
      const { nw, ne, sw, se } = meta.corners;
      return (nw[k] * (1 - u) + ne[k] * u) * (1 - v) + (sw[k] * (1 - u) + se[k] * u) * v;
    };
    const measured = meta.hasDepth && !(meta.depthOffset && Math.abs(z[i] + 1) < 0.004);
    const what = z[i] < 0 ? (measured ? `Wassertiefe <b>${(-z[i] - (meta.depthOffset ?? 0)).toFixed(1).replace('.', ',')} m</b>` : `<b>Wasserfläche</b> (Tiefe nicht ${meta.depthOffset ? 'vermessen' : 'modelliert'})`)
      : `Höhe <b>${z[i].toFixed(1)} m</b>${meta.waterKind === 'lake' ? ' über dem Seespiegel' : ''}`;
    const veg = canopy[i] > 1.5 ? `<br>Bewuchs ca. ${canopy[i].toFixed(0)} m hoch` : '';
    // Wind an der angetippten Stelle, genau wie in der gewaehlten Ansicht
    const air = layer === 'wind' && z[i] < 0 && wind?.ready() ? wind.at(hit.point.x, hit.point.y) : null;
    const blow = air ? `Wind <b>${air.speed.toFixed(1).replace('.', ',')} kn</b> aus ${Math.round((air.dir + 360) % 360)}°<br>` : '';
    $('info').classList.add('filled');
    $('info').innerHTML = `${blow}${what}${veg}<br>${mix(1).toFixed(5)}° N, ${mix(0).toFixed(5)}° O<br><small>Quelle: ${meta.sources[source[i]]}</small>`;
  });

  $('info').onclick = () => { $('info').classList.remove('filled'); marker.visible = false; }; // antippen schliesst
  addEventListener('resize', () => {
    fitView();
    renderer.setSize(innerWidth, innerHeight);
  });
  // Tonnenkreis und Naturschutzgebiet (nur Duemmer, aus dem Pegel-Projekt uebernommen)
  let marks = null;
  if (site.id === 'duemmer') {
    Promise.all([fetch(`${base}revier.json`).then((r) => r.json()), bin('sperr.bin', Uint8Array)]).then(([revier, sperr]) => {
      marks = buoyMarks(revier);
      scene.add(marks.group);
      closed.set(sperr);
      geo.attributes.closed.needsUpdate = true;
      // zweite Toenung knapp ueber dem Wasser, damit das Gebiet auch unter den Windfarben zu sehen bleibt
      const pic = document.createElement('canvas');
      pic.width = W; pic.height = H;
      const image = pic.getContext('2d').createImageData(W, H);
      sperr.forEach((s, i) => { if (s && z[i] < 0) image.data.set([46, 82, 24, 120], i * 4); });
      pic.getContext('2d').putImageData(image, 0, 0);
      const lid = new THREE.Mesh(new THREE.PlaneGeometry(sizeX, sizeY),
        new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(pic), transparent: true, depthWrite: false }));
      lid.material.map.colorSpace = THREE.SRGBColorSpace;
      lid.position.z = 5;
      lid.renderOrder = 2;
      lid.userData.layer = 'reserve';
      marks.group.add(lid);
      $('sources').innerHTML += `<br>${revier.quelle}. Maßgeblich sind die Tonnen auf dem Wasser.`;
      const show = () => {
        marks.group.children.forEach((o) => { o.visible = $(o.userData.layer).checked; });
        uniforms.uReserve.value = +$('reserve').checked;
      };
      for (const id of ['buoys', 'reserve']) {
        $(id).closest('label').hidden = false;
        try { $(id).checked = localStorage.getItem(`ebene-${id}`) !== '0'; } catch { /* ohne Speicher an */ }
        $(id).onchange = () => { try { localStorage.setItem(`ebene-${id}`, $(id).checked ? '1' : '0'); } catch { /* egal */ } show(); };
      }
      show();
    }).catch((err) => console.error(err));
  }
  renderer.setAnimationLoop(() => {
    uniforms.uTime.value = performance.now() / 1000;
    controls.update();
    camera.position.z = Math.max(camera.position.z, groundAt(camera.position.x, camera.position.y) + 40); // nicht in Berge hinein
    $('needle').setAttribute('transform', `rotate(${controls.getAzimuthalAngle() * 180 / Math.PI})`);
    marks?.scale(camera, innerHeight);
    renderer.render(scene, camera);
  });
  window.revier = { meta, camera, controls }; // zum Pruefen in der Konsole
  requestAnimationFrame(() => $('lade')?.remove());
}

main().catch((err) => {
  $('lade')?.remove();
  $('wHead').textContent = 'Fehler beim Laden';
  $('info').textContent = err.message;
  console.error(err);
});
