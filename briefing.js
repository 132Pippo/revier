// Tagesbriefing: heute oder morgen auf einer Seite, nach festen Regeln aus den schon geladenen Werten.
// Wind je Stunde: Mittel (Median) der feinen Modelle des Reviers.
import { WIND, blend } from './windfarben.js';
import { storm, summary, dayWarning } from './gewitter.js';
import { compass, stationTrend } from './station.js';

const MPM = 1852 / 60;                                            // kn -> m/min
const DWD = ['duemmer', 'steinhude', 'zwischenahn', 'sorpesee', 'haltern', 'baldeney', 'gluecksburg', 'schwerin_innen', 'warnemuende'];   // hier gibt es amtliche Warnungen
const CURRENT = ['palamos', 'raa', 'aarhus', 'warnemuende'];        // hier gibt es eine Stroemungsprognose
const WEAK = 3;                                                   // m/min, darunter zaehlt die Stromrichtung nicht

const median = (list) => {
  const s = list.filter((v) => v != null).sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null;
};
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
// mittlere Richtung; "sure" ist klein, wenn die Werte weit auseinander liegen
function vector(dirs) {
  const list = dirs.filter((d) => d != null);
  if (!list.length) return null;
  const east = mean(list.map((d) => Math.sin(d * Math.PI / 180))), north = mean(list.map((d) => Math.cos(d * Math.PI / 180)));
  return { dir: (Math.atan2(east, north) * 180 / Math.PI + 360) % 360, sure: Math.hypot(east, north) };
}
const turn = (a, b) => ((b - a + 540) % 360) - 180;               // + = rechtsdrehend
const range = (a, b) => (Math.round(a) === Math.round(b) ? `${Math.round(a)}` : `${Math.round(a)}–${Math.round(b)}`);
const five = (v) => Math.round(v / 5) * 5;
const named = (d) => `${compass(d)} ${five(d) % 360}°`;
const arrow = (d) => `<i style="transform:rotate(${Math.round(d)}deg)">↓</i>`;
const comma = (v) => v.toFixed(1).replace('.', ',');

// Auf- und Untergang der Sonne (auf wenige Minuten genau), Zeitpunkte in ms
function sun(time, lat, lon) {
  const rad = Math.PI / 180, day = Math.round(time / 86400000 - 0.5 + 2440588 - 2451545);
  const noon = day - lon / 360, m = (357.5291 + 0.98560028 * noon) % 360;
  const l = (m + 1.9148 * Math.sin(m * rad) + 0.02 * Math.sin(2 * m * rad) + 282.9372) % 360;
  const transit = 2451545 + noon + 0.0053 * Math.sin(m * rad) - 0.0069 * Math.sin(2 * l * rad);
  const decl = Math.asin(Math.sin(l * rad) * Math.sin(23.44 * rad));
  const cos = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(decl)) / (Math.cos(lat * rad) * Math.cos(decl));
  const half = Math.acos(Math.max(-1, Math.min(1, cos))) / rad / 360;
  const ms = (julian) => (julian - 2440587.5) * 86400000;
  return { rise: ms(transit - half), set: ms(transit + half) };
}

let alerts = null;                                                // Abfrage nur einmal je Sitzung
const loadAlerts = (place) => (alerts ??= fetch(`https://api.brightsky.dev/alerts?lat=${place.lat}&lon=${place.lon}&tz=Etc/UTC`)
  .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
  .then((j) => j.alerts)
  .catch((e) => { alerts = null; throw e; }));

