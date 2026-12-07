import React, { useState } from 'react';
import {
  Film,
  Layers,
  Moon,
  Pause,
  Play,
  Plus,
  Repeat,
  Route,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  Sunrise,
  Trash2,
  Undo,
} from 'lucide-react';
import {
  LightingKey,
  ProjectConfig,
  StyleKey,
  WalkthroughPresetId,
  WalkthroughRoute,
} from '../core/types';
import { TranslationKey, useI18n } from '../i18n';

interface RightControlsProps {
  config: ProjectConfig;
  style: StyleKey;
  lighting: LightingKey;
  postFX: boolean;
  toggleA: boolean;
  toggleB: boolean;
  sliceY: number | null;
  maxHeight: number;
  walkthroughOpen: boolean;
  walkthroughRoute: WalkthroughRoute | null;
  walkthroughDuration: number;
  walkthroughTime: number;
  walkthroughPlaying: boolean;
  exportingVideo: boolean;
  videoProgress: { frame: number; totalFrames: number; phase: 'frames' | 'encoding' } | null;
  onStyleChange: (style: StyleKey) => void;
  onLightingChange: (lighting: LightingKey) => void;
  onTogglePostFX: () => void;
  onToggleA: () => void;
  onToggleB: () => void;
  onSliceYChange: (sliceY: number | null) => void;
  onToggleWalkthroughOpen: () => void;
  onSelectWalkthroughPreset: (preset: WalkthroughPresetId) => void;
  onWalkthroughPlayPause: () => void;
  onWalkthroughStop: () => void;
  onWalkthroughSeek: (timeSec: number) => void;
  onWalkthroughSpeedChange: (speedMps: number) => void;
  onWalkthroughClosedToggle: () => void;
  onWalkthroughCaptureCamera: () => void;
  onWalkthroughPopWaypoint: () => void;
  onWalkthroughClear: () => void;
  onExportVideo: () => void;
}

const SLICE_PRESETS: { label: string; value: number | null; title: string }[] = [
  { label: 'Full', value: null, title: 'Full Exterior (No Cutaway)' },
  { label: '1F', value: 3.8, title: 'Ground Floor Cutaway (3.8m)' },
  { label: '2F', value: 7.2, title: '2nd Floor Cutaway (7.2m)' },
  { label: '3F', value: 10.6, title: '3rd Floor Cutaway (10.6m)' },
  { label: '4F', value: 14.0, title: '4th Floor Cutaway (14.0m)' },
];

const WALK_PRESETS: {
  id: WalkthroughPresetId;
  matchToken: string;
  labelKey: TranslationKey;
  titleKey: TranslationKey;
}[] = [
  { id: 'street_stroll', matchToken: 'street', labelKey: 'walk.preset.street_stroll', titleKey: 'walk.preset.street_stroll.title' },
  { id: 'orbit_hero', matchToken: 'orbit', labelKey: 'walk.preset.orbit_hero', titleKey: 'walk.preset.orbit_hero.title' },
  { id: 'mall_atrium_dive', matchToken: 'atrium', labelKey: 'walk.preset.mall_atrium_dive', titleKey: 'walk.preset.mall_atrium_dive.title' },
  { id: 'floor_cutaway_tour', matchToken: 'cutaway', labelKey: 'walk.preset.floor_cutaway_tour', titleKey: 'walk.preset.floor_cutaway_tour.title' },
];

