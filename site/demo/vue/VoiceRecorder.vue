<script setup lang="ts">
import { computed } from 'vue';
import { useRecorder } from './useRecorder';

const { recorder, snapshot, url } = useRecorder({ maxActiveMs: 60_000 });
const recording = computed(() => snapshot.value.status === 'recording');
/** The browser still asks for the microphone, for a recording that was given up. Nothing starts before the answer. */
const asking = computed(() => snapshot.value.permissionPending && snapshot.value.status !== 'acquiring');
/** The browser asks for the microphone, or completes the file. */
const waiting = computed(() => asking.value || !['idle', 'recording', 'ready', 'failed'].includes(snapshot.value.status));
const press = ({ detail }: MouseEvent) => {
  // The second half of a double click would end what the first has begun.
  if (waiting.value || detail > 1) return;
  const command = recording.value ? recorder.stop() : recorder.start();
  // The template shows what went wrong.
  command.catch(() => {});
};
</script>

<template>
  <div class="voice-recorder">
    <!-- Held down, Enter presses the button again and again. -->
    <button type="button" :aria-disabled="waiting" @click="press" @keydown.enter="event => event.repeat && event.preventDefault()">
      {{ recording ? 'Stop' : waiting ? 'One moment…' : 'Record' }}
    </button>
    <p v-if="asking" role="alert">Answer the browser's microphone request first.</p>
    <p v-if="snapshot.error" role="alert">{{ snapshot.error.message }}</p>
    <audio v-if="url" controls :src="url" />
  </div>
</template>
