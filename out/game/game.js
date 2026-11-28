/* ============================================================================
   VOXEL BLOOM
   A small voxel sandbox on a floating island. Plant seeds, grow flowers,
   collect the every-third gold Starbloom. Three lives, one dusk.

   Everything lives in this file. index.html owns the DOM and CSS.
   three.js r149 is loaded globally by index.html (window.THREE).
   ========================================================================== */

(function () {
  'use strict';

  const THREE = window.THREE;
  if (!THREE) {
    console.error('[voxel-bloom] three.js did not load');
    return;
  }

  /* ------------------------------------------------------------------ utils */

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hash01(x, y, z) {
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1440662683);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  function formatTime(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return m + ':' + (s < 10 ? '0' + s : '' + s);
  }

  /* ----------------------------------------------------------- url / staging */

  const params = new URLSearchParams(location.search);
  const shot = window.__shot || null;
  const shotKind = shot ? shot.kind : null;
  const seedParam = parseInt(params.get('seed'), 10);
  const START_SEED = Number.isFinite(seedParam)
    ? seedParam >>> 0
    : shot
    ? shot.seed >>> 0
    : 1;

  /* --------------------------------------------------------------- constants */

  const GRID = 24;               // island footprint 24 x 24 blocks
  const GRID_MIN = -GRID / 2;    // cells -12 .. 11
  const GOAL_STARS = 6;
  const START_SEEDS = 8;
  const START_LIVES = 3;
  const GROW_TIME = 20;          // seconds from seed to full flower
  const STAGE_TIME = GROW_TIME / 4;
  const REACH = 6.5;             // block interaction distance
  const R = 0.3;                 // player half width
  const PLAYER_H = 1.76;         // player height
  const EYE = 1.6;               // eye height above feet
  const GRAVITY = 26;
  const JUMP = 8.7;
  const WALK = 5.1;
  const FALL_LIMIT = -22;

  const BLOCK_GRASS = 1;
  const BLOCK_DIRT = 2;
  const BLOCK_STONE = 3;

  const BLOCK_LOOK = {
    [BLOCK_GRASS]: { top: 0x5da84a, side: 0x7d5236, bottom: 0x5b3a26 },
    [BLOCK_DIRT]: { top: 0x8a5c3b, side: 0x7d5236, bottom: 0x5b3a26 },
    [BLOCK_STONE]: { top: 0x9a9ca8, side: 0x8b8d99, bottom: 0x74767f },
  };

  const BLOCK_NAME = {
    [BLOCK_GRASS]: 'grass',
    [BLOCK_DIRT]: 'dirt',
    [BLOCK_STONE]: 'stone',
  };

  const PETALS = [0xff8f9b, 0xd7a0ff, 0xfff0c8, 0x8fd8ff, 0xffb37a, 0xc8f08f];

  /* -------------------------------------------------------------------- dom */

  const $ = (id) => document.getElementById(id);

  const dom = {
    canvas: $('canvas'),
    hud: $('hud'),
    seeds: $('seeds'),
    starblooms: $('starblooms'),
    lives: $('lives'),
    score: $('score'),
    goal: $('goal'),
    crosshair: $('crosshair'),
    title: $('title'),
    win: $('win'),
    lose: $('lose'),
    play: $('play'),
    winRestart: $('win-restart'),
    loseRestart: $('lose-restart'),
    winScore: $('win-score'),
    winTime: $('win-time'),
    winBlooms: $('win-blooms'),
    loseScore: $('lose-score'),
    loseBlooms: $('lose-blooms'),
    loseTime: $('lose-time'),
    seedsStat: $('seeds-stat'),
    starbloomsStat: $('starblooms-stat'),
    livesStat: $('lives-stat'),
    scoreStat: $('score-stat'),
  };

  /* --------------------------------------------------------------- renderer */

  const renderer = new THREE.WebGLRenderer({
    canvas: dom.canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.08, 700);

  /* ------------------------------------------------------------------- sky */

  const HORIZON = 0xf0a878;

  const skyMat = new THREE.ShaderMaterial({
    uniforms: {
      topColor: { value: new THREE.Color(0x171432) },
      midColor: { value: new THREE.Color(0x5b4272) },
      horizonColor: { value: new THREE.Color(HORIZON) },
      lowColor: { value: new THREE.Color(0x2a2140) },
    },
    vertexShader: [
      'varying vec3 vDir;',
      'void main() {',
      '  vDir = normalize(position);',
      '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
      '}',
    ].join('\n'),
    fragmentShader: [
      'uniform vec3 topColor;',
      'uniform vec3 midColor;',
      'uniform vec3 horizonColor;',
      'uniform vec3 lowColor;',
      'varying vec3 vDir;',
      'void main() {',
      '  float h = vDir.y;',
      '  vec3 c;',
      '  if (h < 0.0) {',
      '    c = mix(lowColor, horizonColor, smoothstep(-0.55, 0.02, h));',
      '  } else {',
      '    c = mix(horizonColor, midColor, smoothstep(0.0, 0.26, h));',
      '    c = mix(c, topColor, smoothstep(0.2, 0.9, h));',
      '  }',
      '  gl_FragColor = vec4(c, 1.0);',
      '}',
    ].join('\n'),
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });

  const sky = new THREE.Mesh(new THREE.SphereGeometry(460, 32, 20), skyMat);
  sky.renderOrder = -1;
  scene.add(sky);

  scene.fog = new THREE.Fog(new THREE.Color(HORIZON).convertSRGBToLinear(), 44, 145);

  /* glow sprite texture (sun + starbloom halos) */

  const glowTex = (function () {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0.0, 'rgba(255, 250, 224, 1)');
    g.addColorStop(0.26, 'rgba(255, 219, 143, 0.78)');
    g.addColorStop(0.58, 'rgba(255, 175, 79, 0.24)');
    g.addColorStop(1.0, 'rgba(255, 150, 60, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  })();

  const sunSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTex,
      color: 0xffd9a4,
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    })
  );
  sunSprite.position.set(-70, 40, -118);
  sunSprite.scale.set(58, 58, 1);
  sunSprite.material.opacity = 0.72;
  scene.add(sunSprite);

  /* ----------------------------------------------------------------- lights */

  const hemi = new THREE.HemisphereLight(0xaec8ff, 0x4a3a44, 0.82);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffd6a6, 1.0);
  sun.position.set(19, 26, 10);
  sun.target.position.set(0, 0, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -21;
  sun.shadow.camera.right = 21;
  sun.shadow.camera.top = 21;
  sun.shadow.camera.bottom = -21;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 90;
  sun.shadow.bias = -0.0007;
  sun.shadow.normalBias = 0.035;
  scene.add(sun);
  scene.add(sun.target);

  const fill = new THREE.DirectionalLight(0x8b9be8, 0.38);
  fill.position.set(-13, 7, -15);
  scene.add(fill);

  /* warm bounce from below: keeps the island's underside readable so it
     reads as a floating object rather than a silhouette */
  const bounce = new THREE.DirectionalLight(0xffb884, 0.34);
  bounce.position.set(-4, -12, 8);
  scene.add(bounce);

  /* ------------------------------------------------------------------ world */

  /** Map of "x,y,z" -> block type */
  const world = new Map();

  const bkey = (x, y, z) => x + ',' + y + ',' + z;

  function getBlock(x, y, z) {
    return world.get(bkey(x, y, z)) || 0;
  }

  function setBlock(x, y, z, type) {
    world.set(bkey(x, y, z), type);
  }

  function delBlock(x, y, z) {
    world.delete(bkey(x, y, z));
  }

  const linCache = new Map();
  function lin(hex) {
    let c = linCache.get(hex);
    if (!c) {
      c = new THREE.Color(hex).convertSRGBToLinear();
      linCache.set(hex, c);
    }
    return c;
  }

  /* baked per-face shading (top brightest, sides darker, bottom darkest) */
  const FACES = [
    { n: [1, 0, 0], v: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], shade: 0.86, kind: 'side' },
    { n: [-1, 0, 0], v: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], shade: 0.68, kind: 'side' },
    { n: [0, 1, 0], v: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], shade: 1.0, kind: 'top' },
    { n: [0, -1, 0], v: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], shade: 0.46, kind: 'bottom' },
    { n: [0, 0, 1], v: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], shade: 0.8, kind: 'side' },
    { n: [0, 0, -1], v: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]], shade: 0.6, kind: 'side' },
  ];

  /* procedural block texture: near-white with darker edges, so every block
     face shows its seams and the island reads as stacked cubes */
  const blockTex = (function () {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    const rand = mulberry32(4711);
    for (let i = 0; i < 900; i++) {
      const x = Math.floor(rand() * size);
      const y = Math.floor(rand() * size);
      const a = (0.03 + rand() * 0.05).toFixed(3);
      ctx.fillStyle = 'rgba(0,0,0,' + a + ')';
      ctx.fillRect(x, y, 1, 1);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    ctx.fillRect(0, 0, size, 2);
    ctx.fillRect(0, size - 2, size, 2);
    ctx.fillRect(0, 0, 2, size);
    ctx.fillRect(size - 2, 0, 2, size);
    const tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    return tex;
  })();

  const worldMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, map: blockTex });
  let worldMesh = null;

  function rebuildWorldMesh() {
    const pos = [];
    const nor = [];
    const col = [];
    const uvs = [];
    const faceUV = [[0, 0], [1, 0], [1, 1], [0, 1]];

    world.forEach(function (type, key) {
      const parts = key.split(',');
      const bx = +parts[0];
      const by = +parts[1];
      const bz = +parts[2];
      const look = BLOCK_LOOK[type] || BLOCK_LOOK[BLOCK_STONE];
      const jitter = 0.88 + hash01(bx, by, bz) * 0.2;

      for (let f = 0; f < FACES.length; f++) {
        const face = FACES[f];
        if (getBlock(bx + face.n[0], by + face.n[1], bz + face.n[2])) continue;

        const base = lin(look[face.kind]);
        const r = base.r * face.shade * jitter;
        const g = base.g * face.shade * jitter;
        const b = base.b * face.shade * jitter;

        const v = face.v;
        const order = [0, 1, 2, 0, 2, 3];
        for (let i = 0; i < 6; i++) {
          const vi = order[i];
          const vv = v[vi];
          pos.push(bx + vv[0], by + vv[1], bz + vv[2]);
          nor.push(face.n[0], face.n[1], face.n[2]);
          col.push(r, g, b);
          uvs.push(faceUV[vi][0], faceUV[vi][1]);
        }
      }
    });

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.computeBoundingSphere();

    if (worldMesh) {
      scene.remove(worldMesh);
      worldMesh.geometry.dispose();
    }
    worldMesh = new THREE.Mesh(geo, worldMaterial);
    worldMesh.castShadow = true;
    worldMesh.receiveShadow = true;
    scene.add(worldMesh);
  }

  /* -------------------------------------------------------- island generator */

  function topAt(x, z) {
    for (let y = 6; y >= -16; y--) {
      if (getBlock(x, y, z)) return y;
    }
    return null;
  }

  function generateIsland(seed) {
    world.clear();
    const rand = mulberry32(seed * 2654435761 + 12345);
    const p1 = rand() * Math.PI * 2;
    const p2 = rand() * Math.PI * 2;
    const p3 = rand() * Math.PI * 2;
    const p4 = rand() * Math.PI * 2;
    const p5 = rand() * Math.PI * 2;
    const p6 = rand() * Math.PI * 2;

    for (let gx = GRID_MIN; gx < GRID_MIN + GRID; gx++) {
      for (let gz = GRID_MIN; gz < GRID_MIN + GRID; gz++) {
        const cx = gx + 0.5;
        const cz = gz + 0.5;
        const d = Math.sqrt(cx * cx + cz * cz);
        const a = Math.atan2(cz, cx);

        const edge =
          10.3 +
          1.2 * Math.sin(a * 3 + p1) +
          0.75 * Math.sin(a * 5 + p2) +
          0.4 * Math.sin(a * 8 + p3);

        if (d > edge) continue;

        const hill =
          Math.sin(cx * 0.42 + p4) * Math.cos(cz * 0.38 + p5) +
          0.32 * Math.sin((cx + cz) * 0.55 + p6);

        let top = 0;
        if (hill > 0.78) top = 1;
        if (hill > 1.12) top = 2;
        if (hill < -0.98) top = -1;
        if (d < 3.2) top = 0; // keep the spawn pad flat

        const taper = Math.max(0, Math.round((edge - d) * 0.42));
        const bottom = top - 5 - taper;

        for (let y = top; y >= bottom; y--) {
          const depth = top - y;
          let type = BLOCK_STONE;
          if (depth === 0) type = BLOCK_GRASS;
          else if (depth <= 2) type = BLOCK_DIRT;
          setBlock(gx, y, gz, type);
        }
      }
    }

    /* a few stone outcrops near the rim for silhouette interest */
    const outcrops = 3 + Math.floor(rand() * 2);
    for (let i = 0; i < outcrops; i++) {
      const a = rand() * Math.PI * 2;
      const rad = 6.2 + rand() * 3.2;
      const ox = Math.round(Math.cos(a) * rad);
      const oz = Math.round(Math.sin(a) * rad);
      const base = topAt(ox, oz);
      if (base === null) continue;
      const h = 1 + Math.floor(rand() * 2);
      for (let y = 1; y <= h; y++) setBlock(ox, base + y, oz, BLOCK_STONE);
      if (rand() > 0.5) setBlock(ox + 1, base + 1, oz, BLOCK_STONE);
    }
  }

  /* ------------------------------------------------------------- flowers ---- */

  const flowers = [];
  const FALLBACK_PETAL = 0xff8f9b;

  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const matCache = new Map();

  function boxMat(color, emissive) {
    const k = color + '|' + (emissive || 0);
    let m = matCache.get(k);
    if (!m) {
      m = new THREE.MeshLambertMaterial({
        color: new THREE.Color(color).convertSRGBToLinear(),
        map: blockTex,
      });
      if (emissive) {
        m.emissive = new THREE.Color(emissive).convertSRGBToLinear();
        m.emissiveIntensity = 1.15;
      }
      matCache.set(k, m);
    }
    return m;
  }

  function dim(hex, k) {
    const c = new THREE.Color(hex);
    c.multiplyScalar(k);
    return c.getHex();
  }

  const haloMat = new THREE.SpriteMaterial({
    map: glowTex,
    color: 0xffc25e,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    fog: false,
    blending: THREE.AdditiveBlending,
  });

  function flowerParts(f) {
    const stage = f.stage;
    const stemBoxes = [];
    const topBoxes = [];
    let topY = 0;

    const stemColor = 0x4fa364;
    const leafColor = 0x6ec97f;

    if (stage <= 0) {
      stemBoxes.push({ x: 0, y: 0.1, z: 0, sx: 0.3, sy: 0.2, sz: 0.3, color: 0x6b4a2e });
      stemBoxes.push({ x: 0, y: 0.26, z: 0, sx: 0.12, sy: 0.18, sz: 0.12, color: leafColor });
      return { stemBoxes: stemBoxes, topBoxes: topBoxes, topY: 0.34 };
    }

    const stemH = [0, 0.42, 0.7, 0.92, 1.1][Math.min(stage, 4)];
    const segH = 0.2;
    const segs = Math.max(1, Math.round(stemH / segH));
    for (let i = 0; i < segs; i++) {
      stemBoxes.push({
        x: 0,
        y: segH * (i + 0.5),
        z: 0,
        sx: 0.24,
        sy: segH * 0.97,
        sz: 0.24,
        color: stemColor,
      });
    }

    const leafYs = stage >= 2 ? [stemH * 0.36, stemH * 0.64] : [stemH * 0.44];
    for (let i = 0; i < leafYs.length; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      stemBoxes.push({
        x: side * 0.24,
        y: leafYs[i],
        z: 0,
        sx: 0.32,
        sy: 0.13,
        sz: 0.18,
        color: leafColor,
      });
      stemBoxes.push({
        x: side * 0.1,
        y: leafYs[i] + 0.06,
        z: side * 0.14,
        sx: 0.18,
        sy: 0.11,
        sz: 0.28,
        color: 0x5fb673,
      });
    }

    topY = stemH;

    if (stage === 3) {
      stemBoxes.push({ x: 0, y: stemH + 0.14, z: 0, sx: 0.32, sy: 0.3, sz: 0.32, color: 0x74b96a });
      stemBoxes.push({
        x: 0,
        y: stemH + 0.38,
        z: 0,
        sx: 0.2,
        sy: 0.16,
        sz: 0.2,
        color: f.isStar ? 0xffd277 : f.petal,
      });
      topY = stemH + 0.46;
      return { stemBoxes: stemBoxes, topBoxes: topBoxes, topY: topY };
    }

    /* stage 4: a compact block-built blossom: petals ring a fat centre cube,
       so the head reads as a flower and not as a slab on a stick */
    topY = stemH + 0.14;
    const petal = f.isStar ? 0xffc02e : f.petal;
    const emis = f.isStar ? 0xff9d1f : dim(f.petal, 0.34);

    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.3;
      topBoxes.push({
        x: Math.cos(a) * 0.16,
        y: -0.18,
        z: Math.sin(a) * 0.16,
        sx: 0.24,
        sy: 0.14,
        sz: 0.24,
        color: 0x63bd76,
      });
    }

    /* head: a mound of petals rather than a flat cap, so it reads as a
       blossom from the side and from above */
    const petals = [
      { y: 0.0, r: 0.44, n: 8, s: 0.34 },
      { y: 0.16, r: 0.27, n: 6, s: 0.3 },
    ];
    for (let L = 0; L < petals.length; L++) {
      const layer = petals[L];
      for (let i = 0; i < layer.n; i++) {
        const a = (i / layer.n) * Math.PI * 2 + 0.26 * (L + 1);
        topBoxes.push({
          x: Math.cos(a) * layer.r,
          y: layer.y,
          z: Math.sin(a) * layer.r,
          sx: layer.s,
          sy: 0.22,
          sz: layer.s,
          color: petal,
          emissive: emis,
        });
      }
    }

    if (f.isStar) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        topBoxes.push({
          x: Math.cos(a) * 0.68,
          y: -0.05,
          z: Math.sin(a) * 0.68,
          sx: 0.28,
          sy: 0.18,
          sz: 0.28,
          color: 0xffdd7a,
          emissive: 0xffb02e,
        });
      }
    }

    topBoxes.push({
      x: 0,
      y: 0.3,
      z: 0,
      sx: f.isStar ? 0.4 : 0.34,
      sy: 0.3,
      sz: f.isStar ? 0.4 : 0.34,
      color: f.isStar ? 0xfff6d2 : 0xfff0c8,
      emissive: f.isStar ? 0xffd277 : dim(0xfff0c8, 0.26),
    });

    return { stemBoxes: stemBoxes, topBoxes: topBoxes, topY: topY };
  }

  function removeFlowerVisual(f) {
    if (f.group) {
      scene.remove(f.group);
      f.group = null;
      f.topGroup = null;
      f.halo = null;
      f.light = null;
    }
  }

  function buildFlowerVisual(f) {
    removeFlowerVisual(f);

    const parts = flowerParts(f);
    const root = new THREE.Group();
    root.position.set(f.bx + 0.5, f.by + 1, f.bz + 0.5);

    for (let i = 0; i < parts.stemBoxes.length; i++) {
      const b = parts.stemBoxes[i];
      const m = new THREE.Mesh(unitBox, boxMat(b.color, b.emissive));
      m.position.set(b.x, b.y, b.z);
      m.scale.set(b.sx, b.sy, b.sz);
      m.castShadow = true;
      m.receiveShadow = true;
      root.add(m);
    }

    if (parts.topBoxes.length) {
      const top = new THREE.Group();
      top.position.set(0, parts.topY, 0);
      for (let i = 0; i < parts.topBoxes.length; i++) {
        const b = parts.topBoxes[i];
        const m = new THREE.Mesh(unitBox, boxMat(b.color, b.emissive));
        m.position.set(b.x, b.y, b.z);
        m.scale.set(b.sx, b.sy, b.sz);
        m.castShadow = true;
        m.receiveShadow = true;
        top.add(m);
      }
      root.add(top);
      f.topGroup = top;
    }

    if (f.isStar && f.done) {
      const halo = new THREE.Sprite(haloMat);
      halo.position.set(0, parts.topY + 0.6, 0);
      halo.scale.set(2.6, 2.6, 1);
      root.add(halo);
      f.halo = halo;

      /* a real warm light pool under each Starbloom: this is what makes the
         gold read as glow on the grass around it */
      const light = new THREE.PointLight(0xffb45c, 1.7, 9, 1.5);
      light.position.set(0, parts.topY + 0.3, 0);
      root.add(light);
      f.light = light;
    }

    scene.add(root);
    f.group = root;
  }

  function flowerAt(x, y, z) {
    for (let i = 0; i < flowers.length; i++) {
      const f = flowers[i];
      if (f.bx === x && f.by === y && f.bz === z) return f;
    }
    return null;
  }

  function removeFlower(f, silent) {
    const idx = flowers.indexOf(f);
    if (idx >= 0) flowers.splice(idx, 1);
    removeFlowerVisual(f);
    if (!silent) hint('The flower wilted.');
  }

  /* ------------------------------------------------------------ decor rocks */

  const floaters = [];

  function buildFloatingRocks(seed) {
    const rand = mulberry32(seed * 1103515245 + 77);
    for (let i = 0; i < 3; i++) {
      const g = new THREE.Group();
      const a = rand() * Math.PI * 2;
      const rad = 15.5 + rand() * 5;
      g.position.set(Math.cos(a) * rad, 1.5 + rand() * 5, Math.sin(a) * rad);
      const n = 3 + Math.floor(rand() * 4);
      for (let k = 0; k < n; k++) {
        const s = 0.5 + rand() * 0.9;
        const m = new THREE.Mesh(unitBox, boxMat(0x9a9ba6));
        m.scale.set(s, s * (0.7 + rand() * 0.6), s);
        m.position.set((rand() - 0.5) * 1.6, (rand() - 0.5) * 1.2, (rand() - 0.5) * 1.6);
        m.rotation.y = rand() * Math.PI;
        m.castShadow = true;
        m.receiveShadow = true;
        g.add(m);
      }
      scene.add(g);
      floaters.push({ group: g, baseY: g.position.y, phase: rand() * Math.PI * 2, bob: 0.2 + rand() * 0.3 });
    }
  }

  function clearFloatingRocks() {
    for (let i = 0; i < floaters.length; i++) scene.remove(floaters[i].group);
    floaters.length = 0;
  }

  /* ------------------------------------------------------------ dust motes */

  const MOTE_COUNT = 90;
  const motePos = new Float32Array(MOTE_COUNT * 3);
  const moteSeed = new Float32Array(MOTE_COUNT);

  (function seedMotes() {
    const rand = mulberry32(9001);
    for (let i = 0; i < MOTE_COUNT; i++) {
      motePos[i * 3] = (rand() - 0.5) * 34;
      motePos[i * 3 + 1] = 0.4 + rand() * 11;
      motePos[i * 3 + 2] = (rand() - 0.5) * 34;
      moteSeed[i] = rand() * 10;
    }
  })();

  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  const motes = new THREE.Points(
    moteGeo,
    new THREE.PointsMaterial({
      map: glowTex,
      color: 0xffe7bd,
      size: 0.19,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      sizeAttenuation: true,
      alphaTest: 0.02,
      blending: THREE.AdditiveBlending,
    })
  );
  motes.frustumCulled = false;
  scene.add(motes);

  /* ---------------------------------------------------------------- player */

  const player = {
    x: 0.5,
    y: 4,
    z: 0.5,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: 0,
    pitch: -0.08,
    onGround: false,
  };

  let spawn = { x: 0.5, y: 4, z: 0.5 };

  function findSpawn() {
    const bx = 0;
    const bz = 0;
    const top = topAt(bx, bz);
    const y = top === null ? 4 : top + 1;
    spawn = { x: bx + 0.5, y: y + 0.02, z: bz + 0.5 };
    return spawn;
  }

  function respawnPlayer() {
    findSpawn();
    player.x = spawn.x;
    player.y = spawn.y;
    player.z = spawn.z;
    player.vx = 0;
    player.vy = 0;
    player.vz = 0;
    player.yaw = 0;
    player.pitch = -0.08;
    player.onGround = true;
  }

  const keys = new Set();

  function solidBlock(x, y, z) {
    return getBlock(x, y, z) !== 0;
  }

  function moveX(dx) {
    if (!dx) return false;
    player.x += dx;
    const minY = Math.floor(player.y + 0.02 + 1e-4);
    const maxY = Math.floor(player.y + PLAYER_H - 0.02 - 1e-4);
    const z0 = Math.floor(player.z - R + 1e-4);
    const z1 = Math.floor(player.z + R - 1e-4);
    const col = dx > 0 ? Math.floor(player.x + R - 1e-4) : Math.floor(player.x - R + 1e-4);
    let hit = false;
    for (let y = minY; y <= maxY; y++) {
      for (let z = z0; z <= z1; z++) {
        if (solidBlock(col, y, z)) hit = true;
      }
    }
    if (hit) {
      player.x = dx > 0 ? col - R - 1e-3 : col + 1 + R + 1e-3;
      player.vx = 0;
    }
    return hit;
  }

  function moveZ(dz) {
    if (!dz) return false;
    player.z += dz;
    const minY = Math.floor(player.y + 0.02 + 1e-4);
    const maxY = Math.floor(player.y + PLAYER_H - 0.02 - 1e-4);
    const x0 = Math.floor(player.x - R + 1e-4);
    const x1 = Math.floor(player.x + R - 1e-4);
    const row = dz > 0 ? Math.floor(player.z + R - 1e-4) : Math.floor(player.z - R + 1e-4);
    let hit = false;
    for (let y = minY; y <= maxY; y++) {
      for (let x = x0; x <= x1; x++) {
        if (solidBlock(x, y, row)) hit = true;
      }
    }
    if (hit) {
      player.z = dz > 0 ? row - R - 1e-3 : row + 1 + R + 1e-3;
      player.vz = 0;
    }
    return hit;
  }

  function moveY(dy) {
    if (!dy) return false;
    player.y += dy;
    const x0 = Math.floor(player.x - R + 1e-4);
    const x1 = Math.floor(player.x + R - 1e-4);
    const z0 = Math.floor(player.z - R + 1e-4);
    const z1 = Math.floor(player.z + R - 1e-4);
    const row = dy > 0 ? Math.floor(player.y + PLAYER_H - 1e-4) : Math.floor(player.y + 1e-4);
    let hit = false;
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        if (solidBlock(x, row, z)) hit = true;
      }
    }
    if (hit) {
      if (dy > 0) {
        player.y = row - PLAYER_H - 1e-3;
        player.vy = 0;
      } else {
        player.y = row + 1;
        player.vy = 0;
      }
    }
    return hit;
  }

  /* thin probe just under the feet: keeps the player grounded on the exact
     block top instead of flickering between "snapped" and "air" frames */
  function groundProbe() {
    const x0 = Math.floor(player.x - R + 1e-4);
    const x1 = Math.floor(player.x + R - 1e-4);
    const z0 = Math.floor(player.z - R + 1e-4);
    const z1 = Math.floor(player.z + R - 1e-4);
    const row = Math.floor(player.y - 0.08);
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        if (solidBlock(x, row, z)) return row + 1;
      }
    }
    return null;
  }

  /* ------------------------------------------------------------ voxel pick */

  function raycastVoxel(origin, dir, maxDist) {
    let x = Math.floor(origin.x);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z);

    const stepX = dir.x > 0 ? 1 : dir.x < 0 ? -1 : 0;
    const stepY = dir.y > 0 ? 1 : dir.y < 0 ? -1 : 0;
    const stepZ = dir.z > 0 ? 1 : dir.z < 0 ? -1 : 0;

    const invX = dir.x !== 0 ? Math.abs(1 / dir.x) : Infinity;
    const invY = dir.y !== 0 ? Math.abs(1 / dir.y) : Infinity;
    const invZ = dir.z !== 0 ? Math.abs(1 / dir.z) : Infinity;

    let tMaxX = stepX === 0 ? Infinity : (stepX > 0 ? x + 1 - origin.x : origin.x - x) * invX;
    let tMaxY = stepY === 0 ? Infinity : (stepY > 0 ? y + 1 - origin.y : origin.y - y) * invY;
    let tMaxZ = stepZ === 0 ? Infinity : (stepZ > 0 ? z + 1 - origin.z : origin.z - z) * invZ;

    let nx = 0;
    let ny = 0;
    let nz = 0;
    let t = 0;

    for (let guard = 0; guard < 200; guard++) {
      const type = getBlock(x, y, z);
      if (type) return { x: x, y: y, z: z, nx: nx, ny: ny, nz: nz, type: type, dist: t };
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        x += stepX;
        t = tMaxX;
        tMaxX += invX;
        nx = -stepX;
        ny = 0;
        nz = 0;
      } else if (tMaxY < tMaxZ) {
        y += stepY;
        t = tMaxY;
        tMaxY += invY;
        nx = 0;
        ny = -stepY;
        nz = 0;
      } else {
        z += stepZ;
        t = tMaxZ;
        tMaxZ += invZ;
        nx = 0;
        ny = 0;
        nz = -stepZ;
      }
      if (t > maxDist) break;
    }
    return null;
  }

  function lookDir() {
    const cp = Math.cos(player.pitch);
    return new THREE.Vector3(-Math.sin(player.yaw) * cp, Math.sin(player.pitch), -Math.cos(player.yaw) * cp);
  }

  function pickStar(maxDist, camPos, dir) {
    let best = null;
    for (let i = 0; i < flowers.length; i++) {
      const f = flowers[i];
      if (!f.done || !f.isStar) continue;
      const cx = f.bx + 0.5;
      const cy = f.by + 1 + 1.4;
      const cz = f.bz + 0.5;
      const vx = cx - camPos.x;
      const vy = cy - camPos.y;
      const vz = cz - camPos.z;
      const t = vx * dir.x + vy * dir.y + vz * dir.z;
      if (t <= 0 || t > maxDist) continue;
      const px = vx - dir.x * t;
      const py = vy - dir.y * t;
      const pz = vz - dir.z * t;
      const perp = Math.sqrt(px * px + py * py + pz * pz);
      if (perp > 1.05) continue;
      if (!best || t < best.t) best = { flower: f, t: t };
    }
    return best;
  }

  /* ------------------------------------------------------------ block edits */

  const selection = {
    box: new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004)),
      new THREE.LineBasicMaterial({ color: 0xffe9b0, transparent: true, opacity: 0.55 })
    ),
    target: null,
  };
  selection.box.visible = false;
  scene.add(selection.box);

  function currentTargets() {
    const camPos = new THREE.Vector3(player.x, player.y + EYE, player.z);
    const dir = lookDir();
    const hit = raycastVoxel(camPos, dir, REACH);
    const star = pickStar(REACH, camPos, dir);
    return { camPos: camPos, dir: dir, hit: hit, star: star };
  }

  function breakBlockAt(hit) {
    delBlock(hit.x, hit.y, hit.z);
    state.score += 1;
    const f = flowerAt(hit.x, hit.y, hit.z);
    if (f) removeFlower(f, true);
    if (hit.type === BLOCK_GRASS && state.seeds < 99 && Math.random() < 0.6) {
      state.seeds += 1;
      hint('A seed fell loose from the grass.');
      syncHUD('seeds');
    }
    rebuildWorldMesh();
    syncHUD('score');
  }

  function placeBlockAt(hit) {
    const x = hit.x + hit.nx;
    const y = hit.y + hit.ny;
    const z = hit.z + hit.nz;
    if (getBlock(x, y, z)) return;
    if (flowerAt(x, y, z)) return;
    /* never bury the player */
    const bx0 = player.x - R;
    const bx1 = player.x + R;
    const by0 = player.y;
    const by1 = player.y + PLAYER_H;
    const bz0 = player.z - R;
    const bz1 = player.z + R;
    if (x + 1 > bx0 && x < bx1 && y + 1 > by0 && y < by1 && z + 1 > bz0 && z < bz1) return;
    setBlock(x, y, z, state.selected);
    rebuildWorldMesh();
  }

  function plantSeedAt(hit) {
    if (!hit || hit.type !== BLOCK_GRASS) {
      hint('Seeds only take root on grass.');
      return;
    }
    if (flowerAt(hit.x, hit.y, hit.z)) return;
    if (getBlock(hit.x, hit.y + 1, hit.z)) {
      hint('There is no room for a stem here.');
      return;
    }
    if (state.seeds <= 0) {
      hint('No seeds left — break grass blocks to find more.');
      return;
    }
    state.seeds -= 1;
    const rand = hash01(hit.x, hit.y, hit.z);
    const f = {
      bx: hit.x,
      by: hit.y,
      bz: hit.z,
      plantedAt: performance.now(),
      stage: 0,
      done: false,
      isStar: false,
      petal: PETALS[Math.floor(rand * PETALS.length) % PETALS.length] || FALLBACK_PETAL,
      group: null,
      topGroup: null,
      halo: null,
      light: null,
    };
    flowers.push(f);
    buildFlowerVisual(f);
    hint('Seed planted — it grows through four stages.');
    syncHUD('seeds');
  }

  /* ------------------------------------------------------------- game state */

  const state = {
    mode: 'title',
    seed: START_SEED,
    score: 0,
    seeds: START_SEEDS,
    starblooms: 0,
    lives: START_LIVES,
    grown: 0,
    selected: BLOCK_GRASS,
    startedAt: 0,
    elapsed: 0,
    locked: false,
    hint: '',
    hintUntil: 0,
    goalCache: '',
  };

  function hint(msg, ms) {
    state.hint = msg;
    state.hintUntil = performance.now() + (ms || 2600);
  }

  function pulse(node) {
    if (!node) return;
    node.classList.remove('pulse');
    /* force reflow so the animation restarts */
    void node.offsetWidth;
    node.classList.add('pulse');
    clearTimeout(node.__pulseTimer);
    node.__pulseTimer = setTimeout(function () {
      node.classList.remove('pulse');
    }, 460);
  }

  function scoreOf() {
    return state.score;
  }

  function syncHUD(pulseKey) {
    dom.seeds.textContent = String(state.seeds);
    dom.starblooms.textContent = state.starblooms + '/' + GOAL_STARS;
    dom.lives.textContent = state.lives > 0 ? '\u2665'.repeat(state.lives) : '\u2014';
    dom.score.textContent = String(scoreOf());

    if (pulseKey === 'seeds') pulse(dom.seedsStat);
    if (pulseKey === 'starblooms') pulse(dom.starbloomsStat);
    if (pulseKey === 'lives') pulse(dom.livesStat);
    if (pulseKey === 'score') pulse(dom.scoreStat);

    syncGoal();
  }

  function syncGoal() {
    let text;
    if (state.hintUntil > performance.now() && state.hint) {
      text = state.hint;
    } else if (state.mode === 'win') {
      text = 'The island is in bloom.';
    } else if (state.mode === 'lose') {
      text = 'The dusk took the island.';
    } else if (state.starblooms >= GOAL_STARS) {
      text = 'All six Starblooms are yours.';
    } else if (state.seeds <= 0) {
      text = 'No seeds — break grass blocks to find more';
    } else {
      const left = GOAL_STARS - state.starblooms;
      text =
        left +
        ' Starbloom' +
        (left === 1 ? '' : 's') +
        ' to go \u00b7 every 3rd flower blooms gold';
    }
    if (text !== state.goalCache) {
      state.goalCache = text;
      dom.goal.textContent = text;
    }
  }

  /* ---------------------------------------------------------- world / reset */

  function clearFlowers() {
    for (let i = 0; i < flowers.length; i++) removeFlowerVisual(flowers[i]);
    flowers.length = 0;
  }

  function resetWorld(seed) {
    state.seed = seed >>> 0;
    clearFlowers();
    clearFloatingRocks();
    generateIsland(state.seed);
    rebuildWorldMesh();
    buildFloatingRocks(state.seed);
    respawnPlayer();
  }

  function resetGame() {
    state.score = 0;
    state.seeds = START_SEEDS;
    state.starblooms = 0;
    state.lives = START_LIVES;
    state.grown = 0;
    state.selected = BLOCK_GRASS;
    state.elapsed = 0;
    state.startedAt = performance.now();
    state.hint = '';
    state.hintUntil = 0;
    resetWorld(state.seed);
    syncHUD();
  }

  /* -------------------------------------------------------------- overlays */

  function showOverlay(node) {
    node.classList.remove('hidden');
  }

  function hideOverlay(node) {
    node.classList.add('hidden');
  }

  function enterTitle() {
    state.mode = 'title';
    showOverlay(dom.title);
    hideOverlay(dom.win);
    hideOverlay(dom.lose);
    dom.hud.classList.remove('on');
    dom.crosshair.style.display = '';
    if (document.exitPointerLock && document.pointerLockElement) document.exitPointerLock();
    syncGoal();
  }

  function startGame() {
    state.mode = 'play';
    resetGame();
    hideOverlay(dom.title);
    hideOverlay(dom.win);
    hideOverlay(dom.lose);
    dom.hud.classList.add('on');
    dom.crosshair.style.display = '';
    player.pitch = -0.08;
    hint('Break grass for seeds \u00b7 E to plant \u00b7 the 3rd bloom is gold', 4200);
    syncHUD();
    lockPointer();
  }

  function endGame(win) {
    state.elapsed = performance.now() - state.startedAt;
    if (win) {
      state.mode = 'win';
      if (document.exitPointerLock && document.pointerLockElement) document.exitPointerLock();
      dom.winScore.textContent = String(state.score);
      dom.winTime.textContent = formatTime(state.elapsed);
      dom.winBlooms.textContent = String(state.starblooms);
      hideOverlay(dom.title);
      hideOverlay(dom.lose);
      showOverlay(dom.win);
    } else {
      state.mode = 'lose';
      if (document.exitPointerLock && document.pointerLockElement) document.exitPointerLock();
      dom.loseScore.textContent = String(state.score);
      dom.loseBlooms.textContent = state.starblooms + '/' + GOAL_STARS;
      dom.loseTime.textContent = formatTime(state.elapsed);
      hideOverlay(dom.title);
      hideOverlay(dom.win);
      showOverlay(dom.lose);
    }
    dom.hud.classList.remove('on');
    syncHUD();
  }

  function loseLife() {
    state.lives -= 1;
    if (state.lives <= 0) {
      state.lives = 0;
      syncHUD('lives');
      endGame(false);
      return;
    }
    respawnPlayer();
    hint('You fell off the island — ' + state.lives + ' ' + (state.lives === 1 ? 'life' : 'lives') + ' left.', 3200);
    syncHUD('lives');
  }

  /* ---------------------------------------------------------------- pointer */

  function lockPointer() {
    if (shotKind) return;
    const c = dom.canvas;
    if (c.requestPointerLock) {
      try {
        c.requestPointerLock();
      } catch (err) {
        /* ignored: the player can still click the canvas again */
      }
    }
  }

  document.addEventListener('pointerlockchange', function () {
    state.locked = document.pointerLockElement === dom.canvas;
  });

  document.addEventListener('mousemove', function (e) {
    if (!state.locked || state.mode !== 'play') return;
    const sens = 0.0022;
    player.yaw -= e.movementX * sens;
    player.pitch -= e.movementY * sens;
    player.pitch = clamp(player.pitch, -1.45, 1.45);
  });

  dom.canvas.addEventListener('click', function () {
    if (state.mode === 'play' && !state.locked) lockPointer();
  });

  document.addEventListener('contextmenu', function (e) {
    e.preventDefault();
  });

  document.addEventListener('mousedown', function (e) {
    if (state.mode !== 'play' || shotKind) return;
    if (!state.locked) {
      lockPointer();
      return;
    }
    const targets = currentTargets();

    if (e.button === 0) {
      if (targets.star && (!targets.hit || targets.star.t < targets.hit.dist)) {
        collectStar(targets.star.flower);
        return;
      }
      if (targets.hit) breakBlockAt(targets.hit);
    } else if (e.button === 2) {
      if (targets.hit) placeBlockAt(targets.hit);
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.repeat) {
      if (e.code === 'Space') e.preventDefault();
      return;
    }
    keys.add(e.code);
    if (e.code === 'Space') e.preventDefault();
    if (state.mode !== 'play' || shotKind) return;

    if (e.code === 'Digit1') state.selected = BLOCK_GRASS;
    if (e.code === 'Digit2') state.selected = BLOCK_DIRT;
    if (e.code === 'Digit3') state.selected = BLOCK_STONE;

    if (e.code === 'KeyE') {
      const targets = currentTargets();
      if (targets.hit) plantSeedAt(targets.hit);
    }
  });

  document.addEventListener('keyup', function (e) {
    keys.delete(e.code);
  });

  window.addEventListener('blur', function () {
    keys.clear();
  });

  dom.play.addEventListener('click', function () {
    startGame();
  });
  dom.winRestart.addEventListener('click', function () {
    startGame();
  });
  dom.loseRestart.addEventListener('click', function () {
    startGame();
  });

  /* ---------------------------------------------------------------- collect */

  function collectStar(f) {
    state.starblooms += 1;
    state.score += 100;
    removeFlower(f, true);
    if (state.starblooms >= GOAL_STARS) {
      syncHUD('starblooms');
      hint('Six Starblooms — the island blooms.', 5000);
      endGame(true);
      return;
    }
    hint('Starbloom collected — ' + (GOAL_STARS - state.starblooms) + ' to go.');
    syncHUD('starblooms');
  }

  /* ------------------------------------------------------------- flower grow */

  function onFlowerGrown(f) {
    f.done = true;
    state.grown += 1;
    f.isStar = state.grown % 3 === 0;
    state.score += 25;
    buildFlowerVisual(f);
    if (f.isStar) {
      hint('A Starbloom opened — left-click it to collect.', 3600);
    }
    syncHUD(f.isStar ? 'starblooms' : 'score');
  }

  function updateFlowers(now) {
    for (let i = flowers.length - 1; i >= 0; i--) {
      const f = flowers[i];
      if (f.done) continue;
      const el = (now - f.plantedAt) / 1000;
      if (el >= GROW_TIME) {
        f.stage = 4;
        onFlowerGrown(f);
        continue;
      }
      const st = Math.min(4, Math.floor(el / STAGE_TIME));
      if (st !== f.stage) {
        f.stage = st;
        buildFlowerVisual(f);
      }
    }
  }

  /* ------------------------------------------------------------------- loop */

  const clock = { last: performance.now() };
  let orbitAngle = 0.9;
  const camTarget = new THREE.Vector3(0, 0.6, 0);

  function updatePlayer(dt) {
    let fwd = 0;
    let side = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) fwd += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) fwd -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) side += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) side -= 1;

    const sin = Math.sin(player.yaw);
    const cos = Math.cos(player.yaw);
    let tvx = -sin * fwd + cos * side;
    let tvz = -cos * fwd - sin * side;
    const len = Math.sqrt(tvx * tvx + tvz * tvz);
    if (len > 0) {
      tvx = (tvx / len) * WALK;
      tvz = (tvz / len) * WALK;
    }

    player.vx = damp(player.vx, tvx, 16, dt);
    player.vz = damp(player.vz, tvz, 16, dt);

    player.vy -= GRAVITY * dt;
    if (player.vy < -40) player.vy = -40;

    if (player.onGround && keys.has('Space')) {
      player.vy = JUMP;
      player.onGround = false;
    }

    moveX(player.vx * dt);
    moveZ(player.vz * dt);

    player.onGround = false;
    moveY(player.vy * dt);

    const ground = groundProbe();
    if (ground !== null && player.vy <= 0) {
      player.onGround = true;
      if (player.y < ground) player.y = ground;
    }

    if (player.y < FALL_LIMIT) {
      loseLife();
      return;
    }

    player.x = clamp(player.x, GRID_MIN - 6, GRID_MIN + GRID + 6);
    player.z = clamp(player.z, GRID_MIN - 6, GRID_MIN + GRID + 6);
  }

  function updateCamera(dt, now) {
    if (state.mode === 'title') {
      if (!shotKind) orbitAngle += dt * 0.075;
      const rad = 19.5;
      camera.position.set(Math.cos(orbitAngle) * rad, 9.6, Math.sin(orbitAngle) * rad);
      camera.lookAt(camTarget);
      return;
    }
    if (state.mode === 'win' || state.mode === 'lose') {
      const a = shotKind === 'end' ? 2.2 : orbitAngle;
      const rad = 16.5;
      camera.position.set(Math.cos(a) * rad, 8.2, Math.sin(a) * rad);
      camera.lookAt(0, 1.4, 0);
      return;
    }

    const bob = player.onGround
      ? Math.sin(now * 0.0085) * 0.012 * Math.min(1, Math.sqrt(player.vx * player.vx + player.vz * player.vz) / WALK)
      : 0;

    camera.position.set(player.x, player.y + EYE + bob, player.z);
    camera.rotation.order = 'YXZ';
    camera.rotation.set(player.pitch, player.yaw, 0);
  }

  function updateSelection() {
    if (state.mode !== 'play' || shotKind) {
      selection.box.visible = false;
      return;
    }
    const t = currentTargets();
    if (t.hit) {
      selection.box.visible = true;
      selection.box.position.set(t.hit.x + 0.5, t.hit.y + 0.5, t.hit.z + 0.5);
      selection.box.material.color.setHex(t.star ? 0xffd277 : 0xffe9b0);
    } else {
      selection.box.visible = false;
    }
  }

  function updateMotes(dt) {
    const arr = moteGeo.attributes.position.array;
    for (let i = 0; i < MOTE_COUNT; i++) {
      arr[i * 3 + 1] += dt * (0.22 + (i % 5) * 0.03);
      arr[i * 3] += Math.sin(moteSeed[i] + arr[i * 3 + 1] * 0.7) * dt * 0.16;
      if (arr[i * 3 + 1] > 12) {
        arr[i * 3 + 1] = 0.2;
        arr[i * 3] = (hash01(i, 7, 3) - 0.5) * 32;
        arr[i * 3 + 2] = (hash01(i, 11, 5) - 0.5) * 32;
      }
    }
    moteGeo.attributes.position.needsUpdate = true;
  }

  function animate(now) {
    const dt = Math.min(0.05, (now - clock.last) / 1000) || 0.016;
    clock.last = now;

    if (state.mode === 'play') {
      if (!shotKind) updatePlayer(dt);
      updateFlowers(now);
      state.elapsed = now - state.startedAt;
    }

    /* cosmic ambience */
    sky.position.set(camera.position.x, 0, camera.position.z);
    updateMotes(dt);

    for (let i = 0; i < floaters.length; i++) {
      const fl = floaters[i];
      fl.group.position.y = fl.baseY + Math.sin(now * 0.0006 + fl.phase) * fl.bob;
    }

    for (let i = 0; i < flowers.length; i++) {
      const f = flowers[i];
      if (!f.topGroup) continue;
      if (f.isStar) {
        f.topGroup.rotation.y += dt * 0.9;
        if (f.halo) {
          const pulse = Math.sin(now * 0.0035 + f.bx);
          const s = 2.55 + pulse * 0.16;
          f.halo.scale.set(s, s, 1);
          if (f.light) f.light.intensity = 1.65 + pulse * 0.3;
        }
      }
    }

    updateCamera(dt, now);
    updateSelection();

    if (state.mode === 'play' && !shotKind) {
      const hintOn = state.hintUntil > now && state.hint;
      if (hintOn || state.goalCache === '') syncGoal();
    }
    if (state.hintUntil && state.hintUntil < now && state.hint) {
      state.hint = '';
      state.hintUntil = 0;
      syncGoal();
    }

    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  }

  window.addEventListener('resize', function () {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  });

  /* --------------------------------------------------------------- staging */

  function grassSpots() {
    const spots = [];
    world.forEach(function (type, key) {
      if (type !== BLOCK_GRASS) return;
      const p = key.split(',');
      const x = +p[0];
      const y = +p[1];
      const z = +p[2];
      if (getBlock(x, y + 1, z)) return;
      spots.push({ x: x, y: y, z: z });
    });
    spots.sort(function (a, b) {
      return b.z - a.z || a.x - b.x || b.y - a.y;
    });
    return spots;
  }

  function pickSpots(spots, count, minDist, filter) {
    const out = [];
    for (let i = 0; i < spots.length && out.length < count; i++) {
      const s = spots[i];
      if (filter && !filter(s)) continue;
      let ok = true;
      for (let k = 0; k < out.length; k++) {
        const o = out[k];
        if (Math.abs(o.x - s.x) + Math.abs(o.z - s.z) < minDist) {
          ok = false;
          break;
        }
      }
      if (ok) out.push(s);
    }
    return out;
  }

  function makeStagedFlower(spot, stage, isStar, ageSec) {
    const rand = hash01(spot.x, spot.y, spot.z);
    const f = {
      bx: spot.x,
      by: spot.y,
      bz: spot.z,
      plantedAt: performance.now() - (ageSec || 0) * 1000,
      stage: stage,
      done: stage >= 4,
      isStar: !!isStar,
      petal: PETALS[Math.floor(rand * PETALS.length) % PETALS.length],
      group: null,
      topGroup: null,
      halo: null,
      light: null,
    };
    flowers.push(f);
    buildFlowerVisual(f);
    return f;
  }

  function shuffle(list, seed) {
    const rand = mulberry32(seed * 7 + 11);
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = list[i];
      list[i] = list[j];
      list[j] = t;
    }
    return list;
  }

  function stageShot(kind) {
    const spots = shuffle(grassSpots(), START_SEED);

    if (kind === 'play') {
      const front = pickSpots(spots, 8, 2.6, function (s) {
        if (s.z > 1 || s.z < -7 || s.x < -4.5 || s.x > 4.5) return false;
        return Math.abs(s.x - 0.5) + Math.abs(s.z - 6) > 5.5;
      });
      const chosen = front.length >= 5 ? front : spots.slice(0, 6);
      /* real seeds, planted now: the normal growth loop turns them into
         flowers (and every 3rd into a Starbloom) over the next 20 seconds */
      for (let i = 0; i < chosen.length && i < 8; i++) {
        makeStagedFlower(chosen[i], 0, false, 0);
      }
      state.score = 0;
      state.seeds = 3;
      state.starblooms = 0;
      state.lives = 3;
      state.grown = 0;
      state.mode = 'play';
      state.startedAt = performance.now() - 74000;
      respawnPlayer();
      /* stand back from the newly planted bed so the grown flowers read as
         flowers rather than as slabs at the camera */
      let sx = 0;
      let sz = 6;
      let sy = null;
      for (let z = 6; z >= 3 && sy === null; z--) {
        for (let x = 0; x <= 2 && sy === null; x++) {
          if (topAt(x, z) === 0 && !getBlock(x, 1, z)) {
            sx = x;
            sz = z;
            sy = 1;
          }
        }
      }
      player.x = sx + 0.5;
      player.z = sz + 0.5;
      player.y = sy === null ? spawn.y : sy;
      player.yaw = 0.02;
      player.pitch = -0.05;
      hideOverlay(dom.title);
      hideOverlay(dom.win);
      hideOverlay(dom.lose);
      dom.hud.classList.add('on');
      hint('Break grass for seeds \u00b7 E to plant \u00b7 the 3rd bloom is gold', 12000);
      syncHUD();
      return;
    }

    if (kind === 'end') {
      const chosen = pickSpots(spots, 13, 2, function (s) {
        return Math.abs(s.x) < 9 && Math.abs(s.z) < 9;
      });
      for (let i = 0; i < chosen.length; i++) {
        const star = i % 3 === 2;
        makeStagedFlower(chosen[i], 4, star, 24);
      }
      state.score = 1284;
      state.seeds = 3;
      state.starblooms = GOAL_STARS;
      state.lives = 2;
      state.grown = 12;
      state.mode = 'win';
      hideOverlay(dom.title);
      hideOverlay(dom.lose);
      dom.winScore.textContent = String(state.score);
      dom.winTime.textContent = '2:14';
      dom.winBlooms.textContent = String(state.starblooms);
      showOverlay(dom.win);
      dom.hud.classList.remove('on');
      syncHUD();
      return;
    }

    /* default: title */
    state.mode = 'title';
    showOverlay(dom.title);
    hideOverlay(dom.win);
    hideOverlay(dom.lose);
    dom.hud.classList.remove('on');
    syncHUD();
  }

  /* ------------------------------------------------------------------ boot */

  resetWorld(START_SEED);
  state.seeds = START_SEEDS;
  state.lives = START_LIVES;
  syncHUD();

  if (shotKind) {
    stageShot(shotKind);
  } else {
    enterTitle();
  }

  clock.last = performance.now();
  requestAnimationFrame(animate);

  /* signal the screenshot harness that the first frames are painted */
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      window.__shotReady = true;
    });
  });
})();
