<img src="https://make.fun/badge/make-minecraft-01.svg" alt="Make Minecraft">
<img src="https://make.fun/badge/make-minecraft-01/mr1117681-ui/voxel-bloom/rank.svg" alt="Voxel Bloom rank">
<img src="https://make.fun/badge/make-minecraft-01/mr1117681-ui/voxel-bloom/reward.svg" alt="Voxel Bloom reward">

[make.fun/c/make-minecraft-01](https://make.fun/c/make-minecraft-01)

# Voxel Bloom

A floating island you can farm. **Voxel Bloom** is a 3D voxel sandbox played in first person on a small island in the sky: break blocks with the left mouse button and place them back with the right, then press **E** on grass or soil to sow a seed. A seed grows over about twenty seconds into a block-built flower, and every third flower matures into a glowing gold **Starbloom** — gather six of them to win. The island's edge is open air: step off and you lose one of your three lives.

## Controls

| Input | Action |
| --- | --- |
| `W` `A` `S` `D` | Move |
| Mouse | Look |
| `Space` | Jump |
| Left click | Break a block (or collect a Starbloom) |
| Right click | Place the selected block |
| `E` | Plant a seed on grass or soil |
| `1` `2` `3` | Pick grass, dirt or stone to place |

## Play locally

```sh
node serve.ts
```

Then open <http://localhost:8080> in a desktop browser. No build step and no network access is needed: the game is static files under `game/`, and three.js is vendored at `game/vendor/three.min.js`.

A seed in the URL describes the island, `?seed=N` (default `1`); `?shot=start|play|end` stages a scene for screenshots.
