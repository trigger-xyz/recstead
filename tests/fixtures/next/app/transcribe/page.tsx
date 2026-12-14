// check-consumers.mjs writes the component and its route from site/recipes/transcribe.md.
import { Transcriber } from '../transcriber';

export default function TranscribePage() {
  return <main><Transcriber /></main>;
}
