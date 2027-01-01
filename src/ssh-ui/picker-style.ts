/** Local picker in the browser's modal layer, above both the sidebar and remote workspace. */
export const pickerStyle = `
  :host {
    color-scheme: light;
    --paper: #fff; --ink: #0f1115; --muted: #61666b; --line: #0000001a;
    --hover: #2631480f; --soft: #f5f6f8; --accent: #346bd7; --danger: #bb2727; --positive: #158049;
    font: 13px/1.5 system-ui, sans-serif; color: var(--ink);
  }
  :host([data-dark]) {
    color-scheme: dark;
    --paper: #232324; --ink: #f9fafb; --muted: #cfd3d6; --line: #ffffff1f;
    --hover: #ffffff14; --soft: #303032; --accent: #7aaaff; --danger: #ff9393; --positive: #64dc94;
  }
  .panel {
    --bottom: 88px;
    position: fixed; inset: auto auto var(--bottom) 8px; margin: 0; padding: 0;
    width: min(372px, 100vw - 16px); height: min(480px, 100dvh - var(--bottom) - 48px);
    max-width: none; max-height: none; border-radius: 16px; overflow: hidden;
    box-shadow: 0 10px 36px #0002, 0 2px 8px #0001;
    background: var(--paper); color: var(--ink); font: inherit;
    flex-direction: column; box-sizing: border-box; container-type: size;
    border: 1px solid var(--line); overflow-wrap: anywhere; -webkit-app-region: no-drag;
  }
  .panel[open] { display: flex; }
  .panel::backdrop { background: rgb(0 0 0 / .14); }
  .header, .bar, .actions, .row, .search, button { display: flex; align-items: center; gap: 8px; }
  .header { flex: none; padding: 10px 12px 8px 18px; border-bottom: 1px solid var(--line); }
  .heading { font-size: 15px; font-weight: 500; margin: 0; flex: 1; }
  .content, .directory, .form, .summary { display: flex; flex-direction: column; }
  .content { overflow: auto; flex: 1; padding: 12px; gap: 12px; scroll-padding-block: 8px; }
  .summary { flex: none; gap: 4px; }
  .row {
    min-height: 36px; padding: 8px; border-radius: 10px; width: 100%;
    box-sizing: border-box; gap: 10px; text-align: start;
  }
  .row .name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .device { display: inline-flex; min-width: 0; white-space: nowrap; }
  .prefix, .suffix { overflow: hidden; text-overflow: ellipsis; }
  .suffix { flex-shrink: 0; max-width: 100%; }
  .row .status, .row .connected, .verb { flex: none; white-space: nowrap; }
  .row[aria-current] { background: var(--soft); }
  .row[aria-current] > svg:last-child, .connected { color: var(--positive); }
  .row .status, .bar, .hint, .empty { color: var(--muted); }
  .bar { justify-content: space-between; padding-left: 8px; font-weight: 500; gap: 4px; }
  .directory { flex: 1; min-height: 198px; border-top: 1px solid var(--line); padding-top: 6px; gap: 6px; }
  .list { overflow-y: auto; min-height: 0; flex: 1; }
  .list, .content { scrollbar-width: thin; scrollbar-color: var(--line) transparent; }
  .empty { display: grid; align-content: center; min-height: 100%; padding: 8px; box-sizing: border-box; text-align: center; }
  .placeholder { height: 12px; width: 55%; margin: 12px 8px 20px; border-radius: 6px; background: var(--hover); }
  .placeholder:nth-child(2) { width: 74%; }
  .form { flex: none; gap: 14px; padding: 4px 6px; }
  .form .heading { font-size: 14px; }
  .field { display: grid; gap: 5px; }
  .pair { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr) 84px; }
  .actions { flex-wrap: wrap; justify-content: end; margin-top: 4px; }
  .hint, .error, .fingerprint { margin: 0; white-space: pre-wrap; }
  .error { overflow-wrap: anywhere; user-select: text; cursor: text; color: var(--danger); padding: 4px 8px; }
  .feedback { flex: none; }
  .feedback button { width: 100%; margin-top: 6px; }
  [hidden], .error:empty { display: none; }
  .error:focus-visible, .heading:focus-visible { outline: none; border-radius: 6px; background: var(--soft); }
  .heading:focus-visible { box-shadow: 0 0 0 4px var(--soft); }
  .fingerprint { background: var(--soft); border-radius: 10px; padding: 12px; font: 13px/1.6 monospace; }
  button, input { font: inherit; color: inherit; box-sizing: border-box; margin: 0; min-width: 0; }
  button {
    flex: none; background: transparent; padding: 6px 12px; border: 0; border-radius: 10px;
    cursor: pointer; justify-content: center; min-height: 32px;
  }
  button:hover:enabled, button:active:enabled { background: var(--hover); }
  button:disabled { cursor: default; }
  .icon:disabled, .list[aria-busy=true] button { opacity: .55; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .primary, .primary:hover:enabled, .primary:active:enabled { background: var(--ink); color: var(--paper); }
  .primary:hover:enabled { opacity: .85; }
  .primary:focus-visible { outline-color: var(--paper); outline-offset: -4px; }
  .secondary { background: var(--soft); }
  .icon { padding: 6px; width: 32px; }
  svg { flex: none; width: 16px; height: 16px; }
  .search, input { border: 1px solid var(--line); border-radius: 10px; background: var(--paper); }
  .search { padding-inline: 10px; color: var(--muted); }
  input { height: 36px; width: 100%; padding: 0 10px; }
  input::placeholder { color: var(--muted); }
  input:focus, .search:focus-within { outline: 2px solid var(--accent); outline-offset: -1px; }
  .search input { border: 0; padding: 0; color: var(--ink); outline: none; }
  input[aria-invalid] { border-color: var(--danger); }
  @container (max-height: 400px) {
    .header { padding-block: 5px; }
    .content { gap: 6px; padding-block: 8px; }
    .row { min-height: 32px; padding-block: 6px; }
    .summary { gap: 0; }
    .directory {
      display: grid; grid-template-columns: minmax(0, 1fr) auto;
      grid-template-rows: auto minmax(0, 1fr) auto; min-height: 120px;
    }
    .bar { grid-area: 1 / 2; padding: 0; }
    .caption { display: none; }
    .search { grid-area: 1 / 1; }
    .list, .directory > button { grid-column: 1 / -1; }
    .form { gap: 8px; }
    .form #host { word-break: break-all; line-height: 1.35; }
    .fingerprint { padding: 8px 10px; line-height: 1.4; }
  }
  @container (max-width: 260px) {
    .pair { grid-template-columns: minmax(0, 1fr); }
    .row { flex-wrap: wrap; }
    .content { padding: 8px; }
  }
`
