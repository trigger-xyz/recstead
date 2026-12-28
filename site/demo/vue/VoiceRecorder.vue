<script setup lang="ts">
import { computed } from 'vue';
import { useRecorder } from './useRecorder';

const { recorder, snapshot, url } = useRecorder({ maxActiveMs: 60_000 });
const recording = computed(() => snapshot.value.status === 'recording');
/** The browser asks for the microphone, or completes the file. */
const waiting = computed(() => !['idle', 'recording', 'ready', 'failed'].includes(snapshot.value.status));
const toggle = () => {
  if (waiting.value) return;
  const command = recording.value ? recorder.stop() : recorder.start();
  // The template shows what went wrong.
  command.catch(() => {});
};
</script>

<template>
  <div class="voice-recorder">
    <button type="button" :aria-disabled="waiting" @click="toggle">
      {{ recording ? 'Stop' : waiting ? 'One moment…' : 'Record' }}
    </button>
    <p v-if="snapshot.error" role="alert">{{ snapshot.error.message }}</p>
    <audio v-if="url" controls :src="url" />
  </div>
</template>
