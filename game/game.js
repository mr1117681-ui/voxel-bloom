'use strict';

// Voxel Bloom — a small voxel sandbox on a floating island at dusk. Part 1: the world,
// the terrain mesh, the first-person player and block break/place. Plants and Starblooms
// grow on top of this in part 2 of the same file.

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

var CONFIG = {
  world: { w: 24, d: 24, h: 30 },
  gravity: 26,
  jumpSpeed: 8.6,
  walkSpeed: 4.6,
  runSpeed: 7.2,
  eyeHeight: 1.58,
  playerRadius: 0.3,
  playerHeight: 1.75,
  reach: 6.5,
  bloomGoal: 6,
  maxLives: 3,
  startSeeds: 8,
  stageSeconds: [7, 13, 20],
  starEvery: 3,
  fallLimit: -16
};

var BLOCK = {
  AIR: 0,
  GRASS: 1,
  DIRT: 2,
  STONE: 3,
  SEED: 4,
  SPROUT: 5,
  STEM: 6,
  FLOWER: 7,
  STARBLOOM: 8
};

var BLOCK_INFO = {
  1: { name: 'grass', solid: true, opaque: true, tiles: { top: 0, side: 1, bottom: 2 } },
  2: { name: 'dirt', solid: true, opaque: true, tiles: { top: 2, side: 2, bottom: 2 } },
  3: { name: 'stone', solid: true, opaque: true, tiles: { top: 3, side: 3, bottom: 3 } },
  4: { name: 'seed', solid: false, opaque: false, plant: true, tile: 4, height: 0.35 },
  5: { name: 'sprout', solid: false, opaque: false, plant: true, tile: 5, height: 0.62 },
  6: { name: 'stem', solid: false, opaque: false, plant: true, tile: 6, height: 0.95 },
  7: { name: 'flower', solid: false, opaque: false, head: true, tiles: { top: 7, side: 8, bottom: 8 } },
  8: { name: 'starbloom', solid: false, opaque: false, head: true, star: true, tiles: { top: 9, side: 9, bottom: 9 } }
};

// ---------------------------------------------------------------------------
// Small maths helpers: a seeded RNG and value noise for the island
// ---------------------------------------------------------------------------

