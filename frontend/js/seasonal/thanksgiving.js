window.MarqueeSeasonal.thanksgiving = function() {
  (function(){
    {
      if (document.querySelector('.sf-turkey-wrap')) return;
      const _lBarH = document.querySelector('.bottom-bar')?.offsetHeight || 44;
      const TW = 200, TH = 200;
      const outer = document.createElement('div');
      outer.className = 'sf-layer sf-turkey-wrap';
      outer.style.cssText = `position:fixed;left:0;bottom:${_lBarH - 25}px;pointer-events:none;z-index:3;will-change:transform;`;
      const inner = document.createElement('div');
      inner.style.cssText = `width:${TW}px;height:${TH}px;transform-origin:center center;`;
      mountSvg(inner, 'assets/img/seasons/thanksgiving-turkey.svg', TW, TH);
      outer.appendChild(inner);
      document.body.appendChild(outer);

      let tx = Math.random() * (innerWidth * 0.45) + innerWidth * 0.08;
      let dir = 1;
      const spd = 52;
      let last = null;

      function walk(ts) {
        if (last !== null) {
          const dt = Math.min((ts - last) / 1000, 0.05);
          tx += dir * spd * dt;
        }
        if (tx > innerWidth + 20) { dir = -1; }   // fully off right — flip
        if (tx < -TW - 20)       { dir =  1; }   // fully off left  — flip
        outer.style.transform = `translateX(${tx}px)`;
        inner.style.transform = dir < 0 ? 'scaleX(-1)' : '';
        last = ts;
      }
      sfLoop(outer, walk, () => { last = null; });
    }
  })();

  particles(['🍂','🍁','🌾'], {count:18,minSz:13,szRange:12,minDur:11,durRange:8,drift:true});
};