export const RightControls: React.FC<RightControlsProps> = ({
  config,
  style,
  lighting,
  postFX,
  toggleA,
  toggleB,
  sliceY,
  maxHeight,
  walkthroughOpen,
  walkthroughRoute,
  walkthroughDuration,
  walkthroughTime,
  walkthroughPlaying,
  exportingVideo,
  videoProgress,
  onStyleChange,
  onLightingChange,
  onTogglePostFX,
  onToggleA,
  onToggleB,
  onSliceYChange,
  onToggleWalkthroughOpen,
  onSelectWalkthroughPreset,
  onWalkthroughPlayPause,
  onWalkthroughStop,
  onWalkthroughSeek,
  onWalkthroughSpeedChange,
  onWalkthroughClosedToggle,
  onWalkthroughCaptureCamera,
  onWalkthroughPopWaypoint,
  onWalkthroughClear,
  onExportVideo,
}) => {
  const { t, tStyle, tLighting, tLightingTitle } = useI18n();
  const [sliceOpen, setSliceOpen] = useState(false);
  const sliderMax = Math.max(18, Math.ceil(maxHeight));
  const showDrawer = sliceOpen || sliceY !== null;
  const showWalk = walkthroughOpen || walkthroughPlaying || exportingVideo;
  const wpCount = walkthroughRoute?.waypoints.length ?? 0;
  const hasCompiled = wpCount >= 2 && walkthroughDuration > 0;
  const curSpeed = walkthroughRoute?.speedMps ?? 3.0;

  const renderIcon = (kind: 'sun' | 'sunrise' | 'moon') => {
    if (kind === 'sun') return <Sun size={13} />;
    if (kind === 'sunrise') return <Sunrise size={13} />;
    return <Moon size={13} />;
  };

  return (
    <div className="right-dock-stack">
      {showWalk && (
        <div
          className="walkthrough-dock"
          role="group"
          aria-label={t('walk.aria')}
        >
          <div className="walk-row">
            <span className="slice-title">{t('walk.title')}</span>
            {WALK_PRESETS.map((wp) => (
              <button
                key={wp.id}
                className={`dock-btn ${walkthroughRoute?.name?.toLowerCase().includes(wp.matchToken) ? 'active' : ''}`}
                onClick={() => onSelectWalkthroughPreset(wp.id)}
                title={t(wp.titleKey)}
                disabled={exportingVideo}
              >
                <span>{t(wp.labelKey)}</span>
              </button>
            ))}

            <div className="dock-sep" />

            <button
              className="dock-btn"
              onClick={onWalkthroughCaptureCamera}
              title={t('walk.addCamTitle')}
              disabled={exportingVideo}
            >
              <Plus size={12} />
              <span>{t('walk.addCam')}</span>
            </button>
            <button
              className="dock-btn"
              onClick={onWalkthroughPopWaypoint}
              title={t('cad.popTitle')}
              disabled={exportingVideo || wpCount === 0}
            >
              <Undo size={12} />
            </button>
            <button
              className="dock-btn"
              onClick={onWalkthroughClear}
              title={t('walk.clearTitle')}
              disabled={exportingVideo || wpCount === 0}
            >
              <Trash2 size={12} />
            </button>
            <button
              className={`dock-btn ${walkthroughRoute?.closed ? 'active' : ''}`}
              onClick={onWalkthroughClosedToggle}
              title={t('walk.loopTitle')}
              disabled={exportingVideo || wpCount < 2}
            >
              <Repeat size={12} />
            </button>
          </div>

          <div className="walk-row">
            <button
              className={`dock-btn ${walkthroughPlaying ? 'active' : ''}`}
              onClick={onWalkthroughPlayPause}
              disabled={exportingVideo || !hasCompiled}
              title={walkthroughPlaying ? t('walk.pauseTitle') : t('walk.playTitle')}
            >
              {walkthroughPlaying ? <Pause size={12} /> : <Play size={12} />}
              <span>{walkthroughPlaying ? t('walk.pause') : t('walk.play')}</span>
            </button>
            <button
              className="dock-btn"
              onClick={onWalkthroughStop}
              disabled={exportingVideo || !hasCompiled}
              title={t('walk.stopTitle')}
            >
              <Square size={11} />
            </button>

            <input
              type="range"
              className="walk-timeline-slider"
              min={0}
              max={Math.max(0.1, walkthroughDuration)}
              step={0.05}
              value={Math.min(walkthroughTime, Math.max(0.1, walkthroughDuration))}
              disabled={exportingVideo || !hasCompiled}
              onChange={(e) => onWalkthroughSeek(Number(e.target.value))}
              aria-label={t('walk.timelineAria')}
            />
            <span className="slice-readout">
              {hasCompiled
                ? `${walkthroughTime.toFixed(1)}/${walkthroughDuration.toFixed(1)}s`
                : t('walk.ptsShort', { count: wpCount })}
            </span>

            <div className="dock-sep" />

            <span className="walk-speed-label">{t('walk.speed')}</span>
            <input
              type="range"
              className="walk-speed-slider"
              min={0.5}
              max={15}
              step={0.5}
              value={Math.min(15, Math.max(0.5, curSpeed))}
              disabled={exportingVideo}
              onChange={(e) => onWalkthroughSpeedChange(Number(e.target.value))}
              aria-label={t('walk.speedAria')}
            />
            <span className="slice-readout">{curSpeed.toFixed(1)}m/s</span>

            <button
              className="dock-btn active-amber"
              onClick={onExportVideo}
              disabled={exportingVideo}
              title={t('walk.mp4Title')}
            >
              <Film size={12} />
              <span>
                {exportingVideo
                  ? videoProgress?.phase === 'encoding'
                    ? t('walk.encoding')
                    : t('walk.rendering', {
                        frame: videoProgress?.frame ?? 0,
                        total: videoProgress?.totalFrames ?? '?',
                      })
                  : t('walk.mp4')}
              </span>
            </button>
          </div>
        </div>
      )}

      {showDrawer && (
        <div className="slice-dock" role="group" aria-label={t('pbr.sliceAria')}>
          <span className="slice-title">{t('pbr.floorCut')}</span>
          {SLICE_PRESETS.map((p) => {
            const isActive =
              p.value === null
                ? sliceY === null
                : sliceY !== null && Math.abs(sliceY - p.value) < 0.12;
            return (
              <button
                key={p.label}
                className={`dock-btn ${isActive ? 'active' : ''}`}
                onClick={() => onSliceYChange(p.value)}
                title={
                  p.value === null
                    ? t('pbr.fullTitle')
                    : t('pbr.storyTitle', { story: p.label, elev: p.value.toFixed(1) })
                }
              >
                <span>{p.value === null ? t('pbr.full') : p.label}</span>
              </button>
            );
          })}
          <input
            type="range"
            className="slice-slider"
            min={1.6}
            max={sliderMax}
            step={0.2}
            value={sliceY ?? sliderMax}
            onChange={(e) => {
              const v = Number(e.target.value);
              onSliceYChange(v >= sliderMax - 0.05 ? null : v);
            }}
            aria-label={t('pbr.cutSliderAria')}
          />
          <span className="slice-readout">
            {sliceY === null ? t('pbr.fullBadge') : `${sliceY.toFixed(1)}m`}
          </span>
        </div>
      )}

      <div className="bottom-dock" role="toolbar" aria-label={t('pbr.controlsAria')}>
        {config.styles.map((s) => (
          <button
            key={s.id}
            className={`dock-btn ${style === s.id ? 'active' : ''}`}
            onClick={() => onStyleChange(s.id)}
          >
            <span>{tStyle(s.id, s.label)}</span>
          </button>
        ))}

        <div className="dock-sep" />

        {config.lightingOptions.map((l) => (
          <button
            key={l.id}
            className={`dock-btn ${lighting === l.id ? l.activeClass : ''}`}
            onClick={() => onLightingChange(l.id)}
            title={tLightingTitle(l.id, l.title)}
          >
            {renderIcon(l.icon)}
            <span>{tLighting(l.id, l.label)}</span>
          </button>
        ))}

        <div className="dock-sep" />

        <button
          className={`dock-btn ${postFX ? 'active' : ''}`}
          onClick={onTogglePostFX}
          title={t('pbr.gtaoTitle')}
        >
          <Sparkles size={13} />
          <span>{t('pbr.gtao')}</span>
        </button>

        <button
          className={`dock-btn ${toggleA ? 'active' : ''}`}
          onClick={onToggleA}
          title={t('pbr.terraceTitle')}
        >
          <Layers size={13} />
          <span>{t('pbr.terrace')}</span>
        </button>

        <button
          className={`dock-btn ${toggleB ? 'active' : ''}`}
          onClick={onToggleB}
          title={t('pbr.awningsTitle')}
        >
          <SlidersHorizontal size={13} />
          <span>{t('pbr.awnings')}</span>
        </button>

        <div className="dock-sep" />

        <button
          className={`dock-btn ${sliceY !== null ? 'active' : ''}`}
          onClick={() => {
            if (sliceY !== null) {
              onSliceYChange(null);
              setSliceOpen(false);
            } else {
              onSliceYChange(7.2);
              setSliceOpen(true);
            }
          }}
          title={t('pbr.cutawayTitle')}
        >
          <Scissors size={13} />
          <span>{sliceY === null ? t('pbr.cutaway') : t('pbr.cutPrefix', { elev: sliceY.toFixed(1) })}</span>
        </button>

        <button
          className={`dock-btn ${walkthroughOpen || walkthroughPlaying ? 'active' : ''}`}
          onClick={onToggleWalkthroughOpen}
          title={t('pbr.walkTitle')}
        >
          <Route size={13} />
          <span>{t('pbr.walk')}</span>
        </button>
      </div>
    </div>
  );
};
