/**
 * Closing the search window of VitePress loses the place of people who use the keyboard. This gives the focus back to
 * where it was. If a result was chosen, the focus belongs to the heading that VitePress goes to. Returns its cleanup.
 */
export function keepFocus(): () => void {
  let before: HTMLElement | null = null;
  let chosen = false;
  /** Enter went down in the window. It can still be down when that has closed. */
  let held = false;
  const inSearch = (target: EventTarget | null) => target instanceof Element && target.closest('.VPLocalSearchBox') !== null;
  const remember = ({ target }: FocusEvent) => { if (target instanceof HTMLElement && !inSearch(target)) before = target; };
  const choose = (event: KeyboardEvent | MouseEvent) => {
    const { target } = event;
    if (!(target instanceof Element)) return;
    if (event instanceof KeyboardEvent) {
      if (event.key !== 'Enter' || event.isComposing) return;
      if (!event.repeat) held = inSearch(target);
      if (!held) return;
      const button = target.closest('button') !== null;
      // The window closes while the key is still down. What has the focus then would be pressed too, such as Record or Search.
      if (event.repeat || !button) event.preventDefault();
      if (inSearch(target) && !button) chosen = document.querySelector('.VPLocalSearchBox .result.selected') !== null;
    } else if (inSearch(target)) chosen = target.closest('.result') !== null;
  };
  const isWindow = (node: Node) => node instanceof Element && node.classList.contains('VPLocalSearchBox');
  const observer = new MutationObserver(changes => {
    for (const { addedNodes, removedNodes } of changes) {
      if ([...addedNodes].some(isWindow)) chosen = false;
      // Safari gives a button no focus when it is clicked.
      if ([...removedNodes].some(isWindow) && !chosen) (before?.isConnected ? before : document.querySelector<HTMLElement>('.VPNavBarSearchButton'))?.focus({ preventScroll: true });
    }
  });
  document.addEventListener('focusin', remember);
  for (const type of ['keydown', 'click'] as const) document.addEventListener(type, choose, true);
  observer.observe(document.body, { childList: true });
  return () => {
    document.removeEventListener('focusin', remember);
    for (const type of ['keydown', 'click'] as const) document.removeEventListener(type, choose, true);
    observer.disconnect();
  };
}
