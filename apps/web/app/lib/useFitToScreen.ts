import { useEffect, type RefObject } from "react";

/** Below this the host page keeps its own phone layout (see the end of globals.css). */
const MIN_WIDTH = 700;
/** Past this, text gets too small to read across a living room. */
const MIN_ZOOM = 0.5;

/**
 * The host screen is drawn for a laptop or a TV browser at 1280×720 or more. Some TV
 * browsers lay pages out much smaller: Silk on a Fire TV Stick reports 960×540. The
 * short-screen CSS tightens the layout, but a board with many players can still run off
 * the bottom (and so can a 1280×720 laptop). On a landscape screen this zooms the shell
 * down just enough for all of it to fit, and only ever down (big screens stay 1:1).
 * Overlays (reveal, announcements) follow the same factor through CSS.
 */
/** `ready`: the page is past its loading messages, so both refs point at the real screen. */
export function useFitToScreen(stage: RefObject<HTMLElement | null>, shell: RefObject<HTMLElement | null>, ready: boolean) {
  useEffect(() => {
    const st = stage.current;
    const sh = shell.current;
    if (!st || !sh) return;
    let frame = 0;

    const reset = () => {
      st.classList.remove("fit");
      st.style.removeProperty("--fit");
      st.style.removeProperty("--fit-w");
    };
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const width = window.innerWidth;
        const height = window.innerHeight;
        if (width < MIN_WIDTH || width <= height) return reset();
        // Measure at 1:1, then scale that same layout down. The shell keeps its 1:1 width while
        // zoomed (--fit-w), or it would lay out wider and the board's 16:9 squares would grow taller
        // with it. A few check steps cover screens that stretch to the window's height (picture
        // questions). All of this runs before the next paint, so nothing flickers.
        // scrollHeight is in the shell's own, unzoomed pixels.
        st.classList.remove("fit");
        let natural = sh.scrollHeight;
        if (natural <= height) return reset();
        st.style.setProperty("--fit-w", `${sh.getBoundingClientRect().width}px`);
        let zoom = 1;
        for (let step = 0; step < 6; step++) {
          zoom = Math.max(MIN_ZOOM, Math.floor(Math.min(zoom - 0.01, height / natural) * 100) / 100);
          st.classList.add("fit");
          st.style.setProperty("--fit", String(zoom));
          natural = sh.scrollHeight;
          if (natural * zoom <= height + 1 || zoom === MIN_ZOOM) break;
        }
      });
    };

    const observer = new ResizeObserver(fit);
    observer.observe(sh);
    // Some screens (picture questions) are laid out to the window's height, so a long question
    // overflows without the shell changing size: re-check whenever the content changes too.
    const changes = new MutationObserver(fit);
    changes.observe(sh, { childList: true, subtree: true, characterData: true });
    sh.addEventListener("load", fit, true); // a picture arriving changes the layout
    window.addEventListener("resize", fit);
    fit();
    return () => {
      observer.disconnect();
      changes.disconnect();
      sh.removeEventListener("load", fit, true);
      window.removeEventListener("resize", fit);
      cancelAnimationFrame(frame);
      reset();
    };
  }, [stage, shell, ready]);
}
