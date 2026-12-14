/**
 * @file Uploads into Copilot's prompt box through the "+" menu, the same file chooser a user gets: clearing
 * chips an earlier attempt left, uploading, and waiting until each file's chip says it is stored. The wait
 * stops at once when the user presses Esc.
 * @see {@link ../../docs/file-exchange.md#packs-zipdocx | Copilot file exchange: packs}
 */
import path from 'node:path';
import type { Page } from '@co-reiner/browser';
import type { StatusListener } from '@co-reiner/core';
import * as S from './selectors.ts';

/** Image files, which Copilot keeps in the page instead of storing them in OneDrive. */
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp)$/i;

/** Take every attachment chip out of the prompt box's draft, and wait until they are gone. */
export async function removeDraftAttachments(page: Page): Promise<void> {
  const buttons = page.locator(S.REMOVE_ATTACHMENT);
  // Bounded: a chip that will not go must not hold the turn forever.
  for (let i = 0; i < 20 && (await buttons.count()) > 0; i++) {
    await buttons.first().click();
    await page.waitForTimeout(300);
  }
  const chips = page.locator(S.ATTACHMENT);
  for (let i = 0; i < 10 && (await chips.count()) > 0; i++) await page.waitForTimeout(300);
}

/** A chip as read from the page: the file names it gives (its label, its remove button's) and whether it is stored. */
export interface Chip {
  names: string[];
  ready: boolean;
}

/**
 * The chips in the prompt box. A chip is stored when it has an `SPO_` id (the earlier chip), is an image
 * (kept in the page), or names the file's type ("Text file") with nothing still in progress (the current
 * chip, whose id is set from the start).
 */
const readChips = (page: Page, images: string[]): Promise<Chip[]> =>
  page.evaluate(
    ({ chip, images, kind, busy }) =>
      [...document.querySelectorAll(chip)].map((c) => {
        const label = c.getAttribute('aria-label') ?? '';
        const remove = c.querySelector('button')?.getAttribute('aria-label') ?? '';
        const type = c.querySelector(kind)?.textContent?.trim() ?? '';
        const typed = type !== '' && !/upload|%/i.test(type) && !c.querySelector(busy) && !c.matches(busy);
        // The file's whole name: the earlier chip's label, or the current chip's "Remove <name>" button.
        const names = [label, remove.replace(/^Remove\s+/i, '')].filter(
          (n) => n && !/^Remove attachment/i.test(n),
        );
        return { names, ready: c.id.startsWith('SPO_') || images.includes(label) || typed };
      }),
    { chip: S.ATTACHMENT, images, kind: S.ATTACHMENT_TYPE, busy: S.ATTACHMENT_BUSY },
  );

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * True when a chip's name is this file's: exactly, or as OneDrive renames a duplicate upload ("<name>.zip.docx"
 * becomes "<name>.zip 1.docx"). Whole names only, so report-summary.txt never stands for report.txt.
 */
export function namesFile(chipName: string, file: string): boolean {
  const ext = /\.[^.]+$/.exec(file)?.[0] ?? '';
  const stem = file.slice(0, file.length - ext.length);
  return chipName === file || new RegExp(`^${escapeRegExp(stem)} \\d+${escapeRegExp(ext)}$`).test(chipName);
}

/**
 * How many of the files have a stored chip of their own: each chip stands for one file at most, so two
 * uploads of the same name need two chips.
 */
export function storedCount(chips: Chip[], files: string[]): number {
  const used = new Set<number>();
  let count = 0;
  for (const file of files) {
    const at = chips.findIndex((c, i) => c.ready && !used.has(i) && c.names.some((n) => namesFile(n, file)));
    if (at === -1) continue;
    used.add(at);
    count++;
  }
  return count;
}

/** Copilot's failure wording in an alert; it also shows informational ones ("… will send a copy to OneDrive"). */
async function refusal(page: Page): Promise<string | undefined> {
  const alert = await page
    .locator('[role="alert"]')
    .allInnerTexts()
    .then((t) => t.join(' ').trim())
    .catch(() => '');
  return /can['’]?t|couldn['’]?t|cannot|unable|failed|not supported|too large|exceeds|blocked/i.test(alert)
    ? alert
    : undefined;
}

/**
 * Upload files into the prompt box and wait until each one's chip is stored. Returns early, with the upload
 * left to the caller to clear, as soon as `stopped` says the user pressed Esc.
 */
export async function attach(
  page: Page,
  files: string[],
  opts: { onStatus?: StatusListener; stopped?: () => boolean } = {},
): Promise<void> {
  const names = files.map((f) => path.basename(f));
  const images = names.filter((n) => IMAGE_FILE.test(n));
  // Chips left in the draft by an earlier, unsent attempt would go out with this prompt; remove them.
  await removeDraftAttachments(page);
  opts.onStatus?.(`Uploading ${names.join(', ')}…`);
  const chooser = page.waitForEvent('filechooser', { timeout: 15_000 });
  // Handled here, so a failed click cannot leave the wait rejecting unhandled; the await below rethrows.
  chooser.catch(() => {});
  await page.locator(S.PLUS_MENU).first().click();
  await page.getByRole('menuitem', { name: S.UPLOAD_MENU_ITEM }).click();
  await (await chooser).setFiles(files);
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    if (opts.stopped?.()) return;
    const done = storedCount(await readChips(page, images), names);
    if (done >= names.length) return;
    const refused = await refusal(page);
    if (refused) throw new Error(`Copilot refused the upload: ${refused}`);
    opts.onStatus?.(`Uploading ${names.join(', ')}… (${done}/${names.length})`);
    await page.waitForTimeout(500);
  }
  throw new Error(`Uploading ${names.join(', ')} did not finish in 5 minutes.`);
}
