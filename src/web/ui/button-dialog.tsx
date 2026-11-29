import { createSignal, For, onSettled, Show, untrack } from "solid-js";
import type { SensorInfo } from "../../shared/api.ts";
import { Dialog } from "./dialog.tsx";

const SWITCH_TYPES = ["ZLLSwitch", "ZGPSwitch", "ZLLRelativeRotary"];

function Option(props: { label: string; detail: string; selected: boolean; onSelect: () => void }) {
  return (
    <label class="row option">
      <input type="radio" name="sensor" checked={props.selected} onChange={() => props.onSelect()} />
      <span>
        {props.label}
        <br />
        <span class="small muted">{props.detail}</span>
      </span>
    </label>
  );
}

export function ButtonDialog(props: {
  sensors: SensorInfo[];
  selected: string | null;
  onRefresh: () => void;
  onClose: () => void;
  onSave: (sensorId: string | null) => void;
}) {
  const [selection, setSelection] = createSignal(untrack(() => props.selected));
  onSettled(() => props.onRefresh());
  const switches = () => props.sensors.filter((sensor) => SWITCH_TYPES.includes(sensor.type));
  const detail = (sensor: SensorInfo) =>
    [
      sensor.productName ?? sensor.modelId ?? sensor.type,
      sensor.battery === null ? null : `Battery ${sensor.battery}%`,
      sensor.reachable ? null : "Unreachable",
    ]
      .filter(Boolean)
      .join(" • ");

  return (
    <Dialog
      title="Smart button"
      onClose={props.onClose}
      actions={
        <>
          <button class="text" onClick={() => props.onClose()}>
            Cancel
          </button>
          <button class="text" onClick={() => props.onSave(selection())}>
            Save
          </button>
        </>
      }
    >
      <p class="small muted">
        Pick a physical Hue switch or smart button to toggle lamps on/off. Any button press on the selected device will
        toggle.
      </p>
      <Option
        label="None"
        detail="Disable smart-button toggle"
        selected={selection() === null}
        onSelect={() => setSelection(null)}
      />
      <Show when={switches().length > 0} fallback={<p class="muted">No switches or smart buttons detected on this bridge.</p>}>
        <For each={switches()} keyed={(sensor) => sensor.id}>
          {(sensor) => (
            <Option
              label={sensor().name}
              detail={detail(sensor())}
              selected={selection() === sensor().id}
              onSelect={() => setSelection(sensor().id)}
            />
          )}
        </For>
      </Show>
    </Dialog>
  );
}
