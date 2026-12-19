// Wetterstation in der 3D-Karte: Mast am Standort mit dem zuletzt gemessenen Wind
import * as THREE from 'three';
import { loadStation, stationLine, stationTrend, compass, extraLines } from './station.js';

export async function initStation({ scene, world, meta, z, site }) {
  const station = site.station;
  if (!station) return;
  const out = document.getElementById('wStation');
  const rows = await loadStation(station, 6).catch(() => null);
  out.hidden = false;
  out.innerHTML = rows ? `${stationLine(station, rows, site.timezone)}<br>${stationTrend(rows)}<br><small>${station.where ?? 'Station am Ufer'}, <a href="${station.url}" target="_blank" rel="noopener">${station.credit}</a>. Unabhängig vom Zeitregler.</small>`
    : `Station ${station.name} zurzeit nicht erreichbar.`;
  if (site.station_extra) extraLines(site.station_extra, site.timezone).then(({ html }) => out.insertAdjacentHTML('beforeend', html));
  const last = rows?.at(-1);
  if (!last) return;

  const { width: W, height: H, res, corners: { nw, ne, sw } } = meta;
  const a = ne[0] - nw[0], b = sw[0] - nw[0], c = ne[1] - nw[1], d = sw[1] - nw[1], det = a * d - b * c;
  const u = (d * (station.lon - nw[0]) - b * (station.lat - nw[1])) / det, v = (a * (station.lat - nw[1]) - c * (station.lon - nw[0])) / det;
  if (u < 0 || u > 1 || v < 0 || v > 1) return;          // Station ausserhalb der Karte: nur der Text
  const x = (u - 0.5) * (W - 1) * res, y = (0.5 - v) * (H - 1) * res;
  const ground = Math.max(0, z[Math.round(v * (H - 1)) * W + Math.round(u * (W - 1))]);

  const mast = new THREE.Mesh(new THREE.CylinderGeometry(8, 8, 150, 8), new THREE.MeshBasicMaterial({ color: '#16232e' }));
  mast.rotation.x = Math.PI / 2;
  mast.position.set(x, y, ground + 75);
  world.add(mast);

  const canvas = document.createElement('canvas');
  canvas.width = 300; canvas.height = 64;
  const g = canvas.getContext('2d');
  g.fillStyle = 'rgba(16,35,46,.92)'; g.beginPath(); g.roundRect(2, 2, 296, 60, 12); g.fill();
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '600 30px system-ui';
  g.fillText(`${Math.round(last.speed)} kn ${compass(last.dir)} gemessen`, 150, 34);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, sizeAttenuation: false }));
  label.scale.set(0.12, 0.0256, 1);
  label.center.set(0.5, 0);
  label.position.set(x, y, ground + 170);
  label.renderOrder = 15;
  world.add(label);
}
