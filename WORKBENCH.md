# Facade Crafter MCP Workbench (Plan C)

This workspace extends [Facade-crafter-threejs](https://github.com/achrefelouafi/Facade-crafter-threejs) with an AI-native **Declarative Massing + Vite Bridge + MCP Server + Visual Self-Check + `.glb` Export + Walkthrough Camera & `.mp4` Video Export** workbench.

## Architecture

1. **Declarative Schema & Engine (`src/core/sceneSchema.ts`, `src/core/massingEngine.ts`, `src/project/districtGenerator.ts`)**
   - Supports `240m × 240m` bounds (`X, Z ∈ [-120, 120]`, `Y ≤ 80`, max `256` boxes), per-box `lotId`, 6 styles (`paris` / `soho` / `tokyo` / `modern_glass` / `shanghai` / `neon_night`), custom CJK/Latin signage (`signText`, `signSubtitle`), 6 interior types (`cafe`, `bookstore`, `boutique`, `food_court`, `gallery`, `office`), semantic `kind` (`building`, `mall`, `atrium_void`, `plaza`, `road`), civic plazas with WebGPU TSL water fountains, per-lot incremental geometry caching, and horizontal `sliceY` floor cutaways with dark poché caps.
   - Semantic box IDs (`id`), 3D bounds validation, pairwise overlap checks (with `atrium_void` overlap exemption & `resolveOverlaps: true`), structural grounding connectivity checks, story-cadence hints (`3.8m + k × 3.4m`), and atomic `applyDeclarativePatch` (`upsert`, `remove`, `translate`, `resize`, `carve`).
   - Parameterized `CustomLookOverride` for solar angles, colors, intensities, atmospheric fog, backdrop color, color grading, and dynamic interior/streetlamp lights.
2. **Real-Time Browser Control (`src/viewports/`, `src/bridge/`, `src/App.tsx`)**
   - Swapchain-safe `captureFrame()` for both WebGPU PBR and Massing viewports (plus multi-angle labeled contact sheets and split views).
   - Binary glTF 2.0 export (`src/bridge/glbExporter.ts`) converting `MeshStandardNodeMaterial` / Fresnel TSL glass into standard PBR materials with JPEG opaque texture compression + alpha PNG preservation, SHA-256 image/texture deduplication, compact geometry (`Uint16Array` indices, no redundant `uv1`), and hierarchical `lot_* -> Floor_1F..Floor_NF/Roof/Foliage` + `urban_ground` node grouping.
   - Bidirectional WebSocket + HTTP Bridge (`bridge/viteBridgePlugin.ts`) embedded into Vite on port `5188` without disturbing Vite HMR.
3. **Standard MCP Server (`mcp/index.ts`) & CLI (`scripts/facade-cli.mjs`)**
   - Compiled to `dist-mcp/mcp/index.js` via `npm run build:mcp`.
   - Exposes 15 MCP tools (`start_studio`, `get_scene_state`, `create_scene`, `patch_boxes`, `select_preset`, `set_style_and_toggles`, `set_lighting`, `set_camera`, `set_floor_slice`, `set_walkthrough`, `export_video`, `undo_redo`, `get_screenshot`, `export_glb`, `save_or_load_scene`) and 2 resources (`facade://state`, `facade://guide`).
   - Deterministic walkthrough camera (`src/core/walkthrough.ts`) supporting user-specified routes (CAD `Path` click plotting + JSON waypoints with per-waypoint `speedMps`, `pauseSeconds`, `lookAt`, `fov`, and `sliceY` transitions), real-time playback, and local FFmpeg H.264 `.mp4` rendering via `/__bridge/video/*`.
4. **Agent Skill (`.agents/skills/facade-crafter/`)**
   - Symlinked globally at `~/.gemini/config/skills/facade-crafter` and paired with MCP registration in `~/.gemini/config/mcp_config.json`.

## Quick Commands

```bash
# Build both frontend (dist/) and MCP server (dist-mcp/)
npm run build

# Start workbench (Vite + HTTP/WS Bridge on :5188) and open browser
node scripts/facade-cli.mjs start

# Load shopping mall preset and inspect 1F cutaway
node scripts/facade-cli.mjs preset grand-mall
node scripts/facade-cli.mjs slice 1f

# Capture a 4-angle contact sheet PNG
node scripts/facade-cli.mjs screenshot --angles hero,front,right,top

# Export compressed, floor-grouped binary glTF 2.0 (.glb)
node scripts/facade-cli.mjs export-glb --filename my-facade.glb --format jpeg --quality 0.84

# Export deterministic walkthrough H.264 MP4 movie
node scripts/facade-cli.mjs export-video --preset mall_atrium_dive --speed 3.5 --fps 30 --filename mall-tour.mp4
```
