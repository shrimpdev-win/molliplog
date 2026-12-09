/** Some browsers do not focus pointer-activated buttons. Preserve the logical
 * dialog opener before its handler mounts a modal or awaits a confirmation. */
export function focusDialogOpener(event: { currentTarget: HTMLElement }): void {
  event.currentTarget.focus({ preventScroll: true });
}
