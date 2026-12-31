# Claude: scroll lock and highlight

A userscript for Claude on the web (claude.ai).

![On a sample page: a message is sent and the page stays, a passage is answered by voice, and a click on the quote goes back to it](demo.gif)

- **Scroll lock**: the page stays where you are reading when you send a message. It only scrolls when you do.
- **Highlight and talk**: highlight a passage and click the microphone next to "Quote". Talk, press Enter, and the quote and your words go to the text box. Esc cancels. With more than one quote, each answer is numbered: [1], [2], [3].
- **Back to the quote**: click a quote to go to the passage it came from, which lights up for a moment. It looks for the passage without scrolling in front of you. After a reload it only finds what is up to some 15 screens away.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/). In Chrome, also turn on "Allow User Scripts" in the extension's details.
2. Open [the script](https://raw.githubusercontent.com/nathaliaop/claude-scroll-lock-and-highlight/main/claude-scroll-lock-and-mic.user.js) and click **Install**.
3. Reload Claude.

Updates arrive by themselves. In Tampermonkey it is still called "Claude: scroll lock and mic", its first name: with another one, it would be installed a second time beside the old.

## Good to know

- The script stores nothing and sends nothing itself. Speech is recognized by your browser, and Chrome sends the audio to Google for that.
- It listens in Brazilian Portuguese. To change it, edit `LANGUAGE` in the script. Its few messages are in Portuguese too.
- It depends on how Claude's page is built, so a change there can break it.
- This is a personal project, not made by Anthropic.
