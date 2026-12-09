import { parameters } from './parameters.mjs';

export function create(context, { processor, wet = false, tempo = 120 }) {
  const node = new AudioWorkletNode(context, processor, {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
    channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
    parameterData: { __tempo: tempo }, processorOptions: { wet },
  });
  const controls = new Map(parameters.map(({ key }) => [key, node.parameters.get(key)]));
  const tempoParam = node.parameters.get('__tempo');
  const live = typeof context.startRendering !== 'function';
  const listeners = new Set();
  let disposed = false;
  let analyser;
  node.port.onmessage = ({ data }) => {
    if (data?.type === 'meter') for (const listener of listeners) listener(data);
  };
  const monitor = {
    subscribe(listener) {
      if (disposed) return () => {};
      if (!listeners.size) node.port.postMessage({ type: 'monitor', enabled: true });
      listeners.add(listener);
      return () => {
        if (listeners.delete(listener) && !listeners.size && !disposed) {
          node.port.postMessage({ type: 'monitor', enabled: false });
        }
      };
    },
    analysers() {
      if (disposed) return;
      if (!analyser) {
        analyser = context.createAnalyser();
        analyser.fftSize = 4096;
        analyser.smoothingTimeConstant = 0.8;
        node.connect(analyser);
      }
      return { out: analyser };
    }
  };
  return {
    input: node, output: node, parameters: controls,
    setTempo(bpm, at) { tempoParam.setValueAtTime(bpm, at); },
    align() {}, // The hall and Rain delay use free-running modulation.
    command(name) { if (!disposed && name === 'clear') node.port.postMessage({ type: 'clear' }); },
    monitor() { return live && !disposed ? monitor : undefined; },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      node.port.onmessage = null;
      node.port.postMessage('dispose');
      node.disconnect();
      analyser?.disconnect();
      analyser = undefined;
    }
  };
}
