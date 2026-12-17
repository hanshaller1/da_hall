import { defaultState, toEngine } from '../js/params.js';
import { parameters, toRack } from './parameters.mjs';

const MAX_SEGMENTS = 8;
const SILENT_INPUT = 1e-7;
const SILENT_OUTPUT = 1e-6;
const SILENT_WET = SILENT_OUTPUT * 10 ** (-12 / 20); // Headroom for the maximum Output gain.
// Includes two Rain legs, Lookahead, both pitch windows, Latch, Pre-Delay,
// the last Stretch tap (3.135 s), both Bloom stages, diffusion, FDN and wet modulation.
const QUIET_SECONDS = 7;
const tempo = { name: '__tempo', minValue: 20, maxValue: 400, defaultValue: 120, automationRate: 'k-rate' };
const controls = parameters.map(control => ({
  ...control,
  jump: control.log ? (control.max / control.min) ** 0.01 : (control.max - control.min) * 0.01,
}));

function read(series, at, control) {
  const value = series[series.length === 1 ? 0 : at];
  if (!Number.isFinite(value)) return control.default;
  const clamped = Math.min(control.max, Math.max(control.min, value));
  return control.event ? Math.round(clamped) : clamped;
}

function peak(channels, limit) {
  let value = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      value = Math.max(value, Math.abs(channel[i]));
      if (value > limit) return value;
    }
  }
  return value;
}

function sustainOn(series) {
  for (let i = 0; i < series.length; i++) {
    if (series[i] >= 0.5) return true;
  }
  return false;
}

class DaHallPluginProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      ...controls.map(({ key, min, max, default: initial }) => ({
        name: key, minValue: min, maxValue: max, defaultValue: initial, automationRate: 'a-rate'
      })),
      tempo,
    ];
  }

  constructor({ processorOptions } = {}) {
    super();
    const wet = !!processorOptions?.wet;
    this.controls = wet ? controls.filter(({ role }) => role !== 'mix') : controls;
    this.state = defaultState();
    if (wet) {
      this.state.mix = 1;
      this.state.killDry = 1;
    }
    this.params = toEngine(this.state, this.state);
    this.core = new DaHallCore(sampleRate, { params: this.params, limitOutput: false });
    this.quietWindow = Math.ceil(QUIET_SECONDS * this.core.fs);
    this.quietSamples = 0;
    this.sleeping = false;
    this.initialized = false;
    this.notify = message => this.port.postMessage(message);
    this.port.onmessage = ({ data }) => {
      if (data === 'dispose' || data?.type === 'dispose') {
        this.disposed = true;
        this.core = undefined;
        this.port.onmessage = null;
        this.port.close();
      } else if (data?.type === 'monitor') {
        this.core.notify = data.enabled ? this.notify : undefined;
      } else if (data?.type === 'clear') {
        this.core?.clearAll();
      }
    };
  }

  boundary(audioParams, start, end) {
    for (const control of this.controls) {
      const series = audioParams[control.key];
      if (series.length === 1) continue;
      let previous = read(series, start, control);
      for (let i = start + 1; i < end; i++) {
        const value = read(series, i, control);
        const jump = control.log ? Math.max(value, previous) > Math.min(value, previous) * control.jump
          : Math.abs(value - previous) > (control.event ? 0 : control.jump);
        if (jump) {
          end = i;
          break;
        }
        previous = value;
      }
    }
    return end;
  }

  apply(audioParams, at) {
    let changed = !this.initialized;
    for (const control of this.controls) {
      const { key } = control;
      const value = toRack(key, read(audioParams[key], at, control));
      if (this.state[key] !== value) {
        this.state[key] = value;
        changed = true;
      }
    }
    if (!changed) return;
    toEngine(this.state, this.state, this.params);
    this.core.setParams(this.params, !this.initialized);
    this.initialized = true;
  }

  process(inputs, outputs, audioParams) {
    if (this.disposed) return false;
    const out = outputs[0];
    const n = out?.[0]?.length ?? 0;
    if (n === 0) return true;
    const inp = inputs[0];
    const idle = (!inp || peak(inp, SILENT_INPUT) <= SILENT_INPUT) && !sustainOn(audioParams.sustain);
    const core = this.core;
    if (this.sleeping && idle) {
      const mode = core.mode;
      const oct = core.tv[S_OCT], shim = core.tv[S_SHIM];
      const stretch = core.p.stretch;
      this.apply(audioParams, 0);
      // Re-enabling a branch can make previously paused delay contents audible.
      if (mode === core.mode && !(oct === 0 && core.tv[S_OCT] > 0) &&
          !(shim === 0 && core.tv[S_SHIM] > 0) && !(stretch <= 0.02 && core.p.stretch > 0.02)) {
        for (const channel of out) channel.fill(0);
        core.advanceSilence(n);
        return true;
      }
    }
    if (this.sleeping) {
      this.sleeping = false;
      this.quietSamples = 0;
    }

    core.wetPeak = 0;
    let start = 0;
    for (let segment = 1; start < n; segment++) {
      const end = segment < MAX_SEGMENTS ? this.boundary(audioParams, start, n) : n;
      this.apply(audioParams, start);
      core.process(inputs, outputs, start, end, idle);
      start = end;
    }
    // Test the wet path before attenuation as well so Mix, Duck or Output can't hide a tail.
    if (idle && peak(out, SILENT_OUTPUT) < SILENT_OUTPUT &&
        core.wetPeak < SILENT_WET && core.tankMs < SILENT_WET ** 2) {
      this.quietSamples += n;
      this.sleeping = this.quietSamples >= this.quietWindow;
    } else {
      this.quietSamples = 0;
    }
    return true;
  }
}

registerProcessor(PHASEFX_PROCESSOR, DaHallPluginProcessor);
