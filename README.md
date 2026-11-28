# Voxel Bloom

[![Make Minecraft entry](https://make.fun/badge/make-minecraft-01.svg)](https://make.fun/c/make-minecraft-01)
[![Rank](https://make.fun/badge/make-minecraft-01/mr1117681-ui/voxel-bloom/rank.svg)](https://make.fun/c/make-minecraft-01)
[![Reward](https://make.fun/badge/make-minecraft-01/mr1117681-ui/voxel-bloom/reward.svg)](https://make.fun/c/make-minecraft-01)

A 3D voxel sandbox on a small floating island at dusk. Break and place blocks, plant
seeds on the grass and watch them grow through four block-built stages into flowers.
Every third flower opens as a glowing gold **Starbloom**; grow and collect six of them
and the island blooms. Fall off the edge three times and the dark takes the island.

Three.js r149 is vendored under `game/vendor/`, so the game is plain static files with
no build step and no network requests.

## How to play

- **WASD** move, **mouse** look (click the canvas to lock the pointer)
- **Space** jump
- **Left click** break a block, **right click** place the selected block
- **1 / 2 / 3** pick grass / dirt / stone
- **E** plant a seed on a grass block

A seed grows through four stages in about twenty seconds. Every third fully grown
flower is a **Starbloom** (glowing gold, with a warm light pool) — left-click one to
collect it. You start with 8 seeds, and breaking grass sometimes drops another.

**Goal:** collect 6 Starblooms. Falling off the island edge costs one of your 3 lives
and respawns you at the centre; at 0 lives the island is lost. Score is +1 per block
broken, +25 per flower grown and +100 per Starbloom collected. `?seed=N` builds the
same island from any seed (`?seed=7` is the one in `screenshots/`).

## How to run it

```sh
node serve.ts
```

Then open <http://localhost:8080>.

## Screenshots

`shots.json` lists the staged scenes; each is `game/index.html?shot=start|play|end&seed=N`.

| File | Scene |
| --- | --- |
| `screenshots/1-start.jpg` | Title screen over the floating island |
| `screenshots/2-play.jpg` | A planted bed fully grown, with gold Starblooms |
| `screenshots/3-end.jpg` | Win screen on the bloomed island |
