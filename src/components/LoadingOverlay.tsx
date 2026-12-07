import React, { useEffect, useState } from 'react';
import { Boxes, Check, Loader2 } from 'lucide-react';
import { StudioLoadSnapshot } from '../viewports/WebGPUStudioViewport';
import { useI18n } from '../i18n';

interface LoadingOverlayProps {
  title: string;
  subtitle: string;
  massingReady: boolean;
  snapshot: StudioLoadSnapshot;
}

export const LoadingOverlay: React.FC<LoadingOverlayProps> = ({
  title,
  subtitle,
  massingReady,
  snapshot,
}) => {
  const gpuDone = massingReady && snapshot.gpuReady;
  const texturesDone =
    snapshot.texturesTotal > 0 && snapshot.texturesLoaded >= snapshot.texturesTotal;
  const hdrisDone = snapshot.hdrisTotal > 0 && snapshot.hdrisLoaded >= snapshot.hdrisTotal;
  const allReady = gpuDone && texturesDone && hdrisDone && snapshot.warmedUp;

  const gpuFrac = (massingReady ? 0.5 : 0) + (snapshot.gpuReady ? 0.5 : 0);
  const texFrac =
    snapshot.texturesTotal > 0
      ? Math.min(1, snapshot.texturesLoaded / snapshot.texturesTotal)
      : 0;
  const hdriFrac =
    snapshot.hdrisTotal > 0 ? Math.min(1, snapshot.hdrisLoaded / snapshot.hdrisTotal) : 0;
  const warmupFrac = snapshot.warmedUp ? 1 : 0;

  const progress = Math.round(
    gpuFrac * 15 + texFrac * 50 + hdriFrac * 30 + warmupFrac * 5
  );

  const { t } = useI18n();
  const [fading, setFading] = useState(false);
  const [unmounted, setUnmounted] = useState(false);

  useEffect(() => {
    if (!allReady) return;
    const t1 = window.setTimeout(() => setFading(true), 180);
    const t2 = window.setTimeout(() => setUnmounted(true), 640);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [allReady]);

  if (unmounted) return null;

  const statusLabel = allReady
    ? t('load.ready')
    : !gpuDone
    ? t('load.init')
    : !texturesDone
    ? t('load.materialsCount', { loaded: snapshot.texturesLoaded, total: snapshot.texturesTotal })
    : !hdrisDone
    ? t('load.lightingCount', { loaded: snapshot.hdrisLoaded, total: snapshot.hdrisTotal })
    : t('load.preparing');

  return (
    <div
      className={`loader-overlay ${fading ? 'fading' : ''}`}
      role="status"
      aria-live="polite"
      aria-label={t('load.ariaLabel', { title })}
    >
      <div className="loader-card">
        <div className="loader-header">
          <div className="loader-logo">
            <Boxes size={18} strokeWidth={1.8} />
          </div>
          <div className="loader-brand-copy">
            <div className="loader-title">{title}</div>
            <div className="loader-subtitle">{subtitle}</div>
          </div>
        </div>

        <div className="loader-bar-wrap">
          <div className="loader-track">
            <div className="loader-fill" style={{ width: `${progress}%` }} />
          </div>
          <div className="loader-bar-meta">
            <span className="loader-status-text">{statusLabel}</span>
            <span className="loader-percent">{progress}%</span>
          </div>
        </div>

        <div className="loader-steps">
          <div className={`loader-step ${gpuDone ? 'done' : 'active'}`}>
            <span className="loader-step-icon">
              {gpuDone ? <Check size={11} strokeWidth={2.2} /> : <Loader2 size={11} className="spin" />}
            </span>
            <span className="loader-step-label">{snapshot.gpuBackend ?? t('load.engine')}</span>
          </div>

          <div className={`loader-step ${texturesDone ? 'done' : gpuDone ? 'active' : ''}`}>
            <span className="loader-step-icon">
              {texturesDone ? <Check size={11} strokeWidth={2.2} /> : <Loader2 size={11} className="spin" />}
            </span>
            <span className="loader-step-label">
              {t('load.materialsStep', { loaded: snapshot.texturesLoaded, total: snapshot.texturesTotal })}
            </span>
          </div>

          <div className={`loader-step ${hdrisDone ? 'done' : texturesDone ? 'active' : ''}`}>
            <span className="loader-step-icon">
              {hdrisDone ? <Check size={11} strokeWidth={2.2} /> : <Loader2 size={11} className="spin" />}
            </span>
            <span className="loader-step-label">
              {t('load.lightingStep', { loaded: snapshot.hdrisLoaded, total: snapshot.hdrisTotal })}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
