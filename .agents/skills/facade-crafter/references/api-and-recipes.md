# Facade Crafter API & Architectural Recipes

## MCP Tool Summary

| Tool | Purpose |
| :--- | :--- |
| `start_studio` | Start Vite Bridge (`5188`), open Chrome to `http://localhost:5188`, wait for `studioReady` |
| `get_scene_state` | Read live boxes, subdivisions, style, lighting, `customLook`, toggles, camera, bounds, metrics, undo counts |
| `create_scene` | Declaratively replace massing (`boxes[]` with `lotId`/`style`/`kind`/`signText`/`signSubtitle`/`interiorType`) + `style`, `lighting`, `sliceY`, `customLook`, `terrace`, `awnings`, `postFX` |
| `patch_boxes` | Atomic incremental edit (`upsert`, `remove`, `translate`, `resize`, `carve`) |
| `select_preset` | Load built-in presets (`paris-cafe`, `corner-bakery`, `tokyo-roastery`, `soho-row`, `grand-district`, `grand-mall`, `metro-mall`) |
| `set_floor_slice` | Set/clear horizontal floor cutaway elevation (`sliceY`, `story` 1..20, or `enabled: false`) |
| `set_walkthrough` | Define/seek/play/pause/stop a spline camera route (`preset`, custom `waypoints[]`, `speedMps`, `pauseSeconds`, per-waypoint `sliceY`/`fov`/`lookAt`) |
| `export_video` | Deterministically render active or inline walkthrough trajectory to H.264 `.mp4` under `exports/videos/` (`fps`, `width`, `height`, `view: "pbr"\|"split"`) |
| `set_style_and_toggles` | Change `style` (`paris` / `soho` / `tokyo`), `terrace`, `awnings`, `postFX` |
| `set_lighting` | Switch `mood` (`morning` / `apero` / `evening`) and/or merge/reset `customLook` |
| `set_camera` | Move synchronized cameras via `presetAngle` (`hero`, `front`, `left`, `right`, `back`, `top`, `street_eye`) or `[pos, target]` |
| `undo_redo` | Step backward/forward in the studio Undo/Redo stack |
| `get_screenshot` | Capture `pbr`, `massing`, `split`, or multi-angle labeled contact sheet PNG + return image block |
| `export_glb` | Export detailed PBR geometry & textures as compressed, lot/floor-grouped binary `.glb` under `exports/models/` (`maxTextureSize`, `textureFormat`, `textureQuality`, `groupByStory`) |
| `save_or_load_scene` | Save, load, or list scene JSON files under `scenes/` |

---

## Multi-Box Massing Recipes

### 1. Paris Corner Bookstore & Café (Setback Terrace + Tower Accent)
```json
{
  "style": "paris",
  "lighting": "apero",
  "terrace": true,
  "awnings": true,
  "boxes": [
    { "id": "main_bistro", "min": [-5.5, 0, -4.0], "max": [2.5, 7.2, 3.5] },
    { "id": "corner_podium", "min": [2.5, 0, -4.0], "max": [6.0, 3.8, 2.0] },
    { "id": "setback_studio", "min": [-5.0, 7.2, -4.0], "max": [2.0, 10.6, 1.5] }
  ]
}
```

### 2. Tokyo Narrow Kissa & Roastery (Stepped Vertical)
```json
{
  "style": "tokyo",
  "lighting": "evening",
  "terrace": true,
  "awnings": true,
  "boxes": [
    { "id": "kissa_base", "min": [-3.0, 0, -3.5], "max": [3.0, 7.2, 3.0] },
    { "id": "roaster_loft", "min": [-2.5, 7.2, -3.5], "max": [2.5, 10.6, 1.5] },
    { "id": "side_gallery", "min": [3.0, 0, -3.5], "max": [6.0, 3.8, 1.0] }
  ]
}
```

### 3. SoHo Cast-Iron Row (3-Building Street Block)
```json
{
  "style": "soho",
  "lighting": "morning",
  "terrace": true,
  "awnings": true,
  "boxes": [
    { "id": "west_loft", "min": [-8.0, 0, -3.5], "max": [-2.5, 10.6, 3.5] },
    { "id": "mid_cafe", "min": [-2.5, 0, -3.5], "max": [2.5, 7.2, 2.5] },
    { "id": "east_gallery", "min": [2.5, 0, -3.5], "max": [8.0, 7.2, 3.5] },
    { "id": "east_penthouse", "min": [3.0, 7.2, -3.5], "max": [7.5, 10.6, 1.8] }
  ]
}
```

### 4. Multi-Style Grand Commercial District (Paris + Fountain Plaza + SoHo + Tokyo)
```json
{
  "style": "paris",
  "lighting": "apero",
  "terrace": true,
  "awnings": true,
  "boxes": [
    { "id": "avenue_main", "min": [-36, 0, 5.5], "max": [36, 0.14, 15.5], "lotId": "avenue", "kind": "road" },
    { "id": "west_paris_main", "min": [-32, 0, -10], "max": [-14, 14.0, 3], "lotId": "lot-paris", "style": "paris", "kind": "building" },
    { "id": "west_paris_wing", "min": [-14, 0, -8], "max": [-8, 7.2, 3], "lotId": "lot-paris", "style": "paris", "kind": "building" },
    { "id": "center_plaza", "min": [-8, 0, -6], "max": [6, 0.14, 4.5], "lotId": "lot-plaza", "style": "paris", "kind": "plaza" },
    { "id": "east_soho_loft", "min": [6, 0, -10], "max": [20, 14.0, 3], "lotId": "lot-soho", "style": "soho", "kind": "building" },
    { "id": "far_tokyo_pavilion", "min": [20, 0, -8], "max": [32, 10.6, 3], "lotId": "lot-tokyo", "style": "tokyo", "kind": "building" }
  ]
}
```

