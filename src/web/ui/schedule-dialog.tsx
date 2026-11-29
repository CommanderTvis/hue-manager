import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import type { Lamp, LampSchedule, LampScheduleInterval } from "../../shared/api.ts";
import { ALL_DAYS, lampScheduleErrors, type ScheduleError, type ScheduleField } from "../../shared/schedule.ts";
import { ColorEditor } from "./color-editor.tsx";
import { Dialog } from "./dialog.tsx";
import { sliderFill } from "./slider-fill.ts";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const toKelvin = (mirek: number) => Math.min(6500, Math.max(2000, Math.floor(1_000_000 / Math.max(1, mirek))));

function newInterval(lamp: Lamp, start = ""): LampScheduleInterval {
  const white = lamp.colorTemperature !== null && lamp.colorMode !== "HS";
  return {
    days: ALL_DAYS,
    start,
    end: "",
    brightness: Math.min(100, Math.max(1, Math.round(((lamp.brightness ?? 254) * 100) / 254))),
    temperatureKelvin: white ? toKelvin(lamp.colorTemperature!) : null,
    hue: white ? null : lamp.hue,
    saturation: white ? null : lamp.saturation,
  };
}

function IntervalEditor(props: {
  lamp: Lamp;
  index: number;
  interval: LampScheduleInterval;
  errors: ScheduleError[];
  onChange: (changes: Partial<LampScheduleInterval>) => void;
  onRemove: () => void;
}) {
  const errorFor = (field: ScheduleField) => props.errors.find((error) => error.field === field)?.message;
  const FieldError = (own: { field: ScheduleField }) => (
    <Show when={errorFor(own.field)}>{(message) => <p class="small error">{message()}</p>}</Show>
  );
  const toggleDay = (day: number) => {
    const days = props.interval.days;
    props.onChange({ days: days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort() });
  };
  return (
    <div class="stack">
      <hr />
      <div class="row spread">
        <strong>Interval {props.index + 1}</strong>
        <button class="text" onClick={() => props.onRemove()}>
          Remove
        </button>
      </div>
      <div class="times">
        <For each={["start", "end"] as const}>
          {(side) => (
            <label class="field">
              <span>{side === "start" ? "Start" : "End"}</span>
              <input
                type="time"
                value={props.interval[side]}
                onInput={(event) => props.onChange({ [side]: event.currentTarget.value })}
              />
              <FieldError field={side === "start" ? "START" : "END"} />
            </label>
          )}
        </For>
      </div>
      <FieldError field="INTERVAL" />
      <div class="chips">
        <For each={ALL_DAYS}>
          {(day) => (
            <button
              class="chip"
              aria-pressed={props.interval.days.includes(day) ? "true" : "false"}
              onClick={() => toggleDay(day)}
            >
              {DAY_NAMES[day - 1]}
            </button>
          )}
        </For>
      </div>
      <FieldError field="DAYS" />
      <label class="stack">
        <span>Brightness · {props.interval.brightness}%</span>
        <input
          type="range"
          min="1"
          max="100"
          value={props.interval.brightness}
          style={sliderFill(props.interval.brightness, 1, 100)}
          onInput={(event) => props.onChange({ brightness: event.currentTarget.valueAsNumber })}
        />
      </label>
      <FieldError field="BRIGHTNESS" />
      <Show
        when={props.lamp.colorTemperature !== null || props.lamp.hue !== null}
        fallback={<p class="small">This lamp uses its built-in white light.</p>}
      >
        <div class="chips">
          <Show when={props.lamp.colorTemperature !== null}>
            <button
              class="chip"
              aria-pressed={props.interval.temperatureKelvin !== null ? "true" : "false"}
              onClick={() =>
                props.onChange({ temperatureKelvin: toKelvin(props.lamp.colorTemperature!), hue: null, saturation: null })
              }
            >
              White
            </button>
          </Show>
          <Show when={props.lamp.hue !== null}>
            <button
              class="chip"
              aria-pressed={props.interval.temperatureKelvin === null ? "true" : "false"}
              onClick={() => props.onChange({ temperatureKelvin: null, hue: 0, saturation: 254 })}
            >
              RGB
            </button>
          </Show>
        </div>
        <FieldError field="COLOR" />
        <Show
          when={props.interval.temperatureKelvin !== null}
          fallback={
            <ColorEditor
              compact
              value={{ hue: props.interval.hue ?? 0, saturation: props.interval.saturation ?? 0 }}
              onPick={(color) => props.onChange(color)}
            />
          }
        >
          <label class="field">
            <span>Temperature K · 2000–6500</span>
            <input
              type="number"
              inputmode="numeric"
              min="2000"
              max="6500"
              value={props.interval.temperatureKelvin || ""}
              onInput={(event) =>
                props.onChange({ temperatureKelvin: Math.trunc(event.currentTarget.valueAsNumber) || 0 })
              }
            />
            <FieldError field="TEMPERATURE" />
          </label>
        </Show>
      </Show>
    </div>
  );
}