// Alle Werte eines Tages von 10 bis 18 Uhr; heute nur, was noch kommt
function collect(c, dayTime) {
  const { models, data, times, hourOf, dayOf } = c;
  const day = dayOf(dayTime), from = Date.now() / 1000 - 3600;
  const all = times.map((t, i) => ({ t, i, hour: hourOf(t) })).filter((h) => dayOf(h.t) === day && h.t > from);
  const fine = models.map((m, k) => k).filter((k) => models[k].fine);
  const used = new Set();
  const long = all.filter((h) => h.hour >= 8 && h.hour <= 20).map((h) => {
    let set = fine.filter((k) => data.models[k].speed[h.i] != null);
    if (!set.length) set = models.map((_, k) => k).filter((k) => data.models[k].speed[h.i] != null);
    if (!set.length) return null;
    set.forEach((k) => used.add(k));
    const of = (key) => set.map((k) => data.models[k][key][h.i]);
    const sky = summary(set.map((k) => data.models[k]), h.i);
    return {
      ...h, speed: median(of('speed')), gust: median(of('gust')), temp: median(of('temp')), vector: vector(of('dir')), sky,
      wave: data.wave?.[h.i] ?? null, flow: c.flow.find((f) => Math.abs(f.time / 1000 - h.t) <= 1800) ?? null,
    };
  }).filter(Boolean);
  const warn = all.filter((h) => h.hour >= 8 && h.hour <= 21);
  const hours = long.filter((h) => h.hour >= 10 && h.hour <= 18);
  return { all, long, hours, fine, used: [...used], warn: dayWarning(data.models, warn) };
}

// Zerlegt eine Reihe in Abschnitte, in denen sie um mindestens "step" steigt oder faellt (kleines Zappeln zaehlt nicht).
// Anfang und Ende werden auf die Stunden gelegt, in denen wirklich etwas passiert.
function legs(values, step) {
  const found = [];
  let start = 0, end = 0, way = 0, low = 0, high = 0;
  values.forEach((v, i) => {
    if (!way) {
      if (v < values[low]) low = i;
      if (v > values[high]) high = i;
      if (values[high] - values[low] >= step) { way = high > low ? 1 : -1; start = Math.min(low, high); end = Math.max(low, high); }
    } else if ((v - values[end]) * way > 0) end = i;
    else if ((values[end] - v) * way >= step) { found.push([start, end]); start = end; end = i; way = -way; }
  });
  if (way) found.push([start, end]);
  return found.map(([a, b]) => {
    const slack = Math.abs(values[b] - values[a]) * 0.15;
    let from = a, to = b;
    for (let i = a; i < b; i++) if (Math.abs(values[i] - values[a]) <= slack) from = i;
    for (let i = b; i > from; i--) if (Math.abs(values[i] - values[b]) <= slack) to = i;
    return { from, to, a: values[a], b: values[b], change: values[b] - values[a] };
  });
}
// Richtungen fortlaufend machen, ohne Sprung bei Nord
const unwrap = (dirs) => dirs.reduce((path, d) => [...path, path.length ? path.at(-1) + turn(path.at(-1), d) : d], []);
const deg = (d) => `${(five(d) % 360 + 360) % 360}°`;
const when = (a, b) => (a === b ? `${a} Uhr` : `${a}–${b} Uhr`);
const to = (d) => `nach ${compass((d + 360) % 360)}`;

// Wann kommt der Dreher in den einzelnen Modellen? Stunde, in der die Haelfte geschafft ist
function timing(c, pick, first, last, a, change) {
  if (pick.fine.length < 2) return '';
  const half = a + change / 2, way = Math.sign(change);
  const seen = pick.fine.map((k) => {
    const m = c.data.models[k];
    const have = pick.long.filter((h) => h.hour >= first - 3 && h.hour <= last + 3 && m.dir[h.i] != null);
    const past = have.map((h) => (turn(half, m.dir[h.i]) * way) >= 0);
    const i = past.findIndex((p, n) => p && n > 0 && !past[n - 1]);
    return { name: c.models[k].short, hour: i < 0 ? null : have[i].hour, have: have.length };
  }).filter((s) => s.have);
  const with_ = seen.filter((s) => s.hour != null);
  if (seen.length < 2) return '';
  if (!with_.length) return 'in den einzelnen Modellen nicht klar zu erkennen';
  const list = with_.map((s) => `${s.name} ${s.hour} Uhr`).join(', ');
  if (with_.length < seen.length) return `unsicher, nur in: ${list}`;
  const spread = Math.max(...with_.map((s) => s.hour)) - Math.min(...with_.map((s) => s.hour));
  return spread <= 1 ? 'Modelle beim Zeitpunkt einig' : `Zeitpunkt unsicher: ${list}`;
}

