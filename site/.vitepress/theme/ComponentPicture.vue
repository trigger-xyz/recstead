<script setup lang="ts">
import { withBase } from 'vitepress';

/** `still`: the picture does not move, so there is nothing to replace for people who prefer less motion. */
const { name, alt, width = 544, height = 114, still = false } = defineProps<{ name: string; alt: string; width?: number; height?: number; still?: boolean }>();
const appearances = [
  { appearance: 'light', file: name },
  { appearance: 'dark', file: `${name}-dark` },
];
</script>

<template>
  <picture v-for="{ appearance, file } in appearances" :key="file" class="component-picture" :class="appearance">
    <source v-if="!still" media="(prefers-reduced-motion: reduce)" :srcset="withBase(`/${file}-still.webp`)">
    <img :src="withBase(`/${file}.webp`)" :alt="alt" :width="width" :height="height" loading="lazy">
  </picture>
</template>
