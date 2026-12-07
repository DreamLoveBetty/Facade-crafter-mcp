import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { dirLabel } from './core/math2d';
import type { FaceDir } from './core/types';

export type Locale = 'en' | 'zh-CN';

export const LOCALE_OPTIONS: { value: Locale; label: string }[] = [
  { value: 'en', label: 'EN' },
  { value: 'zh-CN', label: '中文' },
];

const STORAGE_KEY = 'facade_crafter_locale';

function detectInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'zh-CN') return saved;
    if (typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh')) {
      return 'zh-CN';
    }
  } catch {
    // ignore storage/navigator access errors
  }
  return 'en';
}

const MESSAGES = {
  en: {
    'app.title': 'Facade Crafter — Boutique Storefront & Café Studio',
    'app.subtitle': 'Boutique Storefront & Café Studio',
    'app.cadTitle': 'MASSING STUDIO',
    'app.cadSub': 'Programmatic Face Extrusion',
    'app.pbrTitle': 'PROCEDURAL PBR',
    'app.pbrSub': 'Boutique Facade & Café PBR',

    'top.language': 'Interface Language',
    'top.presetsAria': 'Massing Presets',
    'top.metricsAria': 'Live Metrics',
    'top.mcpOnline': 'MCP Bridge connected via WebSocket (/__bridge/ws)',
    'top.mcpOffline': 'MCP Bridge disconnected',
    'top.syncViews': 'Sync Views',
    'top.syncTitle': 'Synchronize camera orbit between CAD and PBR views',
    'top.resetCam': 'Reset Cam',
    'top.resetCamTitle': 'Reset camera angle on both viewports',
    'top.png': 'PNG',
    'top.pngTitle': 'Capture PBR viewport screenshot as PNG',
    'top.glb': 'GLB',
    'top.glbExporting': 'Exporting…',
    'top.glbTitle': 'Export current PBR building scene as binary .glb',

    'cad.dropToGround': 'Drop to Ground',
    'cad.dropToGroundTitle': 'Pull overhang cleanly down to ground (0.0m)',
    'cad.extrudeOutTitle': 'Extrude selected face outward',
    'cad.setbackPlus': 'Setback +',
    'cad.setbackPlusTitle': 'Inset and extrude in one step',
    'cad.splitHalf': 'Split 1/2',
    'cad.splitHalfTitle': 'Split face into 2',
    'cad.inset': 'Inset',
    'cad.insetTitle': 'Inset face border',
    'cad.carve': 'Carve',
    'cad.carveTitle': 'Carve inward',
    'cad.dragHint': 'Drag 3D arrow to extrude · Shift+Drag setback · Alt fine {fineSnap}m snap',
    'cad.autoCut': 'Auto Cut',
    'cad.cutU': 'Cut U',
    'cad.cutV': 'Cut V',
    'cad.grid2x2': '2×2 Grid',
    'cad.pathHint': 'Click ground/floors to plot route ({count} pts · {eye}m eye)',
    'cad.pop': 'Pop',
    'cad.popTitle': 'Remove last waypoint',
    'cad.clearPathTitle': 'Clear walkthrough route',
    'cad.toolbarAria': 'Massing CAD Tools',
    'cad.extrude': 'Extrude',
    'cad.setback': 'Setback',
    'cad.split': 'Split',
    'cad.path': 'Path',
    'cad.pathTitle': 'Click in CAD viewport to plot walkthrough route (P)',
    'cad.freeSnap': 'Free {fineSnap}m',
    'cad.undoTitle': 'Undo (Ctrl+Z)',
    'cad.redoTitle': 'Redo (Ctrl+Y)',
    'cad.reset': 'Reset',
    'cad.resetTitle': 'Reset to default',
    'cad.addBuilding': '+Building',
    'cad.addBuildingTitle': 'Place a standalone building on the CAD ground (B)',
    'cad.addRoad': '+Road',
    'cad.addRoadTitle': 'Place a standalone road or plaza on the CAD ground (R)',
    'cad.deleteBox': 'Delete Box',
    'cad.deleteBoxTitle': 'Delete the selected standalone box (Undoable with Ctrl+Z)',
    'cad.move': 'Move',
    'cad.moveTitle': 'Drag boxes on ground to reposition (M)',
    'cad.moveHint': 'Drag any box on the ground to move · Alt fine snap · Esc exit',
    'cad.rotate90': 'Rotate 90°',
    'cad.rotate90Title': 'Rotate 90° clockwise around center',
    'cad.flip180': 'Flip 180°',
    'cad.flip180Title': 'Flip front and back 180° (keep footprint, swap street facade)',
    'cad.nudgeTitle': 'Move 1m ({dir}) · Shift 0.5m',
    'cad.frontDir': 'Front',
    'front.+z': 'South +Z',
    'front.-z': 'North -Z',
    'front.+x': 'East +X',
    'front.-x': 'West -X',
    'cad.scopeLot': 'Whole Lot ({count})',
    'cad.scopeBox': 'Single Box',
    'cad.signLabel': 'Sign',
    'cad.transformOverlap': 'Target position overlaps another box',
    'cad.transformBounds': 'Exceeds buildable area (±120m)',

    'place.buildingTitle': 'New Building',
    'place.roadTitle': 'New Surface',
    'place.style': 'Style',
    'place.interior': 'Interior',
    'place.stories': 'Stories',
    'place.width': 'W',
    'place.depth': 'D',
    'place.signPlaceholder': 'Sign text (opt.)',
    'place.surfaceRoad': 'Road',
    'place.surfacePlaza': 'Plaza',
    'place.rotate': 'Rotate 90°',
    'place.rotateTitle': 'Swap width and depth (Q)',
    'place.autoPlace': 'Auto Place',
    'place.autoPlaceTitle': 'Automatically place in a clear non-overlapping spot adjacent to the scene',
    'place.done': 'Done',
    'place.hintBuilding': 'Click CAD ground to place · Auto-snaps edges · Q rotate',
    'place.hintRoad': 'Click CAD ground to place surface · Auto-snaps edges · Q rotate',
    'place.overlapWarn': 'Overlaps existing volume — move to clear ground',
    'place.boundsWarn': 'Out of buildable bounds (±120m)',
    'place.noSpaceWarn': 'No clear spot found near scene',

    'kind.building': 'Building',
    'kind.mall': 'Mall',
    'kind.road': 'Road',
    'kind.plaza': 'Plaza',

    'interior.cafe': 'Café',
    'interior.bookstore': 'Bookstore',
    'interior.boutique': 'Boutique',
    'interior.food_court': 'Food Court',
    'interior.gallery': 'Gallery',
    'interior.office': 'Office',

    'pbr.sliceAria': 'Floor Cutaway Controls',
    'pbr.floorCut': 'Floor Cut',
    'pbr.full': 'Full',
    'pbr.fullTitle': 'Full Exterior (No Cutaway)',
    'pbr.storyTitle': 'Floor {story} Cutaway ({elev}m)',
    'pbr.cutSliderAria': 'Cutaway Elevation (meters)',
    'pbr.fullBadge': 'FULL',
    'pbr.controlsAria': 'PBR Studio Controls',
    'pbr.gtao': 'GTAO',
    'pbr.gtaoTitle': 'Toggle WebGPU GTAO + Film Grade',
    'pbr.terrace': 'Terrace',
    'pbr.terraceTitle': 'Toggle sidewalk bistro tables, chalkboard menu, potted bay laurels & streetlamps',
    'pbr.awnings': 'Awnings',
    'pbr.awningsTitle': 'Toggle striped architectural canvas awnings & projecting backlit blade signs',
    'pbr.cutaway': 'Cutaway',
    'pbr.cutPrefix': 'Cut {elev}m',
    'pbr.cutawayTitle': 'Toggle horizontal floor cutaway (Mall & Interiors)',
    'pbr.walk': 'Walk',
    'pbr.walkTitle': 'Open Walkthrough Camera Route & MP4 Video Export drawer',

    'walk.aria': 'Walkthrough Camera & Video Controls',
    'walk.title': 'Walk',
    'walk.preset.street_stroll': 'Street',
    'walk.preset.street_stroll.title': 'Eye-level street stroll along front facades',
    'walk.preset.orbit_hero': 'Orbit',
    'walk.preset.orbit_hero.title': 'Smooth 360° elevated orbital drone sweep',
    'walk.preset.mall_atrium_dive': 'Atrium',
    'walk.preset.mall_atrium_dive.title': 'Plaza approach diving into 2F/atrium interior',
    'walk.preset.floor_cutaway_tour': 'Cutaway',
    'walk.preset.floor_cutaway_tour.title': 'Animated multi-floor section cutaway sweep',
    'walk.addCam': '+Cam',
    'walk.addCamTitle': 'Add current viewport camera position as waypoint',
    'walk.clearTitle': 'Clear route',
    'walk.loopTitle': 'Toggle closed loop spline',
    'walk.play': 'Play',
    'walk.pause': 'Pause',
    'walk.playTitle': 'Play walkthrough',
    'walk.pauseTitle': 'Pause walkthrough',
    'walk.stopTitle': 'Stop walkthrough & restore camera control',
    'walk.timelineAria': 'Walkthrough Timeline (seconds)',
    'walk.speed': 'Speed',
    'walk.speedAria': 'Walkthrough Speed (m/s)',
    'walk.mp4': 'MP4',
    'walk.encoding': 'Encoding…',
    'walk.rendering': 'MP4 {frame}/{total}',
    'walk.mp4Title': 'Render walkthrough trajectory as local H.264 MP4 under exports/videos/',
    'walk.ptsShort': '{count} pt',

    'load.ready': 'Ready',
    'load.init': 'Initializing 3D engine',
    'load.materialsCount': 'Loading materials ({loaded}/{total})',
    'load.lightingCount': 'Loading lighting ({loaded}/{total})',
    'load.preparing': 'Preparing studio',
    'load.engine': 'Engine',
    'load.materialsStep': 'Materials {loaded}/{total}',
    'load.lightingStep': 'Lighting {loaded}/{total}',
    'load.ariaLabel': 'Loading {title} assets',

    'contact.ariaAbout': 'About the author',
    'contact.show': 'Show the contact card',
    'contact.hide': 'Hide the contact card',
    'contact.workWithMe': 'Work with me',
    'contact.hideTitle': 'Hide',
    'contact.available': 'Available for work',
    'contact.role': 'Creative dev — 3D, motion, games',
    'contact.blurb': 'Parametric storefront & café facades, generated live in Three.js WebGPU. Your space could be next.',
    'contact.getCodeLong': 'Get the source code',
    'contact.oss': 'Open source · MIT · GitHub',
    'contact.daily': 'Work in motion, daily',
    'contact.portfolio': 'Portfolio & contact',
    'contact.getCode': 'Get the code',
  },
  'zh-CN': {
    'app.title': 'Facade Crafter — 3D 建筑立面与商业街区工作台',
    'app.subtitle': '3D 建筑立面与街区工作台',
    'app.cadTitle': '体块建模',
    'app.cadSub': '参数化表面推拉编辑',
    'app.pbrTitle': '实时 PBR 渲染',
    'app.pbrSub': '街区立面与商场 WebGPU 光影',

    'top.language': '界面语言',
    'top.presetsAria': '场景预设',
    'top.metricsAria': '实时统计',
    'top.mcpOnline': 'MCP 桥接已通过 WebSocket 连接 (/__bridge/ws)',
    'top.mcpOffline': 'MCP 桥接未连接',
    'top.syncViews': '同步视角',
    'top.syncTitle': '同步体块视口与 PBR 渲染视口的相机轨道',
    'top.resetCam': '重置视角',
    'top.resetCamTitle': '重置左右两个视口相机角度',
    'top.png': '截图',
    'top.pngTitle': '导出当前 PBR 视口截图 (PNG)',
    'top.glb': '导出 GLB',
    'top.glbExporting': '导出中…',
    'top.glbTitle': '导出当前场景为压缩分层二进制 .glb 模型',

    'cad.dropToGround': '贴合地面',
    'cad.dropToGroundTitle': '将悬挑底面拉伸贴合地面 (0.0m)',
    'cad.extrudeOutTitle': '向外推拉所选建筑面',
    'cad.setbackPlus': '退台 +',
    'cad.setbackPlusTitle': '内缩退台并同步挤出一步',
    'cad.splitHalf': '对半切分',
    'cad.splitHalfTitle': '将当前表面一分为二',
    'cad.inset': '内嵌',
    'cad.insetTitle': '向内缩进生成边框面',
    'cad.carve': '切槽',
    'cad.carveTitle': '向内推压挖槽',
    'cad.dragHint': '拖拽 3D 箭头推拉 · Shift 拖拽退台 · Alt 精细吸附 ({fineSnap}m)',
    'cad.autoCut': '自动切分',
    'cad.cutU': '横向 U 切',
    'cad.cutV': '纵向 V 切',
    'cad.grid2x2': '2×2 网格',
    'cad.pathHint': '点击地面或楼板标定漫游点（已选 {count} 点 · 视高 {eye}m）',
    'cad.pop': '退一点',
    'cad.popTitle': '移除最后一个路径点',
    'cad.clearPathTitle': '清空漫游路径',
    'cad.toolbarAria': 'CAD 体块编辑工具栏',
    'cad.extrude': '推拉',
    'cad.setback': '退台',
    'cad.split': '切分',
    'cad.path': '路径',
    'cad.pathTitle': '点击 CAD 视口绘制自定义漫游路径 (P)',
    'cad.freeSnap': '自由 {fineSnap}m',
    'cad.undoTitle': '撤销 (Ctrl+Z)',
    'cad.redoTitle': '重做 (Ctrl+Y)',
    'cad.reset': '重置',
    'cad.resetTitle': '重置为默认建筑场景',
    'cad.addBuilding': '+新增建筑',
    'cad.addBuildingTitle': '点击左侧地面新增独立建筑 (B)',
    'cad.addRoad': '+新增路面',
    'cad.addRoadTitle': '点击左侧地面新增独立路面或广场 (R)',
    'cad.deleteBox': '删除体块',
    'cad.deleteBoxTitle': '删除当前选中的体块（可 Ctrl+Z 撤销）',
    'cad.move': '移动',
    'cad.moveTitle': '在左侧视口拖拽体块整体移动 (M)',
    'cad.moveHint': '在左侧视口按住体块即可沿地面拖拽移动 · Alt 精细吸附 · Esc 退出',
    'cad.rotate90': '旋转 90°',
    'cad.rotate90Title': '绕中心顺时针旋转 90°（交换长宽并转动朝向）',
    'cad.flip180': '前后翻转',
    'cad.flip180Title': '前后调换 180°（保持长宽外形，把背面转到沿街立面）',
    'cad.nudgeTitle': '沿 {dir} 平移 1m（按住 Shift 0.5m）',
    'cad.frontDir': '朝向',
    'front.+z': '朝南 +Z',
    'front.-z': '朝北 -Z',
    'front.+x': '朝东 +X',
    'front.-x': '朝西 -X',
    'cad.scopeLot': '整栋 ({count}块)',
    'cad.scopeBox': '单体块',
    'cad.signLabel': '招牌',
    'cad.transformOverlap': '目标位置与其他体块重叠，请先移开',
    'cad.transformBounds': '超出可建造边界 (±120m)',

    'place.buildingTitle': '新增独立建筑',
    'place.roadTitle': '新增路面/广场',
    'place.style': '风格',
    'place.interior': '业态',
    'place.stories': '层数',
    'place.width': '宽',
    'place.depth': '深',
    'place.signPlaceholder': '招牌文字（可选）',
    'place.surfaceRoad': '路面',
    'place.surfacePlaza': '广场',
    'place.rotate': '旋转 90°',
    'place.rotateTitle': '交换长宽方向 (Q)',
    'place.autoPlace': '自动空位放置',
    'place.autoPlaceTitle': '在场景旁自动寻找不重叠空地并放置',
    'place.done': '完成',
    'place.hintBuilding': '点击左侧地面放置建筑 · 自动对齐边缘 · Q 旋转',
    'place.hintRoad': '点击左侧地面放置路面/广场 · 自动对齐边缘 · Q 旋转',
    'place.overlapWarn': '与现有体块重叠，请移至空地',
    'place.boundsWarn': '超出可建造范围 (±120m)',
    'place.noSpaceWarn': '附近未找到可放置空地',

    'kind.building': '独立建筑',
    'kind.mall': '商场',
    'kind.road': '路面',
    'kind.plaza': '广场',

    'interior.cafe': '咖啡馆',
    'interior.bookstore': '书店',
    'interior.boutique': '精品店',
    'interior.food_court': '美食餐厅',
    'interior.gallery': '美术馆',
    'interior.office': '办公空间',

    'pbr.sliceAria': '楼层剖切控制',
    'pbr.floorCut': '楼层剖切',
    'pbr.full': '整栋',
    'pbr.fullTitle': '恢复完整建筑外立面（关闭剖切）',
    'pbr.storyTitle': '剖切至 {story} 层（{elev}m 高程）',
    'pbr.cutSliderAria': '剖切高度（米）',
    'pbr.fullBadge': '整栋',
    'pbr.controlsAria': 'PBR 材质与环境控制台',
    'pbr.gtao': '光遮蔽',
    'pbr.gtaoTitle': '开关 WebGPU GTAO 环境光遮蔽与胶片调色',
    'pbr.terrace': '外摆街景',
    'pbr.terraceTitle': '开关人行道咖啡桌椅、花箱绿植与复古街灯',
    'pbr.awnings': '雨棚灯箱',
    'pbr.awningsTitle': '开关条纹帆布遮阳棚与悬挑灯箱招牌',
    'pbr.cutaway': '剖切',
    'pbr.cutPrefix': '剖 {elev}m',
    'pbr.cutawayTitle': '开关水平楼层剖切（查看商场/多业态室内）',
    'pbr.walk': '漫游/视频',
    'pbr.walkTitle': '打开漫游路径与 MP4 视频导出面板',

    'walk.aria': '漫游相机路径与视频导出',
    'walk.title': '漫游',
    'walk.preset.street_stroll': '沿街漫步',
    'walk.preset.street_stroll.title': '人视高度（1.65m）沿临街立面漫步',
    'walk.preset.orbit_hero': '高空环绕',
    'walk.preset.orbit_hero.title': '360° 高空航拍环绕全景巡游',
    'walk.preset.mall_atrium_dive': '穿梭中庭',
    'walk.preset.mall_atrium_dive.title': '从户外广场俯冲进入商场 2F 剖切中庭',
    'walk.preset.floor_cutaway_tour': '分层剖视',
    'walk.preset.floor_cutaway_tour.title': '逐层阶梯剖切浏览各层室内空间',
    'walk.addCam': '+取当前机位',
    'walk.addCamTitle': '将当前渲染视口机位追加为路径关键点',
    'walk.clearTitle': '清空路径',
    'walk.loopTitle': '切换首尾闭合环路',
    'walk.play': '播放',
    'walk.pause': '暂停',
    'walk.playTitle': '播放漫游预览',
    'walk.pauseTitle': '暂停漫游预览',
    'walk.stopTitle': '停止漫游并归还相机控制',
    'walk.timelineAria': '漫游时间轴（秒）',
    'walk.speed': '速度',
    'walk.speedAria': '漫游行进速度（米/秒）',
    'walk.mp4': '导出 MP4',
    'walk.encoding': '转码中…',
    'walk.rendering': '渲染 {frame}/{total}',
    'walk.mp4Title': '使用本地 FFmpeg 逐帧渲染导出 H.264 MP4 至 exports/videos/',
    'walk.ptsShort': '{count} 点',

    'load.ready': '已就绪',
    'load.init': '正在初始化 3D 引擎',
    'load.materialsCount': '加载 PBR 材质 ({loaded}/{total})',
    'load.lightingCount': '加载 HDRI 环境光照 ({loaded}/{total})',
    'load.preparing': '准备渲染工作台',
    'load.engine': '引擎',
    'load.materialsStep': '材质 {loaded}/{total}',
    'load.lightingStep': '光照 {loaded}/{total}',
    'load.ariaLabel': '正在加载 {title} 资产',

    'contact.ariaAbout': '关于作者',
    'contact.show': '展开作者卡片',
    'contact.hide': '收起作者卡片',
    'contact.workWithMe': '联系作者',
    'contact.hideTitle': '收起',
    'contact.available': '承接 3D/创意开发',
    'contact.role': '创意工程师 — 3D · 动效 · 游戏',
    'contact.blurb': '基于 Three.js WebGPU 实时生成参数化街区商铺与室内空间。',
    'contact.getCodeLong': '获取源码',
    'contact.oss': '开源 · MIT · GitHub',
    'contact.daily': '日常视觉作品动态',
    'contact.portfolio': '作品集与联系',
    'contact.getCode': '查看源码',
  },
} as const;

