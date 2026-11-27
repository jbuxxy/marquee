// Off-main-thread host for the background particle field (js/ui/particles-core.js).
const V = new URLSearchParams(self.location.search).get("v") || "1";
importScripts(`../ui/particles-core.js?v=${V}`);
let field = null;
self.onmessage = ({ data: m }) => {
  if (m.type === "init") { field = self.createParticleField(m.canvas); return; }
  if (!field) return;
  if (m.type === "size") field.setSize(m.w, m.h, m.dpr);
  else if (m.type === "colors") field.setColors(m.colors);
  else if (m.type === "pointer") field.setPointer(m.x, m.y);
  else if (m.type === "state") field.setState(m.running, m.staticOnly);
};
