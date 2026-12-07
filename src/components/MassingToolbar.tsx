import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpFromLine,
  Box,
  Building2,
  Check,
  FlipVertical2,
  LandPlot,
  Layers,
  Magnet,
  Minus,
  Move,
  Plus,
  Redo2,
  RotateCw,
  Route,
  Scissors,
  Sparkles,
  SquareDashed,
  Trash2,
  Undo2,
} from 'lucide-react';
import {
  FrontDir,
  InteriorType,
  MassingBox,
  MassingFace,
  MassingScaleConfig,
  PlacementConfig,
  PlacementHoverInfo,
  SplitAxis,
  StyleKey,
  StyleOption,
  ToolMode,
} from '../core/types';
import { TranslationKey, useI18n } from '../i18n';

const FRONT_DIR_OPTIONS: FrontDir[] = ['+z', '-z', '+x', '-x'];

const STORY_OPTIONS: { stories: number; height: number; label: string }[] = [
  { stories: 1, height: 3.8, label: '1F' },
  { stories: 2, height: 7.2, label: '2F' },
  { stories: 3, height: 10.6, label: '3F' },
  { stories: 4, height: 14.0, label: '4F' },
];

const INTERIOR_OPTIONS: InteriorType[] = [
  'cafe',
  'bookstore',
  'boutique',
  'food_court',
  'gallery',
  'office',
];

interface MassingToolbarProps {
  scale: MassingScaleConfig;
  styles: StyleOption[];
  globalStyle: StyleKey;
  toolMode: ToolMode;
  splitAxis: SplitAxis;
  floorSnap: boolean;
  canUndo: boolean;
  canRedo: boolean;
  selectedFace: MassingFace | null;
  selectedBox: MassingBox | null;
  selectedLotBoxCount: number;
  moveWholeLot: boolean;
  transformError: string | null;
  canDeleteBox: boolean;
  walkthroughCount?: number;
  walkthroughEyeHeight?: number;
  placementConfig: PlacementConfig;
  placementHover: PlacementHoverInfo | null;
  placementError: string | null;
  onToolChange: (tool: ToolMode) => void;
  onSplitAxisChange: (axis: SplitAxis) => void;
  onToggleFloorSnap: () => void;
  onToggleMoveWholeLot: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onResetBox: () => void;
  onQuickExtrude: (distance: number, insetMargin?: number) => void;
  onQuickSplit: () => void;
  onQuickInset: () => void;
  onDeleteSelectedBox: () => void;
  onNudgeSelected: (dx: number, dz: number) => void;
  onRotateSelected: (degrees: 90 | 180 | 270 | -90) => void;
  onUpdateSelectedMeta: (patch: {
    style?: string | null;
    interiorType?: InteriorType | null;
    frontDir?: FrontDir | null;
    signText?: string | null;
  }) => void;
  onPlacementConfigChange: (patch: Partial<PlacementConfig>) => void;
  onRotatePlacement: () => void;
  onAutoPlace: () => void;
  onPopWaypoint?: () => void;
  onClearWalkthrough?: () => void;
}

const DimNumberInput: React.FC<{
  value: number;
  min: number;
  max: number;
  ariaLabel: string;
  onCommit: (next: number) => void;
}> = ({ value, min, max, ariaLabel, onCommit }) => {
  const [text, setText] = useState(String(value));

  useEffect(() => {
    setText(String(value));
  }, [value]);

  const clampVal = (n: number) => Math.max(min, Math.min(max, Math.round(n * 2) / 2));

  return (
    <input
      type="number"
      className="placement-num"
      min={min}
      max={max}
      step={1}
      aria-label={ariaLabel}
      value={text}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        const parsed = Number(raw);
        if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= min && parsed <= max) {
          onCommit(clampVal(parsed));
        }
      }}
      onBlur={() => {
        const parsed = Number(text);
        if (!Number.isFinite(parsed) || text.trim() === '') {
          setText(String(value));
        } else {
          const clamped = clampVal(parsed);
          setText(String(clamped));
          if (clamped !== value) onCommit(clamped);
        }
      }}
    />
  );
};

