// "Where is my file?" behind the start page: the folder CSLMapView exports to on this computer's OS, a button
// to copy it, and how to jump straight there in the system's file picker.
//
// CSLMapView writes its exports into a CSLMapView folder inside the game's install folder
// (steamapps/common/Cities_Skylines/CSLMapView), as .cslmap.gz since mod version 2.3.0. The paths below are
// Steam's default library on each OS; a custom library is covered by Steam's "Browse local files".
// Vellum Bridge's .vellummap exports go to a folder in Documents or the home folder.
import { t, onLang } from './i18n';

import { EXPORT_DIRS, BRIDGE_DIRS, SAVE_DIRS, CS2_DIR, OS_NAMES, detectOS, type OS } from './findfile-os';

const kbd = (...keys: string[]) => keys.map((k) => `<kbd>${k}</kbd>`).join('');
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** the file button under it, named in the steps */
const btn = () => `<b>${esc(t('Choose a .cslmap file'))}</b>`;

/** Numbered steps for jumping to a folder in each OS's file picker (HTML; keys as <kbd>). */
function steps(os: OS): string[] {
  if (os === 'mac') return [
    t('Copy the folder path above.'),
    t('Click {button} below. In the window that opens, press {keys}.', { button: btn(), keys: kbd('⌘', '⇧', 'G') }),
    t('Paste with {keys}, press {enter}, then pick the newest file.', { keys: kbd('⌘', 'V'), enter: kbd('Return') }),
  ];
  if (os === 'windows') return [
    t('Copy the folder path above.'),
    t('Click {button} below. In the window that opens, press {keys} to jump to the address bar.', { button: btn(), keys: kbd('Alt', 'D') }),
    t('Paste with {keys}, press {enter}, then pick the newest file.', { keys: kbd('Ctrl', 'V'), enter: kbd('Enter') }),
  ];
  return [
    t('Copy the folder path above.'),
    t('Click {button} below. In the window that opens, press {keys} to type a location.', { button: btn(), keys: kbd('Ctrl', 'L') }),
    t('Paste with {keys}, press {enter}, then pick the newest file.', { keys: kbd('Ctrl', 'V'), enter: kbd('Enter') }),
  ];
}

/** CSLModernMap writes to "CSLModernMap" relative to the game's working folder (the install folder, beside CSLMapView's;
 *  its config's GetOutputDirPath), unless a folder is set in its options */
const cmmDir = (os: OS) => EXPORT_DIRS[os].replace(/CSLMapView([\\/]?)$/, 'CSLModernMap$1');
/** Renders the helper into `el` and keeps it in the current language. */
export function mountFindFile(el: HTMLElement) {
  const detected = detectOS();
  let os: OS = detected ?? 'windows';
  /** which path was just copied ('cslmap' | 'bridge'), for the button's feedback */
  let copied = '';
  const pathBox = (id: string, which: string, path: string) => `<div class="ff-path">
        <code id="${id}" title="${esc(path)}">${esc(path).replace(/([\\/])/g, '$1<wbr>')}</code>
        <button type="button" class="ff-copy${copied === which ? ' done' : ''}" data-copy="${which}" aria-describedby="${id}">${esc(copied === which ? t('Copied') : t('Copy path'))}</button>
      </div>`;

  const render = () => {
    el.innerHTML = `
      <div class="ff-head">
        <div class="ff-os" role="tablist" aria-label="${esc(t('Operating system'))}">${(Object.keys(OS_NAMES) as OS[]).map((o) => `<button type="button" role="tab" data-os="${o}" aria-selected="${o === os}"${o === os ? '' : ' tabindex="-1"'}>${OS_NAMES[o]}</button>`).join('')}</div>
      </div>
      ${detected ? '' : `<p class="ff-note">${esc(t('Open this page on the computer you play on, then pick your system.'))}</p>`}
      <p class="ff-lede">${esc(t('CSLMapView saves your exports here:'))}</p>
      ${pathBox('ffPath', 'cslmap', EXPORT_DIRS[os])}
      <ol class="ff-steps">${steps(os).map((s) => `<li>${s}</li>`).join('')}</ol>
      <p class="ff-alt">${esc(t('Steam library somewhere else? In Steam, right-click Cities: Skylines, choose Manage, then Browse local files, and open the CSLMapView folder.'))}</p>
      <p class="ff-lede ff-bridge">${esc(t('Vellum Bridge saves .vellummap exports here, in a folder for each city:'))}</p>
      ${pathBox('ffBridgePath', 'bridge', BRIDGE_DIRS[os])}
      ${os === 'windows' ? `<p class="ff-alt">${esc(t('If OneDrive backs up your Documents folder, look in OneDrive, Documents, Vellum Bridge instead.'))}</p>` : ''}
      <p class="ff-lede ff-bridge">${esc(t('CSLModernMap saves .cmm exports next to it, unless you chose another folder in its options:'))}</p>
      ${pathBox('ffCmmPath', 'cmm', cmmDir(os))}
      <p class="ff-lede ff-bridge">${esc(t('No export? The game keeps your saves (.crp) here. They open without a mod, as an experiment:'))}</p>
      ${pathBox('ffSavePath', 'save', SAVE_DIRS[os])}${os === 'windows' ? `
      <p class="ff-lede ff-bridge">${esc(t('Cities: Skylines II keeps its saves (.cok) here. They open without a mod, as an experiment:'))}</p>
      ${pathBox('ffCs2Path', 'cs2', CS2_DIR)}` : ''}`;
  };

  el.addEventListener('click', async (e) => {
    const tg = e.target as HTMLElement;
    const tab = tg.closest<HTMLElement>('[data-os]');
    if (tab) { os = tab.dataset.os as OS; copied = ''; render(); el.querySelector<HTMLElement>(`[data-os="${os}"]`)?.focus(); return; }
    const btn = tg.closest<HTMLElement>('.ff-copy');
    if (btn) {
      const which = btn.dataset.copy === 'bridge' || btn.dataset.copy === 'cmm' || btn.dataset.copy === 'save' || btn.dataset.copy === 'cs2' ? btn.dataset.copy : 'cslmap';
      const path = which === 'bridge' ? BRIDGE_DIRS[os] : which === 'cmm' ? cmmDir(os) : which === 'cs2' ? CS2_DIR : which === 'save' ? SAVE_DIRS[os] : EXPORT_DIRS[os];
      try { await navigator.clipboard.writeText(path); }
      catch {
        // clipboard blocked (non-secure context, permissions): select the text so the user can copy it
        const code = el.querySelector(which === 'bridge' ? '#ffBridgePath' : which === 'cmm' ? '#ffCmmPath' : which === 'cs2' ? '#ffCs2Path' : which === 'save' ? '#ffSavePath' : '#ffPath')!; const r = document.createRange(); r.selectNodeContents(code);
        const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(r);
        try { document.execCommand('copy'); } catch { /* the selection is there to copy by hand */ }
      }
      copied = which; render();
      setTimeout(() => { copied = ''; render(); }, 2200);
    }
  });
  el.addEventListener('keydown', (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-os]');
    if (!tab || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    const all = Object.keys(OS_NAMES) as OS[];
    os = all[(all.indexOf(tab.dataset.os as OS) + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
    copied = ''; render(); el.querySelector<HTMLElement>(`[data-os="${os}"]`)?.focus(); e.preventDefault();
  });
  render();
  onLang(render);
}
