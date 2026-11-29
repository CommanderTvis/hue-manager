import { createSignal } from "solid-js";
import { Dialog } from "./dialog.tsx";

export function McpDialog(props: { onClose: () => void }) {
  const url = `${location.origin}/mcp`;
  const [copied, setCopied] = createSignal(false);
  return (
    <Dialog
      title="MCP Configuration"
      onClose={props.onClose}
      actions={
        <button class="text" onClick={() => props.onClose()}>
          Close
        </button>
      }
    >
      <p>MCP clients connect via HTTP OAuth. Add this URL as a connector and complete the OAuth prompt:</p>
      <div class="row spread url">
        <code>{url}</code>
        <button class="text" onClick={() => navigator.clipboard.writeText(url).then(() => setCopied(true))}>
          {copied() ? "Copied" : "Copy"}
        </button>
      </div>
    </Dialog>
  );
}
