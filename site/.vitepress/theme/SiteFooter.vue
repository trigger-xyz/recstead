<script setup lang="ts">
import { withBase } from 'vitepress';
</script>

<template>
  <nav class="site-footer" aria-label="Recstead elsewhere">
    <a class="wordmark" :href="withBase('/')"><img :src="withBase('/icon.svg')" width="22" height="22" alt="">Recstead</a>
    <a href="https://github.com/trigger-xyz/recstead/blob/main/LICENSE">MIT license</a>
    <a href="https://www.npmjs.com/package/recstead">npm</a>
    <a href="https://github.com/trigger-xyz/recstead">GitHub</a>
  </nav>
</template>
