<script setup lang="ts">
import { onUnmounted, ref, shallowRef, watch } from 'vue';
import { version } from '../../../package.json';
import type { Finding } from './browser-test.js';

// Tries what the visitor's browser records. scripts/check-devices.mjs presses the second button in browsers on other systems.
const findings = ref<Finding[]>([]);
const step = ref<'ready' | 'running' | 'done'>('ready');
const copied = ref(false);
/** For browsers that do not let the page copy. */
const text = ref('');
let used = '';
const leaving = new AbortController();
onUnmounted(() => { leaving.abort(); });

/** What the microphone has recorded, for the visitor's own ears. */
const recording = shallowRef<File | null>(null);
const url = ref<string>();
watch(recording, (file, _before, onCleanup) => {
  const made = file ? URL.createObjectURL(file) : undefined;
  url.value = made;
  onCleanup(() => { if (made) URL.revokeObjectURL(made); });
});

async function run(sound: 'microphone' | 'tone'): Promise<void> {
  if (step.value === 'running') return;
  used = sound;
  step.value = 'running';
  findings.value = [];
  copied.value = false;
  text.value = '';
  recording.value = null;
  // Browsers start sound only in a click, so this cannot wait until the rest of the code is there.
  const context = typeof AudioContext === 'undefined' ? null : new AudioContext();
  context?.resume().catch(() => {});
  const { signal } = leaving;
  try {
    const { testBrowser } = await import('./browser-test.js');
    const made = await testBrowser({ sound, context, signal, say: found => { findings.value = found; } });
    if (sound === 'microphone') recording.value = made;
  } catch (error) {
    if (!signal.aborted) findings.value = [...findings.value, { id: 'test', title: 'The test itself', ok: false, detail: String(error) }];
  } finally {
    void context?.close();
    step.value = 'done';
  }
}

const mark = (ok: boolean | null) => (ok === null ? '' : ok ? 'Yes' : 'No');
async function copy(): Promise<void> {
  const lines = findings.value.map(({ title, ok, detail }) => `- ${title}: ${[...new Set([mark(ok), detail])].filter(Boolean).join(', ')}`);
  const report = `Recstead ${version}, with ${used === 'tone' ? 'a tone' : 'the microphone'}\n${navigator.userAgent}\n${lines.join('\n')}\n`;
  try {
    await navigator.clipboard.writeText(report);
    copied.value = true;
  } catch { text.value = report; }
}
</script>

<template>
  <section class="recording-tool browser-test" aria-label="Test this browser" :data-step="step" :data-findings="JSON.stringify(findings)">
    <p class="title">Test this browser</p>
    <noscript><p>Enable JavaScript to run the test.</p></noscript>
    <div class="buttons">
      <button type="button" class="main" :aria-disabled="step === 'running'" @click="run('microphone')">Test with the microphone</button>
      <button type="button" :aria-disabled="step === 'running'" @click="run('tone')">Without it, with a tone</button>
    </div>
    <p role="status">{{ step === 'running' ? 'Testing…' : step === 'done' ? 'Finished.' : '' }}</p>
    <table v-if="findings.length">
      <tbody>
        <tr v-for="{ id, title, ok, detail } in findings" :key="id">
          <th scope="row">{{ title }}</th>
          <td :class="{ good: ok === true, bad: ok === false }"><strong v-if="mark(ok)">{{ mark(ok) }}</strong>{{ mark(ok) && detail !== 'Yes' ? `: ${detail}` : mark(ok) ? '' : detail }}</td>
        </tr>
      </tbody>
    </table>
    <template v-if="url">
      <p>Listen to the recording that Recstead made:</p>
      <audio controls :src="url" aria-label="The recording that Recstead made" />
    </template>
    <button v-if="step === 'done'" type="button" @click="copy">{{ copied ? 'Copied' : 'Copy the results' }}</button>
    <pre v-if="text" class="report" tabindex="0" aria-label="The results as text">{{ text }}</pre>
    <p class="note">The sound stays in your browser. Nothing is uploaded.</p>
  </section>
</template>