function mulberry32(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashInt(x, y, seed) {
  var h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 362437);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smooth(t) {
  return t * t * (3 - 2 * t);
}

function valueNoise(seed) {
  return function (x, y) {
    var xi = Math.floor(x), yi = Math.floor(y);
    var tx = smooth(x - xi), ty = smooth(y - yi);
    var a = hashInt(xi, yi, seed);
    var b = hashInt(xi + 1, yi, seed);
    var c = hashInt(xi, yi + 1, seed);
    var d = hashInt(xi + 1, yi + 1, seed);
    return (a + (b - a) * tx) + ((c + (d - c) * tx) - (a + (b - a) * tx)) * ty;
  };
}

function fbm(noise, x, y) {
  return noise(x, y) * 0.6 + noise(x * 2.1 + 5.3, y * 2.1 + 1.7) * 0.28 + noise(x * 4.3 + 9.1, y * 4.3 + 3.3) * 0.12;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------
// The voxel world: a block grid plus the little bit of bookkeeping the rest of
// the game needs (surface heights, plants standing on the ground, a dirty flag
// the mesh builder watches).
// ---------------------------------------------------------------------------

class World {
  constructor(size) {
    this.w = size.w;
    this.d = size.d;
    this.h = size.h;
    this.cells = new Uint8Array(this.w * this.d * this.h);
    this.plants = [];
    this.plantsByCell = new Map();
    this.grownFlowers = 0;
    this.nextPlantId = 0;
    this.dirty = true;
    this.seed = 1;
    this.surface = new Int16Array(this.w * this.d);
    this.centre = { x: Math.floor(this.w / 2), z: Math.floor(this.d / 2) };
  }

  index(x, y, z) {
    return (y * this.d + z) * this.w + x;
  }

  inside(x, y, z) {
    return x >= 0 && y >= 0 && z >= 0 && x < this.w && y < this.h && z < this.d;
  }

  get(x, y, z) {
    if (!this.inside(x, y, z)) return BLOCK.AIR;
    return this.cells[this.index(x, y, z)];
  }

  set(x, y, z, id) {
    if (!this.inside(x, y, z)) return;
    this.cells[this.index(x, y, z)] = id;
    this.dirty = true;
  }

  isSolid(x, y, z) {
    var info = BLOCK_INFO[this.get(x, y, z)];
    return !!(info && info.solid);
  }

  isOpaque(x, y, z) {
    var info = BLOCK_INFO[this.get(x, y, z)];
    return !!(info && info.opaque);
  }

  isEmpty(x, y, z) {
    return this.get(x, y, z) === BLOCK.AIR;
  }

  columnTop(x, z) {
    for (var y = this.h - 1; y >= 0; y--) {
      if (this.isSolid(x, y, z)) return y;
    }
    return -1;
  }

  // The island: a wobbling circle of grass, dirt and stone with a tapered
  // underside, so the whole thing reads as a chunk of land floating in the dusk.
  generate(seed) {
    this.seed = seed >>> 0;
    this.cells.fill(BLOCK.AIR);
    this.plants = [];
    this.plantsByCell.clear();
    this.grownFlowers = 0;
    this.nextPlantId = 0;
    this.surface.fill(-1);

    var rand = mulberry32(this.seed);
    var noise = valueNoise(this.seed);
    var cx = this.centre.x + 0.5;
    var cz = this.centre.z + 0.5;
    var radius = Math.min(this.w, this.d) * 0.44;

    for (var x = 0; x < this.w; x++) {
      for (var z = 0; z < this.d; z++) {
        var dx = x + 0.5 - cx;
        var dz = z + 0.5 - cz;
        var dist = Math.sqrt(dx * dx + dz * dz);
        var wobble = 0.8 + 0.42 * fbm(noise, x * 0.26 + 3.1, z * 0.26 + 7.7);
        var edge = radius * wobble;
        if (dist > edge) continue;

        var inland = 1 - dist / edge;
        var hill = fbm(noise, x * 0.19 + 21.5, z * 0.19 + 12.25);
        var top = Math.round(11 + inland * 3.5 + hill * 5 - 1.5);
        top = clamp(top, 6, this.h - 6);
        var bottom = Math.max(0, Math.round(top - (2 + Math.pow(inland, 1.35) * 10)));
        var soilDepth = 2 + Math.round(hashInt(x, z, this.seed) * 2);

        for (var y = bottom; y <= top; y++) {
          var id;
          if (y === top) id = BLOCK.GRASS;
          else if (y > top - soilDepth) id = BLOCK.DIRT;
          else id = BLOCK.STONE;
          this.cells[this.index(x, y, z)] = id;
        }
        this.surface[x + z * this.w] = top;
      }
    }

    // A few stone boulders poking through the turf give the surface something
    // to read against at a distance.
    var boulders = 3 + Math.floor(rand() * 3);
    for (var b = 0; b < boulders; b++) {
      var bx = 3 + Math.floor(rand() * (this.w - 6));
      var bz = 3 + Math.floor(rand() * (this.d - 6));
      var base = this.surface[bx + bz * this.w];
      if (base < 0) continue;
      this.cells[this.index(bx, base, bz)] = BLOCK.STONE;
      this.cells[this.index(bx, base + 1, bz)] = BLOCK.STONE;
      if (rand() > 0.5) this.cells[this.index(bx + 1, base, bz)] = BLOCK.STONE;
    }

    this.dirty = true;
  }

  spawnPoint() {
    var x = this.centre.x;
    var z = this.centre.z;
    // Walk outwards from the centre until we stand on something solid.
    for (var r = 0; r < Math.max(this.w, this.d); r++) {
      for (var ox = -r; ox <= r; ox++) {
        for (var oz = -r; oz <= r; oz++) {
          var px = x + ox;
          var pz = z + oz;
          var top = this.columnTop(px, pz);
          if (top > 0 && this.get(px, top + 1, pz) === BLOCK.AIR) {
            return { x: px + 0.5, y: top + 1.02, z: pz + 0.5 };
          }
        }
      }
    }
    return { x: x + 0.5, y: 16, z: z + 0.5 };
  }

  // ---- plants -------------------------------------------------------------
  // A plant is a small state machine standing on a grass block. It writes its
  // own blocks into the world as it grows, so the flower you harvest is made of
  // the same voxels as the hill it grows on.

  plantSeed(x, y, z) {
    var plant = {
      id: ++this.nextPlantId,
      x: x,
      y: y,
      z: z,
      stage: 0,
      timer: 0,
      star: false,
      grown: false,
      headY: y + 2,
      cells: []
    };
    this.plants.push(plant);
    this.set(x, y, z, BLOCK.SEED);
    this.registerCell(plant, x, y, z);
    return plant;
  }

  registerCell(plant, x, y, z) {
    this.plantsByCell.set(this.index(x, y, z), plant);
    for (var i = 0; i < plant.cells.length; i++) {
      if (plant.cells[i][0] === x && plant.cells[i][1] === y && plant.cells[i][2] === z) return;
    }
    plant.cells.push([x, y, z]);
  }

  plantAt(x, y, z) {
    if (!this.inside(x, y, z)) return null;
    return this.plantsByCell.get(this.index(x, y, z)) || null;
  }

  advancePlants(dt, onGrown) {
    for (var i = 0; i < this.plants.length; i++) {
      var plant = this.plants[i];
      if (plant.stage >= 3) continue;
      plant.timer += dt;
      if (plant.timer >= CONFIG.stageSeconds[plant.stage]) this.growPlant(plant, onGrown);
    }
  }

  growPlant(plant, onGrown) {
    if (plant.stage >= 3) return;
    plant.stage += 1;

    if (plant.stage === 1) {
      this.set(plant.x, plant.y, plant.z, BLOCK.SPROUT);
      return;
    }

    if (plant.stage === 2) {
      this.set(plant.x, plant.y, plant.z, BLOCK.STEM);
      if (this.get(plant.x, plant.y + 1, plant.z) === BLOCK.AIR) {
        this.set(plant.x, plant.y + 1, plant.z, BLOCK.STEM);
        this.registerCell(plant, plant.x, plant.y + 1, plant.z);
      }
      return;
    }

    var headY = plant.y + 2;
    if (this.get(plant.x, headY, plant.z) !== BLOCK.AIR) {
      plant.stage = 2;
      return;
    }
    this.grownFlowers += 1;
    plant.star = this.grownFlowers % CONFIG.starEvery === 0;
    plant.headY = headY;
    plant.grown = true;
    this.set(plant.x, headY, plant.z, plant.star ? BLOCK.STARBLOOM : BLOCK.FLOWER);
    this.registerCell(plant, plant.x, headY, plant.z);
    if (onGrown) onGrown(plant);
  }

  removePlant(plant) {
    for (var i = 0; i < plant.cells.length; i++) {
      var cell = plant.cells[i];
      if (this.get(cell[0], cell[1], cell[2]) !== BLOCK.AIR) {
        this.set(cell[0], cell[1], cell[2], BLOCK.AIR);
      }
      this.plantsByCell.delete(this.index(cell[0], cell[1], cell[2]));
    }
    var at = this.plants.indexOf(plant);
    if (at !== -1) this.plants.splice(at, 1);
  }
}

// ---------------------------------------------------------------------------
// The block atlas is painted in code on a canvas: no image files, no network.
// 16px tiles, 4 x 4 of them, read with nearest filtering so it stays crisp.
// ---------------------------------------------------------------------------

var TILE = 16;
var ATLAS_COLS = 4;
var ATLAS_ROWS = 4;

function paintAtlas() {
  var canvas = document.createElement('canvas');
  canvas.width = ATLAS_COLS * TILE;
  canvas.height = ATLAS_ROWS * TILE;
  var g = canvas.getContext('2d');
  g.imageSmoothingEnabled = false;

  function tileOrigin(index) {
    return { x: (index % ATLAS_COLS) * TILE, y: Math.floor(index / ATLAS_COLS) * TILE };
  }

  function fillTile(index, color) {
    var o = tileOrigin(index);
    g.fillStyle = color;
    g.fillRect(o.x, o.y, TILE, TILE);
  }

  function speckle(index, color, count, rand) {
    var o = tileOrigin(index);
    g.fillStyle = color;
    for (var i = 0; i < count; i++) {
      g.fillRect(o.x + Math.floor(rand() * TILE), o.y + Math.floor(rand() * TILE), 1, 1);
    }
  }

  var rand = mulberry32(1337);

  fillTile(0, '#4f8544');
  speckle(0, '#3f6f39', 60, rand);
  speckle(0, '#68a357', 40, rand);
  speckle(0, '#82c06a', 18, rand);

  fillTile(2, '#5d3f2a');
  speckle(2, '#4c3322', 70, rand);
  speckle(2, '#704b32', 40, rand);

  // grass side: dirt, with a ragged green fringe along the top
  fillTile(1, '#5d3f2a');
  speckle(1, '#4c3322', 60, rand);
  speckle(1, '#704b32', 30, rand);
  g.fillStyle = '#4f8544';
  g.fillRect(tileOrigin(1).x, tileOrigin(1).y, TILE, 3);
  for (var i = 0; i < TILE; i += 1) {
    var drop = Math.floor(rand() * 3);
    g.fillRect(tileOrigin(1).x + i, tileOrigin(1).y + 3, 1, drop);
  }

  fillTile(3, '#7c7c8a');
  speckle(3, '#6a6a78', 70, rand);
  speckle(3, '#90909e', 40, rand);
  g.fillStyle = '#5c5c69';
  g.fillRect(tileOrigin(3).x + 3, tileOrigin(3).y + 6, 6, 1);
  g.fillRect(tileOrigin(3).x + 8, tileOrigin(3).y + 7, 1, 4);

  // plants: transparent tiles with a hand-placed pixel sprout
  function clearTile(index) {
    var o = tileOrigin(index);
    g.clearRect(o.x, o.y, TILE, TILE);
  }

  function px(index, x, y, color, w, h) {
    var o = tileOrigin(index);
    g.fillStyle = color;
    g.fillRect(o.x + x, o.y + y, w || 1, h || 1);
  }

  clearTile(4);
  px(4, 7, 9, '#4e8c3e', 3, 6);
  px(4, 5, 9, '#7fc45e', 2, 2);
  px(4, 9, 11, '#7fc45e', 2, 2);
  px(4, 7, 8, '#cfe98a', 2, 1);

  clearTile(5);
  px(5, 6, 5, '#5aa346', 4, 10);
  px(5, 3, 8, '#7fc45e', 4, 3);
  px(5, 9, 6, '#7fc45e', 4, 3);
  px(5, 6, 3, '#cfe98a', 4, 2);

  clearTile(6);
  px(6, 6, 1, '#4e8c3e', 4, 14);
  px(6, 3, 5, '#68b04e', 4, 3);
  px(6, 9, 8, '#68b04e', 4, 3);
  px(6, 5, 2, '#9edb74', 2, 3);

  // a flower head is a solid block: petals all over the top, a calyx on the side
  fillTile(7, '#e98fb4');
  speckle(7, '#d97aa2', 46, rand);
  speckle(7, '#ffc7dd', 30, rand);
  px(7, 5, 2, '#ffd6e6', 6, 3);
  px(7, 5, 11, '#ffd6e6', 6, 3);
  px(7, 2, 5, '#ffd6e6', 3, 6);
  px(7, 11, 5, '#ffd6e6', 3, 6);
  px(7, 3, 3, '#ffe4ef', 2, 2);
  px(7, 12, 12, '#ffe4ef', 2, 2);
  px(7, 6, 6, '#ffd76b', 4, 4);
  px(7, 7, 7, '#fff3c4', 2, 2);

  fillTile(8, '#e98fb4');
  speckle(8, '#d97aa2', 54, rand);
  speckle(8, '#ffc7dd', 30, rand);
  px(8, 0, 11, '#4e8c3e', 16, 5);
  px(8, 0, 10, '#6bb054', 16, 2);
  px(8, 2, 9, '#6bb054', 2, 2);
  px(8, 12, 9, '#6bb054', 2, 2);
  px(8, 6, 4, '#ffd76b', 4, 4);
  px(8, 7, 5, '#fff3c4', 2, 2);

  // the gold of a Starbloom head: bright enough to read as a light source
  fillTile(9, '#ffcf6b');
  speckle(9, '#ffe9a8', 50, rand);
  speckle(9, '#ff9a4d', 34, rand);
  px(9, 6, 6, '#fff6d8', 4, 4);
  px(9, 7, 4, '#fff0bd', 2, 8);
  px(9, 4, 7, '#fff0bd', 8, 2);

  var texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.encoding = THREE.sRGBEncoding;
  return { texture: texture, canvas: canvas };
}

function makeGlowTexture() {
  var size = 64;
  var canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  var g = canvas.getContext('2d');
  var gradient = g.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255, 246, 214, 1)');
  gradient.addColorStop(0.28, 'rgba(255, 214, 120, 0.85)');
  gradient.addColorStop(0.6, 'rgba(255, 158, 90, 0.28)');
  gradient.addColorStop(1, 'rgba(255, 120, 80, 0)');
  g.fillStyle = gradient;
  g.fillRect(0, 0, size, size);
  var texture = new THREE.CanvasTexture(canvas);
  texture.encoding = THREE.sRGBEncoding;
  return texture;
}

// ---------------------------------------------------------------------------
// Terrain mesh: one opaque pass for the cubes and one alpha-tested pass for the
// crossed plant quads. Rebuilt whenever a block changes; the island is small
// enough that a full rebuild costs a frame's spare change.
// ---------------------------------------------------------------------------

var FACE_LIST = [
  { dir: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], shade: 'side' },
  { dir: [-1, 0, 0], corners: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]], shade: 'side' },
  { dir: [0, 1, 0], corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]], shade: 'top' },
  { dir: [0, -1, 0], corners: [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]], shade: 'bottom' },
  { dir: [0, 0, 1], corners: [[1, 0, 1], [1, 1, 1], [0, 1, 1], [0, 0, 1]], shade: 'side' },
  { dir: [0, 0, -1], corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]], shade: 'side' }
];

