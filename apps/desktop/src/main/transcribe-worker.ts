/**
 * Entry point of the transcription utility process (D-021), forked by
 * `transcription/client.ts` with Electron's `utilityProcess.fork`. sherpa-onnx's native
 * module only ever loads here, never in the main process.
 */
import { runWorker } from './transcription/worker-runtime'

const port = process.parentPort
if (!port) {
  console.error('transcribe-worker must run in an Electron utility process')
  process.exit(1)
}
runWorker({
  postMessage: (m) => port.postMessage(m),
  on: (event, listener) => port.on(event, listener),
})
