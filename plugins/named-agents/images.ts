import { Buffer } from "node:buffer";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";
import type { ImageBlock } from "./acp.ts";

// The caller chooses attachments explicitly. Never forward the chat or collect files from the folder.
export async function readImages(env: ExecutionEnv, paths: readonly string[], ctx: Context): Promise<ImageBlock[]> {
	const blocks: ImageBlock[] = [];
	let left = 8 * 1024 * 1024;
	for (const path of paths) {
		const opened = await env.openBinaryReader(path, { noFollow: true }, ctx);
		if (!opened.ok) throw opened.error;
		const reader = opened.value;
		try {
			const info = await reader.info(ctx);
			if (!info.ok) throw info.error;
			const { size } = info.value;
			if (size <= 0 || size > left) throw new Error("Attach nonempty images totaling at most 8 MiB.");
			const read = await reader.read(0, size, ctx);
			if (!read.ok) throw read.error;
			const bytes = read.value;
			if (bytes.length !== size) throw new Error("Image changed during read.");
			const head = String.fromCharCode(...bytes.subarray(0, 12));
			const mimeType = head.startsWith("\x89PNG\r\n\x1a\n")
				? "image/png"
				: head.startsWith("\xff\xd8\xff")
					? "image/jpeg"
					: head.startsWith("RIFF") && head.endsWith("WEBP")
						? "image/webp"
						: null;
			if (!mimeType) throw new Error("Use PNG, JPEG or WebP for worker images.");
			blocks.push({ type: "image", mimeType, data: Buffer.from(bytes).toString("base64") });
			left -= size;
		} finally {
			await reader.close(ctx);
		}
	}
	return blocks;
}
