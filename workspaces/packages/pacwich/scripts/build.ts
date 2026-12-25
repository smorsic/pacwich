import {
  readFileSync,
  writeFileSync,
  rmSync,
  renameSync,
  copyFileSync,
  readdirSync,
  mkdirSync,
  cpSync,
  chmodSync,
  symlinkSync,
} from "fs";
import path from "path";
import { getToolEndUserVersion } from "@pacwich/common";
import { PACWICH_VERSION } from "@pacwich/common/version";
import { createScriptLogger } from "@pacwich/meta/util";
import {
  createAgentDocs,
  PUBLIC_AGENT_DOC_FILE_NAMES,
  renderPublicAgentsMd,
} from "@pacwich/meta/util/agentDocs";
import { createRslib, mergeRslibConfig, type RslibConfig } from "@rslib/core";
import { $ } from "bun";
import { generateDtsBundle } from "dts-bundle-generator";
import { createFileSystemProject } from "pacwich_local";

import rsLibConfigRaw, { IS_TEST_BUILD, DIST_PATH } from "../rslib.config.ts";

const PACKAGE_JSON_PATH = path.resolve(__dirname, "../package.json");

const ROOT_PACKAGE_JSON_PATH = path.resolve(
  process.env.PACWICH_PROJECT_PATH as string,
  "package.json",
);

const logger = createScriptLogger({ name: "Build" });

const processPackageJson = () => {
  const {
    version,
    description,
    exports,
    homepage,
    repository,
    bin,
    type,
    dependencies,
    keywords,
    scripts,
  } = JSON.parse(readFileSync(path.resolve(PACKAGE_JSON_PATH)).toString());

  const { license } = JSON.parse(
    readFileSync(ROOT_PACKAGE_JSON_PATH).toString(),
  );

  return {
    dependencies,
    inputPackageJson: {
      version,
      description,
      type,
      exports,
      homepage,
      repository,
      bin,
      dependencies,
      keywords,
      scripts,
    },
    outputPackageJson: {
      name: "pacwich",
      version,
      description,
      type,
      license,
      exports: Object.fromEntries(
        Object.entries(exports).map(
          ([key, value]) =>
            [
              key,
              {
                types: (value as string).replace(".ts", ".d.ts"),
                default: (value as string).replace(".ts", ".js"),
              },
            ] as const,
        ),
      ),
      types: exports["."].replace(".ts", ".d.ts"),
      homepage,
      repository,
      keywords,
      engines: {
        bun: getToolEndUserVersion("bun"),
        node: getToolEndUserVersion("node"),
      },
      bin: {
        pacwich: bin["pacwich"].replace("Dev", ""),
      },
      ...(IS_TEST_BUILD ? { scripts } : {}),
    },
  };
};

