// A stand-in for the Motion player with the same hook (window.__animation) that motion-render drives.
// It lays the scenes of modules/scenes.json end to end and draws the current scene's index as a color.
// Like the real player, it builds the scene at time t as DOM in an iframe (#film-root > #stage), with
// a transparent full-frame canvas#fx on top of every scene. Each scene has a drifting full-frame
// backdrop and the same two cards, overlapping by 10 px. A cut.js with NOFRAME leaves the iframe out.
(function () {
  var logs = [];
  var parts = [];
  var doc = null;
  var colors = ["#c0392b", "#27ae60", "#2980b9", "#f39c12"];

  function sceneAt(t) {
    var i = parts.findIndex(function (p) {
      return t >= p.a0 && t < p.a0 + p.dur;
    });
    return i < 0 ? parts.length - 1 : i;
  }

  function openFrame() {
    var f = document.createElement("iframe");
    f.width = 1920;
    f.height = 1080;
    f.style.border = "0";
    f.srcdoc =
      "<!doctype html><style>body{margin:0}#film-root,#stage{position:absolute;inset:0;overflow:hidden}" +
      ".card{position:absolute;top:300px;height:400px;background:#fff;border-radius:24px;font-size:40px}</style>" +
      '<div id="film-root"><div id="stage"></div></div>';
    return new Promise(function (ok) {
      f.onload = function () {
        ok(f.contentDocument);
      };
      document.body.append(f);
    });
  }

  // The scene at t, built anew as the real player does: element indices repeat from scene to scene.
  function build(t) {
    if (!doc) return;
    var drift = -Math.round(t * 20);
    doc.getElementById("stage").innerHTML =
      '<svg id="grid" style="position:absolute;left:' +
      drift +
      'px;top:0" width="2000" height="1080"><rect width="2000" height="1080" fill="#eef"/></svg>' +
      '<div class="card" style="left:100px;width:910px">左</div>' +
      '<div class="card" style="left:1000px;width:820px">右</div>' +
      '<canvas id="fx" width="1920" height="1080" style="position:absolute;left:0;top:0;z-index:2147483647"></canvas>';
  }

  window.__animation = {
    load: async function (film) {
      if (film.script.indexOf("FAIL") >= 0) return { error: { message: "cut.js threw" } };
      var scenes = film.modules.find(function (m) {
        return m.name === "scenes.json";
      });
      var list = JSON.parse(scenes.text).scenes;
      var a0 = 0;
      parts = list.map(function (s) {
        var p = { key: s.id, a0: a0, dur: s.dur };
        a0 += s.dur;
        return p;
      });
      if (film.script.indexOf("NOFRAME") < 0) doc = await openFrame();
      try {
        await fetch("https://example.com/");
        logs.push({ level: "warn", text: "network: reachable" });
      } catch (e) {
        logs.push({ level: "warn", text: "network: blocked" });
      }
      logs.push({ level: "log", text: "loaded " + film.modules.length + " modules" });
      return { meta: { width: 1920, height: 1080, duration: a0, parts: parts } };
    },
    seek: async function (t) {
      build(t);
    },
    frame: function (t) {
      build(t);
      var c = document.getElementById("c");
      var g = c.getContext("2d");
      g.fillStyle = colors[sceneAt(t) % colors.length];
      g.fillRect(0, 0, c.width, c.height);
      return c.toDataURL("image/png");
    },
    consoleLog: function () {
      return logs;
    },
  };
})();