export type TranslationKey = keyof typeof MESSAGES.en;

const PRESET_ZH: Record<string, string> = {
  'paris-cafe': '巴黎咖啡',
  'corner-bakery': '转角烘焙',
  'tokyo-roastery': '东京喫茶',
  'soho-row': 'SoHo联排',
  'grand-district': '混合街区',
  'grand-mall': '巴黎百货',
  'metro-mall': '云端商场',
};

const STYLE_ZH: Record<string, string> = {
  'style-a': '巴黎',
  'style-b': 'SoHo',
  'style-c': '东京',
  'style-d': '现代幕墙',
  'style-e': '海派外滩',
  'style-f': '赛博夜景',
};

const LIGHTING_ZH: Record<string, string> = {
  'mood-a': '清晨',
  'mood-b': '黄昏',
  'mood-c': '夜景',
};

const LIGHTING_TITLE_ZH: Record<string, string> = {
  'mood-a': '清新明亮的法式清晨自然天光',
  'mood-b': '暖金色黄昏夕阳照耀雨棚与外摆区',
  'mood-c': '蓝调夜景下的透光橱窗、霓虹招牌与街灯',
};

const METRIC_ZH: Record<string, string> = {
  Stories: '层数',
  Vitrines: '橱窗',
  Tables: '餐桌',
  Faces: '面数',
  Lots: '地块',
};

