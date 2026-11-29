import { createEffect, createSignal, Match, Switch } from "solid-js";
import type { StatusResponse } from "../shared/api.ts";
import { api, session } from "./api.ts";
import { Authorize } from "./ui/authorize.tsx";
import { Login } from "./ui/login.tsx";
import { MainScreen } from "./ui/main-screen.tsx";

type Bridge = "checking" | "connected" | "needs-authorization" | "needs-reauthorization";

const bridgeState = (status: StatusResponse): Bridge =>
  status.needsLinking
    ? "needs-authorization"
    : status.needsReauthorization
      ? "needs-reauthorization"
      : status.connected
        ? "connected"
        : "needs-authorization";

export function App() {
  const [loggedIn, setLoggedIn] = createSignal(session.token !== null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [bridge, setBridge] = createSignal<Bridge>("checking");

  const logout = (message: string | null = null) => {
    session.token = null;
    setNotice(message);
    setBridge("checking");
    setLoggedIn(false);
  };
  session.expired = () => logout("Session expired — please log in again");

  const checkBridge = () => api.status().then((status) => setBridge(bridgeState(status)));

  // Retries until the server answers, so a restart does not leave the app on the spinner.
  createEffect(
    () => loggedIn() && bridge() === "checking",
    (waiting) => {
      if (!waiting) return;
      let timer: ReturnType<typeof setTimeout>;
      const attempt = () => checkBridge().catch(() => (timer = setTimeout(attempt, 2000)));
      void attempt();
      return () => clearTimeout(timer);
    },
  );

  return (
    <Switch
      fallback={
        <main class="center">
          <div class="spinner" role="status" aria-label="Loading" />
        </main>
      }
    >
      <Match when={!loggedIn()}>
        <Login
          notice={notice()}
          onLogin={(token) => {
            session.token = token;
            setNotice(null);
            setLoggedIn(true);
          }}
        />
      </Match>
      <Match when={bridge() === "needs-authorization" || bridge() === "needs-reauthorization"}>
        <Authorize reauthorization={bridge() === "needs-reauthorization"} onRetry={() => checkBridge().catch(() => {})} />
      </Match>
      <Match when={bridge() === "connected"}>
        <MainScreen onLogout={() => logout()} />
      </Match>
    </Switch>
  );
}
