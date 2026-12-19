import { WIND, blend } from './windfarben.js';

// Messwerte einer Wetterstation, bis 7 Tage zurueck. Offene Daten: Meteotrentino (Torbole), Deutscher
// Wetterdienst ueber Bright Sky, DMI (Rantzausminde), SMHI (Raa), Meteocat und Puertos del Estado (Palamos)
const KN = 1.94384;
const COMPASS = ['N', 'NNO', 'NO', 'ONO', 'O', 'OSO', 'SO', 'SSO', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (d) => COMPASS[Math.round(d / 22.5) % 16];

// station: { code, name }; hours bis 168. Liefert [{ time, speed, gust, dir }] in Knoten, alt nach neu
export async function loadStation(station, hours = 48) {
  if (station.provider === 'dwd') return loadDwd(station, hours);
  if (station.provider === 'dmi') return loadDmiStation(station, hours);
  if (station.provider === 'smhi') return loadSmhi(station, hours);
  if (station.provider === 'meteocat') return loadMeteocat(station, hours);
  if (station.provider === 'portus') return loadPortus(station);
  const url = `https://dati.meteotrentino.it/service.asmx/datiRealtimeUnaStazione?stazione=${station.code}&h=${hours}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Station antwortet nicht (HTTP ${response.status})`);
  const { features } = await response.json();
  const number = (v) => (v === '' || v == null ? null : +v);
  return features.map(({ properties: p }) => {
    const speed = number(p['vvmed(m/s)']), gust = number(p['vvmax(m/s)']), dir = number(p['dvmed(gN)']);
    if (speed === null || dir === null) return null;
    return { time: new Date(`${p.datetime}:00`), speed: speed * KN, gust: gust === null ? null : gust * KN, dir };
  }).filter((r) => r && !Number.isNaN(+r.time)).sort((a, b) => a.time - b.time);
}

// DWD ueber Bright Sky: Stundenwerte (km/h), dazu der juengste 10-Minuten-Wert
async function loadDwd(station, hours) {
  const get = async (path) => {
    const response = await fetch(`https://api.brightsky.dev/${path}`);
    if (!response.ok) throw new Error(`Station antwortet nicht (HTTP ${response.status})`);
    return response.json();
  };
  const now = Date.now(), iso = (t) => new Date(t).toISOString().slice(0, 19);
  const [past, latest] = await Promise.all([
    get(`weather?${station.wmo ? 'wmo' : 'dwd'}_station_id=${station.code}&date=${iso(now - hours * 3600000)}&last_date=${iso(now)}&tz=Etc/UTC`),
    get(`current_weather?${station.wmo ? 'wmo' : 'dwd'}_station_id=${station.code}`).catch(() => null),
  ]);
  const row = (time, speed, dir, gust) => (speed == null || dir == null ? null
    : { time: new Date(time), speed: speed / 1.852, gust: gust == null ? null : gust / 1.852, dir });
  const rows = past.weather.map((w) => row(w.timestamp, w.wind_speed, w.wind_direction, w.wind_gust_speed));
  const w = latest?.weather;
  if (w) rows.push(row(w.timestamp, w.wind_speed_10, w.wind_direction_10, w.wind_gust_speed_10));
  return rows.filter((r) => r && r.time <= now).sort((a, b) => a.time - b.time);
}

// Mehrere Reihen { Zeit -> Wert in m/s bzw. Grad } zu den Zeilen der App zusammensetzen
function combine(speed, dir, gust) {
  return [...speed].filter(([time]) => dir.has(time))
    .map(([time, v]) => ({ time: new Date(time), speed: v * KN, gust: gust.has(time) ? gust.get(time) * KN : null, dir: dir.get(time) }))
    .sort((a, b) => a.time - b.time);
}

// Daenischer Wetterdienst: alle 10 Minuten. Der Dienst antwortet gelegentlich mit 502, dann einmal wiederholen
async function loadDmiStation(station, hours) {
  const since = new Date(Date.now() - hours * 3600000).toISOString().slice(0, 19);
  const series = async (parameter) => {
    const url = `https://opendataapi.dmi.dk/v2/metObs/collections/observation/items?stationId=${station.code}&parameterId=${parameter}&datetime=${since}Z/..&limit=5000`;
    let response = await fetch(url);
    if (!response.ok) response = await fetch(url);
    if (!response.ok) throw new Error(`Station antwortet nicht (HTTP ${response.status})`);
    const { features } = await response.json();
    return new Map(features.map(({ properties: p }) => [Date.parse(p.observed), p.value]));
  };
  return combine(...await Promise.all(['wind_speed', 'wind_dir', 'wind_max'].map(series)));
}

