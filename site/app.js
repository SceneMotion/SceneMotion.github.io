// Project page: the authoring viewer (part 1), the mechanism demos (part 2), the validation groups (part 3),
// and the scene inspector. Everything is drawn from site/scenes/scenes.json (scripts/build_site.py).
import { SceneViewer, RELATION_COLORS } from './viewer.js';

const BASE = 'site/scenes';
const MEDIA = 'site/media';
const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
// the six relations by the name a config gives them, and by their formal name (as page.json defines them)
const RELATION_NAMES = { contact: 'contact', connect: 'connect', attach: 'attach', orient: 'orient', distance: 'distance', avoid: 'avoid' };
const FORMAL = { contact: 'Unilateral Contact', connect: 'Bilateral Contact', attach: 'Kinematic Attachment',
                 orient: 'Directional Alignment', distance: 'Relative Proximity', avoid: 'Spatial Exclusion' };
const formal = (type) => FORMAL[type] || RELATION_NAMES[type] || type;
const ICONS = {          // 16 x 16; the first two are filled, the rest are drawn as lines
  play: 'M4.5 2.6v10.8l9-5.4z',
  pause: 'M4 3h3v10H4zM9 3h3v10H9z',
  arrow: 'M3 8h10M9 4l4 4-4 4',
  open: 'M9.5 2.5h4v4M13.5 2.5l-5 5M6.5 13.5h-4v-4M2.5 13.5l5-5',
  reset: 'M3.2 8a4.8 4.8 0 1 0 1.5-3.5M3 2.6v2.6h2.6',
  previous: 'M10 3L5 8l5 5',
  next: 'M6 3l5 5-5 5',
  relations: 'M5.2 10.8l5.6-5.6M1.8 12.5a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0M10.8 3.5a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0',
};

const $ = (id) => document.getElementById(id);

// element('div', { class, text, style: { '--c': colour }, 'aria-label': ... }, ...children); null children are skipped
function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'style') for (const [name, item] of Object.entries(value)) node.style.setProperty(name, item);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', name === 'play' || name === 'pause' ? 'icon' : 'icon line');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

const versionLabel = (version, k) => version.label || `v${k + 1}`;
const seconds = (value) => `${Number(value.toFixed(2))} s`;
const words = (id) => String(id).replaceAll('_', ' ');
const slug = (name) => name.replaceAll('_', '-');          // a fragment of letters, digits and hyphens
const percent = (t, duration) => `${(100 * t / duration).toFixed(3)}%`;

const cm = (metres) => `${(100 * metres).toFixed(1)} cm`;
function measured(relation) {
  if (relation.type === 'distance') return `range within ${cm(relation.range_error)} of ${relation.distance} m (plan off by ${cm(relation.plan_range_error)})`;
  if (relation.type === 'avoid') return `gap at least ${cm(relation.min_gap)}, ${cm(relation.clearance)} asked (plan ${cm(relation.plan_min_gap)})`;
  if (relation.gaze_error_degrees !== undefined) return `aligned within ${relation.gaze_error_degrees.toFixed(1)}\u00B0`;
  if (relation.error_ratio !== undefined) return `contact within ${(100 * relation.error_ratio).toFixed(1)}% of the limb`;
  return 'carried by a joint';
}

// ---- the manifest, and what is built ---------------------------------------------------------------------------
let manifest = null;
const built = (name) => typeof name === 'string' && Object.hasOwn(manifest.scenes, name);
const cards = new Map();          // scene name -> promise of its card (<name>.json)
function card(name) {
  if (!cards.has(name)) {
    cards.set(name, fetch(`${BASE}/${name}.json`).then((response) => {
      if (!response.ok) throw new Error(`scene ${name}: ${response.status}`);
      return response.json();
    }));
  }
  return cards.get(name);
}

// ---- small pieces that every part uses ----------------------------------------------------------------------------
const dot = (type, hollow = false) => element('i', { class: hollow ? 'dot hollow' : 'dot', style: { '--c': RELATION_COLORS[type] } });
const relationChip = (type, text = RELATION_NAMES[type] || type, hollow = false) =>
  element('span', { class: 'rel', title: `${RELATION_NAMES[type] || type}: ${formal(type)}`, style: { '--c': RELATION_COLORS[type] } }, dot(type, hollow), element('span', { text }));
const label = (text, tag = 'h4') => element(tag, { class: 'label', text });
const prompt = (text, kind = '') => element('div', { class: `prompt ${kind}`.trim() }, element('span', { class: 'prompt-mark', 'aria-hidden': 'true', text: '>' }),
                                 element('p', { text }));
const tag = (text, kind = '') => element('span', { class: `tag ${kind}`.trim(), text });
function button(text, { kind = 'button', glyph = null, ...attributes } = {}) {
  return element('button', { type: 'button', class: kind, ...attributes }, glyph && icon(glyph), text && element('span', { text }));
}

// event names over a time axis. Labels that would run into each other go to a second row; what still collides
// keeps its tick alone (and its name as a tooltip)
function eventRuler(events, duration) {
  const ruler = element('div', { class: 'ruler' });
  const marks = Object.entries(events).sort((a, b) => a[1] - b[1]).map(([name, t]) => {
    const mark = element('span', { class: 'event', title: `${words(name)}, ${seconds(t)}`, style: { left: percent(t, duration) } },
                         element('span', { class: 'event-name', text: words(name) }));
    ruler.append(mark);
    return { mark, t };
  });
  const layout = () => {
    const width = ruler.clientWidth;
    if (!width) return;
    const taken = [-Infinity, -Infinity];          // right edge of the last label in each row
    for (const { mark, t } of marks) {
      const name = mark.firstChild;
      const half = name.offsetWidth / 2;
      const at = width * t / duration;
      const x = Math.min(Math.max(at, half), Math.max(width - half, half));          // inside the ruler
      const row = [0, 1].find((k) => x - half >= taken[k] + 6);
      mark.dataset.row = row === undefined ? 'none' : String(row);
      name.style.setProperty('--shift', `${(x - at).toFixed(1)}px`);
      if (row !== undefined) taken[row] = x + half;
    }
  };
  new ResizeObserver(layout).observe(ruler);
  return ruler;
}

// a bar per relation over its window, and a paler one over its lead times
function relationBars(relation, duration) {
  const from = Math.max(relation.start - (relation.lead_in || 0), 0);
  const to = Math.min(relation.end + (relation.lead_out || 0), duration);
  const colour = { '--c': RELATION_COLORS[relation.type] };
  return [element('span', { class: 'ramp', style: { ...colour, left: percent(from, duration), width: percent(to - from, duration) } }),
          element('span', { class: 'bar', style: { ...colour, left: percent(relation.start, duration), width: percent(relation.end - relation.start, duration) } })];
}

