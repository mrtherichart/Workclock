# WorkClock

WorkClock is an Android app for recording working hours and travel kilometres. It keeps your records on your phone and puts them into a weekly table you can copy onto a work slip.

You can enter hours yourself or use saved locations for arrival and departure reminders. Location reminders suggest times; you still review and confirm your workday.

The **Export** tab can connect to Rompslomp, link each WorkClock project to a Rompslomp customer, and export selected confirmed hours. It supports whole-week ranges, independent nearest-quarter rounding of start and end times, proportional break allocation, a manual Rompslomp pause reminder in each description, and an export history. The personal API token is encrypted with Android Keystore and excluded from Android backups. WorkClock verifies that the encrypted token can be read back before clearing the input; if secure storage fails, the pasted token remains in the field. Project links and export history remain in the normal WorkClock backup. Rompslomp project IDs are not sent because project management is not exposed by the published API, so hours are created against the selected customer without a project. Since the API does not expose a writable pause field, each description includes the allocated pause and a `[PAUZE NOG IN ROMPSLOMP INVULLEN]` reminder (translated to the selected app language). After entering the pause manually in Rompslomp, remove that reminder from the description; the pause amount remains as a reference.

## Install

Download the latest signed APK from [Releases](https://github.com/mrtherichart/Workclock/releases/latest).

To update an existing installation, open **Settings → App updates → Check for updates**. Install the signed release APK, not the debug APK from GitHub Actions.

## Using WorkClock

The [Wiki](https://github.com/mrtherichart/Workclock/wiki) covers the usual jobs:

- [Get started](https://github.com/mrtherichart/Workclock/wiki/Getting-started)
- [Save home and work locations](https://github.com/mrtherichart/Workclock/wiki/Places)
- [Record a workday](https://github.com/mrtherichart/Workclock/wiki/Workday)
- [Fill in a weekly work slip](https://github.com/mrtherichart/Workclock/wiki/Weeks)
- [Back up your records](https://github.com/mrtherichart/Workclock/wiki/Backups)

## Language support

WorkClock supports English, Dutch, German, French and Spanish. Open **Settings → Language**
and choose 🌐 Automatic (follows the device), or a language with its flag.
The preference applies to the WebView interface and Android background notifications.
On Android 13+, WorkClock also declares supported languages in Android app settings.
On Android 10–12, use the selector inside WorkClock.

All dictionaries are bundled offline: `app/src/main/assets/i18n/{en,nl,de,fr,es}.json`.
To modify translations, edit `tools/translation-strings.tsv` and run
`python tools/build-i18n.py`; the generator updates the JSON dictionaries,
WebView bundle, and localized Android notification resources. Business records
(project/location names and backup data) are never translated.

Run `node tests/i18n.test.cjs` to verify dictionary completeness and language switching. Run `node tests/rompslomp-export.test.cjs` to verify week selection, independent quarter-hour time rounding, pause descriptions, proportional break allocation and client-group checkbox state.

## Building

WorkClock uses Kotlin for Android location services, notifications, backups and updates. The interface is HTML, CSS and JavaScript loaded from the APK. No account or server is needed to store work records.

See [Building and testing](https://github.com/mrtherichart/Workclock/wiki/Development) for the source layout, Linux UI tests and release notes.

Background location uses Android geofences, not continuous GPS tracking. Arrival notifications may be delayed by Android's location and battery settings. Route distances need an internet connection when first calculated.

## License

No license has been specified for this repository.


## Rompslomp token save errors

Token-save failures return stable `RSP-xxx` codes to the WebView. The code is shown before a localized, user-friendly explanation in the Rompslomp connection message. Codes are defined in `RompslompApi.kt` and mapped to translations in `rompslomp-export.js`. The save path reports input validation, Android Keystore access/key creation, encryption, persistent storage, and read-back verification failures separately. No token, key material, exception text, or diagnostic log is exposed to the UI.
