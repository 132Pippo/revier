// Knopf "Ebenen" am Kartenrand mit der Liste zum An- und Ausschalten, dazu der Abspielknopf am Zeitregler.
// Die Liste bedient die (ausgeblendeten) Haekchen in den Reitern und zeigt deren Stand.
const $ = (id) => document.getElementById(id);
const available = (el) => el && !el.closest('label')?.hidden;
const tab = (name) => document.querySelector(`#tabs [data-tab="${name}"]`);
const onCurrent = () => tab('current')?.getAttribute('aria-pressed') === 'true' || !$('radarBadge').hidden;

// Windebenen sind nur zu sehen, wenn die Karte den Wind zeigt: sonst erst dorthin wechseln
const wind = (id) => () => {
  if (onCurrent()) { tab('wind').click(); if ($(id).checked) return; }
  $(id).click();
};
const check = (id, label, hint, group) => ({
  label, hint, group,
  on: () => $(id).checked, show: () => available($(id)), toggle: () => $(id).click(),
});
// Gruppen und Reihenfolge der Liste; "hint" steht klein unter dem Schalter
const LAYERS = [
  { group: 'Wind', label: 'Windlinien', hint: 'Stromlinien, wohin der Wind weht', on: () => $('wLines').checked && !onCurrent(), show: () => true, toggle: wind('wLines') },
  { group: 'Wind', label: 'Windfarben', hint: 'Stärke in Knoten auf der Karte', on: () => $('wColors').checked && !onCurrent(), show: () => true, toggle: wind('wColors') },
  { group: 'Wind', label: 'Unruhe', hint: 'Böigkeit durch Gelände', on: () => $('wTurb').checked && !onCurrent(), show: () => available($('wTurb')), toggle: wind('wTurb') },
  { group: 'Regatta', label: 'Bahn', hint: 'Bahn und Marken zeigen', on: () => $('rShow').checked, show: () => true, toggle: () => $('rShow').click() },
  { group: 'Regatta', label: 'Gebiete', hint: 'Bahngebiete des Reviers', on: () => $('areas').checked, show: () => available($('areas')), toggle: () => $('areas').click() },
  { ...check('buoys', 'Tonnenkreis', 'Tonnen 0 bis 8, ungefähre Lage', 'Regatta') },
  { ...check('reserve', 'Naturschutzgebiet', 'gesperrte Fläche mit Bojenlinie', 'Regatta') },
  { group: 'Regatta', label: 'Risikozonen', hint: 'im Spielfeld der Bahn', on: () => $('rShow').checked && $('rZones').checked, show: () => true,
    toggle: () => { if (!$('rShow').checked) { $('rShow').click(); if ($('rZones').checked) return; } $('rZones').click(); } },
  { ...check('sat', 'Luftbild', 'Foto statt Farben, blendet Straßen und Flüsse aus', 'Gelände und Bild') },
  { ...check('roads', 'Straßen', 'Straßen und Bahnlinien aus OpenStreetMap', 'Gelände und Bild') },
  { ...check('buildings', 'Gebäude', 'Häuser als Körper', 'Gelände und Bild') },
  { ...check('canopy', 'Bäume und Wald', 'Bewuchs mit Höhe', 'Gelände und Bild') },
  { ...check('contours', 'Tiefenlinien', 'Linien gleicher Wassertiefe', 'Gelände und Bild') },
  { ...check('water', 'Wasseroberfläche', 'durchscheinend über dem Grund', 'Gelände und Bild') },
];
LAYERS.forEach((l) => { l.group ??= 'Gelände und Bild'; });

export function initLayers() {
  const box = $('layers');
  const opener = document.createElement('button');
  opener.type = 'button';
  opener.textContent = 'Ebenen';
  const list = document.createElement('div');
  list.className = 'liste';
  box.append(opener, list);
  const open = (yes) => {
    list.hidden = !yes;
    opener.setAttribute('aria-expanded', String(yes));
    opener.setAttribute('aria-pressed', String(yes));
  };
  open(false);
  opener.onclick = () => { open(list.hidden); sync(); };
  addEventListener('pointerdown', (e) => { if (!box.contains(e.target)) open(false); }, true);   // Tipp daneben schliesst

  const heads = {}, buttons = [];
  LAYERS.forEach((layer) => {
    if (!heads[layer.group]) {
      heads[layer.group] = document.createElement('h3');
      heads[layer.group].textContent = layer.group;
      list.appendChild(heads[layer.group]);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'switch');
    const text = document.createElement('span');
    text.innerHTML = `${layer.label}<small>${layer.hint}</small>`;
    button.appendChild(text);
    button.onclick = () => { layer.toggle(); sync(); };
    list.appendChild(button);
    buttons.push(button);
  });
  function sync() {
    LAYERS.forEach((layer, i) => {
      buttons[i].hidden = !layer.show();
      buttons[i].setAttribute('aria-checked', String(!!layer.on()));
    });
    Object.entries(heads).forEach(([group, h]) => {
      h.hidden = !LAYERS.some((l, i) => l.group === group && !buttons[i].hidden);
    });
  }
  sync();
  setInterval(sync, 500);          // die Schalter aendern sich auch aus den Reitern und beim Laden

  // Menue links ein- und ausklappen (nur Laptop): die Karte bekommt die ganze Breite
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.id = 'dockToggle';
  document.body.appendChild(toggle);
  const setDock = (hidden) => {
    document.body.classList.toggle('zu', hidden);
    toggle.textContent = hidden ? '☰ Menü' : '◀';
    toggle.setAttribute('aria-label', hidden ? 'Menü öffnen' : 'Menü einklappen');
  };
  setDock(false);
  toggle.onclick = () => setDock(!document.body.classList.contains('zu'));

  // Abspielen: Stunde fuer Stunde durch die Vorhersage
  const play = $('wPlay'), slider = $('wSlider');
  let timer = null;
  const stop = () => { clearInterval(timer); timer = null; play.textContent = '▶'; play.setAttribute('aria-label', 'Zeit abspielen'); };
  play.onclick = () => {
    if (timer) return stop();
    play.textContent = '❚❚';
    play.setAttribute('aria-label', 'Anhalten');
    timer = setInterval(() => {
      slider.value = +slider.value >= +slider.max ? slider.min : +slider.value + 1;
      slider.dispatchEvent(new Event('input'));
    }, 800);
    return undefined;
  };
  slider.addEventListener('pointerdown', stop);
}
