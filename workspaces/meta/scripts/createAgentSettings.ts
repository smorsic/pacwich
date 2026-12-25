import { mkdir, readdir, readlink, rm, symlink } from "node:fs/promises";
import path from "path";
import { createScriptLogger } from "../util";

const AGENTS_SKILLS_DIR = ".agents/skills";

// Target directories for symlinks
const TARGET_DIRECTORIES = [
  { key: "claude", dir: ".claude/skills" },
  { key: "opencode", dir: ".opencode/skills" },
  { key: "pi", dir: ".pi/skills" },
];

/**
 * Mirror every skill under .agents/skills into the configured target directories as symlinks.
 * Handles creation, pruning, and updating of symlinks in a DRY manner.
 */
if (import.meta.main) {
  const root = process.env.PACWICH_PROJECT_PATH as string;
  const logger = createScriptLogger({ name: "agent-settings" });

  const agentsSkillsPath = path.resolve(root, AGENTS_SKILLS_DIR);
  const targets = TARGET_DIRECTORIES.map(({ key, dir }) => ({
    key,
    absolute: path.resolve(root, dir),
  }));

  // Ensure all target directories exist.
  await Promise.all(targets.map((t) => mkdir(t.absolute, { recursive: true })));

  // List source skill directories
  const sourceNames = (await readdir(agentsSkillsPath, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const sourceSet = new Set(sourceNames);

  // Remove stale entries in each target directory.
  await Promise.all(
    targets.map(async (t) => {
      const entries = await readdir(t.absolute);
      for (const entry of entries) {
        if (!sourceSet.has(entry)) {
          logger.debug(`Pruning stale ${t.absolute}/${entry}`);
          await rm(path.join(t.absolute, entry), {
            recursive: true,
            force: true,
          });
        }
      }
    }),
  );

  // Create or update symlinks for each source.
  for (const name of sourceNames) {
    for (const t of targets) {
      const linkPath = path.join(t.absolute, name);
      const targetRel = path.relative(
        t.absolute,
        path.join(agentsSkillsPath, name),
      );

      let currentTarget: string | null = null;
      try {
        currentTarget = await readlink(linkPath);
      } catch {
        // Not a symlink or does not exist
      }

      if (currentTarget === targetRel) continue; // already correct

      await rm(linkPath, { recursive: true, force: true });
      await symlink(targetRel, linkPath);
      logger.info(`Linked ${t.absolute}/${name} -> ${targetRel}`);
    }
  }

  logger.info("Agent settings up to date");
}
