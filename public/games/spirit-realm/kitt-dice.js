// Kitt: rolling dice for The Spirit Realm. Two dice tumble in, land on the roll, then the
// token moves. The faces are pictures in art/dice/ (die-1.png … die-6.png): swap in your own.
(function () {
  var FACE = function (n) { return './art/dice/die-' + n + '.png'; };
  // load the faces early so the tumble never shows blanks
  for (var i = 1; i <= 6; i++) { var pre = new Image(); pre.src = FACE(i); }

  var css = document.createElement('style');
  css.textContent = [
    '.kd-wrap{position:fixed;inset:0;z-index:2000;display:flex;align-items:center;justify-content:center;pointer-events:none}',
    '.kd-tray{display:flex;flex-direction:column;align-items:center;gap:8px}',
    '.kd-dice{display:flex;gap:18px}',
    '.kd-die{width:72px;height:72px;image-rendering:pixelated;filter:drop-shadow(0 6px 0 rgba(0,0,0,.45))}',
    '.kd-die.a{animation:kd-in-a .9s cubic-bezier(.2,.7,.3,1) both}',
    '.kd-die.b{animation:kd-in-b .9s cubic-bezier(.2,.7,.3,1) both}',
    '.kd-die.land{animation:kd-land .22s ease-out both}',
    '@keyframes kd-in-a{0%{transform:translate(-60vw,-30vh) rotate(-540deg) scale(.6)}55%{transform:translate(0,0) rotate(-40deg) scale(1.1)}72%{transform:translate(-6px,-26px) rotate(12deg)}86%{transform:translate(0,0) rotate(-4deg)}100%{transform:none}}',
    '@keyframes kd-in-b{0%{transform:translate(60vw,-34vh) rotate(600deg) scale(.6)}58%{transform:translate(0,0) rotate(50deg) scale(1.1)}74%{transform:translate(8px,-20px) rotate(-14deg)}88%{transform:translate(0,0) rotate(5deg)}100%{transform:none}}',
    '@keyframes kd-land{0%{transform:scale(1.18,.82)}60%{transform:scale(.94,1.06)}100%{transform:none}}',
    '.kd-total{font-family:inherit;font-size:30px;color:#ffd84a;text-shadow:0 3px 0 #000,0 0 12px rgba(255,216,74,.6);opacity:0;transition:opacity .15s}',
    '.kd-total.on{opacity:1;animation:kd-pop .3s ease-out}',
    '@keyframes kd-pop{0%{transform:scale(.5)}70%{transform:scale(1.15)}100%{transform:none}}',
    '.kd-wrap.out{transition:opacity .35s;opacity:0}',
    /* the board token hops from tile to tile */
    '.kitt-token{animation:kd-hop .16s ease-out}',
    '@keyframes kd-hop{0%{transform:translateY(0)}45%{transform:translateY(-9px) scale(1.05,.95)}100%{transform:translateY(0)}}',
    '@media (prefers-reduced-motion: reduce){.kd-die.a,.kd-die.b,.kd-die.land,.kitt-token{animation:none}}'
  ].join('\n');
  document.head.appendChild(css);

  // a short wooden clack when the dice land (uses the game's own sound, if sound is on)
  function clack() {
    try {
      if (window.__sfxOn === false) return;
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      var ac = window.__ac || (window.__ac = new AC()), t = ac.currentTime;
      [0, 0.05].forEach(function (at) {
        var len = Math.floor(ac.sampleRate * 0.05), buf = ac.createBuffer(1, len, ac.sampleRate), ch = buf.getChannelData(0);
        for (var i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
        var s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
        s.buffer = buf; f.type = 'bandpass'; f.frequency.value = 1800; g.gain.value = 0.35;
        s.connect(f); f.connect(g); g.connect(ac.destination); s.start(t + at);
      });
    } catch (e) {}
  }

  var busy = false;
  /** Shows the dice rolling to d1 and d2, then calls done (the token's move). */
  window.__kittRoll = function (dice, done) {
    if (busy) return done();
    busy = true;
    var d1 = dice[0], d2 = dice[1];
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var wrap = document.createElement('div');
    wrap.className = 'kd-wrap';
    wrap.innerHTML = '<div class="kd-tray"><div class="kd-dice"><img class="kd-die a" alt=""><img class="kd-die b" alt=""></div><div class="kd-total pixel-text"></div></div>';
    // land on the board when it's on screen (on desktop it's off to one side)
    var board = document.getElementById('kitt-board');
    if (board) {
      var r = board.getBoundingClientRect();
      if (r.width > 0) {
        wrap.style.inset = 'auto';
        wrap.style.left = r.left + 'px'; wrap.style.top = r.top + 'px';
        wrap.style.width = r.width + 'px'; wrap.style.height = r.height + 'px';
      }
    }
    document.body.appendChild(wrap);
    var a = wrap.querySelector('.kd-die.a'), b = wrap.querySelector('.kd-die.b'), total = wrap.querySelector('.kd-total');
    var rnd = function () { return 1 + Math.floor(Math.random() * 6); };
    a.src = FACE(rnd()); b.src = FACE(rnd());
    // faces flicker while tumbling, slowing down
    var t = 0, delays = reduce ? [] : [60, 60, 70, 70, 80, 90, 100, 120, 140];
    (function spin(k) {
      if (k >= delays.length) return;
      setTimeout(function () { a.src = FACE(rnd()); b.src = FACE(rnd()); spin(k + 1); }, delays[k]);
    })(0);
    var tumble = reduce ? 150 : 900;
    setTimeout(function () {
      a.src = FACE(d1); b.src = FACE(d2);
      a.className = 'kd-die land'; b.className = 'kd-die land';
      total.textContent = d1 + d2;
      total.classList.add('on');
      clack();
    }, tumble);
    // the token starts moving once the dice have landed
    setTimeout(function () { busy = false; done(); }, tumble + 250);
    setTimeout(function () { wrap.classList.add('out'); }, tumble + 900);
    setTimeout(function () { wrap.remove(); }, tumble + 1300);
  };
})();
