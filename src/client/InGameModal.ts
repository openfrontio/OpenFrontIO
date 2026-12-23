// The type-only use below is erased at runtime; keep this to register the dialog.
// oxlint-disable-next-line import/no-duplicates -- Required custom-element registration.
import "./components/ConfirmDialog";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { gamePortal } from "./GamePortal";
import { translateText } from "./Utils";

/**
 * Promise-based, imperative replacements for the native `confirm()` / `alert()`
 * browser dialogs, for use during gameplay (portals disallow native prompts
 * inside the game frame). These wrap the shared <confirm-dialog> component so
 * the styling stays consistent with the rest of the app, and are callable from
 * non-Lit contexts (WebSocket handlers, popstate, etc.).
 *
 * While a pop-up is displayed we report gameplay as stopped to the portal, and
 * resume it once dismissed.
 */
function showDialog(
  props: Partial<ConfirmDialog>,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  const dialog = document.createElement("confirm-dialog") as ConfirmDialog;
  Object.assign(dialog, props);

  void gamePortal.gameplayStop();
  document.body.appendChild(dialog);

  return new Promise<boolean>((resolve) => {
    let open = true;
    const done = (result: boolean) => {
      if (!open) return;
      open = false;
      stopAbort();
      dialog.remove();
      void gamePortal.gameplayStart();
      resolve(result);
    };
    dialog.addEventListener("confirm", () => done(true));
    dialog.addEventListener("cancel", () => done(false));
    const onAbort = () => done(false);
    signal?.addEventListener("abort", onAbort);
    const stopAbort = () => signal?.removeEventListener("abort", onAbort);
  });
}

/**
 * In-game replacement for `confirm()`. Resolves true when confirmed.
 * `options` overrides the dialog's presentation (variant, texts, heading)
 * for confirmations that aren't destructive-red by nature. Aborting `signal`
 * closes the dialog as if cancelled, for a question that no longer applies.
 */
export function showInGameConfirm(
  message: string,
  options?: Partial<ConfirmDialog>,
  signal?: AbortSignal,
): Promise<boolean> {
  return showDialog(
    {
      message,
      variant: "danger",
      buttons: "confirmCancel",
      ...options,
    },
    signal,
  );
}

/** In-game replacement for `alert()`. Resolves once dismissed. */
export function showInGameAlert(
  message: string,
  options?: Partial<ConfirmDialog>,
): Promise<boolean> {
  return showDialog({
    message,
    variant: "warning",
    buttons: "confirmOnly",
    confirmText: translateText("common.close"),
    ...options,
  });
}
