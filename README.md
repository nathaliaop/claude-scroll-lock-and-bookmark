# Claude: scroll lock and bookmark

A userscript for claude.ai, made for a browser on a computer. It does not work in the Claude apps. A personal project, not made by Anthropic.

The pictures are simulations made with sample text, not recordings of Claude.

## Highlight and talk

Highlight a passage and click the microphone next to "Quote". Talk, press Enter, and the quote and your words go to the text box. Esc cancels. With more than one quote, each answer is numbered: [1], [2], [3].

Click a quote to go back to the passage it came from, which lights up for a moment. It looks for the passage without scrolling in front of you. After a reload it only finds what is up to some 15 screens away.

![A passage is answered by voice and sent, and later a click on the quote goes back to it](demo/quote.gif)

It listens in the language of your browser. To speak another one, click the two letters next to the microphone. It remembers your choice.

![It listens in Portuguese, one click on the letters changes it to English, and the next time it is still in English](demo/language.gif)

## Bookmark

Highlight any word and click the bookmark to mark where you stopped reading, at the start of that line. There is one per conversation, and marking again moves it. When it is out of sight, a button above the text box takes you to it. Click the ribbon to remove it.

![A line is marked, found again with one click, and the mark is removed](demo/bookmark.gif)

## Scroll lock

The page stays where you are reading when you send a message. It only scrolls when you do.

![You scroll up to read again and send a message: the page stays, and the answer waits at the end](demo/scroll-lock.gif)

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/). In Chrome, also turn on "Allow User Scripts" in the extension's details.
2. Open [the script](https://raw.githubusercontent.com/nathaliaop/claude-scroll-lock-and-highlight/main/claude-scroll-lock-and-bookmark.user.js) and click **Install**.
3. Reload Claude.

Updates arrive by themselves. To get one right away, open Tampermonkey's menu and choose "Check for userscript updates", then reload Claude.

## Good to know

- The script sends nothing itself. It stores only your bookmarks and the language you speak, in this browser. Speech is recognized by your browser, and Chrome sends the audio to Google for that.
- Its few messages are in English, or in Portuguese when you speak it.

## License

[MIT](LICENSE)
