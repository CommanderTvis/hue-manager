import { createSignal } from "solid-js";
import { hexToHueSat, hueSatToHex } from "../color.ts";

export interface HueSat {
  hue: number;
  saturation: number;
}

/** Hue runs counterclockwise from red at 3 o'clock; saturation grows from the white center. */
function colorAt(event: PointerEvent & { currentTarget: HTMLElement }): HueSat {
  const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
  const x = event.clientX - left - width / 2;
  const y = top + height / 2 - event.clientY;
  const turn = (Math.atan2(y, x) / (2 * Math.PI) + 1) % 1;
  return {
    hue: Math.floor(turn * 65535),
    saturation: Math.round(Math.min(1, Math.hypot(x, y) / (width / 2)) * 254),
  };
}

const thumbPosition = ({ hue, saturation }: HueSat) => {
  const angle = (hue / 65535) * 2 * Math.PI;
  const radius = (saturation / 254) * 50;
  return { left: `${50 + radius * Math.cos(angle)}%`, top: `${50 - radius * Math.sin(angle)}%` };
};

/** Color wheel with a preview and a hex field. `onPick` fires on release or a complete hex code. */
export function ColorEditor(props: {
  value: HueSat;
  compact?: boolean;
  disabled?: boolean;
  onPick: (value: HueSat) => void;
}) {
  // Hue and saturation are kept apart from the hex text: white has no hue to recover from it.
  const [color, setColor] = createSignal<HueSat>(() => ({ hue: props.value.hue, saturation: props.value.saturation }));
  const [hex, setHex] = createSignal(() => hueSatToHex(color().hue, color().saturation).slice(1));
  let dragging = false;

  return (
    <div class={["color-editor", { compact: props.compact }]}>
      <div class="wheel-area">
        <div
          class={["wheel", { disabled: props.disabled }]}
          role="img"
          aria-label="Color wheel"
          onPointerDown={(event) => {
            if (props.disabled || event.button !== 0) return;
            dragging = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            setColor(colorAt(event));
          }}
          onPointerMove={(event) => dragging && setColor(colorAt(event))}
          onPointerUp={(event) => {
            if (!dragging) return;
            dragging = false;
            const picked = colorAt(event);
            setColor(picked);
            props.onPick(picked);
          }}
          onPointerCancel={() => {
            dragging = false;
            setColor({ ...props.value });
          }}
        >
          <span class="thumb" style={thumbPosition(color())} />
        </div>
      </div>
      <div class="color-side">
        <span class="preview" style={{ background: hueSatToHex(color().hue, color().saturation) }} />
        <fieldset class="hex">
          <legend>Hex</legend>
          <span>#</span>
          <input
            aria-label="Hex color"
            placeholder="rrggbb"
            maxlength="7"
            spellcheck={false}
            autocapitalize="none"
            value={hex()}
            disabled={props.disabled}
            onInput={(event) => {
              const next = event.currentTarget.value.replace(/[^0-9a-f]/gi, "").slice(0, 6);
              event.currentTarget.value = next;
              if (next.length < 6) {
                setHex(next);
                return;
              }
              const picked = hexToHueSat(`#${next}`);
              setColor(picked);
              props.onPick(picked);
            }}
          />
        </fieldset>
      </div>
    </div>
  );
}
