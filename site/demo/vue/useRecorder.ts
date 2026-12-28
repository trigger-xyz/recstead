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
