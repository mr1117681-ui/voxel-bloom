/*!
 * Voxel Bloom - a small first-person voxel sandbox.
 * Plain browser script: expects THREE (three.js r149) and window.VoxelBloomUI.
 */
(function () {
  "use strict";

  if (!window.THREE) {
    console.error("Voxel Bloom needs three.js loaded before game.js");
    return;
  }

  var THREE = window.THREE;

  // ---------------------------------------------------------------------
  // Tuning
  // ---------------------------------------------------------------------
  var SIZE = 24;                 // island footprint in blocks
  var HALF = SIZE / 2;
  var GRAVITY = 26;
  var JUMP_SPEED = 8.2;
  var WALK_SPEED = 4.6;
  var PLAYER_HEIGHT = 1.7;
  var PLAYER_RADIUS = 0.3;
  var EYE_HEIGHT = 1.55;
  var REACH = 6;
  var GROW_TIME = 20;            // seconds for a seed to finish growing
  var START_SEEDS = 8;
  var START_LIVES = 3;
  var BLOOMS_TO_WIN = 6;
  var FALL_LIMIT = -24;
  var FLOWER_SCORE = 25;
  var BLOOM_SCORE = 100;

  var GRASS = 1, DIRT = 2, STONE = 3;
  var BLOCK_NAMES = { 1: "Grass", 2: "Dirt", 3: "Stone" };
  var PETAL_COLORS = [0xff9ec4, 0xfff2a8, 0xc9a7ff, 0xff8b7a, 0x9fd7ff];

  // ---------------------------------------------------------------------
  // Seeded random (mulberry32)
  // ---------------------------------------------------------------------
  function makeRng(seed) {
    var s = seed >>> 0;
    return function () {
      s = (s + 0x6d2b79f5) | 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  var urlParams = new URLSearchParams(window.location.search);
  var shotMode = urlParams.get("shot") || "";
  var initialSeed = parseInt(urlParams.get("seed") || "1", 10);
  if (!isFinite(initialSeed)) initialSeed = 1;

  var worldRng = makeRng(initialSeed + 1);

  // ---------------------------------------------------------------------
  // Renderer, scene, camera, lights
  // ---------------------------------------------------------------------
  var canvas = document.getElementById("scene");
  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  if ("outputEncoding" in renderer) renderer.outputEncoding = THREE.sRGBEncoding;

  var scene = new THREE.Scene();
  scene.background = new THREE.Color(0x9ed7f7);
  scene.fog = new THREE.Fog(0x9ed7f7, 55, 130);

  var camera = new THREE.PerspectiveCamera(
    72, window.innerWidth / window.innerHeight, 0.1, 400
  );
  camera.rotation.order = "YXZ";

  scene.add(new THREE.HemisphereLight(0xcfe9ff, 0x3f5a34, 0.6));

  var sun = new THREE.DirectionalLight(0xfff3d0, 0.72);
  sun.position.set(28, 40, 16);
  scene.add(sun);

  var fill = new THREE.DirectionalLight(0xbfd8ff, 0.16);
  fill.position.set(-22, 14, -18);
  scene.add(fill);

  // ---------------------------------------------------------------------
  // Block textures
  // ---------------------------------------------------------------------
  function makePixelTexture(kind) {
    var size = 16;
    var c = document.createElement("canvas");
    c.width = c.height = size;
    var ctx = c.getContext("2d");
    var rand = makeRng(1000 + kind.length * 37);
    var base;
    if (kind === "grassTop") base = [88, 162, 74];
    else if (kind === "grassSide") base = [124, 94, 62];
    else if (kind === "dirt") base = [124, 92, 60];
    else base = [132, 134, 142];

    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        var t = 0.84 + rand() * 0.3;
        ctx.fillStyle = "rgb(" + ((base[0] * t) | 0) + "," +
          ((base[1] * t) | 0) + "," + ((base[2] * t) | 0) + ")";
        ctx.fillRect(x, y, 1, 1);
      }
    }

    if (kind === "grassSide") {
      // a ragged green cap over the dirt
      for (var gx = 0; gx < size; gx++) {
        var depth = 4 + Math.floor(rand() * 3);
        for (var gy = 0; gy < depth; gy++) {
          var gt = 0.82 + rand() * 0.32;
          ctx.fillStyle = "rgb(" + ((84 * gt) | 0) + "," +
            ((156 * gt) | 0) + "," + ((70 * gt) | 0) + ")";
          ctx.fillRect(gx, gy, 1, 1);
        }
      }
    }

    var tex = new THREE.CanvasTexture(c);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    if ("encoding" in tex) tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  var blockGeo = new THREE.BoxGeometry(1, 1, 1);
  var matGrassTop = new THREE.MeshLambertMaterial({ map: makePixelTexture("grassTop") });
  var matGrassSide = new THREE.MeshLambertMaterial({ map: makePixelTexture("grassSide") });
  var matDirt = new THREE.MeshLambertMaterial({ map: makePixelTexture("dirt") });
  var matStone = new THREE.MeshLambertMaterial({ map: makePixelTexture("stone") });

  // three.js box material order: +x, -x, +y, -y, +z, -z
  var GRASS_MATS = [matGrassSide, matGrassSide, matGrassTop, matDirt, matGrassSide, matGrassSide];
  var MATS = { 1: GRASS_MATS, 2: matDirt, 3: matStone };

  // ---------------------------------------------------------------------
  // World storage
  // ---------------------------------------------------------------------
  var blocks = new Map();       // "x,y,z" -> block type
  var blockMeshes = new Map();  // "x,y,z" -> THREE.Mesh
  var clouds = [];
  var flowers = [];
  var starGroups = [];          // flower groups that can be collected
  var finishedFlowers = 0;

  function key(x, y, z) {
    return x + "," + y + "," + z;
  }

  function blockTypeAt(bx, by, bz) {
    return blocks.get(key(bx, by, bz));
  }

  function isSolidAt(bx, by, bz) {
    return blocks.has(key(bx, by, bz));
  }

  function addBlock(bx, by, bz, type) {
    var k = key(bx, by, bz);
    if (blocks.has(k)) return;
    blocks.set(k, type);
    var mesh = new THREE.Mesh(blockGeo, MATS[type]);
    mesh.position.set(bx - HALF + 0.5, by + 0.5, bz - HALF + 0.5);
    scene.add(mesh);
    blockMeshes.set(k, mesh);
  }

  function removeBlock(bx, by, bz) {
    var k = key(bx, by, bz);
    if (!blocks.has(k)) return;
    var mesh = blockMeshes.get(k);
    if (mesh) scene.remove(mesh);
    blockMeshes.delete(k);
    blocks.delete(k);
  }

  function clearWorld() {
    blocks.forEach(function (type, k) {
      var mesh = blockMeshes.get(k);
      if (mesh) scene.remove(mesh);
    });
    blocks.clear();
    blockMeshes.clear();

    for (var i = 0; i < flowers.length; i++) scene.remove(flowers[i].group);
    flowers.length = 0;
    starGroups.length = 0;
    finishedFlowers = 0;
  }

  // ---------------------------------------------------------------------
  // Island generation
  // ---------------------------------------------------------------------
  function generateWorld(seed) {
    clearWorld();
    var rng = makeRng(seed);

    for (var x = 0; x < SIZE; x++) {
      for (var z = 0; z < SIZE; z++) {
        var nx = (x + 0.5 - HALF) / HALF;
        var nz = (z + 0.5 - HALF) / HALF;
        var d2 = nx * nx + nz * nz;
        if (d2 > 1.0 + rng() * 0.14) continue;   // ragged rim

        addBlock(x, 0, z, GRASS);
        addBlock(x, -1, z, DIRT);
        addBlock(x, -2, z, DIRT);

        if (d2 < 0.86) {
          addBlock(x, -3, z, STONE);
          addBlock(x, -4, z, STONE);
        }
        if (d2 < 0.58) {
          addBlock(x, -5, z, STONE);
          addBlock(x, -6, z, STONE);
        }
      }
    }
  }

  var cloudMat = new THREE.MeshLambertMaterial({
    color: 0xffffff, transparent: true, opacity: 0.88
  });

  function buildClouds() {
    var rng = makeRng(4242);
    for (var i = 0; i < 7; i++) {
      var group = new THREE.Group();
      var parts = 2 + Math.floor(rng() * 3);
      for (var j = 0; j < parts; j++) {
        var puff = new THREE.Mesh(blockGeo, cloudMat);
        puff.scale.set(3 + rng() * 3, 0.8 + rng() * 0.7, 2 + rng() * 2.5);
        puff.position.set((rng() - 0.5) * 5, (rng() - 0.5) * 1.2, (rng() - 0.5) * 4);
        group.add(puff);
      }
      group.position.set((rng() - 0.5) * 70, 15 + rng() * 9, (rng() - 0.5) * 70);
      scene.add(group);
      clouds.push(group);
    }
  }

  function updateClouds(dt) {
    for (var i = 0; i < clouds.length; i++) {
      var c = clouds[i];
      c.position.x += dt * 0.7;
      if (c.position.x > 45) c.position.x = -45;
    }
  }

  // ---------------------------------------------------------------------
  // Game state
  // ---------------------------------------------------------------------
  var state = {
    seed: initialSeed,
    seeds: START_SEEDS,
    lives: START_LIVES,
    score: 0,
    starblooms: 0,
    selected: GRASS,
    playing: false,
    over: false
  };

  var player = {
    pos: new THREE.Vector3(0, 1, 0),
    vel: new THREE.Vector3(),
    onGround: true,
    yaw: 0,
    pitch: 0
  };

  // ---------------------------------------------------------------------
  // Collision
  // ---------------------------------------------------------------------
  function collidesAt(px, py, pz) {
    var minX = Math.floor(px - PLAYER_RADIUS + HALF);
    var maxX = Math.floor(px + PLAYER_RADIUS + HALF);
    var minY = Math.floor(py);
    var maxY = Math.floor(py + PLAYER_HEIGHT - 0.001);
    var minZ = Math.floor(pz - PLAYER_RADIUS + HALF);
    var maxZ = Math.floor(pz + PLAYER_RADIUS + HALF);

    for (var x = minX; x <= maxX; x++) {
      for (var y = minY; y <= maxY; y++) {
        for (var z = minZ; z <= maxZ; z++) {
          if (isSolidAt(x, y, z)) return true;
        }
      }
    }
    return false;
  }

  function blockHitsPlayer(bx, by, bz) {
    var minX = bx - HALF, maxX = minX + 1;
    var minY = by, maxY = by + 1;
    var minZ = bz - HALF, maxZ = minZ + 1;
    var px = player.pos.x, py = player.pos.y, pz = player.pos.z;

    return (
      px + PLAYER_RADIUS > minX && px - PLAYER_RADIUS < maxX &&
      py + PLAYER_HEIGHT > minY && py < maxY &&
      pz + PLAYER_RADIUS > minZ && pz - PLAYER_RADIUS < maxZ
    );
  }

  function resetPlayer() {
    var spawnY = 1;
    for (var y = 8; y > -8; y--) {
      if (isSolidAt(Math.floor(HALF), y, Math.floor(HALF))) {
        spawnY = y + 1;
        break;
      }
    }
    player.pos.set(0, spawnY + 0.02, 0);
    player.vel.set(0, 0, 0);
    player.onGround = true;
  }

  function updatePlayer(dt) {
    var forward = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0);
    var strafe = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
    if (forward || strafe) {
      var len = Math.hypot(forward, strafe);
      forward /= len;
      strafe /= len;
    }

    var sin = Math.sin(player.yaw);
    var cos = Math.cos(player.yaw);
    var vx = (-sin * forward + cos * strafe) * WALK_SPEED;
    var vz = (-cos * forward - sin * strafe) * WALK_SPEED;

    if (keys.Space && player.onGround) {
      player.vel.y = JUMP_SPEED;
      player.onGround = false;
    }
    player.vel.y -= GRAVITY * dt;
    if (player.vel.y < -40) player.vel.y = -40;

    var nx = player.pos.x + vx * dt;
    if (!collidesAt(nx, player.pos.y, player.pos.z)) player.pos.x = nx;

    var nz = player.pos.z + vz * dt;
    if (!collidesAt(player.pos.x, player.pos.y, nz)) player.pos.z = nz;

    player.onGround = false;
    var ny = player.pos.y + player.vel.y * dt;
    if (!collidesAt(player.pos.x, ny, player.pos.z)) {
      player.pos.y = ny;
    } else {
      if (player.vel.y < 0) player.onGround = true;
      player.vel.y = 0;
    }
  }

  function loseLife() {
    state.lives -= 1;
    if (state.lives > 0) {
      resetPlayer();
      player.pitch = -0.1;
      syncHud();
    } else {
      endGame(false);
    }
  }

  function checkFall() {
    if (player.pos.y < FALL_LIMIT) loseLife();
  }

  // ---------------------------------------------------------------------
  // Voxel raycast
  // ---------------------------------------------------------------------
  function raycastBlocks(origin, dir, maxDist) {
    var ox = origin.x + HALF, oy = origin.y, oz = origin.z + HALF;
    var x = Math.floor(ox), y = Math.floor(oy), z = Math.floor(oz);

    var stepX = dir.x > 0 ? 1 : dir.x < 0 ? -1 : 0;
    var stepY = dir.y > 0 ? 1 : dir.y < 0 ? -1 : 0;
    var stepZ = dir.z > 0 ? 1 : dir.z < 0 ? -1 : 0;

    var tDeltaX = stepX ? Math.abs(1 / dir.x) : Infinity;
    var tDeltaY = stepY ? Math.abs(1 / dir.y) : Infinity;
    var tDeltaZ = stepZ ? Math.abs(1 / dir.z) : Infinity;

    var tMaxX = stepX > 0 ? (x + 1 - ox) * tDeltaX
      : stepX < 0 ? (ox - x) * tDeltaX : Infinity;
    var tMaxY = stepY > 0 ? (y + 1 - oy) * tDeltaY
      : stepY < 0 ? (oy - y) * tDeltaY : Infinity;
    var tMaxZ = stepZ > 0 ? (z + 1 - oz) * tDeltaZ
      : stepZ < 0 ? (oz - z) * tDeltaZ : Infinity;

    var t = 0;
    var normal = { x: 0, y: 0, z: 0 };

    for (var i = 0; i < 256 && t <= maxDist; i++) {
      if (isSolidAt(x, y, z)) {
        return { x: x, y: y, z: z, normal: normal, dist: t };
      }
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        x += stepX; t = tMaxX; tMaxX += tDeltaX;
        normal = { x: -stepX, y: 0, z: 0 };
      } else if (tMaxY < tMaxZ) {
        y += stepY; t = tMaxY; tMaxY += tDeltaY;
        normal = { x: 0, y: -stepY, z: 0 };
      } else {
        z += stepZ; t = tMaxZ; tMaxZ += tDeltaZ;
        normal = { x: 0, y: 0, z: -stepZ };
      }
    }
    return null;
  }

  var highlight = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1.006, 1.006, 1.006)),
    new THREE.LineBasicMaterial({ color: 0x101820, transparent: true, opacity: 0.55 })
  );
  highlight.visible = false;
  scene.add(highlight);

  var target = null;
  var lookDir = new THREE.Vector3();

  function updateTarget() {
    camera.getWorldDirection(lookDir);
    target = raycastBlocks(camera.position, lookDir, REACH);
    if (target && state.playing && !state.over) {
      highlight.visible = true;
      highlight.position.set(
        target.x - HALF + 0.5, target.y + 0.5, target.z - HALF + 0.5
      );
    } else {
      highlight.visible = false;
    }
  }

  // ---------------------------------------------------------------------
  // Flowers
  // ---------------------------------------------------------------------
  function makeGlowTexture() {
    var size = 64;
    var c = document.createElement("canvas");
    c.width = c.height = size;
    var ctx = c.getContext("2d");
    var grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0, "rgba(255,226,140,0.9)");
    grad.addColorStop(0.35, "rgba(255,200,90,0.45)");
    grad.addColorStop(1, "rgba(255,190,70,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    var tex = new THREE.CanvasTexture(c);
    return tex;
  }

  var glowTexture = makeGlowTexture();

  // A matte material from a hex colour, converted to linear so it renders as intended.
  function matte(hex) {
    var mat = new THREE.MeshLambertMaterial({ color: hex });
    mat.color.convertSRGBToLinear();
    return mat;
  }

  function flowerCellFree(bx, by, bz) {
    for (var i = 0; i < flowers.length; i++) {
      var f = flowers[i];
      if (f.bx === bx && f.by === by && f.bz === bz) return false;
    }
    return true;
  }

  function buildFlower(flower) {
    var group = new THREE.Group();
    group.position.set(
      flower.bx - HALF + 0.5, flower.by, flower.bz - HALF + 0.5
    );

    var stem = new THREE.Mesh(blockGeo, matte(0x3f8a3c));
    stem.scale.set(0.1, 0.36, 0.1);
    stem.position.y = 0.18;
    group.add(stem);

    var leaves = new THREE.Group();
    var leafMat = matte(0x63b85c);
    for (var i = 0; i < 2; i++) {
      var leaf = new THREE.Mesh(blockGeo, leafMat);
      leaf.scale.set(0.2, 0.03, 0.1);
      leaf.position.set(i === 0 ? -0.11 : 0.11, 0.2 + i * 0.05, 0);
      leaf.rotation.z = i === 0 ? 0.4 : -0.4;
      leaves.add(leaf);
    }
    leaves.visible = false;
    group.add(leaves);

    var head = new THREE.Group();
    head.position.y = 0.46;
    var color = PETAL_COLORS[Math.floor(worldRng() * PETAL_COLORS.length)];
    var petalMat = matte(color);
    for (var p = 0; p < 5; p++) {
      var ang = (p / 5) * Math.PI * 2;
      var petal = new THREE.Mesh(blockGeo, petalMat);
      petal.scale.set(0.16, 0.07, 0.16);
      petal.position.set(Math.cos(ang) * 0.13, 0, Math.sin(ang) * 0.13);
      head.add(petal);
    }
    var coreMat = matte(0xffe27a);
    var core = new THREE.Mesh(blockGeo, coreMat);
    core.scale.set(0.11, 0.09, 0.11);
    head.add(core);
    head.visible = false;
    group.add(head);

    group.scale.setScalar(0.5);
    group.userData.flower = flower;

    flower.group = group;
    flower.head = head;
    flower.leaves = leaves;
    flower.petalMat = petalMat;
    flower.coreMat = coreMat;
  }

  function addFlower(bx, by, bz) {
    var flower = {
      bx: bx, by: by, bz: bz,
      progress: 0,
      finished: false,
      star: false,
      group: null,
      head: null,
      leaves: null,
      petalMat: null,
      coreMat: null,
      glow: null
    };
    buildFlower(flower);
    scene.add(flower.group);
    flowers.push(flower);
    return flower;
  }

  function applyFlowerProgress(flower) {
    var p = flower.progress;
    flower.group.scale.setScalar(0.5 + 0.7 * p);
    flower.leaves.visible = p > 0.25;
    flower.head.visible = p > 0.55;
  }

  function makeStarbloom(flower) {
    flower.star = true;
    flower.petalMat.color.setHex(0xffcf5c).convertSRGBToLinear();
    flower.petalMat.emissive.setHex(0x6b4c0a).convertSRGBToLinear();
    flower.coreMat.color.setHex(0xfff1b8).convertSRGBToLinear();
    flower.coreMat.emissive.setHex(0xffd166).convertSRGBToLinear();

    var glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTexture,
      color: new THREE.Color(0xffc85a).convertSRGBToLinear(),
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    }));
    glow.scale.set(0.95, 0.95, 1);
    glow.position.y = 0.5;
    flower.group.add(glow);
    flower.glow = glow;

    flower.group.scale.setScalar(1.2);
    starGroups.push(flower.group);
  }

  function updateFlowers(dt, time) {
    for (var i = 0; i < flowers.length; i++) {
      var f = flowers[i];
      if (!f.finished) {
        f.progress = Math.min(1, f.progress + dt / GROW_TIME);
        applyFlowerProgress(f);
        if (f.progress >= 1) {
          f.finished = true;
          finishedFlowers += 1;
          state.score += FLOWER_SCORE;
          if (finishedFlowers % 3 === 0) makeStarbloom(f);
          syncHud();
        }
      } else if (f.star) {
        f.group.rotation.y += dt * 0.9;
        if (f.glow) {
          f.glow.material.opacity = 0.55 + 0.2 * Math.sin(time * 3 + f.bx);
        }
      }
    }
  }

  // ---------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------
  var raycaster = new THREE.Raycaster();
  var screenCenter = new THREE.Vector2(0, 0);

  function starUnderCrosshair(maxDist) {
    if (!starGroups.length) return null;
    raycaster.setFromCamera(screenCenter, camera);
    raycaster.far = Math.min(maxDist, REACH);
    var hits = raycaster.intersectObjects(starGroups, true);
    if (!hits.length) return null;
    var obj = hits[0].object;
    while (obj && !obj.userData.flower) obj = obj.parent;
    return obj ? obj.userData.flower : null;
  }

  function collectBloom(flower) {
    var fi = flowers.indexOf(flower);
    if (fi >= 0) flowers.splice(fi, 1);
    var si = starGroups.indexOf(flower.group);
    if (si >= 0) starGroups.splice(si, 1);
    scene.remove(flower.group);

    state.starblooms += 1;
    state.score += BLOOM_SCORE;
    syncHud();

    if (state.starblooms >= BLOOMS_TO_WIN) endGame(true);
  }

  function breakBlock() {
    if (!target) return;

    var bloom = starUnderCrosshair(target.dist);
    if (bloom) {
      collectBloom(bloom);
      return;
    }

    var type = blockTypeAt(target.x, target.y, target.z);
    if (type === undefined) return;

    removeBlock(target.x, target.y, target.z);
    state.score += 1;
    if (type === GRASS && worldRng() < 0.35) state.seeds += 1;
    syncHud();
  }

  function placeBlock() {
    if (!target) return;
    var bx = target.x + target.normal.x;
    var by = target.y + target.normal.y;
    var bz = target.z + target.normal.z;

    if (isSolidAt(bx, by, bz)) return;
    if (!flowerCellFree(bx, by, bz)) return;
    if (blockHitsPlayer(bx, by, bz)) return;

    addBlock(bx, by, bz, state.selected);
  }

  function plantSeed() {
    if (!state.playing || state.over || state.seeds <= 0 || !target) return;
    if (target.normal.y !== 1) return;
    if (blockTypeAt(target.x, target.y, target.z) !== GRASS) return;

    var by = target.y + 1;
    if (isSolidAt(target.x, by, target.z)) return;
    if (!flowerCellFree(target.x, by, target.z)) return;

    state.seeds -= 1;
    addFlower(target.x, by, target.z);
    syncHud();
  }

  // ---------------------------------------------------------------------
  // HUD, crosshair, hotbar
  // ---------------------------------------------------------------------
  function syncHud() {
    if (!window.VoxelBloomUI) return;
    window.VoxelBloomUI.setHud({
      seeds: state.seeds,
      blooms: state.starblooms,
      lives: state.lives,
      score: state.score,
      goal: "Aim at grass and press E to plant. Collect " +
        BLOOMS_TO_WIN + " golden Starblooms."
    });
  }

  var hotbar = document.createElement("div");
  hotbar.id = "hotbar";
  hotbar.style.cssText = [
    "position:absolute", "left:50%", "bottom:18px", "transform:translateX(-50%)",
    "display:flex", "gap:8px", "z-index:12", "pointer-events:none",
    "font-family:'Trebuchet MS',sans-serif"
  ].join(";");

  var slots = [];
  [GRASS, DIRT, STONE].forEach(function (type, i) {
    var slot = document.createElement("div");
    slot.style.cssText = [
      "display:flex", "flex-direction:column", "align-items:center", "gap:4px",
      "min-width:64px", "padding:6px 10px", "border-radius:10px",
      "font-size:11px", "letter-spacing:.12em", "text-transform:uppercase",
      "color:#eaf3ff", "background:rgba(20,26,38,.55)",
      "border:1px solid rgba(255,255,255,.18)"
    ].join(";");
    slot.innerHTML = '<span style="font-size:14px;font-weight:700">' +
      (i + 1) + "</span><span>" + BLOCK_NAMES[type] + "</span>";
    hotbar.appendChild(slot);
    slots.push(slot);
  });
  document.body.appendChild(hotbar);

  var crosshair = document.createElement("div");
  crosshair.style.cssText = [
    "position:absolute", "left:50%", "top:50%", "width:8px", "height:8px",
    "margin:-4px 0 0 -4px", "border-radius:50%", "z-index:11",
    "pointer-events:none", "background:rgba(255,255,255,.85)",
    "box-shadow:0 0 0 2px rgba(0,0,0,.35)"
  ].join(";");
  document.body.appendChild(crosshair);

  function updateHotbar() {
    slots.forEach(function (slot, i) {
      var on = i + 1 === state.selected;
      slot.style.borderColor = on ? "#ffd166" : "rgba(255,255,255,.18)";
      slot.style.background = on ? "rgba(255,209,102,.22)" : "rgba(20,26,38,.55)";
    });
  }

  function setPlayChrome(visible) {
    hotbar.style.display = visible ? "flex" : "none";
    crosshair.style.display = visible ? "block" : "none";
  }

  // ---------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------
  var keys = Object.create(null);

  window.addEventListener("keydown", function (event) {
    if (event.code === "Space") event.preventDefault();
    if (!state.playing || state.over) return;
    keys[event.code] = true;

    if (event.code === "Digit1") { state.selected = GRASS; updateHotbar(); }
    else if (event.code === "Digit2") { state.selected = DIRT; updateHotbar(); }
    else if (event.code === "Digit3") { state.selected = STONE; updateHotbar(); }
    else if (event.code === "KeyE") plantSeed();
  });

  window.addEventListener("keyup", function (event) {
    keys[event.code] = false;
  });

  window.addEventListener("blur", function () {
    keys = Object.create(null);
  });

  document.addEventListener("mousemove", function (event) {
    if (document.pointerLockElement !== canvas) return;
    if (!state.playing || state.over) return;
    player.yaw -= event.movementX * 0.0022;
    player.pitch -= event.movementY * 0.0022;
    player.pitch = Math.max(-1.5, Math.min(1.5, player.pitch));
  });

  canvas.addEventListener("contextmenu", function (event) {
    event.preventDefault();
  });

  canvas.addEventListener("mousedown", function (event) {
    if (!state.playing || state.over) return;
    if (document.pointerLockElement !== canvas) {
      if (!shotMode) {
        try { canvas.requestPointerLock(); } catch (err) { /* ignore */ }
      }
      return;
    }
    if (event.button === 0) breakBlock();
    else if (event.button === 2) placeBlock();
  });

  window.addEventListener("resize", function () {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  });

  // ---------------------------------------------------------------------
  // Start / end
  // ---------------------------------------------------------------------
  function startGame(options) {
    var seed = options && options.seed != null ? (options.seed | 0) : initialSeed;

    state.seed = seed;
    state.seeds = START_SEEDS;
    state.lives = START_LIVES;
    state.score = 0;
    state.starblooms = 0;
    state.selected = GRASS;
    state.playing = true;
    state.over = false;

    worldRng = makeRng(seed + 1);
    generateWorld(seed);
    resetPlayer();
    player.yaw = 0;
    player.pitch = -0.12;

    updateHotbar();
    setPlayChrome(true);
    syncHud();

    if (!shotMode) {
      try { canvas.requestPointerLock(); } catch (err) { /* ignore */ }
    }
  }

  function endGame(won) {
    state.over = true;
    state.playing = false;
    keys = Object.create(null);
    highlight.visible = false;

    if (document.pointerLockElement === canvas) document.exitPointerLock();

    if (!window.VoxelBloomUI) return;
    if (won) window.VoxelBloomUI.showWin(state.score);
    else window.VoxelBloomUI.showLose(state.score);
  }

  function updateCamera() {
    camera.position.set(
      player.pos.x, player.pos.y + EYE_HEIGHT, player.pos.z
    );
    camera.rotation.set(player.pitch, player.yaw, 0);
  }

  function updateTitleCamera() {
    var a = elapsed * 0.12 + 0.7;
    camera.position.set(
      Math.cos(a) * 26, 13 + Math.sin(elapsed * 0.25) * 1.5, Math.sin(a) * 26
    );
    camera.lookAt(0, 1.5, 0);
  }

  // Screenshot staging (?shot=play|end only): a garden of flowers in front of the spawn
  // point, so a still frame shows what the game is about. Columns are offsets in blocks
  // from the island's centre and the last number is how grown the flower already is.
  var GARDEN = [
    [-2, -3, 0.35], [1, -3, 0.7], [-3, -4, 1], [2, -4, 1], [0, -5, 0.5],
    [-1, -6, 1], [3, -6, 1], [-4, -7, 1], [1, -8, 1], [-2, -8, 1]
  ];

  function stageGarden() {
    if (!state.playing) return;
    var cx = Math.floor(HALF);
    var cz = Math.floor(HALF);

    for (var i = 0; i < GARDEN.length; i++) {
      var bx = cx + GARDEN[i][0];
      var bz = cz + GARDEN[i][1];
      if (!isSolidAt(bx, 0, bz)) continue;
      if (!flowerCellFree(bx, 1, bz)) continue;

      var flower = addFlower(bx, 1, bz);
      var progress = GARDEN[i][2];
      flower.progress = progress;
      applyFlowerProgress(flower);

      if (progress >= 1) {
        flower.finished = true;
        finishedFlowers += 1;
        state.score += FLOWER_SCORE;
        if (finishedFlowers % 3 === 0) makeStarbloom(flower);
      }
    }

    player.pitch = -0.32;
    syncHud();
  }

  window.VoxelBloom = { start: startGame, stageGarden: stageGarden };

  // ---------------------------------------------------------------------
  // Main loop
  // ---------------------------------------------------------------------
  var clock = new THREE.Clock();
  var elapsed = 0;

  function animate() {
    window.requestAnimationFrame(animate);

    var dt = Math.min(clock.getDelta(), 0.05);
    elapsed += dt;

    if (state.playing && !state.over) {
      updatePlayer(dt);
      updateCamera();
      updateTarget();
      updateFlowers(dt, elapsed);
      checkFall();
    } else {
      updateTitleCamera();
      updateFlowers(dt, elapsed);
    }

    updateClouds(dt);
    renderer.render(scene, camera);
  }

  // ---------------------------------------------------------------------
  // Boot: build a world behind the title screen
  // ---------------------------------------------------------------------
  buildClouds();
  generateWorld(initialSeed);
  resetPlayer();
  setPlayChrome(false);
  updateHotbar();

  animate();
})();
