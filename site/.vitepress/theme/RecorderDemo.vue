<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef } from 'vue';

const host = useTemplateRef<HTMLElement>('host');
let unmount: (() => void) | undefined;
onMounted(async () => {
  const { mount } = await import('../../demo/mount');
  // The page may have been left while the demo was loading.
  if (host.value) unmount = mount(host.value);
});
// Leaving the page unmounts the React hook, which releases the microphone.
onBeforeUnmount(() => unmount?.());
</script>

<template>
  <div ref="host" class="recorder-host">
    <div class="recorder" aria-hidden="true">
      <p class="recorder-microphone">Microphone off</p>
      <p class="recorder-clock">0:00.0</p>
    </div>
  </div>
</template>
