"use client";

export function SkipLink() {
  return (
    <a
      className="skip-link"
      href="#main-content"
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        // Suspense can show a loading screen before <main> exists. Keep the
        // account recovery or lookbook fragment intact in either state.
        const main = document.querySelector("main") ?? document.getElementById("main-content");
        if (!main) return;
        const target = main.querySelector<HTMLElement>("h1, iframe") ?? main;
        if (!target.hasAttribute("tabindex") && target.tabIndex < 0) target.tabIndex = -1;
        event.preventDefault();
        target.focus();
      }}
    >
      跳到主要内容
    </a>
  );
}
