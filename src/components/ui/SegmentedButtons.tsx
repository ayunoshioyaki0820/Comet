import { Button } from "./Button";

/** 状態の切り替え（採用・保留など）。選んでいるものが強調され、押すとその場で切り替わる。 */
export function SegmentedButtons<T extends string>(props: {
  /** 読み上げ用のグループ名 */
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={props.label} className="flex flex-wrap gap-1.5">
      {props.options.map((o) => (
        <Button
          key={o.value}
          aria-pressed={o.value === props.value}
          disabled={props.disabled}
          onClick={() => {
            if (o.value !== props.value) props.onChange(o.value);
          }}
        >
          {o.label}
        </Button>
      ))}
    </div>
  );
}
