import { createSignal, Show } from "solid-js";
import type { Lamp } from "../../shared/api.ts";
import { hexToHueSat, lampColor } from "../color.ts";
import type { ControlMode, Lamps } from "../lamps.ts";
import { ColorEditor } from "./color-editor.tsx";
import { ControlModeSelector } from "./control-mode.tsx";
import { ClockIcon, PaletteIcon } from "./icons.tsx";
import { sliderFill } from "./slider-fill.ts";

export function LampCard(props: {
  lamp: Lamp;
  lamps: Lamps;
  mode: ControlMode;
  /** Shows the controller selector inline when provided. */
  onModeChange?: (mode: ControlMode) => void;
  onEditSchedule: () => void;
}) {
  const [brightness, setBrightness] = createSignal(() => props.lamp.brightness ?? 254);
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const busy = () => props.lamps.state.pending.includes(props.lamp.id);
  const scheduled = () => props.mode === "SCHEDULE";
  // In color temperature mode the bridge's hue and saturation are stale: start from the shown color.
  const color = () => {
    const { colorMode, hue, saturation } = props.lamp;
    return colorMode !== "CT" && hue !== null && saturation !== null ? { hue, saturation } : hexToHueSat(lampColor(props.lamp));
  };
  const controllable = () => props.lamp.on && props.lamp.reachable && !props.lamp.inEntertainment;
  const status = () => {
    if (props.lamp.inEntertainment) return "Hue Sync";
    if (!props.lamp.reachable) return "Unreachable";
    const percent = Math.floor(((props.lamp.brightness ?? 254) * 100) / 254);
    return props.lamp.on && percent > 0 ? `On (${percent}%)` : "Off";
  };
  const border = () => {
    if (!props.lamp.reachable) return "gray";
    if (props.lamp.inEntertainment) return "var(--accent)";
    return props.lamp.on ? lampColor(props.lamp) : "var(--control-border)";
  };

  return (
    <article class={["card", "lamp", { busy: busy() }]} style={{ "border-left-color": border() }}>
      <div class="lamp-main">
        <div class="lamp-name">
          <h3>{props.lamp.name}</h3>
          <p class={["small", props.lamp.inEntertainment ? "primary" : "muted"]}>{status()}</p>
          <Show when={scheduled()}>
            <p class="small primary">Scheduled</p>
          </Show>
        </div>
        <Show when={controllable() && props.lamp.brightness !== null}>
          <input
            class="brightness"
            type="range"
            aria-label={`Brightness of ${props.lamp.name}`}
            min="1"
            max="254"
            value={brightness()}
            style={sliderFill(brightness(), 1, 254)}
            disabled={busy()}
            onInput={(event) => setBrightness(event.currentTarget.valueAsNumber)}
            onChange={(event) => props.lamps.updateLamp(props.lamp.id, { brightness: event.currentTarget.valueAsNumber })}
          />
        </Show>
        <div class="lamp-controls">
          <button
            class={["icon-button", { primary: scheduled() }]}
            aria-label={scheduled() ? "Edit individual schedule" : "Set individual schedule"}
            title="Individual schedule"
            onClick={() => props.onEditSchedule()}
          >
            <ClockIcon />
          </button>
          <Show when={controllable()}>
            <button
              class={["icon-button", { primary: pickerOpen() }]}
              aria-label="Color picker"
              aria-expanded={pickerOpen() ? "true" : "false"}
              title="Color"
              disabled={busy()}
              onClick={() => setPickerOpen((open) => !open)}
            >
              <PaletteIcon />
            </button>
          </Show>
          <Show when={!props.lamp.inEntertainment}>
            <input
              type="checkbox"
              role="switch"
              class="switch"
              aria-label={`Power of ${props.lamp.name}`}
              checked={props.lamp.on}
              disabled={!props.lamp.reachable || busy()}
              onChange={(event) => {
                const on = event.currentTarget.checked;
                event.currentTarget.checked = !on;
                void props.lamps.updateLamp(props.lamp.id, { on });
              }}
            />
          </Show>
        </div>
      </div>

      <Show when={props.onModeChange}>
        <ControlModeSelector
          mode={props.mode}
          disabled={props.lamps.state.saving}
          hasSchedule
          onSelect={(mode) => props.onModeChange?.(mode)}
        />
      </Show>

      <Show when={pickerOpen() && controllable()}>
        <hr />
        <ColorEditor
          value={color()}
          disabled={busy()}
          onPick={(picked) => props.lamps.updateLamp(props.lamp.id, picked)}
        />
      </Show>

      <Show when={props.lamps.state.overridden.includes(props.lamp.id) && !props.lamp.inEntertainment && props.lamp.reachable}>
        <div class="row">
          <span class="small primary">Manual override active</span>
          <button
            class="text small"
            disabled={busy()}
            onClick={() => {
              setPickerOpen(false);
              void props.lamps.clearOverride(props.lamp.id);
            }}
          >
            Clear
          </button>
        </div>
      </Show>
    </article>
  );
}
