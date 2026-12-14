// Wettermodelle ueber Open-Meteo: Stromlinien ueber Land und Wasser, Zeitregler, Modellvergleich
import * as THREE from 'three';
import { WIND, blend } from './windfarben.js';
import { weather } from './wetter.js';
import { modelBoxes } from './modellinfo.js';

// Modelle, Zeitzone und Zeitformate stammen aus der Konfiguration des Reviers (siehe configure)
let MODELS = [], ZONE = 'UTC', fmtTime, fmtDay, fmtHour;
function configure(site) {
  MODELS = site.models;
  ZONE = site.timezone;
  fmtTime = new Intl.DateTimeFormat('de-DE', { timeZone: ZONE, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  fmtDay = new Intl.DateTimeFormat('de-DE', { timeZone: ZONE, weekday: 'short' });
  fmtHour = new Intl.DateTimeFormat('de-DE', { timeZone: ZONE, hour: 'numeric', hourCycle: 'h23' });
}
const COMPASS = ['N', 'NNO', 'NO', 'ONO', 'O', 'OSO', 'SO', 'SSO', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const $ = (id) => document.getElementById(id);
const dirText = (d) => `${COMPASS[Math.round(d / 22.5) % 16]} ${Math.round(d) % 360}°`;
const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

// Mittel ueber mehrere Punkte; die Richtung wird als Vektor gemittelt
function average(values) {
  const ok = values.filter(Boolean);
  if (!ok.length) return null;
  let x = 0, y = 0, speed = 0, gust = 0, nGust = 0;
  for (const v of ok) {
    speed += v.speed;
    x += v.speed * Math.sin(v.dir * Math.PI / 180);
    y += v.speed * Math.cos(v.dir * Math.PI / 180);
    if (v.gust != null) { gust += v.gust; nGust++; }
  }
  return { speed: speed / ok.length, dir: (Math.atan2(x, y) * 180 / Math.PI + 360) % 360, gust: nGust ? gust / nGust : null };
}

// Messpunkte: gleichmaessiges Gitter ueber den ganzen Ausschnitt
function gridPoints({ meta, z }) {
  const { width: W, height: H, res, corners: { nw, ne, sw, se } } = meta;
  const out = [], nx = 8, ny = 6; // Abstand etwa wie das feinste Modellraster
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const u = (i + 0.5) / nx, v = (j + 0.5) / ny;
      const sea = z[Math.round(v * (H - 1)) * W + Math.round(u * (W - 1))] < -0.5;
      const mix = (k) => (nw[k] * (1 - u) + ne[k] * u) * (1 - v) + (sw[k] * (1 - u) + se[k] * u) * v;
      out.push({ x: (u - 0.5) * (W - 1) * res, y: (0.5 - v) * (H - 1) * res, lon: mix(0), lat: mix(1), sea });
    }
  }
  return out;
}

async function request(points, cell, force) {
  const query = new URLSearchParams({
    latitude: points.map((p) => p.lat.toFixed(4)).join(','),
    longitude: points.map((p) => p.lon.toFixed(4)).join(','),
    hourly: 'wind_speed_10m,wind_direction_10m,wind_gusts_10m',
    models: MODELS.map((m) => m.id).join(','),
    wind_speed_unit: 'kn', timeformat: 'unixtime', forecast_days: '7', cell_selection: cell,
  });
  const result = await weather(`https://api.open-meteo.com/v1/forecast?${query}`, force);
  return { ...result, list: Array.isArray(result.json) ? result.json : [result.json] };
}

async function load(points, force) {
  let at = Date.now(), problem = '';
  const list = new Array(points.length);
  await Promise.all(['sea', 'land'].map(async (cell) => {
    const index = points.map((p, i) => i).filter((i) => points[i].sea === (cell === 'sea'));
    if (!index.length) return;
    const answer = await request(index.map((i) => points[i]), cell, force);
    at = Math.min(at, answer.at);
    problem ||= answer.problem;
    index.forEach((i, k) => { list[i] = answer.list[k]; });
  }));
  const times = list[0].hourly.time;
  // data[modell][punkt][stunde]
  const data = MODELS.map((m) => list.map(({ hourly }) => times.map((_, t) => {
    const speed = hourly[`wind_speed_10m_${m.id}`]?.[t], dir = hourly[`wind_direction_10m_${m.id}`]?.[t];
    return speed == null || dir == null ? null : { speed, dir, gust: hourly[`wind_gusts_10m_${m.id}`]?.[t] ?? null };
  })));
  // Stunden hinter dem Ende aller Modelle abschneiden, damit der Zeitregler nicht ins Leere laeuft
  const end = times.findLastIndex((_, t) => data.some((m) => m[0][t])) + 1;
  return { times: times.slice(0, end), data: data.map((m) => m.map((p) => p.slice(0, end))), at, problem };
}

// Farbe nach Geschwindigkeit in Knoten (feste Skala, damit Zeitpunkte vergleichbar bleiben)
function speedColor(v) {
  const [r, g, b] = blend(WIND, v);
  return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
}

// Linienfarbe nach Dreher: gleiche Stufen und Farben wie die Farbkarte, ohne Dreher weiss
function turnColor(turn) {
  const m = MAPS.turn, level = m.limits.filter((limit) => Math.abs(turn) >= limit).length;
  return new THREE.Color(level ? (turn < 0 ? m.neg : m.pos)[level - 1] : '#ffffff');
}

// Wasser oder Land an einem Ort des 3D-Gitters
function waterTest({ meta, z }) {
  const { width: W, height: H, res } = meta;
  return (x, y) => {
    const col = Math.max(0, Math.min(W - 1, Math.round(x / res + (W - 1) / 2)));
    const row = Math.max(0, Math.min(H - 1, Math.round((H - 1) / 2 - y / res)));
    return z[row * W + col] < -0.5;
  };
}

// Raeumliches Windfeld des Modells, glatt zwischen den Abfragepunkten. Ueber Wasser zaehlen nur
// die Wasserpunkte, ueber Land nur die Landpunkte, damit sich beides nicht vermischt.
function modelField(isWater, points, values) {
  const known = points.map((p, i) => {
    const v = values[i];
    if (!v) return null;
    const a = v.dir * Math.PI / 180; // Richtung "aus" -> Vektor "nach"
    return { x: p.x, y: p.y, sea: p.sea, u: -v.speed * Math.sin(a), v: -v.speed * Math.cos(a), speed: v.speed };
  }).filter(Boolean);
  const groups = { true: known.filter((k) => k.sea), false: known.filter((k) => !k.sea) };
  return (x, y) => {
    const own = groups[isWater(x, y)];
    let sum = 0, u = 0, v = 0, speed = 0;
    for (const k of own.length ? own : known) {
      const w = Math.exp(-((x - k.x) ** 2 + (y - k.y) ** 2) / (2 * 900 ** 2)) + 1e-12;
      sum += w; u += w * k.u; v += w * k.v; speed += w * k.speed;
    }
    if (!sum || Math.hypot(u, v) < 1e-9) return null;
    return { speed: speed / sum, dir: (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360 };
  };
}

// Stromlinien: Modellfeld bzw. einheitlicher Testwind, optional veraendert durch das Gelaende
function makeStreamlines(ctx, points) {
  const { meta, z, canopy } = ctx;
  const isWater = waterTest(ctx);
  const { width: W, height: H, res } = meta;
  const halfX = (W - 1) * res / 2, halfY = (H - 1) * res / 2;
  const inside = (x, y) => Math.abs(x) <= halfX && Math.abs(y) <= halfY;
  // Hoehe der Oberflaeche samt Bewuchs; ueber Wasser der Wasserspiegel. Hoechster Nachbar, damit nichts eintaucht
  const surface = (x, y) => {
    const col = Math.round((x + halfX) / res), row = Math.round((halfY - y) / res);
    let top = 0;
    for (let r = Math.max(0, row - 2); r <= Math.min(H - 1, row + 2); r++) {
      for (let c = Math.max(0, col - 2); c <= Math.min(W - 1, col + 2); c++) top = Math.max(top, z[r * W + c] + canopy[r * W + c]);
    }
    return top;
  };

  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 }, uBase: { value: 0.22 }, uGlint: { value: 0 } },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute vec3 tint; attribute float along; attribute float across; attribute float phase;
      varying vec3 vTint; varying float vAlong; varying float vAcross; varying float vPhase;
      void main() {
        vTint = tint; vAlong = along; vAcross = across; vPhase = phase;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: `
      #include <logdepthbuf_pars_fragment>
      uniform float uTime; uniform float uBase; uniform float uGlint;
      varying vec3 vTint; varying float vAlong; varying float vAcross; varying float vPhase;
      void main() {
        #include <logdepthbuf_fragment>
        // vAlong ist die Laufzeit in "Windsekunden": schnellerer Wind laeuft sichtbar schneller
        float head = fract(vAlong / 160.0 - uTime * 0.6 + vPhase);
        float alpha = uBase + (1.0 - uBase) * head * head;
        float edge = smoothstep(0.45, 0.6, abs(vAcross));
        // farbige Linien sind fast deckend: die Bewegung zeigt dann ein heller Lauflichtkopf
        vec3 core = mix(vTint, vec3(1.0), uGlint * head * head * head * head);
        gl_FragColor = vec4(mix(core, vec3(0.01, 0.03, 0.06), edge), mix(alpha, 0.5, edge));
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
  mesh.frustumCulled = false;
  mesh.onBeforeRender = () => { material.uniforms.uTime.value = performance.now() / 1000; };

  // plain: weisse Linien, wenn die Farbe schon als Flaeche darunter liegt
  function update(values, effect = null, byTurn = false, boost = 1, plain = false) {
    material.uniforms.uBase.value = byTurn && effect ? 0.75 : plain ? 0.22 : 0.6; // Farben muessen durchgehend lesbar sein
    material.uniforms.uGlint.value = plain || (byTurn && effect) ? 0 : 0.8;
    const background = effect?.uniform ? () => effect.uniform : modelField(isWater, points, values);
    const field = (x, y) => {
      const wind = background(x, y);
      if (!wind) return null;
      const e = effect ? effect.at(x, y) : { factor: 1, turn: 0 };
      const shown = Math.max(-75, Math.min(75, e.turn * boost)); // Deckel, damit Linien nicht umkehren
      const rad = (wind.dir + shown) * Math.PI / 180;
      return { dx: -Math.sin(rad), dy: -Math.cos(rad), speed: wind.speed * e.factor, turn: e.turn };
    };

    // Abstand zwischen den Linien: jede Rasterzelle gehoert hoechstens einer Linie
    const CELL = 260, STEP = 60, taken = new Map();
    const key = (x, y) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
    const free = (x, y, id) => (taken.get(key(x, y)) ?? id) === id;

    function trace(x, y, sign, id) {
      const out = [];
      for (let n = 0; n < 220; n++) {
        const a = field(x, y);
        if (!a) break;
        const m = field(x + sign * a.dx * STEP / 2, y + sign * a.dy * STEP / 2) ?? a; // Mittelpunktverfahren
        x += sign * m.dx * STEP; y += sign * m.dy * STEP;
        if (!inside(x, y) || !free(x, y, id)) break;
        taken.set(key(x, y), id);
        out.push({ x, y, speed: m.speed, turn: m.turn });
      }
      return out;
    }

    const pos = [], tint = [], along = [], across = [], phase = [], index = [];
    let id = 0;
    {
      for (let sy = -halfY + 150; sy < halfY; sy += 330) {
        for (let sx = -halfX + 150; sx < halfX; sx += 330) {
          if (!free(sx, sy, -1) || !field(sx, sy)) continue;
          id++;
          taken.set(key(sx, sy), id);
          const back = trace(sx, sy, -1, id).reverse();
          const line = [...back, { x: sx, y: sy, ...field(sx, sy) }, ...trace(sx, sy, 1, id)];
          if (line.length < 5) continue;
          const offset = (id * 0.618) % 1;
          let t = 0;
          line.forEach((p, i) => {
            const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
            const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
            const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
            if (i) t += STEP / Math.max(2, p.speed) * 6;
            const color = byTurn && effect ? turnColor(p.turn) : plain ? new THREE.Color('#ffffff') : speedColor(p.speed);
            for (const side of [-1, 1]) {
              const half = plain || (byTurn && effect) ? 22 : 32; // farbige Linien breiter, sonst erkennt man die Farbe nicht
              const x = p.x + nx * side * half, y = p.y + ny * side * half;
              pos.push(x, y, surface(x, y) + 12);
              tint.push(color.r, color.g, color.b);
              along.push(t); across.push(side); phase.push(offset);
            }
            if (i) {
              const n = pos.length / 3;
              index.push(n - 4, n - 3, n - 2, n - 3, n - 1, n - 2);
            }
          });
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('tint', new THREE.Float32BufferAttribute(tint, 3));
    geo.setAttribute('along', new THREE.Float32BufferAttribute(along, 1));
    geo.setAttribute('across', new THREE.Float32BufferAttribute(across, 1));
    geo.setAttribute('phase', new THREE.Float32BufferAttribute(phase, 1));
    geo.setIndex(index);
    mesh.geometry.dispose();
    mesh.geometry = geo;
  }
  return { mesh, update };
}

// Gelaendewirkung aus den vorab gerechneten OpenFOAM-Faellen (scripts/03_cfd.py)
const cfdLoading = new Map();
export function preloadCfd(site) { if (!cfdLoading.has(site)) cfdLoading.set(site, loadCfd(site).catch(() => [])); }
async function loadCfd(site) {
  const response = await fetch(`data/${site}/cfd.json`, { cache: 'no-store' });
  if (!response.ok) return [];
  const { cases } = await response.json();
  return Promise.all(cases.map(async (c) => {
    const raw = new Float32Array(await (await fetch(`data/${site}/${c.file}`, { cache: 'no-store' })).arrayBuffer());
    // Unruhe (Turbulenzgrad) liegt, falls ausgelesen, in einer eigenen Datei
    const ti = c.ti ? new Float32Array(await (await fetch(`data/${site}/${c.ti}`, { cache: 'no-store' })).arrayBuffer()) : null;
    return { ...c, factor: raw.subarray(0, c.cols * c.rows), turn: raw.subarray(c.cols * c.rows), tiField: ti };
  }));
}

// Staerkefaktor und Dreher an einem Ort; Raster beginnt im Nordwesten
function sampler(c, meta, isWater = null) {
  const halfX = meta.width * meta.res / 2, halfY = meta.height * meta.res / 2;
  return (x, y) => {
    const col = Math.max(0, Math.min(c.cols - 1.001, (x + halfX) / c.res - 0.5));
    const row = Math.max(0, Math.min(c.rows - 1.001, (halfY - y) / c.res - 0.5));
    const i = Math.floor(col), j = Math.floor(row), a = col - i, b = row - j, k = j * c.cols + i;
    const cells = [k, k + 1, k + c.cols, k + c.cols + 1];
    const weights = [(1 - a) * (1 - b), a * (1 - b), (1 - a) * b, a * b];
    if (c.water) { // nach Wasser/Land getrennte Werte nicht ueber die Kueste hinweg mischen
      const kind = isWater(x, y);
      cells.forEach((cell, n) => { if (c.water[cell] !== kind) weights[n] = 0; });
    }
    const total = weights.reduce((sum, w) => sum + w, 0);
    if (total < 1e-6) return { factor: 1, turn: 0 };
    const mix = (v) => cells.reduce((sum, cell, n) => sum + v[cell] * weights[n], 0) / total;
    return { factor: mix(c.factor), turn: mix(c.turn) };
  };
}

// Wasser/Land je Zelle des Rechenrasters
function waterCells(c, ctx) {
  const { meta } = ctx, isWater = waterTest(ctx);
  const halfX = meta.width * meta.res / 2, halfY = meta.height * meta.res / 2;
  return Array.from({ length: c.cols * c.rows }, (_, k) =>
    isWater(-halfX + (k % c.cols + 0.5) * c.res, halfY - (Math.floor(k / c.cols) + 0.5) * c.res));
}

// "Freies Wasser": Median von Faktor und Dreher auf Wasserzellen mit grossem Abstand zum Land
function freeWater(c, water) {
  const dist = Float32Array.from(water, (w) => (w ? 1e9 : 0));
  const relax = (k, j, i, cost) => {
    if (j >= 0 && j < c.rows && i >= 0 && i < c.cols) dist[k] = Math.min(dist[k], dist[j * c.cols + i] + cost);
  };
  for (const dir of [1, -1]) { // zwei Durchlaeufe genuegen fuer den ungefaehren Abstand
    for (let n = 0; n < dist.length; n++) {
      const k = dir > 0 ? n : dist.length - 1 - n, j = Math.floor(k / c.cols), i = k % c.cols;
      relax(k, j - dir, i, 1); relax(k, j, i - dir, 1); relax(k, j - dir, i - dir, 1.4); relax(k, j - dir, i + dir, 1.4);
    }
  }
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  for (const metres of [2000, 1000, 0]) {
    const cells = [...water.keys()].filter((k) => water[k] && dist[k] * c.res > metres);
    if (cells.length > 50) return { factor: median(cells.map((k) => c.factor[k])), turn: median(cells.map((k) => c.turn[k])) };
  }
  return { factor: 1, turn: 0 };
}

// Nur zaehlen, was in beiden Vergleichen in dieselbe Richtung abweicht, und davon das Kleinere
const bothWays = (a, b) => (a * b <= 0 ? 0 : Math.abs(a) < Math.abs(b) ? a : b);

// Nur den Anteil der Gelaenderechnung behalten, der kleiner ist als das Modellraster: alles
// Groessere kennt das Wettermodell schon. Dazu wird ein gleitendes (Gauss-)Mittel abgezogen,
// getrennt fuer Wasser und Land.
function smallScale(c, ctx, sigma) {
  const n = c.cols * c.rows;
  const water = waterCells(c, ctx), free = freeWater(c, water);
  const radius = Math.min(Math.ceil(2.5 * sigma / c.res), Math.max(c.cols, c.rows));
  const kernel = Float64Array.from({ length: radius + 1 }, (_, i) => Math.exp(-((i * c.res) ** 2) / (2 * sigma ** 2)));
  const pass = (src, along, across, step, lane) => {
    const out = new Float64Array(n);
    for (let j = 0; j < across; j++) {
      for (let i = 0; i < along; i++) {
        let sum = 0;
        for (let k = Math.max(0, i - radius); k <= Math.min(along - 1, i + radius); k++) sum += src[j * lane + k * step] * kernel[Math.abs(k - i)];
        out[j * lane + i * step] = sum;
      }
    }
    return out;
  };
  const blur = (src) => pass(pass(src, c.cols, c.rows, 1, c.cols), c.rows, c.cols, c.cols, 1);

  const factor = new Float32Array(n), turn = new Float32Array(n);
  for (const kind of [true, false]) {
    const mask = Float64Array.from(water, (w) => +(w === kind));
    const weight = blur(mask);
    const meanFactor = blur(Float64Array.from(c.factor, (v, k) => v * mask[k]));
    const meanTurn = blur(Float64Array.from(c.turn, (v, k) => v * mask[k]));
    for (let k = 0; k < n; k++) {
      if (!mask[k]) continue;
      factor[k] = c.factor[k] / Math.max(0.05, meanFactor[k] / weight[k]);
      turn[k] = c.turn[k] - meanTurn[k] / weight[k];
      if (!kind) continue;
      // Auf dem Wasser zusaetzlich gegen freies Wasser pruefen: sonst entstuende neben jedem
      // Windschatten ein scheinbarer Zugewinn, nur weil der Schatten das Mittel senkt.
      factor[k] = 1 + bothWays(factor[k] - 1, c.factor[k] / free.factor - 1);
      turn[k] = bothWays(turn[k], c.turn[k] - free.turn);
    }
  }
  return { ...c, factor, turn, water };
}

// Einfache Faustregel: Was liegt windaufwaerts vom Klickpunkt, verglichen mit den Spuren daneben?
function explain({ meta, z, canopy }, point, fromDir, factor) {
  const { width: W, height: H, res } = meta;
  const rad = fromDir * Math.PI / 180, up = [Math.sin(rad), Math.cos(rad)], side = [up[1], -up[0]];
  function track(offset) {
    let max = 0, maxAt = 0, sum = 0, land = 0, n = 0;
    for (let d = 100; d <= 5000; d += 50) {
      const x = point.x + up[0] * d + side[0] * offset, y = point.y + up[1] * d + side[1] * offset;
      const col = Math.round(x / res + (W - 1) / 2), row = Math.round((H - 1) / 2 - y / res);
      if (col < 0 || row < 0 || col >= W || row >= H) break;
      const i = row * W + col, h = z[i] > -0.5 ? Math.max(0, z[i]) + canopy[i] : 0;
      if (z[i] > -0.5) land++;
      if (h > max) { max = h; maxAt = d; }
      sum += h; n++;
    }
    return { max, maxAt, mean: n ? sum / n : 0, land: n ? land / n : 0, length: n * 50 };
  }
  const here = track(0), beside = (track(-700).mean + track(700).mean) / 2;
  const km = (m) => (m / 1000).toFixed(1).replace('.', ',');
  const hill = `bis ${Math.round(here.max)} m hoch in ${km(here.maxAt)} km`;
  let text;
  if (Math.abs(factor - 1) < 0.03) text = 'Hier ändert das Gelände den Wind kaum.';
  else if (factor < 1) {
    if (here.max > 60 && here.mean > beside * 1.15) text = `Windaufwärts liegt höheres Gelände als daneben (${hill}): vermutlich Windschatten.`;
    else if (here.land > 0.15) text = `Windaufwärts liegt Land (${Math.round(here.land * 100)} % der Strecke, ${hill}): Gelände, Bebauung und Bewuchs bremsen vermutlich.`;
    else text = 'Weniger Wind, ohne klare Ursache direkt windaufwärts.';
  } else if (here.mean < beside * 0.85 && beside > 10) {
    text = 'Windaufwärts ist das Gelände niedriger als links und rechts daneben (Senke oder Lücke): Der Wind kommt hier vermutlich leichter durch.';
  } else {
    text = 'Die Rechnung zeigt hier mehr Wind als auf freiem Wasser, ohne klare Lücke im Gelände direkt windaufwärts, etwa durch Umströmen von Hügeln oder Kaps.';
  }
  if (here.length < 2000) text += ' Weiter windaufwärts endet der Ausschnitt, das Gelände dort ist nicht berücksichtigt.';
  return text;
}

// Farbkarte auf dem Wasser, in Stufen, damit auch kleine Werte auffallen.
// Dreher: links rot, rechts gruen (wie Backbord/Steuerbord); Staerke: weniger blau, mehr rot.
const MAPS = {
  turn: { value: (e) => e.turn, limits: [1, 3, 6, 10], unit: '°', low: 'dreht links', high: 'dreht rechts',
    neg: ['#f2c4a8', '#e8946a', '#d95926', '#97350f'], pos: ['#b4dfce', '#6cc4a2', '#199e70', '#0b6246'] },
  factor: { value: (e) => (e.factor - 1) * 100, limits: [3, 10, 20, 40], unit: ' %', low: 'weniger Wind', high: 'mehr Wind',
    neg: ['#b7d3f2', '#79aae6', '#2a78d6', '#174a8c'], pos: ['#f5bcbb', '#ec8483', '#e34948', '#962a29'] },
};
const NEUTRAL = '#d9d8d4';

// Unruhe: Turbulenzgrad in Prozent = typische Schwankung der Windstaerke. Grenzen oben, Farbe, Name
const CALM = [[7, '#6baed6', 'ruhig'], [9.5, '#c6dbef', 'ziemlich ruhig'], [12, '#fde08a', 'etwas unruhig'],
  [16, '#f08c3a', 'unruhig'], [Infinity, '#c23b3a', 'sehr unruhig']];
const calmClass = (percent) => CALM.find(([limit]) => percent < limit);

function makeColorMap({ meta, z }) {
  const { width: W, height: H, res } = meta;
  const step = 3; // jeder dritte Gitterpunkt reicht (30 m)
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(W / step);
  canvas.height = Math.floor(H / step);
  const g = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(W * res, H * res),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }));
  mesh.position.z = 6; // knapp ueber dem Wasserspiegel, unter den Stromlinien
  mesh.visible = false;

  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

  const filter = (nearest) => {
    const next = nearest ? THREE.NearestFilter : THREE.LinearFilter;
    if (texture.magFilter !== next) { texture.magFilter = next; texture.needsUpdate = true; }
  };
  // Windstaerke in Knoten als Flaeche; speedAt(x, y) liefert den Wind der gewaehlten Ansicht
  let range = null;
  function speedMap(speedAt) {
    const image = g.createImageData(canvas.width, canvas.height);
    let low = Infinity, high = 0;
    for (let j = 0; j < canvas.height; j++) {
      for (let i = 0; i < canvas.width; i++) {
        const col = i * step + 1, row = j * step + 1;
        if (z[row * W + col] > -0.5) continue;
        const v = speedAt((col - (W - 1) / 2) * res, ((H - 1) / 2 - row) * res);
        if (v == null) continue;
        low = Math.min(low, v); high = Math.max(high, v);
        image.data.set([...blend(WIND, v), 215], (j * canvas.width + i) * 4);
      }
    }
    range = high ? [low, high] : null;
    g.putImageData(image, 0, 0);
    texture.needsUpdate = true;
  }

  function turbulenceMap(tiAt) {
    const image = g.createImageData(canvas.width, canvas.height);
    for (let j = 0; j < canvas.height; j++) {
      for (let i = 0; i < canvas.width; i++) {
        const col = i * step + 1, row = j * step + 1;
        if (z[row * W + col] > -0.5) continue;
        const percent = 100 * tiAt((col - (W - 1) / 2) * res, ((H - 1) / 2 - row) * res);
        image.data.set([...rgb(calmClass(percent)[1]), 215], (j * canvas.width + i) * 4);
      }
    }
    g.putImageData(image, 0, 0);
    texture.needsUpdate = true;
  }

  function update(kind, effect, sampleAt) {
    const own = kind === 'speed' || kind === 'turb';
    mesh.visible = own ? !!sampleAt : !!(kind && effect);
    if (!mesh.visible) return;
    filter(!own);
    if (kind === 'speed') { speedMap(sampleAt); return; }
    if (kind === 'turb') { turbulenceMap(sampleAt); return; }
    const map = MAPS[kind], image = g.createImageData(canvas.width, canvas.height);
    const neg = map.neg.map(rgb), pos = map.pos.map(rgb), neutral = rgb(NEUTRAL);
    for (let j = 0; j < canvas.height; j++) {
      for (let i = 0; i < canvas.width; i++) {
        const col = i * step + 1, row = j * step + 1;
        if (z[row * W + col] > -0.5) continue; // Land bleibt durchsichtig
        const v = map.value(effect.at((col - (W - 1) / 2) * res, ((H - 1) / 2 - row) * res));
        const level = map.limits.filter((limit) => Math.abs(v) >= limit).length;
        const color = level ? (v < 0 ? neg : pos)[level - 1] : neutral;
        image.data.set([...color, level ? 225 : 90], (j * canvas.width + i) * 4);
      }
    }
    g.putImageData(image, 0, 0);
    texture.needsUpdate = true;
  }

  function legend(kind, reference) {
    if (!kind || kind === 'speed' || kind === 'turb') return '';
    const m = MAPS[kind], box = (c) => `<span class="sw" style="background:${c};margin:0"></span>`;
    const colors = [...[...m.neg].reverse(), NEUTRAL, ...m.pos];
    return `<div>${colors.map(box).join('')}</div><small>${m.low} ← → ${m.high} · Stufen ab ${m.limits.join(' / ')}${m.unit}, grau darunter · ${reference}</small>`;
  }
  return { mesh, update, legend, range: () => range };
}

export async function initWind(ctx) {
  configure(ctx.site);
  const points = gridPoints(ctx);
  const { width: W, height: H, res } = ctx.meta;
  for (const p of points) {
    const col = Math.round(p.x / res + (W - 1) / 2), row = Math.round((H - 1) / 2 - p.y / res);
    p.height = Math.max(0, ctx.z[row * W + col]);
  }
  const layer = new THREE.Group(); // haengt an der ueberhoehten Welt und folgt so dem Gelaende
  ctx.world.add(layer);
  const stream = makeStreamlines(ctx, points);
  const ring = new THREE.Mesh(new THREE.RingGeometry(90, 140, 32),
    new THREE.MeshBasicMaterial({ color: '#c0392b', side: THREE.DoubleSide, depthTest: false }));
  ring.visible = false;
  const colorMap = makeColorMap(ctx);
  layer.add(stream.mesh, ring, colorMap.mesh);

  let times = [], data = [], start = 0, t = 0, model = 0, selected = null, days = 3;
  preloadCfd(ctx.site.id);
  const cases = await cfdLoading.get(ctx.site.id).catch(() => []);
  let mode = 'raw', clicked = null, mapKind = '', byTurn = false, boost = 1;
  $('wBoost').closest('label').hidden = !cases.length;
  $('wLineColor').closest('label').hidden = !cases.length;
  const SCALE = [0, 5, 8, 11, 14, 18, 23, 28, 35];
  const speedScale = (unit = '') => `<div class="bar" style="background:linear-gradient(90deg,${SCALE.map((v, i) => `rgb(${blend(WIND, v)}) ${i / (SCALE.length - 1) * 100}%`)})"></div>`
    + `<div class="ticks">${SCALE.map((v, i) => `<span>${v}${i === SCALE.length - 1 ? unit : ''}</span>`).join('')}</div>`;
  if (!cases.length) for (const o of [...$('wMap').options]) if (o.value === 'turn' || o.value === 'factor') o.remove();
  $('wMap').closest('label').hidden = false;
  $('wMode').closest('label').hidden = !cases.length;
  cases.sort((a, b) => a.dir - b.dir);
  $('wMode').querySelector('option[value="test"]')?.remove();
  cases.forEach((c) => $('wMode').add(new Option(`Testfall ${dirText(c.dir)}, 10 kn`, `test:${c.dir}`)));

  // Referenz "draussen": die vier Wasserpunkte mit dem groessten Abstand zum Land
  const landPoints = points.filter((p) => !p.sea);
  const offshore = points.map((p, i) => ({ i, d: p.sea ? Math.min(...landPoints.map((q) => Math.hypot(p.x - q.x, p.y - q.y))) : -1 }))
    .filter((o) => o.d >= 0).sort((a, b) => b.d - a.d).slice(0, 4).map((o) => o.i);

  const cache = new Map();
  const isWater = waterTest(ctx);

  // Liefert die Gelaendewirkung samt Beschreibung, sonst null samt Begruendung.
  // Testfall: einheitlicher Wind, volle Wirkung. Vorhersage: raeumliches Modellfeld, nur Feinstruktur.
  function terrainEffect(view = mode) {
    if (view === 'raw' || !cases.length) return { effect: null, note: '' };
    const wind = view.startsWith('test:') ? { speed: 10, dir: +view.slice(5) } : average(offshore.map((i) => data[model][i][t]));
    if (!wind) return { effect: null, note: 'Keine Modelldaten für diesen Zeitpunkt.' };
    const best = cases.reduce((a, b) => (angleDiff(b.dir, wind.dir) < angleDiff(a.dir, wind.dir) ? b : a));
    if (angleDiff(best.dir, wind.dir) > 22.5) {
      return { effect: null, note: `Für Wind aus ${dirText(wind.dir)} ist noch nichts gerechnet (vorhanden: ${cases.map((c) => dirText(c.dir)).join(', ')}). Gezeigt wird die reine Vorhersage.` };
    }
    const test = view.startsWith('test:');
    const unrest = best.unrest ? ` Rechenschwankung: ${best.unrest.dreher.toFixed(1)}°, ${(best.unrest.staerke * 100).toFixed(1)} % – kleinere Unterschiede sind nicht aussagekräftig.` : '';
    if (!test) {
      const km = MODELS[model].km, key = `${best.dir}/${km}`;
      if (!cache.has(key)) cache.set(key, sampler(smallScale(best, ctx, km * 1000), ctx.meta, isWater));
      return {
        effect: { uniform: null, at: cache.get(key), reference: `nur Abweichungen von der Umgebung (ca. ${String(km).replace('.', ',')} km) und von freiem Wasser` },
        note: `Räumlicher Modellwind plus Gelände-Feinheiten unter ca. ${String(km).replace('.', ',')} km. Gerechneter Fall ${dirText(best.dir)} (draußen ${dirText(wind.dir)}, Netz ${best.raster} m).${unrest}`,
      };
    }
    const sample = sampler(best, ctx.meta);
    const free = freeWater(best, waterCells(best, ctx));
    const at = (x, y) => { const e = sample(x, y); return { factor: e.factor / free.factor, turn: e.turn - free.turn }; };
    return {
      effect: { uniform: wind, at, reference: 'ggü. freiem Wasser draußen' },
      note: `Test: draußen ${wind.speed.toFixed(0)} kn aus ${dirText(wind.dir)}, volle Geländewirkung (Netz ${best.raster} m).${unrest}`,
    };
  }

  // Unruhe fuer die gezeigte Windrichtung: naechste gerechnete Richtung, hoechstens 22,5 Grad daneben
  function turbulence() {
    const dir = mode.startsWith('test:') ? +mode.slice(5) : average(offshore.map((i) => data[model][i][t]))?.dir;
    const withTi = cases.filter((c) => c.tiField);
    if (dir == null || !withTi.length) return { at: null, dir };
    const best = withTi.reduce((a, b) => (angleDiff(b.dir, dir) < angleDiff(a.dir, dir) ? b : a));
    if (angleDiff(best.dir, dir) > 22.5) return { at: null, dir, have: withTi.map((c) => dirText(c.dir)).join(', ') };
    const field = sampler({ ...best, factor: best.tiField, turn: best.tiField }, ctx.meta);
    return { at: (x, y) => field(x, y).factor, dir, from: dir };
  }

  // Wie weit liegt vom Ort aus Land windaufwaerts? (null: bis zum Kartenrand keines)
  function upwindLand(x, y, from) {
    const dx = Math.sin(from * Math.PI / 180), dy = Math.cos(from * Math.PI / 180);
    for (let r = 20; r < 12000; r += 20) {
      const px = x + dx * r, py = y + dy * r;
      if (Math.abs(px) > ctx.meta.width * ctx.meta.res / 2 || Math.abs(py) > ctx.meta.height * ctx.meta.res / 2) return null;
      if (!isWater(px, py)) return r;
    }
    return null;
  }

  function describeCalm() {
    const turb = turbulence();
    if (!clicked || !turb.at) { $('wLocal').textContent = turb.at ? 'Ins Wasser klicken zeigt die Unruhe an diesem Ort.' : ''; return; }
    if (!isWater(clicked.x, clicked.y)) { $('wLocal').textContent = 'Hier ist Land.'; return; }
    const share = turb.at(clicked.x, clicked.y), name = calmClass(100 * share)[2];
    const land = upwindLand(clicked.x, clicked.y, turb.from);
    $('wLocal').innerHTML = `<div class="why">Am Klickpunkt: <b>${name}</b><br>Stärke schwankt typisch um ±${Math.round(100 * share)} %, Richtung um etwa ±${Math.round(share * 180 / Math.PI)}°`
      + `<br><small>${land === null ? 'Windaufwärts bis zum Kartenrand kein Land.' : `Windaufwärts liegt Land in ${land < 1000 ? `${land} m` : `${(land / 1000).toFixed(1).replace('.', ',')} km`}.`}</small></div>`;
  }

  function drawLocal(effect) {
    if (mapKind === 'turb') { describeCalm(); return; }
    if (!effect || !clicked) { $('wLocal').textContent = effect ? 'Ins Modell klicken zeigt die Wirkung an diesem Ort.' : ''; return; }
    const wind = effect.uniform ?? modelField(isWater, points, data[model].map((p) => p[t]))(clicked.x, clicked.y);
    if (!wind) { $('wLocal').textContent = ''; return; }
    const e = effect.at(clicked.x, clicked.y);
    const side = Math.abs(e.turn) < 0.5 ? '' : e.turn > 0 ? ' nach rechts' : ' nach links';
    const percent = Math.round((e.factor - 1) * 100);
    $('wLocal').innerHTML = `Am Klickpunkt: <b>${(wind.speed * e.factor).toFixed(1)} kn aus ${dirText((wind.dir + e.turn + 360) % 360)}</b>`
      + `<br><small>${effect.uniform ? 'Anströmung' : 'Modell hier'} ${wind.speed.toFixed(1)} kn aus ${dirText(wind.dir)} · Gelände ${percent > 0 ? '+' : ''}${percent} %, Dreher ${Math.abs(e.turn).toFixed(0)}°${side}</small>`
      + `<div class="why"><b>Warum?</b> ${explain(ctx, clicked, wind.dir, e.factor)}</div>`;
  }
  const valueAt = (m, hour) => selected == null ? average(data[m].filter((_, i) => points[i].sea).map((p) => p[hour])) : data[m][selected][hour];
  const lastHour = (m) => data[m][0].reduce((last, v, i) => (v ? i : last), -1);

  $('wModel').innerHTML = MODELS.map((m, i) => `<option value="${i}">${m.name} (${m.grid})</option>`).join('');
  $('wModels').innerHTML = modelBoxes(ctx.site.id, ctx.site.name, MODELS);

  let drawn = '';
  // Wasser unter der Farbflaeche einheitlich machen (siehe uWaterFlat in app.js)
  const flatWater = () => ctx.setWaterFlat?.(colorMap.mesh.visible && layer.visible);
  // Farbleiste auf der Karte, solange Windfarben (Flaeche oder Linien) oder Unruhe zu sehen sind
  const coloredLines = () => !mapKind && stream.mesh.visible && !(byTurn && terrainEffect().effect);
  function scale() {
    const lines = times.length > 0 && coloredLines();
    const on = (mapKind === 'speed' || mapKind === 'turb' || lines) && layer.visible;
    const range = mapKind === 'speed' ? colorMap.range() : null;
    $('windScale').hidden = !on;
    $('wTurb').checked = mapKind === 'turb';
    $('wTurb').closest('label').hidden = !cases.some((c) => c.tiField);
    const missing = mapKind === 'turb' && times.length ? turbulence() : null;
    $('wTurbNote').textContent = missing && !missing.at ? `Für Wind aus ${dirText(missing.dir)} ist die Unruhe nicht gerechnet (vorhanden: ${missing.have}).` : '';
    $('wColors').checked = mapKind === 'speed';
    $('wTerrain').hidden = !cases.length || mapKind !== 'speed';
    for (const b of $('wTerrain').children) b.setAttribute('aria-pressed', String(b.dataset.v === mode));
    // sagen, wenn "mit Gelaende" gewaehlt ist, fuer diese Windrichtung aber nichts gerechnet wurde
    $('wTerrainNote').textContent = mapKind === 'speed' && mode === 'terrain' && times.length && !terrainEffect().effect
      ? 'Für diese Windrichtung ist kein Gelände gerechnet, die Farben zeigen nur das Wettermodell.' : '';
    if (!on) return;
    if (mapKind === 'turb') {
      $('windScale').innerHTML = turbulence().at
        ? CALM.map(([, color, name]) => `<span style="white-space:nowrap"><span class="sw" style="background:${color}"></span>${name}</span>`).join(' ')
          + '<br><small>Verwirbelung durch Gelände, ohne Thermik</small>'
        : '<small>Für diese Windrichtung nicht gerechnet.</small>';
      return;
    }
    $('windScale').innerHTML = speedScale(' kn')
      + (range ? `<small>auf dem Wasser jetzt ${range[0].toFixed(0)} bis ${range[1].toFixed(0)} kn</small>` : '');
  }
  function drawLines() {
    ring.visible = selected != null;
    if (selected != null) ring.position.set(points[selected].x, points[selected].y, points[selected].height + 20);
    const { effect, note } = terrainEffect();
    $('wNote').textContent = note;
    drawLocal(effect);
    $('wScale').innerHTML = byTurn && effect
      ? 'Linien: <span style="color:#d95926">■</span> dreht links · □ unter 1° · <span style="color:#199e70">■</span> dreht rechts (dunkler = stärker)'
      : mapKind ? 'Linien weiß: sie zeigen nur die Richtung.' : 'Linienfarbe = Windstärke in Knoten (Farbleiste auf der Karte)';
    $('wBoostNote').textContent = boost > 1 && effect ? `⚠ Linienform zeigt Dreher ${boost}-fach überzeichnet. Zahlen und Farben sind echt.` : '';
    $('wMapLegend').innerHTML = effect ? colorMap.legend(mapKind, effect.reference) : '';
    const wanted = `${mode}/${mapKind}/${byTurn}/${boost}/${model}/${t}/${times[0]}`;
    if (wanted !== drawn) {
      drawn = wanted;
      const values = data[model].map((p) => p[t]);
      stream.update(values, effect, byTurn, boost, !!mapKind); // ueber einer Farbflaeche weisse Linien
      let speedAt = null;
      if (mapKind === 'speed') {
        const field = effect?.uniform ? () => effect.uniform : modelField(isWater, points, values);
        speedAt = (x, y) => { const wind = field(x, y); return wind && wind.speed * (effect ? effect.at(x, y).factor : 1); };
      }
      colorMap.update(mapKind, effect, mapKind === 'turb' ? turbulence().at : speedAt);
      flatWater();
    }
    scale();
  }

  function drawTable() {
    syncTime();
    const now = valueAt(model, t);
    $('tbWind').classList.toggle('sim', mode.startsWith('test:'));   // der Hinweis auf die Simulation bleibt immer sichtbar
    $('tbWind').textContent = mode.startsWith('test:') ? `Simulation: 10 kn ${dirText(+mode.slice(5))}`
      : now ? `${now.speed.toFixed(0)} kn ${dirText(now.dir)}` : '';
    $('wHead').innerHTML = now
      ? `<span class="big">${now.speed.toFixed(0)} kn</span> aus ${dirText(now.dir)}${now.gust == null ? '' : ` · Böen ${now.gust.toFixed(0)}`}<br><small>${MODELS[model].name}, Wind in 10 m Höhe</small>`
      : 'Keine Daten für diesen Zeitpunkt.';
    if (now?.gust != null && now.speed >= 3) {
      const extra = now.gust / now.speed - 1;
      $('wHead').innerHTML += `<br><small>Böen ${Math.round(100 * extra)} % über dem Mittel: <b>${extra < 0.35 ? 'gleichmäßig' : extra < 0.7 ? 'böig' : 'sehr böig'}</b></small>`;
    }
    $('wPlace').innerHTML = selected == null ? 'Mittel über die Wasserfläche'
      : `Punkt ${points[selected].lat.toFixed(3)}° N, ${points[selected].lon.toFixed(3)}° O <a href="#" id="wAll">Mittel</a>`;
    $('wAll')?.addEventListener('click', (e) => { e.preventDefault(); selected = null; draw(); });
    const rows = MODELS.map((m, i) => {
      const v = valueAt(i, t);
      const cells = v ? `<td><b>${v.speed.toFixed(0)}</b></td><td>${v.gust == null ? '–' : v.gust.toFixed(0)}</td><td>${dirText(v.dir)}</td>`
        : `<td colspan="3"><small>${lastHour(i) < 0 ? 'keine Daten' : 'nur bis ' + fmtTime.format(times[lastHour(i)] * 1000)}</small></td>`;
      return `<tr data-m="${i}" class="${i === model ? 'on' : ''}"><td><span class="key" style="background:${m.color}"></span>${m.name}</td>${cells}</tr>`;
    });
    $('wTable').innerHTML = '<tr><th>Modell</th><th>kn</th><th>Böen</th><th>aus</th></tr>' + rows.join('');
    $('wTable').querySelectorAll('tr[data-m]').forEach((tr) => { tr.onclick = () => { model = +tr.dataset.m; $('wModel').value = model; draw(); }; });

    // Einigkeit nur zwischen den feinen Modellen
    const fine = MODELS.map((m, i) => (m.fine ? valueAt(i, t) : null)).filter(Boolean);
    if (fine.length < 2) { $('wAgree').textContent = 'Zu diesem Zeitpunkt weniger als zwei feine Modelle.'; return; }
    const dv = Math.max(...fine.map((v) => v.speed)) - Math.min(...fine.map((v) => v.speed));
    const dd = Math.max(...fine.flatMap((a) => fine.map((b) => angleDiff(a.dir, b.dir))));
    const light = Math.max(...fine.map((v) => v.speed)) < 4;
    const verdict = light ? '〰 Schwachwind, Richtung unsicher'
      : dv <= 3 && dd <= 20 ? '✔ weitgehend einig' : dv <= 6 && dd <= 45 ? '◐ teilweise einig' : '✖ uneinig';
    $('wAgree').innerHTML = `<b>${verdict}</b><br><small>${fine.length} feine Modelle: Spanne ${dv.toFixed(0)} kn, ${dd.toFixed(0)}°</small>`;
  }

  // Zwei getrennte Diagramme: Geschwindigkeit (Linien) und Richtung (Punkte, kein Sprung bei Nord)
  const CW = 300, PAD = 26, SH = 100, DH = 80, GAP = 18;
  const end = () => Math.min(times.length - 1, start + days * 24);

  // ---- Zeitleiste: Knoepfe fuer die Tage, der Regler umfasst nur den gewaehlten Tag
  const dayParts = new Intl.DateTimeFormat('de-DE', { timeZone: ctx.site.timezone, weekday: 'short', day: 'numeric', hour: '2-digit', hourCycle: 'h23' });
  const stamp = (i) => Object.fromEntries(dayParts.formatToParts(times[i] * 1000).map((p) => [p.type, p.value]));
  let chips = '';
  function syncTime() {
    const dayList = [];
    for (let i = start; i <= Math.min(times.length - 1, start + 7 * 24); i++) {
      const s = stamp(i);
      if (dayList.at(-1)?.day !== s.day) dayList.push({ day: s.day, weekday: s.weekday.replace('.', ''), from: i, to: i });
      else dayList.at(-1).to = i;
    }
    // ein angeschnittener letzter Tag mit nur ein, zwei Stunden bekommt keinen Knopf
    for (let k = dayList.length - 1; k > 0; k--) if (dayList[k].to - dayList[k].from < 3 && t < dayList[k].from) dayList.splice(k, 1);
    const today = dayList.find((d) => t >= d.from && t <= d.to) ?? dayList[0];
    const key = `${times[start]}/${dayList.length}`;
    if (key !== chips) {
      chips = key;
      $('wDayChips').innerHTML = dayList.map((d) => `<button type="button" class="${/^S[ao]/.test(d.weekday) ? 'weekend' : ''}">${d.weekday} <span>${d.day}</span></button>`).join('');
    }
    [...$('wDayChips').children].forEach((button, k) => {
      const d = dayList[k];
      button.setAttribute('aria-pressed', String(d === today));
      button.onclick = () => {                      // gleiche Uhrzeit am anderen Tag
        const hour = +stamp(t).hour;
        let best = d.from;
        for (let i = d.from; i <= d.to; i++) if (Math.abs(+stamp(i).hour - hour) < Math.abs(+stamp(best).hour - hour)) best = i;
        if (best > end()) { days = 7; $('wDays').value = '7'; }
        setHour(best);
      };
    });
    Object.assign($('wSlider'), { min: today.from, max: today.to });
    $('wSlider').value = t;
    $('wTime').textContent = `${stamp(t).hour}:00`;
    $('wTime').title = fmtTime.format(times[t] * 1000);
  }
  const xOf = (i) => PAD + (i - start) / (end() - start) * (CW - PAD - 4);

  function drawChart() {
    const idx = [];
    for (let i = start; i <= end(); i++) idx.push(i);
    const series = MODELS.map((_, m) => idx.map((i) => valueAt(m, i)));
    const top = Math.max(10, Math.ceil(Math.max(...series.flat().map((v) => v?.speed ?? 0)) / 5) * 5);
    const ys = (v) => 8 + (1 - v / top) * (SH - 8);
    const yd = (d) => SH + GAP + d / 360 * DH;
    let svg = '';
    for (let k = 0; k <= 2; k++) {
      const v = top * k / 2;
      svg += `<line class="grid" x1="${PAD}" x2="${CW - 4}" y1="${ys(v)}" y2="${ys(v)}"/><text x="${PAD - 4}" y="${ys(v) + 3}" text-anchor="end">${v % 1 ? v.toFixed(1) : v}</text>`;
    }
    ['N', 'O', 'S', 'W', 'N'].forEach((name, k) => {
      svg += `<line class="grid" x1="${PAD}" x2="${CW - 4}" y1="${yd(k * 90)}" y2="${yd(k * 90)}"/><text x="${PAD - 4}" y="${yd(k * 90) + 3}" text-anchor="end">${name}</text>`;
    });
    for (const i of idx) {
      if (+fmtHour.formatToParts(times[i] * 1000).find((p) => p.type === 'hour').value !== 0) continue;
      svg += `<line class="day" x1="${xOf(i)}" x2="${xOf(i)}" y1="8" y2="${SH + GAP + DH}"/><text x="${xOf(i) + 2}" y="${SH + 12}">${fmtDay.format(times[i] * 1000)}</text>`;
    }
    series.forEach((values, m) => {
      let path = '', pen = false;
      values.forEach((v, k) => {
        if (!v) { pen = false; return; }
        path += `${pen ? 'L' : 'M'}${xOf(idx[k]).toFixed(1)} ${ys(v.speed).toFixed(1)}`;
        pen = true;
        if (k % days === 0) svg += `<circle cx="${xOf(idx[k]).toFixed(1)}" cy="${yd(v.dir).toFixed(1)}" r="1.7" fill="${MODELS[m].color}"/>`;
      });
      svg += `<path d="${path}" fill="none" stroke="${MODELS[m].color}" stroke-width="${m === model ? 2.5 : 1.3}"/>`;
    });
    if (t <= end()) svg += `<line class="now" x1="${xOf(t)}" x2="${xOf(t)}" y1="8" y2="${SH + GAP + DH}"/>`;
    svg += `<line id="wHover" class="hover" y1="8" y2="${SH + GAP + DH}" visibility="hidden"/>`;
    $('wChart').setAttribute('viewBox', `0 0 ${CW} ${SH + GAP + DH + 6}`);
    $('wChart').innerHTML = svg;
  }

  const listeners = [];
  function draw() {
    if (!times.length) return;
    document.body.dataset.zeit = String(times[t] ?? '');      // fuer den Revierwechsel: gleicher Zeitpunkt
    drawLines();
    drawTable();
    drawChart();
    listeners.forEach((f) => f());
  }

  const hourAt = (e) => {
    const box = $('wChart').getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width * CW;
    return Math.max(start, Math.min(end(), Math.round(start + (x - PAD) / (CW - PAD - 4) * (end() - start))));
  };
  const setHour = (hour) => { t = hour; $('wSlider').value = t; draw(); };
  $('wChart').addEventListener('pointermove', (e) => {
    if (!times.length) return;
    const i = hourAt(e), line = $('wHover'), tip = $('wTip');
    line.setAttribute('x1', xOf(i)); line.setAttribute('x2', xOf(i)); line.setAttribute('visibility', 'visible');
    tip.innerHTML = `<b>${fmtTime.format(times[i] * 1000)}</b>` + MODELS.map((m, k) => {
      const v = valueAt(k, i);
      return v ? `<div><span class="key" style="background:${m.color}"></span>${m.name}: ${v.speed.toFixed(0)} kn, ${dirText(v.dir)}</div>` : '';
    }).join('');
    tip.hidden = false;
    tip.style.top = `${Math.max(8, e.clientY - tip.offsetHeight - 12)}px`;
    tip.style.left = `${Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, e.clientX - tip.offsetWidth / 2))}px`;
  });
  $('wChart').addEventListener('pointerleave', () => { $('wTip').hidden = true; $('wHover')?.setAttribute('visibility', 'hidden'); });
  $('wChart').addEventListener('click', (e) => { if (times.length) setHour(hourAt(e)); });
  $('wSlider').oninput = (e) => setHour(+e.target.value);
  $('wModel').onchange = (e) => { model = +e.target.value; draw(); };
  $('wDays').onchange = (e) => { days = +e.target.value; setHour(Math.min(t, end())); };
  $('wMode').onchange = (e) => { mode = e.target.value; draw(); };
  $('wMap').onchange = (e) => {
    mapKind = e.target.value;
    // Eine Farbkarte braucht Gelaendewirkung: sonst auf den Testfall wechseln
    if (mapKind && mapKind !== 'speed' && mapKind !== 'turb' && !terrainEffect().effect) { mode = `test:${cases[0].dir}`; $('wMode').value = mode; }
    draw();
    remember();
  };
  $('wLineColor').onchange = (e) => {
    byTurn = e.target.value === 'turn';
    if (byTurn && !terrainEffect().effect) { mode = `test:${cases[0].dir}`; $('wMode').value = mode; }
    draw();
  };
  $('wBoost').onchange = (e) => {
    boost = +e.target.value;
    if (boost > 1 && !terrainEffect().effect) { mode = `test:${cases[0].dir}`; $('wMode').value = mode; }
    draw();
  };
  $('wLines').onchange = (e) => { stream.mesh.visible = e.target.checked; scale(); remember(); };
  $('wColors').onchange = (e) => {
    mapKind = e.target.checked ? 'speed' : '';
    $('wMap').value = mapKind;
    // Windfarben zeigen von Haus aus den Wind mit Gelaendewirkung
    if (mapKind && mode === 'raw' && cases.length) { mode = 'terrain'; $('wMode').value = mode; }
    draw();
    remember();
  };
  $('wTurb').onchange = (e) => {
    mapKind = e.target.checked ? 'turb' : '';
    $('wMap').value = mapKind;
    draw();
    remember();
  };
  for (const b of $('wTerrain').children) b.onclick = () => { mode = b.dataset.v; $('wMode').value = mode; draw(); remember(); };

  // Windebenen merken (gilt fuer alle Reviere): Linien, Farbkarte (Windfarben oder Unruhe) und ob mit Gelaende.
  // Beim allerersten Oeffnen der Karte sind Windlinien und Windfarben auf dem Wasser an.
  const KEY = 'ebenen-wind';
  function remember() {
    try { localStorage.setItem(KEY, JSON.stringify({ lines: stream.mesh.visible, map: mapKind, terrain: mode === 'terrain' || mode === 'raw' ? mode : undefined })); } catch { /* ohne Speicher weiter */ }
  }
  function restore() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY)); } catch { /* neu anfangen */ }
    const want = { lines: true, map: 'speed', terrain: saved?.terrain };   // Linien und Farben sind beim Oeffnen immer an
    if (want.lines === false) { $('wLines').checked = false; stream.mesh.visible = false; }
    if (!['', 'speed', 'turb'].includes(want.map) || (want.map === 'turb' && !cases.some((c) => c.tiField))) want.map = 'speed';
    if (want.map && [...$('wMap').options].some((o) => o.value === want.map)) {
      mapKind = want.map;
      $('wMap').value = mapKind;
      // Farbkarten zeigen das Gelaende; eine gespeicherte Wahl "nur Wettermodell" bleibt
      mode = cases.length && want.terrain !== 'raw' ? 'terrain' : 'raw';
      $('wMode').value = mode;
    }
  }

  let wanted = +new URLSearchParams(location.search).get('t') || 0;
  // deutlicher Hinweis oben im Wind- und Bahn-Reiter, wenn der Wetterdienst nicht liefert
  function warn(text) {
    for (const el of document.querySelectorAll('.wxWarn')) { el.textContent = text ? `⚠ ${text}` : ''; el.hidden = !text; }
  }
  async function refresh(force = false) {
    $('wStatus').textContent = 'Lade Wettermodelle …';
    try {
      const fresh = await load(points, force);
      ({ times, data } = fresh);
      warn(fresh.problem && `${fresh.problem} Stand: ${fmtTime.format(fresh.at)}.`);
      drawn = '';
      const now = Date.now() / 1000;
      const first = times.findIndex((time) => time > now - 3600);
      start = Math.max(0, first);
      if (wanted) {                                  // einmalig: in der Uebersicht gewaehlter Zeitpunkt
        const i = times.findIndex((time) => time >= wanted);
        if (i >= 0) {
          if (i > start + days * 24) { days = 7; $('wDays').value = '7'; }
          t = i;
        }
        wanted = 0;
      }
      const nearest = times.findIndex((time) => time >= now - 1800);   // die Stunde, die der Uhr am naechsten ist
      t = Math.max(start, Math.min(t || nearest, end()));
      $('wStatus').textContent = `Abgerufen ${fmtTime.format(fresh.at)} (Ortszeit)`;
      draw();
    } catch (err) {
      $('wStatus').textContent = `Wetterdaten nicht geladen: ${err.message}`;
      console.error(err);
      if (data.length) { warn(err.message); return; }     // frueher geladene Daten bleiben stehen
      // Ohne Vorhersage: leere Zeitleiste, damit die vorab gerechneten Windrichtungen (und die Bahn darauf) gehen
      const hour = Math.floor(Date.now() / 3600000) * 3600;
      times = Array.from({ length: 169 }, (_, i) => hour + i * 3600);
      data = MODELS.map(() => points.map(() => times.map(() => null)));
      start = 0; t = 0; drawn = '';
      if (cases.length) {
        const west = cases.reduce((a, b) => (angleDiff(b.dir, 270) < angleDiff(a.dir, 270) ? b : a));
        mode = `test:${west.dir}`;
        $('wMode').value = mode;
      }
      warn(cases.length ? `${err.message} Gezeigt: gerechneter Wind, 10 kn.` : `${err.message} Hier gibt es deshalb noch keinen Wind.`);
      draw();
    }
  }
  $('wReload').onclick = () => refresh(true);
  restore();
  await refresh();

  return {
    reload() { t = 0; return refresh(); },       // neu holen und wieder auf die naechste Stunde
    setVisible(visible) { layer.visible = visible; flatWater(); scale(); },
    // ---- fuer den Kursplaner
    onUpdate(f) { listeners.push(f); },
    time: () => (times.length ? times[t] * 1000 : null),
    ready: () => times.length > 0 && (mode.startsWith('test:') || data[model].some((p) => p[t])),
    // Beschreibung des Winds, der gerade auf der Karte gezeigt wird (Ansicht im Wind-Menue)
    label() {
      if (mode.startsWith('test:')) return `Simulation: Testfall ${dirText(+mode.slice(5))}, 10 kn`;
      const base = `${MODELS[model].name}, ${fmtTime.format(times[t] * 1000)}`;
      if (mode !== 'terrain') return `Vorhersage ${base}`;
      return terrainEffect().effect ? `Vorhersage + Gelände, ${base}` : `Vorhersage ${base} (für diese Richtung kein Gelände gerechnet)`;
    },
    // Wind an einem Ort, genau wie in der gewaehlten Ansicht
    at(x, y) {
      if (this.cacheKey !== `${model}/${t}/${mode}` || this.cacheData !== data) {
        this.cacheKey = `${model}/${t}/${mode}`;
        this.cacheData = data;
        this.effect = terrainEffect().effect;
        this.field = this.effect?.uniform ? () => this.effect.uniform : modelField(isWater, points, data[model].map((p) => p[t]));
      }
      const wind = this.field(x, y);
      if (!wind || !this.effect) return wind;
      const e = this.effect.at(x, y);
      return { speed: wind.speed * e.factor, dir: (wind.dir + e.turn + 360) % 360 };
    },
    // Klick ins Wasser waehlt den naechsten Messpunkt
    pick(p) {
      let best = null, dist = 1200;
      points.forEach((q, i) => { const d = Math.hypot(p.x - q.x, p.y - q.y); if (d < dist) { best = i; dist = d; } });
      selected = best;
      clicked = { x: p.x, y: p.y };
      draw();
    },
  };
}
