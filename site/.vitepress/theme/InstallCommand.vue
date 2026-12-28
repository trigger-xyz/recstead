<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';

const command = 'npm install recstead';
const feedback = ref('');
let timeout: ReturnType<typeof setTimeout>;
async function copy() {
  clearTimeout(timeout);
  try {
    await navigator.clipboard.writeText(command);
    feedback.value = 'Copied';
  } catch {
    feedback.value = 'Select the command to copy it manually.';
  }
  timeout = setTimeout(() => { feedback.value = ''; }, 3000);
}
onBeforeUnmount(() => clearTimeout(timeout));
</script>

<template>
  <div class="install">
    <code>{{ command }}</code>
    <button aria-label="Copy install command" title="Copy install command" @click="copy">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path v-if="feedback === 'Copied'" d="m5 12 4 4L19 6" />
        <g v-else><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2"/></g>
      </svg>
    </button>
    <span role="status">{{ feedback }}</span>
  </div>
</template>
