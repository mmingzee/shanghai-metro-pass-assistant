const attachedPickers = new WeakMap();
let nextPickerId = 0;

const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, '');

function searchTerms(station) {
  const fields = [station.name, station.label, station.slug, station.search, ...(station.lines || [])];
  const aliases = fields.flatMap(value => String(value ?? '').split('|'));
  const terms = aliases.map(normalize).filter(Boolean);
  // The source supplies Chinese/pinyin aliases. Also accept initials from
  // separated English or pinyin words; never infer an ambiguous Chinese name.
  for (const alias of aliases) {
    const words = alias.toLowerCase().match(/[a-z]+/g) || [];
    if (words.length > 1) terms.push(words.map(word => word[0]).join(''));
  }
  return terms;
}

/** Attach a touch and keyboard friendly station list to an existing input. */
export function attachStationPicker(input, getStations, onChoose) {
  if (attachedPickers.has(input)) return attachedPickers.get(input);
  if (!input?.ownerDocument || !input.parentElement || typeof getStations !== 'function') {
    throw new TypeError('A station input and station catalog callback are required.');
  }

  const doc = input.ownerDocument;
  const parent = input.closest('label') || input.parentElement;
  const list = doc.createElement('div');
  const prefix = 'station-picker-' + (++nextPickerId);
  list.id = prefix;
  list.className = 'station-suggestions';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '选择地铁站');
  list.hidden = true;
  parent.append(list);

  const originalAttributes = new Map(['list', 'role', 'aria-autocomplete', 'aria-controls', 'aria-expanded', 'aria-activedescendant'].map(name => [name, input.getAttribute(name)]));
  let catalogReady = false;
  let composing = false;
  let choosing = false;
  let matches = [];
  let buttons = [];
  let activeIndex = -1;

  function close() {
    list.hidden = true;
    activeIndex = -1;
    buttons.forEach(button => { button.classList.remove('is-active'); button.setAttribute('aria-selected', 'false'); });
    if (catalogReady) {
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }
  }

  function readCatalog() {
    let stations;
    try { stations = getStations(); } catch { stations = []; }
    const seen = new Set();
    return (Array.isArray(stations) ? stations : []).filter(station => {
      if (!station || typeof station.slug !== 'string' || !station.slug || typeof station.label !== 'string' || !station.label || seen.has(station.slug)) return false;
      seen.add(station.slug);
      return true;
    });
  }

  function configureInput(ready) {
    catalogReady = ready;
    if (ready) {
      input.removeAttribute('list');
      input.setAttribute('role', 'combobox');
      input.setAttribute('aria-autocomplete', 'list');
      input.setAttribute('aria-controls', list.id);
      input.setAttribute('aria-expanded', String(!list.hidden));
      return;
    }
    close();
    for (const [name, value] of originalAttributes) {
      if (value === null) input.removeAttribute(name);
      else input.setAttribute(name, value);
    }
  }

  function choose(station) {
    if (composing || !station) return;
    choosing = true;
    try {
      input.value = station.label;
      const EventType = doc.defaultView?.Event || Event;
      input.dispatchEvent(new EventType('input', { bubbles: true }));
    } finally {
      choosing = false;
      close();
    }
    if (typeof onChoose === 'function') onChoose(station);
  }

  function setActive(index) {
    activeIndex = index;
    buttons.forEach((button, i) => {
      const selected = i === activeIndex;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-selected', String(selected));
    });
    const active = buttons[activeIndex];
    if (active) {
      input.setAttribute('aria-activedescendant', active.id);
      active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  function refresh() {
    const stations = readCatalog();
    configureInput(stations.length > 0);
    if (!catalogReady || composing || choosing || doc.activeElement !== input) { close(); return; }

    const query = normalize(input.value);
    matches = stations.map((station, order) => {
      const terms = searchTerms(station);
      const exact = [station.label, station.name, station.slug].some(value => normalize(value) === query);
      return { station, order, terms, rank: exact ? 0 : terms.some(term => term.startsWith(query)) ? 1 : 2 };
    }).filter(item => !query || item.terms.some(term => term.includes(query)))
      .sort((a, b) => a.rank - b.rank || a.order - b.order)
      .slice(0, 8).map(item => item.station);

    list.replaceChildren();
    buttons = [];
    activeIndex = -1;
    input.removeAttribute('aria-activedescendant');
    if (!matches.length) { close(); return; }

    matches.forEach((station, index) => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'station-suggestion';
      button.id = prefix + '-option-' + index;
      button.tabIndex = -1;
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', 'false');
      const label = doc.createElement('span');
      label.className = 'station-suggestion-name';
      label.textContent = station.label;
      const lines = doc.createElement('span');
      lines.className = 'station-suggestion-lines';
      lines.textContent = Array.isArray(station.lines) ? station.lines.join(' · ') : '';
      button.append(label, lines);
      // Keep input focus until a touch/mouse click has selected the option.
      button.addEventListener('pointerdown', event => event.preventDefault());
      button.addEventListener('mousedown', event => event.preventDefault());
      button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); choose(station); });
      list.append(button);
      buttons.push(button);
    });
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  const consume = event => { event.preventDefault(); event.stopImmediatePropagation(); };
  input.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229) {
      // Let the IME commit its text while stopping the app's Enter shortcut.
      if (event.key === 'Enter') event.stopImmediatePropagation();
      return;
    }
    if (event.key === 'Escape' && !list.hidden) { consume(event); close(); return; }
    if (event.key === 'Tab') { close(); return; }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (list.hidden) refresh();
      if (list.hidden || !matches.length) return;
      consume(event);
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      setActive(activeIndex < 0 ? (direction > 0 ? 0 : matches.length - 1) : (activeIndex + direction + matches.length) % matches.length);
      return;
    }
    if (event.key !== 'Enter' || list.hidden || !matches.length) return;
    consume(event);
    if (activeIndex >= 0) { choose(matches[activeIndex]); return; }
    const query = normalize(input.value);
    const exact = matches.filter(station => [station.label, station.name, station.slug].some(value => normalize(value) === query));
    // Enter may confirm a unique result. Ambiguous names remain visible until
    // the rider explicitly highlights or taps the intended station.
    if (exact.length === 1) choose(exact[0]);
    else if (matches.length === 1) choose(matches[0]);
  }, true);

  input.addEventListener('focus', refresh);
  input.addEventListener('input', event => {
    if (choosing) return;
    if (composing || event.isComposing) { close(); return; }
    refresh();
  });
  input.addEventListener('compositionstart', () => { composing = true; close(); });
  input.addEventListener('compositionend', () => { composing = false; refresh(); });
  input.addEventListener('blur', event => { if (!event.relatedTarget || !list.contains(event.relatedTarget)) close(); });
  doc.addEventListener('pointerdown', event => { if (event.target !== input && !list.contains(event.target)) close(); }, true);

  const api = { refresh, close };
  attachedPickers.set(input, api);
  refresh();
  return api;
}