// the instants of a scene in order: its events, and the relations that start or end at each
function sceneSteps(meta) {
  const marks = new Map();
  const at = (t) => {
    const key = Math.round(t * 1000);
    if (!marks.has(key)) marks.set(key, { t, names: [], starts: [], ends: [] });
    return marks.get(key);
  };
  for (const [name, t] of Object.entries(meta.events)) at(t).names.push(name);
  for (const relation of meta.relations) {
    at(relation.start).starts.push(relation);
    at(relation.end).ends.push(relation);
  }
  return [...marks.values()].sort((a, b) => a.t - b.t);
}

// ---- recorded clips: posters first, played only while they are on screen ----------------------------------------------
const onScreen = new Set();
let suspended = false;          // while the inspector covers the page
function syncClip(video) {
  if (onScreen.has(video) && !suspended && !calm && !document.hidden) video.play().catch(() => {});
  else if (!calm) video.pause();
}
const clipWatcher = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (entry.isIntersecting) onScreen.add(entry.target);
    else onScreen.delete(entry.target);
    syncClip(entry.target);
  }
}, { threshold: 0.3 });
document.addEventListener('visibilitychange', () => onScreen.forEach(syncClip));
function suspendClips(value) {
  suspended = value;
  onScreen.forEach(syncClip);
}

function video(file, text) {
  const node = element('video', { muted: true, loop: true, playsinline: true, preload: 'none', tabindex: '-1', 'aria-label': text, src: `${MEDIA}/${file}` });
  node.muted = true;
  return node;
}

// the clip of a scene, or a quiet placeholder while the scene is not built. overlay: also the clip with relations
function clip(name, { text = '', overlay = false } = {}) {
  if (!built(name)) {
    return { element: element('div', { class: 'clip planned' }, tag('In production', 'quiet')), base: null, over: null };
  }
  const base = video(`${name}.mp4`, text);
  base.poster = `${MEDIA}/${name}.jpg`;
  const box = element('div', { class: 'clip' }, base);
  base.addEventListener('error', () => box.classList.add('missing'));
  clipWatcher.observe(base);
  let over = null;
  if (overlay && manifest.scenes[name].overlay) {
    over = video(`${name}.rel.mp4`, `${text} With relations drawn.`);
    over.classList.add('over');
    over.addEventListener('loadeddata', () => over.classList.add('ready'));
    over.addEventListener('error', () => over.remove());
    box.append(over);
  }
  if (calm) {          // nothing moves by itself: a button plays the clip
    const toggle = button('', { kind: 'clip-play', glyph: 'play', 'aria-label': 'Play this clip' });
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      if (base.paused) base.play().catch(() => {});
      else base.pause();
    });
    const show = () => {
      toggle.replaceChildren(icon(base.paused ? 'play' : 'pause'));
      toggle.setAttribute('aria-label', base.paused ? 'Play this clip' : 'Pause this clip');
    };
    base.addEventListener('play', show);
    base.addEventListener('pause', show);
    box.append(toggle);
  }
  return { element: box, base, over };
}

