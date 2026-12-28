import { createRecorder } from 'recstead';
import { toWav } from 'recstead/wav';

/** One line of the report. `ok` is null for what is neither right nor wrong, and as long as it is being tried. */
export interface Finding { id: string; title: string; ok: boolean | null; detail: string }
type Outcome = Pick<Finding, 'ok' | 'detail'>;

export interface BrowserTest {
  /** The real microphone, or a tone that needs no permission. */
  sound: 'microphone' | 'tone';
  /** Opened in the click, because browsers start no sound without one. The caller closes it. */
  context: AudioContext | null;
  /** Ends the test and lets everything go, for somebody who leaves the page. */
  signal: AbortSignal;
  /** Gets the findings as they grow. The last one is still being tried if its detail is "…". */
  say: (findings: Finding[]) => void;
}

/**
 * How long something took, in seconds. On a busy computer the sound's own clock falls behind the one on the wall,
 * and a recording is only as long as its sound. There a page also hears late that a recording has begun, so the
 * recording can have more than was measured.
 */
type Span = [wall: number, sound: number, late: number];

const TYPES = { WebM: 'audio/webm;codecs=opus', Ogg: 'audio/ogg;codecs=opus', MP4: 'audio/mp4' };
const wait = (ms: number) => new Promise<void>(done => { setTimeout(done, ms); });
const total = (spans: Span[], part: 0 | 1 | 2) => spans.reduce((sum, span) => sum + span[part], 0);
const near = (one: number, other: number) => Math.abs(one - other) < 0.5;
const fits = (length: number, spans: Span[]) => ([0, 1] as const).some(clock => length > total(spans, clock) - 0.5 && length < total(spans, clock) + total(spans, 2) + 0.5);
const inSeconds = (length: number) => (Number.isFinite(length) ? `${length.toFixed(1)} s` : 'unknown');
const inWords = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));

/** Presses play. True if that brings the player from its beginning to its end, null if the browser wants somebody to press. */
async function playsThrough(audio: HTMLAudioElement, length: number): Promise<boolean | null> {
  let refusal: unknown;
  let first = Infinity;
  const watch = setInterval(() => { if (!audio.seeking && !audio.ended) first = Math.min(first, audio.currentTime); }, 20);
  await Promise.race([wait(length * 1_000 + 3_000), new Promise<void>(done => {
    for (const name of ['pause', 'ended', 'error']) audio.addEventListener(name, () => { done(); }, { once: true });
    audio.play().catch((error: unknown) => { refusal = error; done(); });
  })]);
  clearInterval(watch);
  // The end is announced twice, by "pause" and by "ended".
  await wait(100);
  if (refusal instanceof DOMException && refusal.name === 'NotAllowedError') return null;
  return !refusal && !audio.error && first < 1 && audio.currentTime > length - 0.5;
}

