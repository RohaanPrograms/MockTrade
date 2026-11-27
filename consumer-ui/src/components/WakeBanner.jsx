import { useWakeState, wakeEnabled } from '../wake.js';

/**
 * Explains the pauses of the scale-to-zero deployment: on Code Engine every MockTrade app stops when
 * nobody is using it (so it costs nothing) and is started again here. Hidden when wake mode is off;
 * the "waking" message fades in only if waking takes longer than a moment (see styles.css).
 */
export default function WakeBanner() {
  const { active, waking, visibleWake } = useWakeState();
  if (!wakeEnabled) return null;
  if (waking && visibleWake) {
    return (
      <div className="wake-banner wake-banner-delayed" role="status">
        <span className="spinner" aria-hidden="true" />
        <span>
          <strong>Starting MockTrade’s services…</strong> To stay inside IBM Cloud’s free tier, each part of MockTrade stops when nobody is
          using it. Starting them again takes about 10–20 seconds.
        </span>
      </div>
    );
  }
  if (!active) {
    return (
      <div className="wake-banner" role="status">
        <span>
          <strong>Paused while you are away.</strong> MockTrade’s services may stop to save cost; they start again as soon as you continue.
        </span>
      </div>
    );
  }
  return null;
}
