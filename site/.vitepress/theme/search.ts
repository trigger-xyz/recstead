/**
 * The search window of VitePress has no name, and closing it loses the place of people who use the keyboard.
 * Watches for the window, names it, and gives the focus back. Returns its cleanup.
 */
export function improveSearch(): () => void {
  const isSearch = (node: Node): node is HTMLElement => node instanceof HTMLElement && node.classList.contains('VPLocalSearchBox');
  let before: HTMLElement | null = null;
  const remember = ({ target }: FocusEvent) => {
    if (target instanceof HTMLElement && !target.closest('.VPLocalSearchBox')) before = target;
  };
  const observer = new MutationObserver(changes => {
    for (const { addedNodes, removedNodes } of changes) {
      for (const node of addedNodes) if (isSearch(node)) {
        node.setAttribute('role', 'dialog');
        node.setAttribute('aria-modal', 'true');
        for (const name of ['aria-expanded', 'aria-haspopup']) node.removeAttribute(name);
        // The window, its field and its results all take their name from this label, which is only a picture.
        const label = document.createElement('span');
        label.className = 'visually-hidden';
        label.textContent = 'Search the documentation';
        node.querySelector('#localsearch-label')?.append(label);
      }
      for (const node of removedNodes) if (isSearch(node)) {
        // Safari gives a button no focus when it is clicked.
        (before?.isConnected ? before : document.querySelector<HTMLElement>('.VPNavBarSearchButton'))?.focus({ preventScroll: true });
      }
    }
  });
  document.addEventListener('focusin', remember);
  observer.observe(document.body, { childList: true });
  return () => { document.removeEventListener('focusin', remember); observer.disconnect(); };
}
