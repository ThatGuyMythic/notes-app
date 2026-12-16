# Kitt — roadmap

**Status (Dec 16, 2026): complete.** The owner decided Kitt is finished after secure folders
and notes. Mods and AI (items 5 and 6 below) were dropped and are kept here only as a record
of what was discussed. Voice chats, streaming and the texting number were dropped earlier.

Agreed with the owner on Dec 11, 2026. Nothing below is started yet.

Done Dec 11: **screenshot and video transcripts** (below, kept for reference). Skipped for now by the
owner: the stage 9 checklist (it looks good) and the stage 10 texting number ("maybe later": the
home-screen app and Share → Kitt already cover quick notes, and US texting needs carrier registration).

3. **Screenshot and video transcripts (done).** Send a picture or screen recording that has text in it,
   then tap Make a transcript and it becomes a note. Texting screenshots keep their sides: the
   other person on the left, you on the right. Screen recordings are read frame by frame, skipping
   repeats. Uses a free text reader on the device (Tesseract), with nothing sent anywhere. A paid
   "Read it better" option (Claude) could come later if needed.
4. **Secure folders and notes (done Dec 16).** PIN + recovery code, Face ID / fingerprint per
   device, encrypted text, whiteboards and new photos/videos. Still to do: locking notes that
   already have photos (re-encrypting their stored files).
   - Hold → Lock. Opens with a PIN (or Face ID / fingerprint where available) on any device
     signed into the account.
   - Contents are encrypted on the device before saving. The server holds half of the key and
     limits wrong PIN tries.
   - Search, gathering notes, reminders, mods, the AI assistant and the texting number never see
     inside locked items.
   - A one-time recovery code is shown when the PIN is set. Without the PIN or that code, the
     contents can't be recovered.
   - Personal folders only at first; shared folders can't be locked.
5. **Mods (dropped).** Each mod changes Kitt only for the person who installs it.
   - Look mods (themes, layouts, sounds) can't run code.
   - Feature mods run in a sealed sandbox, ask for permissions on install, can't use the internet
     unless allowed, and can never see locked items or account details.
   - Shared between friends **by link or file**.
   - Settings → Mods to turn any of them off, plus a "start without mods" switch.
6. **AI (dropped).** Needs an Anthropic API account; current prices to be checked and shown before starting.
   - **Mod builder:** describe a mod, the AI writes it, you try it before keeping it.
   - **Assistant:** reads only the unlocked folders you allow (for example, "summarize my trip
     folder") and never sees locked items.

Dropped: voice chats and live streaming (owner's call, Dec 11).
