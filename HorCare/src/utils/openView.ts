/**
 * Open another screen of the app from anywhere (a link from the payment dialog to the exchange rates, from the rates
 * page to the ledger…). App listens and goes through the same permission and plan checks as the menu.
 */
export const OPEN_VIEW_EVENT = 'horcare:open-view';

export function openView(view: string): void {
  window.dispatchEvent(new CustomEvent<string>(OPEN_VIEW_EVENT, { detail: view }));
}
