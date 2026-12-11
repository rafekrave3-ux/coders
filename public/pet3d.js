/* Coders (كودرز) — real 3D profile pet.
 *
 * Loaded lazily by public/app.js ONLY when a profile pet card is on
 * screen. Three.js itself is then dynamically imported from this same
 * site (self-hosted minified build — no CDN dependency, so a slow or
 * blocked CDN can never leave the pet as a still picture);
 * if anything fails the caller keeps the round pet image as fallback.
 * One canvas maximum: mounting destroys any previous pet, rendering
 * pauses off-screen / in a hidden tab, and destroy() disposes the
 * whole scene. The avatar badge stays a plain image — no WebGL in
 * feed posts.
 */
(function () {
  "use strict";
  var THREE_URL = "/three.module.min.js?v=1";
  var threePromise = null;
  var active = null;

  function loadThree() {
    if (!threePromise) {
      threePromise = import(THREE_URL).catch(function (e) {
        threePromise = null;
        throw e;
      });
    }
    return threePromise;
  }

  function damp(current, target, lambda, dt) {
    return current + (target - current) * (1 - Math.exp(-lambda * dt));
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  async function mount(stage, opts) {
    if (!stage || !opts || !opts.type) throw new Error("pet3d: bad mount");
    if (active) active.destroy();
    var THREE = await loadThree();
    if (!stage.isConnected) throw new Error("pet3d: stage gone");

    var type = opts.type;
    var mood = opts.mood || "idle";
    var reduced = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    var destroyed = false;
    var raf = 0;
    var running = false;
    var intersecting = true;
    var action = null;
    var actionStart = 0;
    var actionUntil = 0;
    var azimuth = 0;
    var polar = 0.18;
    var walkX = -0.9;
    var walkDir = 1;
    var walkRange = 1.25;
    var facing = 0.7;
    var clock = new THREE.Clock();
    var elapsed = 0;

    var renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.className = "pet-3d-canvas";
    renderer.domElement.setAttribute("aria-label", opts.label || "3D pet");
    stage.appendChild(renderer.domElement);

    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(38, 1, 0.1, 50);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8ecb7a, 2.15));
    var sun = new THREE.DirectionalLight(0xffffff, 2.4);
    sun.position.set(3, 6, 5);
    scene.add(sun);
    var fill = new THREE.DirectionalLight(0xbfe3ff, 0.65);
    fill.position.set(-4, 3, 4);
    scene.add(fill);

    var materials = [];
    function mat(color, rough, extra) {
      var m = new THREE.MeshStandardMaterial(Object.assign({ color: color, roughness: rough == null ? 0.78 : rough, metalness: 0.02 }, extra || {}));
      materials.push(m);
      return m;
    }
    function mesh(geo, material, x, y, z, sx, sy, sz) {
      var m = new THREE.Mesh(geo, material);
      m.position.set(x || 0, y || 0, z || 0);
      if (sx != null) m.scale.set(sx, sy == null ? sx : sy, sz == null ? sx : sz);
      return m;
    }
    function ball(material, x, y, z, sx, sy, sz) {
      return mesh(new THREE.SphereGeometry(1, 24, 18), material, x, y, z, sx, sy, sz);
    }
    function box(material, x, y, z, sx, sy, sz) {
      return mesh(new THREE.BoxGeometry(1, 1, 1), material, x, y, z, sx, sy, sz);
    }
    function cyl(material, x, y, z, rTop, rBottom, h) {
      return mesh(new THREE.CylinderGeometry(rTop, rBottom, h, 20), material, x, y, z);
    }
    function cone(material, x, y, z, r, h) {
      return mesh(new THREE.ConeGeometry(r, h, 20), material, x, y, z);
    }
    function canvasTexture(draw, w, h) {
      var c = document.createElement("canvas");
      c.width = w || 256; c.height = h || 256;
      draw(c.getContext("2d"), c.width, c.height);
      var tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      return tex;
    }

    /* Soft ground + contact shadow. Feet are built to END at y≈0, so
       the pet stands ON the rug instead of sinking into it. */
    var ground = mesh(new THREE.CircleGeometry(2.75, 40), mat(0x9ed98a, 1), 0, 0, 0);
    ground.rotation.x = -Math.PI / 2;
    ground.scale.set(1.25, 0.62, 1);
    scene.add(ground);
    var rug = mesh(new THREE.CircleGeometry(1.95, 40), mat(0xcdeedd, 1), 0, 0.012, 0.08);
    rug.rotation.x = -Math.PI / 2;
    rug.scale.set(1.3, 0.58, 1);
    scene.add(rug);
    var shadow = mesh(new THREE.CircleGeometry(0.72, 32),
      new THREE.MeshBasicMaterial({ color: 0x1d3a24, transparent: true, opacity: 0.22, depthWrite: false }), walkX, 0.025, 0.05);
    materials.push(shadow.material);
    shadow.rotation.x = -Math.PI / 2;
    shadow.scale.set(1.15, 0.5, 1);
    scene.add(shadow);

    var SPECS = {
      cat:   { body: 0xf59a3c, dark: 0xd97706, cream: 0xfff1d6, ear: "point", tail: "long",  speed: 0.55, collar: 0x2563eb },
      dog:   { body: 0xa9744f, dark: 0x7c4a2d, cream: 0xf7e3c3, ear: "floppy", tail: "medium", speed: 0.52, collar: 0x2563eb },
      fox:   { body: 0xf07830, dark: 0x8a3b12, cream: 0xffffff, ear: "point", tail: "bushy", speed: 0.6, collar: 0 },
      turtle:{ body: 0x86c95c, dark: 0x3f7d2e, cream: 0xeaf7c8, ear: "none",  tail: "tiny",  speed: 0.22, collar: 0 },
      bear:  { body: 0x9a5b33, dark: 0x6f3d20, cream: 0xf6e2c0, ear: "round", tail: "stub",  speed: 0.38, collar: 0 },
      robot: { body: 0xf59a3c, dark: 0x0e7490, cream: 0xfff7ed, ear: "antenna", tail: "none", speed: 0.45, collar: 0 }
    };
    var spec = SPECS[type] || SPECS.cat;
    var bodyMat = mat(spec.body);
    var darkMat = mat(spec.dark);
    var creamMat = mat(spec.cream);
    var pinkMat = mat(0xf9a8c9, 0.65);
    var blackMat = mat(0x1f2937, 0.45);
    var whiteMat = mat(0xffffff, 0.55);

    var root = new THREE.Group();
    root.position.x = walkX;
    scene.add(root);
    var bodyG = new THREE.Group();
    root.add(bodyG);

    /* Legs: hip pivot at y=0.48, foot bottom lands at y≈0.01. */
    function makeLeg(side) {
      var hip = new THREE.Group();
      hip.position.set(0.29 * side, 0.48, 0.02);
      var legMat = type === "robot" ? mat(0x0e7490, 0.5) : bodyMat;
      hip.add(ball(legMat, 0, -0.2, 0, 0.17, 0.24, 0.18));
      var foot = ball(type === "robot" ? mat(0x155e75, 0.5) : creamMat, 0, -0.37, 0.1, 0.19, 0.1, 0.25);
      hip.add(foot);
      if (type !== "robot") {
        [-0.07, 0, 0.07].forEach(function (dx) {
          hip.add(ball(pinkMat, dx, -0.4, 0.31, 0.035, 0.03, 0.02));
        });
      }
      bodyG.add(hip);
      return hip;
    }
    var legL = makeLeg(-1), legR = makeLeg(1);

    function makeArm(side) {
      var shoulder = new THREE.Group();
      shoulder.position.set(0.58 * side, 1.08, 0.03);
      shoulder.rotation.z = 0.35 * side;
      var armMat = type === "robot" ? mat(0x0e7490, 0.5) : bodyMat;
      shoulder.add(ball(armMat, 0.05 * side, -0.27, 0.02, 0.15, 0.3, 0.16));
      shoulder.add(ball(creamMat, 0.08 * side, -0.52, 0.08, 0.14, 0.12, 0.15));
      bodyG.add(shoulder);
      return shoulder;
    }
    var armL = makeArm(-1), armR = makeArm(1);

    /* Body + belly (turtle gets a big spotted shell behind). */
    if (type === "turtle") {
      var shell = ball(mat(0x4d9b3a, 0.72), 0, 0.98, -0.24, 0.78, 0.82, 0.55);
      bodyG.add(shell);
      [[-0.42, 1.35, -0.62], [0.1, 1.55, -0.66], [0.48, 1.2, -0.58], [-0.15, 0.95, -0.74], [0.38, 0.72, -0.62], [-0.52, 0.78, -0.55]].forEach(function (p) {
        bodyG.add(ball(mat(0x2f6b24, 0.8), p[0], p[1], p[2], 0.16, 0.16, 0.07));
      });
      bodyG.add(ball(mat(0xb9e986), 0, 0.9, 0.08, 0.56, 0.58, 0.48));
      bodyG.add(ball(creamMat, 0, 0.8, 0.42, 0.36, 0.42, 0.17));
    } else if (type === "robot") {
      bodyG.add(ball(bodyMat, 0, 0.94, 0, 0.6, 0.6, 0.52));
      var bellyTex = canvasTexture(function (g, w, h) {
        g.fillStyle = "#fff7ed"; g.beginPath(); g.ellipse(w / 2, h / 2, w * 0.46, h * 0.46, 0, 0, Math.PI * 2); g.fill();
        g.fillStyle = "#0e7490"; g.font = "900 54px Arial"; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText("Coders", w / 2, h / 2 + 4);
      });
      var belly = mesh(new THREE.PlaneGeometry(0.72, 0.5),
        new THREE.MeshStandardMaterial({ map: bellyTex, transparent: true, roughness: 0.6 }), 0, 0.88, 0.535);
      materials.push(belly.material);
      bodyG.add(belly);
      var chestBtn = cyl(mat(0x22d3ee, 0.35, { emissive: 0x0891b2, emissiveIntensity: 0.7 }), 0, 1.22, 0.5, 0.09, 0.09, 0.06);
      chestBtn.rotation.x = Math.PI / 2;
      bodyG.add(chestBtn);
    } else {
      bodyG.add(ball(bodyMat, 0, 0.94, 0, 0.62, 0.6, 0.53));
      bodyG.add(ball(creamMat, 0, 0.82, 0.4, 0.38, 0.44, 0.18));
    }
    if (spec.collar) {
      var collar = mesh(new THREE.TorusGeometry(0.42, 0.055, 12, 32), mat(spec.collar, 0.55), 0, 1.34, 0.08);
      collar.rotation.x = Math.PI / 2.25;
      bodyG.add(collar);
      bodyG.add(ball(mat(0xfbbf24, 0.35, { metalness: 0.45 }), 0, 1.2, 0.48, 0.09, 0.09, 0.09));
    }

    /* Tail: nested segments so the wag is a real wave through the
       model, not the whole picture shaking. */
    var tailSegs = [];
    if (spec.tail !== "none") {
      var tailBase = new THREE.Group();
      tailBase.position.set(0, type === "turtle" ? 0.62 : 0.86, -0.48);
      tailBase.rotation.x = -0.55;
      bodyG.add(tailBase);
      var counts = { long: 5, medium: 4, bushy: 4, stub: 2, tiny: 2 };
      var sizes = { long: 0.13, medium: 0.14, bushy: 0.24, stub: 0.17, tiny: 0.09 };
      var parent = tailBase;
      for (var i = 0; i < (counts[spec.tail] || 3); i++) {
        var seg = new THREE.Group();
        seg.position.set(0, i === 0 ? 0 : 0.2, i === 0 ? 0 : -0.05);
        var segMat = (type === "fox" && i >= 3) ? whiteMat : bodyMat;
        var r = (sizes[spec.tail] || 0.13) * (spec.tail === "bushy" ? (1 + i * 0.12) : (1 - i * 0.08));
        seg.add(ball(segMat, 0, 0.1, -0.03, r, r * 1.25, r));
        parent.add(seg);
        tailSegs.push(seg);
        parent = seg;
      }
      root.userData.tailBase = tailBase;
    }

    /* Head group: ears, eyes (blink/squint), muzzle, mouth. */
    var headG = new THREE.Group();
    headG.position.set(0, 1.62, 0.04);
    bodyG.add(headG);
    var ears = [];
    function makeEar(side) {
      var ear = new THREE.Group();
      ear.position.set(0.38 * side, 0.42, -0.02);
      if (spec.ear === "point") {
        var outer = cone(bodyMat, 0, 0.22, 0, 0.21, 0.48);
        outer.rotation.z = -0.18 * side;
        ear.add(outer);
        var inner = cone(pinkMat, 0, 0.18, 0.1, 0.11, 0.3);
        inner.rotation.z = -0.18 * side;
        ear.add(inner);
        if (type === "fox") ear.add(ball(darkMat, -0.08 * side, 0.42, 0, 0.09, 0.12, 0.09));
      } else if (spec.ear === "floppy") {
        var flop = ball(darkMat, 0.12 * side, -0.18, 0, 0.17, 0.42, 0.12);
        flop.rotation.z = 0.25 * side;
        ear.add(flop);
      } else if (spec.ear === "round") {
        ear.add(ball(bodyMat, 0, 0.12, 0, 0.21, 0.21, 0.13));
        ear.add(ball(creamMat, 0, 0.12, 0.1, 0.12, 0.12, 0.06));
      }
      headG.add(ear);
      ears.push(ear);
      return ear;
    }

    var eyeL, eyeR, mouth, screenMesh = null, antennaBall = null;
    if (type === "robot") {
      var headBox = ball(mat(0x14b8a6, 0.42), 0, 0.05, 0, 0.57, 0.49, 0.45);
      headG.add(headBox);
      headG.add(ball(mat(0x14b8a6, 0.42), 0, 0.5, 0, 0.54, 0.18, 0.43));
      [-1, 1].forEach(function (side) {
        var pod = cyl(mat(0x0e7490, 0.45), 0.58 * side, 0.05, 0, 0.14, 0.14, 0.16);
        pod.rotation.z = Math.PI / 2;
        headG.add(pod);
      });
      var screenTex = canvasTexture(function (g, w, h) {
        g.fillStyle = "#07131c";
        g.beginPath(); g.roundRect(8, 8, w - 16, h - 16, 42); g.fill();
        g.fillStyle = "#67e8f9"; g.font = "900 104px Consolas, monospace";
        g.textAlign = "center"; g.textBaseline = "middle";
        g.shadowColor = "#22d3ee"; g.shadowBlur = 22;
        g.fillText("</>", w / 2, h / 2 + 4);
      }, 384, 256);
      screenMesh = mesh(new THREE.PlaneGeometry(0.84, 0.56),
        new THREE.MeshBasicMaterial({ map: screenTex, transparent: true }), 0, 0.08, 0.445);
      materials.push(screenMesh.material);
      headG.add(screenMesh);
      var stem = cyl(mat(0x0e7490, 0.45), 0, 0.72, 0, 0.035, 0.035, 0.34);
      headG.add(stem);
      antennaBall = ball(mat(0xfbbf24, 0.35, { emissive: 0xd97706, emissiveIntensity: 0.55 }), 0, 0.95, 0, 0.11, 0.11, 0.11);
      headG.add(antennaBall);
      eyeL = eyeR = screenMesh;
    } else {
      var headMat = type === "turtle" ? mat(0xa7dd7a) : bodyMat;
      headG.add(ball(headMat, 0, 0, 0, 0.58, 0.54, 0.52));
      if (spec.ear !== "none") { makeEar(-1); makeEar(1); }
      if (type === "turtle") {
        headG.add(cyl(mat(0x3f7d2e), 0, 0.62, 0, 0.025, 0.035, 0.24));
        var leafL = ball(mat(0x65b83e), -0.13, 0.76, 0, 0.15, 0.06, 0.09); leafL.rotation.z = 0.55; headG.add(leafL);
        var leafR = ball(mat(0x65b83e), 0.13, 0.76, 0, 0.15, 0.06, 0.09); leafR.rotation.z = -0.55; headG.add(leafR);
        [[-0.25, 0.42, 0.34], [0.05, 0.5, 0.36], [0.3, 0.38, 0.33]].forEach(function (p) {
          headG.add(ball(mat(0x6db84d), p[0], p[1], p[2], 0.09, 0.07, 0.04));
        });
      }
      if (type === "cat") {
        [-0.16, 0, 0.16].forEach(function (dx) {
          var stripe = box(darkMat, dx, 0.48, 0.34, 0.055, 0.16, 0.05);
          stripe.rotation.x = -0.35;
          headG.add(stripe);
        });
      }
      /* Muzzle / cheeks */
      headG.add(ball(creamMat, 0, -0.2, 0.42, 0.3, 0.22, 0.2));
      headG.add(ball(pinkMat, -0.4, -0.14, 0.42, 0.11, 0.07, 0.05));
      headG.add(ball(pinkMat, 0.4, -0.14, 0.42, 0.11, 0.07, 0.05));
      var nose = ball(type === "turtle" ? pinkMat : blackMat, 0, -0.1, 0.6, 0.09, 0.065, 0.06);
      headG.add(nose);
      mouth = mesh(new THREE.TorusGeometry(0.11, 0.018, 8, 20, Math.PI), blackMat, 0, -0.24, 0.58);
      mouth.rotation.z = Math.PI;
      headG.add(mouth);
      function makeEye(side) {
        var eye = new THREE.Group();
        eye.position.set(0.24 * side, 0.12, 0.5);
        eye.add(ball(whiteMat, 0, 0, 0, 0.13, 0.15, 0.07));
        var irisColor = type === "cat" ? 0x16a34a : 0x3b2314;
        eye.add(ball(mat(irisColor, 0.35), 0, 0, 0.055, 0.085, 0.105, 0.045));
        eye.add(ball(blackMat, 0, 0, 0.09, 0.05, 0.07, 0.03));
        eye.add(ball(whiteMat, 0.035, 0.045, 0.115, 0.025, 0.025, 0.015));
        headG.add(eye);
        return eye;
      }
      eyeL = makeEye(-1); eyeR = makeEye(1);
    }

    /* Tear (sad/hungry) + Zzz (sleepy) + food bowl (eat action). */
    var tearMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, transparent: true, opacity: 0, roughness: 0.25 });
    materials.push(tearMat);
    var tear = new THREE.Group();
    var tearDrop = cone(tearMat, 0, 0.05, 0, 0.055, 0.14); tearDrop.rotation.x = Math.PI;
    tear.add(tearDrop);
    tear.add(ball(tearMat, 0, -0.05, 0, 0.055, 0.07, 0.055));
    tear.position.set(0.3, 1.62, 0.62);
    tear.visible = false;
    bodyG.add(tear);

    var zzz = [];
    for (var zi = 0; zi < 3; zi++) {
      var zTex = canvasTexture(function (g, w, h) {
        g.fillStyle = "#60a5fa"; g.font = "900 150px Arial"; g.textAlign = "center"; g.textBaseline = "middle";
        g.fillText("Z", w / 2, h / 2);
      }, 128, 128);
      var zMat = new THREE.SpriteMaterial({ map: zTex, transparent: true, opacity: 0, depthWrite: false });
      materials.push(zMat);
      var z = new THREE.Sprite(zMat);
      z.scale.set(0.28, 0.28, 1);
      z.visible = false;
      scene.add(z);
      zzz.push(z);
    }

    var bowl = new THREE.Group();
    bowl.position.set(1.05, 0, 0.82);
    var bowlBody = cyl(mat(0x2563eb, 0.5), 0, 0.11, 0, 0.34, 0.24, 0.22);
    bowl.add(bowlBody);
    var rim = mesh(new THREE.TorusGeometry(0.34, 0.035, 10, 32), mat(0x60a5fa, 0.5), 0, 0.22, 0);
    rim.rotation.x = Math.PI / 2;
    bowl.add(rim);
    for (var ki = 0; ki < 9; ki++) {
      var a = ki / 9 * Math.PI * 2;
      bowl.add(ball(mat(0x92400e, 0.9), Math.cos(a) * 0.17, 0.25, Math.sin(a) * 0.17, 0.07, 0.055, 0.07));
    }
    bowl.visible = false;
    scene.add(bowl);

    function resize() {
      var w = Math.max(1, stage.clientWidth), h = Math.max(1, stage.clientHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      walkRange = clamp(camera.aspect * 0.72, 0.85, 1.65);
      camera.updateProjectionMatrix();
    }
    resize();
    var resizeObs = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    if (resizeObs) resizeObs.observe(stage);

    function react(kind) {
      if (destroyed) return;
      action = kind;
      actionStart = elapsed;
      actionUntil = elapsed + (kind === "eat" ? 2.4 : 1.9);
      if (kind === "eat") bowl.visible = true;
      start();
    }

    function frame() {
      raf = 0;
      if (destroyed || !running) return;
      var dt = Math.min(clock.getDelta(), 0.05);
      elapsed += dt;
      var t = elapsed;
      if (action && t > actionUntil) { action = null; bowl.visible = false; }
      var sad = !action && (mood === "sad" || mood === "hungry");
      var sleepy = !action && mood === "sleepy";
      var happy = action === "play" || (!action && mood === "happy");
      var eating = action === "eat";
      var playing = action === "play";
      var walking = !sad && !sleepy && !eating && !playing && !reduced;

      /* Walk back and forth, turning at the ends. */
      if (walking) {
        walkX += walkDir * spec.speed * (happy ? 1.35 : 1) * dt;
        if (walkX > walkRange) { walkX = walkRange; walkDir = -1; }
        if (walkX < -walkRange) { walkX = -walkRange; walkDir = 1; }
      } else if (eating) {
        walkX = damp(walkX, 0.28, 4, dt);
      } else if (sad || sleepy) {
        walkX = damp(walkX, 0, 3, dt);
      }
      var targetFacing = eating ? 0.25 : (sad || sleepy || playing) ? 0 : walkDir * 0.72;
      facing = damp(facing, targetFacing, 6, dt);
      root.position.x = walkX;
      var spin = 0;
      if (playing) {
        var pp = clamp((t - actionStart) / 1.15, 0, 1);
        spin = pp * Math.PI * 2;
      }
      root.rotation.y = facing + spin;
      shadow.position.x = walkX;
      shadow.material.opacity = playing ? 0.14 : 0.22;

      /* Body bob / sit / sleep / jump. Feet stay planted: bob is in
         the body group, legs counter-swing while walking. */
      var step = t * (type === "turtle" ? 5 : 8.5);
      var bob = walking ? Math.abs(Math.sin(step)) * 0.055 : Math.sin(t * 2.1) * 0.018;
      var jump = playing ? Math.abs(Math.sin(clamp((t - actionStart) / 1.9, 0, 1) * Math.PI * 3)) * 0.34 : 0;
      var sitY = sad ? -0.17 : sleepy ? -0.11 : 0;
      bodyG.position.y = damp(bodyG.position.y, sitY + bob + jump, 14, dt);
      bodyG.rotation.z = walking ? Math.sin(step) * 0.045 : sleepy ? 0.1 : Math.sin(t * 1.7) * 0.015;
      var breath = 1 + Math.sin(t * (sleepy ? 1.4 : 2.4)) * (sleepy ? 0.025 : 0.012);
      bodyG.scale.set(breath, 2 - breath > 0 ? 1 / Math.sqrt(breath) : 1, breath);

      var legSwing = walking ? Math.sin(step) * 0.75 : 0;
      var legTargetL = sad || sleepy ? -1.05 : legSwing;
      var legTargetR = sad || sleepy ? -1.05 : -legSwing;
      if (playing) { legTargetL = -0.55; legTargetR = -0.55; }
      legL.rotation.x = damp(legL.rotation.x, legTargetL, 16, dt);
      legR.rotation.x = damp(legR.rotation.x, legTargetR, 16, dt);
      var armSwing = walking ? Math.sin(step) * 0.55 : Math.sin(t * 2) * 0.08;
      armL.rotation.x = damp(armL.rotation.x, playing ? -2.4 : sad || sleepy ? 0.25 : armSwing, 12, dt);
      armR.rotation.x = damp(armR.rotation.x, playing ? -2.4 : sad || sleepy ? 0.25 : -armSwing, 12, dt);
      armL.rotation.z = damp(armL.rotation.z, playing ? -0.9 : -0.35, 10, dt);
      armR.rotation.z = damp(armR.rotation.z, playing ? 0.9 : 0.35, 10, dt);

      /* Head: eat dips to the bowl, sad hangs, sleepy tilts,
         turtle pulls into its shell when sad. */
      var headX = eating ? 0.55 + Math.sin(t * 9) * 0.22 : sad ? 0.42 : sleepy ? 0.3 : Math.sin(t * 2.2) * 0.05;
      headG.rotation.x = damp(headG.rotation.x, headX, 10, dt);
      headG.rotation.z = damp(headG.rotation.z, sleepy ? 0.3 : playing ? Math.sin(t * 10) * 0.12 : 0, 10, dt);
      var headY = type === "turtle" && sad ? 1.38 : 1.62;
      var headZ = type === "turtle" && sad ? -0.18 : 0.04;
      headG.position.y = damp(headG.position.y, headY, 6, dt);
      headG.position.z = damp(headG.position.z, headZ, 6, dt);
      ears.forEach(function (ear, idx) {
        var side = idx === 0 ? -1 : 1;
        var droop = sad || sleepy ? 0.75 : 0;
        var wiggle = happy || playing ? Math.sin(t * 11 + idx * 2) * 0.12 : Math.sin(t * 2.4 + idx) * 0.04;
        ear.rotation.z = damp(ear.rotation.z, droop * side + wiggle, 10, dt);
        ear.rotation.x = damp(ear.rotation.x, sad || sleepy ? 0.45 : 0, 10, dt);
      });
      if (antennaBall) {
        var pulse = 1 + Math.sin(t * (playing ? 14 : 4)) * 0.16;
        antennaBall.scale.set(0.11 * pulse, 0.11 * pulse, 0.11 * pulse);
      }

      /* Eyes: blink, happy squint, sleepy/sad nearly closed. */
      var blinkPhase = t % 3.4;
      var blink = blinkPhase > 3.28 ? 0.08 : 1;
      var eyeScaleY = sleepy ? 0.12 : sad ? 0.45 : playing || happy ? 0.55 : blink;
      if (screenMesh) {
        screenMesh.scale.y = damp(screenMesh.scale.y, sleepy ? 0.35 : blink, 18, dt);
      } else {
        eyeL.scale.y = damp(eyeL.scale.y, eyeScaleY, 18, dt);
        eyeR.scale.y = damp(eyeR.scale.y, eyeScaleY, 18, dt);
      }
      if (mouth) {
        mouth.rotation.z = sad ? 0 : Math.PI;
        var mouthScale = eating ? 1 + Math.abs(Math.sin(t * 9)) * 0.7 : playing ? 1.35 : 1;
        mouth.scale.set(mouthScale, mouthScale, 1);
      }

      /* Tail wave — fast and high when happy/playing/eating,
         low and still when sad/sleepy. */
      var wagSpeed = playing || happy ? 15 : eating ? 11 : walking ? 7 : 3.5;
      var wagAmp = sad || sleepy ? 0.03 : playing || happy ? 0.5 : 0.32;
      tailSegs.forEach(function (seg, idx) {
        seg.rotation.y = Math.sin(t * wagSpeed - idx * 0.75) * wagAmp;
        seg.rotation.x = damp(seg.rotation.x, sad || sleepy ? 0.55 : -0.08, 6, dt);
      });
      if (root.userData.tailBase) {
        root.userData.tailBase.rotation.x = damp(root.userData.tailBase.rotation.x, sad || sleepy ? 0.25 : -0.55, 6, dt);
      }

      /* Tear + Zzz. */
      tear.visible = sad;
      if (sad) {
        var tearCycle = (t % 1.7) / 1.7;
        tear.position.y = 1.66 - tearCycle * 0.42;
        tearMat.opacity = tearCycle < 0.15 ? tearCycle / 0.15 : 1 - Math.max(0, tearCycle - 0.7) / 0.3;
      }
      zzz.forEach(function (z, idx) {
        z.visible = sleepy;
        if (!sleepy) return;
        var cyc = ((t * 0.45 + idx / 3) % 1);
        z.position.set(walkX + 0.55 + cyc * 0.35, 2.05 + cyc * 0.75, 0.45);
        z.material.opacity = Math.sin(cyc * Math.PI) * 0.9;
        var zs = 0.2 + cyc * 0.22;
        z.scale.set(zs, zs, 1);
      });

      /* Camera: gentle default + drag orbit. */
      var camDist = 5.4;
      camera.position.set(
        Math.sin(azimuth) * Math.cos(polar) * camDist,
        1.45 + Math.sin(polar) * camDist,
        Math.cos(azimuth) * Math.cos(polar) * camDist
      );
      camera.lookAt(0, 1.12, 0);
      renderer.render(scene, camera);
      if (!stage.classList.contains("pet-3d-ready")) {
        stage.classList.add("pet-3d-ready");
        stage.dataset.pet3d = "ready";
      }
      if (running && !destroyed) raf = requestAnimationFrame(frame);
    }
    function start() {
      if (destroyed || running || !intersecting || document.hidden) return;
      running = true;
      clock.getDelta();
      raf = requestAnimationFrame(frame);
    }
    function stop() {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }
    var io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(function (entries) {
      intersecting = !!(entries[0] && entries[0].isIntersecting);
      if (intersecting) start(); else stop();
    }, { threshold: 0.05 }) : null;
    if (io) io.observe(stage);
    function onVisibility() { if (document.hidden) stop(); else start(); }
    document.addEventListener("visibilitychange", onVisibility);

    /* Drag to orbit; a clean tap plays with the pet. */
    var drag = null;
    function onPointerDown(e) {
      drag = { x: e.clientX, y: e.clientY, moved: 0, at: performance.now() };
      renderer.domElement.setPointerCapture && e.pointerId != null && renderer.domElement.setPointerCapture(e.pointerId);
    }
    function onPointerMove(e) {
      if (!drag) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      azimuth = clamp(azimuth - dx * 0.008, -1.15, 1.15);
      polar = clamp(polar + dy * 0.005, -0.05, 0.65);
      drag.x = e.clientX; drag.y = e.clientY;
    }
    function onPointerUp(e) {
      if (!drag) return;
      var wasTap = drag.moved < 8 && performance.now() - drag.at < 450;
      drag = null;
      if (wasTap) {
        react("play");
        if (typeof opts.onTap === "function") opts.onTap();
      }
    }
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerup", onPointerUp);
    renderer.domElement.addEventListener("pointercancel", onPointerUp);

    var controller = {
      react: react,
      setMood: function (nextMood) { mood = nextMood || "idle"; start(); },
      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        stop();
        if (io) io.disconnect();
        if (resizeObs) resizeObs.disconnect();
        document.removeEventListener("visibilitychange", onVisibility);
        renderer.domElement.removeEventListener("pointerdown", onPointerDown);
        renderer.domElement.removeEventListener("pointermove", onPointerMove);
        renderer.domElement.removeEventListener("pointerup", onPointerUp);
        renderer.domElement.removeEventListener("pointercancel", onPointerUp);
        scene.traverse(function (obj) {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) {
            var mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            mats.forEach(function (m) { if (m.map) m.map.dispose(); m.dispose(); });
          }
        });
        renderer.dispose();
        if (renderer.forceContextLoss) renderer.forceContextLoss();
        if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
        stage.classList.remove("pet-3d-ready");
        if (active === controller) active = null;
      }
    };
    active = controller;
    start();
    if (reduced) {
      /* One still frame, then park it — no motion at all. */
      running = true;
      frame();
      stop();
    }
    return controller;
  }

  window.CodersPet3D = {
    mount: mount,
    destroyActive: function () { if (active) active.destroy(); },
    reactActive: function (kind) { if (active) active.react(kind); }
  };
})();
