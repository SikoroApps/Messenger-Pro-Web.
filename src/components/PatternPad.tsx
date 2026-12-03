import React from 'react';
import { RotateCcw } from 'lucide-react';

interface PatternPadProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  label?: string;
}

/**
 * Accessible 3x3 pattern entry. Each dot is a real button so keyboard and
 * screen-reader users can enter the same 4–9 dot sequence as touch users.
 */
export const PatternPad: React.FC<PatternPadProps> = ({ value, onChange, disabled, label }) => {
  const press = (index: number) => {
    if (disabled) return;
    const digit = String(index);
    if (value.includes(digit)) return;
    if (value.length >= 9) return;
    onChange(value + digit);
  };

  return (
    <div className="space-y-2">
      {label && <div className="text-[11px] text-slate-500 dark:text-slate-400">{label}</div>}
      <div
        role="group"
        aria-label="Pattern lock grid. Select 4 to 9 unique dots in order."
        className="mx-auto grid w-44 grid-cols-3 gap-2 p-3 rounded-2xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
      >
        {Array.from({ length: 9 }, (_, index) => {
          const order = value.indexOf(String(index));
          const selected = order !== -1;
          return (
            <button
              key={index}
              type="button"
              disabled={disabled}
              aria-label={`Dot ${index + 1}${selected ? `, selected position ${order + 1}` : ''}`}
              aria-pressed={selected}
              onClick={() => press(index)}
              className={`h-11 w-11 rounded-full border text-[11px] font-mono font-bold transition-colors ${
                selected
                  ? 'bg-blue-600 border-blue-600 text-white'
                  : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-400 hover:border-blue-400'
              } disabled:opacity-50`}
            >
              {selected ? order + 1 : ''}
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
        <span>{value.length}/9 dots</span>
        <button
          type="button"
          disabled={disabled || value.length === 0}
          onClick={() => onChange('')}
          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white disabled:opacity-40"
        >
          <RotateCcw className="w-3 h-3" /> Reset
        </button>
      </div>
    </div>
  );
};
