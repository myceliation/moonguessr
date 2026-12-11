// Moon guesser. Viral Public License (VPL).
(function () {
  "use strict";
  var R = 1737.4, ROUNDS = 5, MW = 2048, MH = 1024;
  var MODES = {
    whole: { label: "Whole Moon", lon: [-180, 180], pick: function (s) { return s.set === "r"; } },
    near: { label: "Near side", lon: [-90, 90], pick: function (s) { return s.set === "r" && Math.abs(s.lon) < 90; } },
    famous: { label: "Famous sites", lon: [-180, 180], pick: function (s) { return s.set === "f"; } }
  };
  var $ = function (id) { return document.getElementById(id); };
  var game = null, guess = null, locked = false;

  // ---------- helpers ----------
  function rad(d) { return d * Math.PI / 180; }
  function dist(a, b, c, d) {
    var p1 = rad(a), p2 = rad(c);
    var h = Math.sin((p2 - p1) / 2) * Math.sin((p2 - p1) / 2) +
      Math.cos(p1) * Math.cos(p2) * Math.sin(rad(d - b) / 2) * Math.sin(rad(d - b) / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function points(km) { return Math.round(5000 * Math.exp(-Math.max(0, km - 10) / 700)); }
  function fmt(n) { return Math.round(n).toLocaleString("en-US"); }
  function today() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function hash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function chooseSpots(mode, seed) {
    var pool = SPOTS.filter(MODES[mode].pick), r = rng(hash(seed)), out = [];
    while (out.length < ROUNDS && pool.length) out.push(pool.splice(Math.floor(r() * pool.length), 1)[0]);
    return out;
  }
  function save(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { } }
  function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }

  // ---------- map ----------
  var canvas = $("map"), ctx = canvas.getContext("2d");
  var mapImg = new Image(), mapReady = false;
  mapImg.onload = function () { mapReady = true; draw(); };
  mapImg.src = "img/map.jpg";
  var view = { cx: MW / 2, cy: MH / 2, s: 1 }, bounds = [0, MW], cw = 0, ch = 0, dpr = 1;
  var shown = null; // { guess, truth } to draw

  function xy(lat, lon) { return [(lon + 180) / 360 * MW, (90 - lat) / 180 * MH]; }
  function fitScale() { return Math.min(cw / (bounds[1] - bounds[0]), ch / MH); }
  function clamp() {
    var min = fitScale();
    view.s = Math.max(min, Math.min(min * 14, view.s));
    var hw = cw / 2 / view.s, hh = ch / 2 / view.s;
    if (hw * 2 >= bounds[1] - bounds[0]) view.cx = (bounds[0] + bounds[1]) / 2;
    else view.cx = Math.max(bounds[0] + hw, Math.min(bounds[1] - hw, view.cx));
    if (hh * 2 >= MH) view.cy = MH / 2;
    else view.cy = Math.max(hh, Math.min(MH - hh, view.cy));
  }
  function resize() {
    var r = canvas.getBoundingClientRect();
    dpr = window.devicePixelRatio || 1;
    cw = Math.max(1, r.width); ch = Math.max(1, r.height);
    canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    clamp(); draw();
  }
  function resetView() {
    var lon = MODES[game.mode].lon;
    bounds = [(lon[0] + 180) / 360 * MW, (lon[1] + 180) / 360 * MW];
    view.s = 0; view.cx = (bounds[0] + bounds[1]) / 2; view.cy = MH / 2;
    resize();
  }
  function toScreen(x, y) { return [(x - view.cx) * view.s + cw / 2, (y - view.cy) * view.s + ch / 2]; }
  function toWorld(sx, sy) { return [view.cx + (sx - cw / 2) / view.s, view.cy + (sy - ch / 2) / view.s]; }
  function toLatLon(sx, sy) {
    var w = toWorld(sx, sy);
    return [90 - w[1] / MH * 180, w[0] / MW * 360 - 180];
  }

  function marker(p, color, ring) {
    var s = toScreen(p[0], p[1]);
    ctx.beginPath(); ctx.arc(s[0], s[1], ring ? 9 : 8, 0, 7);
    ctx.fillStyle = ring ? "rgba(0,0,0,.35)" : color; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = ring ? color : "#111"; ctx.stroke();
    if (!ring) { ctx.lineWidth = 2; ctx.strokeStyle = "#fff"; ctx.stroke(); }
  }
  function arc(a, b) {
    // great-circle path as a list of screen points, broken where it crosses the map edge
    var p1 = rad(a[0]), l1 = rad(a[1]), p2 = rad(b[0]), l2 = rad(b[1]);
    var v1 = [Math.cos(p1) * Math.cos(l1), Math.cos(p1) * Math.sin(l1), Math.sin(p1)];
    var v2 = [Math.cos(p2) * Math.cos(l2), Math.cos(p2) * Math.sin(l2), Math.sin(p2)];
    var dot = Math.max(-1, Math.min(1, v1[0] * v2[0] + v1[1] * v2[1] + v1[2] * v2[2]));
    var om = Math.acos(dot), n = 64, pts = [], prev = null;
    ctx.beginPath();
    for (var i = 0; i <= n; i++) {
      var t = i / n, k1 = om < 1e-6 ? 1 - t : Math.sin((1 - t) * om) / Math.sin(om), k2 = om < 1e-6 ? t : Math.sin(t * om) / Math.sin(om);
      var v = [k1 * v1[0] + k2 * v2[0], k1 * v1[1] + k2 * v2[1], k1 * v1[2] + k2 * v2[2]];
      var lat = Math.atan2(v[2], Math.hypot(v[0], v[1])) * 180 / Math.PI, lon = Math.atan2(v[1], v[0]) * 180 / Math.PI;
      var w = xy(lat, lon), s = toScreen(w[0], w[1]);
      if (prev !== null && Math.abs(lon - prev) > 180) ctx.moveTo(s[0], s[1]);
      else if (i === 0) ctx.moveTo(s[0], s[1]); else ctx.lineTo(s[0], s[1]);
      prev = lon;
    }
    ctx.setLineDash([7, 6]); ctx.lineWidth = 2.5; ctx.strokeStyle = "#ffb347"; ctx.stroke(); ctx.setLineDash([]);
  }
  function draw() {
    if (!cw) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, cw, ch);
    if (mapReady) {
      var a = toScreen(0, 0);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(mapImg, a[0], a[1], MW * view.s, MH * view.s);
    }
    // grid every 30 degrees
    ctx.lineWidth = 1; ctx.strokeStyle = "rgba(255,255,255,.22)"; ctx.fillStyle = "rgba(255,255,255,.7)";
    ctx.font = "11px Georgia, serif";
    ctx.beginPath();
    for (var lon = -180; lon <= 180; lon += 30) { var x = toScreen(xy(0, lon)[0], 0)[0]; ctx.moveTo(x, 0); ctx.lineTo(x, ch); }
    for (var lat = -60; lat <= 60; lat += 30) { var y = toScreen(0, xy(lat, 0)[1])[1]; ctx.moveTo(0, y); ctx.lineTo(cw, y); }
    ctx.stroke();
    for (lon = -150; lon <= 150; lon += 30) {
      var xx = toScreen(xy(0, lon)[0], 0)[0];
      if (xx > 4 && xx < cw - 30) ctx.fillText(Math.abs(lon) + (lon < 0 ? "W" : "E"), xx + 3, ch - 4);
    }
    for (lat = -60; lat <= 60; lat += 30) {
      var yy = toScreen(0, xy(lat, 0)[1])[1];
      if (yy > 14 && yy < ch - 4) ctx.fillText(Math.abs(lat) + (lat < 0 ? "S" : "N"), 4, yy - 3);
    }
    if (shown) {
      var g = xy(shown.guess[0], shown.guess[1]), t = xy(shown.truth[0], shown.truth[1]);
      arc(shown.guess, shown.truth);
      marker(t, "#7fd88f", true); marker(g, "#ffb347", false);
    } else if (guess) {
      marker(xy(guess[0], guess[1]), "#ffb347", false);
    }
  }

  // pointer handling: drag to pan, two fingers or wheel to zoom, tap to place a pin
  var ptrs = {}, tap = null, pinch = null;
  function pos(e) { var r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  function zoomAt(sx, sy, factor) {
    var before = toWorld(sx, sy);
    view.s *= factor; clamp();
    var after = toWorld(sx, sy);
    view.cx += before[0] - after[0]; view.cy += before[1] - after[1];
    clamp(); draw();
  }
  canvas.addEventListener("pointerdown", function (e) {
    canvas.setPointerCapture(e.pointerId);
    ptrs[e.pointerId] = pos(e);
    var ids = Object.keys(ptrs);
    if (ids.length === 1) tap = { start: pos(e), moved: false };
    else { tap = null; var a = ptrs[ids[0]], b = ptrs[ids[1]]; pinch = Math.hypot(a[0] - b[0], a[1] - b[1]); }
  });
  canvas.addEventListener("pointermove", function (e) {
    if (!ptrs[e.pointerId]) return;
    var p = pos(e), old = ptrs[e.pointerId], ids = Object.keys(ptrs);
    ptrs[e.pointerId] = p;
    if (ids.length === 1) {
      if (tap && Math.hypot(p[0] - tap.start[0], p[1] - tap.start[1]) > 6) tap.moved = true;
      if (tap && tap.moved) { view.cx -= (p[0] - old[0]) / view.s; view.cy -= (p[1] - old[1]) / view.s; clamp(); draw(); }
    } else if (ids.length === 2 && pinch) {
      var a = ptrs[ids[0]], b = ptrs[ids[1]], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, d / pinch); pinch = d;
    }
  });
  function up(e) {
    var p = ptrs[e.pointerId];
    delete ptrs[e.pointerId];
    if (Object.keys(ptrs).length < 2) pinch = null;
    if (tap && !tap.moved && p && e.type === "pointerup") place(p[0], p[1]);
    if (!Object.keys(ptrs).length) tap = null;
  }
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", function (e) {
    e.preventDefault(); var p = pos(e); zoomAt(p[0], p[1], Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });
  $("zin").onclick = function () { zoomAt(cw / 2, ch / 2, 1.6); };
  $("zout").onclick = function () { zoomAt(cw / 2, ch / 2, 1 / 1.6); };
  window.addEventListener("resize", function () { if (game) resize(); });

  function place(sx, sy) {
    if (locked) return;
    var ll = toLatLon(sx, sy), lon = MODES[game.mode].lon;
    if (ll[0] < -90 || ll[0] > 90 || ll[1] < lon[0] || ll[1] > lon[1]) return;
    guess = ll; draw();
    $("guess").disabled = false; $("guess").textContent = "Guess";
  }

  // ---------- game flow ----------
  function show(id) {
    ["start", "play", "done"].forEach(function (s) { $(s).hidden = s !== id; });
    window.scrollTo(0, 0);
  }
  function start(mode, daily) {
    var date = today(), seed = daily ? date + ":" + mode : "practice:" + Math.random() + Date.now();
    game = { mode: mode, daily: daily, date: date, key: "mg:" + date + ":" + mode, spots: chooseSpots(mode, seed), guesses: [], round: 0 };
    if (daily) {
      var saved = load(game.key);
      if (saved && saved.guesses) game.guesses = saved.guesses;
      game.round = game.guesses.length;
    }
    if (game.round >= ROUNDS) return finish();
    show("play"); resetView(); loadRound();
  }
  function loadRound() {
    var s = game.spots[game.round];
    guess = null; shown = null; locked = false;
    $("photo").src = "img/spots/" + s.id + ".jpg";
    $("scale").textContent = "about " + s.km + " km across";
    $("roundlabel").textContent = "Round " + (game.round + 1) + " of " + ROUNDS;
    $("modelabel").textContent = MODES[game.mode].label + (game.daily ? ", daily " + game.date : ", random game");
    $("scorelabel").textContent = fmt(total()) + " points";
    $("guess").hidden = false; $("guess").disabled = true; $("guess").textContent = "Tap the map to place a pin";
    $("next").hidden = true; $("result").hidden = true;
    resetView();
  }
  function total() { return game.guesses.reduce(function (a, g) { return a + g.pts; }, 0); }
  $("guess").onclick = function () {
    if (!guess || locked) return;
    locked = true;
    var s = game.spots[game.round], km = dist(guess[0], guess[1], s.lat, s.lon), pts = points(km);
    game.guesses.push({ lat: guess[0], lon: guess[1], km: km, pts: pts });
    if (game.daily) save(game.key, { guesses: game.guesses });
    shown = { guess: guess, truth: [s.lat, s.lon] };
    // frame both pins
    var a = xy(guess[0], guess[1]), b = xy(s.lat, s.lon), pad = 1.8;
    var w = Math.max(Math.abs(a[0] - b[0]), 90) * pad, h = Math.max(Math.abs(a[1] - b[1]), 45) * pad;
    view.s = Math.min(cw / w, ch / h); view.cx = (a[0] + b[0]) / 2; view.cy = (a[1] + b[1]) / 2; clamp();
    draw();
    $("scorelabel").textContent = fmt(total()) + " points";
    var r = $("result");
    r.innerHTML = "";
    var n = document.createElement("div"); n.className = "name"; n.textContent = s.name; r.appendChild(n);
    var d = document.createElement("p");
    d.textContent = (km < 1 ? "Under 1 km" : fmt(km) + " km") + " away. " + fmt(pts) + " points. " +
      Math.abs(s.lat).toFixed(2) + (s.lat < 0 ? "° S, " : "° N, ") + Math.abs(s.lon).toFixed(2) + (s.lon < 0 ? "° W." : "° E.");
    r.appendChild(d);
    if (s.note) { var q = document.createElement("p"); q.className = "dim"; q.textContent = s.note; r.appendChild(q); }
    r.hidden = false;
    $("guess").hidden = true;
    $("next").hidden = false;
    $("next").textContent = game.round + 1 >= ROUNDS ? "See results" : "Next round";
    r.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  $("next").onclick = function () {
    game.round++;
    if (game.round >= ROUNDS) finish(); else loadRound();
  };

  function moon(p) { return p >= 4500 ? "🌕" : p >= 3500 ? "🌖" : p >= 2500 ? "🌗" : p >= 1000 ? "🌘" : "🌑"; }
  function finish() {
    show("done"); shown = null;
    $("donehead").textContent = MODES[game.mode].label + (game.daily ? ", daily game for " + game.date : ", random game");
    $("total").textContent = fmt(total()) + " of " + fmt(ROUNDS * 5000);
    var tb = $("rows").tBodies[0]; tb.innerHTML = "";
    game.spots.forEach(function (s, i) {
      var g = game.guesses[i], tr = tb.insertRow();
      [String(i + 1), s.name, fmt(g.km) + " km", fmt(g.pts)].forEach(function (t, c) {
        var td = tr.insertCell(); td.textContent = t; if (c > 1) td.className = "n";
      });
    });
    var url = location.origin + location.pathname;
    var text = "Moon guesser " + (game.daily ? game.date : "(random game)") + ", " + MODES[game.mode].label + "\n" +
      fmt(total()) + " of " + fmt(ROUNDS * 5000) + "\n" +
      game.guesses.map(function (g) { return moon(g.pts); }).join("") + "\n" + url;
    $("share").textContent = text; $("copied").textContent = "";
  }
  $("copy").onclick = function () {
    var text = $("share").textContent;
    function ok() { $("copied").textContent = "Copied."; }
    if (navigator.share && /Mobi|Android/i.test(navigator.userAgent)) {
      navigator.share({ text: text }).catch(function () { });
    } else if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(ok, function () { $("copied").textContent = "Select the text above and copy it."; });
    } else $("copied").textContent = "Select the text above and copy it.";
  };
  $("again").onclick = function () { updateNote(); show("start"); };

  // ---------- start screen ----------
  function mode() { return document.querySelector("input[name=mode]:checked").value; }
  function updateNote() {
    var saved = load("mg:" + today() + ":" + mode());
    var n = saved && saved.guesses ? saved.guesses.length : 0;
    $("dailynote").textContent = n >= ROUNDS ? "You finished today's game for this map. The button shows your result."
      : n ? "You are " + n + " rounds into today's game for this map. The button resumes it."
        : "Everyone gets the same five places each day.";
    $("daily").textContent = n >= ROUNDS ? "See today's result" : n ? "Resume today's game" : "Play today's game";
  }
  Array.prototype.forEach.call(document.querySelectorAll("input[name=mode]"), function (el) { el.onchange = updateNote; });
  $("daily").onclick = function () { start(mode(), true); };
  $("practice").onclick = function () { start(mode(), false); };
  updateNote();

  // enlarge the picture
  $("shot").onclick = function () { $("big").querySelector("img").src = $("photo").src; $("big").hidden = false; };
  $("big").onclick = function () { $("big").hidden = true; };
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") $("big").hidden = true; });
})();
