# S3 Backup

Lets Pi's own backup write to an S3 bucket: every session and the server's data upload as they change. Deleting a session in Pi keeps its backup.

Pi 1.12 backs up to a folder or a Radius account. This adds a third place to that backup, so uploads, retries and catching up on old sessions stay Pi's own. Pi skips archived sessions; this backs them up too, within about ten minutes.

## Setup

1. Install the [AWS CLI](https://aws.amazon.com/cli/) 2 on the machine Pi runs on, and make a profile in its `~/.aws/config`. Any sign-in the CLI knows works, such as a `credential_process` for IAM Roles Anywhere. It needs, for a bucket and a prefix of this Pi's own:
   - `s3:ListBucket` on the bucket. Don't add an `s3:prefix` condition: S3 would refuse a read of a missing file instead of saying it is missing.
   - `s3:GetObject` and `s3:PutObject` on `<prefix>/*`.
   - **No** `s3:DeleteObject`: nothing here deletes.
2. Install the plugin: `pi-roam plugin install . --yes`.

3. Pi's Settings can't turn backups on yet, so do it in [`pi.json`](https://github.com/earendil-works/pi) (`pi-roam config` says where it is and what it did with it):

   ```json
   {
     "kinds": {
       "pi.backup.backup": {
         "value": {
           "enabled": true,
           "target": {
             "type": "s3",
             "settings": { "bucket": "my-bucket", "prefix": "backups/pi", "region": "us-east-1", "profile": "pi-backup" }
           }
         }
       }
     }
   }
   ```

   `endpoint` names another service that speaks S3.

**Global → Settings → Backup** counts the sessions backed up, retrying and stopped, with why. Archived ones aren't in it: a failure is in Pi's log.

## Getting data back

- **One session**, also a deleted one, as a SQLite file: `node pull.ts <session id> <new file>`.
- **The whole Pi**: the bucket has the layout of a folder backup. Copy it to a folder, then let Pi restore from that:

  ```sh
  aws s3 sync s3://my-bucket/backups/pi ./pi-backup
  pi-roam --pi restored restore --from ./pi-backup
  ```

  Saved logins need Pi's recovery key (Backup's Settings). Without it, sign in to them again.

## Limits

- Backups hold whole sessions, unredacted. Use a private bucket.
- An upload is held in memory until it is complete: about the size of a session's compressed store at its first upload, and small after that.
- Two Pis must not share a prefix.
- `backup-contract.ts` copies two names Pi 1.12.0 doesn't export yet. If an update changes them, sessions show as stopped and the log says `pi.backup.device` doesn't match: copy them again.
