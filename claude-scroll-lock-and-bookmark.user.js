// ==UserScript==
// @name         Claude: scroll lock and bookmark
// @namespace    https://github.com/nathaliaop/claude-scroll-lock-and-bookmark
// @description  The page stays where you are when you send a message, you can reply to a highlighted passage by voice, clicking a quote takes you back to it, and a bookmark keeps where you stopped reading.
// @match        https://claude.ai/*
// @match        https://*.claude.ai/*
// @version      26.3.3
// @updateURL    https://raw.githubusercontent.com/nathaliaop/claude-scroll-lock-and-bookmark/main/claude-scroll-lock-and-bookmark.user.js
// @downloadURL  https://raw.githubusercontent.com/nathaliaop/claude-scroll-lock-and-bookmark/main/claude-scroll-lock-and-bookmark.user.js
// @license      MIT
// @run-at       document-start
// @grant        none
// ==/UserScript==
// Keeps only where you stopped reading, in this browser. Holds the scroll and, only while the little voice window is open, uses the browser's own speech recognition.
(() => {
  "use strict";
  // Installed twice: one is enough, two would fight over the page.
  if (window[Symbol.for("scroll-lock-and-mic")]) return;
  window[Symbol.for("scroll-lock-and-mic")] = true;
  const BY_HAND = 600; // ms after you scroll in which the movement is yours
  let area = null; // what scrolls
  let anchor = null; // the text you are reading
  let anchorTop = 0; // its height on the screen
  let areaTop = 0;
  let pinned = false;
  let settling = false;
  let handUntil = 0;
  let dragging = false;
  let gliding = false; // moving by wheel or finger, not by a click
  let guardUntil = 0; // for a while after sending
  let says = ""; // what the marked text says
  let lostAt = 0; // since when the marked text is gone
  let path = location.pathname;

  const scrolls = (el) => el.scrollHeight > el.clientHeight + 50 && (el === document.scrollingElement || /auto|scroll|overlay/.test(getComputedStyle(el).overflowY));
  const areaOf = (el) => {
    for (; el instanceof Element; el = el.parentElement) if (el.clientHeight > innerHeight * 0.4 && scrolls(el)) return el;
    return null;
  };
  const EDITOR = "textarea, [contenteditable]:not([contenteditable='false'])";
  /** A button near where you write: send, reply, comment. */
  const nearEditor = (el) => {
    for (let up = 0; el instanceof Element && up < 8 && el !== area && el.clientHeight < innerHeight * 0.4; up++, el = el.parentElement) if (el.matches(EDITOR) || el.querySelector(EDITOR)) return true;
    return false;
  };

  /** The text box you write in, or the last one on the page. A comment box in a side panel does not count unless you are in it. */
  const boxNow = () => {
    const all = [...document.querySelectorAll(EDITOR)].filter((b) => b.getClientRects().length && b.getBoundingClientRect().width > 150);
    const mine = document.activeElement?.closest?.(EDITOR);
    return all.includes(mine) ? mine : all.pop();
  };
  /** The whole text box with its buttons, however deep they are. */
  const inBox = (el, y) => {
    const box = boxNow();
    if (!box) return false;
    let whole = box;
    while (whole.parentElement && whole.parentElement !== document.body && !whole.parentElement.contains(area ?? document.body) && whole.parentElement.clientHeight < innerHeight * 0.5) whole = whole.parentElement;
    return whole.contains(el) || (y !== undefined && y > box.getBoundingClientRect().top - 4 && !area?.contains(el));
  };

  // While held, the page cannot scroll by itself. Only you can.
  const raw = { top: Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop"), to: Element.prototype.scrollTo, by: Element.prototype.scrollBy, scroll: Element.prototype.scroll, into: Element.prototype.scrollIntoView, winTo: window.scrollTo, winBy: window.scrollBy, winScroll: window.scroll };
  // Right after sending, the last of a trackpad's glide is still moving: that much is yours, the page's own jumps are not.
  let trip = 0; // on the way to a quote or a bookmark: the page does not pull the other way
  const held = () => (trip ? true : settling ? gliding && performance.now() < guardUntil : pinned) && !dragging && area?.isConnected;
  const reached = (name, [first, second]) => (first && typeof first === "object" ? first.top : second) + (name === "scrollBy" ? area.scrollTop : 0);
  /**
   * On the way somewhere, or while you scroll, what is drawn there changes the heights and the page makes up for it.
   * That it may do, but not go to the end, nor far from where you are scrolling.
   */
  const settles = (top) => (trip || (settling && Math.abs(top - area.scrollTop) < area.clientHeight * 3)) && top < area.scrollHeight - area.clientHeight - 150;
  /** The page draws only what it thinks is on the screen, and believes its own jump. Told that it did not move, it draws what is really there. */
  let told = [];
  let telling = false;
  let lastWord = 0;
  let leftAt = -Infinity;
  /**
   * After a message the page follows the end, and draws only what is there. It stops following when it sees you scroll up:
   * a turn of the wheel that moves nothing, and one pixel up and back.
   */
  const stopFollowing = () => {
    const here = area;
    const now = performance.now();
    if (!here?.isConnected || now - leftAt < 120) return;
    leftAt = now;
    const box = here.getBoundingClientRect();
    const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height * 0.35);
    (at && here.contains(at) ? at : here).dispatchEvent(new WheelEvent("wheel", { deltaY: -4, bubbles: true, cancelable: true, composed: true, clientX: box.left + box.width / 2, clientY: box.top + box.height * 0.35 }));
    const top = here.scrollTop;
    if (top < 1) return;
    goTo(top - 1);
    here.dispatchEvent(new Event("scroll"));
    goTo(top);
  };
  const tellWhereItIs = () => {
    const here = area;
    if (performance.now() - sentAt < 20000) stopFollowing();
    const tell = () => {
      telling = false;
      if (here?.isConnected) here.dispatchEvent(new Event("scroll"));
    };
    // Once more when it calms down: the page may only have made up its mind later.
    clearTimeout(lastWord);
    lastWord = setTimeout(tell, 200);
    const now = performance.now();
    told = told.filter((at) => at > now - 1000);
    // A page that insists on every answer would never stop.
    if (telling || told.length >= 12) return;
    told.push(now);
    telling = true;
    queueMicrotask(tell); // before anything is painted
  };
  /** Something written or drawn at this point of the conversation, not only an empty box. */
  const writtenAt = ([x, y], here = area) =>
    document.elementsFromPoint(x, y).some((e) => here?.contains(e) && e !== here && (/^(IMG|svg|CANVAS|VIDEO)$/.test(e.tagName) || [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())));
  /** Where to look across the page, and where else when nothing is there: a short last line or your own message may be at one side. */
  const ACROSS = [0.25, 0.4, 0.5, 0.6, 0.75];
  const EDGES = Array.from({ length: 24 }, (_, i) => (i + 0.5) / 24);
  const lineWritten = (y, box, across = ACROSS, here = area) => across.some((x) => writtenAt([box.left + box.width * x, y], here));
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  let away = false; // moved for a moment to make the page draw
  let watch = 0;
  /**
   * What you were reading has to stay on the screen after sending. If it goes, a still picture of it takes its place at once,
   * and the page is moved behind it, a little and then a lot, until it draws again.
   */
  const watchView = async () => {
    const mine = ++watch;
    const box = area?.isConnected && area.getBoundingClientRect();
    if (!box) return;
    const bottom = Math.min(box.bottom, innerHeight, boxNow()?.getBoundingClientRect().top ?? innerHeight);
    const top = Math.max(box.top, 0);
    const points = [0.3, 0.4, 0.5, 0.6, 0.7].flatMap((x) => Array.from({ length: 16 }, (_, i) => [box.left + box.width * x, top + ((bottom - top) * (i + 0.5)) / 16])).filter((at) => writtenAt(at));
    if (points.length < 4) return;
    const gone = () => points.filter((at) => !writtenAt(at)).length > points.length * 0.7;
    const show = stillPicture(true);
    const start = { hands, path: location.pathname, top: area.scrollTop, until: performance.now() + 12000 };
    let hide = null;
    let blankAt = 0;
    let tries = 0;
    const nudge = async (by) => {
      if (!area?.isConnected) return;
      stopFollowing();
      const back = area.scrollTop;
      away = true;
      goTo(back >= by ? back - by : back + by);
      area.dispatchEvent(new Event("scroll"));
      if (by > 1) await frame();
      if (by > 1) await frame();
      if (area?.isConnected && hands === start.hands) {
        goTo(back);
        area.dispatchEvent(new Event("scroll"));
      }
      away = false;
    };
    const mineStill = () => mine === watch && hands === start.hands && location.pathname === start.path && performance.now() < start.until;
    // Before each paint, so not even one white frame is seen.
    const look = () => {
      if (hide || away || !mineStill() || settling || !gone()) return;
      hide = show();
      blankAt = performance.now();
    };
    const changes = new MutationObserver(look);
    changes.observe(document.body, { childList: true, subtree: true });
    while (mineStill()) {
      look();
      if (hide) {
        if (!gone()) {
          hide();
          hide = null;
          tries = 0;
        } else if (performance.now() - blankAt > 3000) {
          // Nothing helped: better the page's own way than a white one.
          const report = [`scroll-lock-and-bookmark 26.3.3`, `ficou branca; altura ${Math.round(start.top)} -> ${Math.round(area?.scrollTop ?? -1)} de ${area?.scrollHeight}; ${tries} tentativas`, `segurando ${pinned}, área ${describe(area)} ligada ${area?.isConnected}, principal ${mainArea() === area}`, `dentro ${[...(area?.querySelectorAll("*") ?? [])].slice(0, 12).map((e) => `${describe(e)} ${e.getAttribute("style") ?? ""}`.slice(0, 110)).join(" | ")}`, ...notes].join("\n");
          pinned = settling = false;
          anchor = null;
          if (area?.isConnected) goTo(area.scrollHeight);
          tell("A tela ficou branca.", report);
          break;
        } else {
          await nudge(tries++ < 4 ? 1 : area ? area.clientHeight * (tries % 2 ? 1 : 3) : 1);
        }
      }
      await frame();
    }
    changes.disconnect();
    hide?.();
  };
  const goTo = (top) => raw.to.call(area, { top, behavior: "instant" });
  /**
   * Where you scroll to has to be drawn too. If a good part of the screen stays empty, the page did not notice where it is:
   * it is told, and then moved a little and back, a few times. Where the page left a blank on purpose, that changes nothing.
   */
  /** A page that measures its own height looks again at what to draw when it changes, even by one pixel. */
  const resized = async (here) => {
    const was = here.style.marginBottom;
    here.style.marginBottom = `${(parseFloat(getComputedStyle(here).marginBottom) || 0) + 1}px`;
    await frame();
    await frame();
    here.style.marginBottom = was;
  };
  let sentAt = -Infinity;
  let toldWhite = false;
  /** How the page is built around what is on the screen, with none of its words. */
  const howItIs = (what) => {
    const box = area.getBoundingClientRect();
    const line = (el) => {
      const r = el.getBoundingClientRect();
      return `${describe(el)} ${Math.round(r.top - box.top)}..${Math.round(r.bottom - box.top)} ${getComputedStyle(el).contentVisibility ?? ""} ${el.getAttribute("style") ?? ""}`.slice(0, 200);
    };
    const under = document.elementsFromPoint(box.left + box.width / 2, (Math.max(box.top, 0) + Math.min(box.bottom, innerHeight)) * 0.6).filter((e) => area.contains(e));
    // The longest list on the way up is the conversation: its rows around the screen tell which one is missing.
    const list = under.reduce((most, e) => (e.childElementCount > most.childElementCount ? e : most), area);
    const near = [...list.children].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.bottom > box.top - 2 * area.clientHeight && r.top < box.bottom + 2 * area.clientHeight;
    });
    return [`scroll-lock-and-bookmark 26.3.3`, `${what}; altura ${Math.round(area.scrollTop)} de ${area.scrollHeight - area.clientHeight}, tela ${area.clientHeight}`, `segurando ${pinned}, principal ${mainArea() === area}, ligada ${area.isConnected}`, "embaixo:", ...under.map(line), `lista, ${near.length} de ${list.childElementCount}:`, ...near.slice(0, 20).map(line), ...notes].join("\n");
  };
  /** The still picture of the conversation, while it is over the page. */
  let covered = null;
  /** A white screen that comes and goes is told too, for now, so its cause can be found. */
  const steps = []; // what the last two seconds were like
  let whiteFrom = 0;
  let whiteReport = "";
  let wroteAt = "";
  const watchWhite = () => {
    const now = performance.now();
    const here = area?.isConnected ? area : mainArea();
    if (!here || document.hidden || covered?.isConnected) return void (whiteFrom = 0);
    const box = here.getBoundingClientRect();
    const from = Math.max(box.top, 0);
    const to = Math.min(box.bottom, innerHeight, boxNow()?.getBoundingClientRect().top ?? innerHeight);
    const rows = Array.from({ length: 24 }, (_, i) => from + ((to - from) * (i + 0.5)) / 24);
    const white = to - from > 200 && !rows.some((y) => lineWritten(y, box, ACROSS, here));
    steps.push(`${Math.round(now)} ${white ? "branca" : "escrita"} ${Math.round(here.scrollTop)} de ${here.scrollHeight - here.clientHeight}${here === area ? "" : " outra"}${settling ? " rolando" : ""}${trip ? " indo" : ""}`);
    if (steps.length > 14) steps.shift();
    // Only where something was already written: a conversation that is still opening is white by itself.
    if (!white) {
      wroteAt = location.pathname;
      if (whiteFrom && now - whiteFrom > 500 && whiteReport) tell(inWords("The page went blank for a moment.", "A tela ficou branca por um momento."), `${whiteReport}\nvoltou depois de ${Math.round(now - whiteFrom)}ms, ${Math.round(now - sentAt)}ms depois de enviar\n${steps.join("\n")}`);
      [whiteFrom, whiteReport] = [0, ""];
      return;
    }
    if (wroteAt !== location.pathname) return;
    whiteFrom ||= now;
    if (now - whiteFrom > 300 && !whiteReport && area?.isConnected) whiteReport = `${howItIs("tela toda branca")}\nantes:\n${steps.join("\n")}`;
    if (now - whiteFrom > 4000 && whiteReport) {
      tell(inWords("The page went blank.", "A tela ficou branca."), `${whiteReport}\nnão voltou em 4s, ${Math.round(now - sentAt)}ms depois de enviar\n${steps.join("\n")}`);
      wroteAt = ""; // once is enough
    }
  };
  setInterval(watchWhite, 150);
  /** Nothing helped after sending: says so once, with how the page is built and none of its words. */
  const stillWhite = (rows, from, to) => {
    // At the end Claude leaves room for the answer: that blank is its own.
    const left = area.scrollHeight - area.clientHeight - area.scrollTop;
    if (toldWhite || performance.now() - sentAt > 60000 || left < area.clientHeight) return;
    toldWhite = true;
    const report = howItIs(`parte branca ${rows} de 45, de ${Math.round(from)} a ${Math.round(to)}`);
    tell(inWords("Part of the page stayed blank.", "Ficou uma parte branca."), report);
  };
  /** How tall the conversation is while the blank at its end is known to be the room kept for the answer. */
  let roomIn = 0;
  let blankChecks = 0;
  const viewOf = () => {
    const box = area.getBoundingClientRect();
    return { box, from: Math.max(box.top, 0), to: Math.min(box.bottom, innerHeight, boxNow()?.getBoundingClientRect().top ?? innerHeight) };
  };
  /** How much of the screen, from its bottom up, has nothing written. */
  const blankBelow = () => {
    const { box, from, to } = viewOf();
    const step = (to - from) / 45;
    let rows = 0;
    for (; rows < 45; rows++) {
      const y = to - step * (rows + 0.5);
      if (lineWritten(y, box) || lineWritten(y, box, EDGES)) break;
    }
    return { rows, step };
  };
  const nearEnd = () => area.scrollHeight - area.clientHeight - area.scrollTop < area.clientHeight * 2;
  /**
   * After a message the page keeps a whole screen below it for the answer. You can still scroll there, but only as far as
   * leaves most of the screen written.
   */
  const stopAtTheEnd = () => {
    if (away || trip || dragging || !area?.isConnected || !roomIn || Math.abs(area.scrollHeight - roomIn) > 2 || !nearEnd()) return;
    let moved = false;
    for (let i = 0; i < 6; i++) {
      const { rows, step } = blankBelow();
      // With hardly any screen to look at, such as with another text box on top, nothing can be told.
      if (rows < 15 || step * 45 < area.clientHeight * 0.4) break;
      goTo(area.scrollTop - (rows - 10) * step);
      area.dispatchEvent(new Event("scroll"));
      moved = true;
    }
    if (moved && pinned) pin();
  };
  addEventListener("scroll", (e) => e.isTrusted && settling && (e.target === area || e.target === document) && stopAtTheEnd(), true);
  let lastTop = -1;
  let movedAt = 0;
  let tries = 0;
  const drawHere = () => {
    if (!area?.isConnected || away || trip || dragging) return;
    const top = area.scrollTop;
    const now = performance.now();
    if (Math.abs(top - lastTop) > 1) [lastTop, movedAt, tries] = [top, now, 0];
    if (now - movedAt > 4000) return;
    const box = area.getBoundingClientRect();
    const from = Math.max(box.top, 0);
    const to = Math.min(box.bottom, innerHeight, boxNow()?.getBoundingClientRect().top ?? innerHeight);
    // Close together, or the space between lines would look like a blank.
    const lines = Array.from({ length: 45 }, (_, i) => from + ((to - from) * (i + 0.5)) / 45);
    const written = lines.map((y) => lineWritten(y, box));
    let run, longest, hole;
    const measure = () => {
      [run, longest, hole] = [0, 0, [0, 0]];
      written.forEach((is, i) => {
        run = is ? 0 : run + 1;
        if (run > longest) [longest, hole] = [run, [i + 1 - run, i + 1]];
      });
    };
    measure();
    if (longest >= 15) {
      written.forEach((is, i) => (written[i] = is || lineWritten(lines[i], box, EDGES)));
      measure();
    }
    if (longest < 15) return void (blankChecks = 0);
    // Blank down to the end, even after being told twice: it is the room for the answer, not something left undrawn.
    if (roomIn && run === longest && Math.abs(area.scrollHeight - roomIn) <= 2 && nearEnd()) return now - handUntil < 3000 ? stopAtTheEnd() : undefined;
    if (sentAt > -Infinity && run >= 15 && to - from > area.clientHeight * 0.4 && nearEnd() && now - handUntil < 3000) {
      if (++blankChecks > 3) {
        roomIn = area.scrollHeight;
        blankChecks = 0;
        return stopAtTheEnd();
      }
    }
    if (tries > 5) return stillWhite(longest, ...hole.map((i) => (i * (to - from)) / 45 + from - box.top));
    const here = area;
    if (now - sentAt < 60000) stopFollowing();
    const say = () => here.dispatchEvent(new Event("scroll"));
    say();
    if (now - movedAt < 200) return; // still moving: only told
    const by = [0, 1, 60, here.clientHeight, 2 * here.clientHeight, 1][tries++];
    if (tries === 3) resized(here);
    if (tries === 6) dispatchEvent(new Event("resize"));
    if (!by) return;
    // There and back at once, with nothing in between: waiting, you or the page could move, and the way back would be lost.
    goTo(top >= by ? top - by : top + by);
    say();
    goTo(top);
    say();
  };
  setInterval(drawHere, 150);
  Object.defineProperty(Element.prototype, "scrollTop", {
    ...raw.top,
    set(value) {
      note("scrollTop=", this);
      if (!(held() && this === area) || settles(value)) raw.top.set.call(this, value);
      else tellWhereItIs();
    },
  });
  for (const [name, original] of [["scrollTo", raw.to], ["scrollBy", raw.by], ["scroll", raw.scroll]])
    Element.prototype[name] = function (...args) {
      note(name, this);
      if (!(held() && this === area) || settles(reached(name, args))) return original.apply(this, args);
      tellWhereItIs();
    };
  Element.prototype.scrollIntoView = function (...args) {
    note("scrollIntoView", this);
    if (!(held() && area !== this && area.contains(this))) return raw.into.apply(this, args);
    tellWhereItIs();
  };
  for (const [name, original] of [["scrollTo", raw.winTo], ["scrollBy", raw.winBy], ["scroll", raw.winScroll]])
    window[name] = (...args) => {
      if (!(held() && area === document.scrollingElement)) return original.apply(window, args);
    };

  /** The conversation: what scrolls above the text box. The sidebar and side panels do not count. */
  const mainArea = () => {
    const box = boxNow();
    if (!box) return areaOf(document.elementFromPoint(innerWidth / 2, innerHeight * 0.35));
    const r = box.getBoundingClientRect();
    for (const at of [0.35, 0.2, 0.5, 0.7]) {
      const found = document.elementsFromPoint(r.left + r.width / 2, r.top * at).map(areaOf).find(Boolean);
      if (found) return found;
    }
    return null;
  };
  /** About to write or send: holds the conversation where it is, even if you last touched something else. */
  const holdHere = (sending = false) => {
    const main = mainArea();
    // When sending, hold at once, even if you have just scrolled or clicked something.
    if (sending) {
      going++;
      guardUntil = performance.now() + 8000;
    }
    if (main && (main !== area || (sending && settling))) {
      area = main;
      pin();
    } else if (!pinned && !settling) pin();
  };

  // If the page still jumps after sending, tells what happened, with no text from the conversation.
  const notes = [];
  let watching = 0;
  const describe = (el) => (el ? `${el.tagName}.${String(el.className?.baseVal ?? el.className ?? "").slice(0, 60)}` : "nada");
  const note = (what, el) => {
    if (performance.now() > watching || notes.length > 40) return;
    const from = (new Error().stack ?? "").split("\n").slice(3, 6).map((l) => l.trim().replace(/https?:\/\/\S*\/([^/\s]+)/, "$1").slice(0, 70)).join(" < ");
    notes.push(`${what} ${el === area ? "[conversa]" : describe(el)} | ${from}`);
  };
  /** What is written in the middle of the screen now. Only to compare, it never leaves here. */
  const inView = () => {
    if (!area?.isConnected) return "";
    const r = area.getBoundingClientRect();
    const el = document.elementsFromPoint(r.left + r.width / 2, Math.max(r.top, 0) + Math.min(r.height, innerHeight) * 0.35).find((e) => area.contains(e) && e !== area && e.clientHeight < innerHeight * 0.6);
    return el ? el.textContent.trim().slice(0, 60) : "";
  };
  const tell = (text, report, ...more) => {
    document.getElementById("scroll-lock-notice")?.remove();
    const box = document.createElement("div");
    box.id = "scroll-lock-notice";
    box.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:2147483647;display:flex;gap:8px;align-items:center;padding:8px 12px;border-radius:10px;background:#fff;color:#141413;border:1px solid #dedcd4;font:13px sans-serif;box-shadow:0 2px 10px rgb(0 0 0/.2)";
    const button = ([name, act]) => {
      const b = document.createElement("div");
      b.textContent = name;
      b.style.cssText = "cursor:pointer;font-weight:600;padding:4px 6px";
      b.addEventListener("click", () => {
        box.remove();
        act();
      });
      return b;
    };
    box.append(text, ...[...more, [inWords("Copy what happened", "Copiar o que houve"), () => void navigator.clipboard.writeText(report)], ["✕", () => {}]].map(button));
    document.body.append(box);
  };
  let hands = 0;
  let going = 0; // changes when a trip to a quote is no longer wanted
  const afterSending = () => {
    const now = performance.now();
    sentAt = now;
    void watchView();
    if (now < watching) return;
    watching = now + 4000;
    notes.length = 0;
    const was = { view: inView(), top: area?.scrollTop, area, hands, max: area ? area.scrollHeight - area.clientHeight : 0 };
    setTimeout(() => {
      if (hands !== was.hands || !was.view || document.getElementById("scroll-lock-notice")) return;
      if (inView() === was.view) return;
      const report = [`scroll-lock-and-bookmark 26.3.3`, `antes ${Math.round(was.top)} de ${was.max}; depois ${Math.round(area?.scrollTop ?? -1)} de ${area ? area.scrollHeight - area.clientHeight : -1}`, `mesma área ${area === was.area}, ligada ${was.area?.isConnected}, segurando ${pinned}, marcado ${Boolean(anchor)} ${anchor?.isConnected}`, `área ${describe(area)} | ${area ? getComputedStyle(area).flexDirection + " " + getComputedStyle(area).display : ""}`, `principal agora ${mainArea() === area} ${describe(mainArea())}`, ...notes].join("\n");
      tell(inWords("The page jumped.", "A página pulou."), report, [inWords("↩ Go back", "↩ Voltar"), () => {
        goTo(was.top);
        pin();
      }]);
    }, 4000);
  };

  const byHand = (target, ms = BY_HAND, glide = false) => {
    gliding = glide;
    const found = target instanceof Element ? areaOf(target) : null;
    if (found) area = found;
    if (!area) return;
    handUntil = performance.now() + ms;
    settling = true;
  };
  /** What sticks to the screen does not tell where the page is. */
  const stuck = (el) => {
    for (; el && el !== area; el = el.parentElement) if (/sticky|fixed/.test(getComputedStyle(el).position)) return true;
    return false;
  };
  /** Marks the text in the middle of the screen. */
  const pin = () => {
    lostAt = 0;
    settling = false;
    pinned = false;
    anchor = null;
    if (!area?.isConnected) return;
    const box = area === document.scrollingElement ? { left: 0, top: 0, width: innerWidth, height: innerHeight } : area.getBoundingClientRect();
    for (const at of [0.35, 0.25, 0.5, 0.15, 0.6]) {
      const el = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height * at).find((e) => area.contains(e) && e !== area && e.clientHeight < area.scrollHeight / 2 && !nearEditor(e) && !stuck(e));
      if (!el) continue;
      anchor = el;
      says = el.textContent;
      anchorTop = el.getBoundingClientRect().top;
      areaTop = area.scrollTop;
      pinned = true;
      return;
    }
    // No text to mark: hold only the height.
    areaTop = area.scrollTop;
    pinned = true;
  };
  /** The same text after a redraw: the one nearest to where it was. */
  const sameAgain = () => {
    if (says.trim().length < 8) return null;
    const off = (el) => Math.abs(el.getBoundingClientRect().top - anchorTop);
    return [...area.querySelectorAll(anchor.tagName)].filter((el) => el.textContent === says && el.getClientRects().length).sort((a, b) => off(a) - off(b))[0] ?? null;
  };
  /**
   * Holding is a small correction now and then. One big correction after another means that the page and this script
   * are pulling at each other, and then it is better to let go than to shake.
   */
  let pulls = [];
  const pulled = (by) => {
    if (Math.abs(by) < 30) return false;
    const now = performance.now();
    pulls = [...pulls.filter(([at]) => at > now - 1000), [now, Math.round(by)]];
    if (pulls.length < 12) return false;
    const report = [`scroll-lock-and-bookmark 26.3.3`, `a página e o script brigaram; altura ${Math.round(area.scrollTop)} de ${area.scrollHeight}`, `puxões ${pulls.map(([, much]) => much).join(" ")}`, `marcado ${describe(anchor)} ${anchor?.isConnected}, área ${describe(area)}, principal ${mainArea() === area}`, ...notes].join("\n");
    pulls = [];
    pinned = false;
    anchor = null;
    tell(inWords("The page fought the script, and it let go.", "A página brigou com o script, e ele soltou."), report);
    return true;
  };
  /**
   * What the page draws after this frame's turn would be painted out of place once, and put right only in the next frame:
   * a small jump and back. So the text also goes back to its place right after the page changes, before anything is painted.
   */
  let puts = 0; // in this frame
  const putBack = () => {
    if (!pinned || settling || dragging || away || trip || puts > 7 || !area?.isConnected || !anchor || path !== location.pathname) return;
    const at = anchor.isConnected && anchor.getClientRects().length && anchor.textContent.startsWith(says) ? anchor : performance.now() < guardUntil ? sameAgain() : null;
    if (!at) return;
    const moved = at.getBoundingClientRect().top - anchorTop;
    if (Math.abs(moved) <= 1) return;
    puts++;
    goTo(area.scrollTop + moved);
    areaTop = area.scrollTop;
  };
  const changing = new MutationObserver(putBack);
  let changingIn = null;
  const keep = () => {
    puts = 0;
    if (area !== changingIn) {
      changing.disconnect();
      if ((changingIn = area)) changing.observe(area, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["style", "class"] });
    }
    if (path !== location.pathname) {
      path = location.pathname;
      pinned = settling = false;
      area = anchor = null;
    }
    if (settling && !dragging && performance.now() > handUntil) pin();
    if (pinned && !settling && !dragging && !away) {
      if (!area.isConnected) {
        // The page was rebuilt: find the new area and go back to the same height.
        const next = areaOf(document.elementFromPoint(innerWidth / 2, innerHeight * 0.35));
        if (next) {
          area = next;
          goTo(areaTop);
          pin();
        }
      } else if (!anchor) {
        if (Math.abs(area.scrollTop - areaTop) > 1 && !pulled(areaTop - area.scrollTop)) goTo(areaTop);
      } else if (anchor.isConnected && anchor.getClientRects().length && anchor.textContent.startsWith(says)) {
        lostAt = 0;
        const moved = anchor.getBoundingClientRect().top - anchorTop;
        if (Math.abs(moved) > 1 && !pulled(moved)) {
          goTo(area.scrollTop + moved);
          areaTop = area.scrollTop;
        }
      } else {
        // That text was redrawn, or its place now says something else: look for it, and give it a moment to come back.
        const again = sameAgain();
        lostAt ||= performance.now();
        if (again) anchor = again;
        else {
          if (pulled(areaTop - area.scrollTop)) lostAt = 0;
          else goTo(areaTop);
          if (lostAt && performance.now() - lostAt > 1500) pin();
        }
      }
    }
    requestAnimationFrame(keep);
  };

  addEventListener("wheel", (e) => e.isTrusted && (hands++, byHand(e.target, BY_HAND, true)), { capture: true, passive: true });
  addEventListener("touchmove", (e) => (hands++, byHand(e.target, 1500, true)), { capture: true, passive: true });
  addEventListener("pointerdown", (e) => {
    if (!e.isTrusted || !(e.target instanceof Element)) return;
    if (nearEditor(e.target) || inBox(e.target, e.clientY)) {
      const button = Boolean(e.target.closest("button, [role=button]"));
      holdHere(button);
      if (button) afterSending();
      return;
    }
    const box = e.target.getBoundingClientRect();
    if (areaOf(e.target) === e.target && e.clientX > box.left + e.target.clientWidth) {
      dragging = true;
      byHand(e.target);
    } else if (e.target.closest("button, a, summary, [role=button]")) byHand(e.target, 1200); // opening something, or "jump to the end"
  }, true);
  addEventListener("pointerup", () => {
    if (dragging) handUntil = performance.now() + 200;
    dragging = false;
  }, true);
  addEventListener("keydown", (e) => {
    const writing = e.target instanceof Element && e.target.closest(EDITOR);
    if (writing) {
      const sending = e.key === "Enter" && !e.shiftKey;
      holdHere(sending);
      if (sending) afterSending();
    }
    else if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "].includes(e.key)) byHand(area ?? document.elementFromPoint(innerWidth / 2, innerHeight / 2));
  }, true);
  requestAnimationFrame(keep);

  // The microphone next to "Quote": you talk in a little window near the passage, then the quote and your words go to the text box.
  /** The languages of your browser, and the two this script writes in. */
  const LANGUAGES = [...navigator.languages, "en-US", "pt-BR"].map((l) => ({ en: "en-US", pt: "pt-BR" })[l] ?? l).filter((l, i, all) => all.findIndex((o) => o.slice(0, 2) === l.slice(0, 2)) === i);
  const SPOKEN = "scroll-lock-language";
  /** The one you picked in the talk window. Before that, the first of your browser that is not English, or else English. */
  const language = () => {
    try {
      const picked = localStorage.getItem(SPOKEN);
      if (LANGUAGES.includes(picked)) return picked;
    } catch {
      // The browser keeps nothing here.
    }
    return navigator.languages.map((l) => LANGUAGES.find((o) => o.slice(0, 2) === l.slice(0, 2))).find((l) => l && !l.startsWith("en")) ?? LANGUAGES.find((l) => l.startsWith("en"));
  };
  const inWords = (english, portuguese) => (language().startsWith("pt") ? portuguese : english);
  const plain = (text) => text.replace(/\s+/g, " ").trim();
  const editorNow = () => {
    const at = document.activeElement?.closest?.(EDITOR);
    return at && seen(at) ? at : [...document.querySelectorAll(EDITOR)].filter(seen).pop();
  };
  const seen = (el) => el.getClientRects().length > 0;
  const quoteButton = () => [...document.querySelectorAll("button, [role=button], [role=menuitem]")].find((b) => /^(quote|citar)$/i.test((b.textContent.trim() || b.getAttribute("aria-label") || "").trim()) && seen(b));
  const draw = (d) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: 16, height: 16, fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round" })) svg.setAttribute(k, v);
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
  };
  const drawMic = () => draw("M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21");
  const make = (css, ...inside) => {
    const el = document.createElement("div");
    el.style.cssText = css;
    el.append(...inside);
    return el;
  };
  let quotes = 0; // how many quotes this message already has
  let typing = false; // an answer is being written, step by step: for a moment the box may still be empty
  let firstSaid = "";
  let closePop = null;
  /** The lines you can write in. What the page only shows in there, such as a hint, does not count. */
  const written = (box) => {
    const all = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    const found = [];
    while (all.nextNode()) if (all.currentNode.parentElement.isContentEditable) found.push(all.currentNode);
    return found;
  };
  const textOf = (box) => ("value" in box ? box.value : written(box).map((n) => n.data).join("")).trim();
  // Sent or erased: the next message counts its quotes from the start.
  setInterval(() => {
    const box = quotes && !closePop && !typing && editorNow();
    if (box && !textOf(box)) quotes = 0;
  }, 200);
  const openPop = (range, quoted) => {
    closePop?.();
    const page = getComputedStyle(document.body);
    const rgb = page.color.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
    const dark = /^rgb/.test(page.color) ? rgb[0] + rgb[1] + rgb[2] > 380 : matchMedia("(prefers-color-scheme: dark)").matches;
    const [back, ink, dim, rim, blue, blueBack] = dark ? ["#30302e", "#faf9f5", "#b0aea5", "#55544f", "#a9c6ff", "#2f3d57"] : ["#fff", "#141413", "#73726c", "#dedcd4", "#2c55a8", "#e6edfb"];
    const extract = make(`border-left:2px solid ${rim};padding-left:9px;color:${dim};display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden`, quoted);
    const said = make("flex:1;min-width:0;max-height:160px;overflow:auto;overflow-wrap:anywhere;align-self:center");
    const button = make("flex:none;display:grid;place-items:center;width:26px;height:26px;border-radius:6px;cursor:pointer", drawMic());
    button.title = inWords("Finish", "Terminar");
    const tongue = make(`flex:none;display:grid;place-items:center;min-width:26px;height:26px;border-radius:6px;color:${dim};font-size:12px;cursor:pointer`, language().slice(0, 2).toUpperCase());
    tongue.title = inWords("Change language", "Trocar o idioma");
    const pop = make(`position:fixed;z-index:2147483647;box-sizing:border-box;width:min(322px,calc(100vw - 16px));padding:11px 16px;border:1px solid ${rim};border-radius:14px;background:${back};color:${ink};box-shadow:0 4px 18px rgb(0 0 0/.16);font:15px/1.35 ${page.fontFamily}`, extract, make("display:flex;align-items:flex-end;gap:8px;margin-top:8px", said, tongue, button));
    pop.setAttribute("aria-label", inWords("Ask by voice", "Pergunta por voz"));
    for (const type of ["pointerdown", "mousedown"]) pop.addEventListener(type, (e) => e.preventDefault()); // the cursor stays in the text box

    const TALLEST = 250; // the window with a long speech in it
    let side = null;
    let on = false;
    let ending = false;
    let trouble = "";
    let sure = ""; // what has been understood
    let maybe = ""; // what may still change
    let heard = null;
    let last = range.getBoundingClientRect();
    const spoken = () => {
      const text = `${sure} ${maybe}`.replace(/\s+/g, " ").trim();
      return text.charAt(0).toUpperCase() + text.slice(1);
    };
    const TROUBLE = {
      "not-allowed": inWords("The browser did not allow the microphone. Click the icon to the left of the address and allow it.", "O navegador não deixou usar o microfone. Clique no ícone à esquerda do endereço e permita."),
      "service-not-allowed": inWords("This browser does not allow its speech recognition here.", "Este navegador não deixa usar o reconhecimento de voz dele."),
      "audio-capture": inWords("No microphone was found on this computer.", "Não achei um microfone neste computador."),
      network: inWords("The browser's speech recognition is offline.", "O reconhecimento de voz do navegador está sem conexão."),
    };
    const start = () => {
      const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
      if (!Recognition) return void (trouble = inWords("This browser has no speech recognition. Chrome does.", "Este navegador não tem reconhecimento de voz. No Chrome tem."));
      trouble = "";
      on = true;
      heard = new Recognition();
      heard.lang = language();
      heard.continuous = true;
      heard.interimResults = true;
      const before = sure;
      heard.onresult = (e) => {
        const all = [...e.results];
        const join = (some) => some.map((r) => r[0].transcript.trim()).join(" ");
        sure = `${before} ${join(all.filter((r) => r.isFinal))}`.trim();
        maybe = join(all.filter((r) => !r.isFinal));
      };
      heard.onerror = (e) => {
        if (!TROUBLE[e.error]) return; // silence, for example
        trouble = TROUBLE[e.error];
        on = false;
      };
      // It stops by itself after a silence: keep listening until you finish.
      heard.onend = () => {
        if (!on || ending || !pop.isConnected) return;
        sure = `${sure} ${maybe}`.trim();
        maybe = "";
        setTimeout(() => on && !ending && pop.isConnected && start(), 100);
      };
      heard.start();
    };
    const toTheEnd = (box) => {
      if ("value" in box) return box.setSelectionRange(box.value.length, box.value.length);
      const last = written(box).pop();
      if (last) return getSelection().collapse(last, last.length);
      getSelection().collapse(box.querySelector("p") ?? box, 0);
    };
    const toTheFirst = (box) => {
      if ("value" in box) {
        const at = box.value.indexOf(firstSaid);
        if (at >= 0) box.setSelectionRange(at, at);
        return at >= 0;
      }
      const line = written(box).find((n) => n.data.includes(firstSaid));
      if (line) getSelection().collapse(line, line.data.indexOf(firstSaid));
      return Boolean(line); // not if you rewrote it
    };
    const insert = (text) => document.execCommand("insertText", false, text);
    // The text box takes in one change at a time, and the cursor is one too: a moment between them, or the next would go to the wrong place.
    const moment = () => new Promise((done) => setTimeout(done, 40));
    /** What is written may be erased and written again on the way: until this lets go, the text box grows with it but does not shrink and shake. */
    const onlyGrow = (frame) => {
      const had = frame.style.minHeight;
      let tallest = 0;
      const hold = () => {
        const height = parseFloat(getComputedStyle(frame).height);
        if (height > tallest) frame.style.minHeight = `${(tallest = height)}px`;
      };
      hold();
      const watch = new ResizeObserver(hold);
      watch.observe(frame);
      return () => {
        watch.disconnect();
        frame.style.minHeight = had;
      };
    };
    const type = async (text) => {
      const box = editorNow();
      if (!box || !text) return;
      typing = true;
      const letGo = onlyGrow(box.parentElement);
      try {
        const before = linesOf(box);
        await write(box, text);
        await putRight(box, before, text);
        if (quotes > 1) await nextLine(box);
      } finally {
        letGo();
        typing = false;
      }
    };
    /** The text box in lines, as you see them. */
    const linesOf = (box) => ("value" in box ? box.value : [...box.children].map((line) => written(line).map((n) => n.data).join("")).join("\n")).split("\n").map((l) => l.trim()).filter(Boolean);
    /**
     * An editor that did not see the cursor move writes where it was before, and mixes one answer with another.
     * Then everything is written again, in order, which needs no cursor.
     */
    const putRight = async (box, before, text) => {
      const wanted = quotes === 1 ? [...before, text] : [...before.map((l) => (quotes === 2 && firstSaid && l.includes(firstSaid) && !l.startsWith("[1]") ? `[1] ${l}` : l)), `[${quotes}] ${text}`];
      const right = () => squash(linesOf(box).join("")) === squash(wanted.join(""));
      await moment();
      // A list, a mention or code would lose its form.
      if (right() || "value" in box || box.querySelector("li, pre, [contenteditable='false'] img, [data-type]")) return;
      await rewrite(box, wanted);
    };
    const rewrite = async (box, lines) => {
      box.focus();
      getSelection().selectAllChildren(box);
      for (let i = 0; i < 4; i++) await moment();
      for (const [i, line] of lines.entries()) {
        if (i) document.execCommand("insertParagraph");
        await moment();
        insert(line);
        await moment();
      }
    };
    /** The line waiting at the end for whatever you add, if it is still empty. */
    const emptyLine = (box) => {
      const last = "value" in box ? null : [...box.children].filter((el) => el.getAttribute("contenteditable") !== "false").pop();
      return last?.matches("p, div") && !last.textContent.trim() && !last.querySelector("img, [data-type]") ? last : null;
    };
    /** What you add after a numbered answer goes on a line of its own, or it would be part of that answer. */
    const nextLine = async (box) => {
      const lines = linesOf(box);
      toTheEnd(box);
      await moment();
      if ("value" in box) return void insert("\n");
      document.execCommand("insertParagraph");
      await moment();
      if (linesOf(box).join("\n") === lines.join("\n") || box.querySelector("li, pre, [data-type]")) return;
      // The editor split a line in the middle instead.
      await rewrite(box, lines);
      document.execCommand("insertParagraph");
    };
    const write = async (box, text) => {
      box.focus();
      await moment();
      const old = textOf(box);
      // With more than one quote, each answer has the number of its quote. The first only gets its own now.
      quotes = old && quotes ? quotes + 1 : 1;
      if (quotes === 1) firstSaid = text.slice(0, 40);
      const waiting = old && emptyLine(box);
      if (waiting) getSelection().collapse(waiting, 0);
      else toTheEnd(box);
      await moment();
      // On a line of its own, whatever was there before.
      if (old && !waiting && !("value" in box && box.value.endsWith("\n"))) {
        if ("value" in box) insert("\n");
        else document.execCommand("insertParagraph");
        await moment();
      }
      if (quotes === 1) return void insert(text);
      insert(`[${quotes}] ${text}`);
      await moment();
      if (quotes === 2 && toTheFirst(box)) {
        await moment();
        insert("[1] ");
        await moment();
      }
      toTheEnd(box);
    };
    // Quotes right away with the real "Quote" button, but the quote only shows in the text box when you finish.
    let chip = null;
    let cited = false;
    const start20 = quoted.slice(0, 12);
    const watch = new MutationObserver((changes) => {
      for (const node of changes.flatMap((c) => [...c.addedNodes])) {
        if (chip?.isConnected || !(node instanceof HTMLElement) || pop.contains(node) || area?.contains(node) || node.closest("[contenteditable]:not([contenteditable='false'])") || !plain(node.textContent).includes(start20)) continue;
        chip = node;
        chip.style.setProperty("display", "none", "important");
      }
    });
    const cite = () => {
      const quote = quoteButton();
      if (!quote) return;
      cited = true;
      watch.observe(document.body, { childList: true, subtree: true });
      quote.click();
    };
    const showChip = () => {
      watch.disconnect();
      chip?.style.removeProperty("display");
    };
    /** Gave up: remove the quote with its own X. */
    const dropChip = () => {
      showChip();
      if (chip?.isConnected) (chip.matches("button") ? chip : [...chip.querySelectorAll("button")].pop())?.click();
    };
    /** Done talking: the quote and your words go to the text box together. */
    const finish = () => {
      if (ending) return;
      ending = true;
      let sent = false;
      const send = () => {
        if (sent) return;
        sent = true;
        const text = spoken();
        close();
        if (!text) return dropChip();
        showChip();
        setTimeout(() => type(cited ? text : `“${quoted}” ${text}`), 50);
      };
      if (!on || !heard) return send();
      // Wait for the last words, but not for long.
      on = false;
      heard.onend = send;
      heard.stop();
      setTimeout(send, 1500);
    };
    // Clicking again finishes.
    button.addEventListener("click", () => (trouble && !spoken() ? start() : finish()));

    // What was heard in the wrong language is of no use: it starts over in the next one.
    tongue.addEventListener("click", () => {
      try {
        localStorage.setItem(SPOKEN, LANGUAGES[(LANGUAGES.indexOf(language()) + 1) % LANGUAGES.length]);
      } catch {
        return;
      }
      tongue.textContent = language().slice(0, 2).toUpperCase();
      sure = maybe = "";
      if (on) heard?.abort();
    });

    const draw = () => {
      if (!pop.isConnected) return;
      const text = spoken();
      const show = trouble || text || inWords("Listening…", "Ouvindo…");
      if (said.textContent !== show) {
        said.textContent = show;
        said.scrollTop = said.scrollHeight;
      }
      said.style.color = text && !trouble ? ink : dim;
      button.style.background = on ? blueBack : "transparent";
      button.style.color = on ? blue : dim;
      const now = range.getBoundingClientRect();
      if (now.height) last = now;
      const { width, height } = pop.getBoundingClientRect();
      // It keeps the side it opened on while it grows, unless there is no room left at all.
      const above = last.top - height - 8;
      side ??= last.top - 8 >= TALLEST || last.top > innerHeight - last.bottom ? "above" : "below";
      const top = side === "above" ? above : last.bottom + 8;
      pop.style.top = `${Math.max(8, Math.min(innerHeight - height - 8, top))}px`;
      pop.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, last.left + last.width / 2 - width / 2))}px`;
      requestAnimationFrame(draw);
    };
    const outside = (e) => {
      if (e.isTrusted && !pop.contains(e.target)) finish();
    };
    // Enter finishes, Esc gives up.
    const keys = (e) => {
      if (!e.isTrusted || !["Escape", "Enter"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Enter") finish();
      else {
        close();
        dropChip();
      }
    };
    const close = () => {
      pop.remove();
      on = false;
      heard?.abort();
      CSS.highlights?.delete("claude-trecho");
      removeEventListener("pointerdown", outside, true);
      removeEventListener("keydown", keys, true);
      closePop = null;
    };
    closePop = close;
    addEventListener("pointerdown", outside, true);
    addEventListener("keydown", keys, true);
    // The passage stays painted while you talk.
    if (CSS.highlights && window.Highlight) {
      if (!openPop.sheet) {
        openPop.sheet = new CSSStyleSheet();
        openPop.sheet.replaceSync("::highlight(claude-trecho){background-color:rgb(90 150 255/.4)}");
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, openPop.sheet];
      }
      CSS.highlights.set("claude-trecho", new Highlight(range));
    }
    cite();
    getSelection().removeAllRanges();
    document.body.append(pop);
    start();
    draw();
  };
  // Clicking a quote goes back to where it came from, and paints it for a moment.
  const squash = (text) => text.replace(/\s+/g, ""); // between paragraphs the selection has a line break and the page does not
  const bare = (text) => plain(text).replace(/^[“"'>↩\s]+|[…."”\s]+$/g, "");
  /** Whether it is inside a quote. The page also says "quote" in class names that only style the quotes of a whole message, like "[&_blockquote]:pl-2": those do not count. */
  const inQuote = (el) => {
    for (; el && el !== area; el = el.parentElement) if (el.matches("blockquote, [data-testid*='quote' i]") || [...el.classList].some((name) => /quote/i.test(name) && !/[[\]&:]/.test(name))) return true;
    return false;
  };
  /** What was quoted since the page opened, and where. Only in memory. */
  const kept = [];
  const remember = () => {
    const text = bare(String(getSelection()));
    const main = mainArea();
    if (text && main && kept.at(-1)?.text !== text) kept.push({ text, top: main.scrollTop });
  };
  let talking = false; // this click only closed the voice window
  addEventListener("pointerdown", (e) => {
    talking = Boolean(closePop);
    const button = e.target instanceof Element && e.target.closest(BUTTONS);
    if (button && button === quoteButton()) remember();
  }, true);
  const sameQuote = (quote, text) => {
    const [a, b] = [quote, text].map(squash);
    return b.length >= 6 && (a.startsWith(b) || (a.length >= 6 && b.startsWith(a) && b.length < a.length + 60) || (b.length >= 20 && a.includes(b)));
  };
  /** In a message written as one piece, the "> …" line that was clicked. */
  const lineAt = (e) => {
    const at = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    const whole = at?.startContainer.nodeType === 3 ? at.startContainer.data : "";
    if (!whole.includes("\n")) return null;
    const line = whole.slice(whole.lastIndexOf("\n", at.startOffset - 1) + 1).split("\n")[0];
    return /^\s*>/.test(line) ? bare(line) : null;
  };
  /** The cards right above where you write. */
  const overBox = (el, e) => {
    const box = [...document.querySelectorAll(EDITOR)].filter((b) => b.getClientRects().length).pop()?.getBoundingClientRect();
    return Boolean(box) && !area?.contains(el) && e.clientX > box.left - 60 && e.clientX < box.right + 60 && e.clientY > box.top - 260 && e.clientY < box.bottom + 80;
  };
  /** How far down the conversation something is. */
  const depth = (el) => area.scrollTop + el.getBoundingClientRect().top;
  /** The passage that says this, above the quote and never inside another quote. */
  const findText = (text, above, sizes = [300, 80, 30]) => {
    const says = squash(text);
    for (const wanted of new Set(sizes.map((most) => says.slice(0, most)))) {
      // Down only through what holds the text, to the smallest piece that still does.
      const look = (el) => {
        const holders = [...el.children].filter((child) => squash(child.textContent).includes(wanted));
        for (const child of holders) {
          const found = look(child);
          if (found) return found;
        }
        const whole = !holders.length && el !== area && el.clientHeight < area.scrollHeight / 2 && el.getClientRects().length;
        return whole && depth(el) < above && !inQuote(el) && !/^\s*>/.test(el.textContent) && !nearEditor(el) ? el : null;
      };
      const found = look(area);
      if (found) return found;
    }
    return null;
  };
  /** Paints over the passage for a moment. It is on top of the page and not in it, so a redraw does not take it away. */
  const flash = (el, text, above) => {
    document.getElementById("scroll-lock-flash")?.remove();
    const paint = document.createElement("div");
    paint.id = "scroll-lock-flash";
    paint.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;border-radius:6px;background:rgb(90 150 255)";
    document.body.append(paint);
    const start = performance.now();
    const frame = () => {
      const gone = (performance.now() - start) / 2000;
      if (gone >= 1 || !area?.isConnected) return paint.remove();
      if (!el?.isConnected) el = findText(text, above);
      const box = el?.getBoundingClientRect();
      const view = area.getBoundingClientRect();
      const top = box ? Math.max(box.top - 3, view.top) : 0;
      const height = box ? Math.min(box.bottom + 3, view.bottom) - top : 0;
      Object.assign(paint.style, { display: height > 0 ? "block" : "none", left: `${(box?.left ?? 0) - 6}px`, width: `${(box?.width ?? 0) + 12}px`, top: `${top}px`, height: `${Math.max(0, height)}px`, opacity: `${0.4 * Math.min(1, 1.35 * (1 - gone))}` });
      requestAnimationFrame(frame);
    };
    frame();
  };
  /** A still picture of the conversation, over it, so looking for a passage does not show as scrolling. `unseen` by whoever asks what is under a point. */
  const stillPicture = (unseen = false) => {
    if (area === document.scrollingElement) return () => () => {};
    const box = area.getBoundingClientRect();
    const style = getComputedStyle(area);
    let back = area;
    while (back && /^(rgba\(.*, 0\)|transparent)$/.test(getComputedStyle(back).backgroundColor)) back = back.parentElement;
    const still = area.cloneNode(true);
    // Two things with one id would confuse the page.
    for (const el of [still, ...still.querySelectorAll("[id]")]) el.removeAttribute("id");
    still.setAttribute("aria-hidden", "true");
    still.style.cssText += `;position:fixed!important;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;margin:0;z-index:2147483000;max-width:none;max-height:none;cursor:progress;pointer-events:${unseen ? "none" : "auto"};font:${style.font};color:${style.color};background:${back ? getComputedStyle(back).backgroundColor : "#fff"}`;
    // What floats over the conversation, such as the text box, stays on top.
    const front = boxNow()?.getBoundingClientRect();
    if (front && front.top < box.bottom && front.top > box.top) still.style.clipPath = `inset(0 0 ${box.bottom - front.top}px 0)`;
    const top = area.scrollTop;
    return () => {
      document.body.append(still);
      raw.top.set.call(still, top);
      covered = still;
      return () => still.remove();
    };
  };
  const coverUp = () => stillPicture()();
  /** Goes there with the page's own scrolling held, so the two do not pull at each other on the way. */
  const goBackTo = async (...where) => {
    const mine = (trip = ++going);
    watching = Math.max(watching, performance.now() + 5000);
    notes.length = 0;
    try {
      return await travel(mine, ...where);
    } finally {
      if (trip === mine) trip = 0;
    }
  };
  const travel = async (turn, { text, top }, above, find = () => findText(text, above), height = null) => {
    const moved = hands;
    const over = () => turn !== going || moved !== hands; // you sent, scrolled or clicked another
    const from = area.scrollTop;
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    const light = (el) => !height && flash(el, text, above); // a bookmark shows itself
    settling = false;
    pinned = false;
    let el = find();
    // What is far away is not drawn yet. Look around where it was when quoted, or else some screens up, for a second at most.
    // Where everything is already drawn, scrolling would find nothing more.
    const screen = area.clientHeight;
    let drawn = 0;
    const drawing = new MutationObserver(() => drawn++);
    drawing.observe(area, { childList: true, subtree: true });
    const places = top === undefined ? Array.from({ length: 20 }, (_, i) => from - (i + 1) * 0.85 * screen) : [...[0, -0.8, 0.8, -1.6, 1.6, -2.4, 2.4].map((n) => top + n * screen), ...(height ? Array.from({ length: 20 }, (_, i) => from - (i + 1) * 0.85 * screen) : [])];
    let uncover = null;
    const giveUp = () => {
      drawing.disconnect();
      if (!uncover) return;
      goTo(from);
      uncover();
      pin();
    };
    for (const place of places) {
      if (el || (top === undefined && place < -screen)) break;
      uncover ??= coverUp();
      goTo(place);
      await wait(top === undefined ? 45 : 90);
      if (over()) return giveUp();
      el = find();
      if (top === undefined && !drawn && place < from - 1.5 * screen) break;
    }
    if (!el) {
      giveUp();
      pin();
      return false;
    }
    drawing.disconnect();
    // Until it stays put: what is drawn on the way changes the heights. Behind the picture, so none of it shows.
    const wanted = () => (height ?? depth)(el) - area.getBoundingClientRect().top - Math.min(area.clientHeight, innerHeight) * 0.3;
    if (Math.abs(wanted() - from) > screen) uncover ??= coverUp();
    else light(el);
    let lost = null;
    for (let i = 0, still = 0; i < 24 && still < 2; i++) {
      // Not drawn any more: what was drawn above it pushed it out of sight. Most likely down, so there first.
      if (!el.isConnected) {
        still = 0;
        lost ??= { top: area.scrollTop, looks: [0.8, 1.6, 2.4, -0.8, 3.2, 4, -1.6, 4.8] };
        const look = lost.looks.shift();
        if (look === undefined) break;
        goTo(lost.top + look * area.clientHeight);
        await wait(50);
        if (over()) return uncover?.();
        el = find() ?? el;
        if (el.isConnected) lost = null;
        continue;
      }
      const to = Math.max(0, Math.min(wanted(), area.scrollHeight - area.clientHeight));
      still = Math.abs(to - area.scrollTop) < 3 ? still + 1 : 0;
      if (!still) goTo(to);
      await wait(50);
      if (over()) return uncover?.();
      if (!el.isConnected) el = find() ?? el;
    }
    if (uncover) {
      uncover();
      light(el);
    }
    pin();
    return true;
  };
  addEventListener("click", (e) => {
    const target = e.target;
    if (!e.isTrusted || !(target instanceof Element) || closePop || talking || String(getSelection()).trim() || target.closest(EDITOR) || target.closest("a, #scroll-lock-notice, #scroll-lock-mark, #scroll-lock-to-mark")) return;
    const main = mainArea();
    if (!main) return;
    if (main !== area) {
      area = main;
      pin();
    }
    const inside = area.contains(target);
    const composer = inBox(target) || overBox(target, e);
    if (!composer && !inside) return;
    // The smallest piece with enough text not to be taken for another.
    let el = target;
    for (let up = 0; up < 5 && el.parentElement && el !== area && bare(el.textContent).length < 6; up++) el = el.parentElement;
    const line = lineAt(e);
    const text = line ?? bare(el.textContent);
    const mine = kept.findLast((k) => sameQuote(k.text, text));
    const button = target.closest("button, [role=button]");
    const above = composer ? Infinity : depth(el) - 4;
    // An old quote may not look like one here. The very same words further up give it away.
    const repeated = () => inside && !composer && text.length >= 20 && Boolean(findText(text, above, [300]));
    const cited = Boolean(line || mine || inQuote(target) || (!button && repeated()));
    if (text.length < 6 || text.length > 4000 || (button && text.length < 20 && !mine)) return;
    if (composer ? !cited && !(button && /[“"…]/.test(el.textContent)) : !cited) return;
    // The original of something quoted here is not a quote: clicking it leads nowhere.
    if (mine && !line && !composer && !inQuote(target) && !findText(mine.text, above) && Math.abs(area.scrollTop - mine.top) < area.clientHeight) return;
    void goBackTo(mine ?? { text }, above);
  }, true);
  const quoteAndTalk = (e) => {
    e.stopPropagation();
    const selection = getSelection();
    if (!selection.rangeCount) return;
    const range = selection.getRangeAt(0).cloneRange();
    const quoted = plain(String(selection));
    remember();
    openPop(range, quoted);
    removeMic();
  };
  let added = []; // the divider and the microphone
  const removeMic = () => {
    for (const el of added) el.remove();
    added = [];
  };
  // Where you stopped reading: one bookmark per conversation, at the start of the line you highlight.
  const SAVED = "scroll-lock-marks"; // kept in this browser only
  const BLUE = "rgb(44 111 187)";
  const drawMark = (filled) => {
    const svg = draw("M7 3.5h10a1 1 0 0 1 1 1V20.5l-6-4.5-6 4.5V4.5a1 1 0 0 1 1-1Z");
    if (filled) svg.setAttribute("fill", "currentColor");
    return svg;
  };
  const allMarks = () => {
    try {
      return JSON.parse(localStorage.getItem(SAVED)) ?? {};
    } catch {
      return {};
    }
  };
  let mark = null; // { tag, text, before, at, top } of this conversation
  let markOf = null; // the address it was read for
  let marked = null; // the piece of text on the page
  let lookAgain = 0;
  const saveMark = (next) => {
    const { [location.pathname]: _, ...others } = allMarks();
    // The hundred latest conversations are plenty.
    const kept = Object.entries(others).slice(-99);
    try {
      localStorage.setItem(SAVED, JSON.stringify(Object.fromEntries(next ? [...kept, [location.pathname, next]] : kept)));
    } catch {
      // Full or blocked: it still works until the page closes.
    }
    mark = next;
    marked = null;
    lookAgain = 0;
  };
  /** What is written right before it, to tell two equal lines apart. */
  const textBefore = (el) => {
    for (let up = 0; up < 5 && el && el !== area; up++, el = el.parentElement) {
      const text = squash(el.previousElementSibling?.textContent ?? "");
      if (text) return text.slice(-60);
    }
    return "";
  };
  const findMark = () => {
    const same = [...area.getElementsByTagName(mark.tag)].filter((el) => el.textContent.length < 20000 && squash(el.textContent).startsWith(mark.text) && el.getClientRects().length && !inQuote(el) && !nearEditor(el));
    // Few words, such as a heading, are written in many places: only the one that follows the same text will do.
    if (mark.text.length < 40 && mark.before) return same.find((el) => textBefore(el) === mark.before) ?? null;
    if (same.length < 2) return same[0] ?? null;
    const far = (el) => Math.abs(depth(el) - mark.top);
    return same.find((el) => textBefore(el) === mark.before) ?? same.sort((a, b) => far(a) - far(b))[0];
  };
  /** The top of the line, wherever it fell with the width of now. */
  const markedLine = (el) => {
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let left = mark.at;
    for (let node = texts.nextNode(); node; left -= node.length, node = texts.nextNode()) {
      if (left >= node.length) continue;
      const range = document.createRange();
      range.setStart(node, left);
      range.setEnd(node, left + 1);
      const box = range.getClientRects()[0];
      if (box) return box.top;
    }
    return el.getBoundingClientRect().top;
  };
  const markHere = (e) => {
    e.stopPropagation();
    const selection = getSelection();
    const main = mainArea();
    if (!selection.rangeCount || !main) return;
    area = main;
    const range = selection.getRangeAt(0);
    let node = range.startContainer;
    let from = range.startOffset;
    if (node.nodeType !== 3) {
      node = document.createTreeWalker(node.childNodes[from] ?? node, NodeFilter.SHOW_TEXT).nextNode() ?? node.childNodes[from];
      from = 0;
    }
    let el = node?.nodeType === 3 ? node.parentElement : null;
    while (el && el !== area && /^(inline|contents)/.test(getComputedStyle(el).display)) el = el.parentElement;
    if (!el || el === area || !area.contains(el)) return;
    const upTo = document.createRange();
    upTo.setStart(el, 0);
    upTo.setEnd(node, from);
    const at = String(upTo.cloneContents().textContent).length;
    const gap = el.textContent.slice(at).search(/\S/); // the blank before the first word may be on the line above
    saveMark({ tag: el.tagName.toLowerCase(), text: squash(el.textContent).slice(0, 120), before: textBefore(el), at: at + Math.max(0, gap), top: Math.round(depth(el)) });
    marked = el;
    selection.removeAllRanges();
    removeMic();
    showMark();
  };
  const ribbon = make(`position:absolute;left:0;top:-15px;padding:6px 6px 10px 0;color:${BLUE};cursor:pointer;pointer-events:auto`, drawMark(true));
  ribbon.title = inWords("Remove the bookmark", "Tirar o marcador");
  ribbon.addEventListener("click", (e) => {
    e.stopPropagation();
    saveMark(null);
    showMark();
  });
  const flag = make("position:absolute;height:0;z-index:5;pointer-events:none", make(`position:absolute;left:22px;right:0;top:0;border-top:2px dashed ${BLUE};opacity:.7`), ribbon);
  flag.id = "scroll-lock-mark";
  const toMark = make(`position:fixed;z-index:2147482000;display:none;align-items:center;gap:6px;padding:6px 12px 6px 9px;border-radius:16px;border:1px solid ${BLUE};background:#fff;color:${BLUE};font:600 13px sans-serif;cursor:pointer;box-shadow:0 2px 8px rgb(0 0 0/.12);user-select:none`, drawMark(true), inWords("Go to where I stopped", "Ir para onde parei"));
  toMark.id = "scroll-lock-to-mark";
  toMark.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (toMark.dataset.going || !mark) return;
    toMark.dataset.going = "1";
    const word = toMark.lastChild;
    const { top, text } = mark;
    const moved = hands;
    const found = await goBackTo({ text, top }, Infinity, () => (mark ? (marked = findMark()) : null), (el) => area.scrollTop + markedLine(el));
    if (!found && hands === moved) {
      word.data = inWords("Not found. Scroll up a little and try again", "Não achei. Suba um pouco e tente de novo");
      await new Promise((done) => setTimeout(done, 2500));
    }
    word.data = inWords("Go to where I stopped", "Ir para onde parei");
    delete toMark.dataset.going;
    showMark();
  });
  const showMark = () => {
    if (markOf !== location.pathname) {
      markOf = location.pathname;
      mark = allMarks()[markOf] ?? null;
      marked = null;
      lookAgain = 0;
    }
    const main = mark ? mainArea() ?? area : null;
    if (!mark || !main?.isConnected) {
      flag.remove();
      toMark.remove();
      return;
    }
    if (marked && (!marked.isConnected || !main.contains(marked))) marked = null;
    if (!marked && performance.now() > lookAgain) {
      area ??= main;
      if (area === main) marked = findMark();
      lookAgain = performance.now() + 1000;
    }
    const box = main === document.scrollingElement ? { top: 0, bottom: innerHeight, left: 0 } : main.getBoundingClientRect();
    let visible = false;
    if (marked) {
      if (main !== document.scrollingElement && getComputedStyle(main).position === "static") main.style.position = "relative";
      const line = markedLine(marked);
      const text = marked.getBoundingClientRect();
      const left = Math.max(text.left - 24, box.left + 2);
      const home = main === document.scrollingElement ? document.body : main;
      if (flag.parentElement !== home) home.append(flag);
      const shift = home === document.body ? { x: scrollX, y: scrollY } : { x: main.scrollLeft - box.left - main.clientLeft, y: main.scrollTop - box.top - main.clientTop };
      Object.assign(flag.style, { left: `${left + shift.x}px`, top: `${line - 3 + shift.y}px`, width: `${text.right - left}px` });
      visible = line > box.top - 4 && line < Math.min(box.bottom, boxNow()?.getBoundingClientRect().top ?? innerHeight);
    } else flag.remove();
    const writing = boxNow()?.getBoundingClientRect();
    const show = !visible && writing && writing.top > 80;
    // Next to the right end of the text box, above it, out of the way of what is centered there.
    if (show) Object.assign(toMark.style, { display: "inline-flex", right: `${Math.max(8, innerWidth - writing.right)}px`, bottom: `${innerHeight - writing.top + 26}px` });
    if (!show) toMark.remove();
    else if (!toMark.isConnected) document.body.append(toMark);
  };
  setInterval(showMark, 250);
  const BUTTONS = "button, [role=button], [role=menuitem]";
  let warned = false;
  /** An older copy of this script puts a microphone of its own there, and fights over the scroll. */
  const lookForAnother = () => {
    const others = [...document.querySelectorAll('[title="Citar e falar"]')].filter((el) => !added.some((mine) => mine.contains(el)));
    if (warned || !others.length) return;
    warned = true;
    tell(inWords("Another copy of this script is on, and the two fight. In Tampermonkey, keep only “Claude: scroll lock and bookmark” 26.3.", "Há outro script igual a este ligado, e os dois brigam. No Tampermonkey, deixe só o “Claude: scroll lock and bookmark” 26.3."), "scroll-lock-and-bookmark 26.3: outra cópia ligada");
  };
  const placeMic = () => {
    lookForAnother();
    const quote = String(getSelection()).trim() ? quoteButton() : null;
    if (!quote || closePop) return removeMic();
    // The part of the bar where "Quote" is, next to the other button.
    let cell = quote;
    for (let up = 0; up < 4 && cell.parentElement && cell.parentElement.querySelectorAll(BUTTONS).length < 2; up++) cell = cell.parentElement;
    const row = cell.parentElement;
    if (!row) return;
    if (added.length && added.every((el) => el.parentElement === row)) return;
    removeMic();

    const button = (title, icon, act) => {
      const face = document.createElement("div"); // looks like "Quote"
      face.className = quote.className;
      face.title = title;
      Object.assign(face.style, { display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer", userSelect: "none" });
      face.style.color = getComputedStyle(quote).color;
      face.style.height = `${quote.getBoundingClientRect().height}px`;
      face.style.boxSizing = "border-box";
      face.append(icon);
      for (const type of ["pointerdown", "mousedown"]) face.addEventListener(type, (e) => { e.preventDefault(); e.stopPropagation(); }); // the passage stays selected
      face.addEventListener("click", act);
      if (cell === quote) return face;
      const whole = cell.cloneNode(false);
      whole.removeAttribute("id");
      whole.append(face);
      return whole;
    };
    // The same divider that separates the other two, or a thin line if there is none to copy.
    const before = cell.previousElementSibling;
    const line = (el, side) => el && parseFloat(getComputedStyle(el)[`border${side}Width`]) > 0;
    const divider = () => {
      if (before && !before.matches(BUTTONS) && !before.querySelector(BUTTONS)) {
        const copy = before.cloneNode(true);
        copy.removeAttribute("id");
        return copy;
      }
      return make("width:1px;align-self:stretch;flex:none;background:currentColor;opacity:.2");
    };
    // At the end of the bar, to leave the order of Claude's own buttons alone. The microphone, used the most, has the corner.
    for (const one of [button(inWords("I stopped reading here", "Parei de ler aqui"), drawMark(false), markHere), button(inWords("Quote and talk", "Citar e falar"), drawMic(), quoteAndTalk)]) {
      row.append(one);
      added.push(one);
      if ([one, one.firstElementChild].some((el) => line(el, "Left")) || line(cell, "Right") || line(quote, "Right")) continue;
      const between = divider();
      row.insertBefore(between, one);
      added.push(between);
    }
  };
  setInterval(placeMic, 200);
})();