function windEvents(c, pick) {
  const out = [], rows = pick.long;
  const windy = rows.filter((h) => h.speed >= 4 && h.vector);
  if (windy.length > 1) {
    const path = unwrap(windy.map((h) => h.vector.dir));
    for (const leg of legs(path, 15)) {
      const first = windy[leg.from].hour, last = windy[leg.to].hour;
      let jump = null;                                            // groesster Sprung innerhalb einer Stunde
      for (let i = leg.from + 1; i <= leg.to; i++) {
        const step = Math.abs(path[i] - path[i - 1]);
        if (windy[i].hour - windy[i - 1].hour === 1 && (!jump || step > jump.step)) jump = { i, step };
      }
      const fast = jump && last - first > 1 && jump.step >= 15 && jump.step >= Math.abs(leg.change) * 0.5
        ? ` Am schnellsten ${windy[jump.i - 1].hour}–${windy[jump.i].hour} Uhr.` : '';
      out.push({
        at: first, time: when(first, last), kind: 'Wind',
        text: `dreht <b>${leg.change > 0 ? 'rechts' : 'links'} ${five(Math.abs(leg.change))}°</b> (${deg(leg.a)} → ${deg(leg.b)}).${fast}`,
        note: Math.abs(leg.change) >= 20 ? timing(c, pick, first, last, leg.a, leg.change) : '',
      });
    }
  }
  for (const leg of legs(rows.map((h) => h.speed), 3)) {
    out.push({
      at: rows[leg.from].hour, time: when(rows[leg.from].hour, rows[leg.to].hour), kind: 'Wind',
      text: `${leg.change > 0 ? '<b>legt zu</b>' : '<b>flaut ab</b>'}: ${Math.round(leg.a)} → ${Math.round(leg.b)} kn`,
    });
  }
  return out;
}

// Stromwerte (m/min) eines Tages von 8 bis 20 Uhr
const stream = (rows) => rows.filter((h) => h.flow).map((h) => ({ hour: h.hour, speed: h.flow.speed * MPM, dir: h.flow.dir }));

function flowEvents(rows) {
  const out = [], list = stream(rows), moving = list.filter((s) => s.speed >= WEAK);
  if (moving.length > 1) {
    const path = unwrap(moving.map((s) => s.dir));
    for (const leg of legs(path, 45)) {
      const first = moving[leg.from].hour, last = moving[leg.to].hour;
      // "kippt": Richtung kehrt sich um, mit Stauwasser oder Sprung dazwischen; sonst dreht der Strom herum
      const slack = list.some((s) => s.hour > first && s.hour < last && s.speed < WEAK);
      const jump = path.slice(leg.from + 1, leg.to + 1).some((d, i) => Math.abs(d - path[leg.from + i]) >= 90);
      const flip = Math.abs(leg.change) >= 120 && (slack || jump);
      out.push({
        at: first, time: when(first, last), kind: 'Strom',
        text: `${flip ? '<b>kippt</b>' : 'dreht'}: erst ${to(leg.a)}, ${!flip && Math.abs(leg.change) >= 90 ? `über ${compass(((leg.a + leg.change / 2) % 360 + 360) % 360)}, ` : ''}dann ${to(leg.b)}`,
      });
    }
  }
  if (list.length > 1) {
    const top = Math.max(...list.map((s) => s.speed));
    for (const leg of legs(list.map((s) => s.speed), Math.max(6, top * 0.25))) {
      out.push({
        at: list[leg.from].hour, time: when(list[leg.from].hour, list[leg.to].hour), kind: 'Strom',
        text: `wird <b>${leg.change > 0 ? 'stärker' : 'schwächer'}</b>: ${Math.round(leg.a)} → ${Math.round(leg.b)} m/min`,
      });
    }
  }
  return out;
}

