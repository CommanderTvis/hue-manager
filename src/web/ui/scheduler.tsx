import { createSignal, createUniqueId, Show } from "solid-js";
import type { ColorConfig } from "../../shared/api.ts";
import { scheduleMinute } from "../../shared/schedule.ts";
import { configColor, hexToHueSat } from "../color.ts";
import type { SchedulerSettings } from "../lamps.ts";
import { ColorEditor } from "./color-editor.tsx";
import { Dialog } from "./dialog.tsx";
import { sliderFill } from "./slider-fill.ts";

function ModeColor(props: {
  label: string;
  description: string;
  config: ColorConfig;
  onChange: (config: ColorConfig) => void;
}) {
  const [open, setOpen] = createSignal(false);
  return (
    <div class="stack">
      <div class="row spread">
        <span class="row">
          <span class="swatch" style={{ background: configColor(props.config) }} />
          <span>
            <strong>{props.label}</strong>
            <br />
            <span class="small muted">{props.description}</span>
          </span>
        </span>
        <button type="button" class="text" onClick={() => setOpen((value) => !value)}>
          {open() ? "Collapse" : "Edit"}
        </button>
      </div>
      <Show when={open()}>
        <label class="row">
          <span class="small">Brightness</span>
          <input
            type="range"
            min="1"
            max="254"
            value={props.config.brightness}
            style={sliderFill(props.config.brightness, 1, 254)}
            onInput={(event) => props.onChange({ ...props.config, brightness: event.currentTarget.valueAsNumber })}
          />
          <span class="small percent">{Math.floor((props.config.brightness / 254) * 100)}%</span>
        </label>
        <ColorEditor
          compact
          value={
            props.config.hue != null && props.config.saturation != null
              ? { hue: props.config.hue, saturation: props.config.saturation }
              : hexToHueSat(configColor(props.config))
          }
          onPick={(color) => props.onChange({ ...props.config, ...color, colorTemperature: null })}
        />
      </Show>
    </div>
  );
}

/** The day/night cycle editor, inline in the sidebar or as a dialog when `onClose` is given. */
export function Scheduler(props: {
  settings: SchedulerSettings;
  onSave: (settings: SchedulerSettings) => void;
  onClose?: () => void;
}) {
  // Each draft follows the saved value until edited.
  const [pseudoSunset, setPseudoSunset] = createSignal(() => props.settings.pseudoSunset);
  const [nightTime, setNightTime] = createSignal(() => props.settings.nightTime);
  const [daylightColor, setDaylight] = createSignal<ColorConfig>(() => ({ ...props.settings.daylightColor }));
  const [eveningColor, setEvening] = createSignal<ColorConfig>(() => ({ ...props.settings.eveningColor }));
  const [nightColor, setNight] = createSignal<ColorConfig>(() => ({ ...props.settings.nightColor }));
  const form = createUniqueId();

  const draft = (): SchedulerSettings => ({
    pseudoSunset: pseudoSunset(),
    nightTime: nightTime(),
    daylightColor: daylightColor(),
    eveningColor: eveningColor(),
    nightColor: nightColor(),
  });
  const valid = () => scheduleMinute(pseudoSunset()) !== null && scheduleMinute(nightTime()) !== null;
  const color = (c: ColorConfig) => [c.hue ?? null, c.saturation ?? null, c.colorTemperature ?? null, c.brightness];
  const key = (s: SchedulerSettings) =>
    JSON.stringify([s.pseudoSunset, s.nightTime, color(s.daylightColor), color(s.eveningColor), color(s.nightColor)]);
  const changed = () => key(draft()) !== key(props.settings);

  const fields = () => (
    <form
      id={form}
      class="stack"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid()) props.onSave(draft());
      }}
    >
      <label class="field">
        <span>Evening time</span>
        <input type="time" value={pseudoSunset()} onInput={(event) => setPseudoSunset(event.currentTarget.value)} />
      </label>
      <label class="field">
        <span>Night time</span>
        <input type="time" value={nightTime()} onInput={(event) => setNightTime(event.currentTarget.value)} />
      </label>
      <hr />
      <ModeColor label="Daylight" description="Sun down, before evening" config={daylightColor()} onChange={setDaylight} />
      <ModeColor label="Evening" description="Evening time to night time" config={eveningColor()} onChange={setEvening} />
      <ModeColor label="Night" description="After evening until sunrise" config={nightColor()} onChange={setNight} />
    </form>
  );

  return (
    <Show
      when={props.onClose}
      fallback={
        <section class="stack">
          <h3>Day/night cycle</h3>
          {fields()}
          <button class="filled" form={form} disabled={!valid() || !changed()}>
            Save changes
          </button>
        </section>
      }
    >
      <Dialog
        title="Schedule Editor"
        onClose={() => props.onClose?.()}
        actions={
          <>
            <button class="text" onClick={() => props.onClose?.()}>
              Cancel
            </button>
            <button class="text" form={form} disabled={!valid()}>
              Save
            </button>
          </>
        }
      >
        {fields()}
      </Dialog>
    </Show>
  );
}
