<script setup lang="ts">
import { onUnmounted, ref } from 'vue';

// Completes or converts a recording that the visitor chooses. The file stays in the page.
const { to } = defineProps<{ to: 'webm' | 'wav' }>();
const title = to === 'wav' ? 'Convert a recording here' : 'Repair a recording here';
const rate = ref(16_000);
const message = ref('');
const result = ref<{ url: string; name: string }>();
const picture = ref(false);
let chosen: File | undefined;
let run = 0;

function clear(): void {
  if (result.value) URL.revokeObjectURL(result.value.url);
  result.value = undefined;
  picture.value = false;
}

async function convert(): Promise<void> {
  const file = chosen;
  const current = ++run;
  clear();
  message.value = file ? 'Reading the file…' : '';
  if (!file) return;
  let made: File | undefined;
  try {
    made = to === 'wav' ? await (await import('recstead/wav')).toWav(file, rate.value) : await (await import('recstead/webm')).fixWebmDuration(file);
  } catch { /* The text below says so. */ }
  // A second file or a new rate can overtake the first one.
  if (current !== run) return;
  if (!made) message.value = to === 'wav' ? 'This browser finds no sound that it can decode in this file.' : 'This file cannot be read.';
  else if (made === file) message.value = 'The file is unchanged. It already says how long it is, or its length could not be found.';
  else {
    message.value = to === 'wav' ? `Converted to WAV, ${Math.ceil(made.size / 1000).toLocaleString('en')} KB.` : 'Repaired. The file now says how long it is.';
    result.value = { url: URL.createObjectURL(made), name: to === 'wav' ? made.name : made.name.replace(/(?=\.\w+$|$)/, '-fixed') };
  }
}

function choose(event: Event): void {
  chosen = (event.target as HTMLInputElement).files?.[0];
  void convert();
}
onUnmounted(() => { run++; clear(); });
</script>

<template>
  <section class="recording-tool" :aria-label="title">
    <p class="title">{{ title }}</p>
    <noscript><p>Enable JavaScript to use this tool.</p></noscript>
    <div class="fields">
      <label>
        {{ to === 'wav' ? 'Your recording' : 'Your WebM file' }}
        <input type="file" :accept="to === 'wav' ? 'audio/*,video/*' : '.webm,.mkv,audio/webm,video/webm'" @change="choose">
      </label>
      <label v-if="to === 'wav'">
        Samples a second
        <select v-model.number="rate" @change="convert">
          <option v-for="value in [8000, 16000, 24000, 44100, 48000]" :key="value" :value="value">{{ value.toLocaleString('en') }}</option>
        </select>
      </label>
    </div>
    <p role="status">{{ message }}</p>
    <template v-if="result">
      <video :class="{ picture }" controls preload="metadata" :src="result.url" aria-label="The result" @loadedmetadata="picture = ($event.target as HTMLVideoElement).videoWidth > 0" />
      <a :href="result.url" :download="result.name">Download {{ result.name }}</a>
    </template>
    <p class="note">The file stays in your browser. Nothing is uploaded.</p>
  </section>
</template>