function timeline(c, pick) {
  const events = [...windEvents(c, pick), ...flowEvents(pick.long)].sort((a, b) => a.at - b.at || a.kind.localeCompare(b.kind));
  const rows = pick.long;
  const calm = [];
  if (!events.some((e) => e.kind === 'Wind')) calm.push(Math.max(...rows.map((h) => h.speed)) < 4 ? 'Wind: durchgehend schwach, Richtung unsicher.' : 'Wind: kein Dreher ab 15° und keine Änderung ab 3 kn.');
  if (stream(rows).length && !events.some((e) => e.kind === 'Strom')) calm.push('Strom: kippt nicht und bleibt etwa gleich.');
  if (CURRENT.includes(c.site.id) && !stream(rows).length) {
    calm.push(c.flow.length ? `Strom: keine Prognose für diesen Tag, die Quelle reicht nur bis ${c.fmt.short.format(c.flow.at(-1).time)}.` : 'Strom: Prognose zurzeit nicht geladen.');
  }
  if (c.flow.fallback && stream(rows).length) {
    calm.push('⚠ Strom: ICATMAR liefert gerade keine Prognose. Gezeigt wird ein grobes Ersatzmodell (Open-Meteo, rund 8 km), das Küste und Bucht kaum abbildet.');
  }
  return `<h3>Ablauf <span class="mnote">${rows[0].hour}–${rows.at(-1).hour} Uhr</span></h3>
    <ul class="bab">${events.map((e) => `<li class="${e.kind === 'Strom' ? 'strom' : ''}"><span>${e.time}</span><div><em>${e.kind}</em> ${e.text}${e.note ? `<div class="mnote">${e.note}</div>` : ''}</div></li>`).join('')}</ul>
    ${calm.map((t) => `<div class="mnote">${t}</div>`).join('')}`;
}

// Stroemung ueber drei Tage: Balken entlang der Hauptrichtung, so sieht man Kentern und Rhythmus
function flowDays(c, dayTime) {
  const day = c.dayOf(dayTime);
  const start = c.flow.findIndex((f) => c.dayOf(f.time / 1000) === day);
  if (start < 0) return '';
  const list = c.flow.slice(start, start + 72).map((f) => ({ t: f.time / 1000, speed: f.speed * MPM, dir: f.dir }));
  if (list.length < 12) return '';
  const rad = Math.PI / 180;
  const x = list.reduce((s, f) => s + f.speed ** 2 * Math.cos(2 * f.dir * rad), 0), y = list.reduce((s, f) => s + f.speed ** 2 * Math.sin(2 * f.dir * rad), 0);
  const axis = (Math.atan2(y, x) / rad / 2 + 360) % 180;          // 0..180 Grad
  const along = list.map((f) => f.speed * Math.cos((f.dir - axis) * rad));
  const top = Math.max(10, ...along.map(Math.abs));

  const flips = [];                                               // der Balken wechselt auf die andere Seite
  let side = 0;
  along.forEach((v, i) => {
    if (Math.abs(v) < WEAK) return;
    if (side && Math.sign(v) !== side) flips.push(list[i]);
    side = Math.sign(v);
  });

  const W = 340, H = 92, mid = H / 2, step = W / list.length;
  const bars = along.map((v, i) => `<rect x="${(i * step).toFixed(1)}" y="${(v > 0 ? mid - v / top * 36 : mid).toFixed(1)}" width="${(step - 0.8).toFixed(1)}" height="${(Math.abs(v) / top * 36).toFixed(1)}" fill="${v > 0 ? '#2f8fd0' : '#e08a2e'}"/>`).join('');
  const days = list.map((f, i) => (c.hourOf(f.t) === 0 || i === 0
    ? `<line x1="${(i * step).toFixed(1)}" x2="${(i * step).toFixed(1)}" y1="0" y2="${H}" class="tag"/><text x="${(i * step + 3).toFixed(1)}" y="${H - 2}">${c.fmt.weekday.format(f.t * 1000)}</text>`
    : c.hourOf(f.t) === 12 ? `<text x="${(i * step).toFixed(1)}" y="${H - 2}" text-anchor="middle">12</text>` : '')).join('');
  const dots = flips.map((f) => c.fmt.short.format(f.t * 1000)).join(' · ');
  return `<h3>Strom über ${Math.round(list.length / 24)} Tage</h3>
    <svg class="bstrom" viewBox="0 0 ${W} ${H}" role="img" aria-label="Verlauf der Strömung">${days}<line x1="0" x2="${W}" y1="${mid}" y2="${mid}"/>${bars}
      <text x="${W - 2}" y="10" text-anchor="end">▲ ${to(axis)}</text><text x="${W - 2}" y="${H - 14}" text-anchor="end">▼ ${to(axis + 180)}</text></svg>
    <div class="mnote">Balkenhöhe bis ${Math.round(top)} m/min. ${flips.length ? `Kippt: ${dots}.` : 'Kippt in diesem Zeitraum nicht.'}</div>`;
}

