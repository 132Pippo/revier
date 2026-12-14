// Stroemung draussen: Messung des ICATMAR-Kuestenradars oder Prognose des ICATMAR-Meeresmodells,
// in der Bucht die eigene Rechnung (scripts/06_current.py)
import * as THREE from 'three';
import { BOX, loadRadar, loadForecast } from './icatmar.js';
import { loadDmi, loadDmiGrid, gridAt } from './dmi.js';

const RADAR_FRESH = 4 * 3600000;    // so lange gilt in "nach Zeitregler" noch die letzte Messung
const MPM = 1852 / 60;              // kn -> Meter pro Minute (Anzeige)
// Farbskala nach Staerke in Meter pro Minute (Linien und Karte), gleitend zwischen diesen Stuetzstellen.
// Unter 5 m/min spielt der Strom beim Segeln keine Rolle: die Karte bleibt dort frei.
const SPEED = [[5, '#2fbf71'], [10, '#b5d93a'], [15, '#ffd43b'], [20, '#fd8d3c'], [30, '#e03131'], [45, '#9c36b5']];
const CALM = '#e8f4fb';
// Farbkarte: Anteil der Stroemung gegenueber freiem, tiefem Wasser
const CLASSES = [[0.25, '#174a8c', 'unter 25 %'], [0.5, '#2a78d6', '25–50 %'], [0.75, '#79aae6', '50–75 %'], [0.9, '#b7d3f2', '75–90 %'],
  [1.1, '#d9d8d4', 'etwa wie draußen'], [1.25, '#ec8483', '110–125 %'], [Infinity, '#c23b3a', 'über 125 %']];
// Karte "Warum?": was bremst oder beschleunigt an diesem Ort am meisten
const CAUSES = [['#eda100', 'bremst: flaches Wasser'], ['#6250d6', 'bremst: Küstenform / Strömungsschatten'],
  ['#e34948', 'schneller: wird vorbeigedrückt'], ['#d9d8d4', 'etwa wie draußen']];
