import { tr } from '../i18n';
import { useLocale } from '../i18n/react';
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { BACKGROUNDS, resolveBackgroundPaint } from '../lib/background';
import { confirmDialog } from '../lib/confirm';
import { focusDialogOpener } from '../lib/dialogFocus';
import { nativePackPicker, withNativePackFiles } from '../lib/packPicker';
import { useBackground } from '../state/background';
import { useStore } from '../state/store';
import { Icon } from './Icon';
import { resolveEffectiveDark, useBackgroundAppearance } from './WorkspaceBackground';
import './BackgroundSettings.css';

function stripNamePrefix(name: string, message: string): string {
  const prefix = `${name}:`;
  return message.startsWith(prefix) ? message.slice(prefix.length).trim() : message;
}

function formatMegabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 10) return mb.toFixed(0);
  if (mb > 0 && mb < 0.1) return '0.1';
  return mb.toFixed(1);
}

/** Range slider styled like the other settings sliders (filled track up to the value). */
function Slider({
  label,
  value,
  min,
  max,
  disabled,
  help,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  help?: string;
  onChange: (value: number) => void;
}) {
  useLocale();
  const helpId = useId();
  const fill = `${Math.round(((value - min) / (max - min)) * 100)}%`;
  return (
    <div className="background-slider-group">
      <label className="field range-field background-slider">
        <span className="range-head">
          <span>{label}</span>
          <b>{value}%</b>
        </span>
        <input
          className="cute-range"
          aria-label={label}
          aria-valuetext={`${value}%`}
          aria-describedby={help ? helpId : undefined}
          type="range"
          min={min}
          max={max}
          value={value}
          disabled={disabled}
          style={{ '--fill': fill } as CSSProperties}
          onChange={event => onChange(+event.target.value)}
        />
      </label>
      {help && <small id={helpId} className="muted">{help}</small>}
    </div>
  );
}

