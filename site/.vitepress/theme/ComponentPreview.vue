<script setup lang="ts">
import { withBase } from 'vitepress';

defineProps<{ title: string }>();
</script>

<template>
  <iframe class="component-preview" :src="withBase('/preview/index.html')" :title="title" allow="microphone" loading="lazy" />
</template>