// Anteil der Tiefe allein: bei gleichem Antrieb waechst die Geschwindigkeit mit der Wurzel der Tiefe
// base = Tiefe der Bezugsstelle (ohne Angabe: hmax, ab dort bremst der Boden nicht mehr)
const depthShare = (depth, hmax, base = hmax) => Math.sqrt(Math.min(hmax, Math.max(1, depth)) / base);
function cause(factor, depth, hmax, base) {
  if (factor > 1.1) return 2;
  if (factor >= 0.9) return 3;
  const byDepth = depthShare(depth, hmax, base), byShape = factor / byDepth; // factor = byDepth * byShape
  return byDepth <= byShape ? 0 : 1;
}
const COMPASS = ['N', 'NNO', 'NO', 'ONO', 'O', 'OSO', 'SO', 'SSO', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const $ = (id) => document.getElementById(id);
const toward = (d) => `${COMPASS[Math.round(d / 22.5) % 16]} (${Math.round(d) % 360}°)`;
const speed = (knots) => `${Math.round(knots * MPM)} m/min`;

// Farbe zu einer Staerke in m/min
function shade(v) {
  const i = SPEED.findIndex(([at]) => v <= at);
  if (i === 0) return new THREE.Color(SPEED[0][1]);
  if (i < 0) return new THREE.Color(SPEED.at(-1)[1]);
  const [a, from] = SPEED[i - 1], [b, to] = SPEED[i];
  return new THREE.Color(from).lerp(new THREE.Color(to), (v - a) / (b - a));
}
const color = (knots) => (knots * MPM < 5 ? new THREE.Color(CALM) : shade(knots * MPM));

export async function initCurrent({ world, meta, z, site }) {
  const response = await fetch(`data/${site.id}/current.json`, { cache: 'no-store' });
  if (!response.ok) return null;
  const index = await response.json();
  // live: Werte aus dem Netz. Mit Radar (Palamos) oder nur Prognose an einer Bezugsstelle (DMI).
  // Sonst gibt man Richtung und Staerke selbst vor.
  const live = index.live ?? true;
  const dmi = index.forecast ?? null, radar = live && !dmi;
  const box = dmi?.grid ?? null;    // Oeresund: Verteilung direkt aus dem Gitter des DMI statt eigener Rechnung
  const OUT = radar ? 'draußen' : dmi ? 'an der Bezugsstelle' : 'in der Rinne';
  const OUT_CAP = OUT[0].toUpperCase() + OUT.slice(1);
  const wie = radar ? 'wie draußen' : dmi ? 'wie an der Bezugsstelle' : 'wie in der Rinne';
  for (const el of document.querySelectorAll('#curContent .live')) el.hidden = !live;
  for (const el of document.querySelectorAll('#curContent .radar')) el.hidden = !radar;
  for (const el of document.querySelectorAll('#curContent .dmi')) el.hidden = !dmi;
  $('cStrengthRow').hidden = live;

  const { width: W, height: H, res, corners: { nw, ne, sw } } = meta;
  const halfX = meta.width * meta.res / 2, halfY = meta.height * meta.res / 2;
  const toX = (lon) => ((lon - nw[0]) / (ne[0] - nw[0]) - 0.5) * (W - 1) * res;
  const toY = (lat) => (0.5 - (nw[1] - lat) / (nw[1] - sw[1])) * (H - 1) * res;
  const toLon = (x) => nw[0] + (x / ((W - 1) * res) + 0.5) * (ne[0] - nw[0]);
  const toLat = (y) => nw[1] - (0.5 - y / ((H - 1) * res)) * (nw[1] - sw[1]);
  const depthAt = (x, y) => {
    const col = Math.round(x / res + (W - 1) / 2), row = Math.round((H - 1) / 2 - y / res);
    return col < 0 || row < 0 || col >= W || row >= H ? null : Math.max(0, -z[row * W + col]);
  };
  const eastEnd = radar ? toX(BOX.lon[1]) : meta.width * meta.res / 2;
  const clock = new Intl.DateTimeFormat('de-DE', { timeZone: site.timezone, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  // Benannte Orte aus OpenStreetMap, um Ursachen beim Namen zu nennen (optional)
  const places = await fetch(`data/${site.id}/places.json`).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const spots = places.map((p) => ({ ...p, x: toX(p.lon), y: toY(p.lat) }));
  const RANK = ['Kap', 'Landzunge', 'Mole', 'Hafen', 'Riff', 'Untiefe', 'Felsinsel', 'Fels', 'Strand', 'Bucht', 'Steg', 'Buhne'];
  function nameAt(x, y, radius) {
    const near = spots.filter((p) => p.name && Math.hypot(p.x - x, p.y - y) <= radius)
      .sort((a, b) => (Math.hypot(a.x - x, a.y - y) + RANK.indexOf(a.kind) * 40) - (Math.hypot(b.x - x, b.y - y) + RANK.indexOf(b.kind) * 40));
    if (near.length) return `${near[0].kind} „${near[0].name}“`;
    const mole = spots.find((p) => ['Mole', 'Buhne', 'Steg'].includes(p.kind) && Math.hypot(p.x - x, p.y - y) <= 150);
    return mole ? `eine ${mole.kind === 'Steg' ? 'Steganlage' : mole.kind}` : '';
  }

  const isLand = (x, y) => { const d = depthAt(x, y); return d !== null && d < 0.5; };
  // Erstes Land in einem Faecher um die Peilung (Grad, 0 = Nord)
  function landTowards(x, y, bearing, spread, reach) {
    let best = null;
    for (let off = -spread; off <= spread; off += 10) {
      const a = (bearing + off) * Math.PI / 180;
      for (let r = 40; r <= reach; r += 20) {
        const px = x + Math.sin(a) * r, py = y + Math.cos(a) * r;
        if (!isLand(px, py)) continue;
        if (!best || r < best.dist) best = { dist: r, x: px, y: py, bearing: (bearing + off + 360) % 360 };
        break;
      }
    }
    return best;
  }
  const compass = (b) => COMPASS[Math.round(((b % 360) + 360) % 360 / 22.5) % 16];
  const metres = (d) => (d < 1000 ? `${Math.round(d / 10) * 10} m` : `${(d / 1000).toFixed(1).replace('.', ',')} km`);
  // Straende und Buchten sind kein Hindernis, sondern benennen nur den Kuestenabschnitt
  const what = (hit) => {
    const name = nameAt(hit.x, hit.y, 350);
    if (!name) return 'die Küste';
    if (/^(Strand|Bucht)/.test(name)) return `die Küste bei ${name}`;
    if (name.startsWith('eine ')) return name;
    return `${/^(Mole|Untiefe|Felsinsel|Landzunge|Buhne)/.test(name) ? 'die' : /^(Kap|Riff)/.test(name) ? 'das' : 'der'} ${name}`;
  };

  // Mittlere und geringste Tiefe in der Umgebung
  function around(x, y) {
    let sum = 0, n = 0, shoal = null;
    for (let r = 150; r <= 600; r += 150) {
      for (let b = 0; b < 360; b += 22.5) {
        const px = x + Math.sin(b * Math.PI / 180) * r, py = y + Math.cos(b * Math.PI / 180) * r, d = depthAt(px, py);
        if (d === null || d < 0.5) continue;
        sum += d; n++;
        if (!shoal || d < shoal.depth) shoal = { depth: d, dist: r, bearing: b, x: px, y: py };
      }
    }
    return { mean: n ? sum / n : null, shoal };
  }

  function depthReason(x, y, depth, share) {
    const { mean } = around(x, y);
    const base = index.ref_depth ?? index.hmax;
    const formula = `Wurzel aus ${Math.min(depth, index.hmax).toFixed(0)}/${base.toFixed(0)} = ${share.toFixed(2).replace('.', ',')}`;
    const shore = [0, 45, 90, 135, 180, 225, 270, 315].map((b) => landTowards(x, y, b, 20, 1500)).filter(Boolean).sort((a, b) => a.dist - b.dist)[0];
    const name = nameAt(x, y, 300);
    let place = '';
    if (mean && depth < mean * 0.65 && mean - depth > 4) place = ` Hier liegt eine <b>Untiefe</b>: ${depth.toFixed(0)} m, ringsum im Mittel ${mean.toFixed(0)} m${name ? ` (bei ${name})` : ''}.`;
    else if (shore && shore.dist < 600) place = ` Es wird zum Ufer hin flach: ${what(shore)} liegt ${metres(shore.dist)} Richtung ${compass(shore.bearing)}.`;
    const compare = radar ? `ab ${index.hmax} m würde der Boden die Oberfläche nicht mehr bremsen` : `an der Bezugsstelle sind es ${base.toFixed(0)} m`;
    return `Nur ${depth.toFixed(0)} m Wasser, ${compare} (${formula}).${place}`;
  }

  function shapeReason(x, y, byShape) {
    const flow = drive.dir;
    const upstream = landTowards(x, y, flow + 180, 40, 2500), downstream = landTowards(x, y, flow, 40, 2500);
    const sides = [landTowards(x, y, flow - 90, 40, 2000), landTowards(x, y, flow + 90, 40, 2000)].filter(Boolean).sort((a, b) => a.dist - b.dist)[0];
    const from = (hit) => `${what(hit)}, ${metres(hit.dist)} Richtung ${compass(hit.bearing)}`;
    if (byShape < 1) {
      if (upstream && (!downstream || upstream.dist <= downstream.dist)) {
        return `<b>Strömungsschatten:</b> Das Wasser kommt aus ${compass(flow + 180)}, und dort liegt ${from(upstream)}. Dahinter kommt weniger an.`;
      }
      if (downstream) {
        return `<b>Stau vor einem Hindernis:</b> Stromab liegt ${from(downstream)}. Dort geht es nicht geradeaus weiter, deshalb biegt das Wasser schon vorher ab und nimmt den freien Weg weiter draußen.`;
      }
      const bay = nameAt(x, y, 900);
      return `<b>Abseits des Hauptstroms:</b> Das Wasser läuft auf dem kürzeren Weg vorbei${bay ? `, hier bei ${bay}` : ''}${sides ? `; seitlich liegt ${from(sides)}` : ''}.`;
    }
    const { shoal, mean } = around(x, y);
    const obstacle = [upstream, downstream, sides].filter((h) => h && h.dist < 900).sort((a, b) => a.dist - b.dist)[0];
    if (shoal && mean && shoal.depth < mean * 0.6) {
      return `<b>Um eine Untiefe herum:</b> ${metres(shoal.dist)} Richtung ${compass(shoal.bearing)} sind es nur ${shoal.depth.toFixed(0)} m${nameAt(shoal.x, shoal.y, 250) ? ` (${nameAt(shoal.x, shoal.y, 250)})` : ''}. Wasser, das dort ausweicht, läuft hier zusätzlich durch.`;
    }
    if (obstacle) return `<b>Um ein Hindernis herum:</b> Das Wasser muss an ${from(obstacle)} vorbei und wird davor und daneben schneller.`;
    return '<b>Zusammengedrückt:</b> Wasser, das Küste und flachen Bereichen in der weiteren Umgebung ausweicht, läuft hier mit durch.';
  }

  const group = new THREE.Group();
  group.visible = false;
  world.add(group);
  // Wasserflaeche oestlich des 3D-Modells, wo das Radar misst
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(eastEnd - halfX, halfY * 2),
    new THREE.MeshBasicMaterial({ color: '#1d4a7c' }));
  sea.position.set((halfX + eastEnd) / 2, 0, -2);
  const label = (() => {
    const canvasText = document.createElement('canvas');
    canvasText.width = 1024; canvasText.height = 160;
    const t = canvasText.getContext('2d');
    t.fillStyle = 'rgba(11,29,43,.9)'; t.fillRect(0, 0, 1024, 160);
    t.fillStyle = '#fff'; t.textAlign = 'center';
    t.font = '600 62px system-ui'; t.fillText('Messfeld Küstenradar', 512, 72);
    t.font = '40px system-ui'; t.fillText('außerhalb des 3D-Modells, nur Oberflächenströmung', 512, 130);
    const map2 = new THREE.CanvasTexture(canvasText);
    map2.colorSpace = THREE.SRGBColorSpace;
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(6400, 1000), new THREE.MeshBasicMaterial({ map: map2, depthTest: false }));
    plate.position.set((halfX + eastEnd) / 2, halfY - 700, 20);
    plate.renderOrder = 3;
    return plate;
  })();
  const offshore = new THREE.Group();
  if (radar) offshore.add(sea, label);
  offshore.visible = false;
  group.add(offshore);

  // ---------------------------------------------------------------- gerechnetes Muster
  const cache = new Map();
  async function pattern(dir) {
    const best = index.cases.reduce((a, b) => (Math.abs(((b.dir - dir + 540) % 360) - 180) < Math.abs(((a.dir - dir + 540) % 360) - 180) ? b : a));
    if (!cache.has(best.file)) {
      const raw = new Float32Array(await (await fetch(`data/${site.id}/${best.file}`)).arrayBuffer());
      cache.set(best.file, { factor: raw.subarray(0, index.cols * index.rows), turn: raw.subarray(index.cols * index.rows), dir: best.dir });
    }
    return cache.get(best.file);
  }
  // Faktor und Dreher an einem Ort; Landzellen (Faktor -1) werden beim Mitteln ausgelassen
  function sample(p, x, y) {
    const col = (x + halfX) / index.res - 0.5, row = (halfY - y) / index.res - 0.5;
    const i = Math.floor(col), j = Math.floor(row);
    let weight = 0, factor = 0, turnX = 0, turnY = 0;
    for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const c = i + di, r = j + dj;
      if (c < 0 || r < 0 || c >= index.cols || r >= index.rows) continue;
      const k = r * index.cols + c;
      if (p.factor[k] < 0) continue;
      const w = (di ? col - i : 1 - (col - i)) * (dj ? row - j : 1 - (row - j)) + 1e-6;
      weight += w; factor += w * p.factor[k];
      turnX += w * Math.cos(p.turn[k] * Math.PI / 180); turnY += w * Math.sin(p.turn[k] * Math.PI / 180);
    }
    return weight ? { factor: factor / weight, turn: Math.atan2(turnY, turnX) * 180 / Math.PI } : null;
  }

  // ---------------------------------------------------------------- Linien
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { uTime: { value: 0 } },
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
      uniform float uTime;
      varying vec3 vTint; varying float vAlong; varying float vAcross; varying float vPhase;
      void main() {
        #include <logdepthbuf_fragment>
        float head = fract(vAlong / 160.0 - uTime * 0.5 + vPhase);
        float edge = smoothstep(0.45, 0.6, abs(vAcross));
        gl_FragColor = vec4(mix(vTint, vec3(0.01, 0.03, 0.06), edge), mix(0.3 + 0.7 * head * head, 0.5, edge));
        #include <colorspace_fragment>
      }`,
  });
  const lines = new THREE.Mesh(new THREE.BufferGeometry(), material);
  lines.frustumCulled = false;
  lines.renderOrder = 2; // ueber der Farbkarte
  lines.onBeforeRender = () => { material.uniforms.uTime.value = performance.now() / 1000; };
  group.add(lines);

  function drawStream(field) {
    const CELL = 300, STEP = 60, taken = new Map();
    const key = (x, y) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
    const free = (x, y, id) => (taken.get(key(x, y)) ?? id) === id;
    const trace = (x, y, sign, id) => {
      const out = [];
      for (let n = 0; n < 260; n++) {
        const a = field(x, y);
        if (!a) break;
        x += sign * Math.sin(a.dir * Math.PI / 180) * STEP; y += sign * Math.cos(a.dir * Math.PI / 180) * STEP;
        const b = field(x, y);
        if (!b || !free(x, y, id)) break;
        taken.set(key(x, y), id);
        out.push({ x, y, speed: b.speed });
      }
      return out;
    };
    const WHITE = new THREE.Color('#ffffff');
    const pos = [], tint = [], along = [], across = [], phase = [], idx = [];
    let id = 0;
    for (let sy = -halfY + 150; sy < halfY; sy += 340) {
      for (let sx = -halfX + 150; sx < eastEnd; sx += 340) {
        const start = field(sx, sy);
        if (!start || !free(sx, sy, -1)) continue;
        id++;
        taken.set(key(sx, sy), id);
        const line = [...trace(sx, sy, -1, id).reverse(), { x: sx, y: sy, speed: start.speed }, ...trace(sx, sy, 1, id)];
        if (line.length < 4) continue;
        let t = 0;
        line.forEach((p, i) => {
          const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
          const len = Math.hypot(b.x - a.x, b.y - a.y) || 1, nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
          if (i) t += STEP / Math.max(0.1, p.speed) * 0.5;
          const c = $('cMap').value === 'speed' ? WHITE : color(p.speed);
          for (const side of [-1, 1]) {
            pos.push(p.x + nx * side * 22, p.y + ny * side * 22, 14);
            tint.push(c.r, c.g, c.b); along.push(t); across.push(side); phase.push((id * 0.618) % 1);
          }
          if (i) { const n = pos.length / 3; idx.push(n - 4, n - 3, n - 2, n - 3, n - 1, n - 2); }
        });
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('tint', new THREE.Float32BufferAttribute(tint, 3));
    geo.setAttribute('along', new THREE.Float32BufferAttribute(along, 1));
    geo.setAttribute('across', new THREE.Float32BufferAttribute(across, 1));
    geo.setAttribute('phase', new THREE.Float32BufferAttribute(phase, 1));
    geo.setIndex(idx);
    lines.geometry.dispose();
    lines.geometry = geo;
  }

  // ---------------------------------------------------------------- Farbkarte staerker/schwaecher
  const canvas = document.createElement('canvas');
  canvas.width = index.cols; canvas.height = index.rows;
  const g = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const map = new THREE.Mesh(new THREE.PlaneGeometry(index.cols * index.res, index.rows * index.res),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }));
  map.renderOrder = 1;
  map.position.set(-halfX + index.cols * index.res / 2, halfY - index.rows * index.res / 2, 6);
  group.add(map);
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  // Wassertiefe in der Mitte einer Rasterzelle der Rechnung
  const cellDepth = (k) => depthAt(-halfX + (k % index.cols + 0.5) * index.res, halfY - (Math.floor(k / index.cols) + 0.5) * index.res) ?? index.hmax;
  function drawMap(p) {
    const image = g.createImageData(index.cols, index.rows);
    for (let k = 0; k < index.cols * index.rows; k++) {
      if ($('cMap').value === 'speed') {
        const f = field(-halfX + (k % index.cols + 0.5) * index.res, halfY - (Math.floor(k / index.cols) + 0.5) * index.res);
        if (!f) continue;
        const v = f.speed * MPM, cover = Math.min(1, Math.max(0, (v - 4) / 2));   // um 5 m/min weich einblenden
        if (cover) image.data.set([...rgb(`#${shade(v).getHexString()}`), Math.round(205 * cover)], k * 4);
        continue;
      }
      const f = p.factor[k];
      if (f < 0) continue;
      if ($('cMap').value === 'cause') {
        const n = cause(f, cellDepth(k), index.hmax, index.ref_depth);
        image.data.set([...rgb(CAUSES[n][0]), n === 3 ? 90 : 215], k * 4);
      } else {
        const n = CLASSES.findIndex(([limit]) => f < limit);
        image.data.set([...rgb(CLASSES[n][1]), n === 4 ? 90 : 215], k * 4);
      }
    }
    g.putImageData(image, 0, 0);
    texture.needsUpdate = true;
  }
  const swatch = (c, text) => `<span style="white-space:nowrap"><span class="sw" style="background:${c}"></span>${text}</span>`;
  const legend = () => {
    const kind = $('cMap').value;
    // Balken mit Zahlen an den Stuetzstellen, gleichmaessig nach m/min geteilt
    const at = (v) => `${((v - 5) / 40 * 100).toFixed(1)}%`;
    const scale = `<span style="display:block;margin:4px 6px 0"><span style="display:block;height:10px;border-radius:3px;background:linear-gradient(90deg,${SPEED.map(([v, c]) => `${c} ${at(v)}`).join(',')})"></span>`
      + `<span style="display:block;position:relative;height:16px">${SPEED.map(([v]) => `<span style="position:absolute;left:${at(v)};transform:translateX(-50%)">${v}</span>`).join('')}</span></span>`
      + '<span>m/min, ab 45 bleibt es violett.</span>';
    const colors = kind === 'cause' ? CAUSES.map(([c, text]) => swatch(c, text))
      : kind === 'share' ? CLASSES.map(([, c, text]) => swatch(c, text)) : [];
    $('cLegend').innerHTML = kind === 'speed' ? `${scale}<br>Unter 5 m/min bleibt die Karte frei.`
      : colors.join(' ').replace('wie draußen', wie) + '<br><span>Linien: </span>' + scale;
  };
  legend();

  // ---------------------------------------------------------------- Ablauf
  let history = [], drive = null, current = null, clicked = null;
  let forecast = [], when = null, shown = '', run = 0;
  const ASSUMED = dmi ? 10 : 15;          // m/min
  if (!radar) for (const o of $('cMap').options) o.textContent = o.textContent.replace('von draußen', dmi ? 'der Bezugsstelle' : 'der Rinne');
  if (box) {
    for (const v of ['share', 'cause']) $('cMap').querySelector(`[value=${v}]`).remove();
    document.querySelector('#curContent details p.dmi').innerHTML = '<b>Woher kommen die Werte?</b> Direkt aus der Prognose des Dänischen Meteorologischen Instituts (DKSS, stündlich, rund 5 Tage). Das Modell rechnet Punkte etwa alle 900 m, dazwischen mittelt die App. Details am Ufer, an Molen und Landspitzen sind damit nicht aufgelöst. Es ist eine Modellrechnung, keine Messung.';
  }
  $('cSource').innerHTML = !live
    ? index.cases.map((c) => `<option value="${c.dir}">${c.name ?? `nach ${COMPASS[Math.round(c.dir / 22.5) % 16]}`}</option>`).join('') + '<option value="off">kein Strom</option>'
    : (radar ? '<option value="auto">nach Zeitregler (Radar, später Prognose)</option><option value="radar">letzte Radarmessung</option>' : '')
    + '<option value="forecast">Prognose zum Zeitregler</option>'
    // eigene Annahmen brauchen die gerechnete Verteilung, die es mit dem DMI-Gitter nicht gibt
    // enge Gewaesser (nur zwei Faelle): Annahmen nur in diese Richtungen
    + (box ? [] : index.cases.length <= 2 ? index.cases.map((c) => c.dir) : [0, 45, 90, 135, 180, 225, 270, 315])
      .map((d) => `<option value="${d}">Annahme: ${ASSUMED} m/min nach ${COMPASS[Math.round(d / 22.5) % 16]}</option>`).join('');

  function radarField(x, y) {
    let sum = 0, u = 0, v = 0, nearest = Infinity;
    for (const c of drive.cells) {
      const d = Math.hypot(x - toX(c.lon), y - toY(c.lat));
      nearest = Math.min(nearest, d);
      const w = Math.exp(-d * d / (2 * 1800 ** 2));
      sum += w; u += w * c.u; v += w * c.v;
    }
    if (nearest > 2200 || !sum) return null; // keine Messung in der Naehe: nichts zeichnen
    return { speed: Math.hypot(u, v) / sum, dir: Math.atan2(u, v) * 180 / Math.PI };
  }
  function field(x, y) {
    if (x < -halfX || x > eastEnd || Math.abs(y) > halfY) return null; // Linien enden am Rand
    if (x > halfX) return drive.cells && offshore.visible ? radarField(x, y) : null;
    const depth = depthAt(x, y);
    if (!depth || depth < 0.5) return null;
    if (box) {
      const f = gridAt(drive.grid, toLon(x), toLat(y));
      return f && { ...f, depth };
    }
    const s = sample(current, x, y);
    return s ? { speed: drive.speed * s.factor, dir: drive.dir + s.turn, factor: s.factor, turn: s.turn, depth } : null;
  }

  function describe() {
    if (!clicked || !current) { $('cLocal').textContent = 'Ins Wasser klicken zeigt die Strömung an diesem Ort.'; return; }
    if (clicked.x > halfX) {
      const f = drive.cells && radarField(clicked.x, clicked.y);
      $('cLocal').innerHTML = f ? `Am Klickpunkt (Radar): <b>${speed(f.speed)} nach ${toward((f.dir + 360) % 360)}</b>` : 'Hier gibt es keine Messung.';
      return;
    }
    const f = field(clicked.x, clicked.y);
    if (!f) { $('cLocal').textContent = 'Hier ist Land oder keine Rechnung.'; return; }
    if (box) {
      $('cLocal').innerHTML = `Am Klickpunkt: <b>${speed(f.speed)} nach ${toward(f.dir)}</b><br><small>DMI-Modell, Tiefe ${f.depth.toFixed(0)} m</small>`;
      return;
    }
    const byDepth = depthShare(f.depth, index.hmax, index.ref_depth), byShape = f.factor / byDepth;
    const percent = (v) => `${v >= 1 ? '+' : '−'}${Math.abs(Math.round((v - 1) * 100))} %`;
    const factorText = (v) => v.toFixed(2).replace('.', ',');
    const reasons = [];
    if (byDepth > 1.03) reasons.push(`<li><b>Tiefe ${percent(byDepth)}.</b> Hier sind es ${f.depth.toFixed(0)} m, mehr als an der Bezugsstelle (${index.ref_depth.toFixed(0)} m): weniger Bodenreibung.</li>`);
    if (byDepth < 0.97) reasons.push(`<li><b>Tiefe ${percent(byDepth)}.</b> ${depthReason(clicked.x, clicked.y, f.depth, byDepth)}</li>`);
    if (Math.abs(byShape - 1) > 0.03) reasons.push(`<li><b>Küstenform ${percent(byShape)}.</b> ${shapeReason(clicked.x, clicked.y, byShape)}</li>`);
    const turned = Math.abs(f.turn) >= 8
      ? `<li><b>Richtung ${Math.abs(f.turn).toFixed(0)}° nach ${f.turn > 0 ? 'rechts' : 'links'} gedreht:</b> ${OUT} nach ${compass(drive.dir)}, hier nach ${compass(f.dir)}, weil das Wasser entlang von Küste und Tiefenlinien ausweicht.</li>` : '';
    const title = f.factor < 0.97 ? 'Warum weniger?' : f.factor > 1.03 ? 'Warum mehr?' : 'Warum etwa gleich viel?';
    $('cLocal').innerHTML = `Am Klickpunkt: <b>${speed(f.speed)} nach ${toward((f.dir + 360) % 360)}</b><br><small>${Math.round(f.factor * 100)} % der Strömung ${OUT} · Tiefe ${f.depth.toFixed(0)} m</small>`
      + `<div class="why"><b>${title}</b><br><small>${OUT_CAP} ${speed(drive.speed)} × Tiefe ${factorText(byDepth)} × Küstenform ${factorText(byShape)} = ${speed(f.speed)}</small>`
      + `<ul style="margin:4px 0;padding-left:18px">${reasons.join('') || '<li>Weder Tiefe noch Küstenform ändern hier viel.</li>'}${turned}</ul>`
      + '<small>Die Zahlen stammen aus der Rechnung. Welches Hindernis genannt wird, leite ich aus der Lage ab.</small></div>';
  }

  // Enge Rinne (nur zwei Faelle): Das DMI-Modell ist dafuer zu grob, seine Richtung laeuft oft quer zur Rinne.
  // Uebernommen werden Staerke und ob es nach Ost oder West geht, die Richtung kommt aus der eigenen Rechnung.
  const narrow = dmi && !box && index.cases.length <= 2;
  const turnTo = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  const along = (f) => ({ ...f, dir: index.cases.reduce((a, b) => (turnTo(b.dir, f.dir) < turnTo(a.dir, f.dir) ? b : a)).dir });
  const forecastAt = (time) => forecast.find((f) => Math.abs(f.time - time) <= 1800000) ?? null;
  // Welcher Wert treibt die Bucht an? Haengt von der Auswahl und vom Zeitregler ab.
  function choose() {
    const source = $('cSource').value, latest = history.at(-1) ?? null, time = when ?? Date.now();
    if (!live) return { kind: 'assumed', value: source === 'off' ? null : { speed: Math.max(1, +$('cStrength').value || 15) / MPM, dir: +source, cells: null } };
    if (source === 'radar') return { kind: 'radar', value: latest };
    if (source === 'forecast') return { kind: 'forecast', value: forecastAt(time), time };
    if (source === 'auto') {
      if (latest && time - latest.time <= RADAR_FRESH) return { kind: 'radar', value: latest };
      const f = forecastAt(time);
      if (f) return { kind: 'forecast', value: f, time };
      return { kind: 'radar', value: latest ?? null, missing: true, time };
    }
    return { kind: 'assumed', value: { speed: ASSUMED / MPM, dir: +source, cells: null } };
  }

  // Wie gut passte die Prognose in den Stunden, in denen es auch eine Messung gibt?
  function check() {
    const pairs = history.map((h) => [h, forecastAt(h.time)]).filter(([, f]) => f);
    if (pairs.length < 3) return 'Prognose noch nicht mit dem Radar vergleichbar.';
    const angles = pairs.filter(([h]) => h.speed * MPM >= 5)
      .map(([h, f]) => Math.abs(((f.dir - h.dir + 540) % 360) - 180)).sort((a, b) => a - b);
    const off = pairs.reduce((s, [h, f]) => s + Math.abs(f.speed - h.speed), 0) / pairs.length * MPM;
    const angle = angles.length ? angles[Math.floor(angles.length / 2)] : null;
    const verdict = angle === null ? 'kaum Strömung' : angle <= 30 && off <= 5 ? '✔ passt gut' : angle <= 60 ? '◐ passt mäßig' : '✖ passt schlecht';
    return `<b>Prognose gegen Radar: ${verdict}</b><br><small>letzte ${pairs.length} Stunden: ${angle === null ? '' : `Richtung ${Math.round(angle)}° daneben, `}Stärke ${Math.round(off)} m/min daneben</small>`;
  }

  async function update() {
    const pick = choose(), value = pick.value, ticket = ++run;
    const key = `${pick.kind}/${value ? +value.time || `${value.dir}/${value.speed}` : 'none'}/${pick.missing ? pick.time : ''}`;
    if (live) {
      if (radar) $('cCheck').innerHTML = forecast.length ? check() : 'Keine Prognose verfügbar.';
      chart();
    }
    if (key === shown) return false;
    if (!value) {
      shown = key;
      const text = !live ? 'Ohne Strömung' : pick.kind === 'forecast' ? 'Keine Prognose für diesen Zeitpunkt' : 'Keine Radarmessung verfügbar';
      $('cTime').textContent = text;
      $('radarBadge').textContent = text;
      $('cValue').textContent = live ? 'Wähle unten eine andere Quelle oder eine Annahme.' : 'Wähle unten eine Richtung.';
      drive = null; current = null; lines.visible = map.visible = false;
      return true;
    }
    const next = box ? { dir: value.dir } : await pattern(value.dir);
    if (ticket !== run) return false;               // inzwischen wurde etwas anderes gewaehlt
    shown = key;
    drive = value; current = next;
    const out = `${speed(drive.speed)} nach ${toward(drive.dir)}`;
    if (pick.kind === 'radar') {
      const age = (Date.now() - drive.time) / 3600000;
      const at = `${clock.format(drive.time)} Uhr`;
      $('cTime').textContent = `Gemessen: ${at} (vor ${age.toFixed(0)} h, Ortszeit)`;
      $('radarBadge').innerHTML = `Radarmessung <b>${at}</b> (vor ${age.toFixed(0)} h): ${out}`;
      $('cValue').innerHTML = `Draußen: <b>${out}</b>`
        + (pick.missing ? `<br><small><b>Für ${clock.format(pick.time)} Uhr gibt es keine Prognose.</b> Gezeigt wird die letzte Messung.</small>` : '')
        + (drive.speed < 0.2 ? '<br><small>Sehr schwach: Die Richtung ist dann wenig aussagekräftig.</small>' : '')
        + (age > 12 ? '<br><small><b>Messung ist älter als 12 Stunden.</b></small>' : '');
    } else if (pick.kind === 'forecast') {
      const at = `${clock.format(drive.time)} Uhr`;
      $('cTime').textContent = `Prognose für ${at} (${dmi ? 'DMI-Modell' : forecast.fallback ? 'grobes Ersatzmodell Open-Meteo' : 'ICATMAR-Modell'}, keine Messung)`;
      $('radarBadge').innerHTML = `<b>${forecast.fallback ? 'Grobe Ersatzprognose' : 'Prognose'}</b> für <b>${at}</b>: ${out}`;
      $('cValue').innerHTML = `${OUT_CAP} (Prognose): <b>${out}</b>`
        + (dmi ? `<br><small>Bezugsstelle ${dmi.where}${drive.speed * MPM < 4 ? '. Sehr schwach: Die Richtung ist dann wenig aussagekräftig' : ''}.</small>` : '');
    } else {
      $('cTime').textContent = 'Annahme, keine Messung';
      $('radarBadge').innerHTML = `<b>Annahme, keine Messung:</b> ${out}`;
      $('cValue').innerHTML = `${OUT_CAP}: <b>${out}</b>`;
    }
    const mismatch = Math.abs(((current.dir - drive.dir + 540) % 360) - 180);
    if (mismatch > 25) {
      $('cValue').innerHTML += `<br><small><b>Vorsicht:</b> Für diese Richtung passt die Verteilungsrechnung schlecht (nächster Fall ${Math.round(mismatch)}° daneben).</small>`;
    }
    lines.visible = $('cLines').checked;
    map.visible = !!$('cMap').value;
    drawStream(field);
    drawMap(current);
    describe();
    return true;
  }
  const refreshView = async () => { if (await update()) listeners.forEach((f) => f()); };

  function chart() {
    const CW = 300, PAD = 28, SH = 70, DH = 60, GAP = 12;
    const base = history.length ? history : forecast;
    if (base.length < 2) { $('cChart').innerHTML = ''; return; }
    const t0 = +base[0].time, t1 = Math.max(+base.at(-1).time, +(forecast.at(-1)?.time ?? 0));
    const ahead = forecast.filter((f) => f.time >= t0);
    const x = (t) => PAD + (t - t0) / (t1 - t0) * (CW - PAD - 4);
    const top = Math.max(20, Math.ceil(Math.max(...[...history, ...ahead].map((h) => h.speed * MPM)) / 10) * 10);
    const ys = (v) => 8 + (1 - v / top) * (SH - 8), yd = (d) => SH + GAP + d / 360 * DH;
    let svg = '';
    for (const v of [0, top / 2, top]) svg += `<line class="grid" x1="${PAD}" x2="${CW - 4}" y1="${ys(v)}" y2="${ys(v)}"/><text x="${PAD - 4}" y="${ys(v) + 3}" text-anchor="end">${v}</text>`;
    ['N', 'O', 'S', 'W', 'N'].forEach((n, k) => { svg += `<line class="grid" x1="${PAD}" x2="${CW - 4}" y1="${yd(k * 90)}" y2="${yd(k * 90)}"/><text x="${PAD - 4}" y="${yd(k * 90) + 3}" text-anchor="end">${n}</text>`; });
    svg += `<path d="${history.map((h, i) => `${i ? 'L' : 'M'}${x(+h.time).toFixed(1)} ${ys(h.speed * MPM).toFixed(1)}`).join('')}" fill="none" stroke="#2a78d6" stroke-width="2"/>`;
    for (const h of history) svg += `<circle cx="${x(+h.time).toFixed(1)}" cy="${yd(h.dir).toFixed(1)}" r="2" fill="#2a78d6"><title>${clock.format(h.time)}: ${speed(h.speed)} nach ${toward(h.dir)}</title></circle>`;
    if (ahead.length > 1) {
      svg += `<path d="${ahead.map((h, i) => `${i ? 'L' : 'M'}${x(+h.time).toFixed(1)} ${ys(h.speed * MPM).toFixed(1)}`).join('')}" fill="none" stroke="#e8730c" stroke-width="1.6" stroke-dasharray="4 3"/>`;
      for (const h of ahead) svg += `<circle cx="${x(+h.time).toFixed(1)}" cy="${yd(h.dir).toFixed(1)}" r="1.3" fill="#e8730c"><title>Prognose ${clock.format(h.time)}: ${speed(h.speed)} nach ${toward(h.dir)}</title></circle>`;
    }
    if (when >= t0 && when <= t1) svg += `<line x1="${x(when).toFixed(1)}" x2="${x(when).toFixed(1)}" y1="8" y2="${SH + GAP + DH}" stroke="#c0392b" stroke-width="1.2"/>`;
    svg += `<text x="${PAD}" y="${SH + GAP + DH + 11}">${clock.format(base[0].time)}</text><text x="${CW - 4}" y="${SH + GAP + DH + 11}" text-anchor="end">${clock.format(new Date(t1))}</text>`;
    $('cChart').setAttribute('viewBox', `0 0 ${CW} ${SH + GAP + DH + 14}`);
    $('cChart').innerHTML = svg;
  }

  let loading = null;
  const listeners = [];
  async function refresh() {
    if (!live) {
      $('cStatus').textContent = 'Richtung und Stärke gibst du vor; die Verteilung ist gerechnet.';
      shown = '';
      return refreshView();
    }
    $('cStatus').textContent = dmi ? 'Lade Prognose vom DMI …' : 'Lade Radarmessung und Prognose …';
    const [measured, model] = await Promise.allSettled(dmi ? [Promise.resolve([]), box ? loadDmiGrid(box, dmi.point) : loadDmi(dmi.point)] : [loadRadar(), loadForecast()]);
    // faellt ein Abruf aus, bleibt der fruehere Stand stehen
    if (measured.status === 'fulfilled') history = measured.value;
    if (model.status === 'fulfilled') forecast = narrow ? model.value.map(along) : model.value;
    $('cStatus').textContent = [
      history.length || dmi ? '' : 'Der Radarserver liefert gerade keine brauchbaren Werte.',
      forecast.length ? `${forecast.fallback ? 'ICATMAR liefert keine Prognose: ersatzweise grobes Modell von Open-Meteo (rund 8 km), ' : 'Prognose '}bis ${clock.format(forecast.at(-1).time)} Uhr.` : `Die Prognose ist gerade nicht abrufbar${dmi ? ', der DMI-Server ist oft ausgelastet. Später „Neu laden“' : ''}.`,
    ].join(' ');
    shown = '';
    await refreshView();
  }
  $('cSource').onchange = refreshView;
  $('cStrength').onchange = refreshView;
  for (const b of document.querySelectorAll('[data-flow]')) {
    b.onclick = () => { $('cStrength').value = Math.max(1, Math.min(90, (+$('cStrength').value || 15) + +b.dataset.flow)); refreshView(); };
  }
  $('cLines').onchange = (e) => { lines.visible = e.target.checked && !!drive; };
  $('cMap').onchange = () => {
    legend();
    map.visible = !!$('cMap').value && !!drive;
    if (current) { drawStream(field); drawMap(current); }
  };
  $('cRadar').onchange = (e) => { offshore.visible = e.target.checked; if (drive) drawStream(field); };
  $('cReload').onclick = refresh;

  return {
    setVisible(visible) {
      group.visible = visible;
      $('radarBadge').hidden = !visible;
      if (visible) loading ??= refresh(); // erst beim ersten Oeffnen abrufen
    },
    reload() { if (live && loading) loading = loading.then(refresh); },   // nur was schon geladen war
    // ---- fuer den Kursplaner: Stroemung in m/min und wohin
    ensure() { return live ? (loading ??= refresh()) : Promise.resolve(loading); },
    // Zeitpunkt des Zeitreglers (ms)
    setTime(time) {
      if (time === when) return;
      when = time;
      loading?.then(refreshView);
    },
    label() {
      if (!drive) return 'keine Strömungsdaten';
      if (!drive.time) return `Strom: Annahme ${speed(drive.speed)} nach ${compass(drive.dir)}`;
      return `Strom: ${drive.cells ? 'Radar' : 'Prognose'} ${clock.format(drive.time)} Uhr`;
    },
    onUpdate(f) { listeners.push(f); },
    at(x, y) {
      if (!drive || !current || x > halfX) return null;
      const f = field(x, y);
      return f ? { speed: f.speed * MPM, dir: (f.dir + 360) % 360 } : null;
    },
    pick(p) { clicked = { x: p.x, y: p.y }; describe(); },
    eastEnd,
  };
}