// Satz zu den Boeen
function story(hours) {
  const out = [];
  const gusty = hours.filter((h) => h.gust != null);
  if (gusty.length) {
    const wind = mean(gusty.map((h) => h.speed)), gust = mean(gusty.map((h) => h.gust)), over = gust - wind;
    out.push(['Böen', wind >= 3 && gust / wind >= 1.6 && over >= 6 ? `<b>sehr böig</b>, im Schnitt ${Math.round(over)} kn über dem Mittelwind`
      : gust / Math.max(1, wind) >= 1.35 && over >= 4 ? `böig, im Schnitt ${Math.round(over)} kn über dem Mittelwind` : 'eher gleichmäßig']);
  }
  return out;
}

// Wie einig sind sich die feinen Modelle ueber den ganzen Zeitraum?
function agreement(c, pick) {
  const list = pick.fine.map((k) => {
    const m = c.data.models[k], have = pick.hours.filter((h) => m.speed[h.i] != null);
    return have.length ? { name: c.models[k].short, speed: mean(have.map((h) => m.speed[h.i])), vector: vector(have.map((h) => m.dir[h.i])) } : null;
  }).filter(Boolean);
  const each = list.map((m) => `${m.name} ${Math.round(m.speed)} kn${m.vector ? ` ${compass(m.vector.dir)}` : ''}`).join(' · ');
  if (list.length < 2) return { mark: '◐', text: 'nur ein feines Modell, kein Vergleich möglich', each };
  const dv = Math.max(...list.map((m) => m.speed)) - Math.min(...list.map((m) => m.speed));
  const dd = Math.max(...list.flatMap((a) => list.map((b) => (a.vector && b.vector ? Math.abs(turn(a.vector.dir, b.vector.dir)) : 0))));
  const [mark, word] = dv <= 3 && dd <= 20 ? ['✔', 'gut'] : dv <= 6 && dd <= 45 ? ['◐', 'mittel'] : ['✖', 'gering'];
  return { mark, text: `<b>${word}</b>: Modelle liegen ${Math.round(dv)} kn und ${five(dd)}° auseinander`, each };
}

function skyIcon(h) {
  if (h.sky.storms) return '⚡';
  if (h.sky.likely) return '☔';
  if (h.sky.wet) return '🌦';
  return h.sky.cloud == null ? '–' : h.sky.cloud < 30 ? '☀️' : h.sky.cloud < 70 ? '⛅' : '☁️';
}

function table(hours) {
  const cols = hours;
  if (!cols.length) return '';
  const row = (label, cell) => `<tr><th>${label}</th>${cols.map(cell).join('')}</tr>`;
  const tint = (v) => `background:rgb(${blend(WIND, v)});color:#000`;
  const some = (key) => cols.some((h) => h[key]);
  return `<table class="bt">
    ${row('Uhr', (h) => `<td class="uhr">${h.hour}</td>`)}
    ${row('Wind', (h) => `<td style="${tint(h.speed)}"><b>${Math.round(h.speed)}</b></td>`)}
    ${row('Böen', (h) => `<td>${h.gust == null ? '–' : Math.round(h.gust)}</td>`)}
    ${row('Richtung', (h) => `<td>${h.vector ? `${arrow(h.vector.dir)}<small>${h.vector.sure < 0.7 ? '?' : `${Math.round(h.vector.dir)}°`}</small>` : '–'}</td>`)}
    ${row('Himmel', (h) => `<td>${skyIcon(h)}</td>`)}
    ${row('Luft °C', (h) => `<td>${h.temp == null ? '–' : Math.round(h.temp)}</td>`)}
    ${some('wave') ? row('Welle m', (h) => `<td>${h.wave ? comma(h.wave.height) : '–'}</td>`) : ''}
    ${some('flow') ? row('Strom', (h) => `<td>${h.flow ? `<i style="transform:rotate(${Math.round(h.flow.dir)}deg)">↑</i><small>${Math.round(h.flow.speed * MPM)}</small>` : '–'}</td>`) : ''}
  </table>${some('flow') ? '<div class="mnote">Strom in m/min, Pfeil zeigt, wohin er setzt.</div>' : ''}`;
}