export function ScheduleDialog(props: {
  lamp: Lamp;
  current: LampSchedule | undefined;
  timezone: string;
  saving: boolean;
  onClose: () => void;
  onSave: (schedule: LampSchedule | null) => void;
}) {
  // A snapshot taken on open: polling must not overwrite what is being edited.
  const [draft, setDraft] = createSignal<LampSchedule>(
    untrack(() =>
      props.current
        ? (JSON.parse(JSON.stringify(props.current)) as LampSchedule)
        : { lampId: props.lamp.id, enabled: true, intervals: [newInterval(props.lamp)] },
    ),
  );
  const errors = createMemo(() => lampScheduleErrors(draft()));
  const edit = (change: (intervals: LampScheduleInterval[]) => LampScheduleInterval[]) =>
    setDraft((schedule) => ({ ...schedule, intervals: change(schedule.intervals) }));

  return (
    <Dialog
      title={`Schedule · ${props.lamp.name}`}
      busy={props.saving}
      onClose={props.onClose}
      actions={
        <>
          <Show when={props.current}>
            <button class="text" disabled={props.saving} onClick={() => props.onSave(null)}>
              Delete
            </button>
          </Show>
          <button class="text" disabled={props.saving} onClick={() => props.onClose()}>
            Cancel
          </button>
          <button class="text" disabled={props.saving || errors().length > 0} onClick={() => props.onSave(draft())}>
            {props.saving ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <fieldset class="stack" disabled={props.saving}>
        <p class="small">
          Times use {props.timezone}. Outside these intervals the lamp is off. This schedule runs independently of Lamps
          on/off and the day/night cycle.
        </p>
        <label class="row">
          <input
            type="checkbox"
            role="switch"
            class="switch"
            checked={draft().enabled}
            onChange={(event) => {
              const enabled = event.currentTarget.checked;
              setDraft((schedule) => ({ ...schedule, enabled }));
            }}
          />
          Use individual schedule
        </label>
        <p class="small">Disabling or deleting it returns the lamp to the day/night cycle, unless excluded in Lamps.</p>
        <For each={draft().intervals} keyed={false}>
          {(interval, index) => (
            <IntervalEditor
              lamp={props.lamp}
              index={index}
              interval={interval()}
              errors={errors().filter((error) => error.intervalIndex === index)}
              onChange={(changes) =>
                edit((intervals) => intervals.map((item, i) => (i === index ? { ...item, ...changes } : item)))
              }
              onRemove={() => edit((intervals) => intervals.filter((_, i) => i !== index))}
            />
          )}
        </For>
        <button
          class="text"
          onClick={() => edit((intervals) => [...intervals, newInterval(props.lamp, intervals.at(-1)?.end)])}
        >
          Add interval
        </button>
        <For each={errors().filter((error) => error.intervalIndex === null)}>
          {(error) => <p class="error">{error.message}</p>}
        </For>
        <p class="small">
          An interval crossing midnight starts on the selected day. Manual changes last one hour; Hue Sync takes
          priority.
        </p>
      </fieldset>
    </Dialog>
  );
}
