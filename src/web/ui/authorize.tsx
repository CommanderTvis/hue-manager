import { createSignal, Show } from "solid-js";
import { api, errorMessage } from "../api.ts";

export function Authorize(props: { reauthorization: boolean; onRetry: () => void }) {
  const [error, setError] = createSignal<string | null>(null);

  async function start() {
    setError(null);
    // Opened before the request: browsers block popups that do not follow a click directly.
    const page = window.open("", "_blank");
    try {
      const { authorizationUrl } = await api.authorizationUrl();
      if (page) page.location.href = authorizationUrl;
      else location.href = authorizationUrl;
    } catch (failure) {
      page?.close();
      setError(errorMessage(failure));
    }
  }

  return (
    <main class="center">
      <h1>{props.reauthorization ? "Session Expired" : "Philips Hue Not Authorized"}</h1>
      <section class="card authorize">
        <p>
          {props.reauthorization
            ? "Your Philips Hue session has expired. Please re-authorize to continue."
            : "The server is not authorized to your Philips Hue account yet."}
        </p>
        <p>To set up the connection:</p>
        <ol>
          <li>Click 'Start Authorizing' below to open the Philips Hue login page</li>
          <li>Log in with your Philips Hue account</li>
          <li>Press the link button on your Hue Bridge when prompted</li>
          <li>Click 'Complete Setup' in the browser</li>
        </ol>
        <p class="muted">Once the account is linked, click 'Check Again' to continue.</p>
        <Show when={error()}>{(message) => <p class="error">{message()}</p>}</Show>
        <button class="filled" onClick={start}>
          Start Authorizing
        </button>
        <button class="outlined" onClick={() => props.onRetry()}>
          Check Again
        </button>
      </section>
    </main>
  );
}
