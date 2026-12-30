// The S3 target type of Pi's backup: a prefix in a bucket, signed in with a profile of the AWS config on the machine Pi
// runs on (so no key is in Pi's settings), written as Pi's folder target writes a folder.

import { type Context, obj, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { FileSystemSyncRemote } from "@earendil-works/pi-roam/v1/server";
import type { Place } from "./archived.ts";
import type { BackupTargetType, Opened } from "./backup-contract.ts";
import { messages } from "./messages.ts";
import { Bucket } from "./s3.ts";
import { S3Files } from "./s3-files.ts";

export const S3Settings = obj({
	bucket: str({ min: 1, max: 63 }),
	/** Where in the bucket: this Pi's alone. Only what a URL's path holds as it is, no part starting with a dot. */
	prefix: str({ min: 1, max: 500, pattern: "^[A-Za-z0-9_-][A-Za-z0-9._-]*(/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$" }),
	region: str({ min: 1, max: 50 }),
	/** The profile in `~/.aws/config`. */
	profile: str({ min: 1, max: 100 }),
	/** Another service speaking S3; AWS without it. */
	endpoint: opt(str({ min: 1, max: 500 })),
});
export type S3Settings = Static<typeof S3Settings>;

/** The backups at `prefix` in `bucket`, laid out as in a folder. */
export function remoteOf(bucket: Bucket, prefix: string): FileSystemSyncRemote {
	return new FileSystemSyncRemote(new S3Files(bucket), prefix);
}

/** The target type, naming its slots with this Pi's `device`, and `place`, the same place for this plugin's own uploads. */
export function s3Target(device: () => string): {
	readonly type: BackupTargetType;
	place(settings: S3Settings, context: Context): Promise<Place>;
} {
	// Pi opens the target at every upload. One remote for each place, whatever it is signed in with: it writes a
	// session's files one upload at a time, whoever asks, so a slot never names another upload's body.
	const places = new Map<string, { readonly place: Place; readonly bucket: Bucket; settings: string }>();
	const place = async (settings: S3Settings, context: Context): Promise<Place> => {
		const name = placeOf(settings);
		const text = JSON.stringify(settings);
		if (places.get(name)?.settings === text) return places.get(name)!.place;
		const bucket = new Bucket(settings);
		await bucket.list(`${settings.prefix}/server-`, context);
		// Another open may have been first, or the place is known with another sign-in.
		const known = places.get(name);
		if (known !== undefined) {
			known.bucket.signInAs(bucket);
			known.settings = text;
			return known.place;
		}
		const made: Place = {
			name,
			remote: remoteOf(bucket, settings.prefix),
			device,
			headOf: async (session, context) => {
				const bytes = await bucket.get(`${settings.prefix}/${session}/head.json`, undefined, context);
				return bytes === undefined ? undefined : JSON.parse(new TextDecoder().decode(bytes));
			},
		};
		places.set(name, { place: made, bucket, settings: text });
		return made;
	};
	const open = async (settings: S3Settings, context: Context): Promise<Opened> => {
		try {
			const { remote } = await place(settings, context);
			// A deleted session's backup stays: an eval, or a change of mind, may still need it.
			const target = { remote, device: device(), deleteSession: async () => {}, close: async () => {} };
			return { kind: "open", settings, target };
		} catch (error) {
			context.abortSignal?.throwIfAborted();
			// Tried again by itself: a certificate renewed or a permission given later needs no new choice.
			const why = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
			return { kind: "unreachable", message: messages.message("unreachable", settings.bucket, why) };
		}
	};
	return {
		place,
		type: {
			type: "s3",
			label: messages.message("label"),
			settings: S3Settings,
			open: (settings, context) => open(settings as S3Settings, context),
			samePlace: (a, b) => placeOf(a as S3Settings) === placeOf(b as S3Settings),
		},
	};
}

/** What names a place: how Pi signs in to it may change without uploading everything again. */
function placeOf({ bucket, prefix, endpoint }: S3Settings): string {
	return JSON.stringify([endpoint, bucket, prefix]);
}