export const runBuild = async () => {
  await $`bun run ajv`;
  await $`bun run create-public-agent-docs`;

  const { outputPackageJson, inputPackageJson, dependencies } =
    processPackageJson();

  logger.debug(`inputPackageJson: ${JSON.stringify(inputPackageJson)}`);
  logger.debug(`outputPackageJson: ${JSON.stringify(outputPackageJson)}`);
  logger.debug(`dependencies: ${JSON.stringify(dependencies)}`);

  logger.info("Creating rslib build...");

  const project = createFileSystemProject({
    rootDirectory: process.env.PACWICH_PROJECT_PATH as string,
  });

  const bundledDependencies = Object.entries(dependencies).reduce(
    (acc, [key, value]) => {
      acc.push(key);
      if (value === "workspace:*") {
        const workspace = project.findWorkspaceByName(key);
        if (workspace) {
          // push all subpaths of the workspace
          for (const subpath of readdirSync(
            path.resolve(project.rootDirectory, workspace.path),
            {
              withFileTypes: true,
            },
          )) {
            if (subpath.isDirectory()) {
              // Module specifiers always use forward slashes. `path.join`
              // would produce backslashes on Windows, so the resulting
              // key wouldn't match the import specifier in rslib's
              // externals map and the dep would leak to runtime.
              acc.push(`${workspace.name}/${subpath.name}`);
            }
          }
        }
      }
      return acc;
    },
    [] as string[],
  );

  logger.debug(`bundledDependencies: ${JSON.stringify(bundledDependencies)}`);

  const rsLibConfig = mergeRslibConfig(rsLibConfigRaw, {
    output: {
      externals: Object.fromEntries(
        bundledDependencies.map((dependency) => [dependency, false]),
      ),
    },
  }) as RslibConfig;

  logger.debug(`rsLibConfig: ${JSON.stringify(rsLibConfig)}`);

  const rslib = await createRslib({
    config: rsLibConfig,
  });

  await rslib.build();

  // Strip stale `//# sourceMappingURL=...` comments left over from
  // bundled vendor sources (e.g. sucrase's @jridgewell/* deps). The
  // referenced .map files aren't emitted, so the comments only
  // produce noisy "Failed to load source map" warnings under vite/
  // vitest when running the dist build.
  const bundledDepsDir = path.resolve(DIST_PATH, "src/internal/bundledDeps");
  for (const entry of readdirSync(bundledDepsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    const filePath = path.join(bundledDepsDir, entry.name);
    const original = readFileSync(filePath, "utf8");
    const stripped = original.replace(
      /^\/\/# sourceMappingURL=.*$\r?\n?/gm,
      "",
    );
    if (stripped !== original) {
      writeFileSync(filePath, stripped);
    }
  }

  if (!IS_TEST_BUILD && process.env.NO_DTS !== "true") {
    logger.info("DTS: Bundling DTS...");

    const dtsEntries = Object.values(inputPackageJson.exports) as string[];

    const fileContents = await generateDtsBundle(
      dtsEntries.map((exp) => ({
        inlinedLibraries: bundledDependencies,
        filePath: path.resolve(__dirname, "..", exp as string),
        output: { exportReferencedTypes: true },
      })),
      {
        preferredConfigPath: path.resolve(__dirname, "../tsconfig.json"),
      },
    );

    for (let i = 0; i < fileContents.length; i++) {
      const fileContent = fileContents[i];
      const filePath = path.resolve(
        DIST_PATH,
        dtsEntries[i].replace(".ts", ".d.ts"),
      );
      logger.debug(`DTS: Writing ${filePath}`);
      writeFileSync(filePath, fileContent);
    }
  }

  logger.info("Writing package.json...");
  writeFileSync(
    path.resolve(DIST_PATH, "package.json"),
    JSON.stringify(outputPackageJson, null, 2),
  );

  logger.info("Writing .prettierignore...");
  writeFileSync(
    path.resolve(DIST_PATH, ".prettierignore"),
    ["**/tests/**/*.json", "bin/cli.js"].join("\n") + "\n",
  );

  // await $`cd ${path.resolve(__dirname, IS_TEST_BUILD ? "../dist.test" : "../dist")} && bunx prettier --write . > /dev/null`;

  logger.debug("Cleaning up...");
  rmSync(path.resolve(DIST_PATH, ".prettierignore"));
  rmSync(path.resolve(DIST_PATH, "node_modules"), {
    recursive: true,
    force: true,
  });
  rmSync(path.resolve(DIST_PATH, "src/internal/generated/ajv"), {
    recursive: true,
    force: true,
  });

  const ajvDir = path.resolve(DIST_PATH, "src/internal/generated/ajv");
  logger.debug(`Creating ${ajvDir}...`);
  mkdirSync(ajvDir, { recursive: true });

  for (const file of new Bun.Glob(
    path.resolve(__dirname, "../src/internal/generated/ajv/*"),
  ).scanSync()) {
    logger.debug(`Copying ${file} to ${ajvDir}...`);

    copyFileSync(
      file,
      path.resolve(
        DIST_PATH,
        "src/internal/generated/ajv/",
        path.basename(file),
      ),
    );

    renameSync(
      path.resolve(
        DIST_PATH,
        "src/internal/generated/ajv/",
        path.basename(file),
      ),

      path.resolve(
        DIST_PATH,
        "src/internal/generated/ajv/",
        path.basename(file),
      ),
    );
  }

  const { combinedContent: agentsMdContent } = await createAgentDocs({
    scriptName: "Build:AGENTS.md",
    fileNames: PUBLIC_AGENT_DOC_FILE_NAMES,
  });
  writeFileSync(
    path.resolve(DIST_PATH, "AGENTS.md"),
    renderPublicAgentsMd({
      combinedContent: agentsMdContent,
      version: PACWICH_VERSION,
    }),
  );

  cpSync(
    path.resolve(__dirname, "../agents"),
    path.resolve(DIST_PATH, "agents"),
    { recursive: true },
  );

  if (IS_TEST_BUILD) {
    logger.debug(`Copying tests to ${DIST_PATH}/tests...`);

    // Fixture node_modules are install artifacts (symlink-heavy) recreated by global setup
    cpSync(
      path.resolve(__dirname, "../tests"),
      path.resolve(DIST_PATH, "tests"),
      {
        recursive: true,
        filter: (source) => path.basename(source) !== "node_modules",
      },
    );
    cpSync(
      path.resolve(__dirname, "../scripts"),
      path.resolve(DIST_PATH, "scripts"),
      { recursive: true },
    );
    copyFileSync(
      path.resolve(__dirname, "../bunfig.toml"),
      path.resolve(DIST_PATH, "bunfig.toml"),
    );
    copyFileSync(
      path.resolve(__dirname, "../setupTests.ts"),
      path.resolve(DIST_PATH, "setupTests.ts"),
    );
    // vitest 5+ no longer searches parent dirs for a config
    copyFileSync(
      path.resolve(__dirname, "../vitest.config.ts"),
      path.resolve(DIST_PATH, "vitest.config.ts"),
    );

    // Mark the CLI entrypoint executable (no-op on Windows)
    chmodSync(path.resolve(DIST_PATH, "bin/cli.js"), 0o755);

    // Remove any pacwich self-link from a previous test build before
    // installing, so the installer never walks a stale directory cycle
    const pacwichPackageDir = path.resolve(DIST_PATH, "node_modules/pacwich");
    rmSync(pacwichPackageDir, { recursive: true, force: true });

    logger.info("Installing test build dependencies...");
    await $`cd ${DIST_PATH} && bun install`;

    // Link the build into its own node_modules so test code and spawned
    // subprocesses can resolve "pacwich" against the build
    mkdirSync(pacwichPackageDir, { recursive: true });
    copyFileSync(
      path.resolve(DIST_PATH, "package.json"),
      path.resolve(pacwichPackageDir, "package.json"),
    );
    for (const subpath of ["src", "bin", "agents"]) {
      symlinkSync(
        path.resolve(DIST_PATH, subpath),
        path.resolve(pacwichPackageDir, subpath),
        "junction",
      );
    }
  }
};

if (import.meta.main) {
  await runBuild();
}