// ---- the player: a stage with its toolbar and its relation timeline --------------------------------------------------
let players = 0;
function createPlayer({ layers = { mesh: true, skeleton: false, relations: true }, actions = [] } = {}) {
  const serial = ++players;
  const canvas = element('div', { class: 'stage-canvas' });
  const title = element('div', { class: 'stage-title' });
  const hint = element('div', { class: 'stage-hint', 'aria-hidden': 'true', text: 'Drag to orbit \u00B7 scroll to zoom' });
  const status = element('div', { class: 'stage-status', role: 'status' });
  const stage = element('div', { class: 'stage' }, canvas, title, hint, status,
                        actions.length > 0 && element('div', { class: 'stage-actions' }, ...actions));
  const play = button('', { kind: 'play-button', glyph: 'pause', 'aria-label': 'Pause' });
  const clock = element('output', { class: 'clock', 'aria-label': 'Time', text: '0.00 / 0.00 s' });
  const toggles = Object.fromEntries(['mesh', 'skeleton', 'relations'].map((key) =>
    [key, button(key[0].toUpperCase() + key.slice(1), { kind: 'toggle', 'aria-pressed': String(!!layers[key]) })]));
  const speed = element('select', { id: `speed-${serial}`, 'aria-label': 'Playback speed' },
                        ...[0.25, 0.5, 1, 2].map((rate) => element('option', { value: rate, selected: rate === 1, text: `${rate}\u00D7` })));
  const reset = button('Reset view', { kind: 'ghost', glyph: 'reset' });
  const timeline = element('div', { class: 'timeline', 'aria-label': 'Relations over time' });
  const toolbar = element('div', { class: 'toolbar' },
                          element('div', { class: 'toolbar-group' }, play, clock),
                          element('div', { class: 'toolbar-group layers', role: 'group', 'aria-label': 'Layers' }, ...Object.values(toggles)),
                          element('div', { class: 'toolbar-group end' }, speed, reset));
  const root = element('div', { class: 'player' }, stage, toolbar, timeline);

  let viewer = null;
  try {
    viewer = new SceneViewer(canvas, { autoplay: !calm });
    viewer.show(layers);
  } catch (error) {
    console.error(error);
  }
  let current = null;          // the card of the scene on stage
  let playhead = null;
  const listeners = [];

  function say(text, kind = '') {
    status.hidden = !text;
    status.className = `stage-status ${kind}`.trim();
    status.replaceChildren(...(kind === 'loading' ? [element('span', { class: 'spinner', 'aria-hidden': 'true' })] : []),
                           ...(kind === 'planned' ? [tag('In production', 'quiet')] : []), element('span', { text }));
  }
  function showState() {
    const playing = !!viewer && viewer.playing;
    play.replaceChildren(icon(playing ? 'pause' : 'play'));
    play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }
  function showTime(t) {
    if (!current) return;
    clock.textContent = `${t.toFixed(2)} / ${current.duration.toFixed(2)} s`;
    if (playhead) {
      playhead.style.left = percent(t, current.duration);
      playhead.parentElement.setAttribute('aria-valuenow', t.toFixed(2));
    }
    for (const listener of listeners) listener(t, current);
  }

  if (viewer) {
    play.addEventListener('click', () => { if (viewer.playing) viewer.pause(); else viewer.play(); });
    viewer.addEventListener('state', showState);
    viewer.addEventListener('time', (event) => showTime(event.detail));
    speed.addEventListener('change', () => { viewer.speed = Number(speed.value); });
    reset.addEventListener('click', () => viewer.resetCamera());
    for (const [key, toggle] of Object.entries(toggles)) {
      toggle.addEventListener('click', () => {
        viewer.show({ [key]: !viewer.shown[key] });
        // without its surfaces a body is drawn as its skeleton, whatever the skeleton switch says
        for (const [name, node] of Object.entries(toggles)) {
          node.setAttribute('aria-pressed', String(viewer.shown[name] || (name === 'skeleton' && !viewer.shown.mesh)));
        }
        toggles.skeleton.disabled = !viewer.shown.mesh;
      });
    }
    canvas.addEventListener('pointerdown', () => hint.classList.add('seen'), { once: true });
  }

  function buildTimeline(meta) {
    const row = (name, track, type) => [element('div', { class: 'tl-label' }, type && dot(type), element('span', { text: name })), track];
    timeline.replaceChildren(...row('events', eventRuler(meta.events, meta.duration)));
    for (const relation of meta.relations) {
      const track = element('div', { class: 'tl-track', title: `${relation.id}: ${RELATION_NAMES[relation.type]} (${formal(relation.type)}), ${seconds(relation.start)} to ${seconds(relation.end)}, ${measured(relation)}` },
                            ...relationBars(relation, meta.duration));
      timeline.append(...row(relation.id, track, relation.type));
    }
    if (!meta.relations.length) timeline.append(...row('no relations', element('div', { class: 'tl-track' })));
    const axis = element('div', { class: 'tl-axis', 'aria-hidden': 'true' });
    const stride = meta.duration > 12 ? 2 : 1;
    for (let k = 0; k <= meta.duration; k += stride) axis.append(element('span', { text: String(k), style: { left: percent(k, meta.duration) } }));
    timeline.append(...row('seconds', axis));
    const scrub = element('div', { class: 'scrub', role: 'slider', tabindex: '0', 'aria-label': 'Time', 'aria-valuemin': '0',
                                   'aria-valuemax': meta.duration.toFixed(2), 'aria-valuenow': '0' });
    playhead = element('div', { class: 'playhead' });
    scrub.append(playhead);
    timeline.append(scrub);
    if (!viewer) return;
    const seek = (event) => {
      const box = scrub.getBoundingClientRect();
      viewer.setTime(meta.duration * Math.min(Math.max((event.clientX - box.left) / box.width, 0), 1));
    };
    scrub.addEventListener('pointerdown', (event) => {
      scrub.setPointerCapture(event.pointerId);
      viewer.pause();
      seek(event);
    });
    scrub.addEventListener('pointermove', (event) => { if (scrub.hasPointerCapture(event.pointerId)) seek(event); });
    scrub.addEventListener('keydown', (event) => {
      const step = { ArrowLeft: -1 / meta.fps, ArrowRight: 1 / meta.fps, PageDown: -0.5, PageUp: 0.5, Home: -meta.duration, End: meta.duration }[event.key];
      if (step === undefined) return;
      event.preventDefault();
      viewer.pause();
      viewer.setTime(viewer.time + step);
    });
  }

  let request = 0;
  return {
    element: root,
    viewer,
    get meta() { return current; },
    onTime(listener) { listeners.push(listener); },
    seek(t) {
      if (viewer && current) viewer.setTime(t);
    },
    // put a scene on the stage; resolves to its card, to null when a later call replaced this one, to false
    // when the scene could not be loaded
    async load(name, heading = '') {
      const mine = ++request;
      title.textContent = heading;
      say('Loading scene', 'loading');
      try {
        const meta = viewer ? await viewer.load(BASE, name) : await card(name);
        if (!meta || mine !== request) return null;
        current = meta;
        root.classList.remove('idle');
        buildTimeline(meta);
        if (viewer) viewer.setTime(0);
        showTime(0);
        showState();
        say(viewer ? '' : 'This browser could not start WebGL, so the scene is not drawn.', 'error');
        return meta;
      } catch (error) {
        if (mine !== request) return null;
        console.error(error);
        say('This scene could not be loaded.', 'error');
        return false;
      }
    },
    // a scene that is not built yet: an empty stage that says so
    planned(heading = '') {
      request++;
      current = null;
      playhead = null;
      root.classList.add('idle');          // nothing to play: the toolbar rests
      if (viewer) viewer.clear();
      title.textContent = heading;
      timeline.replaceChildren();
      clock.textContent = '0.00 / 0.00 s';
      showState();
      say('This scene is being produced and will appear here.', 'planned');
    },
    dispose() {
      request++;
      if (viewer) viewer.dispose();
      root.remove();
    },
  };
}

// ---- the titles and leads of the three parts ---------------------------------------------------------------------------
function headings() {
  for (const key of ['authoring', 'mechanisms', 'validation']) {
    $(`${key}-title`).textContent = manifest[key].title;
    $(`${key}-lead`).textContent = manifest[key].lead || '';
  }
}

