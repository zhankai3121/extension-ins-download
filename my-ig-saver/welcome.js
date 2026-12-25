// Localizes the welcome page. `__MSG_*__` substitution only works in the
// manifest and in CSS, so HTML has to be swapped at runtime: every element
// carrying data-i18n gets its text from _locales/<locale>/messages.json.
// The markup ships with the `en` copy, so the page still reads correctly if a
// key is missing (getMessage returns "") or the script never runs.

for (const el of document.querySelectorAll("[data-i18n]")) {
  const msg = chrome.i18n.getMessage(el.dataset.i18n);
  if (msg) el.textContent = msg;
}

// Keep the lang attribute honest for screen readers and font fallback.
document.documentElement.lang = chrome.i18n.getUILanguage();
