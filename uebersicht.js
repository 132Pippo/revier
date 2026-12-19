// Startseite: Wettermodelle als Diagramm und Stundentabelle, dazu Welle und Stroemung (Palamos)
import { loadRadar, loadForecast } from './icatmar.js';
import { WIND, blend } from './windfarben.js';
import { weather, onResume } from './wetter.js';
import { modelBoxes } from './modellinfo.js';
import { loadStation, stationLine, stationTable, stationTrend, hourly, extraLines, buoyHead } from './station.js';
import { initRevierwahl } from './revierwahl.js';
import { loadDmi } from './dmi.js';
import { keepOffline } from './offline.js';
import { storm, summary, dayWarning, WET } from './gewitter.js';
import { initBriefing } from './briefing.js';

const $ = (id) => document.getElementById(id);
const PLACE = {                       // Abfragepunkt auf dem Wasser
  palamos: { lat: 41.835, lon: 3.140, cell: 'sea', marine: [41.80, 3.23], current: true },
  rantzausminde: { lat: 55.022, lon: 10.52, cell: 'sea', marine: [55.015, 10.52] },
  raa: { lat: 56.0, lon: 12.70, cell: 'sea', marine: [56.0, 12.70] },
  warnemuende: { lat: 54.22, lon: 12.07, cell: 'sea', marine: [54.22, 12.07] },
  duemmer: { lat: 52.515, lon: 8.335, cell: 'nearest', marine: null },
  steinhude: { lat: 52.470, lon: 9.330, cell: 'nearest', marine: null },
  zwischenahn: { lat: 53.199, lon: 8.016, cell: 'nearest', marine: null },
  aarhus: { lat: 56.165, lon: 10.29, cell: 'sea', marine: [56.165, 10.29] },
  haltern: { lat: 51.746, lon: 7.225, cell: 'nearest', marine: null },
  gluecksburg: { lat: 54.85, lon: 9.53, cell: 'sea', marine: null },
  baldeney: { lat: 51.397, lon: 7.04, cell: 'nearest', marine: null },
  schwerin_innen: { lat: 53.645, lon: 11.47, cell: 'nearest', marine: null },
  sorpesee: { lat: 51.3366, lon: 7.9505, cell: 'nearest', marine: null },
  douarnenez: { lat: 48.12, lon: -4.32, cell: 'sea', marine: [48.125, -4.33] },
  torbole: { lat: 45.858, lon: 10.866, cell: 'nearest', marine: null, fineOnly: true },   // enges Tal: grobe Modelle sehen es nicht
};
// zusaetzlich zu den feinen Modellen des Reviers: Modelle, die weiter als eine Woche reichen
const LONG = [{ id: 'gfs_seamless', name: 'GFS', grid: '13 km', color: '#d64545' }, { id: 'icon_global', name: 'ICON glob.', grid: '13 km', color: '#7c4dff' }];
const COMPASS = ['N', 'NNO', 'NO', 'ONO', 'O', 'OSO', 'SO', 'SSO', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const MPM = 1852 / 60;                // kn -> m/min
const TEMP = [[-5, [122, 170, 230]], [5, [172, 214, 224]], [12, [245, 224, 112]], [20, [245, 192, 78]], [28, [238, 138, 74]], [36, [214, 80, 72]]];

const color = (stops, v) => `rgb(${blend(stops, v)})`;
const fixed = (v) => (Math.abs(v) < 10 ? v.toFixed(1).replace('.', ',') : String(Math.round(v)));
const arrow = (deg, glyph = '↓') => `<i style="transform:rotate(${Math.round(deg)}deg)">${glyph}</i>`;

const state = { model: -1, step: 1, selected: 0 };
let site, models, fmt, data = null, times = [], cols = [], radar = [], flow = [], stand = null;
let measuredFlow = '', dmiFlow = false;
let measured = new Map(), latest = '';        // Station: Stundenwerte (Schluessel = Stunde) und Satz zum letzten Wert
let stationRows = [];

async function load() {
  const place = PLACE[site.id];
  const query = new URLSearchParams({
    latitude: place.lat, longitude: place.lon, models: models.map((m) => m.id).join(','),
    hourly: 'wind_speed_10m,wind_gusts_10m,wind_direction_10m,temperature_2m,precipitation,cloud_cover,weather_code,cape',
    wind_speed_unit: 'kn', timeformat: 'unixtime', forecast_days: 10, cell_selection: place.cell, ...(site.station ? { past_days: 1 } : {}),
  });
  stand = await weather(`https://api.open-meteo.com/v1/forecast?${query}`);
  const answer = stand.json;
  // mit Station auch die vergangenen 12 Stunden zeigen, zum Vergleich mit der Messung
  const now = Date.now() / 1000, first = Math.max(0, answer.hourly.time.findIndex((t) => t > now - (site.station ? 12 : 1) * 3600));
  times = answer.hourly.time.slice(first);
  const series = (name, id) => (answer.hourly[`${name}_${id}`] ?? []).slice(first);
  data = {
    models: models.map((m) => ({
      speed: series('wind_speed_10m', m.id), gust: series('wind_gusts_10m', m.id), dir: series('wind_direction_10m', m.id),
      temp: series('temperature_2m', m.id), rain: series('precipitation', m.id), cloud: series('cloud_cover', m.id), code: series('weather_code', m.id), cape: series('cape', m.id),
    })),
    wave: null,
  };
  // nach der letzten Stunde, fuer die irgendein Modell Wind hat, nichts Leeres anhaengen (Torbole: gut 3 Tage)
  const end = times.findLastIndex((_, i) => data.models.some((m) => m.speed[i] != null)) + 1;
  times = times.slice(0, end);
  for (const m of data.models) for (const key of Object.keys(m)) m[key] = m[key].slice(0, end);
  if (place.marine) {                 // Welle und Stroemung duerfen fehlen, ohne dass die Seite leer bleibt
    const [lat, lon] = place.marine;
    weather(`https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}&hourly=wave_height,wave_direction,wave_period&timeformat=unixtime&forecast_days=10`)
      .then(({ json: sea }) => {
        const at = new Map(sea.hourly.time.map((t, i) => [t, i]));
        data.wave = times.map((t) => {
          const i = at.get(t);
          return i == null || sea.hourly.wave_height[i] == null ? null
            : { height: sea.hourly.wave_height[i], dir: sea.hourly.wave_direction[i], period: sea.hourly.wave_period[i] };
        });
        render();
      }).catch((e) => console.warn(e));
    // Warnemuende: Stroemungsprognose des DMI an der Bezugsstelle
    fetch(`data/${site.id}/current.json`).then((r) => (r.ok ? r.json() : null))
      .then((index) => index?.forecast && loadDmi(index.forecast.point).then((f) => { flow = f; dmiFlow = true; render(); credit(); }))
      .catch((e) => console.warn(e));
    if (place.current) {              // Radar und Meeresmodell gibt es nur fuer Palamos
      loadRadar().then((r) => { radar = r; headline(); }).catch((e) => console.warn(e));
      loadForecast().then((f) => { flow = f; render(); credit(); }).catch((e) => console.warn(e));
    }
  }
}

// ---------------------------------------------------------------- Zeile ueber der Tabelle
// Letzte Radarmessung der Stroemung, steht beim grossen Wert
function headline() {
  const last = radar.at(-1);
  // ist die Messung nicht von heute, muss der Tag dabeistehen
  const stamp = last && (dayOf(last.time / 1000) === dayOf(Date.now() / 1000) ? fmt.hm : fmt.short);
  measuredFlow = last ? `Strom gemessen ${stamp.format(last.time)}: <b>${Math.round(last.speed * MPM)} m/min nach ${COMPASS[Math.round(last.dir / 22.5) % 16]}</b>` : '';
  if (cols.length) glance(cols[state.selected]);
}

// ---------------------------------------------------------------- Tabelle
const shown = () => (state.model < 0 ? models.map((_, i) => i) : [state.model]);
const hourOf = (t) => +fmt.hour.formatToParts(t * 1000).find((p) => p.type === 'hour').value;
const dayOf = (t) => fmt.date.format(t * 1000);

function row(label, cell) {
  return `<tr><th>${label}</th>${cols.map((i, c) => {
    const { html, bg, cls } = cell(i);
    const night = hourOf(times[i]) < 8 || hourOf(times[i]) >= 18;
    const style = bg ? ` style="background:${bg}"` : '';
    return `<td data-c="${c}" class="${cls ?? ''}${night && !bg ? ' night' : ''}"${style}>${html}</td>`;
  }).join('')}</tr>`;
}
const section = (title) => `<tr class="sec"><th></th><td colspan="${cols.length}"><span>${title}</span></td></tr>`;
const none = { html: '–', cls: 'none' };
const sky = (cloud) => (cloud == null ? '' : cloud < 25 ? '☀' : cloud < 70 ? '⛅' : '☁');
const rainColor = (rain) => `rgb(${rain > 2 ? '52,110,220' : '120,175,240'})`;
const name = (m) => `<span class="dot" style="background:${models[m].color}"></span>${models[m].short}`;

function body() {
  const list = shown(), single = state.model >= 0, d = data.models;
  // Zahlen immer schwarz; damit sie auf Rot und Violett lesbar bleiben, werden diese Felder etwas aufgehellt
  const light = (v) => Math.min(0.45, Math.max(0, v - 20) / 20);
  const tint = (v) => `rgb(${blend(WIND, v).map((c) => Math.round(c + (255 - c) * light(v)))})`;
  const wind = (v) => (v == null ? none : { html: fixed(v), bg: tint(v), cls: 'val' });
  // Im Vergleich: oben der Wind, darunter die Boee, jede Haelfte in ihrer eigenen Windfarbe
  const gusty = (v, g) => (v == null || g == null ? wind(v)
    : { html: `${fixed(v)}<span>${fixed(g)}</span>`, bg: `linear-gradient(${tint(v)} 55%, ${tint(g)} 55%)`, cls: 'val zwei' });
  // zuerst eine Zeile Wetter: Gewitter und Regen sollen ohne Scrollen zu sehen sein
  let out = row('Wetter', (i) => {
    const s = summary(list.map((m) => d[m]), i);
    if (!s.models) return none;
    if (s.storms) return { html: '⚡', cls: 'val gewitter' };
    if (s.likely) return { html: fixed(s.rain), bg: rainColor(s.rain), cls: 'val' };
    if (s.wet) return { html: `${sky(s.cloud)}<sup>💧</sup>` };
    return { html: sky(s.cloud) };
  });
  out += section(single ? 'Wind in Knoten' : 'Wind und Böen in Knoten');
  const past = (i) => measured.get(Math.floor(times[i] / 3600));
  const station = (label, cell) => (measured.size ? row(label, (i) => { const m = past(i); return m ? cell(m) : { html: '' }; }).replace('<tr>', '<tr class="mess">') : '');
  out += station('gemessen', (m) => (single ? wind(m.speed) : gusty(m.speed, m.gust)));
  if (single) {
    out += row('Wind', (i) => wind(d[state.model].speed[i]));
    out += row('Böen', (i) => wind(d[state.model].gust[i]));
    out += row('aus', (i) => (d[state.model].dir[i] == null ? none : { html: arrow(d[state.model].dir[i]) }));
    out += row('Grad', (i) => (d[state.model].dir[i] == null ? none : { html: `<small>${Math.round(d[state.model].dir[i])}°</small>` }));
  } else {
    for (const m of list) out += row(name(m), (i) => gusty(d[m].speed[i], d[m].gust[i]));
    out += section('Windrichtung');
    out += station('gemessen', (m) => ({ html: arrow(m.dir) }));
    for (const m of list) out += row(name(m), (i) => (d[m].dir[i] == null ? none : { html: arrow(d[m].dir[i]) }));
  }
  out += section('Temperatur °C');
  for (const m of list) out += row(name(m), (i) => (d[m].temp[i] == null ? none : { html: `${Math.round(d[m].temp[i])}°`, bg: color(TEMP, d[m].temp[i]), cls: 'val' }));
  out += section('Regen mm/h · Wolken');
  for (const m of list) {
    out += row(name(m), (i) => {
      const rain = d[m].rain[i], cloud = d[m].cloud[i];
      if (rain == null && cloud == null) return none;
      if (storm(d[m], i)) return { html: '⚡', cls: 'val gewitter' };
      return rain >= WET ? { html: fixed(rain), bg: rainColor(rain), cls: 'val' } : { html: sky(cloud) || '0' };
    });
  }
  if (PLACE[site.id].marine) {
    out += section('Meer');
    out += row('Welle m', (i) => (data.wave?.[i] ? { html: fixed(data.wave[i].height) } : none));
    out += row('Welle aus', (i) => (data.wave?.[i] ? { html: arrow(data.wave[i].dir) } : none));
    if (!flow.length) return out;
    const at = (i) => flow.find((f) => Math.abs(f.time / 1000 - times[i]) <= 1800);
    out += row(flow.fallback ? 'Strom grob' : 'Strom m/min', (i) => { const f = at(i); return f ? { html: String(Math.round(f.speed * MPM)), bg: '#6ea8dc', cls: 'val' } : none; });
    out += row('Strom nach', (i) => { const f = at(i); return f ? { html: arrow(f.dir, '↑') } : none; });
  }
  return out;
}

// ---------------------------------------------------------------- Diagramm
const CH = innerWidth < 700 ? 130 : 200, TOP = 12, BOTTOM = 8;
let yMax = 20;
function chart() {
  const W = columnWidth(), width = cols.length * W, d = data.models;
  const lines = state.model < 0
    ? models.map((m, i) => ({ values: d[i].speed, color: m.color, width: 2 }))
    : [{ values: d[state.model].gust, color: models[state.model].color, width: 1.5, dash: '4 3' }, { values: d[state.model].speed, color: models[state.model].color, width: 3, area: true }];
  yMax = Math.max(20, Math.ceil(Math.max(0, ...lines.flatMap((l) => cols.map((i) => l.values[i] ?? 0))) / 10) * 10);
  const x = (c) => c * W + W / 2, y = (v) => TOP + (1 - v / yMax) * (CH - TOP - BOTTOM);
  let svg = '';
  for (let v = 0; v <= yMax; v += 10) svg += `<line x1="0" x2="${width}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(--line)"/>`;
  for (const l of lines) {
    let path = '', pen = false, from = null, to = null;
    cols.forEach((i, c) => {
      const v = l.values[i];
      if (v == null) { pen = false; return; }
      path += `${pen ? 'L' : 'M'}${x(c)} ${y(v).toFixed(1)}`;
      pen = true; from ??= c; to = c;
    });
    if (l.area && path) svg += `<path d="${path}L${x(to)} ${y(0)}L${x(from)} ${y(0)}Z" fill="${l.color}" opacity=".25"/>`;
    svg += `<path d="${path}" fill="none" stroke="${l.color}" stroke-width="${l.width}" ${l.dash ? `stroke-dasharray="${l.dash}"` : ''}/>`;
  }
  svg += `<line id="cursor" y1="0" y2="${CH}" style="stroke:var(--dim)"/><g id="points"></g>`;
  return `<svg width="${width}" height="${CH}">${svg}</svg>`;
}
const axis = () => `<svg width="30" height="${CH}">${Array.from({ length: yMax / 10 + 1 }, (_, k) => `<text x="0" y="${TOP + (1 - k * 10 / yMax) * (CH - TOP - BOTTOM) + 4}">${k * 10}</text>`).join('')}<text x="0" y="${TOP + (1 - 5 / yMax) * (CH - TOP - BOTTOM) + 4}">kn</text></svg>`;
const columnWidth = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--w'));
const headWidth = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--head'));

// ---------------------------------------------------------------- Aufbau
function render() {
  $('briefing').dispatchEvent(new Event('neu'));   // Strom und Messwerte kommen oft spaeter
  const scroll = $('scroll'), keep = { left: scroll.scrollLeft, top: scroll.scrollTop };
  const last = times.reduce((n, _, i) => (shown().some((m) => data.models[m].speed[i] != null) ? i : n), 0);
  cols = [];
  for (let i = 0; i <= last; i++) if (state.step === 1 || hourOf(times[i]) % state.step === 0) cols.push(i);
  state.selected = Math.min(state.selected, cols.length - 1);

  const days = [];
  cols.forEach((i) => {
    const key = dayOf(times[i]);
    if (days.at(-1)?.key === key) days.at(-1).count++; else days.push({ key, count: 1, time: times[i] });
  });
  const W = columnWidth(), head = headWidth(), graph = chart();
  scroll.innerHTML = `<table style="width:${head + cols.length * W}px"><colgroup><col style="width:${head}px">${`<col style="width:${W}px">`.repeat(cols.length)}</colgroup>
    <thead><tr><th><button type="button" id="step" title="Zeitschritt umschalten">${state.step} h</button></th>${days.map((d) => `<td class="day" colspan="${d.count}"><span>${fmt.long.format(d.time * 1000)}</span></td>`).join('')}</tr>
    <tr><th></th>${cols.map((i, c) => `<td data-c="${c}">${hourOf(times[i])}</td>`).join('')}</tr></thead>
    <tbody><tr><th style="vertical-align:top">${axis()}</th><td id="chartCell" colspan="${cols.length}">${graph}</td></tr>${body()}</tbody></table>`;
  scroll.scrollLeft = keep.left;
  scroll.scrollTop = keep.top;
  $('step').onclick = () => {
    const time = times[cols[state.selected]];
    state.step = state.step === 1 ? 3 : 1;
    render();
    jump(Math.max(0, cols.findIndex((i) => times[i] >= time)));
  };

  $('days').innerHTML = '';
  let column = 0;
  for (const d of days) {
    const button = document.createElement('button'), start = column;
    const weekday = fmt.weekday.format(d.time * 1000).replace('.', '');
    button.type = 'button';
    button.className = /^(Sa|So)/.test(weekday) ? 'weekend' : '';
    const warning = warningFor(d.time);
    const wind = dayWind(d.time);
    // Gewitter zaehlt den ganzen Tag, der Schirm nur Regen in der Zeit, die auch beim Wind steht
    const sign = warning?.storm ? ' ⚡' : wind && dayWarning(data.models, wind.hours) ? ' ☔' : '';
    button.title = [wind && `${wind.from === wind.to ? wind.from : `${wind.from}–${wind.to}`} Uhr: ${wind.range} kn`, warning?.text].filter(Boolean).join(' · ');
    button.innerHTML = `${weekday}<span>${fmt.dayNumber.format(d.time * 1000).replace('.', '')}</span>`
      + (wind ? `<b style="background:${color(WIND, wind.mean)}">${wind.range}</b>` : '')
      + `<em>${wind ? (wind.dir == null ? '↻' : arrow(wind.dir)) : ''}${sign}</em>`;
    button.dataset.from = start;
    button.onclick = () => jump(atClock(start, d.count));
    $('days').appendChild(button);
    column += d.count;
  }
  select(state.selected);
}

function select(c) {
  if (!data || !cols.length) return;
  state.selected = Math.max(0, Math.min(cols.length - 1, c));
  const i = cols[state.selected], W = columnWidth();
  for (const el of document.querySelectorAll('#scroll .on')) el.classList.remove('on');
  for (const el of document.querySelectorAll(`#scroll [data-c="${state.selected}"]`)) el.classList.add('on');

  const x = state.selected * W + W / 2;
  $('cursor').setAttribute('x1', x);
  $('cursor').setAttribute('x2', x);
  const here = shown().map((m) => ({ m, v: data.models[m].speed[i], g: data.models[m].gust[i], d: data.models[m].dir[i] }))
    .filter((e) => e.v != null).sort((a, b) => b.v - a.v);
  $('points').innerHTML = here.map((e) => `<circle cx="${x}" cy="${TOP + (1 - e.v / yMax) * (CH - TOP - BOTTOM)}" r="4" fill="${models[e.m].color}"/>`).join('');
  // Legende ueber dem Diagramm: im Vergleich je Modell der Wert zur gewaehlten Zeit
  $('key').innerHTML = state.model < 0
    ? here.map((e) => `<span><span class="dot" style="background:${models[e.m].color}"></span>${models[e.m].short} <b>${Math.round(e.v)}</b>${e.g == null ? '' : `/${Math.round(e.g)}`}</span>`).join('')
    : `<span style="color:${models[state.model].color}">▬ Wind</span><span style="color:${models[state.model].color}">┄ Böen</span>`;

  for (const b of $('days').children) {
    const from = +b.dataset.from, next = b.nextElementSibling ? +b.nextElementSibling.dataset.from : cols.length;
    const on = state.selected >= from && state.selected < next;
    if (on && b.getAttribute('aria-pressed') !== 'true') b.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    b.setAttribute('aria-pressed', String(on));
  }
  glance(i);
  const time = times[i], link = `karte.html?site=${site.id}&t=${time}`;
  const far = time > Date.now() / 1000 + 6.5 * 86400;
  $('open3d').href = far ? `karte.html?site=${site.id}` : link;
  $('open3d').title = far ? 'Die 3D-Karte reicht 7 Tage' : `3D-Karte für ${fmt.short.format(time * 1000)}`;
}

// Gewitter oder Regen am Tag von "time", aus allen Modellen; heute nur, was noch kommt
function warningFor(time) {
  const day = dayOf(time), from = Date.now() / 1000 - 3600;
  const hours = times.map((t, i) => ({ t, i })).filter(({ t }) => t > from && dayOf(t) === day).map(({ t, i }) => ({ i, hour: hourOf(t) }));
  return dayWarning(data.models, hours);
}

// Tagesueberblick fuer die Knoepfe: Wind von 10 bis 18 Uhr (je Stunde das mittlere Modell), vorherrschende Richtung.
// Heute zaehlt nur, was noch kommt; ist der Segeltag schon vorbei, der Rest des Abends.
function dayWind(time) {
  const day = dayOf(time), from = Date.now() / 1000 - 3600;
  const ahead = times.map((t, i) => ({ t, i, hour: hourOf(t) })).filter((h) => h.t > from && dayOf(h.t) === day);
  let hours = ahead.filter((h) => h.hour >= 10 && h.hour <= 18);
  if (!hours.length && day === dayOf(Date.now() / 1000)) hours = ahead;
  const speeds = [], used = [];     // used: die Stunden, fuer die es Werte gibt
  let east = 0, north = 0, count = 0;
  for (const h of hours) {
    const here = data.models.map((m) => m.speed[h.i]).filter((v) => v != null).sort((a, b) => a - b);
    if (!here.length) continue;
    speeds.push((here[(here.length - 1) >> 1] + here[here.length >> 1]) / 2);
    used.push(h);
    for (const m of data.models) {
      if (m.dir[h.i] == null) continue;
      east += Math.sin(m.dir[h.i] * Math.PI / 180);
      north += Math.cos(m.dir[h.i] * Math.PI / 180);
      count++;
    }
  }
  if (!speeds.length) return null;
  const low = Math.round(Math.min(...speeds)), high = Math.round(Math.max(...speeds));
  // dreht der Wind stark oder sind die Modelle weit auseinander, gibt es keine vorherrschende Richtung
  const steady = count && Math.hypot(east, north) / count > 0.6;
  return {
    range: low === high ? `${low}` : `${low}–${high}`, mean: speeds.reduce((s, v) => s + v, 0) / speeds.length,
    dir: steady ? (Math.atan2(east, north) * 180 / Math.PI + 360) % 360 : null, from: used[0].hour, to: used.at(-1).hour, hours: used,
  };
}

// Auf einen Blick: alles Wichtige zum gewaehlten Zeitpunkt
function glance(i) {
  const d = data.models, time = times[i];
  const m = state.model >= 0 ? state.model : models.findIndex((_, k) => d[k].speed[i] != null);
  const box = $('glance');
  box.hidden = m < 0 || d[m].speed[i] == null;
  if (box.hidden) return;
  const speed = d[m].speed[i], gust = d[m].gust[i], dir = d[m].dir[i];
  const fine = models.map((x, k) => (x.fine && d[k].speed[i] != null ? { v: d[k].speed[i], d: d[k].dir[i] } : null)).filter(Boolean);
  let agree = '';
  if (fine.length > 1) {
    const dv = Math.max(...fine.map((f) => f.v)) - Math.min(...fine.map((f) => f.v));
    const dd = Math.max(...fine.flatMap((a) => fine.map((b) => Math.abs(((a.d - b.d + 540) % 360) - 180))));
    agree = Math.max(...fine.map((f) => f.v)) < 4 ? 'Schwachwind, Richtung unsicher'
      : dv <= 3 && dd <= 20 ? '✔ Modelle einig' : dv <= 6 && dd <= 45 ? '◐ Modelle teilweise einig' : '✖ Modelle uneinig';
  }
  const wave = data.wave?.[i], stream = flow.find((f) => Math.abs(f.time / 1000 - time) <= 1800);
  const facts = [agree, wave && `Welle ${fixed(wave.height)} m`,
    stream && `Strom ${Math.round(stream.speed * MPM)} m/min nach ${COMPASS[Math.round(stream.dir / 22.5) % 16]}${flow.fallback ? ' (grobes Ersatzmodell)' : ''}`].filter(Boolean);
  const warning = warningFor(time);
  box.innerHTML = `<button type="button" class="brief">Briefing ›</button><div class="when">${site.name} · ${fmt.short.format(time * 1000)} · ${models[m].short}</div>
    ${warning ? `<div class="alarm${warning.storm ? ' gewitter' : ''}">${warning.text}</div>` : ''}
    <div class="main"><span class="kn" style="background:${color(WIND, speed)}">${Math.round(speed)} kn</span>
      <span class="dir">${dir == null ? '' : `${arrow(dir)} ${COMPASS[Math.round(dir / 22.5) % 16]} ${Math.round(dir)}°`}</span>
      <span>${gust == null ? '' : `Böen ${Math.round(gust)}`}</span></div>
    <div class="facts">${facts.map((f) => `<span>${f}</span>`).join('')}</div>
    ${measuredFlow ? `<div class="facts"><span>${measuredFlow}</span></div>` : ''}
    ${latest ? `<div class="facts"><span>${latest}</span></div>` : ''}`;
}

// Zeitpunkte passend zur Uhr: heute der naechstgelegene, an anderen Tagen dieselbe Uhrzeit wie jetzt
const closest = (list, distance) => list.reduce((best, c) => (distance(c) < distance(best) ? c : best), list[0]);
const toNow = () => closest(cols.map((_, c) => c), (c) => Math.abs(times[cols[c]] - Date.now() / 1000));
function atClock(start, count) {
  const day = Array.from({ length: count }, (_, k) => start + k);
  if (dayOf(times[cols[start]]) === dayOf(Date.now() / 1000)) return toNow();
  const hour = hourOf(Math.round(Date.now() / 3600000) * 3600);
  return closest(day, (c) => Math.abs(hourOf(times[cols[c]]) - hour));
}

// Beim seitlichen Scrollen wandert die Auswahl mit und bleibt an derselben Stelle auf dem Bildschirm.
// "offset" ist ihr Abstand in Spalten vom linken Rand; hoch und runter scrollen aendert nichts an der Zeit.
let offset = 0, lastLeft = 0, hold = 0;
const firstColumn = () => Math.round($('scroll').scrollLeft / columnWidth());
// Antippen waehlt eine Zeit und merkt sich, wo sie steht
function pick(c) {
  select(c);
  offset = state.selected - firstColumn();
}
// mit Station steht der gewaehlte Zeitpunkt nicht ganz links: davor bleiben die gemessenen Stunden zu sehen
const lead = () => (site?.station ? (innerWidth < 700 ? 2 : 6) : 0);
// Spalte an den linken Rand holen; dabei nicht vom Scroll-Ereignis ueberschreiben lassen
function jump(c) {
  hold = Date.now() + 400;
  $('scroll').scrollLeft = Math.max(0, c - lead()) * columnWidth();
  lastLeft = $('scroll').scrollLeft;
  pick(c);
}
$('scroll').addEventListener('scroll', () => {
  const left = $('scroll').scrollLeft;
  if (Math.abs(left - lastLeft) < 1) return;   // nur hoch oder runter
  lastLeft = left;
  if (Date.now() < hold) return;
  const c = firstColumn() + offset;
  if (c !== state.selected) select(c);
}, { passive: true });
$('scroll').addEventListener('click', (e) => {
  const chartCell = e.target.closest('#chartCell');
  if (chartCell) { pick(Math.floor((e.clientX - chartCell.getBoundingClientRect().left) / columnWidth())); return; }
  const cell = e.target.closest('[data-c]');
  if (cell) pick(+cell.dataset.c);
});

// Feste Hinweise aus einem ganzen Jahr (scripts/11_modellhinweise.py), nicht aus den letzten Tagen
let yearNote = Promise.resolve('');
async function loadYearNote() {
  const response = await fetch('data/modellhinweise.json');
  const note = response.ok ? (await response.json())[site.id] : null;
  if (!note) return '';
  const month = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('de-DE', { month: 'short', year: 'numeric' });
  return `<div class="jahr"><b>Modelle im Jahresvergleich</b> (${month(note.von)} bis ${month(note.bis)}, April bis Oktober tagsüber)
    <ul>${note.saetze.map((s) => `<li>${s}</li>`).join('')}</ul>
    <small>Station ${note.station} an Land, auf dem Wasser kann es anders sein. Verglichen mit den ersten Stunden jedes Modelllaufs; für Tage im Voraus ist die Abweichung größer.</small></div>`;
}

// Verlaufstabellen ans rechte Ende schieben (neueste Werte)
const newestFirst = (box) => box.querySelectorAll('#stationTable, .verlauf').forEach((t) => { t.scrollLeft = t.scrollWidth; });

// Messwerte der Station: letzter Wert, Verlauf zum Aufklappen
async function showStation() {
  const box = $('station');
  box.hidden = false;
  box.textContent = `Lade Station ${site.station.name} …`;
  try {
    const rows = await loadStation(site.station, 168);
    const last = rows.at(-1);
    stationRows = rows;
    latest = !last || Date.now() - last.time > 2 * 3600000 ? stationLine(site.station, rows, site.timezone)
      : `Gemessen ${fmt.hm.format(last.time)}: <b>${Math.round(last.speed)} kn ${COMPASS[Math.round(last.dir / 22.5) % 16]}</b>${last.gust === null ? '' : `, Böen ${Math.round(last.gust)}`}</span><span>${stationTrend(rows).replace('Letzte Stunde: ', '1 h: ')}`;
    measured = new Map(hourly(rows).map((r) => [r.time / 3600000, r]));
    if (data) render();
    const note = await yearNote;
    box.innerHTML = `<details><summary>${note ? 'Messverlauf und Modelle im Jahresvergleich' : site.station_extra ? 'Gemessen: Verlauf und weitere Messstellen' : 'Verlauf (gemessen, 7 Tage)'}</summary>
        ${note}
        ${site.station_extra ? `<b>${site.station.name}</b>` : ''}
        <div id="stationTable">${stationTable(rows, site.timezone)}</div>
        <small>Stundenwerte, neueste rechts; für ältere nach rechts wischen. ${site.station.where ?? 'Station am Ufer'}: <a href="${site.station.url}">${site.station.credit}</a>.</small>
        <div class="extras"></div>
      </details>`;
    if (site.station_extra) extraLines(site.station_extra, site.timezone, 168).then(({ html, rows: more }) => {
      const extras = box.querySelector('.extras');
      extras.innerHTML = html;
      newestFirst(box);
      const buoy = buoyHead(more[site.station_extra.findIndex((s) => s.provider === 'portus')], site.timezone);
      if (buoy) { latest = latest ? `${latest}</span><span>${buoy}` : buoy; headline(); }
    });
    // beim Aufklappen die neuesten Werte zeigen
    box.querySelector('details').ontoggle = () => newestFirst(box);
  } catch (e) {
    console.warn(e);
    box.textContent = `Station ${site.station.name} zurzeit nicht erreichbar.`;
    latest = '';
  }
}

// Am Rechner steht die Modellwahl oben in der Werkzeugleiste, am Handy links neben den Tagen
const wide = matchMedia('(min-width: 900px)');
const placeModels = () => (wide.matches ? $('about').before($('models')) : $('bar').prepend($('models')));
wide.addEventListener('change', placeModels);
placeModels();

async function main() {
  const { sites } = await (await fetch('data/sites.json', { cache: 'no-cache' })).json();
  let saved = null;
  try { saved = localStorage.getItem('revier'); } catch { /* ohne Speicher weiter */ }
  try { localStorage.setItem('revierNamen', JSON.stringify(Object.fromEntries(sites.map((s) => [s.id, s.name])))); } catch { /* egal */ }
  const wanted = new URLSearchParams(location.search).get('site') || saved;
  site = sites.find((s) => s.id === wanted) ?? sites.find((s) => s.id === 'palamos') ?? sites[0];
  try { localStorage.setItem('revier', site.id); } catch { /* egal */ }
  document.title = `Revieranalyse – ${site.name}`;
  keepOffline(site.id, (ok) => { $('offline').hidden = !ok; });
  models = [...site.models, ...(PLACE[site.id].fineOnly ? [] : LONG)].map((m) => ({ ...m, short: m.name.replace(' HD', '').replace('HARMONIE ', 'HAR ') }));

  const format = (options) => new Intl.DateTimeFormat('de-DE', { timeZone: site.timezone, ...options });
  fmt = {
    hour: format({ hour: 'numeric', hourCycle: 'h23' }), hm: format({ hour: '2-digit', minute: '2-digit' }),
    date: format({ year: 'numeric', month: '2-digit', day: '2-digit' }), long: format({ weekday: 'short', day: 'numeric', month: 'short' }),
    weekday: format({ weekday: 'short' }), dayNumber: format({ day: '2-digit' }), short: format({ weekday: 'short', hour: '2-digit', minute: '2-digit' }),
  };

  initRevierwahl($('sites'), sites, site, (s) => { location.search = `?site=${s.id}`; });
  for (const m of [-1, ...models.map((_, i) => i)]) $('models').add(new Option(m < 0 ? 'Vergleich' : models[m].short, m));
  $('models').value = String(state.model);
  $('models').onchange = () => {
    state.model = Number($('models').value);
    if (data) render();
  };

  // im Modellvergleich alle Boxen, sonst die des gewaehlten Modells
  $('about').onclick = () => {
    $('infoText').innerHTML = modelBoxes(site.id, site.name, state.model < 0 ? models : [models[state.model]]);
    yearNote.then((note) => $('infoText').insertAdjacentHTML('afterbegin', note));
    $('info').showModal();
    $('info').scrollTop = 0;
  };
  $('info').onclick = (e) => { if (e.target === $('info')) $('info').close(); };

  const openBriefing = initBriefing($('briefing'), () => data && { site, place: PLACE[site.id], models, data, times, fmt, flow, measured, stationRows, hourOf, dayOf, at: stand.at });
  $('glance').addEventListener('click', (e) => { if (e.target.closest('.brief')) openBriefing(); });

  yearNote = loadYearNote().catch((e) => { console.warn(e); return ''; });
  if (site.station) showStation();           // Messwerte kommen auch, wenn die Vorhersage ausfaellt

  await refresh();
  // nach laengerer Pause: Vorhersage, Station und Stroemung neu holen und wieder auf "jetzt" stellen
  onResume(() => {
    if (site.station) showStation();
    refresh().catch((e) => console.warn(e));   // ohne Netz bleibt der bisherige Stand stehen
  });
}

async function refresh() {
  await load();
  render();
  jump(toNow());                               // bei "jetzt" beginnen, Vergangenes liegt links
  $('warn').hidden = !stand.problem;           // ein alter Stand muss sichtbar bleiben, nicht nur hinter dem Info-Knopf
  $('warn').textContent = stand.problem ? `⚠ ${stand.problem} Stand von ${fmt.short.format(stand.at)}.` : '';
  credit();
}

// Quellenzeile unter dem Info-Knopf; die Stroemung des DMI kann spaeter eintreffen als das Wetter
function credit() {
  if (!stand) return;
  const current = PLACE[site.id].current ? `, Strom: <a href="https://www.icatmar.cat">ICATMAR</a>${flow.fallback ? ' (Messung); Prognose zurzeit ersatzweise vom groben Meeresmodell bei Open-Meteo' : ''}`
    : dmiFlow ? ', Strom: <a href="https://www.dmi.dk/friedata">Danmarks Meteorologiske Institut (DMI)</a>' : '';
  $('source').innerHTML = `Abgerufen ${fmt.hm.format(stand.at)}. Wetter: <a href="https://open-meteo.com/">Open-Meteo</a>`
    + `${current} (CC BY 4.0). Ohne Gewähr, nicht zur Navigation.`;
}

main().catch((e) => {
  console.error(e);
  $('scroll').innerHTML = `<div id="error">Wetterdaten nicht geladen: ${e.message} Seite neu laden. Die <a href="karte.html" style="color:inherit">3D-Karte</a> ist unabhängig davon erreichbar.</div>`;
});