export function BackgroundSettings() {
  useLocale();
  const {
    prefs,
    url,
    gallery,
    activeImageId,
    thumbnails,
    totalBytes,
    maxImages,
    maxTotalBytes,
    ready,
    readable,
    busy,
    error,
    change,
    selectImage,
    upload,
    removeImage,
    reset,
    reload,
  } = useBackground();
  const { state, dark } = useStore();
  const appearance = useBackgroundAppearance();
  const effectiveDark = resolveEffectiveDark(dark, state.settings.textColor);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const activeError = pickerError || error;
  const controlsDisabled = !ready || !readable || busy || picking;
  const hasImages = gallery.length > 0 || Boolean(url);
  const atLimit = gallery.length >= maxImages;
  const activeMeta = gallery.find(item => item.id === activeImageId) ?? gallery[0];
  const activePreset = BACKGROUNDS.find(item => item.id === prefs.preset);
  const previewLabel = prefs.preset === 'image' && hasImages
    ? (activeMeta?.name || tr("내 이미지"))
    : (activePreset?.name ?? tr("기본"));
  const previewStatus = prefs.preset === 'image' && hasImages
    ? tr("선명도 {0}% · 음영 {1}%", prefs.imageStrength, prefs.shade ?? 60)
    : prefs.preset === 'default'
      ? tr("기본 테마")
      : tr("밝기 {0}%", prefs.brightness);
  const maxMb = Math.round(maxTotalBytes / (1024 * 1024));

  const openPicker = () => {
    if (controlsDisabled || atLimit) return;
    setPickerError(null);
    if (!nativePackPicker) {
      fileRef.current?.click();
      return;
    }
    setPicking(true);
    void withNativePackFiles('background', async sources => {
      const failures: Array<{ name: string; reason: string }> = [];
      let added = 0;
      for (const source of sources) {
        if (!alive.current) break;
        let file: File;
        try {
          file = await source.read();
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : tr("이미지를 준비하지 못했어요.");
          failures.push({ name: source.name, reason: stripNamePrefix(source.name, message) });
          continue;
        }
        const res = await upload(file);
        added += res.added;
        for (const item of res.failures) {
          failures.push({ name: item.name, reason: stripNamePrefix(item.name, item.reason) });
        }
      }
      if (alive.current && failures.length > 0) {
        if (sources.length === 1) {
          setPickerError(failures[0].reason);
        } else {
          const detail = failures.map(item => `${item.name} (${item.reason})`).join(', ');
          setPickerError(
            added > 0
              ? tr("{0}장을 추가했지만 {1}장은 불러오지 못했어요: {2}", added, failures.length, detail)
              : tr("{0}장을 불러오지 못했어요: {1}", failures.length, detail),
          );
        }
      }
    })
      .catch(reason => {
        if (alive.current) {
          setPickerError(reason instanceof Error ? reason.message : tr("이미지를 준비하지 못했어요."));
        }
      })
      .finally(() => {
        if (alive.current) setPicking(false);
      });
  };

  return (
    <section className="panel" aria-labelledby="background-settings">
      <h2 id="background-settings">{tr("배경 꾸미기")}</h2>
      <p className="muted">{tr("고른 배경은 타이머·기록·설정 화면과 모든 미니 모드에 적용됩니다.")}</p>

      <div
        className="background-preview"
        data-artwork={appearance.artwork || undefined}
        data-fit={prefs.preset === 'image' ? prefs.imageFit : undefined}
        style={appearance.style}
        aria-hidden="true"
      >
        <div className="background-preview-layer" />
        {appearance.artwork && <div className="background-preview-scrim" />}
        <div className="background-preview-content">
          <div className="background-preview-top">
            <span className="background-preview-chip">{tr("미리보기")}</span>
            <span className="background-preview-name">{previewLabel}</span>
          </div>
          <div className="background-preview-bottom">
            <strong className="background-preview-clock num">25:00</strong>
            <span className="background-preview-status">{previewStatus}</span>
          </div>
        </div>
      </div>

      <div className="background-controls">
        <div className="background-presets" role="group" aria-label={tr("기본 배경과 패턴")}>
          {BACKGROUNDS.map(item => {
            const selected = prefs.preset === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className="background-choice"
                aria-pressed={selected}
                disabled={controlsDisabled}
                onClick={() => {
                  setPickerError(null);
                  void change({ preset: item.id });
                }}
              >
                <span
                  className="background-swatch"
                  style={{ background: resolveBackgroundPaint(item.id, effectiveDark) }}
                  aria-hidden="true"
                />
                {selected && <span className="background-check" aria-hidden="true">✓</span>}
                <span className="background-choice-label">{item.name}</span>
              </button>
            );
          })}
          {hasImages && (
            <button
              type="button"
              className="background-choice"
              aria-pressed={prefs.preset === 'image'}
              disabled={controlsDisabled}
              onClick={() => {
                setPickerError(null);
                if (activeImageId) void selectImage(activeImageId);
                else void change({ preset: 'image' });
              }}
            >
              <span
                className="background-swatch"
                style={url ? { backgroundImage: `url("${url}")` } : undefined}
                aria-hidden="true"
              />
              {prefs.preset === 'image' && <span className="background-check" aria-hidden="true">✓</span>}
              <span className="background-choice-label">{tr("내 이미지")}</span>
            </button>
          )}
        </div>

        <div className="background-upload">
          <span className="lbl">{tr("내 이미지")}</span>
          <div className="background-buttons">
            <button
              type="button"
              className="btn small"
              disabled={controlsDisabled || atLimit}
              onClick={openPicker}
            >
              <Icon name="upload" size={13} />
              {hasImages ? tr("이미지 추가") : tr("이미지 올리기")}
            </button>
            {hasImages && (
              <button
                type="button"
                className="btn small"
                disabled={controlsDisabled}
                onClickCapture={focusDialogOpener}
                onClick={async () => {
                  setPickerError(null);
                  if (!(await confirmDialog({
                    title: tr("배경 이미지를 삭제할까요?"),
                    message: tr("삭제한 배경 이미지는 되돌릴 수 없어요."),
                    confirmLabel: tr("지우기"),
                    tone: 'danger',
                  }))) return;
                  if (activeImageId) void removeImage(activeImageId);
                  else void change({ preset: prefs.preset === 'image' ? 'default' : prefs.preset }, null);
                }}
              >
                {tr("내 이미지 삭제")}
              </button>
            )}
          </div>
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            accept="image/png,image/jpeg,image/webp"
            aria-label={tr("배경 이미지 파일")}
            disabled={controlsDisabled}
            onChange={event => {
              setPickerError(null);
              const files = Array.from(event.target.files ?? []);
              event.target.value = '';
              if (files.length) void upload(files);
            }}
          />
          {busy && <p className="muted" role="status">{tr("이미지를 준비하고 있어요…")}</p>}
          {activeError && (
            <div className="background-alert-row">
              <p role="alert" className="settings-error">{activeError}</p>
              {!readable && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    setPickerError(null);
                    void reload();
                  }}
                >
                  {tr("다시 불러오기")}
                </button>
              )}
            </div>
          )}
          <small className="muted">{tr("PNG · JPG · WebP, 장당 최대 10MB · 최대 12장(총 40MB).")}</small>
        </div>

        {gallery.length > 0 && (
          <div className="background-gallery-section">
            <div className="background-gallery-head">
              <span className="lbl">{tr("저장한 배경 보관함")}</span>
              <span className="background-quota num">
                {tr("{0}/{1}장 · {2} / {3}MB", gallery.length, maxImages, formatMegabytes(totalBytes), maxMb)}
              </span>
            </div>
            <div className="background-gallery" role="group" aria-label={tr("저장한 배경 보관함")}>
              {gallery.map(item => {
                const selected = prefs.preset === 'image' && activeImageId === item.id;
                const thumbUrl = thumbnails[item.id] || (activeImageId === item.id ? url : '');
                return (
                  <div key={item.id} className="background-gallery-item">
                    <button
                      type="button"
                      className="background-gallery-select"
                      aria-pressed={selected}
                      aria-label={tr("보관함 이미지: {0}", item.name)}
                      title={item.name}
                      disabled={controlsDisabled}
                      onClick={() => {
                        setPickerError(null);
                        void selectImage(item.id);
                      }}
                    >
                      <span
                        className="background-gallery-thumb"
                        style={thumbUrl ? { backgroundImage: `url("${thumbUrl}")` } : undefined}
                        aria-hidden="true"
                      />
                      {selected && <span className="background-check" aria-hidden="true">✓</span>}
                      <span className="background-gallery-name">{item.name}</span>
                    </button>
                    <div className="background-gallery-actions">
                      <button
                        type="button"
                        className="background-gallery-remove"
                        aria-label={tr("{0} 삭제", item.name)}
                        title={tr("{0} 삭제", item.name)}
                        disabled={controlsDisabled}
                        onClickCapture={focusDialogOpener}
                        onClick={async () => {
                          setPickerError(null);
                          if (!(await confirmDialog({
                            title: tr("배경 이미지를 삭제할까요?"),
                            message: tr("삭제한 배경 이미지는 되돌릴 수 없어요."),
                            confirmLabel: tr("지우기"),
                            tone: 'danger',
                          }))) return;
                          void removeImage(item.id);
                        }}
                      >
                        <Icon name="close" size={12} />
                        <span>{tr("삭제")}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {prefs.preset === 'image' && hasImages && (
          <>
            <div className="seg" role="group" aria-label={tr("이미지 배치")}>
              <button
                type="button"
                className="seg-btn"
                aria-pressed={prefs.imageFit === 'cover'}
                disabled={controlsDisabled}
                onClick={() => void change({ imageFit: 'cover' })}
              >
                {tr("화면 채우기")}
              </button>
              <button
                type="button"
                className="seg-btn"
                aria-pressed={prefs.imageFit === 'contain'}
                disabled={controlsDisabled}
                onClick={() => void change({ imageFit: 'contain' })}
              >
                {tr("이미지 전체 보기")}
              </button>
            </div>
            <Slider
              label={tr("이미지 선명도")}
              value={prefs.imageStrength}
              min={0}
              max={100}
              disabled={controlsDisabled}
              help={tr("낮추면 배경이 은은해져 글자가 잘 보여요.")}
              onChange={imageStrength => void change({ imageStrength })}
            />
          </>
        )}

        {prefs.preset !== 'default' && (
          <Slider
            label={tr("배경 밝기")}
            value={prefs.brightness}
            min={50}
            max={100}
            disabled={controlsDisabled}
            onChange={brightness => void change({ brightness })}
          />
        )}

        {prefs.preset === 'image' && hasImages && (
          <Slider
            label={tr("배경 음영")}
            value={prefs.shade ?? 60}
            min={35}
            max={85}
            disabled={controlsDisabled}
            help={tr("높이면 배경이 차분해져 글자 대비가 더 선명해져요.")}
            onChange={shade => void change({ shade })}
          />
        )}

        <div className="background-buttons">
          <button
            type="button"
            className="btn small"
            disabled={controlsDisabled}
            onClick={() => {
              setPickerError(null);
              void reset();
            }}
          >
            {tr("기본 배경으로")}
          </button>
        </div>
      </div>

      <small className="muted">{tr("배경은 이 기기에만 저장되며, 기록 백업에는 포함되지 않아요.")}</small>
    </section>
  );
}