// Schwedischer Wetterdienst: Stundenwerte der letzten Monate (4 Wind, 3 Richtung, 21 Boee)
async function loadSmhi(station, hours) {
  const since = Date.now() - hours * 3600000;
  const series = async (parameter) => {
    const response = await fetch(`https://opendata-download-metobs.smhi.se/api/version/1.0/parameter/${parameter}/station/${station.code}/period/latest-months/data.json`);
    if (!response.ok) throw new Error(`Station antwortet nicht (HTTP ${response.status})`);
    const { value } = await response.json();
    return new Map((value ?? []).filter((v) => v.date >= since).map((v) => [v.date, +v.value]));
  };
  return combine(...await Promise.all([4, 3, 21].map(series)));
}

// Meteocat (Katalonien), offene Daten: halbstuendlich, Wind in 10 m in m/s, Zeiten in UTC
async function loadMeteocat(station, hours) {
  const since = new Date(Date.now() - hours * 3600000).toISOString().slice(0, 19);
  const query = `$where=codi_estacio='${station.code}' and codi_variable in('30','31','50') and data_lectura>'${since}'&$limit=5000`;
  const response = await fetch(`https://analisi.transparenciacatalunya.cat/resource/nzvn-apee.json?${encodeURI(query)}`);
  if (!response.ok) throw new Error(`Station antwortet nicht (HTTP ${response.status})`);
  const series = { 30: new Map(), 31: new Map(), 50: new Map() };
  for (const r of await response.json()) series[r.codi_variable].set(Date.parse(`${r.data_lectura}Z`), +r.valor_lectura);
  return combine(series[30], series[31], series[50]);
}

// Seeboje von Puertos del Estado: Schnittstelle der Portus-Seite (nicht dokumentiert, begrenzt die Abrufe).
// Es kommt nur der letzte Wert.
async function loadPortus(station) {
  const response = await fetch(`https://portus.puertos.es/portussvr/api/lastData/station/${station.code}?locale=es`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '["WIND","WAVE","WATER_TEMP"]' });
  if (!response.ok) throw new Error(`Boje antwortet nicht (HTTP ${response.status})`);
  const { fecha, datos } = await response.json();
  const value = (name) => { const d = datos.find((x) => x.nombreColumna === name || x.paramEseoo === name); return d && !d.averia ? d.valor / d.factor : null; };
  const speed = value('WindSpeed'), dir = value('WindDir');
  if (speed === null || dir === null) return [];
  const height = value('Hm0');
  return [{ time: new Date(`${fecha.slice(0, 19).replace(' ', 'T')}Z`), speed: speed * KN, gust: null, dir,
    wave: height === null ? null : { height, period: value('Tp'), dir: value('MeanDir') }, water: value('WaterTemp') }];
}

// Weitere Messstellen eines Reviers: letzter Wert, bei Landstationen auf Wunsch (hours) mit Stundentabelle.
// Faellt eine aus, bleibt der Rest stehen.
export async function extraLines(stations, zone, hours = 6) {
  const all = await Promise.all(stations.map((s) => loadStation(s, hours).catch(() => null)));
  const html = stations.map((s, i) => {
    const rows = all[i];
    const text = rows ? stationLine(s, rows, zone) : `Station ${s.name} zurzeit nicht erreichbar.`;
    const table = hours > 24 && rows && s.provider !== 'portus' ? `<div class="verlauf">${stationTable(rows, zone)}</div>` : '';
    return `<div class="extra">${text}<br><small>${s.where}, <a href="${s.url}" target="_blank" rel="noopener">${s.credit}</a></small>${table}</div>`;
  }).join('');
  return { html, rows: all };
}

// Was hat sich in der letzten Stunde getan? Mittel der letzten 20 Minuten gegen die Zeit rund eine Stunde davor
export function stationTrend(rows) {
  const last = rows.at(-1);
  if (!last || Date.now() - last.time > 2 * 3600000) return '';
  const mean = (list) => {
    if (!list.length) return null;
    const east = list.reduce((s, r) => s + Math.sin(r.dir * Math.PI / 180), 0), north = list.reduce((s, r) => s + Math.cos(r.dir * Math.PI / 180), 0);
    return { dir: Math.atan2(east, north) * 180 / Math.PI, speed: list.reduce((s, r) => s + r.speed, 0) / list.length };
  };
  const ago = (r) => (last.time - r.time) / 60000;
  const now = mean(rows.filter((r) => ago(r) <= 20)), then = mean(rows.filter((r) => ago(r) >= 45 && ago(r) <= 80));
  if (!now || !then) return '';
  const turn = Math.round((((now.dir - then.dir) % 360) + 540) % 360 - 180), gain = Math.round(now.speed - then.speed);
  const direction = now.speed < 3 || then.speed < 3 ? 'Richtung bei so wenig Wind unsicher'
    : Math.abs(turn) < 8 ? 'Richtung stabil' : `${Math.abs(turn)}° nach ${turn > 0 ? 'rechts' : 'links'} gedreht`;
  const force = Math.abs(gain) < 2 ? 'Stärke gleich' : `${gain > 0 ? '+' : '−'}${Math.abs(gain)} kn`;
  return `Letzte Stunde: ${direction}, ${force}`;
}

