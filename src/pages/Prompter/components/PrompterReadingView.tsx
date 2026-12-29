import React, { useMemo, useState, useEffect, useLayoutEffect, useRef } from 'react';
import { PrompterControls } from './PrompterControls';
import { PrompterCountdown } from './PrompterCountdown';
import type { PrompterSettings, PrompterPreset } from '../hooks/usePrompterStorage';
import { calculateMaxSafeFontSize } from '../utils/prompterFontSize';
import { calculateScriptStats, calculateSpeechTime } from '../utils/prompterSpeechTime';
import { getGuideRatio } from '../hooks/usePrompterScroller';

interface PrompterReadingViewProps {
  text: string;
  scriptLines: string[];
  settings: PrompterSettings;
  updateSetting: <K extends keyof PrompterSettings>(key: K, value: PrompterSettings[K]) => void;
  presets: PrompterPreset[];
  onApplyPreset: (preset: PrompterPreset) => void;
  onSavePreset: (name?: string, markPreferred?: boolean) => void;
  onSaveCurrentAsPreferred: (name?: string) => void;
  onSetPreferredPreset: (id: string) => void;
  onDeletePreset: (id: string) => void;
  onShowToast?: (msg: string) => void;
  // Estados de Leitura
  isPlaying: boolean;
  onTogglePlay: () => void;
  onRestart: () => void;
  showCountdown: boolean;
  onCountdownComplete: () => void;
  onCountdownCancel: () => void;
  showControls: boolean;
  onTriggerControls: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  // Linha e Scroll
  activeLineIndex: number;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  onScrollToLine: (index: number) => void;
  onManualScroll: () => void;
  onWheel: (e: React.WheelEvent) => void;
  onTouchStart?: (e: React.TouchEvent) => void;
  onTouchMove?: (e: React.TouchEvent) => void;
  onTouchEnd?: (e: React.TouchEvent) => void;
  onScreenClick?: () => void;
  // Edição Inline
  isInlineEditing: boolean;
  onToggleInlineEdit: (lineIdx?: number) => void;
  inlineTextareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onInlineTextChange: (newText: string) => void;
  // Conexões
  isWakeLocked: boolean;
  isRemoteConnected: boolean;
  onOpenRemoteModal: () => void;
  // Navegação
  onBackToEdit: () => void;
  // Notificações
  copiedNotification: string | null;
  estimatedSpeechTime?: string;
}

