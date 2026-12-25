import React from "react";

interface KiteCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: React.ReactNode;
  disabled?: boolean;
  className?: string;
}

export const KiteCheckbox: React.FC<KiteCheckboxProps> = ({
  checked,
  onChange,
  label,
  disabled = false,
  className = "",
}) => {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      className={`kite-check-row ${checked ? "is-checked" : ""} ${className}`.trim()}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
    >
      <span className={`kite-check-box ${checked ? "is-checked" : ""}`} aria-hidden="true">
        {checked ? "✓" : ""}
      </span>
      <span className="kite-check-label">{label}</span>
    </button>
  );
};

interface KiteSliderProps {
  value: number;
  min: number;
  max: number;
  step: number;
  ariaLabel: string;
  onChange: (value: number) => void;
  formatValue?: (value: number) => string;
  width?: number;
}

export const KiteSlider: React.FC<KiteSliderProps> = ({
  value,
  min,
  max,
  step,
  ariaLabel,
  onChange,
  formatValue,
  width = 136,
}) => {
  const safeSpan = max - min > 0 ? max - min : 1;
  const pct = Math.min(100, Math.max(0, ((value - min) / safeSpan) * 100));

  return (
    <div className="kite-slider-wrap">
      <input
        type="range"
        className="kite-range"
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        value={value}
        style={
          {
            width: `${width}px`,
            "--slider-pct": `${pct}%`,
          } as React.CSSProperties
        }
        onChange={(e) => {
          const val = Number(e.target.value);
          if (!Number.isNaN(val)) {
            onChange(val);
          }
        }}
      />
      <span className="kite-slider-val tabular">
        {formatValue ? formatValue(value) : String(value)}
      </span>
    </div>
  );
};