// ---- part 1: four scenes to enter, each with its version history ---------------------------------------------------------
function authoring() {
  const entries = manifest.authoring.entries;
  const report = button('Scene report', { kind: 'stage-button', glyph: 'open' });
  const player = createPlayer({ actions: [report] });
  $('authoring-player').append(player.element);
  const session = $('session');
  const state = { entry: -1, version: 0 };
  report.addEventListener('click', () => {
    const scene = entries[state.entry].versions[state.version].scene;
    if (built(scene)) openInspector(scene);
  });

  const tabs = entries.map((entry, k) => {
    const first = entry.versions[0].scene;
    const thumb = built(first) ? element('img', { src: `${MEDIA}/${first}.jpg`, alt: '', loading: 'lazy' }) : null;
    const tab = element('button', { type: 'button', role: 'tab', class: 'entry', id: `entry-${entry.id}`, 'aria-selected': 'false',
                                    'aria-controls': 'workspace', tabindex: '-1' },
                        element('span', { class: thumb ? 'entry-thumb' : 'entry-thumb planned' }, thumb),
                        element('span', { class: 'entry-text' }, element('span', { class: 'entry-tag', text: entry.tagline }),
                                element('span', { class: 'entry-title', text: entry.title }),
                                element('span', { class: 'entry-cast', text: entry.cast.join(', ') }),
                                !entry.versions.some((version) => built(version.scene)) && tag('In production', 'quiet')));
    tab.addEventListener('click', () => select(k, 0, { user: true }));
    tab.addEventListener('keydown', (event) => {
      const to = { ArrowRight: k + 1, ArrowDown: k + 1, ArrowLeft: k - 1, ArrowUp: k - 1, Home: 0, End: entries.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      const next = (to + entries.length) % entries.length;
      tabs[next].focus();
      select(next, 0, { user: true });
    });
    return tab;
  });
  $('entries').append(...tabs);

  // the panel beside the stage: instruction, suggested edits, versions, steps. Built once per entrance
  let panel = null;
  function buildSession(entry) {
    const chips = element('div', { class: 'chips' });
    const versions = entry.versions.map((version, k) => {
      const pick = element('button', { type: 'button', class: 'version-pick', 'aria-pressed': 'false' },
                           element('span', { class: 'version-label', text: versionLabel(version, k) }),
                           element('span', { class: 'version-text', text: k ? version.instruction : 'Initial instruction' }),
                           !built(version.scene) && tag('In production', 'quiet'));
      pick.addEventListener('click', () => select(state.entry, k, { user: true }));
      const changes = version.changes && version.changes.length
        ? element('ul', { class: 'changes', 'aria-label': `Configuration changes of ${versionLabel(version, k)}` },
                  ...version.changes.map((change) => element('li', {}, element('code', { text: change }))))
        : null;
      return { pick, item: element('li', { class: 'version' }, pick, changes) };
    });
    const steps = element('div', { class: 'steps-host' });
    session.replaceChildren(
      element('section', { class: 'block' }, label('Instruction', 'h3'), prompt(entry.versions[0].instruction, 'typed'), chips),
      element('section', { class: 'block' }, label('Version history', 'h3'), element('ol', { class: 'versions' }, ...versions.map((v) => v.item))),
      element('section', { class: 'block' }, label('Interaction steps', 'h3'), steps));
    return { chips, versions, steps, marks: [] };
  }
  function markVersion(entry, at) {
    panel.versions.forEach((version, k) => {
      version.pick.setAttribute('aria-pressed', String(k === at));
      version.item.classList.toggle('past', k < at);
    });
    // the edits that come after this version, as suggestions; each one selects its version
    const next = entry.versions.map((version, k) => ({ version, k })).filter(({ k }) => k > at);
    const chip = ({ version, k }) => {
      const node = button(version.instruction, { kind: 'chip' });
      node.append(icon('arrow'));
      node.addEventListener('click', () => {
        select(state.entry, k, { user: true });
        panel.versions[k].pick.focus();
      });
      return node;
    };
    const restart = button(`Back to ${versionLabel(entry.versions[0], 0)}`, { kind: 'chip plain' });
    restart.addEventListener('click', () => {
      select(state.entry, 0, { user: true });
      panel.versions[0].pick.focus();
    });
    panel.chips.replaceChildren(element('span', { class: 'chips-label', text: next.length ? 'Try a follow-up edit' : 'Latest version' }),
                                ...(next.length ? next.map(chip) : entry.versions.length > 1 ? [restart] : []));
  }
  function buildSteps(meta) {
    panel.marks = sceneSteps(meta).map((step) => {
      const names = step.names.length ? step.names.map(words).join(', ')
        : step.t === 0 ? 'start' : Math.abs(step.t - meta.duration) < 1e-6 ? 'end' : '';
      const node = element('button', { type: 'button', class: 'step' },
                           element('span', { class: 'step-time', text: seconds(step.t) }),
                           element('span', { class: 'step-body' },
                                   names && element('span', { class: step.names.length ? 'step-name' : 'step-name quiet', text: names }),
                                   element('span', { class: 'step-relations' },
                                           ...step.starts.map((r) => relationChip(r.type, `${r.id} starts`)),
                                           ...step.ends.map((r) => relationChip(r.type, `${r.id} ends`, true)))));
      node.addEventListener('click', () => {
        if (player.viewer) player.viewer.pause();
        player.seek(step.t);
      });
      return { t: step.t, node };
    });
    panel.steps.replaceChildren(element('ol', { class: 'steps' }, ...panel.marks.map((mark) => element('li', {}, mark.node))));
  }
  player.onTime((t) => {
    if (!panel) return;
    let last = null;
    for (const mark of panel.marks) if (mark.t <= t + 1e-3) last = mark;
    for (const mark of panel.marks) mark.node.classList.toggle('on', mark === last);
  });

  async function select(at, version = 0, { user = false } = {}) {
    const entry = entries[at];
    if (state.entry !== at) panel = buildSession(entry);
    Object.assign(state, { entry: at, version });
    tabs.forEach((tab, k) => {
      tab.setAttribute('aria-selected', String(k === at));
      tab.tabIndex = k === at ? 0 : -1;
    });
    $('workspace').setAttribute('aria-labelledby', tabs[at].id);
    markVersion(entry, version);
    const { scene } = entry.versions[version];
    const name = versionLabel(entry.versions[version], version);
    panel.marks = [];
    report.disabled = !built(scene);
    if (!built(scene)) {
      player.planned(`${entry.title} \u00B7 ${name}`);
      panel.steps.replaceChildren(element('p', { class: 'quiet-note', text: 'The steps appear when this version is built.' }));
      return;
    }
    panel.steps.replaceChildren(element('p', { class: 'quiet-note', text: 'Loading' }));
    const meta = await player.load(scene, `${manifest.scenes[scene].title} \u00B7 ${name}`);
    if (state.entry !== at || state.version !== version) return;
    if (!meta) {
      if (meta === false) panel.steps.replaceChildren(element('p', { class: 'quiet-note', text: 'The scene could not be loaded.' }));
      return;
    }
    buildSteps(meta);
    if (user) writeHash(`scene-${slug(scene)}`);
  }

  return {
    player,
    // the entrance and version that show this scene, if any
    find(scene) {
      for (const [at, entry] of entries.entries()) {
        const version = entry.versions.findIndex((item) => item.scene === scene);
        if (version >= 0) return { at, version };
      }
      return null;
    },
    select,
  };
}

// ---- the card of parts 2 and 3: a recorded clip with its timeline. It shows the surfaces; hover, focus or a tap adds
// the relations
// build the strip of a card when it comes near the screen, not before
const nearby = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    nearby.unobserve(entry.target);
    entry.target.dispatchEvent(new Event('nearby'));
  }
}, { rootMargin: '400px' });