### 5. Shopping Mall with Atrium Void & Floor Cutaway (2F at `sliceY: 7.2`)
```json
{
  "style": "paris",
  "lighting": "morning",
  "sliceY": 7.2,
  "terrace": true,
  "awnings": true,
  "boxes": [
    { "id": "mall_avenue", "min": [-34, 0, 15], "max": [34, 0.14, 24], "lotId": "mall-road", "kind": "road" },
    { "id": "mall_forecourt", "min": [-18, 0, 10], "max": [18, 0.14, 15], "lotId": "mall-plaza", "style": "paris", "kind": "plaza" },
    { "id": "mall_block", "min": [-20, 0, -14], "max": [20, 14.0, 10], "lotId": "galleria", "style": "paris", "kind": "mall" },
    { "id": "mall_atrium", "min": [-7, 0, -6], "max": [7, 14.0, 4], "lotId": "galleria", "kind": "atrium_void" }
  ]
}
```

### 6. Modern Glass Mall + Shanghai Bund + Neon Arcade (`metro-mall`, 2F cutaway)
```json
{
  "style": "modern_glass",
  "lighting": "evening",
  "sliceY": 7.2,
  "boxes": [
    { "id": "metro_road", "min": [-36, 0, 15], "max": [36, 0.14, 24], "lotId": "road", "kind": "road" },
    { "id": "metro_plaza", "min": [-34, 0, 10], "max": [34, 0.14, 15], "lotId": "plaza", "style": "modern_glass", "kind": "plaza" },
    { "id": "skyline_mall", "min": [-21, 0, -14], "max": [21, 14.0, 10], "lotId": "skyline", "style": "modern_glass", "kind": "mall", "signText": "SKYLINE GALLERIA · 云端广场" },
    { "id": "skyline_atrium", "min": [-7.5, 0, -6], "max": [7.5, 14.0, 4], "lotId": "skyline", "kind": "atrium_void" },
    { "id": "bund_cafe", "min": [-34, 0, -10], "max": [-23, 10.6, 8], "lotId": "bund", "style": "shanghai", "kind": "building", "signText": "外滩茶馆 · SHANGHAI", "interiorType": "cafe" },
    { "id": "cyber_food", "min": [23, 0, -10], "max": [34, 10.6, 8], "lotId": "cyber", "style": "neon_night", "kind": "building", "signText": "CYBER ARCADE · 电玩夜市", "interiorType": "food_court" }
  ]
}
```

---

## `customLook` Lighting Recipes

### Overcast Rainy Afternoon
```json
{
  "mood": "morning",
  "customLook": {
    "keyColor": "#d7e3f4",
    "keyIntensity": 1.65,
    "keySoftness": 6.5,
    "hemiIntensity": 1.05,
    "skyColor": "#cdd9ea",
    "saturation": 0.86,
    "contrast": 1.04,
    "temperature": -0.14,
    "fogColor": "#dde4ee",
    "fogDensity": 0.011,
    "backdropColor": "#e7edf5",
    "interiorLightIntensity": 4.2,
    "lampLightIntensity": 2.4
  }
}
```

### Neon Blue-Hour Café
```json
{
  "mood": "evening",
  "customLook": {
    "exposure": 1.08,
    "backdropColor": "#0d1633",
    "fogColor": "#0f1b3d",
    "fogDensity": 0.008,
    "saturation": 1.22,
    "contrast": 1.14,
    "uplights": 0.78,
    "uplightColor": "#ffaa4c",
    "interiorLightIntensity": 8.0,
    "lampLightIntensity": 6.8
  }
}
```

### Crisp Architectural White Studio
```json
{
  "mood": "morning",
  "customLook": {
    "backdropColor": "#ffffff",
    "fogDensity": 0,
    "exposure": 0.98,
    "saturation": 1.02,
    "contrast": 1.06,
    "vignette": 0.05
  }
}
```

### Custom Outdoor-to-Indoor Variable-Speed Walkthrough (`set_walkthrough` / `export_video`)
```json
{
  "name": "Plaza to 2F Atrium",
  "speedMps": 4.0,
  "fov": 44,
  "waypoints": [
    { "pos": [-8, 3.2, 22], "lookAt": [0, 3.0, 2], "speedMps": 4.5, "sliceY": null },
    { "pos": [0, 1.65, 11], "lookAt": [0, 2.5, -1], "speedMps": 2.2, "pauseSeconds": 0.4, "sliceY": 7.2, "fov": 48 },
    { "pos": [0, 2.2, -1], "lookAt": [4, 4.5, -2], "speedMps": 2.8, "fov": 50 }
  ]
}
```
