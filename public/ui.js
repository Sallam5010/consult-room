// Small building blocks shared by the page: elements, the server, toasts, confirm dialogs, theme.

export const $ = (selector, root = document) => root.querySelector(selector);

/** h("button", { class: "btn", onclick }, "Save") — text children go in as text, never as HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === false || value == null) continue;
    if (key === "class") el.className = value;
    else if (key === "data") Object.assign(el.dataset, value);
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat().filter((c) => c !== false && c != null));
  return el;
}

export async function api(path, body) {
  let res;
  try {
    res = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  } catch {
    throw new Error("The Consult Room server isn't answering. Start it again from the Consult Room shortcut.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `That didn't work (${res.status}).`);
  return data;
}

/** A short notice at the bottom of the window. Errors stay until dismissed; the rest fade after a few seconds. */
export function toast(text, kind = "info") {
  const item = h("div", { class: `toast ${kind}`, role: kind === "error" ? "alert" : "status" }, h("span", {}, text));
  const close = () => item.remove();
  item.append(h("button", { class: "toast-x", "aria-label": "Dismiss", onclick: close }, "×"));
  $("#toasts").append(item);
  if (kind !== "error") setTimeout(close, 4500);
  return item;
}

/** Run an action; if it fails, say why. Returns the result, or undefined after a failure. */
export async function attempt(action) {
  try {
    return await action();
  } catch (e) {
    toast(e.message, "error");
    return undefined;
  }
}

/** Ask before something that can't be taken back. Resolves true only when the action button is pressed. */
export function confirmDialog({ title, body, action, danger = false }) {
  return new Promise((resolve) => {
    const dialog = $("#confirm");
    $("#confirm-title").textContent = title;
    $("#confirm-body").textContent = body;
    const ok = $("#confirm-ok");
    const cancel = $("#confirm-cancel");
    ok.textContent = action;
    ok.className = `btn ${danger ? "danger solid" : "solid"}`;
    // Answered the moment a button is pressed. The dialog's own "close" event (Escape lands there) can arrive a
    // good while later, and whoever asked must not be left waiting on it.
    const answer = (yes) => {
      ok.removeEventListener("click", onOk);
      cancel.removeEventListener("click", onCancel);
      dialog.removeEventListener("close", onClose);
      resolve(yes);
    };
    const onOk = () => answer(true);
    const onCancel = () => answer(false);
    // A "close" that arrives while the dialog is showing belongs to an earlier question: it is not this one's answer.
    const onClose = () => dialog.open || answer(dialog.returnValue === "ok");
    dialog.returnValue = "";
    ok.addEventListener("click", onOk);
    cancel.addEventListener("click", onCancel);
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    cancel.focus(); // the safe choice has the focus
  });
}

// ---- theme: follows the system until the owner picks one ----
const THEME_KEY = "consult-room-theme";
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const currentTheme = () => localStorage.getItem(THEME_KEY) ?? (systemDark.matches ? "dark" : "light");

export function applyTheme(theme = currentTheme()) {
  document.documentElement.dataset.theme = theme;
  $('meta[name="theme-color"]').content = theme === "dark" ? "#121a24" : "#e9edf2";
  const button = $("#theme");
  if (button) button.textContent = theme === "dark" ? "Light theme" : "Dark theme";
}

export function toggleTheme() {
  const next = currentTheme() === "dark" ? "light" : "dark";
  localStorage.setItem(THEME_KEY, next);
  applyTheme(next);
}
systemDark.addEventListener("change", () => applyTheme());

export const timeOf = (ts) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