// demo: { scene, title, id, cast, summary, instruction, focus, chain }; context: what the inspector says above the title
function demoCard(demo, context) {
  const ready = built(demo.scene);
  const media = clip(demo.scene, { text: demo.summary || demo.instruction || demo.title, overlay: true });
  const hint = element('span', { class: 'strip-hint', text: 'Hover or tap the clip to see its relations and events' });
  const legend = element('span', { class: 'strip-legend' });
  const lanes = element('div', { class: 'strip-lanes' });
  const strip = element('div', { class: 'strip' }, element('div', { class: 'strip-head' }, hint, legend), lanes);
  const reveal = button('Relations', { kind: 'toggle', glyph: 'relations', 'aria-pressed': 'false' });
  const inspect = button('Open in inspector', { kind: 'button', glyph: 'open' });
  const article = element('article', { class: `demo${ready ? '' : ' is-planned'}${media.over ? ' has-overlay' : ''}`, 'data-active': 'false' },
                          element('div', { class: 'demo-media' }, media.element),
                          ready && strip,
                          element('div', { class: 'demo-body' },
                                  element('h4', {}, demo.id && element('span', { class: 'case-id', text: demo.id }), element('span', { text: demo.title })),
                                  demo.cast && element('p', { class: 'cast', text: demo.cast }),
                                  demo.instruction && prompt(demo.instruction),
                                  demo.summary && element('p', { class: 'summary', text: demo.summary }),
                                  demo.chain && element('ol', { class: 'chain', 'aria-label': 'Events in order' },
                                                        ...demo.chain.map((name) => element('li', {}, element('span', { text: name })))),
                                  demo.focus && element('p', { class: 'focus' }, element('span', { class: 'label', text: 'Focus' }), element('span', { text: demo.focus })),
                                  ready && element('div', { class: 'demo-actions' }, reveal, inspect)));
  if (!ready) return article;

  const { base, over } = media;
  let meta = null;
  let playhead = null;
  let poster = 0;          // the time of the poster frame: where both clips rest when nothing may move
  article.addEventListener('nearby', async () => {
    try {
      meta = await card(demo.scene);
    } catch (error) {
      console.error(error);
      return;
    }
    const first = meta.relations[0];
    poster = first ? (first.start + first.end) / 2 : meta.duration / 2;
    legend.append(...[...new Set(meta.relations.map((relation) => relation.type))].map((type) => relationChip(type)));
    playhead = element('div', { class: 'strip-playhead' });
    lanes.append(eventRuler(meta.events, meta.duration),
                 element('div', { class: 'strip-tracks', style: { '--rows': String(Math.max(meta.relations.length, 1)) } },
                         ...meta.relations.map((relation) => element('div', { class: 'strip-track', title: `${relation.id}: ${RELATION_NAMES[relation.type]} (${formal(relation.type)})` },
                                                                     ...relationBars(relation, meta.duration))),
                         playhead));
  });
  nearby.observe(article);

  const state = { hover: false, focus: false, pinned: false };
  let active = false;
  let frame = 0;
  let synced = 0;
  function follow(now) {
    frame = requestAnimationFrame(follow);
    if (meta && playhead && Number.isFinite(base.currentTime)) playhead.style.left = percent(base.currentTime % meta.duration, meta.duration);
    if (!over || !over.classList.contains('ready')) return;
    if (!base.paused && over.paused) over.play().catch(() => {});
    if (base.paused && !over.paused) over.pause();
    const apart = Math.abs(over.currentTime - base.currentTime);
    if (apart > 0.12 && apart < base.duration - 0.12 && now - synced > 400) {          // keep the two clips on one frame
      over.currentTime = base.currentTime;
      synced = now;
    }
  }
  function apply() {
    const on = state.hover || state.focus || state.pinned;
    reveal.setAttribute('aria-pressed', String(state.pinned));
    if (on === active) return;
    active = on;
    article.dataset.active = String(on);
    cancelAnimationFrame(frame);
    if (!on) {
      if (over) over.pause();
      return;
    }
    if (over) {
      over.preload = 'auto';
      if (calm && base.paused && base.currentTime === 0) {          // rest both on the frame of the poster
        base.preload = 'auto';
        base.currentTime = poster;
      }
      over.currentTime = base.currentTime;
    }
    frame = requestAnimationFrame(follow);
  }
  article.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') { state.hover = true; apply(); } });
  article.addEventListener('pointerleave', () => { state.hover = false; apply(); });
  const focused = () => { state.focus = article.matches(':has(:focus-visible)'); apply(); };
  article.addEventListener('focusin', focused);
  article.addEventListener('focusout', () => requestAnimationFrame(focused));
  const pin = () => { state.pinned = !state.pinned; apply(); };
  media.element.addEventListener('click', pin);
  reveal.addEventListener('click', pin);
  inspect.addEventListener('click', () => openInspector(demo.scene, context));
  return article;
}

// ---- part 2: the relations, then six mechanisms with two demos each ----------------------------------------------------
function mechanisms() {
  const body = $('mechanisms-body');
  const key = manifest.mechanisms.relations || [];
  for (const item of key) FORMAL[item.type] = item.name;
  if (key.length) {
    body.append(element('dl', { class: 'relation-key', 'aria-label': 'The relations' },
                        ...key.map((item) => element('div', { class: 'relation-term' },
                                                     element('dt', {}, relationChip(item.type), element('span', { class: 'formal', text: item.name })),
                                                     element('dd', { text: item.definition })))));
  }
  manifest.mechanisms.parts.forEach((part, k) => {
    // the relations its demos use, in the order of the key
    const used = new Set(part.demos.flatMap((demo) => (manifest.scenes[demo.scene] || {}).relations || []));
    const types = [...Object.keys(RELATION_NAMES).filter((type) => used.has(type))];
    body.append(element('section', { class: 'mechanism', id: `mechanism-${part.id}`, 'aria-labelledby': `mechanism-${part.id}-title` },
                        element('header', { class: 'mechanism-head' },
                                element('span', { class: 'mechanism-number', text: `2.${k + 1}` }),
                                element('h3', { id: `mechanism-${part.id}-title`, text: part.title }),
                                element('p', { text: part.lead }),
                                types.length > 0 && element('p', { class: 'mechanism-relations' }, element('span', { class: 'label', text: 'Relations' }),
                                                        ...types.map((type) => relationChip(type)))),
                        element('div', { class: 'demo-grid' }, ...part.demos.map((demo) => demoCard(demo, { label: `Part 2 \u00B7 ${demo.title}`, tabs: [] })))));
  });
}