class WorldMesh {
  constructor(atlas) {
    this.atlas = atlas;
    this.group = new THREE.Group();
    this.solidMaterial = new THREE.MeshLambertMaterial({ map: atlas.texture });
    this.plantMaterial = new THREE.MeshLambertMaterial({
      map: atlas.texture,
      alphaTest: 0.5,
      side: THREE.DoubleSide
    });
    this.meshes = [];
  }

  tileUv(tileIndex) {
    var col = tileIndex % ATLAS_COLS;
    var row = Math.floor(tileIndex / ATLAS_COLS);
    var inset = 0.35;
    var u0 = (col * TILE + inset) / (ATLAS_COLS * TILE);
    var u1 = ((col + 1) * TILE - inset) / (ATLAS_COLS * TILE);
    var v0 = 1 - (((row + 1) * TILE - inset) / (ATLAS_ROWS * TILE));
    var v1 = 1 - ((row * TILE + inset) / (ATLAS_ROWS * TILE));
    return [u0, v0, u1, v1];
  }

  rebuild(world) {
    for (var i = 0; i < this.meshes.length; i++) {
      this.group.remove(this.meshes[i]);
      this.meshes[i].geometry.dispose();
    }
    this.meshes = [];

    var solid = { pos: [], uv: [], nrm: [] };
    var plants = { pos: [], uv: [], nrm: [] };

    for (var x = 0; x < world.w; x++) {
      for (var z = 0; z < world.d; z++) {
        for (var y = 0; y < world.h; y++) {
          var id = world.get(x, y, z);
          if (id === BLOCK.AIR) continue;
          var info = BLOCK_INFO[id];
          if (!info) continue;

          if (info.plant) {
            this.addPlantQuads(plants, x, y, z, info);
          } else if (info.head) {
            this.addCube(solid, world, x, y, z, info.tiles, id);
          } else {
            this.addCube(solid, world, x, y, z, info.tiles, id);
          }
        }
      }
    }

    this.meshes.push(this.makeMesh(solid, this.solidMaterial));
    this.meshes.push(this.makeMesh(plants, this.plantMaterial));
    for (var m = 0; m < this.meshes.length; m++) this.group.add(this.meshes[m]);
    return this.group;
  }