const clockFor = (zone) => new Intl.DateTimeFormat('de-DE', { timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit' });

const decimal = (v) => v.toFixed(1).replace('.', ',');
// Nur die Boje misst auch Welle und Wasser
function seaText({ wave, water }) {
  const sea = wave ? `, Welle <b>${decimal(wave.height)} m</b>${wave.period === null ? '' : ` alle ${Math.round(wave.period)} s`}${wave.dir === null ? '' : ` aus ${compass(wave.dir)}`}` : '';
  return sea + (water == null ? '' : `, Wasser ${decimal(water)} °C`);
}

// Kurzfassung der Boje fuer die Kopfzeile der Wetterseite; aelter als 3 Stunden: nichts
export function buoyHead(rows, zone) {
  const last = rows?.at(-1);
  if (!last || Date.now() - last.time > 3 * 3600000) return '';
  const at = new Intl.DateTimeFormat('de-DE', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(last.time);
  return `Boje ${at}: <b>${Math.round(last.speed)} kn ${compass(last.dir)}</b>${last.wave ? `, Welle ${decimal(last.wave.height)} m` : ''}`;
}

// Ein Satz zum letzten Wert; sagt deutlich, wenn er alt ist
export function stationLine(station, rows, zone) {
  const last = rows.at(-1);
  if (!last) return `Station ${station.name}: zurzeit keine Windwerte.`;
  const age = (Date.now() - last.time) / 3600000;
  return `Gemessen in ${station.name}, ${clockFor(zone).format(last.time)} Uhr${age > 2 ? ` (<b>vor ${Math.round(age)} Stunden</b>)` : ''}: `
    + `<b>${Math.round(last.speed)} kn aus ${compass(last.dir)} (${Math.round(last.dir)}°)</b>${last.gust === null ? '' : `, Böen ${Math.round(last.gust)}`}`
    + seaText(last);
}

// Je Stunde ein Wert: Wind im Mittel, staerkste Boee, Richtung als Mittel der Vektoren
export function hourly(rows) {
  const hours = new Map();
  for (const r of rows) {
    const key = Math.floor(r.time / 3600000);          // alles, was in dieser Stunde gemessen wurde
    if (!hours.has(key)) hours.set(key, []);
    hours.get(key).push(r);
  }
  return [...hours].map(([key, list]) => {
    const east = list.reduce((s, r) => s + Math.sin(r.dir * Math.PI / 180), 0), north = list.reduce((s, r) => s + Math.cos(r.dir * Math.PI / 180), 0);
    const gusts = list.map((r) => r.gust).filter((g) => g !== null);
    return {
      time: key * 3600000, speed: list.reduce((s, r) => s + r.speed, 0) / list.length,
      gust: gusts.length ? Math.max(...gusts) : null, dir: (Math.atan2(east, north) * 180 / Math.PI + 360) % 360,
    };
  });
}

// Stundentabelle wie bei der Vorhersage, neueste Werte rechts
export function stationTable(rows, zone) {
  const list = hourly(rows);
  if (!list.length) return '';
  const hour = new Intl.DateTimeFormat('de-DE', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' });
  const day = new Intl.DateTimeFormat('de-DE', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'numeric' });
  // helle Toene auf Rot und Violett, damit schwarze Zahlen lesbar bleiben
  const tint = (v) => `rgb(${blend(WIND, v).map((c) => Math.round(c + (255 - c) * Math.min(0.45, Math.max(0, v - 20) / 20)))})`;
  const value = (v) => (v === null ? '<td>–</td>' : `<td style="background:${tint(v)};color:#000">${Math.round(v)}</td>`);
  // Wochentag alle 6 Spalten wiederholen, damit er beim Verschieben immer zu sehen ist (von rechts aus gezaehlt)
  const days = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const key = day.format(list[i].time);
    if (days[0]?.key === key && days[0].count < 6) days[0].count++; else days.unshift({ key, count: 1 });
  }
  const row = (label, cell, css = '') => `<tr class="${css}"><th>${label}</th>${list.map(cell).join('')}</tr>`;
  return `<table class="mess">
    <tr class="tag"><th></th>${days.map((d) => `<td colspan="${d.count}"><span>${d.count > 2 ? d.key : ''}</span></td>`).join('')}</tr>
    ${row('Uhr', (r) => `<td>${parseInt(hour.format(r.time), 10)}</td>`, 'uhr')}
    ${row('Wind kn', (r) => value(r.speed))}
    ${row('Böen kn', (r) => value(r.gust))}
    ${row('aus', (r) => `<td class="pfeil"><i style="transform:rotate(${Math.round(r.dir)}deg)">↓</i></td>`)}
    ${row('Grad', (r) => `<td>${Math.round(r.dir)}</td>`, 'grad')}
  </table>`;
}
