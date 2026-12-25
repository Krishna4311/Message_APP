# Design plan

The application opens into a focused sign-in or PIN unlock screen, then one conversation. Use the PRD's quiet editorial palette, a single locally hosted humanist sans font, a paired-line app mark, compact typography and a consistent 4px spacing scale.

## Pass one — layout and states

Desktop uses a centered 900px maximum-width, full-height chat with a single header, independently scrolling feed, and persistent composer. Header shows the partner name and real connection state, plus search, settings and lock controls. On the phone, nonessential actions fit in a labeled overflow menu. No permanent side panels. Layout rows are auto, minmax(0, 1fr), auto with dynamic viewport height and safe-area padding. Auth forms use a narrow centered column with explicit labels and inline status feedback. Settings is a focus-managed modal or mobile sheet.

Light tokens follow canvas #F5F3EE, surface #FFFFFF, text #182922, secondary #53635C, accent #28634E, own bubble #DCECE1, border #D7DFD7 and focus #225B8D. Dark follows canvas #171B19, surface #222824, text #F4F5F0, secondary #B6C4BA, accent #82C9A5, own bubble #304D40 and focus #9BCBFF. Verify textual, boundary and focus contrast in both themes. Use 16px message text with 1.5 line height, visible 12–13px metadata, 44px minimum targets and responsive maximum bubble width. Avoid decorative motion, support reduced motion and zoom.

Message states include pending, queued, sending, sent, delivered, read and retryable error. Arrival respects the near-bottom threshold and offers a jump control when reading older history. History uses stable message IDs and local-date groups. Recording changes the composer into explicit timer/stop/cancel controls, then a reviewable preview with send. Notifications start opt-in from settings. Empty, loading, offline, expired grant, wrong recovery code and quota conditions use actionable copy.

## Pass two — visual and interaction verification

After the security foundation and functional UI are implemented, capture synthetic Playwright screenshots of light and dark layouts at 320×568, 390×844, 768×1024 and 1440×900. Review empty, populated, long Unicode, failure, older history, recording, preview, lock and settings. Verify 200% zoom, mobile keyboard, keyboard focus restoration, contrast, axe and reduced motion. Log actual screenshots and findings. Android Chrome, iPhone Safari, VoiceOver and TalkBack require actual devices.

## Desktop character companions

The owner's two supplied slim-arm skin textures are placed lower in the existing desktop gutters, with a responsive gap from the chat. Asura is the fixed slot A character on the left, and slot B appears on the right, independent of which participant is signed in. The six textured CSS cuboids per character have their original outer layers. Both stationary models turn toward the local cursor with a bounded torso yaw and independent neck yaw and pitch, inspired by inventory character previews. A passive pointer listener coalesces input into at most one pending animation frame, updates four CSS transforms directly, and measures geometry only on layout changes. Reduced-motion preferences disable cursor tracking. There is no continuous rendering loop or additional messaging subscription. The characters mount only when there is sufficient horizontal and vertical desktop space. The 900px chat column and phone layout retain their original dimensions.

Speech bubbles use the latest committed, readable message per participant for two minutes. Local typing appears for three seconds after an actual edit and clears on blur or send. Draft content is never broadcast. Identity comes from the existing authenticated receipt roster ordered by member slot. The companion visuals disappear at lock, and duplicated text is hidden from assistive technology because the original conversation rows are accessible.
