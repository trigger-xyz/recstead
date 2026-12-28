<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
import { withBase } from 'vitepress';

/** `still`: the picture does not move, so there is nothing to replace for people who prefer less motion. */
const { name, alt, width = 544, height = 114, still = false } = defineProps<{ name: string; alt: string; width?: number; height?: number; still?: boolean }>();
const appearances = [
  { appearance: 'light', file: name },
  { appearance: 'dark', file: `${name}-dark` },
];
// The moving picture has more bytes than the rest of the page. It loads when somebody gets to see it.
const seen = ref(still);
const pictures = useTemplateRef<HTMLElement[]>('pictures');
let observer: IntersectionObserver | undefined;
onMounted(() => {
  if (still) return;
  observer = new IntersectionObserver(entries => {
    if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
    seen.value = true;
    observer?.disconnect();
  });
  for (const picture of pictures.value ?? []) observer.observe(picture);
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <picture v-for="{ appearance, file } in appearances" :key="file" ref="pictures" class="component-picture" :class="appearance">
    <source v-if="!still" media="(prefers-reduced-motion: reduce)" :srcset="withBase(`/${file}-still.webp`)">
    <img :src="withBase(`/${file}${seen ? '' : '-still'}.webp`)" :alt="alt" :width="width" :height="height" loading="lazy">
  </picture>
</template>
