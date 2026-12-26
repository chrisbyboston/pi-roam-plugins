// A recording from the microphone: what a browser records speech as, how loud it is, and the microphone let go however
// it ends.

/** What browsers record speech as, the smallest first: WebM or Ogg with Opus, MP4 on Safari. */
const TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"];

/** A recording under way. */
export type Take = {
	/** Ends it and answers what was said. */
	finish(): Promise<Blob>;
	/** Ends it and forgets what was said; nothing once it is finished. */
	drop(): void;
};

/** The microphone's stream; a rejection is the browser's `DOMException` (`NotAllowedError`: the person said no). */
export async function microphone(): Promise<MediaStream | undefined> {
	// Neither exists on a page without HTTPS.
	if (typeof MediaRecorder === "undefined" || navigator.mediaDevices === undefined) return undefined;
	return navigator.mediaDevices.getUserMedia({
		audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
	});
}

/** Lets the microphone go. */
export function letGo(stream: MediaStream): void {
	for (const track of stream.getTracks()) track.stop();
}

/** Records `stream`, telling `onLevel` how loud it is (0 to 1) at every frame. */
export function record(stream: MediaStream, onLevel: (level: number) => void): Take {
	const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
	const recorder = new MediaRecorder(stream, mimeType === undefined ? {} : { mimeType });
	const parts: Blob[] = [];
	recorder.addEventListener("dataavailable", ({ data }) => parts.push(data));
	// Also when the microphone is unplugged: what was said until then is kept.
	const stopped = new Promise<void>((resolve) => recorder.addEventListener("stop", () => resolve(), { once: true }));
	recorder.start();
	const quiet = follow(stream, onLevel);
	let over = false;
	const end = () => {
		if (over) return;
		over = true;
		if (recorder.state !== "inactive") recorder.stop();
		quiet();
		letGo(stream);
	};
	return {
		finish: async () => {
			end();
			await stopped;
			return new Blob(parts, { type: recorder.mimeType });
		},
		drop: end,
	};
}

/** Follows how loud `stream` is until the function it answers is called. */
function follow(stream: MediaStream, onLevel: (level: number) => void): () => void {
	const context = new AudioContext();
	const analyser = context.createAnalyser();
	analyser.fftSize = 256;
	context.createMediaStreamSource(stream).connect(analyser);
	const samples = new Float32Array(analyser.fftSize);
	let frame = requestAnimationFrame(function measure() {
		analyser.getFloatTimeDomainData(samples);
		const power = samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length;
		// Speech close to a microphone is about a fifth of its range.
		onLevel(Math.min(1, Math.sqrt(power) * 5));
		frame = requestAnimationFrame(measure);
	});
	return () => {
		cancelAnimationFrame(frame);
		void context.close();
	};
}