export const MassingToolbar: React.FC<MassingToolbarProps> = ({
  scale,
  styles,
  globalStyle,
  toolMode,
  splitAxis,
  floorSnap,
  canUndo,
  canRedo,
  selectedFace,
  selectedBox,
  selectedLotBoxCount,
  moveWholeLot,
  transformError,
  canDeleteBox,
  walkthroughCount = 0,
  walkthroughEyeHeight = 1.65,
  placementConfig,
  placementHover,
  placementError,
  onToolChange,
  onSplitAxisChange,
  onToggleFloorSnap,
  onToggleMoveWholeLot,
  onUndo,
  onRedo,
  onResetBox,
  onQuickExtrude,
  onQuickSplit,
  onQuickInset,
  onDeleteSelectedBox,
  onNudgeSelected,
  onRotateSelected,
  onUpdateSelectedMeta,
  onPlacementConfigChange,
  onRotatePlacement,
  onAutoPlace,
  onPopWaypoint,
  onClearWalkthrough,
}) => {
  const { t, tDir, tScaleStep, tStyle } = useI18n();
  const [signDraft, setSignDraft] = useState(selectedBox?.signText ?? '');

  useEffect(() => {
    setSignDraft(selectedBox?.signText ?? '');
  }, [selectedBox?.id, selectedBox?.signText]);

  const commitSignDraft = () => {
    if (!selectedBox) return;
    const trimmed = signDraft.trim().slice(0, 48);
    const current = selectedBox.signText ?? '';
    if (trimmed !== current) {
      onUpdateSelectedMeta({ signText: trimmed || null });
    }
  };

  const isVerticalFace =
    selectedFace !== null && (selectedFace.dir === '+y' || selectedFace.dir === '-y');
  const stepDist = isVerticalFace ? scale.verticalSnap : scale.sideStepOut;
  const stepLabel = tScaleStep(isVerticalFace ? scale.verticalStepLabel : scale.sideStepLabel);

  const selectedKind = selectedBox?.kind ?? 'building';
  const isPadSelected = selectedKind === 'road' || selectedKind === 'plaza';
  const isPadVertical = isPadSelected && isVerticalFace;
  const isPlacing = toolMode === 'place_building' || toolMode === 'place_road';

  const kindKey = (
    selectedKind === 'mall' || selectedKind === 'road' || selectedKind === 'plaza'
      ? `kind.${selectedKind}`
      : 'kind.building'
  ) as TranslationKey;
  const selectedStyleOpt = selectedBox?.style
    ? styles.find((s) => s.id === selectedBox.style)
    : undefined;
  const boxBadgeText = selectedStyleOpt
    ? `${t(kindKey)} · ${tStyle(selectedStyleOpt.id, selectedStyleOpt.label)}`
    : t(kindKey);

  return (
    <div className="left-dock-stack">
      {selectedFace && toolMode !== 'path' && !isPlacing && (
        <div className="face-inspector">
          <div className="face-inspector-top">
            <span className="face-inspector-title">
              <Box size={13} strokeWidth={1.8} />
              <span>{tDir(selectedFace.dir)}</span>
              {selectedBox && <span className="box-kind-badge">{boxBadgeText}</span>}
              {selectedLotBoxCount > 1 && (
                <button
                  type="button"
                  className={`scope-chip ${moveWholeLot ? '' : 'single'}`}
                  onClick={onToggleMoveWholeLot}
                >
                  {moveWholeLot
                    ? t('cad.scopeLot', { count: selectedLotBoxCount })
                    : t('cad.scopeBox')}
                </button>
              )}
            </span>
            <span className="face-inspector-dims">
              {selectedFace.width.toFixed(2)}m × {selectedFace.height.toFixed(2)}m
            </span>
          </div>

          <div className="face-quick-actions">
            {!isPadSelected && selectedFace.dir === '-y' && selectedFace.plane > 0.05 && (
              <button
                className="quick-btn primary"
                onClick={() => onQuickExtrude(selectedFace.plane, 0)}
                title={t('cad.dropToGroundTitle')}
              >
                <ArrowDownToLine size={12} />
                <span>{t('cad.dropToGround')}</span>
              </button>
            )}
            {!isPadVertical && (
              <button
                className="quick-btn primary"
                onClick={() => onQuickExtrude(stepDist, 0)}
                title={t('cad.extrudeOutTitle')}
              >
                <Plus size={12} />
                <span>{stepLabel}</span>
              </button>
            )}
            {!isPadSelected && (
              <button
                className="quick-btn violet"
                onClick={() => onQuickExtrude(stepDist, scale.defaultInset)}
                title={t('cad.setbackPlusTitle')}
              >
                <Layers size={12} />
                <span>{t('cad.setbackPlus')}</span>
              </button>
            )}
            {!isPadVertical && (
              <button className="quick-btn" onClick={onQuickSplit} title={t('cad.splitHalfTitle')}>
                <Scissors size={12} />
                <span>{t('cad.splitHalf')}</span>
              </button>
            )}
            {!isPadVertical && (
              <button className="quick-btn" onClick={onQuickInset} title={t('cad.insetTitle')}>
                <SquareDashed size={12} />
                <span>{t('cad.inset')}</span>
              </button>
            )}
            {!isPadSelected && (
              <button
                className="quick-btn danger"
                onClick={() => onQuickExtrude(-stepDist * 0.75, 0)}
                title={t('cad.carveTitle')}
              >
                <Minus size={12} />
                <span>{t('cad.carve')}</span>
              </button>
            )}
            {canDeleteBox && (
              <button
                className="quick-btn danger"
                onClick={onDeleteSelectedBox}
                title={t('cad.deleteBoxTitle')}
              >
                <Trash2 size={12} />
                <span>{t('cad.deleteBox')}</span>
              </button>
            )}
          </div>

          {selectedBox && (
            <div className="inspector-transform-row">
              <button
                type="button"
                className={`quick-btn ${toolMode === 'move' ? 'primary' : ''}`}
                onClick={() => onToolChange(toolMode === 'move' ? 'extrude' : 'move')}
                title={t('cad.moveTitle')}
              >
                <Move size={11} />
                <span>{t('cad.move')}</span>
              </button>

              <div className="nudge-group">
                <button
                  type="button"
                  className="nudge-btn"
                  data-nudge="west"
                  onClick={(e) => onNudgeSelected(e.shiftKey ? -0.5 : -1, 0)}
                  title={t('cad.nudgeTitle', { dir: '-X' })}
                  aria-label="Nudge -X"
                >
                  <ArrowLeft size={11} />
                </button>
                <button
                  type="button"
                  className="nudge-btn"
                  data-nudge="north"
                  onClick={(e) => onNudgeSelected(0, e.shiftKey ? -0.5 : -1)}
                  title={t('cad.nudgeTitle', { dir: '-Z' })}
                  aria-label="Nudge -Z"
                >
                  <ArrowUp size={11} />
                </button>
                <button
                  type="button"
                  className="nudge-btn"
                  data-nudge="south"
                  onClick={(e) => onNudgeSelected(0, e.shiftKey ? 0.5 : 1)}
                  title={t('cad.nudgeTitle', { dir: '+Z' })}
                  aria-label="Nudge +Z"
                >
                  <ArrowDown size={11} />
                </button>
                <button
                  type="button"
                  className="nudge-btn"
                  data-nudge="east"
                  onClick={(e) => onNudgeSelected(e.shiftKey ? 0.5 : 1, 0)}
                  title={t('cad.nudgeTitle', { dir: '+X' })}
                  aria-label="Nudge +X"
                >
                  <ArrowRight size={11} />
                </button>
              </div>

              <button
                type="button"
                className="quick-btn"
                data-action="rotate-90"
                onClick={() => onRotateSelected(90)}
                title={t('cad.rotate90Title')}
              >
                <RotateCw size={11} />
                <span>{t('cad.rotate90')}</span>
              </button>

              {!isPadSelected && (
                <button
                  type="button"
                  className="quick-btn"
                  data-action="flip-180"
                  onClick={() => onRotateSelected(180)}
                  title={t('cad.flip180Title')}
                >
                  <FlipVertical2 size={11} />
                  <span>{t('cad.flip180')}</span>
                </button>
              )}
            </div>
          )}

          {selectedBox && selectedKind !== 'road' && (
            <div className="inspector-meta-row">
              <label className="placement-field">
                <span className="placement-label">{t('place.style')}</span>
                <select
                  className="placement-select"
                  data-meta="style"
                  value={selectedBox.style ?? globalStyle}
                  onChange={(e) => onUpdateSelectedMeta({ style: e.target.value })}
                >
                  {styles.map((s) => (
                    <option key={s.id} value={s.id}>
                      {tStyle(s.id, s.label)}
                    </option>
                  ))}
                </select>
              </label>

              {!isPadSelected && (
                <>
                  <label className="placement-field">
                    <span className="placement-label">{t('place.interior')}</span>
                    <select
                      className="placement-select"
                      data-meta="interiorType"
                      value={selectedBox.interiorType ?? 'cafe'}
                      onChange={(e) =>
                        onUpdateSelectedMeta({ interiorType: e.target.value as InteriorType })
                      }
                    >
                      {INTERIOR_OPTIONS.map((it) => (
                        <option key={it} value={it}>
                          {t(`interior.${it}` as TranslationKey)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="placement-field">
                    <span className="placement-label">{t('cad.frontDir')}</span>
                    <select
                      className="placement-select"
                      data-meta="frontDir"
                      value={selectedBox.frontDir ?? '+z'}
                      onChange={(e) =>
                        onUpdateSelectedMeta({ frontDir: e.target.value as FrontDir })
                      }
                    >
                      {FRONT_DIR_OPTIONS.map((fd) => (
                        <option key={fd} value={fd}>
                          {t(`front.${fd}` as TranslationKey)}
                        </option>
                      ))}
                    </select>
                  </label>

                  <input
                    type="text"
                    className="placement-input"
                    data-meta="signText"
                    maxLength={48}
                    value={signDraft}
                    placeholder={t('place.signPlaceholder')}
                    aria-label={t('cad.signLabel')}
                    onChange={(e) => setSignDraft(e.target.value)}
                    onBlur={commitSignDraft}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      } else if (e.key === 'Escape') {
                        setSignDraft(selectedBox.signText ?? '');
                        e.currentTarget.blur();
                      }
                    }}
                  />
                </>
              )}
            </div>
          )}

          {transformError ? (
            <div className="inspector-error">{transformError}</div>
          ) : (
            <div className="face-hint">
              {toolMode === 'move'
                ? t('cad.moveHint')
                : t('cad.dragHint', { fineSnap: scale.fineSnap })}
            </div>
          )}
        </div>
      )}

      {toolMode === 'split' && (
        <div className="split-subbar">
          {(['auto', 'u', 'v', 'grid'] as SplitAxis[]).map((axis) => (
            <button
              key={axis}
              className={`sub-chip ${splitAxis === axis ? 'active' : ''}`}
              onClick={() => onSplitAxisChange(axis)}
            >
              {axis === 'auto'
                ? t('cad.autoCut')
                : axis === 'u'
                  ? t('cad.cutU')
                  : axis === 'v'
                    ? t('cad.cutV')
                    : t('cad.grid2x2')}
            </button>
          ))}
        </div>
      )}

      {toolMode === 'path' && (
        <div className="split-subbar">
          <span className="path-hint-text">
            {t('cad.pathHint', {
              count: walkthroughCount,
              eye: walkthroughEyeHeight.toFixed(1),
            })}
          </span>
          {walkthroughCount > 0 && onPopWaypoint && (
            <button className="sub-chip" onClick={onPopWaypoint} title={t('cad.popTitle')}>
              {t('cad.pop')}
            </button>
          )}
          {walkthroughCount > 0 && onClearWalkthrough && (
            <button className="sub-chip" onClick={onClearWalkthrough} title={t('cad.clearPathTitle')}>
              <Trash2 size={11} />
            </button>
          )}
        </div>
      )}

      {toolMode === 'move' && !selectedFace && (
        <div className="split-subbar">
          <span className="path-hint-text">{t('cad.moveHint')}</span>
        </div>
      )}

      {isPlacing && (
        <div
          className="placement-drawer"
          role="region"
          aria-label={toolMode === 'place_building' ? t('place.buildingTitle') : t('place.roadTitle')}
        >
          <div className="placement-row">
            {toolMode === 'place_building' ? (
              <>
                <label className="placement-field">
                  <span className="placement-label">{t('place.style')}</span>
                  <select
                    className="placement-select"
                    value={placementConfig.style}
                    onChange={(e) =>
                      onPlacementConfigChange({ style: e.target.value as PlacementConfig['style'] })
                    }
                  >
                    {styles.map((s) => (
                      <option key={s.id} value={s.id}>
                        {tStyle(s.id, s.label)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="placement-field">
                  <span className="placement-label">{t('place.interior')}</span>
                  <select
                    className="placement-select"
                    value={placementConfig.interiorType}
                    onChange={(e) =>
                      onPlacementConfigChange({ interiorType: e.target.value as InteriorType })
                    }
                  >
                    {INTERIOR_OPTIONS.map((it) => (
                      <option key={it} value={it}>
                        {t(`interior.${it}` as TranslationKey)}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="placement-field">
                  <span className="placement-label">{t('place.stories')}</span>
                  <div className="placement-chips">
                    {STORY_OPTIONS.map((opt) => (
                      <button
                        key={opt.stories}
                        type="button"
                        className={`sub-chip ${Math.abs(placementConfig.height - opt.height) < 0.2 ? 'active' : ''}`}
                        onClick={() => onPlacementConfigChange({ height: opt.height })}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="placement-field">
                  <span className="placement-label">{t('place.width')}</span>
                  <DimNumberInput
                    value={placementConfig.width}
                    min={2}
                    max={40}
                    ariaLabel={t('place.width')}
                    onCommit={(w) => onPlacementConfigChange({ width: w })}
                  />
                </label>

                <label className="placement-field">
                  <span className="placement-label">{t('place.depth')}</span>
                  <DimNumberInput
                    value={placementConfig.depth}
                    min={2}
                    max={40}
                    ariaLabel={t('place.depth')}
                    onCommit={(d) => onPlacementConfigChange({ depth: d })}
                  />
                </label>

                <input
                  type="text"
                  className="placement-input"
                  maxLength={32}
                  value={placementConfig.signText}
                  placeholder={t('place.signPlaceholder')}
                  aria-label={t('place.signPlaceholder')}
                  onChange={(e) => onPlacementConfigChange({ signText: e.target.value })}
                />
              </>
            ) : (
              <>
                <div className="placement-chips">
                  <button
                    type="button"
                    className={`sub-chip ${placementConfig.kind === 'road' ? 'active' : ''}`}
                    onClick={() =>
                      onPlacementConfigChange({
                        kind: 'road',
                        width: placementConfig.kind === 'road' ? placementConfig.width : 20,
                        depth: placementConfig.kind === 'road' ? placementConfig.depth : 8,
                        height: 0.14,
                      })
                    }
                  >
                    {t('place.surfaceRoad')}
                  </button>
                  <button
                    type="button"
                    className={`sub-chip ${placementConfig.kind === 'plaza' ? 'active' : ''}`}
                    onClick={() =>
                      onPlacementConfigChange({
                        kind: 'plaza',
                        width: placementConfig.kind === 'plaza' ? placementConfig.width : 10,
                        depth: placementConfig.kind === 'plaza' ? placementConfig.depth : 10,
                        height: 0.14,
                      })
                    }
                  >
                    {t('place.surfacePlaza')}
                  </button>
                </div>

                <label className="placement-field">
                  <span className="placement-label">{t('place.width')}</span>
                  <DimNumberInput
                    value={placementConfig.width}
                    min={2}
                    max={80}
                    ariaLabel={t('place.width')}
                    onCommit={(w) => onPlacementConfigChange({ width: w })}
                  />
                </label>

                <label className="placement-field">
                  <span className="placement-label">{t('place.depth')}</span>
                  <DimNumberInput
                    value={placementConfig.depth}
                    min={2}
                    max={80}
                    ariaLabel={t('place.depth')}
                    onCommit={(d) => onPlacementConfigChange({ depth: d })}
                  />
                </label>
              </>
            )}
          </div>

          <div className="placement-row placement-row-bottom">
            <span
              className={`placement-hint ${
                placementError || (placementHover && !placementHover.valid) ? 'error' : ''
              }`}
            >
              {placementError
                ? placementError
                : placementHover && !placementHover.valid
                  ? placementHover.reason === 'bounds'
                    ? t('place.boundsWarn')
                    : t('place.overlapWarn')
                  : placementHover
                    ? `X ${placementHover.min[0]}~${placementHover.max[0]}m · Z ${placementHover.min[2]}~${placementHover.max[2]}m · H ${placementHover.max[1]}m`
                    : toolMode === 'place_building'
                      ? t('place.hintBuilding')
                      : t('place.hintRoad')}
            </span>

            <div className="placement-actions">
              <button
                type="button"
                className="sub-chip with-icon"
                onClick={onRotatePlacement}
                title={t('place.rotateTitle')}
              >
                <RotateCw size={11} />
                <span>{t('place.rotate')}</span>
                <span className="kbd-hint">Q</span>
              </button>
              <button
                type="button"
                className="sub-chip with-icon active"
                onClick={onAutoPlace}
                title={t('place.autoPlaceTitle')}
              >
                <Sparkles size={11} />
                <span>{t('place.autoPlace')}</span>
              </button>
              <button
                type="button"
                className="sub-chip with-icon"
                onClick={() => onToolChange('extrude')}
              >
                <Check size={11} />
                <span>{t('place.done')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="bottom-dock" role="toolbar" aria-label={t('cad.toolbarAria')}>
        <button className={`dock-btn ${toolMode === 'extrude' ? 'active' : ''}`} onClick={() => onToolChange('extrude')}>
          <ArrowUpFromLine size={13} />
          <span>{t('cad.extrude')}</span>
          <span className="kbd-hint">E</span>
        </button>
        <button className={`dock-btn ${toolMode === 'setback' ? 'active-violet' : ''}`} onClick={() => onToolChange('setback')}>
          <Layers size={13} />
          <span>{t('cad.setback')}</span>
          <span className="kbd-hint">S</span>
        </button>
        <button className={`dock-btn ${toolMode === 'split' ? 'active-amber' : ''}`} onClick={() => onToolChange('split')}>
          <Scissors size={13} />
          <span>{t('cad.split')}</span>
          <span className="kbd-hint">K</span>
        </button>
        <button className={`dock-btn ${toolMode === 'inset' ? 'active' : ''}`} onClick={() => onToolChange('inset')}>
          <SquareDashed size={13} />
          <span>{t('cad.inset')}</span>
          <span className="kbd-hint">I</span>
        </button>
        <button
          data-tool="move"
          className={`dock-btn ${toolMode === 'move' ? 'active-indigo' : ''}`}
          onClick={() => onToolChange(toolMode === 'move' ? 'extrude' : 'move')}
          title={t('cad.moveTitle')}
        >
          <Move size={13} />
          <span>{t('cad.move')}</span>
          <span className="kbd-hint">M</span>
        </button>
        <button className={`dock-btn ${toolMode === 'path' ? 'active' : ''}`} onClick={() => onToolChange('path')} title={t('cad.pathTitle')}>
          <Route size={13} />
          <span>{t('cad.path')}</span>
          <span className="kbd-hint">P</span>
        </button>

        <div className="dock-sep" />

        <button
          data-tool="place_building"
          className={`dock-btn ${toolMode === 'place_building' ? 'active-emerald' : ''}`}
          onClick={() => onToolChange('place_building')}
          title={t('cad.addBuildingTitle')}
        >
          <Building2 size={13} />
          <span>{t('cad.addBuilding')}</span>
          <span className="kbd-hint">B</span>
        </button>
        <button
          data-tool="place_road"
          className={`dock-btn ${toolMode === 'place_road' ? 'active-sky' : ''}`}
          onClick={() => onToolChange('place_road')}
          title={t('cad.addRoadTitle')}
        >
          <LandPlot size={13} />
          <span>{t('cad.addRoad')}</span>
          <span className="kbd-hint">R</span>
        </button>

        <div className="dock-sep" />

        <button className={`dock-btn ${floorSnap ? 'active' : ''}`} onClick={onToggleFloorSnap}>
          <Magnet size={13} />
          <span>{floorSnap ? tScaleStep(scale.snapLabel) : t('cad.freeSnap', { fineSnap: scale.fineSnap })}</span>
        </button>

        <div className="dock-sep" />

        <button className="dock-btn" onClick={onUndo} disabled={!canUndo} title={t('cad.undoTitle')}>
          <Undo2 size={13} />
        </button>
        <button className="dock-btn" onClick={onRedo} disabled={!canRedo} title={t('cad.redoTitle')}>
          <Redo2 size={13} />
        </button>
        <button className="dock-btn" onClick={onResetBox} title={t('cad.resetTitle')}>
          <Box size={13} />
          <span>{t('cad.reset')}</span>
        </button>
      </div>
    </div>
  );
};