export const PrompterReadingView: React.FC<PrompterReadingViewProps> = ({
  text,
  scriptLines,
  settings,
  updateSetting,
  presets,
  onApplyPreset,
  onSavePreset,
  onSaveCurrentAsPreferred,
  onSetPreferredPreset,
  onDeletePreset,
  onShowToast,
  isPlaying,
  onTogglePlay,
  onRestart,
  showCountdown,
  onCountdownComplete,
  onCountdownCancel,
  showControls,
  onTriggerControls,
  isFullscreen,
  onToggleFullscreen,
  activeLineIndex,
  scrollerRef,
  onManualScroll,
  onWheel,
  onTouchStart,
  onTouchMove,
  onTouchEnd,
  onScreenClick,
  isInlineEditing,
  onToggleInlineEdit,
  inlineTextareaRef,
  onInlineTextChange,
  isWakeLocked,
  isRemoteConnected,
  onOpenRemoteModal,
  onBackToEdit,
  copiedNotification,
  estimatedSpeechTime,
}) => {
  const [warningMessage, setWarningMessage] = useState<string | null>(null);

  // Calcula a largura disponível para a coluna de texto
  const containerWidth = useMemo(() => {
    const windowWidth = settings.forceLandscape ? window.innerHeight : window.innerWidth;
    return Math.min(windowWidth, settings.maxWidth) * (1 - (settings.marginLeft + settings.marginRight) / 100);
  }, [settings.maxWidth, settings.marginLeft, settings.marginRight, settings.forceLandscape]);

  // Calcula o tamanho máximo seguro de fonte para que nenhuma palavra quebre ou hifenize
  const transformedTextForMeasure = useMemo(() => {
    if (settings.textCase === 'uppercase') return text.toUpperCase();
    if (settings.textCase === 'lowercase') return text.toLowerCase();
    return text;
  }, [text, settings.textCase]);

  const maxSafeFontSize = useMemo(() => {
    return calculateMaxSafeFontSize(transformedTextForMeasure, containerWidth, 48);
  }, [transformedTextForMeasure, containerWidth]);

  const textTransformValue: React.CSSProperties['textTransform'] =
    settings.textCase === 'uppercase'
      ? 'uppercase'
      : settings.textCase === 'lowercase'
      ? 'lowercase'
      : 'none';

  const isLandscape =
    settings.forceLandscape || settings.rotationAngle === 90 || settings.rotationAngle === 270;

  const totalWords = useMemo(() => calculateScriptStats(text).words, [text]);
  const [timeRemaining, setTimeRemaining] = useState(() => calculateSpeechTime(totalWords, settings.speed));

  const readingProgressRef = useRef(0);

  // Tempo restante proporcional ao quanto do texto já passou pela marca de leitura.
  // Medido pela rolagem (não pela linha ativa) para descer de forma contínua mesmo em parágrafos longos.
  // Usa offsetTop/offsetHeight, que ignoram as rotações e o espelho aplicados por CSS.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || isInlineEditing) return;
    const update = () => {
      const spacer = scroller.querySelector<HTMLElement>('.prompter-spacer-top');
      const body = scroller.querySelector<HTMLElement>('.prompter-text-body');
      if (!spacer || !body || body.offsetHeight === 0) return;
      const guideY = scroller.scrollTop + scroller.clientHeight * getGuideRatio(isLandscape);
      const leadDots = scroller.querySelector<HTMLElement>('.prompter-lead-dots');
      const bodyTop = spacer.offsetHeight + (leadDots?.offsetHeight ?? 0);
      const progress = Math.min(1, Math.max(0, (guideY - bodyTop) / body.offsetHeight));
      readingProgressRef.current = progress;
      // Mesmo texto => React descarta o setState, então o scroll a 60fps não re-renderiza à toa
      setTimeRemaining(calculateSpeechTime(Math.round(totalWords * (1 - progress)), settings.speed));
    };
    update();
    scroller.addEventListener('scroll', update, { passive: true });
    return () => scroller.removeEventListener('scroll', update);
  }, [scrollerRef, isInlineEditing, isLandscape, totalWords, settings.speed, settings.fontSize, settings.maxWidth, settings.marginLeft, settings.marginRight, settings.countdownMode, settings.countdownCount]);

  const handleShowWarning = (msg: string) => {
    setWarningMessage(msg);
    setTimeout(() => {
      setWarningMessage(null);
    }, 3800);
  };

  // Ajuste automático de altura da textarea de edição para ocupar o espaço exato do texto
  useLayoutEffect(() => {
    const el = inlineTextareaRef.current;
    const scroller = scrollerRef.current;
    if (!isInlineEditing || !el || !scroller) return;
    // Encolher para medir zera a rolagem; sem restaurar, o navegador joga a linha editada para o pé da tela
    const justEntered = !el.style.height;
    const scrollTop = scroller.scrollTop;
    el.style.height = 'auto';
    const textHeight = el.scrollHeight;
    el.style.height = `${Math.max(textHeight, window.innerHeight * 0.7)}px`;
    // Ao entrar, mantém na altura da marca de leitura o mesmo trecho que estava sendo lido
    scroller.scrollTop = justEntered
      ? (scroller.querySelector<HTMLElement>('.prompter-spacer-top')?.offsetHeight ?? 0) +
        readingProgressRef.current * textHeight -
        scroller.clientHeight * getGuideRatio(isLandscape)
      : scrollTop;
  }, [isInlineEditing, isLandscape, text, inlineTextareaRef, scrollerRef, settings.fontSize, settings.maxWidth, settings.marginLeft, settings.marginRight, settings.textCase]);

  return (
    <div
      className={`prompter-reading-screen ${
        settings.mirrorHorizontal && !isInlineEditing ? 'is-mirrored' : ''
      } ${settings.forceLandscape && !isInlineEditing ? 'force-landscape' : ''} ${
        settings.rotationAngle && !isInlineEditing ? `rotate-${settings.rotationAngle}` : ''
      } ${isInlineEditing ? 'is-inline-editing-active' : ''}`}
      onClick={onScreenClick || (() => {
        if (!showCountdown && !isInlineEditing) {
          onTogglePlay();
        }
      })}
      onMouseMove={onTriggerControls}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
      onWheel={onWheel}
    >
      {/* Contagem Regressiva */}
      {showCountdown && (
        <PrompterCountdown
          onComplete={onCountdownComplete}
          onCancel={onCountdownCancel}
          seconds={settings.countdownCount}
        />
      )}

      {/* Notificação Toast */}
      {copiedNotification && (
        <div className="prompter-toast-alert reading-toast">
          <span>{copiedNotification}</span>
        </div>
      )}

      {/* Aviso de Hifenização / Limite de Fonte */}
      {warningMessage && (
        <div className="prompter-warning-banner">
          <span>{warningMessage}</span>
        </div>
      )}

      {/* Marca de leitura: faixa fixa na mesma altura em que a rolagem posiciona a linha ativa */}
      {settings.showReadingGuide && !isInlineEditing && (
        <div
          className="prompter-reading-guide"
          style={{ top: `${getGuideRatio(isLandscape) * 100}%`, height: `${settings.fontSize * 1.5}px` }}
          aria-hidden="true"
        />
      )}

      {/* Tempo restante a partir da linha ativa */}
      {settings.showTimeRemaining && !isInlineEditing && (
        <div
          className={`prompter-time-remaining ${settings.mirrorHorizontal ? 'is-mirrored' : ''} ${
            showControls ? 'below-hud' : ''
          }`}
        >
          faltam {timeRemaining}
        </div>
      )}

      {/* Viewport com Rolagem Contínua */}
      <div
        ref={scrollerRef}
        className="prompter-scroll-viewport"
        onScroll={onManualScroll}
      >
        <div
          className="prompter-text-column"
          style={{
            maxWidth: `${settings.maxWidth}px`,
            paddingLeft: `calc(1.5rem + min(100%, ${settings.maxWidth}px) * ${settings.marginLeft / 100})`,
            paddingRight: `calc(1.5rem + min(100%, ${settings.maxWidth}px) * ${settings.marginRight / 100})`,
            fontSize: `${settings.fontSize}px`,
            textAlign: settings.textAlign,
            textTransform: textTransformValue,
            fontWeight: 800,
          }}
        >
          {/* Espaçamento superior */}
          {/* Altura amarrada à guia: a 1ª linha (line-height 1.5em) começa centralizada na marca.
              Girado 90°/270°, a altura da tela é a largura do viewport (vw). */}
          <div
            className="prompter-spacer-top"
            style={
              isInlineEditing
                ? undefined
                : { height: `calc(${getGuideRatio(isLandscape) * 100}${isLandscape ? 'vw' : 'dvh'} - 0.75em)` }
            }
          />

          {/* Contagem por pontos: uma linha com um ponto por número, antes do texto */}
          {settings.countdownMode === 'dots' && !isInlineEditing && (
            <div className="prompter-lead-dots" aria-hidden="true">
              {Array.from({ length: settings.countdownCount }, (_, i) => (
                <div key={i} className="prompter-lead-dot">•</div>
              ))}
            </div>
          )}

          {isInlineEditing ? (
            <textarea
              ref={inlineTextareaRef}
              className="prompter-inline-screen-textarea"
              value={text}
              onChange={(e) => onInlineTextChange(e.target.value)}
              onClick={(e) => e.stopPropagation()}
            />
          ) : (
            <div className="prompter-text-body">
              {scriptLines.map((line, idx) => (
                <div
                  key={idx}
                  className="prompter-text-line"
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onToggleInlineEdit(idx);
                  }}
                >
                  {line || '\u00A0'}
                </div>
              ))}
            </div>
          )}

          {/* Espaçamento inferior */}
          <div className="prompter-spacer-bottom" />
        </div>
      </div>

      {/* Controles Flutuantes */}
      <PrompterControls
        visible={showControls}
        isPlaying={isPlaying}
        onTogglePlay={onTogglePlay}
        onRestart={onRestart}
        settings={settings}
        onUpdateSetting={updateSetting}
        presets={presets}
        onApplyPreset={onApplyPreset}
        onSavePreset={onSavePreset}
        onSaveCurrentAsPreferred={onSaveCurrentAsPreferred}
        onSetPreferredPreset={onSetPreferredPreset}
        onDeletePreset={onDeletePreset}
        onShowToast={onShowToast}
        isWakeLocked={isWakeLocked}
        isFullscreen={isFullscreen}
        onToggleFullscreen={onToggleFullscreen}
        onBackToEdit={onBackToEdit}
        isInlineEditing={isInlineEditing}
        onToggleInlineEdit={() => onToggleInlineEdit()}
        isRemoteConnected={isRemoteConnected}
        onOpenRemoteModal={onOpenRemoteModal}
        currentLine={activeLineIndex + 1}
        totalLines={scriptLines.length}
        estimatedSpeechTime={estimatedSpeechTime}
        maxSafeFontSize={maxSafeFontSize}
        onShowWarning={handleShowWarning}
      />
    </div>
  );
};
