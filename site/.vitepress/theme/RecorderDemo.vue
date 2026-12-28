<script lang="ts">
/** Until the first recorder is set up. Only that one can stand in the built page already. */
let first = true;
</script>

<script setup lang="ts">
import { inject, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';

const host = useTemplateRef<HTMLElement>('host');
// In the built page the recorder is there from the start. It stays as it is until the script draws it again.
const face = import.meta.env.SSR ? inject('recorder', '') : first ? document.querySelector('.instrument')?.innerHTML ?? '' : '';
first = false;
const works = ref(false);
let unmount: (() => void) | undefined;
onMounted(async () => {
  try {
    const { mount } = await import('../../demo/mount');
    // The page may have been left while the demo was loading.
    if (host.value) unmount = mount(host.value);
  } catch {
    if (host.value) host.value.textContent = 'Could not load the recorder. Reload the page to try again.';
  }
  works.value = true;
});
// Leaving the page unmounts the React hook, which releases the microphone.
onBeforeUnmount(() => unmount?.());
</script>

<template>
  <div class="recorder-host">
    <div ref="host" class="instrument" :inert="!works" v-html="face" />
    <noscript><p class="privacy">Enable JavaScript to try the recorder.</p></noscript>
    <p class="privacy">
      <svg width="15" height="15" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" aria-hidden="true">
        <rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/>
      </svg>
      Audio stays in this tab. Nothing is uploaded.
    </p>
  </div>
</template>