// ---- part 3: four groups of eight cases. A group is a row of cards like those of part 2, two in view, that slides
// sideways: by its arrows, its dots, the keyboard, a swipe or a drag
function carousel(slides, name) {
  const rail = element('div', { class: 'rail', tabindex: '0', role: 'group', 'aria-roledescription': 'carousel', 'aria-label': name }, ...slides);
  const previous = button('', { kind: 'icon-button', glyph: 'previous', 'aria-label': 'Previous cases' });
  const next = button('', { kind: 'icon-button', glyph: 'next', 'aria-label': 'Next cases' });
  const position = element('output', { class: 'rail-position', 'aria-label': 'Cases in view' });
  const dots = element('div', { class: 'rail-dots' });
  const count = slides.length;
  const stride = () => slides[0].getBoundingClientRect().width + (parseFloat(getComputedStyle(rail).columnGap) || 0);          // from one card to the next
  const inView = () => Math.max(1, Math.round((rail.clientWidth - slides[0].getBoundingClientRect().width) / stride()) + 1);
  const first = () => Math.min(Math.max(Math.round(rail.scrollLeft / stride()), 0), count - 1);
  const go = (to, smooth = !calm) => rail.scrollTo({ left: Math.min(Math.max(to, 0), count - inView()) * stride(), behavior: smooth ? 'smooth' : 'auto' });
  function show() {
    if (!rail.clientWidth) return;
    const per = inView();
    const at = Math.min(first(), count - per);
    position.textContent = per > 1 ? `${at + 1}\u2013${at + per} / ${count}` : `${at + 1} / ${count}`;
    previous.disabled = rail.scrollLeft < 2;
    next.disabled = rail.scrollLeft > rail.scrollWidth - rail.clientWidth - 2;
    const pages = Math.ceil(count / per);
    if (dots.childElementCount !== pages) {
      dots.replaceChildren(...Array.from({ length: pages }, (_, page) => {
        const dotButton = element('button', { type: 'button', class: 'rail-dot', tabindex: '-1', 'aria-label': `Cases ${page * per + 1} to ${Math.min((page + 1) * per, count)}` });
        dotButton.addEventListener('click', () => go(page * inView()));
        return dotButton;
      }));
    }
    const page = Math.min(Math.ceil(at / per), pages - 1);
    [...dots.children].forEach((node, k) => node.setAttribute('aria-current', String(k === page)));
  }
  previous.addEventListener('click', () => go(first() - inView()));
  next.addEventListener('click', () => go(first() + inView()));
  rail.addEventListener('scroll', show, { passive: true });
  new ResizeObserver(show).observe(rail);

  // a mouse drags the row like a finger does. The cards snap again once the row has come to rest
  let drag = null;
  let settle = 0;
  const rest = () => { clearTimeout(settle); rail.classList.remove('dragging'); };
  rail.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    drag = { x: event.clientX, left: rail.scrollLeft, id: event.pointerId, moved: false };
  });
  rail.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const by = event.clientX - drag.x;
    if (!drag.moved) {
      if (Math.abs(by) < 6) return;
      drag.moved = true;
      rest();
      rail.classList.add('dragging');
      rail.setPointerCapture(event.pointerId);
    }
    rail.scrollLeft = drag.left - by;
  });
  const release = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const { moved, x } = drag;
    drag = null;
    if (!moved) return;
    const by = event.clientX - x;
    const at = rail.scrollLeft / stride();
    go(Math.abs(by) < 40 ? Math.round(at) : by < 0 ? Math.ceil(at) : Math.floor(at));
    rail.addEventListener('scrollend', rest, { once: true });
    settle = setTimeout(rest, 700);
    // the click that ends a drag is not a click on a card
    const swallow = (click) => { click.stopPropagation(); click.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
  };
  rail.addEventListener('pointerup', release);
  rail.addEventListener('pointercancel', release);
  rail.addEventListener('dragstart', (event) => event.preventDefault());
  return { rail, dots, controls: element('div', { class: 'rail-controls' }, position, previous, next) };
}

function validation() {
  const body = $('validation-body');
  // a case as a card of part 2. Where the group fixes the cast, the sentence is what differs: it is shown as an instruction
  const caseCard = (group, item) => demoCard(
    { scene: item.scene, id: item.id, title: item.note || item.cast || item.id, cast: item.note ? item.cast : null,
      instruction: group.cast ? item.text : null, summary: group.cast ? null : item.text, chain: item.chain },
    { label: `${manifest.validation.title} \u00B7 ${item.id}`, tabs: [] });

  for (const group of manifest.validation.groups) {
    const id = `group-${group.id.toLowerCase()}`;
    const row = carousel(group.cases.map((item) => caseCard(group, item)), `${group.title}: ${group.cases.length} cases`);
    $('group-links').append(element('a', { href: `#${id}` }, element('span', { class: 'group-letter', text: group.id }), element('span', { text: group.title })));
    body.append(element('section', { class: 'group', id, 'aria-labelledby': `${id}-title` },
                        element('header', { class: 'group-head' },
                                element('span', { class: 'mechanism-number', 'aria-hidden': 'true', text: group.id }),
                                element('h3', { id: `${id}-title`, text: group.title }),
                                row.controls,
                                group.lead && element('p', { text: group.lead })),
                        group.instruction && element('div', { class: 'shared' }, label('One instruction for all eight', 'h4'), prompt(group.instruction)),
                        group.cast && element('div', { class: 'shared' }, label('One cast for all eight', 'h4'),
                                              element('ul', { class: 'cast-list' }, ...group.cast.split(/,\s*|\s+and\s+/).filter(Boolean).map((name) => element('li', { text: name })))),
                        row.rail, row.dots));
  }
}

// ---- the inspector: one scene, live, with its timeline and its report --------------------------------------------------------
const inspector = { player: null, scene: null, context: null, resume: false };
let page = null;          // part 1, once it is built

// where the manifest shows a scene: the label over the title, and the scenes that belong with it
function contextOf(name) {
  for (const entry of manifest.authoring.entries) {
    if (entry.versions.some((version) => version.scene === name)) {
      return { label: `${manifest.authoring.title} \u00B7 ${entry.title}`, tabs: entry.versions.map((version, k) => ({ label: versionLabel(version, k), scene: version.scene })) };
    }
  }
  for (const part of manifest.mechanisms.parts) {
    const demo = part.demos.find((item) => item.scene === name);
    if (demo) return { label: `Part 2 \u00B7 ${demo.title}`, tabs: [] };
  }
  for (const group of manifest.validation.groups) {
    for (const item of group.cases) {
      if (item.scene === name) return { label: `${manifest.validation.title} \u00B7 ${item.id}`, tabs: [] };
    }
  }
  return { label: 'Scene', tabs: [] };
}