const DIR_ZH: Record<FaceDir, string> = {
  '+y': '屋顶 / 顶面',
  '-y': '底面 / 挑檐',
  '+z': '南立面',
  '-z': '北立面',
  '+x': '东立面',
  '-x': '西立面',
};

const SCALE_STEP_ZH: Record<string, string> = {
  '+1 Story (3.4m)': '+1层 (3.4m)',
  '+2.5m Bay': '+2.5m开间',
  'Bay Snap': '模数吸附',
};

interface I18nContextValue {
  locale: Locale;
  setLocale: (loc: Locale) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  tPreset: (id: string, fallback: string) => string;
  tStyle: (id: string, fallback: string) => string;
  tLighting: (id: string, fallback: string) => string;
  tLightingTitle: (id: string, fallback: string) => string;
  tMetric: (label: string) => string;
  tDir: (dir: FaceDir) => string;
  tScaleStep: (rawLabel: string) => string;
  formatDragLabel: (rawLabel: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [locale, setLocaleState] = useState<Locale>(() => detectInitialLocale());

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === 'zh-CN' ? 'zh-CN' : 'en';
    document.title = MESSAGES[locale]['app.title'];
  }, [locale]);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>): string => {
      let text: string = MESSAGES[locale][key] ?? MESSAGES.en[key] ?? key;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          text = text.replaceAll(`{${k}}`, String(v));
        }
      }
      return text;
    },
    [locale]
  );

  const tPreset = useCallback(
    (id: string, fallback: string) => (locale === 'zh-CN' ? PRESET_ZH[id] ?? fallback : fallback),
    [locale]
  );

  const tStyle = useCallback(
    (id: string, fallback: string) => (locale === 'zh-CN' ? STYLE_ZH[id] ?? fallback : fallback),
    [locale]
  );

  const tLighting = useCallback(
    (id: string, fallback: string) => (locale === 'zh-CN' ? LIGHTING_ZH[id] ?? fallback : fallback),
    [locale]
  );

  const tLightingTitle = useCallback(
    (id: string, fallback: string) =>
      locale === 'zh-CN' ? LIGHTING_TITLE_ZH[id] ?? fallback : fallback,
    [locale]
  );

  const tMetric = useCallback(
    (label: string) => (locale === 'zh-CN' ? METRIC_ZH[label] ?? label : label),
    [locale]
  );

  const tDir = useCallback(
    (dir: FaceDir) => (locale === 'zh-CN' ? DIR_ZH[dir] : dirLabel(dir)),
    [locale]
  );

  const tScaleStep = useCallback(
    (rawLabel: string) => (locale === 'zh-CN' ? SCALE_STEP_ZH[rawLabel] ?? rawLabel : rawLabel),
    [locale]
  );

  const formatDragLabel = useCallback(
    (rawLabel: string) => {
      if (locale !== 'zh-CN') return rawLabel;
      if (rawLabel === 'Ground Snap (0.0m)') return '贴地吸附 (0.0m)';
      if (rawLabel === 'Overlap Blocked') return '位置重叠';
      if (rawLabel === 'Out of Bounds (±120m)') return '超出边界 (±120m)';
      return rawLabel
        .replace('Move ΔX', '移动 ΔX')
        .replace('Roof / Top', DIR_ZH['+y'])
        .replace('Soffit / Underside', DIR_ZH['-y'])
        .replace('South Facade', DIR_ZH['+z'])
        .replace('North Facade', DIR_ZH['-z'])
        .replace('East Facade', DIR_ZH['+x'])
        .replace('West Facade', DIR_ZH['-x'])
        .replace(' (Setback)', ' (退台)')
        .replace(' (Carve)', ' (切槽)');
    },
    [locale]
  );

  const value = useMemo(
    () => ({
      locale,
      setLocale,
      t,
      tPreset,
      tStyle,
      tLighting,
      tLightingTitle,
      tMetric,
      tDir,
      tScaleStep,
      formatDragLabel,
    }),
    [
      locale,
      setLocale,
      t,
      tPreset,
      tStyle,
      tLighting,
      tLightingTitle,
      tMetric,
      tDir,
      tScaleStep,
      formatDragLabel,
    ]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used inside <I18nProvider>.');
  }
  return ctx;
}