// Heute: was die Station gerade misst und wie das zu den Modellen der letzten Stunden passt
function onSite(c, pick) {
  const { site, stationRows: rows, measured, times, data, fmt } = c;
  if (!site.station) return '';
  const last = rows.at(-1);
  if (!last || Date.now() - last.time > 2 * 3600000) return '<h3>Vor Ort</h3><p>Zurzeit kein aktueller Messwert.</p>';
  const pairs = [];
  times.forEach((t, i) => {
    const m = measured.get(t / 3600);
    if (!m || t * 1000 > Date.now() || Date.now() - t * 1000 > 4 * 3600000) return;
    const forecast = median((pick.fine.length ? pick.fine : data.models.map((_, k) => k)).map((k) => data.models[k].speed[i]));
    if (forecast != null) pairs.push([m.speed, forecast]);
  });
  let compare = '';
  if (pairs.length >= 2) {
    const real = mean(pairs.map((p) => p[0])), said = mean(pairs.map((p) => p[1])), off = Math.round(real - said);
    compare = `<br>Letzte Stunden: gemessen ${Math.round(real)} kn, Modelle ${Math.round(said)} kn${Math.abs(off) >= 2 ? ` – bisher <b>${Math.abs(off)} kn ${off > 0 ? 'mehr' : 'weniger'}</b> als vorhergesagt` : ''}.`;
  }
  const trend = stationTrend(rows);
  return `<h3>Vor Ort</h3><p>${fmt.hm.format(last.time)} Uhr: <b>${Math.round(last.speed)} kn ${compass(last.dir)} ${Math.round(last.dir)}°</b>${last.gust == null ? '' : `, Böen ${Math.round(last.gust)}`}${trend ? `<br>${trend}.` : ''}${compare}
    <br><span class="mnote">Station ${site.station.name}, an Land.</span></p>`;
}

function body(c, offset) {
  const now = Date.now() / 1000;
  const dayTime = c.times.find((t) => c.dayOf(t) === c.dayOf(now + offset * 86400)) ?? now + offset * 86400;
  const pick = collect(c, dayTime), { hours } = pick;
  const date = c.fmt.long.format(dayTime * 1000);
  if (!hours.length) {
    return `<p>${offset === 0 ? `${date}: Der Zeitraum 10–18 Uhr ist vorbei. Schau unter „Morgen“.` : 'Für diesen Tag gibt es keine Werte.'}</p>`;
  }
  const speeds = hours.map((h) => h.speed), gusts = hours.map((h) => h.gust).filter((g) => g != null);
  const overall = vector(hours.map((h) => h.vector?.dir));
  const temps = hours.map((h) => h.temp).filter((t) => t != null);
  const agree = agreement(c, pick);
  const { rise, set } = sun(hours[0].t * 1000, c.place.lat, c.place.lon);
  const thunder = hours.some((h) => pick.used.some((k) => storm(c.data.models[k], h.i)));
  return `<div class="mnote">${date} · ${hours[0].hour}–${hours.at(-1).hour} Uhr</div>
    <div class="bkopf"><span class="bkn" style="background:rgb(${blend(WIND, mean(speeds))})">${range(Math.min(...speeds), Math.max(...speeds))} kn</span>
      <span class="bdir">${overall && overall.sure > 0.6 ? `${arrow(overall.dir)} ${named(overall.dir)}` : 'Richtung wechselnd'}</span>
      ${gusts.length ? `<span>Böen bis <b>${Math.round(Math.max(...gusts))}</b></span>` : ''}</div>
    <div id="bAlerts"></div>
    ${pick.warn ? `<div class="balarm${pick.warn.storm ? ' gewitter' : ''}">${pick.warn.text}</div>`
    : `<div class="mnote">${thunder ? '' : 'Kein Regen und kein Gewitter in den Modellen.'}</div>`}
    ${timeline(c, pick)}
    <ul class="bs">${story(hours).map(([k, v]) => `<li><span>${k}</span><div>${v}</div></li>`).join('')}
      <li><span>Verlass</span><div>${agree.mark} ${agree.text}<div class="mnote">${agree.each}</div></div></li></ul>
    ${table(hours)}
    ${flowDays(c, dayTime)}
    ${offset === 0 ? onSite(c, pick) : ''}
    <p class="bsonne">🌅 ${c.fmt.hm.format(rise)} · 🌇 ${c.fmt.hm.format(set)}${temps.length ? ` · Luft ${range(Math.min(...temps), Math.max(...temps))} °C` : ''}</p>
    <p class="mnote">Automatisch aus Modellwerten zusammengesetzt (${pick.used.map((k) => c.models[k].short).join(', ')}), Stand ${c.fmt.hm.format(c.at)}. Kurze Pendler, Thermik und Düsen am Ufer sieht kein Modell sicher.</p>`;
}