// ---- the inspector's chart for a relation that moves roots: what it measures over time, in the plan and solved --------
const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attributes = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function constraintChart(relation, fps) {
  const series = relation.series;
  const what = relation.type === 'distance' ? 'Range' : 'Gap between footprints';
  const target = relation.type === 'distance' ? `${series.target} m asked` : `${series.target} m clearance asked`;
  const times = series.solved.map((_, k) => k * series.step / fps);
  const values = [...series.plan, ...series.solved, series.target].filter((v) => v !== null);
  let low = Math.min(...values, 0);
  let high = Math.max(...values);
  const pad = (high - low) * 0.08 || 0.1;
  low = Math.min(low, 0) - (low < 0 ? pad : 0);
  high += pad;
  const W = 520, H = 190, L = 44, R = 12, T = 12, B = 26;
  const x = (t) => L + (W - L - R) * t / times.at(-1);
  const y = (v) => T + (H - T - B) * (1 - (v - low) / (high - low));
  const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img',
                             'aria-label': `${what} over time, plan and solved; ${target}. ${measured(relation)}.` });
  // recessive grid and axes: four steps on y, whole seconds on x
  const ticks = 4;
  for (let k = 0; k <= ticks; k++) {
    const v = low + (high - low) * k / ticks;
    chart.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' }));
    const label = svg('text', { x: L - 6, y: y(v) + 3.5, class: 'tick', 'text-anchor': 'end' });
    label.textContent = `${v.toFixed(2)}`;
    chart.append(label);
  }
  for (let t = 0; t <= times.at(-1) + 1e-9; t += 1) {
    const label = svg('text', { x: x(t), y: H - 8, class: 'tick', 'text-anchor': 'middle' });
    label.textContent = `${t} s`;
    chart.append(label);
  }
  if (low < 0) chart.append(svg('line', { x1: L, x2: W - R, y1: y(0), y2: y(0), class: 'axis' }));
  chart.append(svg('line', { x1: L, x2: W - R, y1: y(series.target), y2: y(series.target), class: 'target' }));
  const targetLabel = svg('text', { x: W - R - 2, y: y(series.target) - 5, class: 'tick strong', 'text-anchor': 'end' });
  targetLabel.textContent = target;
  chart.append(targetLabel);
  const line = (values) => {
    let d = '';
    let pen = false;
    values.forEach((v, k) => {
      if (v === null) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(times[k]).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  chart.append(svg('path', { d: line(series.plan), class: 'plan' }),
               svg('path', { d: line(series.solved), class: 'solved', style: `stroke: ${RELATION_COLORS[relation.type]}` }));
  // hover: a crosshair and the two values at that time
  const cross = svg('line', { y1: T, y2: H - B, class: 'cross', visibility: 'hidden' });
  const dotPlan = svg('circle', { r: 4, class: 'dot-plan', visibility: 'hidden' });
  const dotSolved = svg('circle', { r: 4, class: 'dot-solved', visibility: 'hidden', style: `fill: ${RELATION_COLORS[relation.type]}` });
  chart.append(cross, dotPlan, dotSolved);
  const tip = element('div', { class: 'chart-tip', hidden: true });
  const hit = svg('rect', { x: L, y: T, width: W - L - R, height: H - T - B, class: 'hit' });
  chart.append(hit);
  const show = (event) => {
    const box = chart.getBoundingClientRect();
    const px = (event.clientX - box.left) * W / box.width;
    const k = Math.min(Math.max(Math.round((px - L) / (W - L - R) * (times.length - 1)), 0), times.length - 1);
    const plan = series.plan[k];
    const solved = series.solved[k];
    if (plan === null && solved === null) { leave(); return; }
    cross.setAttribute('x1', x(times[k]));
    cross.setAttribute('x2', x(times[k]));
    cross.setAttribute('visibility', 'visible');
    for (const [dotNode, v] of [[dotPlan, plan], [dotSolved, solved]]) {
      dotNode.setAttribute('visibility', v === null ? 'hidden' : 'visible');
      if (v !== null) { dotNode.setAttribute('cx', x(times[k])); dotNode.setAttribute('cy', y(v)); }
    }
    tip.replaceChildren(element('strong', { text: seconds(times[k]) }),
                        element('span', { text: `plan ${plan === null ? 'none' : `${plan.toFixed(3)} m`}` }),
                        element('span', { text: `solved ${solved === null ? 'none' : `${solved.toFixed(3)} m`}` }));
    tip.hidden = false;
    tip.style.left = `${100 * x(times[k]) / W}%`;
  };
  const leave = () => {
    for (const node of [cross, dotPlan, dotSolved]) node.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  };
  hit.addEventListener('pointermove', show);
  hit.addEventListener('pointerleave', leave);
  // the same numbers as a table, every half second of the window
  const rows = times.map((t, k) => [t, series.plan[k], series.solved[k]])
    .filter(([t, plan, solved], k) => (plan !== null || solved !== null) && k % Math.max(1, Math.round(0.5 * fps / series.step)) === 0);
  const table = element('details', { class: 'chart-table' }, element('summary', { text: 'Values' }),
                        element('div', { class: 'table-scroll' }, element('table', { class: 'data' },
                                element('thead', {}, element('tr', {}, ...['Time', 'Plan (m)', 'Solved (m)'].map((text) => element('th', { scope: 'col', text })))),
                                element('tbody', {}, ...rows.map(([t, plan, solved]) => element('tr', {},
                                  element('td', { class: 'num', text: seconds(t) }),
                                  element('td', { class: 'num', text: plan === null ? 'none' : plan.toFixed(3) }),
                                  element('td', { class: 'num', text: solved === null ? 'none' : solved.toFixed(3) })))))));
  const legend = element('div', { class: 'chart-legend' },
                         element('span', {}, element('i', { class: 'swatch plan' }), element('span', { text: 'Plan, before the relation' })),
                         element('span', {}, element('i', { class: 'swatch', style: { background: RELATION_COLORS[relation.type] } }), element('span', { text: 'Solved' })));
  return element('figure', { class: 'constraint' },
                 element('figcaption', {}, relationChip(relation.type, relation.id), element('span', { class: 'kind', text: `${what}, metres` })),
                 legend, element('div', { class: 'chart-box' }, chart, tip), table);
}

function reportOf(meta) {
  const info = manifest.scenes[meta.name] || {};
  const numbers = meta.numbers || {};          // the figures of the solve report that the page quotes
  const failures = [numbers.failures, meta.failures].find(Array.isArray) || [];
  const figure = (value, text) => (value === null || value === undefined ? 'none' : text(value));
  const stat = (name, value, kind = '') => element('div', { class: `stat ${kind}`.trim() }, element('dt', { text: name }), element('dd', { text: value }));
  const line = (failure) => (typeof failure === 'string' ? words(failure) : Object.entries(failure).map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`).join(', '));
  const entity = (item) => (item.kind === 'articulated'
    ? [`${item.joints} joints`, item.skeleton && `skeleton ${item.skeleton}`, item.skin_passed === true && 'skin check passed',
       item.skin_passed === false && 'skin check failed'].filter(Boolean).join(', ')
    : words(item.shape || ''));
  return [
    element('section', { class: 'block' }, label('Instruction', 'h3'), prompt(info.prompt || meta.description || meta.title),
            info.prompt && meta.description && meta.description !== info.prompt && element('p', { class: 'description', text: meta.description })),
    element('section', { class: 'block' }, label('Solve report', 'h3'),
            element('dl', { class: 'stats' },
                    stat('Failures', String(failures.length), failures.length ? 'bad' : 'good'),
                    stat('Solver passes', String(meta.solves ?? 'none')),
                    stat('Duration', seconds(meta.duration)),
                    stat('Frames', `${meta.frames ?? Math.round(meta.duration * meta.fps)} at ${Number(meta.fps)} fps`),
                    ...(meta.numbers ? [
                      stat('Largest contact error', figure(numbers.contact_error_ratio, (v) => `${(100 * v).toFixed(1)}% of the limb`)),
                      stat('Largest gaze error', figure(numbers.gaze_error_degrees, (v) => `${v.toFixed(1)}\u00B0`)),
                      stat('Gaze at its limit', figure(numbers.gaze_clamped_frames, (v) => `${v} frames`)),
                      stat('Deepest penetration', figure(numbers.penetration_depth, (v) => `${(100 * v).toFixed(1)} cm`))] : [])),
            failures.length
              ? element('ul', { class: 'failures' }, ...failures.map((failure) => element('li', { text: line(failure) })))
              : element('p', { class: 'quiet-note', text: 'No failures in the solve report.' })),
    element('section', { class: 'block' }, label(`Relations (${meta.relations.length})`, 'h3'),
            meta.relations.length
              ? element('div', { class: 'table-scroll' }, element('table', { class: 'data' },
                        element('thead', {}, element('tr', {}, ...['Relation', 'Window', 'Measured'].map((text) => element('th', { scope: 'col', text })))),
                        element('tbody', {}, ...meta.relations.map((relation) =>
                          element('tr', {}, element('th', { scope: 'row' }, relationChip(relation.type, relation.id), element('span', { class: 'kind', text: formal(relation.type) })),
                                  element('td', { class: 'num', text: `${Number(relation.start.toFixed(2))} \u2013 ${seconds(relation.end)}` }),
                                  element('td', { text: measured(relation) }))))))
              : element('p', { class: 'quiet-note', text: 'This scene couples nothing: every entity follows its own path.' })),
    ...(meta.relations.some((relation) => relation.series)
      ? [element('section', { class: 'block' }, label('Plan and solved', 'h3'),
                 element('p', { class: 'description', text: 'What the root relations measure over time: in the motion each entity planned alone, and after the relation moved its root.' }),
                 ...meta.relations.filter((relation) => relation.series).map((relation) => constraintChart(relation, meta.fps)))]
      : []),
    element('section', { class: 'block' }, label(`Entities (${meta.entities.length})`, 'h3'),
            element('div', { class: 'table-scroll' }, element('table', { class: 'data' },
                    element('thead', {}, element('tr', {}, ...['Entity', 'Kind', 'Detail'].map((text) => element('th', { scope: 'col', text })))),
                    element('tbody', {}, ...meta.entities.map((item) =>
                      element('tr', {}, element('th', { scope: 'row' }, element('code', { text: item.id })), element('td', { text: item.kind }), element('td', { text: entity(item) }))))))),
  ];
}

async function showInInspector(name) {
  inspector.scene = name;
  const { label: context, tabs } = inspector.context;
  $('inspector-context').textContent = context;
  $('inspector-title').textContent = manifest.scenes[name].title;
  $('inspector-tabs').replaceChildren(...(tabs.length > 1 ? tabs : []).map((tab) => {
    const node = button(tab.label, { kind: 'segment', 'aria-pressed': String(tab.scene === name), disabled: !built(tab.scene), title: built(tab.scene) ? null : 'In production' });
    node.addEventListener('click', () => { if (tab.scene !== inspector.scene) showInInspector(tab.scene); });
    return node;
  }));
  $('inspector-tabs').hidden = tabs.length < 2;
  const report = $('inspector-report');
  report.replaceChildren(element('p', { class: 'quiet-note', text: 'Loading the report' }));
  // a scene of part 1 is linked as #inspect-..., since #scene-... selects it in the big viewer
  writeHash(`${page && page.find(name) ? 'inspect' : 'scene'}-${slug(name)}`);
  const meta = await inspector.player.load(name);
  if (inspector.scene !== name || !inspector.player) return;
  if (!meta) {
    if (meta === false) report.replaceChildren(element('p', { class: 'quiet-note', text: 'The report could not be loaded.' }));
    return;
  }
  report.replaceChildren(...reportOf(meta));
  report.scrollTop = 0;
}

function openInspector(name, context = null) {
  if (!built(name)) return;
  const dialog = $('inspector');
  inspector.context = context || contextOf(name);
  if (!dialog.open) {
    dialog.showModal();
    suspendClips(true);
    const main = page && page.player.viewer;          // one scene moves at a time
    inspector.resume = !!main && main.playing;
    if (inspector.resume) main.pause();
    inspector.player = createPlayer({ layers: { mesh: true, skeleton: true, relations: true } });
    $('inspector-player').append(inspector.player.element);
  }
  showInInspector(name);
}

function setUpInspector() {
  const dialog = $('inspector');
  $('inspector-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });          // the backdrop
  dialog.addEventListener('close', () => {
    if (inspector.player) inspector.player.dispose();
    inspector.player = inspector.scene = null;
    $('inspector-report').replaceChildren();
    suspendClips(false);
    if (inspector.resume) page.player.viewer.play();
    if (/^#(scene|inspect)-/.test(location.hash)) writeHash('');
  });
}

// ---- navigation: the bar that follows the page, and the fragment of the address -----------------------------------------------
function writeHash(fragment) {
  try {
    history.replaceState(null, '', fragment ? `#${fragment}` : location.pathname + location.search);
  } catch (error) {
    // a sandboxed frame may refuse; the page works without the deep link
  }
}

function followSections() {
  const links = new Map([...$('topbar-links').querySelectorAll('a')].map((link) => [link.getAttribute('href').slice(1), link]));
  const spy = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const [id, link] of links) {
        if (id === entry.target.id) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      }
    }
  }, { rootMargin: '-45% 0px -50% 0px' });
  for (const id of links.keys()) spy.observe($(id));
}