  makeMesh(buffers, material) {
    var geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(buffers.pos, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(buffers.uv, 2));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(buffers.nrm, 3));
    var mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return mesh;
  }

  addCube(buf, world, x, y, z, tiles, id) {
    var faceShade = { top: 1.0, side: 0.82, bottom: 0.6 };
    for (var f = 0; f < FACE_LIST.length; f++) {
      var face = FACE_LIST[f];
      var nx = x + face.dir[0];
      var ny = y + face.dir[1];
      var nz = z + face.dir[2];
      if (world.isOpaque(nx, ny, nz)) continue;

      var tileIndex = tiles[face.shade] !== undefined ? tiles[face.shade] : tiles.side;
      var uv = this.tileUv(tileIndex);
      var shade = faceShade[face.shade];
      var corners = face.corners;
      var uvCorners = [[uv[0], uv[3]], [uv[0], uv[1]], [uv[2], uv[1]], [uv[2], uv[3]]];
      var verts = [];
      for (var c = 0; c < 4; c++) {
        verts.push([
          x + corners[c][0],
          y + corners[c][1],
          z + corners[c][2]
        ]);
      }
      var order = [0, 1, 2, 0, 2, 3];
      for (var k = 0; k < order.length; k++) {
        var vi = order[k];
        buf.pos.push(verts[vi][0], verts[vi][1], verts[vi][2]);
        buf.uv.push(uvCorners[vi][0], uvCorners[vi][1]);
        buf.nrm.push(face.dir[0], face.dir[1], face.dir[2]);
      }
      // Bake a soft top-light into the vertex colours via a per-face material
      // tint is not available, so the shading stays in the normals for now.
    }
  }

  addPlantQuads(buf, x, y, z, info) {
    var uv = this.tileUv(info.tile);
    var height = info.height || 0.8;
    var inset = 0.14;
    var x0 = x + inset, x1 = x + 1 - inset;
    var z0 = z + inset, z1 = z + 1 - inset;
    var y0 = y, y1 = y + height;
    var cx = x + 0.5, cz = z + 0.5;

    var quads = [
      [[x0, y0, z0], [x0, y1, z0], [x1, y1, z1], [x1, y0, z1], [0, 1, 0]],
      [[x1, y0, z0], [x1, y1, z0], [x0, y1, z1], [x0, y0, z1], [0, 1, 0]]
    ];
    for (var q = 0; q < quads.length; q++) {
      var quad = quads[q];
      var uvCorners = [[uv[0], uv[3]], [uv[0], uv[1]], [uv[2], uv[1]], [uv[2], uv[3]]];
      var order = [0, 1, 2, 0, 2, 3];
      for (var k = 0; k < order.length; k++) {
        var v = quad[order[k]];
        buf.pos.push(v[0], v[1], v[2]);
        buf.uv.push(uvCorners[order[k]][0], uvCorners[order[k]][1]);
        buf.nrm.push(0, 1, 0);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Voxel ray picking: walk the grid with a DDA so the crosshair can name the
// block under it and the face to place against.
// ---------------------------------------------------------------------------

function raycastVoxel(world, origin, direction, maxDistance) {
  var x = Math.floor(origin.x);
  var y = Math.floor(origin.y);
  var z = Math.floor(origin.z);

  var stepX = direction.x > 0 ? 1 : -1;
  var stepY = direction.y > 0 ? 1 : -1;
  var stepZ = direction.z > 0 ? 1 : -1;

  var tDeltaX = direction.x !== 0 ? Math.abs(1 / direction.x) : Infinity;
  var tDeltaY = direction.y !== 0 ? Math.abs(1 / direction.y) : Infinity;
  var tDeltaZ = direction.z !== 0 ? Math.abs(1 / direction.z) : Infinity;

  var tMaxX = direction.x !== 0 ? ((direction.x > 0 ? x + 1 - origin.x : origin.x - x) * tDeltaX) : Infinity;
  var tMaxY = direction.y !== 0 ? ((direction.y > 0 ? y + 1 - origin.y : origin.y - y) * tDeltaY) : Infinity;
  var tMaxZ = direction.z !== 0 ? ((direction.z > 0 ? z + 1 - origin.z : origin.z - z) * tDeltaZ) : Infinity;

  var normal = { x: 0, y: 0, z: 0 };
  var distance = 0;

  for (var i = 0; i < 128; i++) {
    if (world.inside(x, y, z) && world.get(x, y, z) !== BLOCK.AIR) {
      return { x: x, y: y, z: z, nx: normal.x, ny: normal.y, nz: normal.z, distance: distance };
    }
    if (tMaxX < tMaxY && tMaxX < tMaxZ) {
      x += stepX;
      distance = tMaxX;
      tMaxX += tDeltaX;
      normal = { x: -stepX, y: 0, z: 0 };
    } else if (tMaxY < tMaxZ) {
      y += stepY;
      distance = tMaxY;
      tMaxY += tDeltaY;
      normal = { x: 0, y: -stepY, z: 0 };
    } else {
      z += stepZ;
      distance = tMaxZ;
      tMaxZ += tDeltaZ;
      normal = { x: 0, y: 0, z: -stepZ };
    }
    if (distance > maxDistance) return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The player: an AABB that walks, jumps and falls, with per-axis resolution so
// sliding along a stone wall feels ordinary rather than sticky.
// ---------------------------------------------------------------------------

class Player {
  constructor(world) {
    this.world = world;
    this.pos = new THREE.Vector3(12, 20, 12);
    this.vel = new THREE.Vector3(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0;
    this.onGround = false;
    this.walkPhase = 0;
  }

  respawn() {
    var spawn = this.world.spawnPoint();
    this.pos.set(spawn.x, spawn.y, spawn.z);
    this.vel.set(0, 0, 0);
    this.onGround = false;
  }

  overlapsWorld(world) {
    var minX = Math.floor(this.pos.x - CONFIG.playerRadius);
    var maxX = Math.floor(this.pos.x + CONFIG.playerRadius);
    var minY = Math.floor(this.pos.y);
    var maxY = Math.floor(this.pos.y + CONFIG.playerHeight);
    var minZ = Math.floor(this.pos.z - CONFIG.playerRadius);
    var maxZ = Math.floor(this.pos.z + CONFIG.playerRadius);
    for (var x = minX; x <= maxX; x++) {
      for (var y = minY; y <= maxY; y++) {
        for (var z = minZ; z <= maxZ; z++) {
          if (world.isSolid(x, y, z)) return true;
        }
      }
    }
    return false;
  }

  moveAxis(axis, amount) {
    if (amount === 0) return false;
    this.pos[axis] += amount;
    if (this.overlapsWorld(this.world)) {
      this.pos[axis] -= amount;
      return true;
    }
    return false;
  }

  update(dt, input) {
    var speed = input.run ? CONFIG.runSpeed : CONFIG.walkSpeed;
    var forward = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
    var strafe = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    var len = Math.hypot(forward, strafe) || 1;
    forward /= len;
    strafe /= len;

    var sin = Math.sin(this.yaw);
    var cos = Math.cos(this.yaw);
    // yaw 0 looks down -z; the camera's forward is (-sin, 0, -cos)
    var wishX = (-sin * forward + cos * strafe) * speed;
    var wishZ = (-cos * forward - sin * strafe) * speed;

    this.vel.y -= CONFIG.gravity * dt;
    if (input.jump && this.onGround) {
      this.vel.y = CONFIG.jumpSpeed;
      this.onGround = false;
    }

    var blockedX = this.moveAxis('x', wishX * dt);
    var blockedZ = this.moveAxis('z', wishZ * dt);
    if (blockedX) this.vel.x = 0;
    if (blockedZ) this.vel.z = 0;

    var blockedY = this.moveAxis('y', this.vel.y * dt);
    if (blockedY) {
      if (this.vel.y < 0) this.onGround = true;
      this.vel.y = 0;
    } else {
      this.onGround = false;
    }

    var moving = Math.abs(wishX) + Math.abs(wishZ) > 0.1;
    this.walkPhase += dt * (moving ? (input.run ? 12 : 8) : 0);
  }

  eyePosition() {
    return new THREE.Vector3(
      this.pos.x,
      this.pos.y + CONFIG.eyeHeight + Math.sin(this.walkPhase) * 0.035,
      this.pos.z
    );
  }

  lookDirection() {
    var cp = Math.cos(this.pitch);
    return new THREE.Vector3(
      -Math.sin(this.yaw) * cp,
      Math.sin(this.pitch),
      -Math.cos(this.yaw) * cp
    );
  }
}

// ---------------------------------------------------------------------------
// The game: renderer, dusk sky, lights, input, and the block actions. Part 2
// adds the plants that grow, the Starblooms and the HUD.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Sparkle bursts: a single recycled Points cloud, used for every effect.
// ---------------------------------------------------------------------------

class SparkField {
  constructor(glowTexture, max) {
    this.max = max || 480;
    this.positions = new Float32Array(this.max * 3);
    this.colors = new Float32Array(this.max * 3);
    this.velocities = new Float32Array(this.max * 3);
    this.life = new Float32Array(this.max);
    for (var i = 0; i < this.max; i++) this.positions[i * 3 + 1] = -999;

    var geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    var material = new THREE.PointsMaterial({
      size: 0.2,
      map: glowTexture,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true
    });
    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
    this.cursor = 0;
    this.tint = new THREE.Color();
  }

  burst(position, count, color, speed) {
    this.tint.set(color);
    for (var i = 0; i < count; i++) {
      var slot = this.cursor++ % this.max;
      var p = slot * 3;
      this.positions[p] = position.x + (Math.random() - 0.5) * 0.4;
      this.positions[p + 1] = position.y + (Math.random() - 0.5) * 0.4;
      this.positions[p + 2] = position.z + (Math.random() - 0.5) * 0.4;
      this.velocities[p] = (Math.random() - 0.5) * speed;
      this.velocities[p + 1] = Math.random() * speed * 0.8 + 0.5;
      this.velocities[p + 2] = (Math.random() - 0.5) * speed;
      this.colors[p] = this.tint.r;
      this.colors[p + 1] = this.tint.g;
      this.colors[p + 2] = this.tint.b;
      this.life[slot] = 0.6 + Math.random() * 0.7;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.color.needsUpdate = true;
  }

  update(dt) {
    var moved = false;
    for (var i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      var p = i * 3;
      if (this.life[i] <= 0) {
        this.positions[p + 1] = -999;
        moved = true;
        continue;
      }
      this.velocities[p + 1] -= 5.5 * dt;
      this.positions[p] += this.velocities[p] * dt;
      this.positions[p + 1] += this.velocities[p + 1] * dt;
      this.positions[p + 2] += this.velocities[p + 2] * dt;
      moved = true;
    }
    if (moved) this.points.geometry.attributes.position.needsUpdate = true;
  }
}

// ---------------------------------------------------------------------------
// Sound: every effect is a small synthesised tone or noise burst, so the game
// loads no audio files and plays nothing over the network.
// ---------------------------------------------------------------------------

class SoundKit {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.ready = false;
  }

  unlock() {
    if (this.ready) return;
    var AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return;
    try {
      this.ctx = new AudioCtor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.14;
      this.master.connect(this.ctx.destination);
      this.ready = true;
    } catch (error) {
      this.ready = false;
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  }

  tone(frequency, duration, type, volume, delay) {
    if (!this.ready) return;
    var ctx = this.ctx;
    var start = ctx.currentTime + (delay || 0);
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume || 0.2, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(start);
    osc.stop(start + duration + 0.05);
  }

  noise(duration, volume, cutoff) {
    if (!this.ready) return;
    var ctx = this.ctx;
    var length = Math.floor(ctx.sampleRate * duration);
    var buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    var data = buffer.getChannelData(0);
    for (var i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    var source = ctx.createBufferSource();
    source.buffer = buffer;
    var filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff || 1200;
    var gain = ctx.createGain();
    gain.gain.value = volume || 0.3;
    source.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    source.start();
  }

  breakBlock() { this.noise(0.14, 0.35, 900); }
  place() { this.tone(190, 0.09, 'square', 0.12); }
  plant() { this.tone(520, 0.12, 'triangle', 0.12); this.tone(780, 0.18, 'sine', 0.08, 0.06); }
  flower() { this.tone(880, 0.22, 'sine', 0.09); }
  harvest() { this.tone(430, 0.12, 'triangle', 0.1); }
  star() {
    var notes = [523, 659, 784, 1046];
    for (var i = 0; i < notes.length; i++) this.tone(notes[i], 0.5, 'sine', 0.13, i * 0.07);
  }
  fall() { this.tone(140, 0.5, 'sine', 0.18); this.noise(0.4, 0.2, 500); }
  win() {
    var notes = [523, 659, 784, 1046, 1318];
    for (var i = 0; i < notes.length; i++) this.tone(notes[i], 0.7, 'sine', 0.12, i * 0.12);
  }
  lose() { this.tone(220, 0.9, 'sine', 0.16); this.tone(146, 1.1, 'sine', 0.14, 0.12); }
}

class VoxelBloom {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputEncoding = THREE.sRGBEncoding;

    this.scene = new THREE.Scene();
    this.scene.background = this.makeSkyTexture();
    this.scene.fog = new THREE.Fog(0x2b2340, 34, 78);

    this.camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.1, 400);
    this.camera.rotation.order = 'YXZ';

    var hemi = new THREE.HemisphereLight(0x9fb0e0, 0x322a44, 1.1);
    this.scene.add(hemi);
    var ambient = new THREE.AmbientLight(0x5f5480, 0.35);
    this.scene.add(ambient);
    var sun = new THREE.DirectionalLight(0xffd9ae, 1.0);
    sun.position.set(0.55, 1, 0.4).normalize().multiplyScalar(40);
    this.scene.add(sun);
    var fill = new THREE.DirectionalLight(0x9f8be8, 0.55);
    fill.position.set(-0.6, 0.5, -0.7).normalize().multiplyScalar(30);
    this.scene.add(fill);

    this.atlas = paintAtlas();
    this.world = new World(CONFIG.world);
    this.worldMesh = new WorldMesh(this.atlas);
    this.scene.add(this.worldMesh.group);

    this.player = new Player(this.world);
    this.seed = 1;

    this.glowTexture = makeGlowTexture();
    this.sparks = new SparkField(this.glowTexture, 480);
    this.scene.add(this.sparks.points);
    this.starGlows = new Map();
    this.starGlowMaterial = new THREE.SpriteMaterial({
      map: this.glowTexture,
      color: 0xffde9a,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this.sound = new SoundKit();
    this.grownHandler = this.onPlantGrown.bind(this);
    this.frames = 0;
    this.firstFrame = false;

    this.state = 'title';
    this.inventory = { grass: 0, dirt: 0, stone: 0, seeds: CONFIG.startSeeds };
    this.selected = 'grass';
    this.score = 0;
    this.blooms = 0;
    this.lives = CONFIG.maxLives;
    this.elapsed = 0;
    this.breakCooldown = 0;

    this.input = { forward: false, back: false, left: false, right: false, jump: false, run: false };
    this.mouse = { left: false, right: false, locked: false };

    this.highlight = this.makeHighlight();
    this.scene.add(this.highlight);

    this.ui = this.cacheUi();
    this.bindEvents();
    this.newWorld(this.seed);
    this.refreshHud();
    this.animate();
  }

  makeSkyTexture() {
    var canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 256;
    var g = canvas.getContext('2d');
    var gradient = g.createLinearGradient(0, 0, 0, 256);
    gradient.addColorStop(0, '#120f24');
    gradient.addColorStop(0.4, '#241c3d');
    gradient.addColorStop(0.68, '#523a5e');
    gradient.addColorStop(0.86, '#9a5a63');
    gradient.addColorStop(1, '#3a2b45');
    g.fillStyle = gradient;
    g.fillRect(0, 0, 8, 256);
    var texture = new THREE.CanvasTexture(canvas);
    texture.encoding = THREE.sRGBEncoding;
    return texture;
  }

  makeHighlight() {
    var geometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004));
    var material = new THREE.LineBasicMaterial({ color: 0xffe6a8, transparent: true, opacity: 0.85 });
    var lines = new THREE.LineSegments(geometry, material);
    lines.visible = false;
    return lines;
  }

  cacheUi() {
    return {
      hud: document.getElementById('hud'),
      title: document.getElementById('title'),
      win: document.getElementById('win'),
      lose: document.getElementById('lose'),
      winScore: document.getElementById('win-score'),
      winTime: document.getElementById('win-time'),
      winFlowers: document.getElementById('win-flowers'),
      loseKicker: document.getElementById('lose-kicker'),
      loseScore: document.getElementById('lose-score'),
      loseBlooms: document.getElementById('lose-blooms'),
      loseTime: document.getElementById('lose-time'),
      seeds: document.getElementById('seeds'),
      blooms: document.getElementById('blooms'),
      lives: document.getElementById('lives'),
      score: document.getElementById('score'),
      goal: document.getElementById('goal'),
      toast: document.getElementById('toast'),
      slotGrass: document.getElementById('slot-grass'),
      slotDirt: document.getElementById('slot-dirt'),
      slotStone: document.getElementById('slot-stone')
    };
  }

  newWorld(seed) {
    this.seed = seed >>> 0;
    this.clearStarGlows();
    this.world.generate(this.seed);
    this.worldMesh.rebuild(this.world);
    this.player = new Player(this.world);
    this.player.respawn();
    this.player.yaw = Math.PI * 0.15;
    this.player.pitch = -0.12;
    this.time = 0;
    this.breakCooldown = 0;
  }

  startGame() {
    this.sound.unlock();
    this.state = 'play';
    if (this.ui.title) this.ui.title.classList.add('hidden');
    if (this.ui.win) this.ui.win.classList.add('hidden');
    if (this.ui.lose) this.ui.lose.classList.add('hidden');
    if (this.ui.hud) this.ui.hud.classList.add('on');
    this.refreshHud();
    if (this.canvas.requestPointerLock) this.canvas.requestPointerLock();
  }

  animate() {
    var self = this;
    var last = performance.now();
    function frame(now) {
      var dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      self.update(dt);
      self.render();
      self.frames += 1;
      if (window.__shot && !window.__shotReady) {
        var needed = window.__shot.kind === 'start' ? 3 : 9;
        if (self.frames >= needed) window.__markShotReady();
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  update(dt) {
    this.time = (this.time || 0) + dt;
    if (this.state === 'play') {
      if (!this.isShot) {
        this.elapsed += dt;
        this.player.update(dt, this.input);
        this.world.advancePlants(dt, this.grownHandler);
        if (this.player.pos.y < CONFIG.fallLimit) {
          this.lives -= 1;
          this.sound.fall();
          this.refreshHud();
          if (this.lives > 0) {
            this.toast('The island drops away beneath you.');
            this.player.respawn();
          } else {
            this.loseGame('you fell off the island');
          }
        }
        this.breakCooldown -= dt;
        if (this.mouse.left && this.breakCooldown <= 0) {
          this.tryBreak();
          this.breakCooldown = 0.22;
        }
      }
      this.updateHighlight();
    } else {
      this.updateTitleCamera(dt);
    }
    this.sparks.update(dt);
    this.updateStarGlows(dt);
    if (this.world.dirty) {
      this.worldMesh.rebuild(this.world);
      this.world.dirty = false;
    }
  }

  updateTitleCamera(dt) {
    var centre = this.world.spawnPoint();
    var radius = 19;
    var angle = this.time * 0.1 + 0.6;
    this.camera.position.set(
      centre.x + Math.cos(angle) * radius,
      centre.y + 9 + Math.sin(this.time * 0.18) * 1.5,
      centre.z + Math.sin(angle) * radius
    );
    this.camera.lookAt(centre.x, centre.y + 1.5, centre.z);
  }

  updateHighlight() {
    var hit = this.pick();
    if (!hit) {
      this.highlight.visible = false;
      return;
    }
    this.highlight.visible = true;
    this.highlight.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
  }

  pick() {
    var origin = this.player.eyePosition();
    var dir = this.player.lookDirection();
    return raycastVoxel(this.world, origin, dir, CONFIG.reach);
  }

  cellCentre(x, y, z) {
    return new THREE.Vector3(x + 0.5, y + 0.5, z + 0.5);
  }

  tryBreak() {
    var hit = this.pick();
    if (!hit) return;
    var id = this.world.get(hit.x, hit.y, hit.z);
    var plant = this.world.plantAt(hit.x, hit.y, hit.z);

    if (plant) {
      var isHead = plant.grown && hit.y === plant.headY;
      if (isHead && plant.star) {
        this.collectStarbloom(plant);
        return;
      }
      if (isHead) {
        this.inventory.seeds += 2;
        this.score += 10;
        this.sparks.burst(this.cellCentre(hit.x, hit.y, hit.z), 16, 0xffb3d1, 1.8);
        this.world.removePlant(plant);
        this.sound.harvest();
        this.toast('Flower picked: two seeds back.');
      } else {
        this.inventory.seeds += 1;
        this.sparks.burst(this.cellCentre(hit.x, hit.y, hit.z), 8, 0x9edb74, 1.2);
        this.world.removePlant(plant);
        this.sound.harvest();
        this.toast('Plant pulled: one seed back.');
      }
      this.refreshHud();
      return;
    }

    if (id === BLOCK.GRASS || id === BLOCK.DIRT || id === BLOCK.STONE) {
      var above = this.world.plantAt(hit.x, hit.y + 1, hit.z);
      if (above) this.world.removePlant(above);
      this.world.set(hit.x, hit.y, hit.z, BLOCK.AIR);
      if (id === BLOCK.GRASS) this.inventory.grass += 1;
      if (id === BLOCK.DIRT) this.inventory.dirt += 1;
      if (id === BLOCK.STONE) this.inventory.stone += 1;
      if (id === BLOCK.GRASS && Math.random() < 0.5) {
        this.inventory.seeds += 1;
        this.toast('A seed was hiding in the grass.');
      }
      this.score += 1;
      this.sparks.burst(this.cellCentre(hit.x, hit.y, hit.z), 10, 0xd8cbb0, 1.4);
      this.sound.breakBlock();
      this.refreshHud();
    }
  }

  tryPlant() {
    if (this.state !== 'play') return;
    var hit = this.pick();
    if (!hit) return;
    var id = this.world.get(hit.x, hit.y, hit.z);
    if (id !== BLOCK.GRASS) {
      this.toast('Seeds only take on open grass.');
      return;
    }
    if (this.inventory.seeds <= 0) {
      this.toast('No seeds left \u2014 break grass or pick a flower.');
      return;
    }
    var x = hit.x;
    var y = hit.y + 1;
    var z = hit.z;
    for (var i = 0; i < 3; i++) {
      if (this.world.get(x, y + i, z) !== BLOCK.AIR) {
        this.toast('A flower needs three blocks of clear air.');
        return;
      }
    }
    this.inventory.seeds -= 1;
    this.world.plantSeed(x, y, z);
    this.sparks.burst(this.cellCentre(x, y, z), 8, 0x9edb74, 1.0);
    this.sound.plant();
    this.toast('Planted \u2014 it opens in about twenty seconds.');
    this.refreshHud();
  }

  collectStarbloom(plant) {
    var centre = this.cellCentre(plant.x, plant.headY, plant.z);
    this.world.removePlant(plant);
    this.clearStarGlow(plant);
    this.blooms += 1;
    this.score += 100;
    this.sparks.burst(centre, 44, 0xffd86b, 3.4);
    this.sound.star();
    this.refreshHud();
    if (this.blooms >= CONFIG.bloomGoal) {
      this.winGame();
    } else {
      this.toast('Starbloom caught \u2014 ' + this.blooms + ' of ' + CONFIG.bloomGoal + '.');
    }
  }

  onPlantGrown(plant) {
    var centre = this.cellCentre(plant.x, plant.headY, plant.z);
    if (plant.star) {
      this.addStarGlow(plant);
      this.sparks.burst(centre, 18, 0xffe6a0, 1.6);
      this.sound.flower();
    } else {
      this.score += 25;
      this.sparks.burst(centre, 10, 0xff9ec4, 1.1);
      this.sound.flower();
    }
    this.refreshHud();
  }

  addStarGlow(plant) {
    var sprite = new THREE.Sprite(this.starGlowMaterial.clone());
    sprite.position.set(plant.x + 0.5, plant.headY + 0.5, plant.z + 0.5);
    sprite.scale.set(2.2, 2.2, 1);
    this.scene.add(sprite);
    this.starGlows.set(plant, sprite);
  }

  updateStarGlows(dt) {
    var pulse = 1 + Math.sin(this.time * 2.4) * 0.12;
    var fade = 0.8 + Math.sin(this.time * 3.1) * 0.14;
    this.starGlows.forEach(function (sprite) {
      sprite.scale.set(2.2 * pulse, 2.2 * pulse, 1);
      sprite.material.opacity = fade;
    });
  }

  clearStarGlow(plant) {
    var sprite = this.starGlows.get(plant);
    if (!sprite) return;
    this.scene.remove(sprite);
    sprite.material.dispose();
    this.starGlows.delete(plant);
  }

  clearStarGlows() {
    var self = this;
    this.starGlows.forEach(function (sprite) {
      self.scene.remove(sprite);
      sprite.material.dispose();
    });
    this.starGlows.clear();
  }

  winGame() {
    this.state = 'win';
    this.mouse.left = false;
    if (document.exitPointerLock) document.exitPointerLock();
    this.fillStats();
    if (this.ui.win) this.ui.win.classList.remove('hidden');
    if (this.ui.hud) this.ui.hud.classList.remove('on');
    this.sound.win();
  }

  loseGame(reason) {
    this.state = 'lose';
    this.mouse.left = false;
    if (document.exitPointerLock) document.exitPointerLock();
    if (this.ui.loseKicker && reason) this.ui.loseKicker.textContent = reason;
    this.fillStats();
    if (this.ui.lose) this.ui.lose.classList.remove('hidden');
    if (this.ui.hud) this.ui.hud.classList.remove('on');
    this.sound.lose();
  }

  fillStats() {
    var minutes = Math.floor(this.elapsed / 60);
    var seconds = Math.floor(this.elapsed % 60);
    var clock = minutes + ':' + (seconds < 10 ? '0' : '') + seconds;
    if (this.ui.winScore) this.ui.winScore.textContent = String(this.score);
    if (this.ui.winTime) this.ui.winTime.textContent = clock;
    if (this.ui.winFlowers) this.ui.winFlowers.textContent = String(this.world.grownFlowers);
    if (this.ui.loseScore) this.ui.loseScore.textContent = String(this.score);
    if (this.ui.loseBlooms) this.ui.loseBlooms.textContent = String(this.blooms);
    if (this.ui.loseTime) this.ui.loseTime.textContent = clock;
  }

  restart() {
    this.clearStarGlows();
    this.newWorld(this.seed);
    this.inventory = { grass: 0, dirt: 0, stone: 0, seeds: CONFIG.startSeeds };
    this.selected = 'grass';
    this.score = 0;
    this.blooms = 0;
    this.lives = CONFIG.maxLives;
    this.elapsed = 0;
    this.state = 'play';
    this.mouse.left = false;
    if (this.ui.title) this.ui.title.classList.add('hidden');
    if (this.ui.win) this.ui.win.classList.add('hidden');
    if (this.ui.lose) this.ui.lose.classList.add('hidden');
    if (this.ui.hud) this.ui.hud.classList.add('on');
    this.refreshHud();
    this.toast('A fresh island. Plant a seed with E.');
    if (this.canvas.requestPointerLock) this.canvas.requestPointerLock();
  }

  tryPlace() {
    var hit = this.pick();
    if (!hit) return;
    var x = hit.x + hit.nx;
    var y = hit.y + hit.ny;
    var z = hit.z + hit.nz;
    if (!this.world.inside(x, y, z)) return;
    if (this.world.get(x, y, z) !== BLOCK.AIR) return;
    var count = this.inventory[this.selected];
    if (count <= 0) {
      this.toast('No ' + this.selected + ' blocks to place.');
      return;
    }
    var id = this.selected === 'grass' ? BLOCK.GRASS : this.selected === 'dirt' ? BLOCK.DIRT : BLOCK.STONE;
    this.world.set(x, y, z, id);
    this.inventory[this.selected] -= 1;
    this.sound.place();
    this.refreshHud();
  }

  selectBlock(kind) {
    this.selected = kind;
    this.refreshHud();
  }

  toast(message) {
    if (!this.ui.toast) return;
    this.ui.toast.textContent = message;
    this.ui.toast.classList.add('on');
    var self = this;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(function () {
      self.ui.toast.classList.remove('on');
    }, 2400);
  }

  refreshHud() {
    var ui = this.ui;
    if (ui.seeds) ui.seeds.textContent = String(this.inventory.seeds);
    if (ui.blooms) ui.blooms.textContent = String(this.blooms);
    if (ui.score) ui.score.textContent = String(this.score);
    if (ui.lives) {
      var text = '';
      for (var i = 0; i < CONFIG.maxLives; i++) text += i < this.lives ? '\u25CF ' : '\u25CB ';
      ui.lives.textContent = text.trim();
    }
    if (ui.goal) {
      ui.goal.textContent = this.goalText();
      ui.goal.classList.toggle('warn', this.lives <= 1 || this.inventory.seeds === 0);
    }
    if (ui.slotGrass) ui.slotGrass.classList.toggle('on', this.selected === 'grass');
    if (ui.slotDirt) ui.slotDirt.classList.toggle('on', this.selected === 'dirt');
    if (ui.slotStone) ui.slotStone.classList.toggle('on', this.selected === 'stone');
  }

  goalText() {
    var remaining = CONFIG.bloomGoal - this.blooms;
    if (remaining <= 0) return 'island in bloom';
    var growing = this.world.plants.length;
    if (growing === 0 && this.inventory.seeds === 0) return 'break grass and flowers to find seeds';
    if (growing === 0) return 'press E on grass to plant a seed';
    if (remaining === 1) return 'one more starbloom \u2014 every third flower is gold';
    return remaining + ' starblooms to go \u2014 every third flower is gold';
  }

  // ---- staged scenes for the three screenshots -------------------------

  stageShot(shot) {
    var self = this;
    this.isShot = true;
    this.newWorld(shot.seed || 1);

    var spots = this.gardenSpots();
    for (var i = 0; i < spots.length; i++) {
      var plant = this.world.plantSeed(spots[i].x, spots[i].y, spots[i].z);
      for (var s = 0; s < 3; s++) this.world.growPlant(plant, self.grownHandler);
    }
    this.dressTerrace();

    this.inventory.seeds = 5;
    this.inventory.grass = 4;
    this.inventory.dirt = 2;
    this.inventory.stone = 7;
    this.score = 275;
    this.blooms = 2;
    this.lives = 2;
    this.elapsed = 137;

    if (shot.kind === 'start') {
      this.state = 'title';
      this.score = 150;
      this.blooms = 1;
      this.lives = 3;
      this.elapsed = 84;
      if (this.ui.hud) this.ui.hud.classList.remove('on');
      this.player.respawn();
    } else if (shot.kind === 'play') {
      this.state = 'play';
      if (this.ui.title) this.ui.title.classList.add('hidden');
      if (this.ui.win) this.ui.win.classList.add('hidden');
      if (this.ui.lose) this.ui.lose.classList.add('hidden');
      if (this.ui.hud) this.ui.hud.classList.add('on');
      this.poseCamera(7.5, 6.5, -0.16);
      this.toast('Every third flower opens gold \u2014 click it to catch the light.');
    } else if (shot.kind === 'end') {
      this.state = 'win';
      this.blooms = CONFIG.bloomGoal;
      this.score = 1330;
      this.elapsed = 317;
      this.lives = 3;
      if (this.ui.title) this.ui.title.classList.add('hidden');
      if (this.ui.hud) this.ui.hud.classList.remove('on');
      this.fillStats();
      if (this.ui.win) this.ui.win.classList.remove('hidden');
      this.poseCamera(8, 7.5, -0.2);
    }
    this.refreshHud();
  }

  poseCamera(offsetX, offsetZ, pitch) {
    var world = this.world;
    var x = Math.floor(world.centre.x + offsetX);
    var z = Math.floor(world.centre.z + offsetZ);
    var top = world.columnTop(x, z);
    // Walk back towards the middle until we are standing on grass.
    if (top < 4) {
      for (var f = 0.92; f > 0.05; f -= 0.08) {
        x = Math.floor(world.centre.x + offsetX * f);
        z = Math.floor(world.centre.z + offsetZ * f);
        top = world.columnTop(x, z);
        if (top >= 4 && world.get(x, top, z) === BLOCK.GRASS) break;
      }
    }
    this.player.pos.set(x + 0.5, top > 0 ? top + 1.02 : 18, z + 0.5);
    this.player.vel.set(0, 0, 0);
    var dx = world.centre.x + 0.5 - this.player.pos.x;
    var dz = world.centre.z + 0.5 - this.player.pos.z;
    this.player.yaw = Math.atan2(-dx, -dz);
    this.player.pitch = pitch;
  }

  gardenSpots() {
    var world = this.world;
    var cx = world.centre.x;
    var cz = world.centre.z;
    var offsets = [
      [-4, -1], [-2, -3], [1, -4], [4, -2],
      [-1, 1], [2, 2], [-3, 3], [5, 2]
    ];
    var spots = [];
    for (var i = 0; i < offsets.length; i++) {
      var x = cx + offsets[i][0];
      var z = cz + offsets[i][1];
      var top = world.columnTop(x, z);
      if (top < 1) continue;
      if (world.get(x, top, z) !== BLOCK.GRASS) continue;
      var y = top + 1;
      var clear = true;
      for (var h = 0; h < 3; h++) {
        if (world.get(x, y + h, z) !== BLOCK.AIR) clear = false;
      }
      if (clear) spots.push({ x: x, y: y, z: z });
    }
    return spots;
  }

  dressTerrace() {
    var world = this.world;
    var cx = world.centre.x;
    var cz = world.centre.z;
    var build = [
      [6, 0, BLOCK.STONE], [7, 0, BLOCK.STONE], [6, 1, BLOCK.STONE],
      [-6, -3, BLOCK.DIRT], [-5, -3, BLOCK.DIRT]
    ];
    for (var i = 0; i < build.length; i++) {
      var x = cx + build[i][0];
      var z = cz + build[i][1];
      var top = world.columnTop(x, z);
      if (top < 1) continue;
      world.set(x, top + 1, z, build[i][2]);
    }
  }

  render() {
    this.camera.position.copy(this.player.eyePosition());
    this.camera.rotation.set(this.player.pitch, this.player.yaw, 0);
    this.renderer.render(this.scene, this.camera);
    if (!this.firstFrame) {
      this.firstFrame = true;
      window.dispatchEvent(new Event('voxelbloom:firstframe'));
    }
  }

  bindEvents() {
    var self = this;

    window.addEventListener('resize', function () {
      var w = window.innerWidth;
      var h = window.innerHeight;
      self.renderer.setSize(w, h, false);
      self.camera.aspect = w / h;
      self.camera.updateProjectionMatrix();
    });

    this.canvas.addEventListener('click', function () {
      if (self.state === 'play' && !self.mouse.locked) self.canvas.requestPointerLock();
    });

    document.addEventListener('pointerlockchange', function () {
      self.mouse.locked = document.pointerLockElement === self.canvas;
    });

    document.addEventListener('mousemove', function (event) {
      if (!self.mouse.locked) return;
      self.player.yaw -= event.movementX * 0.0022;
      self.player.pitch = clamp(self.player.pitch - event.movementY * 0.0022, -1.45, 1.45);
    });

    document.addEventListener('mousedown', function (event) {
      if (self.state !== 'play') return;
      if (event.button === 0) {
        self.mouse.left = true;
        if (self.breakCooldown <= 0) {
          self.tryBreak();
          self.breakCooldown = 0.2;
        }
      }
      if (event.button === 2) {
        self.mouse.right = true;
        self.tryPlace();
      }
    });

    document.addEventListener('mouseup', function (event) {
      if (event.button === 0) self.mouse.left = false;
      if (event.button === 2) self.mouse.right = false;
    });

    this.canvas.addEventListener('contextmenu', function (event) {
      event.preventDefault();
    });

    document.addEventListener('pointerdown', function () { self.sound.unlock(); }, { once: true });
    document.addEventListener('keydown', function () { self.sound.unlock(); }, { once: true });

    document.addEventListener('keydown', function (event) {
      self.handleKey(event, true);
    });
    document.addEventListener('keyup', function (event) {
      self.handleKey(event, false);
    });
  }

  handleKey(event, down) {
    switch (event.code) {
      case 'KeyW': this.input.forward = down; break;
      case 'KeyS': this.input.back = down; break;
      case 'KeyA': this.input.left = down; break;
      case 'KeyD': this.input.right = down; break;
      case 'Space': this.input.jump = down; event.preventDefault(); break;
      case 'ShiftLeft':
      case 'ShiftRight': this.input.run = down; break;
      case 'Digit1': if (down) this.selectBlock('grass'); break;
      case 'Digit2': if (down) this.selectBlock('dirt'); break;
      case 'Digit3': if (down) this.selectBlock('stone'); break;
      case 'KeyE': if (down) this.tryPlant(); break;
      case 'KeyR': if (down) this.restart(); break;
      default: break;
    }
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

window.addEventListener('load', function () {
  var canvas = document.getElementById('scene');
  var game = new VoxelBloom(canvas);
  window.__game = game;

  var title = document.getElementById('title');
  var play = document.getElementById('play');
  if (play) {
    play.addEventListener('click', function () {
      game.startGame();
    });
  }
  if (title) {
    title.addEventListener('click', function (event) {
      if (event.target === title) game.startGame();
    });
  }

  var winAgain = document.getElementById('win-again');
  if (winAgain) winAgain.addEventListener('click', function () { game.restart(); });
  var loseAgain = document.getElementById('lose-again');
  if (loseAgain) loseAgain.addEventListener('click', function () { game.restart(); });

  if (window.__shot) game.stageShot(window.__shot);
});
