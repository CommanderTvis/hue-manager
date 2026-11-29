import { createSignal, For, Show, untrack } from "solid-js";
import type { Lamp, LampSchedule } from "../../shared/api.ts";
import { controlMode, withControlMode, type ControlMode } from "../lamps.ts";
import { ControlModeSelector } from "./control-mode.tsx";
import { Dialog } from "./dialog.tsx";

const DESCRIPTIONS: Record<ControlMode, string> = {
  CYCLE: "Controlled by day/night cycle",
  SCHEDULE: "Controlled by individual schedule",
  MANUAL: "No automation",
};

export function AutomationDialog(props: {
  lamps: Lamp[];
  excluded: string[];
  schedules: LampSchedule[];
  saving: boolean;
  onClose: () => void;
  onSave: (excluded: string[], schedules: LampSchedule[]) => void;
}) {
  // A snapshot taken on open: polling must not overwrite what is being edited.
  const [draft, setDraft] = createSignal(
    untrack(
      () =>
        JSON.parse(JSON.stringify({ excluded: props.excluded, schedules: props.schedules })) as {
          excluded: string[];
          schedules: LampSchedule[];
        },
    ),
  );
  return (
    <Dialog
      title="Lamp automation"
      busy={props.saving}
      onClose={props.onClose}
      actions={
        <>
          <button class="text" disabled={props.saving} onClick={() => props.onClose()}>
            Cancel
          </button>
          <button class="text" disabled={props.saving} onClick={() => props.onSave(draft().excluded, draft().schedules)}>
            {props.saving ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <p class="small">
        Choose what controls each lamp. Manual leaves it to you or other apps. Create an individual schedule with the
        clock on the lamp card.
      </p>
      <Show when={props.lamps.length === 0}>
        <p>No lamps available.</p>
      </Show>
      <For each={props.lamps}>
        {(lamp) => {
          const mode = () => controlMode(lamp.id, draft().schedules, draft().excluded);
          return (
            <div class="stack">
              <h3>{lamp.name}</h3>
              <p class="small muted">{DESCRIPTIONS[mode()]}</p>
              <ControlModeSelector
                mode={mode()}
                disabled={props.saving}
                hasSchedule={draft().schedules.some((schedule) => schedule.lampId === lamp.id)}
                onSelect={(next) => setDraft((d) => withControlMode(lamp.id, next, d.schedules, d.excluded))}
              />
            </div>
          );
        }}
      </For>
    </Dialog>
  );
}
