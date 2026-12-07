---
name: facade-crafter
description: >-
  Use this skill whenever the user wants to design, build, edit, light, inspect, or export
  3D boutique storefronts, cafés, corner bistros, or multi-building street facades in Facade
  Crafter using natural language (via the facade-crafter MCP server or scripts/facade-cli.mjs),
  including declarative massing JSON, custom PBR lighting, multi-angle screenshot self-checks,
  and binary .glb model exports.
---

# Facade Crafter Workbench

Drive the local Facade Crafter 3D architectural studio (`http://localhost:5188`) via natural language using **declarative massing JSON**, real-time **WebGPU PBR rendering**, **multi-angle screenshot self-checks**, and **`.glb` export**.

## Architectural Rules & Coordinates

- **Units & Axes**: Meters. `Y` is up (`Y = 0` is sidewalk/ground). `+Z` faces the main boulevard; `+X` faces the east cross-street.
- **District Grid Limits**: `X, Z ∈ [-120, 120]` (`240m × 240m`), `Y ∈ [0, 80]`. Max `256` boxes. Minimum building extent is `1.4m` (`0.5m` if `allowFineSize: true`); thin ground `plaza`/`road` pads support `height >= 0.08m` (e.g. `0 → 0.14m`).
- **Story Cadence**:
  - Ground storefront: `3.8m` (`0 → 3.8`)
  - Upper stories: `+3.4m` per floor → **`3.8m` (1F), `7.2m` (2F), `10.6m` (3F), `14.0m` (4F), `17.4m` (5F)**
- **Bay Rhythm**: Widths/depths work best in `1.5m` bays (e.g., `3.0m, 4.5m, 6.0m, 7.5m, 9.0m, 11.0m`).
- **Multi-Style Districts & Semantic Kinds**:
  - Per-box `lotId`: groups boxes into independent cached parcels (`lot-paris`, `lot-soho`, `galleria`).
  - Per-box `style`: mix `paris` (`style-a`), `soho` (`style-b`), `tokyo` (`style-c`), `modern_glass` (`style-d`), `shanghai` (`style-e`), and `neon_night` (`style-f`).
  - Custom signage & interiors: set `signText`, `signSubtitle` (CJK/Latin), and `interiorType` (`cafe` | `bookstore` | `boutique` | `food_court` | `gallery` | `office`) per box/lot.
  - Per-box `kind`: `building` (default), `mall` (multi-story column grid + multi-industry floors), `atrium_void` (non-mutative atrium void inside a `mall`: ground water court, glass/brass balustrades, criss-cross escalators, skybridge, panoramic elevator, roof skylight), `plaza` (limestone square + fountain & trees), `road` (asphalt boulevard + crosswalks).
- **Floor Cutaway (`sliceY` / `set_floor_slice`)**: Slices both PBR and CAD viewports horizontally (`3.8m` = 1F, `7.2m` = 2F, `10.6m` = 3F) with dark architectural poché wall/column caps to inspect mall interiors and sliced room plans.
- **Semantic Box IDs**: Name boxes clearly (`main_cafe`, `galleria_core`, `central_atrium`, `civic_plaza`). Only `[a-zA-Z0-9_-]` (never `|`).
- **Non-Overlapping & Grounded**: Keep solid boxes disjoint (or pass `resolveOverlaps: true`) and grounded. `atrium_void` boxes are allowed to overlap enclosing `mall` solids.

## Standard Operating Loop

1. **Start & Verify Ready**:
   - Call `start_studio` (launches Vite Bridge on port `5188` if needed, opens Chrome to `http://localhost:5188`, and waits until `studioReady: true`).
2. **Inspect Current State**:
   - Always call `get_scene_state` before incremental edits so you know exact box IDs, bounds, style, lighting, and history count.
3. **Build or Patch Massing + Look**:
   - For a new layout or full redesign: call `create_scene` with `boxes` (using `lotId`/`style`/`kind` for districts or malls), global fallback `style` (`paris` | `soho` | `tokyo`), `lighting`, optional `sliceY`, `customLook`, and `terrace` / `awnings`.
   - For interior inspection of malls or multi-story buildings: call `set_floor_slice` (`story: 2` or `sliceY: 7.2`, and `enabled: false` to restore full exterior).
   - For local adjustments: call `patch_boxes` (`upsert`, `remove`, `translate`, `resize`, `carve`) — enters the Undo stack in one atomic step.
   - For custom atmosphere (overcast rain, moody neon, crisp studio, warm golden hour): call `set_lighting` with `mood` and `customLook`.
4. **Visual Self-Check (Mandatory before claiming completion)**:
   - Call `get_screenshot` with `angles: ["hero", "front", "right", "top"]` (captures a 2×2 labeled contact sheet and returns the PNG image directly in context) or `view: "split"` to inspect massing + PBR side-by-side.
   - Check proportions, setbacks, awning/signage clearance, floating artifacts, and lighting exposure. If anything reads off, patch and re-screenshot.
5. **Persist & Export**:
   - Call `export_glb` to write a compressed, floor-grouped glTF 2.0 `.glb` under `exports/models/` (supports `textureFormat: "jpeg"|"png"`, `textureQuality`, `maxTextureSize`, `groupByStory`).
   - Call `set_walkthrough` to plot/preview custom indoor-outdoor spline routes (with user `waypoints`, per-waypoint `speedMps`, `pauseSeconds`, `lookAt`, `sliceY` transitions, or presets like `street_stroll`, `orbit_hero`, `mall_atrium_dive`, `floor_cutaway_tour`), and call `export_video` to render H.264 `.mp4` videos under `exports/videos/`.
   - Call `save_or_load_scene` (`action: "save"`) to save reusable scenes (including walkthrough route) under `scenes/<name>.json`.

## Reference Recipes & CLI Fallback

- Detailed tool parameters, multi-box building layouts, and `customLook` lighting presets: [references/api-and-recipes.md](./references/api-and-recipes.md).
- If MCP tools are not loaded in the current session, use the companion CLI directly:
  ```bash
  node /Users/huangjiahui/Projects/Facade-crafter-mcp/scripts/facade-cli.mjs start
  node /Users/huangjiahui/Projects/Facade-crafter-mcp/scripts/facade-cli.mjs preset grand-mall
  node /Users/huangjiahui/Projects/Facade-crafter-mcp/scripts/facade-cli.mjs slice 1f
  node /Users/huangjiahui/Projects/Facade-crafter-mcp/scripts/facade-cli.mjs create @scene.json
  node /Users/huangjiahui/Projects/Facade-crafter-mcp/scripts/facade-cli.mjs screenshot --angles hero,front,right,top
  node /Users/huangjiahui/Projects/Facade-crafter-mcp/scripts/facade-cli.mjs export-glb --filename building.glb --format jpeg --quality 0.84
  node /Users/huangjiahui/Projects/Facade-crafter-mcp/scripts/facade-cli.mjs export-video --preset street_stroll --speed 3.0 --fps 30 --filename stroll.mp4
  ```
