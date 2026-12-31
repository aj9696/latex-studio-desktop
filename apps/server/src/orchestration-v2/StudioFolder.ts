import { lstat, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";

// The two advisory branch labels at first chat launch otherwise start two
// Git processes for a plain Studio working copy. Never use this shortcut
// for checkpoints or writes. Recheck every launch, including all ancestors.
export async function unversionedStudioFolder(root: string) {
  if (!root || root !== process.env.STUDIO_FIGURE_ROOT || process.env.GIT_DIR ||
      process.env.GIT_WORK_TREE || process.env.GIT_COMMON_DIR) return false;
  try {
    if (await realpath(root) !== root) return false;
    for (let dir = root; ; dir = dirname(dir)) {
      // A .git directory or file, or a potential bare repo, merits a real probe.
      for (const marker of [".git", "HEAD"]) {
        try {
          await lstat(join(dir, marker));
          return false;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") return false;
        }
      }
      if (dirname(dir) === dir) return true;
    }
  } catch {
    return false;
  }
}
