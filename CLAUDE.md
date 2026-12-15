# PagePal

## Version number

The version shows beside the name on the home screen and in Settings. It's `APP_VERSION` in `js/config.js`, and `CACHE_VERSION` in `sw.js` must match it (`pagepal-v<version>`), so iPads fetch the new files. Bump both with every change that's published to `main`:

- **Patch** (0.15.6 → 0.15.7): fixes and small wording changes.
- **Minor** (0.15.6 → 0.16.0): new features or behaviour students will notice.
- **Major**: changes that need the teacher to do something (e.g. a new Classroom Inbox version).

Keep the short comment after `APP_VERSION` saying what changed, and mention the new version in the commit message.