// #scene-NAME opens that scene: in the big viewer when part 1 shows it, in the inspector otherwise; #inspect-NAME
// always means the inspector
function route() {
  const match = /^#(scene|inspect)-(.+)$/.exec(location.hash);
  const dialog = $('inspector');
  if (!match) {
    if (dialog.open) dialog.close();
    return false;
  }
  const name = Object.keys(manifest.scenes).find((scene) => slug(scene) === match[2]);
  if (!name) return false;
  const place = match[1] === 'scene' ? page.find(name) : null;
  if (place) {
    if (dialog.open) dialog.close();
    page.select(place.at, place.version);
    $('authoring').scrollIntoView({ behavior: calm ? 'auto' : 'smooth' });
  } else {
    openInspector(name);
  }
  return true;
}

async function main() {
  const response = await fetch(`${BASE}/scenes.json`);
  if (!response.ok) throw new Error(`scenes.json: ${response.status}`);
  manifest = await response.json();
  headings();
  setUpInspector();
  page = authoring();
  mechanisms();
  validation();
  followSections();
  const place = /^#scene-/.test(location.hash) ? page.find(Object.keys(manifest.scenes).find((scene) => `#scene-${slug(scene)}` === location.hash)) : null;
  await page.select(place ? place.at : 0, place ? place.version : 0);
  if (place) $('authoring').scrollIntoView({ behavior: 'instant' });
  else route();
  window.addEventListener('hashchange', route);
  document.documentElement.dataset.ready = 'true';
}

main().catch((error) => {
  console.error(error);
  document.documentElement.dataset.ready = 'error';
  const host = document.getElementById('authoring-player');
  if (host && !host.childElementCount) {
    host.append(element('p', { class: 'page-error', text: 'The page could not load its scenes. Serve this folder over HTTP (python -m http.server) and reload.' }));
  }
});