/** Tries what this browser records, with its own recorder and with Recstead. Resolves with the recording by Recstead, if there is one. */
export async function testBrowser({ sound, context, signal, say }: BrowserTest): Promise<File | null> {
  const findings: Finding[] = [];
  const check = async (id: string, title: string, work: () => Outcome | Promise<Outcome>): Promise<void> => {
    const finding: Finding = { id, title, ok: null, detail: '…' };
    const tell = () => { say(findings.map(found => ({ ...found }))); };
    findings.push(finding);
    tell();
    const outcome = await Promise.race([
      Promise.resolve().then(work).catch((error: unknown) => ({ ok: false, detail: inWords(error) })),
      wait(60_000).then(() => ({ ok: false, detail: 'No answer for a minute' })),
      new Promise<Outcome>(done => { signal.addEventListener('abort', () => { done({ ok: null, detail: 'Left' }); }); }),
    ]);
    signal.throwIfAborted();
    Object.assign(finding, outcome);
    tell();
  };

  await check('page', 'The page has what recording needs', () => {
    const missing = [!isSecureContext && 'HTTPS', !navigator.mediaDevices?.getUserMedia && 'getUserMedia', typeof MediaRecorder === 'undefined' && 'MediaRecorder', !context && 'Web Audio'].filter(Boolean);
    return { ok: missing.length === 0, detail: missing.length ? `Missing: ${missing.join(', ')}` : 'Yes' };
  });
  if (!findings[0]?.ok || !context) return null;
  await check('formats', 'Formats that it offers', () => ({ ok: null, detail: Object.entries(TYPES).filter(([, type]) => MediaRecorder.isTypeSupported(type)).map(([name]) => name).join(', ') || 'None of WebM, Ogg and MP4' }));

  /** Every microphone that was opened, and every copy of one. */
  const tracks: MediaStreamTrack[] = [];
  const players: HTMLAudioElement[] = [];
  const recorder = createRecorder({ audioBitsPerSecond: 32_000 });
  const tone = context.createOscillator();
  let over = false;
  let hidden = false;
  const look = () => { hidden ||= document.hidden; };
  document.addEventListener('visibilitychange', look);

  /** The moment from which a recording can have sound. */
  let since = 0;
  const { getUserMedia } = MediaDevices.prototype;
  /** The microphone, or the tone in its place. A permission that comes after the end of the test opens nothing. */
  const open = async (constraints?: MediaStreamConstraints): Promise<MediaStream> => {
    let stream: MediaStream;
    if (sound === 'tone') {
      const out = context.createMediaStreamDestination();
      tone.connect(out);
      ({ stream } = out);
    } else stream = await getUserMedia.call(navigator.mediaDevices, constraints);
    tracks.push(...stream.getTracks());
    if (over) { for (const track of tracks) track.stop(); throw new Error('The test is over.'); }
    since = performance.now();
    return stream;
  };
  /** Goes on for some of the sound's own time, and tells how long that was. */
  const during = async (ms: number, meanwhile?: () => void): Promise<Span> => {
    const [wall, heard] = [performance.now(), context.currentTime];
    const span = (): Span => [(performance.now() - wall) / 1_000, context.currentTime - heard, (wall - since) / 1_000];
    // Four times as long, if that clock stands still.
    while (span()[1] < ms / 1_000 && span()[0] < ms / 250 && !over) { meanwhile?.(); await wait(20); }
    return span();
  };
  /** Whether a file holds the sound that it should, as far as this browser can tell. */
  const contents = async (recording: Blob, spans: Span[]): Promise<Outcome> => {
    let decoded: AudioBuffer;
    try { decoded = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(await recording.arrayBuffer()); }
    catch { return { ok: false, detail: `${Math.ceil(recording.size / 1_000)} KB that this browser cannot decode` }; }
    const { duration } = decoded;
    const silent = decoded.getChannelData(0).every(sample => Math.abs(sample) < 0.001);
    return { ok: fits(duration, spans) && !(silent && sound === 'tone'),
      detail: `${inSeconds(duration)}${near(duration, total(spans, 0)) ? '' : ` of ${inSeconds(total(spans, 0))}`}${silent ? ', silent' : ''}, ${Math.round(recording.size * 8 / duration / 1_000)} kbit/s` };
  };
  /** An ordinary player, as `<audio controls src>` makes one. It is muted, so that the microphone does not hear it. */
  const openPlayer = async (recording: Blob): Promise<HTMLAudioElement> => {
    const audio = Object.assign(document.createElement('audio'), { controls: true, muted: true, hidden: true, src: URL.createObjectURL(recording) });
    players.push(audio);
    document.body.append(audio);
    await new Promise(done => { audio.onloadedmetadata = done; audio.onerror = done; setTimeout(done, 5_000); });
    // Some browsers find the length a moment later.
    await wait(500);
    return audio;
  };

  const made: { native?: Blob; nativeSpan?: Span; recording?: File } = {};
  try {
    // The computer's sound output can take a moment to start.
    for (const end = performance.now() + 3_000; context.currentTime === 0 && performance.now() < end && !signal.aborted;) await wait(20);
    tone.start();

    await check('native', "The browser's own recorder", async () => {
      if (sound === 'tone' && context.currentTime === 0) throw new Error('Web Audio does not start');
      const own = new MediaRecorder(await open({ audio: true }));
      const pieces: Blob[] = [];
      own.ondataavailable = ({ data }) => { if (data.size) pieces.push(data); };
      const started = new Promise(done => { own.onstart = done; });
      const stopped = new Promise(done => { own.onstop = done; });
      own.start(1_000);
      await started;
      made.nativeSpan = await during(2_300);
      own.stop();
      await stopped;
      const type = pieces[0]?.type ?? '';
      made.native = new Blob(pieces, { type });
      const { ok, detail } = await contents(made.native, [made.nativeSpan]);
      return { ok, detail: `${type || 'no type'}, ${pieces.length} pieces, ${detail}` };
    });
    // Without a microphone there is nothing more to try.
    if (tracks.length === 0) return null;
    for (const track of tracks) track.stop();
    const { native, nativeSpan } = made;
    if (native?.size && nativeSpan) await check('native-player', 'Its player shows how long that is', async () => {
      const { duration } = await openPlayer(native);
      return { ok: fits(duration, [nativeSpan]), detail: inSeconds(duration) };
    });

    const spans: Span[] = [];
    let loudest = 0;
    let deaf = 'Nothing heard';
    let live = 0;
    await check('recording', 'A recording with Recstead', async () => {
      // Recstead asks for the microphone before start() returns, so nothing else in this page meets our function.
      MediaDevices.prototype.getUserMedia = open;
      let started;
      try { started = recorder.start(); } finally { MediaDevices.prototype.getUserMedia = getUserMedia; }
      await started;
      const analyser = context.createAnalyser();
      const samples = new Float32Array(analyser.fftSize);
      try {
        const copy = recorder.getAnalysisStream();
        if (!copy) throw new Error('The browser gives no copy of the sound');
        tracks.push(...copy.getTracks());
        context.createMediaStreamSource(copy).connect(analyser);
      } catch (error) { deaf = inWords(error); }
      spans.push(await during(1_200, () => {
        analyser.getFloatTimeDomainData(samples);
        loudest = Math.max(loudest, ...samples.map(Math.abs));
      }));
      await recorder.pause();
      await during(800);
      since = performance.now();
      await recorder.resume();
      spans.push(await during(1_200));
      const result = await recorder.stop();
      live = tracks.filter(({ readyState }) => readyState !== 'ended').length;
      if (!result) throw new Error('Nothing was recorded');
      made.recording = result.blob;
      const { ok, detail } = await contents(result.blob, spans);
      const warnings = [...new Set(result.warnings.map(({ code }) => code))];
      return { ok: ok && result.completion === 'complete' && result.blob.type === result.mimeType,
        detail: `${[result.blob.name, detail].join(', ')} when asked for 32${warnings.length ? `, with a warning: ${warnings.join(', ')}` : ''}` };
    });
    const file = made.recording;
    if (file) {
      // A microphone can be switched off, which is no fault of the browser.
      await check('level', 'The level while it records', () => (loudest > 0 ? { ok: true, detail: 'Heard' } : { ok: sound === 'microphone' && deaf === 'Nothing heard' ? null : false, detail: deaf }));
      await check('released', sound === 'tone' ? 'It lets go of the sound' : 'The microphone goes off', () => (live === 0 ? { ok: true, detail: 'Yes' } : { ok: false, detail: `${live} of ${tracks.length} are still on` }));
      await check('player', 'The player shows how long it is, and plays it twice', async () => {
        const audio = await openPlayer(file);
        const shown = audio.duration;
        const length = Number.isFinite(shown) ? shown : total(spans, 0);
        const plays = [await playsThrough(audio, length), await playsThrough(audio, length)];
        const words = plays.includes(null) ? 'but this browser wants you to press play yourself' : plays.map(played => (played ? 'played' : 'did not play')).join(', then ');
        return { ok: !fits(shown, spans) || plays.includes(false) ? false : plays.includes(null) ? null : true, detail: `${inSeconds(shown)}, ${words}` };
      });
      await check('wav', 'Converted to WAV', async () => contents(await toWav(file, 16_000), spans));
    }
    if (hidden) await check('hidden', 'Something came in between', () => ({ ok: null, detail: 'The page was in the background, so these results can be wrong' }));
    return file ?? null;
  } finally {
    over = true;
    document.removeEventListener('visibilitychange', look);
    for (const track of tracks) track.stop();
    for (const audio of players) { audio.remove(); URL.revokeObjectURL(audio.src); }
    await recorder.dispose();
  }
}
