window.MarqueeSeasonal.memorialday = function() {
  const FLAG_SRC = 'assets/img/seasons/memorialday-flag.svg';

  (function() {
    if (document.querySelector('.sf-mem-flag')) return; // guard double-init

    // ── Waving flag centered on logo ──
    const flagEl = document.createElement('div');
    flagEl.className = 'sf-layer sf-mem-flag';
    const _logoEl = document.querySelector('.logo-wrap') || document.querySelector('.logo-img');
    const _logoR  = _logoEl?.getBoundingClientRect();
    const _logoCY = _logoR ? (_logoR.top + _logoR.bottom) / 2 + window.scrollY : 70;
    // Cap must never exceed innerWidth or it expands the page's own horizontal
    // scrollable area (overflow-x:hidden on body doesn't reliably stop this for an
    // absolutely-positioned descendant) — widen mobile by shrinking its margin
    // instead of multiplying, which would break that invariant on any viewport.
    const FW = Math.min(900, window.innerWidth - 8);
    const FH = Math.round(FW * 360 / 600);
    flagEl.style.cssText = `position:absolute;top:${Math.round(_logoCY - FH / 2)}px;left:50%;transform:translateX(-50%);width:${FW}px;height:${FH}px;pointer-events:none;z-index:1;opacity:0.26;`;
    mountSvg(flagEl, FLAG_SRC);
    document.body.appendChild(flagEl);
  })();

  particles(['⭐','🌟'], {count:12,minSz:14,szRange:10,minDur:11,durRange:7,drift:true});
};
