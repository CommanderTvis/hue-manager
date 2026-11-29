import { createEffect, createSignal, For, onSettled, Show } from "solid-js";
import { configColor } from "../color.ts";
import { controlMode, createLamps, withControlMode, type ControlMode } from "../lamps.ts";
import { AutomationDialog } from "./automation-dialog.tsx";
import { ButtonDialog } from "./button-dialog.tsx";
import { MenuIcon } from "./icons.tsx";
import { LampCard } from "./lamp-card.tsx";
import { McpDialog } from "./mcp-dialog.tsx";
import { ScheduleDialog } from "./schedule-dialog.tsx";
import { Scheduler } from "./scheduler.tsx";

const MODE_NAMES: Record<string, string> = {
  AUTO_COMPENSATION: "Daylight mode",
  EVENING: "Evening light",
  NIGHT: "Night mode",
  USER_ASLEEP: "Lamps off",
};

function useMediaQuery(query: string) {
  const media = matchMedia(query);
  const [matches, setMatches] = createSignal(media.matches);
  onSettled(() => {
    const update = () => setMatches(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  });
  return matches;
}

type OpenDialog = { kind: "scheduler" | "automation" | "button" | "mcp" } | { kind: "schedule"; lampId: string } | null;

export function MainScreen(props: { onLogout: () => void }) {
  const lamps = createLamps();
  const { state } = lamps;
  onSettled(() => lamps.start());

  const wide = useMediaQuery("(min-width: 1200px)");
  // Per-card selectors where there is room for them: wide screens, or a mouse-driven window.
  const inlineModes = useMediaQuery("(min-width: 1200px), (min-width: 480px) and (pointer: fine)");
  const [dialog, setDialog] = createSignal<OpenDialog>(null);
  const [menuOpen, setMenuOpen] = createSignal(false);
  const open = (next: OpenDialog) => {
    setMenuOpen(false);
    setDialog(next);
  };
  const close = () => setDialog(null);
  const closeIfSaved = (saved: boolean) => saved && close();
  const awake = () => state.userState === "AWAKE";
  const scheduledLamp = () => {
    const current = dialog();
    return current?.kind === "schedule" ? state.lamps.find((lamp) => lamp.id === current.lampId) : undefined;
  };

  createEffect(
    () => state.error,
    (error) => {
      if (!error) return;
      const timer = setTimeout(lamps.dismissError, 4000);
      return () => clearTimeout(timer);
    },
  );

  const changeMode = (id: string, mode: ControlMode) => {
    if (mode === "SCHEDULE" && !state.schedules.some((schedule) => schedule.lampId === id)) {
      open({ kind: "schedule", lampId: id });
      return;
    }
    const next = withControlMode(id, mode, [...state.schedules], [...state.excluded]);
    void lamps.saveAutomation(next.excluded, next.schedules);
  };

  const scheduler = (onClose?: () => void) => (
    <Scheduler
      settings={state}
      onClose={onClose}
      onSave={(settings) => {
        void lamps.saveScheduler(settings);
        onClose?.();
      }}
    />
  );

  return (
    <div class="app">
      <header>
        <h1>Hue Manager</h1>
        <Show when={!wide()}>
          <div class="menu">
            <button
              class="icon-button"
              aria-label="Menu"
              aria-expanded={menuOpen() ? "true" : "false"}
              onClick={() => setMenuOpen((value) => !value)}
            >
              <MenuIcon />
            </button>
            <Show when={menuOpen()}>
              <div class="backdrop" onClick={() => setMenuOpen(false)} />
              <nav>
                <button onClick={() => open({ kind: "scheduler" })}>Schedule</button>
                <Show when={!inlineModes()}>
                  <button onClick={() => open({ kind: "automation" })}>Lamps</button>
                </Show>
                <button onClick={() => open({ kind: "button" })}>Button</button>
                <button onClick={() => open({ kind: "mcp" })}>MCP</button>
                <button onClick={() => props.onLogout()}>Logout</button>
              </nav>
            </Show>
          </div>
        </Show>
      </header>

      <div class="layout">
        <Show when={wide()}>
          <aside>
            <h2>Settings</h2>
            <div class="row">
              <button class="text" onClick={() => open({ kind: "button" })}>
                Button
              </button>
              <button class="text" onClick={() => open({ kind: "mcp" })}>
                MCP
              </button>
            </div>
            <hr />
            {scheduler()}
            <hr />
            <button class="outlined" onClick={() => props.onLogout()}>
              Logout
            </button>
          </aside>
        </Show>

        <main>
          <section class="card status">
            <div>
              <Show when={state.automationMode}>
                <p class="primary">Automation: {MODE_NAMES[state.automationMode] ?? state.automationMode}</p>
              </Show>
              <Show when={state.automationColor}>
                {(color) => (
                  <p class="small muted row">
                    <span
                      class="swatch small-swatch"
                      style={{ background: configColor({ ...color(), brightness: color().brightness || 254 }) }}
                    />
                    Target: {color().description}
                  </p>
                )}
              </Show>
              <p class="small muted">Evening time: {state.pseudoSunset}</p>
            </div>
            <button class={["filled", "power", { danger: awake() }]} onClick={() => void lamps.toggleAll(!awake())}>
              {awake() ? "Lamps off" : "Lamps on"}
            </button>
          </section>

          <Show
            when={state.lamps.length > 0}
            fallback={
              <div class="center">
                <Show when={state.loading} fallback={<p class="muted">No lamps found</p>}>
                  <div class="spinner" role="status" aria-label="Loading" />
                </Show>
              </div>
            }
          >
            <div class="grid">
              <For each={state.lamps} keyed={(lamp) => lamp.id}>
                {(lamp) => (
                  <LampCard
                    lamp={lamp()}
                    lamps={lamps}
                    mode={controlMode(lamp().id, state.schedules, state.excluded)}
                    onModeChange={inlineModes() ? (mode) => changeMode(lamp().id, mode) : undefined}
                    onEditSchedule={() => open({ kind: "schedule", lampId: lamp().id })}
                  />
                )}
              </For>
            </div>
          </Show>
        </main>
      </div>

      <footer>{__BUILD_COMMIT__}</footer>
      <Show when={state.error}>
        {(error) => (
          <div class="toast" role="alert" onClick={lamps.dismissError}>
            {error()}
          </div>
        )}
      </Show>

      <Show when={dialog()?.kind === "mcp"}>
        <McpDialog onClose={close} />
      </Show>
      <Show when={dialog()?.kind === "button"}>
        <ButtonDialog
          sensors={state.sensors}
          selected={state.toggleButtonSensorId}
          onRefresh={() => void lamps.loadSensors()}
          onClose={close}
          onSave={(sensorId) => {
            void lamps.saveToggleButton(sensorId);
            close();
          }}
        />
      </Show>
      <Show when={dialog()?.kind === "automation"}>
        <AutomationDialog
          lamps={state.lamps}
          excluded={state.excluded}
          schedules={state.schedules}
          saving={state.saving}
          onClose={close}
          onSave={(excluded, schedules) => void lamps.saveAutomation(excluded, schedules).then(closeIfSaved)}
        />
      </Show>
      <Show when={scheduledLamp()}>
        {(lamp) => (
          <ScheduleDialog
            lamp={lamp()}
            current={state.schedules.find((schedule) => schedule.lampId === lamp().id)}
            timezone={state.timezone}
            saving={state.saving}
            onClose={close}
            onSave={(schedule) => void lamps.saveSchedule(lamp().id, schedule).then(closeIfSaved)}
          />
        )}
      </Show>
      <Show when={dialog()?.kind === "scheduler"}>{scheduler(close)}</Show>
    </div>
  );
}
