<script setup lang="ts">
import { withBase } from 'vitepress';

const { name, alt } = defineProps<{ name: string; alt: string }>();
const appearances = [
  { appearance: 'light', file: name },
  { appearance: 'dark', file: `${name}-dark` },
];
</script>

<template>
  <picture v-for="{ appearance, file } in appearances" :key="file" class="component-picture" :class="appearance">
    <source media="(prefers-reduced-motion: reduce)" :srcset="withBase(`/${file}-still.webp`)">
    <img :src="withBase(`/${file}.webp`)" :alt="alt" width="544" height="114" loading="lazy">
  </picture>
</template>
