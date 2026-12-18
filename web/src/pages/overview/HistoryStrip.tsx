import { valueTone, type HistoryKind, type MetricTone } from './model';

export interface HistoryStripProps {
  kind: HistoryKind;
  values: Array<number | null>;
  label: string;
  /** Warning threshold derived from facility config; falls back to the fixed scale. */
  threshold?: number | null;
}

const segmentClass: Record<MetricTone, string> = {
  success: 'ov-history__seg--success',
  warning: 'ov-history__seg--warning',
  danger: 'ov-history__seg--danger',
};

/**
 * 24-hour history strip: one coloured segment per hourly bucket (never merged).
 * Missing buckets stay neutral; values below thresholds are never shown as normal.
 */
export function HistoryStrip({ kind, values, label, threshold }: HistoryStripProps) {
  const tones = values.map((value) => valueTone(kind, value, threshold));

  return (
    <div
      className="ov-history"
      role="img"
      aria-label={label}
      data-testid="history-strip"
      data-segments={tones.length}
    >
      {tones.map((tone, index) => (
        <span
          key={index}
          className={`ov-history__seg ${tone ? segmentClass[tone] : 'ov-history__seg--empty'}`}
          aria-hidden="true"
        />
      ))}
    </div>
  );
}

export default HistoryStrip;
