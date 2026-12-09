import { defaultState, toEngine } from '../js/params.js';
import { parameters, toRack } from './parameters.mjs';

const MAX_SEGMENTS = 8;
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
    this.notify = message => this.port.postMessage(message);
    this.port.onmessage = ({ data }) => {
      if (data === 'dispose' || data?.type === 'dispose') {
        this.disposed = true;
        this.core = undefined;
        this.port.onmessage = null;
        this.port.close();
      } else if (data?.type === 'monitor') {
        this.meter = !!data.enabled;
        if (this.core) this.core.notify = this.meter ? this.notify : undefined;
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
    let changed = !this.core;
    for (const control of this.controls) {
      const { key } = control;
      const value = toRack(key, read(audioParams[key], at, control));
      if (this.state[key] !== value) {
        this.state[key] = value;
        changed = true;
      }
    }
    if (!changed) return;
    const params = toEngine(this.state, { sustain: this.state.sustain });
    if (this.core) {
      this.core.onMessage({ type: 'params', params });
    } else {
      this.core = new DaHallCore(sampleRate, { params, limitOutput: false, notify: this.meter ? this.notify : undefined });
    }
  }

  process(inputs, outputs, audioParams) {
    if (this.disposed) return false;
    const n = outputs[0]?.[0]?.length ?? 0;
    let start = 0;
    for (let segment = 1; start < n; segment++) {
      const end = segment < MAX_SEGMENTS ? this.boundary(audioParams, start, n) : n;
      this.apply(audioParams, start);
      this.core.process(inputs, outputs, start, end);
      start = end;
    }
    return true;
  }
}

registerProcessor(PHASEFX_PROCESSOR, DaHallPluginProcessor);
