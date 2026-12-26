// Web facet for Voice Dictation: adds a microphone button right down beside the + Attach
// button in the composer using `composerPart` (`slot: "controls"` + flex `order: -1`).
// Click to record, click again to transcribe and insert at the caret, Escape cancels.
// Right-click (or Shift+click) opens engine/status settings (Qwen3-ASR 1.7B vs Cohere Transcribe 2).

import { IconButton, Tooltip } from "@earendil-works/elanor-react";
import { defineFacet, PAGE_SIGN_IN_STORAGE, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { Popover, useNarrowViewport, usePopup } from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { type CSSProperties, type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import {
	type DictationStatus,
	STATUS_PATH,
	type SttEngine,
	TRANSCRIBE_PATH,
	type TranscriptionResponse,
} from "./contract.ts";
import styles from "./dictation.module.css";

const STORAGE_ENGINE_KEY = "pi-roam-dictation:engine";
const STORAGE_CLEAN_KEY = "pi-roam-dictation:clean";

const PREFERRED_MIME_TYPES = [
	"audio/webm;codecs=opus",
	"audio/webm",
	"audio/mp4",
	"audio/ogg;codecs=opus",
	"audio/ogg",
] as const;

type MicState = "idle" | "recording" | "transcribing";

function pickMimeType(): string {
	if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
		return "";
	}
	for (const mime of PREFERRED_MIME_TYPES) {
		if (MediaRecorder.isTypeSupported(mime)) return mime;
	}
	return "";
}

function readStoredEngine(): SttEngine {
	try {
		return localStorage.getItem(STORAGE_ENGINE_KEY) === "cohere-transcribe-2"
			? "cohere-transcribe-2"
			: "qwen3-asr";
	} catch {
		return "qwen3-asr";
	}
}

function readStoredClean(): boolean {
	try {
		return localStorage.getItem(STORAGE_CLEAN_KEY) !== "false";
	} catch {
		return true;
	}
}

function formatSeconds(secs: number): string {
	const m = Math.floor(secs / 60);
	const s = secs % 60;
	return `${m}:${String(s).padStart(2, "0")}`;
}

function readAuthHeader(): Record<string, string> {
	try {
		const token = sessionStorage.getItem(PAGE_SIGN_IN_STORAGE) ?? localStorage.getItem(SIGN_IN_STORAGE);
		return token ? { Authorization: `Bearer ${token}` } : {};
	} catch {
		return {};
	}
}

export default defineFacet((_host, self) => {
	composerPart(self, {
		slot: "controls",
		part: "chrisbyboston.dictation.mic",
		component: DictationButton,
	});
});

function MicIcon() {
	return (
		<svg
			aria-hidden="true"
			fill="currentColor"
			height="18"
			viewBox="0 -960 960 960"
			width="18"
		>
			<path d="M480-384q-50 0-85-35t-35-85v-240q0-50 35-85t85-35q50 0 85 35t35 85v240q0 50-35 85t-85 35Zm0-240Zm-36 480v-99q-98.8-13.1-163.4-87.05Q216-404 216-504h72q0 79.68 56.23 135.84 56.22 56.16 136 56.16Q560-312 616-368.16q56-56.16 56-135.84h72q0 100-64.6 173.95Q614.8-256.1 516-243v99h-72Zm36-312q20.4 0 34.2-13.8Q528-483.6 528-504v-240q0-20.4-13.8-34.2Q500.4-792 480-792q-20.4 0-34.2 13.8Q432-764.4 432-744v240q0 20.4 13.8 34.2Q459.6-456 480-456Z" />
		</svg>
	);
}

function DictationButton({ where, insert, focus }: ComposerButtonProps) {
	const narrow = useNarrowViewport();
	const popup = usePopup();

	const [state, setState] = useState<MicState>("idle");
	const [elapsed, setElapsed] = useState(0);
	const [level, setLevel] = useState(0);
	const [error, setError] = useState<string | undefined>(undefined);
	const [engine, setEngine] = useState<SttEngine>(readStoredEngine);
	const [clean, setClean] = useState<boolean>(readStoredClean);
	const [status, setStatus] = useState<DictationStatus | undefined>(undefined);
	const [lastStats, setLastStats] = useState<{ engine: string; inferenceMs: number; terms: number } | undefined>(
		undefined,
	);

	const recorderRef = useRef<MediaRecorder | null>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const chunksRef = useRef<Blob[]>([]);
	const cancelledRef = useRef(false);
	const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const audioCtxRef = useRef<AudioContext | null>(null);
	const rafRef = useRef<number | null>(null);
	const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const abortRef = useRef<AbortController | null>(null);

	const showError = useCallback((message: string) => {
		setError(message);
		if (errorTimerRef.current !== null) clearTimeout(errorTimerRef.current);
		errorTimerRef.current = setTimeout(() => {
			setError(undefined);
			errorTimerRef.current = null;
		}, 6000);
	}, []);

	const stopMeterAndStream = useCallback(() => {
		if (timerRef.current !== null) {
			clearInterval(timerRef.current);
			timerRef.current = null;
		}
		if (rafRef.current !== null) {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
		}
		if (audioCtxRef.current !== null) {
			void audioCtxRef.current.close().catch(() => {});
			audioCtxRef.current = null;
		}
		if (streamRef.current !== null) {
			for (const track of streamRef.current.getTracks()) track.stop();
			streamRef.current = null;
		}
		setLevel(0);
	}, []);

	const transcribeBlob = useCallback(
		async (blob: Blob, mimeType: string) => {
			if (blob.size === 0) {
				setState("idle");
				return;
			}
			setState("transcribing");
			setError(undefined);
			const controller = new AbortController();
			abortRef.current = controller;

			const params = new URLSearchParams();
			params.set("engine", engine);
			params.set("clean", clean ? "true" : "false");
			if (where.session !== undefined) params.set("session", where.session);

			try {
				const res = await fetch(`${TRANSCRIBE_PATH}?${params.toString()}`, {
					method: "POST",
					headers: {
						...readAuthHeader(),
						"Content-Type": mimeType || "audio/webm",
					},
					body: blob,
					signal: controller.signal,
				});
				const payload = (await res.json()) as Partial<TranscriptionResponse> & { error?: string };
				if (!res.ok) {
					showError(payload.error || `STT failed (HTTP ${res.status})`);
					return;
				}
				const text = typeof payload.text === "string" ? payload.text.trim() : "";
				if (payload.engine && typeof payload.inferenceMs === "number") {
					setLastStats({
						engine: payload.engine,
						inferenceMs: payload.inferenceMs,
						terms: typeof payload.termsApplied === "number" ? payload.termsApplied : 0,
					});
				}
				if (text.length > 0) {
					insert(text);
					focus();
				} else if (payload.skipped === "silence" || payload.skipped === "too_short") {
					showError("No speech detected");
				}
			} catch (err) {
				if (err instanceof DOMException && err.name === "AbortError") return;
				showError(err instanceof Error ? err.message : "Transcription failed");
			} finally {
				abortRef.current = null;
				setState("idle");
			}
		},
		[clean, engine, focus, insert, showError, where.session],
	);

	const startRecording = useCallback(async () => {
		if (state !== "idle") return;
		if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
			showError("Microphone unavailable in this browser");
			return;
		}
		if (typeof MediaRecorder === "undefined") {
			showError("MediaRecorder unavailable in this browser");
			return;
		}

		setError(undefined);
		cancelledRef.current = false;
		chunksRef.current = [];

		let stream: MediaStream;
		try {
			stream = await navigator.mediaDevices.getUserMedia({
				audio: {
					echoCancellation: true,
					noiseSuppression: true,
					autoGainControl: true,
				},
			});
		} catch (err) {
			showError(err instanceof Error ? err.message : "Microphone permission denied");
			return;
		}

		streamRef.current = stream;
		const mimeType = pickMimeType();
		let recorder: MediaRecorder;
		try {
			recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
		} catch {
			stopMeterAndStream();
			showError("Could not start audio recorder");
			return;
		}
		recorderRef.current = recorder;

		recorder.ondataavailable = (event) => {
			if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
		};
		recorder.onstop = () => {
			const wasCancelled = cancelledRef.current;
			const finalMime = recorder.mimeType || mimeType || "audio/webm";
			const chunks = chunksRef.current;
			chunksRef.current = [];
			recorderRef.current = null;
			stopMeterAndStream();
			if (wasCancelled) {
				setState("idle");
				return;
			}
			const blob = new Blob(chunks, { type: finalMime });
			void transcribeBlob(blob, finalMime);
		};

		// Live audio level ring using Web Audio API (best effort).
		try {
			const AudioCtor = window.AudioContext;
			if (AudioCtor) {
				const audioCtx = new AudioCtor();
				audioCtxRef.current = audioCtx;
				const source = audioCtx.createMediaStreamSource(stream);
				const analyser = audioCtx.createAnalyser();
				analyser.fftSize = 256;
				source.connect(analyser);
				const data = new Uint8Array(analyser.frequencyBinCount);
				const tick = () => {
					analyser.getByteTimeDomainData(data);
					let sum = 0;
					for (let i = 0; i < data.length; i++) {
						const v = (data[i]! - 128) / 128;
						sum += v * v;
					}
					const rms = Math.sqrt(sum / data.length);
					setLevel(Math.min(1, rms * 5.5));
					rafRef.current = requestAnimationFrame(tick);
				};
				rafRef.current = requestAnimationFrame(tick);
			}
		} catch {
			// Meter is purely visual.
		}

		setElapsed(0);
		timerRef.current = setInterval(() => setElapsed((n) => n + 1), 1000);
		recorder.start();
		setState("recording");
	}, [showError, state, stopMeterAndStream, transcribeBlob]);

	const stopRecording = useCallback(() => {
		const rec = recorderRef.current;
		if (rec !== null && rec.state === "recording") {
			cancelledRef.current = false;
			rec.stop();
		}
	}, []);

	const cancelRecording = useCallback(() => {
		const rec = recorderRef.current;
		if (rec !== null && rec.state === "recording") {
			cancelledRef.current = true;
			rec.stop();
		} else if (abortRef.current !== null) {
			abortRef.current.abort();
		}
	}, []);

	const refreshStatus = useCallback(() => {
		void fetch(STATUS_PATH, { headers: readAuthHeader() })
			.then(async (res) => {
				if (!res.ok) return;
				const data = (await res.json()) as DictationStatus;
				setStatus(data);
			})
			.catch(() => {});
	}, []);

	// Escape cancels an active recording.
	useEffect(() => {
		if (state !== "recording") return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				cancelRecording();
			}
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [cancelRecording, state]);

	// Release mic and timers on unmount.
	useEffect(() => {
		return () => {
			cancelledRef.current = true;
			if (recorderRef.current !== null && recorderRef.current.state === "recording") {
				try {
					recorderRef.current.stop();
				} catch {
					// Already stopped.
				}
			}
			stopMeterAndStream();
			if (abortRef.current !== null) abortRef.current.abort();
			if (errorTimerRef.current !== null) clearTimeout(errorTimerRef.current);
		};
	}, [stopMeterAndStream]);

	const chooseEngine = useCallback((next: SttEngine) => {
		setEngine(next);
		try {
			localStorage.setItem(STORAGE_ENGINE_KEY, next);
		} catch {
			// Ignore storage errors.
		}
	}, []);

	const toggleClean = useCallback(() => {
		setClean((prev) => {
			const next = !prev;
			try {
				localStorage.setItem(STORAGE_CLEAN_KEY, String(next));
			} catch {
				// Ignore storage errors.
			}
			return next;
		});
	}, []);

	const onClick = useCallback(
		(event: MouseEvent<HTMLButtonElement>) => {
			if (event.shiftKey) {
				event.preventDefault();
				refreshStatus();
				popup.onOpenChange(!popup.open);
				return;
			}
			if (state === "idle") void startRecording();
			else if (state === "recording") stopRecording();
		},
		[popup, refreshStatus, startRecording, state, stopRecording],
	);

	const onContextMenu = useCallback(
		(event: MouseEvent<HTMLButtonElement>) => {
			event.preventDefault();
			refreshStatus();
			popup.onOpenChange(true);
		},
		[popup, refreshStatus],
	);

	const label =
		state === "recording"
			? `Stop dictation (${formatSeconds(elapsed)}) · Esc to cancel`
			: state === "transcribing"
				? "Transcribing on M4 Max…"
				: "Dictate prompt (M4 Max STT · right-click for model)";

	const micStyle = { "--dictation-level": level.toFixed(2) } as CSSProperties;

	return (
		<>
			<Popover.Root popup={popup}>
				<Tooltip.Root disabled={narrow || popup.open}>
					<Tooltip.Trigger
						render={
							<IconButton
								aria-busy={state === "transcribing" || undefined}
								aria-label={label}
								aria-pressed={state === "recording"}
								className={styles.mic}
								data-dictation-mic=""
								data-state={state}
								disabled={state === "transcribing"}
								hierarchy="tertiary"
								onClick={onClick}
								onContextMenu={onContextMenu}
								style={micStyle}
							>
								{state === "transcribing" ? <span className={styles.spinner} /> : <MicIcon />}
								{state === "recording" ? <span className={styles.dot} /> : null}
							</IconButton>
						}
					/>
					<Tooltip.Portal>
						<Tooltip.Positioner side="top">
							<Tooltip.Popup>{label}</Tooltip.Popup>
						</Tooltip.Positioner>
					</Tooltip.Portal>
				</Tooltip.Root>
				<Popover.Portal>
					<Popover.Positioner side="top">
						<Popover.Popup className={styles.popover} data-dictation-settings="">
							<div className={styles.popoverTitle}>
								<span>
									<span className={styles.statusDot} data-ready={status?.reachable ? "true" : "false"} />
									M4 Max Dictation
								</span>
								<span className={styles.statusMeta}>
									{status === undefined ? "…" : status.reachable ? "ready" : "offline"}
								</span>
							</div>
							{status?.error ? <div className={styles.statusMeta}>{status.error}</div> : null}
							<div className={styles.optionGroup}>
								<button
									className={styles.optionBtn}
									data-active={engine === "qwen3-asr" ? "true" : "false"}
									onClick={() => chooseEngine("qwen3-asr")}
									type="button"
								>
									<span>Qwen3-ASR 1.7B</span>
									<span className={styles.optionHint}>Best tech terms &amp; context biasing (~300 ms)</span>
								</button>
								<button
									className={styles.optionBtn}
									data-active={engine === "cohere-transcribe-2" ? "true" : "false"}
									onClick={() => chooseEngine("cohere-transcribe-2")}
									type="button"
								>
									<span>Cohere Transcribe 2</span>
									<span className={styles.optionHint}>#1 leaderboard, fastest, native clean mode (~170 ms)</span>
								</button>
							</div>
							<label className={styles.toggleRow}>
								<span>Remove fillers (um, uh)</span>
								<input checked={clean} onChange={toggleClean} type="checkbox" />
							</label>
							{lastStats ? (
								<div className={styles.statusMeta}>
									Last: {lastStats.engine} · {lastStats.inferenceMs} ms
									{lastStats.terms > 0 ? ` · ${lastStats.terms} terms` : ""}
								</div>
							) : null}
							{status && status.dictionaryCount > 0 ? (
								<div className={styles.statusMeta}>{status.dictionaryCount} base dictionary terms on M4 Max</div>
							) : null}
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
			{state === "recording" ? (
				<span aria-live="polite" className={styles.badge} data-dictation-timer="">
					{formatSeconds(elapsed)}
				</span>
			) : null}
			{error ? (
				<span className={styles.error} data-dictation-error="" role="alert" title={error}>
					{error}
				</span>
			) : null}
		</>
	);
}
