import assert from 'node:assert/strict';
import type { Plugin } from 'vitepress';

/** What the search window of VitePress says about itself to people who cannot see it, and what it should say. */
const corrections = [
  // A button that has a list, without a name.
  [`role="button"
      :aria-owns="results?.length ? 'localsearch-list' : undefined"
      aria-expanded="true"
      aria-haspopup="listbox"`, `role="dialog"
      aria-modal="true"`],
  // The window, its field and its results all take their name from this label, which is only a picture.
  [`<span aria-hidden="true" class="vpi-search search-icon local-search-icon" />
          </label>`, `<span aria-hidden="true" class="vpi-search search-icon local-search-icon" />
            <span class="visually-hidden">Search the documentation</span>
          </label>`],
  // Without a type it sends the form of the field, and Enter on it would go to the selected result instead of closing the window.
  [`class="back-button"`, `type="button"
              class="back-button"`],
  // Each option of the list has a link inside, but an option cannot contain another control. The link becomes the option.
  [`:id="'localsearch-item-' + index"
            :aria-selected="selectedIndex === index ? 'true' : 'false'"
            role="option"
          >
            <a
`, `role="presentation"
          >
            <a
              :id="'localsearch-item-' + index"
              :aria-selected="selectedIndex === index ? 'true' : 'false'"
              role="option"
              tabindex="-1"
`],
] as const;

export const correctSearch: Plugin = {
  name: 'recstead:search',
  enforce: 'pre',
  transform(code, id) {
    if (!id.endsWith('/VPLocalSearchBox.vue')) return null;
    return corrections.reduce((text, [wrong, right]) => {
      assert.equal(text.split(wrong).length, 2, `VitePress has changed its search window. See whether this still needs a correction: ${wrong}`);
      return text.replace(wrong, () => right);
    }, code);
  },
};
