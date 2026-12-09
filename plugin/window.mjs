import { PARAMS, MODES, WIDTHS, defaultState } from '../js/params.js';
import { FACTORY_PRESETS } from '../js/presets.js';
import { Knob, Fader, ModeSelector, Toggle3, Footswitch } from '../js/ui/controls.js';
import { Display } from '../js/ui/display.js';
import { parameters, toPlugin, toRack } from './parameters.mjs';

async function openRack() {
  const host = await window.phasefxHost;
  if (!host) return;

  const $ = id => document.getElementById(id);
  const preset = $('preset');
  const clear = $('clear-btn');
  const send = host.placement === 'send';
  const spec = new Map(parameters.map(control => [control.key, control]));
  const state = defaultState();
  const values = {};
  const knobs = new Map();
  const faders = new Map();
  const active = key => !(send && key === 'mix');
  let session, bulk, closed = false, redraw = 0, bulkFrame = 0;

  function localValue(key, value) {
    values[key] = value;
    state[key] = toRack(key, value);
  }

  for (const { key, default: initial } of parameters) {
    const value = host.get(key);
    localValue(key, !active(key) ? 1 : Number.isFinite(value) ? value : initial);
  }

  function finish(gesture = session) {
    if (!session || session !== gesture) return;
    session = undefined;
    host.endEdit();
  }

  function write(key, requested, gesture) {
    if (closed || bulk && bulk !== gesture || !active(key) || !Number.isFinite(requested)) return false;
    const { min, max, event } = spec.get(key);
    const clamped = Math.min(max, Math.max(min, requested));
    const value = event ? Math.round(clamped) : clamped;
    if (values[key] === value) return false;
    if (session !== gesture) {
      finish();
      host.beginEdit();
      session = gesture;
    }
    localValue(key, value);
    host.set(key, value);
    scheduleRender();
    return true;
  }

  function edit(key, value) {
    const gesture = {};
    const changed = write(key, toPlugin(key, value), gesture);
    finish(gesture);
    return changed;
  }

  function bind(control, change) {
    let drag;
    control.onStart = () => { drag = {}; };
    control.onEnd = () => { if (drag) finish(drag); drag = undefined; };
    control.onChange = (key, value) => {
      const valid = drag ? write(key, toPlugin(key, value), drag) : edit(key, value);
      if (valid) change(key);
      else scheduleRender();
    };
  }

  function addKnob(parent, id, size) {
    const p = PARAMS[id];
    const knob = new Knob(parent, { id, label: p.label, long: p.long, def: p.def, fmt: p.fmt, size, bipolar: p.bipolar });
    knobs.set(id, knob);
    if (!active(id)) {
      knob.knob.setAttribute('aria-disabled', 'true');
      knob.knob.tabIndex = -1;
      knob.wrap.classList.add('inactive');
    } else bind(knob, show);
  }

  for (const id of ['decay', 'filter', 'depth', 'mix']) addKnob($('main-knobs'), id);
  const mode = new ModeSelector($('main-knobs'), MODES, state.mode);
  bind(mode, show);
  for (const id of ['x', 'y', 'stretch']) {
    const p = PARAMS[id];
    const fader = new Fader($('faders'), { id, label: p.label, def: p.def, fmt: p.fmt });
    faders.set(id, fader);
    bind(fader, show);
  }
  const width = new Toggle3($('width-switch'), {
    id: 'width', label: 'WIDTH', options: ['W', 'M', 'N'],
    titles: [WIDTHS[2], WIDTHS[1], WIDTHS[0]], value: 2 - state.width,
  });
  width.onChange = (id, value) => { edit(id, 2 - value); show(id); };
  const sustain = new Footswitch($('fs-sustain'), { id: 'sustain', label: 'SUSTAIN', momentary: true, ledClass: 'led-sustain' });
  bind(sustain, () => {});

  for (const [group, ids] of Object.entries({
    'g-room': ['predelay', 'size', 'diffusion', 'damping'], 'g-tone': ['rate', 'lowcut', 'lofi'],
    'g-dyn': ['duck', 'sens'], 'g-level': ['outGain'],
  })) {
    for (const id of ids) addKnob($(group), id, 'sm');
  }

  function show(key) {
    const current = MODES[state.mode];
    if (key === 'mode') display.showValue('MODE', current.name);
    else if (key === 'width') display.showValue('WIDTH', WIDTHS[state.width]);
    else if (key === 'x' || key === 'y') display.showValue(key.toUpperCase() + ' · ' + current[key].label, current[key].fmt(state[key]));
    else display.showValue(PARAMS[key].label, PARAMS[key].fmt(state[key]));
  }

  let keyboardSustain;
  document.addEventListener('keydown', event => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.target.closest('input, select, textarea')) return;
    if (event.key >= '1' && event.key <= '5') {
      edit('mode', Number(event.key) - 1);
      show('mode');
    } else if (event.key.toLowerCase() === 's') {
      const before = !!state.sustain;
      keyboardSustain = { before, since: performance.now() };
      write('sustain', Number(!before), keyboardSustain);
    }
  });
  function endKeyboardSustain() {
    if (!keyboardSustain) return;
    if (!keyboardSustain.before && performance.now() - keyboardSustain.since > 450) write('sustain', 0, keyboardSustain);
    finish(keyboardSustain);
    keyboardSustain = undefined;
  }
  document.addEventListener('keyup', event => { if (event.key.toLowerCase() === 's') endKeyboardSustain(); });
  window.addEventListener('blur', endKeyboardSustain);

  clear.addEventListener('click', () => {
    host.command('clear');
    display.showValue('HALL', 'GELEERT');
  });
  for (const [index, item] of FACTORY_PRESETS.entries()) preset.add(new Option(item.name, index));
  preset.addEventListener('change', () => {
    if (preset.value === '') return;
    const patch = FACTORY_PRESETS[Number(preset.value)];
    preset.value = '';
    void loadPreset(patch);
  });

  async function loadPreset(patch) {
    if (bulk || closed) return;
    const gesture = {};
    bulk = gesture;
    preset.disabled = true;
    try {
      for (const { key } of parameters) {
        if (closed) break;
        if (key === 'sustain') continue;
        const value = toPlugin(key, patch.state[key]);
        if (!write(key, value, gesture) || send) continue;
        // A Track FX preset can be a set of step locks. Let PHASE commit one
        // value before writing the next key to that same step.
        for (let frame = 0; frame < 5 && !closed && host.get(key) !== value; frame++) {
          await new Promise(resolve => { bulkFrame = requestAnimationFrame(resolve); });
        }
      }
      if (!closed) display.showValue('PRESET', patch.name.toUpperCase());
    } finally {
      finish(gesture);
      bulk = undefined;
      preset.disabled = false;
    }
  }

  function scheduleRender() { if (!redraw) redraw = requestAnimationFrame(render); }
  function render() {
    redraw = 0;
    for (const [key, knob] of knobs) knob.set(state[key]);
    const current = MODES[state.mode];
    for (const [key, fader] of faders) {
      if (key !== 'stretch') {
        fader.setSub(current[key].label, current[key].long);
        fader.setFormatter(current[key].fmt);
      }
      fader.set(state[key]);
    }
    mode.set(state.mode);
    width.set(2 - state.width);
    sustain.set(state.sustain);
    display.mode = current;
    display.status.sustain = !!state.sustain;
  }

  $('placement').textContent = host.location + (send ? ' · NUR HALL' : '');
  $('unhosted').hidden = true;
  document.querySelector('.hosted').hidden = false;
  const display = new Display($('display'));
  display.hint = 'AUDIO IN PHASE STARTEN';
  let stopMeter;
  function watchMonitor(monitor) {
    stopMeter?.();
    display.setAnalyser(monitor?.analysers?.()?.out);
    display.status.playing = !!monitor;
    stopMeter = monitor?.subscribe(meter => display.setMeter(meter));
    clear.disabled = !monitor;
  }

  const stopValues = host.subscribe((key, value) => {
    if (!spec.has(key) || !active(key) || !Number.isFinite(value) || values[key] === value) return;
    localValue(key, value);
    scheduleRender();
  });
  const stopMonitor = host.subscribeMonitor(watchMonitor);
  watchMonitor(host.monitor());
  render();
  window.addEventListener('pagehide', () => {
    endKeyboardSustain();
    closed = true;
    finish();
    stopValues();
    stopMonitor();
    stopMeter?.();
    display.dispose();
    cancelAnimationFrame(redraw);
    cancelAnimationFrame(bulkFrame);
  }, { once: true });
}

void openRack();
