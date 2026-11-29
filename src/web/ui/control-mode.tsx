import { createUniqueId, For } from "solid-js";
import type { ControlMode } from "../lamps.ts";

const MODES: [ControlMode, string][] = [
  ["CYCLE", "Day/night"],
  ["SCHEDULE", "Individual"],
  ["MANUAL", "Manual"],
];

export function ControlModeSelector(props: {
  mode: ControlMode;
  disabled: boolean;
  hasSchedule: boolean;
  onSelect: (mode: ControlMode) => void;
}) {
  const name = createUniqueId();
  return (
    <div class="segments" role="radiogroup" aria-label="Lamp control">
      <For each={MODES}>
        {([mode, label]) => (
          <label>
            <input
              type="radio"
              name={name}
              value={mode}
              checked={props.mode === mode}
              disabled={props.disabled || (mode === "SCHEDULE" && !props.hasSchedule)}
              onChange={(event) => {
                // The selection follows saved state, which may reject or defer the change.
                const group = event.currentTarget.closest(".segments")!.querySelectorAll("input");
                for (const input of group) input.checked = input.value === props.mode;
                props.onSelect(mode);
              }}
            />
            <span>{label}</span>
          </label>
        )}
      </For>
    </div>
  );
}