// Amtliche Warnungen nachladen; ob es keine gibt oder nur die Abfrage scheitert, muss man unterscheiden koennen
function showAlerts(c, offset) {
  if (!DWD.includes(c.site.id)) return;
  const box = document.getElementById('bAlerts');
  if (!box) return;
  loadAlerts(c.place).then((list) => {
    const day = c.dayOf(Date.now() / 1000 + offset * 86400);
    const hits = list.filter((a) => c.dayOf(Date.parse(a.onset ?? a.effective) / 1000) <= day
      && (!a.expires || c.dayOf(Date.parse(a.expires) / 1000) >= day));
    box.innerHTML = hits.length
      ? hits.map((a) => `<div class="balarm gewitter">DWD: ${a.headline_de.replace(/</g, '&lt;')}<br><small>${c.fmt.short.format(Date.parse(a.onset ?? a.effective))}${a.expires ? ` bis ${c.fmt.short.format(Date.parse(a.expires))}` : ''}</small></div>`).join('')
      : `<div class="mnote">DWD: ${offset === 0 ? 'zurzeit keine amtliche Warnung.' : 'noch keine amtliche Warnung für morgen.'}</div>`;
  }).catch((e) => { console.warn(e); box.innerHTML = '<div class="mnote">DWD-Warnungen nicht abrufbar.</div>'; });
}

// context() liefert die aktuellen Werte der Wetterseite, oder null solange noch geladen wird
export function initBriefing(dialog, context) {
  let offset = 0;
  const show = () => {
    const c = context();
    if (!c) return;
    dialog.querySelector('#bTitle').textContent = `Briefing ${c.site.name}`;
    for (const b of dialog.querySelectorAll('[data-day]')) b.setAttribute('aria-pressed', String(+b.dataset.day === offset));
    dialog.querySelector('#bText').innerHTML = body(c, offset);
    showAlerts(c, offset);
  };
  for (const b of dialog.querySelectorAll('[data-day]')) b.onclick = () => { offset = +b.dataset.day; show(); };
  dialog.onclick = (e) => { if (e.target === dialog) dialog.close(); };
  dialog.addEventListener('neu', () => { if (dialog.open) show(); });
  // "Zurueck" (Taste oder Wischen) soll nur das Briefing schliessen, nicht zum vorigen Revier springen:
  // beim Oeffnen kommt ein eigener Schritt in den Verlauf, beim Schliessen wieder heraus
  window.addEventListener('popstate', () => { if (dialog.open) dialog.close(); });
  dialog.addEventListener('close', () => { if (history.state?.briefing) history.back(); });
  return () => {
    const c = context();
    if (!c) return;
    offset = collect(c, Date.now() / 1000).hours.length ? 0 : 1;  // abends gleich den naechsten Tag zeigen
    show();
    if (!history.state?.briefing) history.pushState({ briefing: true }, '');
    dialog.showModal();
    dialog.scrollTop = 0;
  };
}
