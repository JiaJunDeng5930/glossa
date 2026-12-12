// A content script shares its DOM with the host page. Only a browser
// input event can authorize sending a sentence or adding a card.
export function isUserInput(event: Event): boolean {
  return event.isTrusted;
}
