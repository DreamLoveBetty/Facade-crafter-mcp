import React from 'react';
import { Boxes, Link2, Unlink2, RotateCcw, Download, Camera, Globe } from 'lucide-react';
import { MetricItem, ProjectConfig } from '../core/types';
import { LOCALE_OPTIONS, Locale, useI18n } from '../i18n';

interface TopBarProps {
  config: ProjectConfig;
  activePreset: string | null;
  metrics: MetricItem[];
  cameraSync: boolean;
  bridgeConnected: boolean;
  exportingGlb: boolean;
  onSelectPreset: (presetId: string) => void;
  onToggleCameraSync: () => void;
  onResetCamera: () => void;
  onQuickScreenshot: () => void;
  onExportGLB: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  config,
  activePreset,
  metrics,
  cameraSync,
  bridgeConnected,
  exportingGlb,
  onSelectPreset,
  onToggleCameraSync,
  onResetCamera,
  onQuickScreenshot,
  onExportGLB,
}) => {
  const { locale, setLocale, t, tPreset, tMetric } = useI18n();

  return (
    <header className="top-bar">
      <div className="brand">
        <div className="brand-mark">
          <Boxes size={16} />
        </div>
        <span className="brand-title">{config.name}</span>
        <span className="brand-sub">{t('app.subtitle')}</span>
      </div>

      <div className="preset-group" role="group" aria-label={t('top.presetsAria')}>
        {config.presets.map((p) => (
          <button
            key={p.id}
            className={`preset-btn ${activePreset === p.id ? 'active' : ''}`}
            onClick={() => onSelectPreset(p.id)}
          >
            {tPreset(p.id, p.label)}
          </button>
        ))}
      </div>

      <div className="stats-strip" aria-label={t('top.metricsAria')}>
        {metrics.map((m, idx) => (
          <React.Fragment key={m.label}>
            {idx > 0 && <div className="stat-divider" />}
            <div className="stat-item">
              <span className="stat-label">{tMetric(m.label)}</span>
              <span className="stat-value">{m.value}</span>
            </div>
          </React.Fragment>
        ))}
      </div>

      <div className="header-actions">
        <label className="lang-pill" title={t('top.language')}>
          <Globe size={13} />
          <select
            className="lang-select"
            value={locale}
            onChange={(e) => setLocale(e.target.value as Locale)}
            aria-label={t('top.language')}
          >
            {LOCALE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <div
          className={`bridge-pill ${bridgeConnected ? 'online' : 'offline'}`}
          title={bridgeConnected ? t('top.mcpOnline') : t('top.mcpOffline')}
        >
          <span className="bridge-dot" />
          <span>MCP</span>
        </div>
        <button
          className={`icon-pill-btn ${cameraSync ? 'active' : ''}`}
          onClick={onToggleCameraSync}
          title={t('top.syncTitle')}
        >
          {cameraSync ? <Link2 size={14} /> : <Unlink2 size={14} />}
          <span>{t('top.syncViews')}</span>
        </button>
        <button
          className="icon-pill-btn"
          onClick={onResetCamera}
          title={t('top.resetCamTitle')}
        >
          <RotateCcw size={13} />
          <span>{t('top.resetCam')}</span>
        </button>
        <button
          className="icon-pill-btn"
          onClick={onQuickScreenshot}
          title={t('top.pngTitle')}
        >
          <Camera size={13} />
          <span>{t('top.png')}</span>
        </button>
        <button
          className="icon-pill-btn"
          onClick={onExportGLB}
          disabled={exportingGlb}
          title={t('top.glbTitle')}
        >
          <Download size={13} />
          <span>{exportingGlb ? t('top.glbExporting') : t('top.glb')}</span>
        </button>
      </div>
    </header>
  );
};
