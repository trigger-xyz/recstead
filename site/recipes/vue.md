---
title: Record audio in Vue and Nuxt
description: A small composable that records the microphone in Vue, with playback, errors and a microphone that goes off when the user leaves. It also renders on a server.
---

# Record audio in Vue and Nuxt

This is a recorder made with the code below. Press Record, say something, and press Stop:

<VueRecorder />

The sound stays in the page.

## Install

```sh
npm install recstead
```

The library itself needs no framework. For Vue, all it takes is one composable.

## The composable

```ts
// composables/useRecorder.ts
import { getCurrentInstance, onDeactivated, onScopeDispose, shallowRef, watch } from 'vue';
import { createRecorder, type RecorderOptions } from 'recstead';

/** Records the microphone, for as long as the component is on the page. */
export function useRecorder(options?: RecorderOptions) {
  const recorder = createRecorder(options);
  const snapshot = shallowRef(recorder.getSnapshot());
  recorder.subscribe(() => { snapshot.value = recorder.getSnapshot(); });
  // This releases the microphone, also if the browser still asks for it.
  onScopeDispose(() => { void recorder.dispose(); });
  // <KeepAlive> keeps a component that nobody sees any more. This ends a recording there, also one that the browser is
  // still completing, because the microphone is on until then. A finished one stays for the return.
  if (getCurrentInstance()) onDeactivated(() => {
    if (['acquiring', 'initializing', 'recording', 'paused', 'stopping'].includes(snapshot.value.status)) void recorder.cancel();
  });

  /** For an audio element, once there is a recording. */
  const url = shallowRef<string>();
  watch(() => snapshot.value.result, (result, _before, onCleanup) => {
    const made = result ? URL.createObjectURL(result.blob) : undefined;
    url.value = made;
    onCleanup(() => { if (made) URL.revokeObjectURL(made); });
  });
  return { recorder, snapshot, url };
}
```

`snapshot` has everything a page shows: the [status](../guide/api.md#observe-state), the result, and an error with a text and a code. It changes only when one of these changes, so `shallowRef` is enough.

## A recorder

```vue
<!-- components/VoiceRecorder.vue -->
<script setup lang="ts">
import { computed } from 'vue';
import { useRecorder } from '../composables/useRecorder';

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
```

Nuxt imports `useRecorder` by itself if the file is in `app/composables`, or in `composables` before Nuxt 4. Rendering this on a server is safe: the recorder reads no browser API before somebody presses the button.

## Send the recording

`stop()` resolves with the [result](../guide/api.md#results-and-failures), or with `null` if there is no recording. The file is `result.blob`. Its name fits its format, `recording.webm`, `recording.ogg` or `recording.m4a`, because [each browser records its own](../problems/recording-formats.md):

```ts
async function send() {
  const result = await recorder.stop();
  if (!result) return;
  const form = new FormData();
  form.append('file', result.blob);
  await fetch('/api/recordings', { method: 'POST', body: form });
}
```

## Pause, time and level

- `recorder.pause()` and `recorder.resume()` do what they say.
- For a clock, add up `snapshot.value.timing`: [`activeMs`, and the time since `activeSince`](../guide/api.md#observe-state). Pauses do not count.
- For a waveform, take the stream from [`recorder.getAnalysisStream()`](../guide/api.md#listen-while-recording).

## Without a library

`MediaRecorder` alone works too. These are the parts that go wrong later: [the microphone stays on](../problems/microphone-stays-on.md), [the player shows no length](../problems/no-duration.md), and [recordings from Firefox do not play in Chrome](../problems/firefox-webm.md).
