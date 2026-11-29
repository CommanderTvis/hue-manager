import type { Element } from "solid-js";

/** A modal `<dialog>`, open for as long as it is rendered. */
export function Dialog(props: {
  title: string;
  /** Blocks dismissal while saving. */
  busy?: boolean;
  onClose: () => void;
  actions: Element;
  children: Element;
}) {
  const close = () => {
    if (!props.busy) props.onClose();
  };
  return (
    <dialog
      ref={(element) => queueMicrotask(() => element.isConnected && !element.open && element.showModal())}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      // Only a press on the backdrop targets the dialog element itself.
      onPointerDown={(event) => event.target === event.currentTarget && close()}
    >
      <div class="dialog">
        <h2>{props.title}</h2>
        <div class="dialog-content">{props.children}</div>
        <div class="actions">{props.actions}</div>
      </div>
    </dialog>
  );
}
