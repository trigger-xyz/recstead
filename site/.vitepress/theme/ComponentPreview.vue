<script setup lang="ts">
import { withBase } from 'vitepress';

defineProps<{ name: string; title: string }>();
</script>

<template>
  <iframe class="component-preview" :src="withBase(`/preview/index.html?component=${name}`)" :title="title" allow="microphone" loading="lazy" />
</template>
