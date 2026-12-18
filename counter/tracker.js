/* chemistryteacher.net visit counter (added to every activity by build.py).
   Counts only: which activity, sections finished, mode switches, active minutes.
   No cookies, no IDs, nothing about the student. Region is added by the server from the network,
   never collected here. Page views themselves are counted by Cloudflare, not by this script. */
(function () {
  try {
    var SLUG = document.currentScript && document.currentScript.getAttribute('data-slug');
    if (!SLUG || !navigator.sendBeacon || !window.JSON) return;
    var LS; try { LS = window.localStorage; } catch (e) { LS = null; }

    var last = {};                 // last saved value of each storage key (this visit)
    if (LS) try { for (var i = 0; i < LS.length; i++) { var k0 = LS.key(i); last[k0] = LS.getItem(k0); } } catch (e) {}

    var ms = {}, msNew = {}, modes = {}, modesNew = {}, nMs = 0, nModes = 0;
    function addMs(name) { name = clean(name); if (!name || ms[name] || nMs >= 20) return; ms[name] = msNew[name] = 1; nMs++; }
    function addMode(name) { name = clean(name); if (!name || modes[name] || nModes >= 10) return; modes[name] = modesNew[name] = 1; nModes++; }
    function clean(s) { s = String(s).replace(/[^A-Za-z0-9_.:=\- ]/g, '').slice(0, 40); return s; }

    // Modes chosen by link, e.g. ?topic=dilution
    try {
      var qs = new URLSearchParams(location.search);
      ['topic', 'mode', 'combined', 'calorimetry', 'lab', 'level', 'unlock'].forEach(function (p) {
        var v = qs.get(p); if (v) addMode('link:' + p + '=' + v.slice(0, 16));
      });
    } catch (e) {}

    // Watch the activity's own progress saves for sections that just got finished.
    var FLAGS = /^(done|labs|partDone|learn|g)$/;                     // arrays of 0/1 per stop/level/lab
    var DONEKEY = /^(done|complete|completed|finished|solved|xsolved|mastered|youDone|gameDone|sortDone|doneAt|gotPpt|gotNR|evapRanked|twoLayer|labB|rankDone|mysteryOk)$/;
    var LEVELMAP = /^(prac|guided|lab)$/;                              // their done:{level:1} maps count per level
    var MODEKEY = /^(topic|mode|combo|level|dir|type)$/;
    var QUIZKEY = /^(quizLast|quizBest|lastScore|best|last|attempts|quizAttempts)$/;
    function parse(v) { try { return v == null ? null : JSON.parse(v); } catch (e) { return null; } }
    function truthy(x) { return x === true || (typeof x === 'number' && x > 0); }
    function allTrue(a) { if (!a || !a.length) return false; for (var i = 0; i < a.length; i++) if (!truthy(a[i])) return false; return true; }
    function isFlags(a) { if (!Array.isArray(a) || a.length < 2 || a.length > 30) return false; for (var i = 0; i < a.length; i++) if (typeof a[i] !== 'number' && typeof a[i] !== 'boolean') return false; return true; }
    function label(path) { return path.replace(/\.done$/, '').replace(/^\./, '') || 'all'; }

    function walk(a, b, path, depth) {
      if (!b || typeof b !== 'object' || Array.isArray(b) || depth > 4) return;
      var inQuiz = /quiz/i.test(path);
      for (var key in b) {
        if (!Object.prototype.hasOwnProperty.call(b, key)) continue;
        var nv = b[key], ov = a && typeof a === 'object' ? a[key] : undefined, p = path ? path + '.' + key : key;
        if (Array.isArray(nv)) {
          if (FLAGS.test(key) && isFlags(nv) && allTrue(nv) && !allTrue(ov)) addMs(label(p));
        } else if (nv && typeof nv === 'object') {
          if ((key === 'done' && LEVELMAP.test(path.split('.').pop() || '')) || key === 'unl') {
            for (var lk in nv) if (truthy(nv[lk]) && !(ov && truthy(ov[lk]))) addMs((key === 'unl' ? 'unlocked ' : label(p) + ' ') + lk);
          } else walk(ov, nv, p, depth + 1);
        } else {
          if (DONEKEY.test(key) && (truthy(nv) || (key === 'doneAt' && nv)) && !(truthy(ov) || (key === 'doneAt' && ov))) addMs(p === key ? key : label(p));
          if ((inQuiz || /^quiz/.test(key)) && QUIZKEY.test(key) && nv != null && JSON.stringify(nv) !== JSON.stringify(ov) && !(key === 'attempts' && !(nv > (ov || 0)))) addMs(path.replace(/\.?quiz.*$/, '') ? path.replace(/\.?quiz.*$/, '') + ' quiz' : 'quiz');
          if (depth <= 1 && MODEKEY.test(key) && (typeof nv === 'string' || typeof nv === 'boolean' || typeof nv === 'number') && ov !== undefined && nv !== ov && String(nv).length <= 16) addMode(p + '=' + nv);
        }
      }
    }
    function saw(k, v) {
      if (v === last[k]) return;
      var a = parse(last[k]), b = parse(v); last[k] = v;
      if (b && typeof b === 'object' && !Array.isArray(b)) walk(a, b, '', 0);
    }
    if (LS) {
      var proto = Object.getPrototypeOf(LS), orig = proto.setItem;
      proto.setItem = function (k, v) { var r = orig.apply(this, arguments); try { if (this === LS) saw(String(k), String(v)); } catch (e) {} return r; };
    }

    // Active time = time the tab is visible.
    var active = 0, since = document.visibilityState === 'visible' ? Date.now() : 0, sentSecs = 0, sends = 0;
    function stop() { if (since) { active += Date.now() - since; since = 0; } }
    function send() {
      stop();
      var secs = Math.min(Math.round(active / 1000), 3 * 3600);
      var add = secs - sentSecs, m = Object.keys(msNew), md = Object.keys(modesNew);
      if (sends >= 8 || (sends > 0 && add < 5 && !m.length && !md.length)) return;
      var body = { s: SLUG, v: sends === 0 ? 1 : 0, t: add, k: m, m: md };
      if (sends === 0) body.tt = secs;
      try {
        if (navigator.sendBeacon('/api/visit', new Blob([JSON.stringify(body)], { type: 'text/plain' }))) {
          sends++; sentSecs = secs; msNew = {}; modesNew = {};
        }
      } catch (e) {}
    }
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') send(); else if (!since) since = Date.now();
    });
    window.addEventListener('pagehide', send);
  } catch (e) {}
})();
