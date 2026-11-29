import { createSignal, Show } from "solid-js";
import { api, errorMessage } from "../api.ts";

export function Login(props: { notice: string | null; onLogin: (token: string) => void }) {
  const [password, setPassword] = createSignal("");
  const [visible, setVisible] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const value = password();
    if (!value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      props.onLogin((await api.login(value)).token);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main class="center">
      <form class="card login" onSubmit={submit}>
        <h1>Hue Manager</h1>
        <p class="muted">Enter your password to continue</p>
        <label class="field">
          <span>Password</span>
          <span class="row">
            <input
              type={visible() ? "text" : "password"}
              autocomplete="current-password"
              value={password()}
              disabled={busy()}
              onInput={(event) => setPassword(event.currentTarget.value)}
            />
            <button type="button" class="text" onClick={() => setVisible((value) => !value)}>
              {visible() ? "Hide" : "Show"}
            </button>
          </span>
        </label>
        <Show when={error() ?? props.notice}>
          {(message) => (
            <p class="error" role="alert">
              {message()}
            </p>
          )}
        </Show>
        <button class="filled" disabled={busy() || !password().trim()}>
          {busy() ? "Logging in..." : "Login"}
        </button>
      </form>
    </main>
  );
}
