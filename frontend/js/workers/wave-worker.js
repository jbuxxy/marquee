// Off-main-thread host for the header EKG + watch-card waves (see js/waveform/engine.js).
// The page transfers its <canvas> elements here as OffscreenCanvases and then only sends
// small state updates; every frame is drawn in this thread.
self.window = self; // js/waveform/*.js modes attach to window.MarqueeWaveform

const params = new URLSearchParams(self.location.search);
const V = params.get("v") || "1";
importScripts(`../waveform/engine.js?v=${V}`);

let renderer = null;

function loadMode(name, cb) {
  if (!/^[a-z]+$/.test(name)) return;
  try { importScripts(`../waveform/${name}.js?v=${V}`); cb(); }
  catch (err) { console.warn(`[wave-worker] failed to load mode ${name}:`, err); }
}

self.onmessage = ({ data: msg }) => {
  switch (msg.type) {
    case "init":    renderer = self.MarqueeWaveform.createRenderer(msg.surfaces, loadMode); break;
    case "size":    renderer?.setSize(msg.id, msg.w, msg.h, msg.dpr); break;
    case "counts":  renderer?.setCounts(msg.counts); break;
    case "colors":  renderer?.setColors(msg.colors); break;
    case "strands": renderer?.setStrands(msg.keys); break;
    case "mode":    renderer?.setMode(msg.mode); break;
    case "state":   renderer?.setState(msg.running, msg.staticOnly); break;
  }
};
