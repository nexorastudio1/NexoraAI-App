interface Props {
  paused: boolean;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
}

export function SpeechControls({ paused, onPause, onResume, onStop }: Props) {
  return <div className="speech-controls" aria-label="Speech playback controls">
    <span className="speech-status" role="status"><span className={paused ? "speech-dot" : "speech-dot active"} />{paused ? "Speech paused" : "Speaking"}</span>
    <div className="speech-actions">
      <button type="button" onClick={paused ? onResume : onPause}>{paused ? "Resume" : "Pause"}</button>
      <button type="button" onClick={onStop}>Stop</button>
    </div>
  </div>;
}
