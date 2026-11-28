# Voxel Bloom

[![Make Minecraft — entry](https://make.fun/badge/make-minecraft-01.svg)](https://make.fun/c/make-minecraft-01)
[![Rank](https://make.fun/badge/make-minecraft-01/mr1117681-ui/voxel-bloom/rank.svg)](https://make.fun/c/make-minecraft-01)
[![Reward](https://make.fun/badge/make-minecraft-01/mr1117681-ui/voxel-bloom/reward.svg)](https://make.fun/c/make-minecraft-01)

Entry for the [Make Minecraft (with a twist!)](https://make.fun/c/make-minecraft-01) bounty on make.fun.

**Voxel Bloom** is a 3D voxel sandbox on a small floating island at dusk. Dig, build and
plant: a seed dropped on grass grows through four stages into a block-built flower, and
every third flower to open is a glowing gold **Starbloom**. Catch six Starblooms to bring
the island into bloom — before the three falls off the edge run out.

Three.js r149, one HTML file and one game script, no modules, no network, no image assets
(the textures are painted procedurally and the sounds are synthesised with WebAudio).

## Controls

| Input | Action |
| --- | --- |
| `W` `A` `S` `D` | Walk |
| Mouse (click to lock) | Look around |
| `Space` | Jump |
| `LMB` | Break block / pick a flower (collect a Starbloom) |
| `RMB` | Place the selected block |
| `E` | Plant a seed on grass |
| `1` `2` `3` | Select grass / dirt / stone |
| `Shift` | Run |
| `R` | Restart |

## Run it

```sh
node serve.ts
```

Then open <http://127.0.0.1:8080/> in a browser. Pass `?seed=N` to change the island.

## Build the submission

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

This copies `game/` and `screenshots/` into `out/` and writes `out/dossier.json`.

Screenshots live in `screenshots/` (`1-start.jpg`, `2-play.jpg`, `3-end.jpg`).
