<script setup lang="ts">
import DefaultTheme from 'vitepress/theme-without-fonts';
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { useData, withBase } from 'vitepress';
import { keepFocus } from './search.js';

const { page, theme } = useData();
/** The part of the site that a page is in, for the line above its title. The list of a part needs none. */
const section = computed(() => {
  const [name, file] = page.value.relativePath.split('/');
  return file !== 'index.md' && theme.value.sidebar.find((group: { items: { link: string }[] }) => group.items[0].link.startsWith(`/${name}/`));
});
let leave: (() => void) | undefined;
onMounted(() => {
  leave = keepFocus();
  // From here on everything on the page works. The plain menu goes, and what has the focus in it would lose it.
  const inMenu = document.activeElement?.closest('.plain-menu');
  document.documentElement.classList.add('ready');
  if (inMenu) document.querySelector<HTMLElement>('.VPNavBarHamburger')?.focus();
});
onBeforeUnmount(() => leave?.());
</script>

<template>
  <DefaultTheme.Layout>
    <template #doc-before>
      <nav v-if="section" class="section-label" aria-label="Section">
        <a v-if="section.link" :href="withBase(section.link)">{{ section.text }}</a>
        <span v-else>{{ section.text }}</span>
      </nav>
    </template>
    <template #not-found>
      <main class="missing">
        <div class="section-label">404</div>
        <h1>Page not found<span>.</span></h1>
        <p>Check the address or try searching the docs.</p>
        <a class="start-link" :href="withBase('/')">Back to Recstead <span aria-hidden="true">→</span></a>
      </main>
    </template>
    <template #nav-bar-content-after>
      <details class="plain-menu">
        <summary>Menu</summary>
        <a v-for="item in theme.nav" :key="item.link" :href="withBase(item.link)">{{ item.text }}</a>
      </details>
    </template>
    <template #doc-after><SiteFooter /></template>
    <template #layout-bottom>
      <!-- With another address the browser asks for the page again, and does not take the one that it has kept.
        The target keeps the router of the site from treating it as a page that is here already. -->
      <p class="late" role="note" data-nosnippet>This page is still loading. If a button does nothing, <a href="?reload" target="_self">reload the page</a>.</p>
    </template>
  </DefaultTheme.Layout>
</template>
