/* Voxel Bloom — 3D voxel sandbox on a floating island.
 * Uses the global THREE from vendor/three.min.js (r149, non-module build).
 * No network access at runtime.
 */
(function () {
  'use strict';

  // ------------------------------------------------------------------
  // Block types
  // ------------------------------------------------------------------
  var GRASS = 1, DIRT = 2, STONE = 3, STEM = 4, PETAL = 5, STAR = 6;

  var SOLID = {};
  SOLID[GRASS] = true; SOLID[DIRT] = true; SOLID[STONE] = true;

  var NAMES = {};
  NAMES[GRASS] = 'grass'; NAMES[DIRT] = 'dirt'; NAMES[STONE] = 'stone';

  var HEX = {};
  HEX[GRASS] = 0x6fbf4a; HEX[DIRT] = 0x8b5a34; HEX[STONE] = 0x8d94a3;
  HEX[STEM] = 0x3f8f3a; HEX[PETAL] = 0xf07fa8; HEX[STAR] = 0xffd23f;

  // ------------------------------------------------------------------
  // Tunables
  // ------------------------------------------------------------------
  var GX = 24, GZ = 24;          // island footprint
  var GROW_MS = 20000;           // seed -> full flower
  var WIN_BLOOMS = 6;
  var START_SEEDS = 8;
  var START_LIVES = 3;
  var REACH = 6.5;
  var GRAVITY = 26;
  var SPEED = 4.6;
  var JUMP_V = 8.4;
  var EYE = 1.62;
  var PLAYER_R = 0.3;
  var PLAYER_H = 1.75;
  var KILL_Y = -45;

  // ------------------------------------------------------------------
  // Seeded RNG + URL params
  // ------------------------------------------------------------------
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  var params = new URLSearchParams(location.search);
  var SEED = parseInt(params.get('seed'), 10);
  if (!isFinite(SEED)) SEED = 1;
  var shotMode = params.get('shot');
  if (shotMode !== 'start' && shotMode !== 'play' && shotMode !== 'end') shotMode = null;

  var rand = mulberry32(SEED ^ 0x9e3779b9);

  // ------------------------------------------------------------------
  // DOM
  // ------------------------------------------------------------------
  var canvas = document.getElementById('game');
  var hudEl = document.getElementById('hud');
  var elSeeds = document.getElementById('hudSeeds');
  var elBlooms = document.getElementById('hudBlooms');
  var elLives = document.getElementById('hudLives');
  var elScore = document.getElementById('hudScore');
  var elGoal = document.getElementById('goal');
  var elToast = document.getElementById('toast');
  var titleEl = document.getElementById('title');
  var startBtn = document.getElementById('startBtn');
  var endEl = document.getElementById('end');
  var endTitle = document.getElementById('endTitle');
  var endStats = document.getElementById('endStats');
  var restartBtn = document.getElementById('restartBtn');

  // small crosshair, injected so index.html stays the same
  var cross = document.createElement('div');
  cross.style.cssText = 'position:fixed;left:50%;top:50%;width:14px;height:14px;' +
    'margin:-7px 0 0 -7px;pointer-events:none;opacity:0;transition:opacity .2s;z-index:5';
  cross.innerHTML =
    '<div style="position:absolute;left:6px;top:0;width:2px;height:14px;background:rgba(255,255,255,.9);border-radius:1px"></div>' +
    '<div style="position:absolute;top:6px;left:0;width:14px;height:2px;background:rgba(255,255,255,.9);border-radius:1px"></div>';
  document.body.appendChild(cross);

  // ------------------------------------------------------------------
  // Three.js setup
  // ------------------------------------------------------------------
  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);

  var scene = new THREE.Scene();
  var SKY = 0x9ec9f2;
  scene.background = new THREE.Color(SKY);
  scene.fog = new THREE.Fog(SKY, 46, 130);

  var camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.08, 400);
  camera.rotation.order = 'YXZ';

  scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x50693f, 0.72));
  var sun = new THREE.DirectionalLight(0xfff2d8, 0.88);
  sun.position.set(34, 52, 22);
  scene.add(sun);
  var fill = new THREE.DirectionalLight(0x9fc4ff, 0.25);
  fill.position.set(-30, 18, -26);
  scene.add(fill);

  var blockMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
  var blockMesh = null;

  // ------------------------------------------------------------------
  // Voxel world
  // ------------------------------------------------------------------
  var blocks = new Map();   // "x,y,z" -> {x,y,z,t}
  var plants = [];
  var spawnPoint = new THREE.Vector3(11.5, 12, 11.5);

  function key(x, y, z) { return x + ',' + y + ',' + z; }
  function getBlock(x, y, z) { return blocks.get(key(x, y, z)); }
  function setBlock(x, y, z, t) { blocks.set(key(x, y, z), { x: x, y: y, z: z, t: t }); }
  function delBlock(x, y, z) { blocks.delete(key(x, y, z)); }
  function solidAt(x, y, z) {
    var b = blocks.get(key(x, y, z));
    return !!(b && SOLID[b.t]);
  }
  function opaqueAt(x, y, z) { return solidAt(x, y, z); }

  function topYAt(x, z) {
    for (var y = 40; y > -40; y--) {
      if (getBlock(x, y, z)) return y;
    }
    return null;
  }

  // ----- island generation -------------------------------------------
  var FACE_DEFS = [
    { n: [1, 0, 0], s: 0.86, v: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] },
    { n: [-1, 0, 0], s: 0.86, v: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
    { n: [0, 1, 0], s: 1.0, v: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] },
    { n: [0, -1, 0], s: 0.6, v: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
    { n: [0, 0, 1], s: 0.78, v: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
    { n: [0, 0, -1], s: 0.78, v: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] }
  ];

  function generateIsland() {
    blocks.clear();
    rand = mulberry32(SEED ^ 0x9e3779b9);
    var cx = GX / 2 - 0.5, cz = GZ / 2 - 0.5;
    var rx = GX / 2 - 1.4, rz = GZ / 2 - 1.4;

    for (var x = 0; x < GX; x++) {
      for (var z = 0; z < GZ; z++) {
        var dx = (x - cx) / rx, dz = (z - cz) / rz;
        var r = Math.sqrt(dx * dx + dz * dz) + (rand() - 0.5) * 0.17;
        if (r > 1) continue;

        var top = 3 + Math.round((1 - r) * 3.2) + (rand() < 0.3 ? 1 : 0);
        var bottom = top - 5 - Math.round((1 - r) * 3) - (rand() < 0.5 ? 1 : 0);
        for (var y = bottom; y <= top; y++) {
          var t = (y === top) ? GRASS : (y >= top - 2 ? DIRT : STONE);
          setBlock(x, y, z, t);
        }
      }
    }

    // spawn on the middle column
    var sx = Math.floor(cx), sz = Math.floor(cz);
    var sy = topYAt(sx, sz);
    spawnPoint.set(sx + 0.5, (sy === null ? 12 : sy + 1) + 0.02, sz + 0.5);
  }

  // ----- mesh rebuild -------------------------------------------------
  var scratchColor = new THREE.Color();

  function colorFor(type, faceIndex) {
    if (type === GRASS) {
      if (faceIndex === 2) return 0x7cc94f;
      if (faceIndex === 3) return HEX[DIRT];
      return 0x7a8b46;
    }
    return HEX[type] || 0xffffff;
  }

  function rebuild() {
    var pos = [], nor = [], col = [];
    var order = [0, 1, 2, 0, 2, 3];

    blocks.forEach(function (b) {
      var variation = 1 + (((b.x * 13 + b.y * 7 + b.z * 3) % 7) - 3) * 0.012;
      for (var f = 0; f < 6; f++) {
        var face = FACE_DEFS[f];
        if (opaqueAt(b.x + face.n[0], b.y + face.n[1], b.z + face.n[2])) continue;
        scratchColor.setHex(colorFor(b.t, f)).multiplyScalar(face.s * variation);
        var r = scratchColor.r, g = scratchColor.g, bl = scratchColor.b;
        for (var q = 0; q < 6; q++) {
          var corner = face.v[order[q]];
          pos.push(b.x + corner[0], b.y + corner[1], b.z + corner[2]);
          nor.push(face.n[0], face.n[1], face.n[2]);
          col.push(r, g, bl);
        }
      }
    });

    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeBoundingSphere();

    if (blockMesh) {
      blockMesh.geometry.dispose();
      blockMesh.geometry = geo;
    } else {
      blockMesh = new THREE.Mesh(geo, blockMaterial);
      blockMesh.frustumCulled = false;
      scene.add(blockMesh);
    }
  }

  // ------------------------------------------------------------------
  // Clouds (pure decoration)
  // ------------------------------------------------------------------
  var clouds = [];
  (function makeClouds() {
    var mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    var geo = new THREE.BoxGeometry(1, 1, 1);
    for (var i = 0; i < 9; i++) {
      var g = new THREE.Group();
      var n = 2 + Math.floor(rand() * 3);
      for (var j = 0; j < n; j++) {
        var m = new THREE.Mesh(geo, mat);
        m.scale.set(2.4 + rand() * 3.2, 0.8 + rand() * 0.5, 1.6 + rand() * 2.2);
        m.position.set(j * 2.1 - n, rand() * 0.6, (rand() - 0.5) * 2.4);
        g.add(m);
      }
      var a = rand() * Math.PI * 2, d = 26 + rand() * 26;
      g.position.set(GX / 2 + Math.cos(a) * d, 15 + rand() * 10, GZ / 2 + Math.sin(a) * d);
      g.userData.speed = 0.25 + rand() * 0.5;
      scene.add(g);
      clouds.push(g);
    }
  })();

  // ------------------------------------------------------------------
  // Player
  // ------------------------------------------------------------------
  var player = {
    pos: new THREE.Vector3(11.5, 12, 11.5), // feet
    vel: new THREE.Vector3(),
    yaw: 0,
    pitch: 0,
    onGround: false
  };

  var keys = Object.create(null);

  var state = {
    playing: false,
    paused: false,
    lives: START_LIVES,
    score: 0,
    seeds: START_SEEDS,
    blooms: 0,
    bloomCount: 0,
    inventory: {},
    selected: DIRT
  };

  // ------------------------------------------------------------------
  // HUD
  // ------------------------------------------------------------------
  var toastTimer = 0;
  function toast(msg) {
    elToast.textContent = msg;
    elToast.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { elToast.classList.remove('visible'); }, 2200);
  }

  function updateHUD() {
    elSeeds.textContent = String(state.seeds);
    elBlooms.textContent = String(state.blooms);
    elLives.textContent = String(state.lives);
    elScore.textContent = String(state.score);
    var inv = state.inventory[state.selected] || 0;
    elGoal.textContent = 'Placing ' + NAMES[state.selected] + ' x' + inv +
      ' (1/2/3 picks) · E sows a seed · ' + WIN_BLOOMS + ' Starblooms to win';
  }

  // ------------------------------------------------------------------
  // Collision
  // ------------------------------------------------------------------
  function collides(px, py, pz) {
    var x0 = Math.floor(px - PLAYER_R + 1e-4), x1 = Math.floor(px + PLAYER_R - 1e-4);
    var y0 = Math.floor(py + 1e-4), y1 = Math.floor(py + PLAYER_H - 1e-4);
    var z0 = Math.floor(pz - PLAYER_R + 1e-4), z1 = Math.floor(pz + PLAYER_R - 1e-4);
    for (var x = x0; x <= x1; x++) {
      for (var y = y0; y <= y1; y++) {
        for (var z = z0; z <= z1; z++) {
          if (solidAt(x, y, z)) return true;
        }
      }
    }
    return false;
  }

  function overlapsPlayer(cell) {
    var minX = player.pos.x - PLAYER_R, maxX = player.pos.x + PLAYER_R;
    var minY = player.pos.y, maxY = player.pos.y + PLAYER_H;
    var minZ = player.pos.z - PLAYER_R, maxZ = player.pos.z + PLAYER_R;
    return (cell.x + 1 > minX && cell.x < maxX &&
            cell.y + 1 > minY && cell.y < maxY &&
            cell.z + 1 > minZ && cell.z < maxZ);
  }

  function moveAndCollide(dx, dy, dz) {
    var dist = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
    var steps = Math.max(1, Math.ceil(dist / 0.2));
    var sx = dx / steps, sy = dy / steps, sz = dz / steps;
    var grounded = player.onGround;   // state from the previous frame
    player.onGround = false;

    for (var i = 0; i < steps; i++) {
      if (sx !== 0) {
        var nx = player.pos.x + sx;
        if (!collides(nx, player.pos.y, player.pos.z)) player.pos.x = nx;
        else if (grounded && !collides(nx, player.pos.y + 1.0, player.pos.z)) {
          player.pos.y += 1.0; player.pos.x = nx;
        } else player.vel.x = 0;
      }
      if (sz !== 0) {
        var nz = player.pos.z + sz;
        if (!collides(player.pos.x, player.pos.y, nz)) player.pos.z = nz;
        else if (grounded && !collides(player.pos.x, player.pos.y + 1.0, nz)) {
          player.pos.y += 1.0; player.pos.z = nz;
        } else player.vel.z = 0;
      }
      if (sy !== 0) {
        var ny = player.pos.y + sy;
        if (!collides(player.pos.x, ny, player.pos.z)) player.pos.y = ny;
        else {
          if (sy < 0) { player.onGround = true; player.pos.y = Math.floor(ny) + 1; }
          player.vel.y = 0;
          sy = 0;
        }
      }
    }
  }

  // ------------------------------------------------------------------
  // Plants / flowers
  // ------------------------------------------------------------------
  function addFlowerBlock(p, x, y, z, t) {
    setBlock(x, y, z, t);
    p.keys.push(key(x, y, z));
  }

  function buildFlower(p) {
    for (var i = 0; i < p.keys.length; i++) blocks.delete(p.keys[i]);
    p.keys.length = 0;

    var x = p.x, y = p.y, z = p.z;
    addFlowerBlock(p, x, y, z, STEM);
    if (p.stage >= 1) addFlowerBlock(p, x, y + 1, z, STEM);
    if (p.stage >= 2) addFlowerBlock(p, x, y + 2, z, p.star ? STAR : PETAL);
    if (p.stage >= 3) {
      var t = p.star ? STAR : PETAL;
      addFlowerBlock(p, x + 1, y + 2, z, t);
      addFlowerBlock(p, x - 1, y + 2, z, t);
      addFlowerBlock(p, x, y + 2, z + 1, t);
      addFlowerBlock(p, x, y + 2, z - 1, t);
      if (p.star) {
        var light = new THREE.PointLight(0xffcf4d, 1.15, 10, 2);
        light.position.set(x + 0.5, y + 2.6, z + 0.5);
        scene.add(light);
        p.light = light;
      }
    }
    rebuild();
  }

  function removePlant(p) {
    for (var i = 0; i < p.keys.length; i++) blocks.delete(p.keys[i]);
    p.keys.length = 0;
    if (p.light) { scene.remove(p.light); p.light = null; }
    var idx = plants.indexOf(p);
    if (idx >= 0) plants.splice(idx, 1);
    rebuild();
  }

  function findPlantByKey(k) {
    for (var i = 0; i < plants.length; i++) {
      if (plants[i].keys.indexOf(k) >= 0) return plants[i];
    }
    return null;
  }

  function updatePlants(now) {
    for (var i = 0; i < plants.length; i++) {
      var p = plants[i];
      var stage = Math.min(3, Math.floor((now - p.start) / (GROW_MS / 4)));
      if (stage <= p.stage) continue;
      var becameFull = stage >= 3;
      p.stage = stage;
      if (becameFull) {
        state.bloomCount++;
        p.star = (state.bloomCount % 3 === 0);
      }
      buildFlower(p);
      if (becameFull) {
        state.score += 25;
        updateHUD();
        toast(p.star ? 'A Starbloom opened - click it to collect!' : 'A flower bloomed (+25)');
      }
    }
  }

  // ------------------------------------------------------------------
  // Interaction
  // ------------------------------------------------------------------
  var raycaster = new THREE.Raycaster();
  var screenCenter = new THREE.Vector2(0, 0);

  function pick() {
    if (!blockMesh) return null;
    raycaster.setFromCamera(screenCenter, camera);
    raycaster.far = REACH;
    var hits = raycaster.intersectObject(blockMesh, false);
    if (!hits.length) return null;
    var hit = hits[0];
    var n = hit.face.normal;
    var cell = {
      x: Math.floor(hit.point.x - n.x * 0.5),
      y: Math.floor(hit.point.y - n.y * 0.5),
      z: Math.floor(hit.point.z - n.z * 0.5)
    };
    return {
      cell: cell,
      normal: { x: Math.round(n.x), y: Math.round(n.y), z: Math.round(n.z) }
    };
  }

  function breakTarget() {
    var hit = pick();
    if (!hit) return;
    var b = getBlock(hit.cell.x, hit.cell.y, hit.cell.z);
    if (!b) return;

    if (b.t === STAR) {
      collectStarbloom(hit.cell);
      return;
    }
    if (b.t === STEM || b.t === PETAL) {
      var plant = findPlantByKey(key(hit.cell.x, hit.cell.y, hit.cell.z));
      if (plant) { removePlant(plant); return; }
    }

    delBlock(hit.cell.x, hit.cell.y, hit.cell.z);
    if (b.t === GRASS && rand() < 0.5) {
      state.seeds++;
      toast('A seed fell out of the grass');
    }
    state.inventory[b.t] = (state.inventory[b.t] || 0) + 1;
    state.selected = b.t;
    state.score += 1;
    rebuild();
    updateHUD();
  }

  function placeTarget() {
    var hit = pick();
    if (!hit) { toast('Aim at a block to build'); return; }
    var cell = {
      x: hit.cell.x + hit.normal.x,
      y: hit.cell.y + hit.normal.y,
      z: hit.cell.z + hit.normal.z
    };
    var t = state.selected;
    var inv = state.inventory[t] || 0;
    if (inv <= 0) { toast('No ' + NAMES[t] + ' blocks - break some first'); return; }
    if (getBlock(cell.x, cell.y, cell.z)) return;
    if (overlapsPlayer(cell)) { toast('Too close to build there'); return; }
    if (cell.y < -24 || cell.y > 48) return;

    setBlock(cell.x, cell.y, cell.z, t);
    state.inventory[t] = inv - 1;
    rebuild();
    updateHUD();
  }

  function plantSeed() {
    if (state.seeds <= 0) { toast('No seeds - break grass to find more'); return; }
    var hit = pick();
    if (!hit) { toast('Aim at soil to plant'); return; }
    var b = getBlock(hit.cell.x, hit.cell.y, hit.cell.z);
    if (!b || (b.t !== GRASS && b.t !== DIRT)) { toast('Seeds only take root in grass or soil'); return; }

    var ax = hit.cell.x, ay = hit.cell.y + 1, az = hit.cell.z;
    if (getBlock(ax, ay, az)) { toast('No room to plant here'); return; }

    plants.push({
      x: ax, y: ay, z: az,
      start: performance.now(),
      stage: -1,
      star: false,
      keys: [],
      light: null
    });
    state.seeds--;
    updateHUD();
    toast('Seed planted - it grows in ' + Math.round(GROW_MS / 1000) + 's');
  }

  function collectStarbloom(cell) {
    var plant = findPlantByKey(key(cell.x, cell.y, cell.z));
    if (plant) removePlant(plant);
    else { delBlock(cell.x, cell.y, cell.z); rebuild(); }

    state.blooms++;
    state.score += 100;
    updateHUD();
    toast('Starbloom ' + state.blooms + '/' + WIN_BLOOMS);

    if (state.blooms >= WIN_BLOOMS) endGame(true);
  }

  // ------------------------------------------------------------------
  // Player update
  // ------------------------------------------------------------------
  function updatePlayer(dt) {
    var f = 0, r = 0;
    if (keys['KeyW'] || keys['ArrowUp']) f += 1;
    if (keys['KeyS'] || keys['ArrowDown']) f -= 1;
    if (keys['KeyD'] || keys['ArrowRight']) r += 1;
    if (keys['KeyA'] || keys['ArrowLeft']) r -= 1;

    var len = Math.sqrt(f * f + r * r);
    if (len > 1) { f /= len; r /= len; }

    var sin = Math.sin(player.yaw), cos = Math.cos(player.yaw);
    player.vel.x = (-sin * f + cos * r) * SPEED;
    player.vel.z = (-cos * f - sin * r) * SPEED;

    if (keys['Space'] && player.onGround) {
      player.vel.y = JUMP_V;
      player.onGround = false;
    }
    player.vel.y -= GRAVITY * dt;
    if (player.vel.y < -45) player.vel.y = -45;

    moveAndCollide(player.vel.x * dt, player.vel.y * dt, player.vel.z * dt);

    if (player.pos.y < KILL_Y) loseLife();
  }

  function loseLife() {
    state.lives--;
    updateHUD();
    if (state.lives <= 0) { endGame(false); return; }
    respawn();
    toast('You fell off the island! ' + state.lives + ' ' + (state.lives === 1 ? 'life' : 'lives') + ' left');
  }

  function respawn() {
    player.pos.copy(spawnPoint);
    player.vel.set(0, 0, 0);
    player.yaw = 0;
    player.pitch = 0;
    player.onGround = false;
  }

  function syncCamera() {
    camera.position.set(player.pos.x, player.pos.y + EYE, player.pos.z);
    camera.rotation.y = player.yaw;
    camera.rotation.x = player.pitch;
    camera.rotation.z = 0;
  }

  function titleCamera(t) {
    var a = t * 0.00012;
    var cx = GX / 2, cz = GZ / 2;
    camera.position.set(cx + Math.cos(a) * 25, 15.5 + Math.sin(a * 1.7) * 1.6, cz + Math.sin(a) * 25);
    camera.lookAt(cx, 5.5, cz);
  }

  // ------------------------------------------------------------------
  // Game flow
  // ------------------------------------------------------------------
  function resetWorld() {
    for (var i = 0; i < plants.length; i++) {
      if (plants[i].light) scene.remove(plants[i].light);
    }
    plants.length = 0;

    generateIsland();
    rebuild();

    player.pos.copy(spawnPoint);
    player.vel.set(0, 0, 0);
    player.yaw = 0;
    player.pitch = 0;
    player.onGround = false;

    state.lives = START_LIVES;
    state.score = 0;
    state.seeds = START_SEEDS;
    state.blooms = 0;
    state.bloomCount = 0;
    state.inventory = {};
    state.selected = DIRT;
    state.paused = false;
  }

  function startGame(wantLock) {
    resetWorld();
    titleEl.classList.add('hidden');
    endEl.classList.add('hidden');
    hudEl.classList.add('visible');
    cross.style.opacity = '1';
    state.playing = true;
    state.paused = false;
    updateHUD();
    if (wantLock && canvas.requestPointerLock) canvas.requestPointerLock();
  }

  function endGame(won) {
    state.playing = false;
    state.paused = false;
    if (document.pointerLockElement === canvas && document.exitPointerLock) document.exitPointerLock();
    cross.style.opacity = '0';
    hudEl.classList.remove('visible');

    endTitle.textContent = won ? 'Island in Bloom' : 'Out of Lives';
    endStats.innerHTML = '';
    var lines = [
      (won ? 'All ' : '') + state.blooms + ' / ' + WIN_BLOOMS + ' Starblooms',
      'Score ' + state.score
    ];
    endStats.textContent = lines.join('  ·  ');
    endEl.classList.remove('hidden');
  }

  // ------------------------------------------------------------------
  // Input
  // ------------------------------------------------------------------
  document.addEventListener('keydown', function (e) {
    keys[e.code] = true;
    if (!state.playing || state.paused) return;

    if (e.code === 'KeyE') plantSeed();
    if (e.code === 'Digit1') { state.selected = GRASS; updateHUD(); }
    if (e.code === 'Digit2') { state.selected = DIRT; updateHUD(); }
    if (e.code === 'Digit3') { state.selected = STONE; updateHUD(); }

    if (e.code === 'Space' || e.code.indexOf('Arrow') === 0) e.preventDefault();
  });

  document.addEventListener('keyup', function (e) { keys[e.code] = false; });
  window.addEventListener('blur', function () { keys = Object.create(null); });

  document.addEventListener('mousemove', function (e) {
    if (document.pointerLockElement !== canvas) return;
    if (!state.playing || state.paused) return;
    player.yaw -= e.movementX * 0.0022;
    player.pitch -= e.movementY * 0.0022;
    var lim = Math.PI / 2 - 0.02;
    player.pitch = Math.max(-lim, Math.min(lim, player.pitch));
  });

  document.addEventListener('mousedown', function (e) {
    if (!state.playing || state.paused) return;
    if (document.pointerLockElement !== canvas && !shotMode) return;
    if (e.button === 0) breakTarget();
    else if (e.button === 2) placeTarget();
  });

  document.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  document.addEventListener('pointerlockchange', function () {
    if (shotMode) return;
    var locked = document.pointerLockElement === canvas;
    if (state.playing && !locked) {
      state.paused = true;
      toast('Click to resume');
    } else if (locked) {
      state.paused = false;
    }
  });

  canvas.addEventListener('click', function () {
    if (!state.playing || shotMode) return;
    if (document.pointerLockElement !== canvas && canvas.requestPointerLock) canvas.requestPointerLock();
  });

  titleEl.addEventListener('click', function () {
    if (!state.playing) startGame(true);
  });
  startBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    if (!state.playing) startGame(true);
  });
  restartBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    startGame(true);
  });

  window.addEventListener('resize', function () {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // ------------------------------------------------------------------
  // Screenshot staging (?shot=start|play|end&seed=N)
  // ------------------------------------------------------------------
  function stageShot() {
    if (!shotMode) return;

    if (shotMode === 'play' || shotMode === 'end') {
      startGame(false);
      state.paused = false;
    }

    if (shotMode === 'play') {
      var now = performance.now();

      // stand on the highest clear column of the back of the island, so the bed below is in view
      var stand = null;
      for (var sx = 9; sx <= 15; sx++) {
        for (var sz = 15; sz <= 19; sz++) {
          var gy = topYAt(sx, sz);
          if (gy === null || getBlock(sx, gy + 1, sz) || getBlock(sx, gy + 2, sz)) continue;
          if (!stand || gy > stand.gy) stand = { x: sx, z: sz, gy: gy };
        }
      }
      if (!stand) { stand = { x: 12, z: 17, gy: topYAt(12, 17) || 6 }; }

      // a bed of flowers at three growth stages, a few paces down the slope
      var bed = [
        [stand.x - 3, stand.z - 9, 1.0],
        [stand.x, stand.z - 9, 1.0],
        [stand.x + 3, stand.z - 9, 1.0],
        [stand.x - 4, stand.z - 7, 0.55],
        [stand.x + 1, stand.z - 6, 0.28]
      ];
      for (var i = 0; i < bed.length; i++) {
        var by = topYAt(bed[i][0], bed[i][1]);
        if (by === null) continue;
        plants.push({
          x: bed[i][0], y: by + 1, z: bed[i][1],
          start: now - GROW_MS * bed[i][2],
          stage: -1,
          star: false,
          keys: [],
          light: null
        });
      }
      updatePlants(now);

      player.pos.set(stand.x + 0.5, stand.gy + 1.02, stand.z + 0.5);
      player.yaw = 0;
      player.pitch = -0.1;
      state.seeds = 5;
      state.blooms = 2;
      state.score = 245;
      updateHUD();
    }

    if (shotMode === 'end') {
      state.blooms = WIN_BLOOMS;
      state.score = 640;
      updateHUD();
      endGame(true);
    }
  }

  // ------------------------------------------------------------------
  // Main loop
  // ------------------------------------------------------------------
  var last = performance.now();
  var frames = 0;

  function frame(t) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (t - last) / 1000);
    last = t;

    if (state.playing && !state.paused) {
      updatePlayer(dt);
      updatePlants(performance.now());
      syncCamera();
    } else if (!state.playing) {
      titleCamera(t);
    }

    for (var i = 0; i < clouds.length; i++) {
      var c = clouds[i];
      c.position.x += c.userData.speed * dt;
      if (c.position.x > GX + 45) c.position.x = -30;
    }

    renderer.render(scene, camera);

    frames++;
    if (shotMode && frames === 3) window.__shotReady = true;
  }

  // boot
  generateIsland();
  rebuild();
  stageShot();
  syncCamera();
  updateHUD();
  requestAnimationFrame(frame);
})();
