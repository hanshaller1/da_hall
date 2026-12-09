import { PARAMS, MODES, WIDTHS, defaultState } from '../js/params.js';

const rangedKeys = Object.keys(PARAMS).filter(key => key !== 'inGain');
const logKeys = new Set(['decay', 'size', 'rate', 'lowcut']);
const units = { decay: 'time', predelay: 'time', rate: 'hz', lowcut: 'hz', outGain: 'db' };
const labels = {
  decay: 'Decay', filter: 'Filter', depth: 'Depth', mix: 'Mix', x: 'X', y: 'Y', stretch: 'Stretch',
  predelay: 'Pre-Delay', size: 'Size', rate: 'Mod Rate', damping: 'Damping', lowcut: 'Low Cut',
  diffusion: 'Diffusion', duck: 'Duck', lofi: 'Lo-Fi', sens: 'Trigger', outGain: 'Output',
};

export function toPlugin(key, value) {
  if (key === 'outGain') return -24 + 36 * value;
  return PARAMS[key]?.map(value) ?? Number(value);
}

export function toRack(key, value) {
  if (key === 'predelay') return Math.sqrt(value / 0.5);
  if (key === 'filter') return (value + 1) / 2;
  if (key === 'outGain') return (value + 24) / 36;
  if (logKeys.has(key)) {
    const { map } = PARAMS[key];
    return Math.log(value / map(0)) / Math.log(map(1) / map(0));
  }
  return value;
}

function choice(key, label, options, initial, button = false) {
  return {
    key, label, min: 0, max: options.length - 1, default: initial,
    options: options.map((label, value) => ({ value, label })), event: true, ...(button && { button }),
  };
}

const defaults = defaultState();
export const panel = ['decay', 'filter', 'depth', 'mix', 'mode'];
export const parameters = [
  ...rangedKeys.map(key => ({
    key, label: labels[key], min: toPlugin(key, 0), max: toPlugin(key, 1),
    default: toPlugin(key, defaults[key]), unit: units[key] ?? 'percent',
    ...(logKeys.has(key) && { log: true }), ...(key === 'mix' && { role: 'mix' }),
  })),
  choice('mode', 'Mode', MODES.map(mode => mode.name), defaults.mode),
  choice('width', 'Width', WIDTHS, defaults.width),
  choice('sustain', 'Sustain', ['Off', 'On'], 0, true),
];
