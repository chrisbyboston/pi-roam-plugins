// English message catalog for S3 Backup.

import { s3BackupPlugin } from "./plugin.ts";

export const messages = s3BackupPlugin.messages({
	en: {
		label: "S3 bucket",
		unreachable: (bucket: string, why: string) => `The bucket ${bucket} can't be used now: ${why}`,
	},
});
