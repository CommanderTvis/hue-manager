import { createEffect, createSignal } from "solid-js";
import { api } from "../api.ts";

interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  reset(widget: string): void;
  remove(widget: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** The login challenge, if the server has Turnstile configured. */
export function createTurnstile() {
  const [siteKey, setSiteKey] = createSignal<string | null>(null);
  const [token, setToken] = createSignal("");
  let container!: HTMLDivElement;
  let widget: string | undefined;

  // Retries until the server answers: without the site key a protected server rejects every login.
  const load = (): unknown =>
    api.loginOptions().then(
      (options) => setSiteKey(options.turnstileSiteKey),
      () => setTimeout(load, 2000),
    );
  void load();

  createEffect(siteKey, (key) => {
    if (!key) return;
    const render = () => {
      widget = window.turnstile!.render(container, {
        sitekey: key,
        size: "flexible",
        callback: setToken,
        "expired-callback": () => setToken(""),
      });
    };
    const script = document.createElement("script");
    if (window.turnstile) render();
    else {
      script.src = SCRIPT;
      script.onload = render;
      document.head.append(script);
    }
    return () => {
      script.onload = null;
      if (widget) window.turnstile?.remove(widget);
      widget = undefined;
    };
  });

  return {
    token,
    pending: () => siteKey() !== null && !token(),
    /** A token is single use: ask for a new one after each attempt. */
    reset: () => {
      setToken("");
      if (widget) window.turnstile?.reset(widget);
    },
    Widget: () => <div ref={(element) => (container = element)} hidden={!siteKey()} />,
  };
}
