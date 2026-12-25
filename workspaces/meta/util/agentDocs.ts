import path from "path";
import { renderVersionStamp } from "@pacwich/common/docs";
import { TOOL_VERSIONS } from "@pacwich/common/toolVersions";
import { createScriptLogger } from ".";

const PACWICH_PROJECT_PATH = process.env.PACWICH_PROJECT_PATH as string;

if (!PACWICH_PROJECT_PATH) {
  throw new Error("PACWICH_PROJECT_PATH must be set");
}

export const AGENT_DOC_FILE_PATHS = {
  overview: "md/ai/context/overview.md",
  concepts: "md/ai/context/concepts.md",
  cliExamples: "md/ai/context/cliExamples.md",
  apiExamples: "md/ai/context/apiExamples.md",
  config: "md/ai/context/config.md",
  development: "md/ai/context/_development.md",
} as const;

export type AgentDocFileName = keyof typeof AGENT_DOC_FILE_PATHS;

export const PUBLIC_AGENT_DOC_FILE_NAMES: AgentDocFileName[] = [
  "overview",
  "concepts",
  "cliExamples",
  "apiExamples",
  "config",
];

export interface CreateAgentDocsOptions {
  /** Docs to combine, in order */
  fileNames: AgentDocFileName[];
  scriptName: string;
}

const OVERVIEW_END_MARKER = "<!--End pacwich overview-->";

const renderRequiredVersions = (): string => {
  const lines = Object.entries(TOOL_VERSIONS).map(
    ([toolName, { endUserRequirement }]) =>
      `- **${toolName}:** ${endUserRequirement}`,
  );
  return ["## Version requirements", "", ...lines].join("\n");
};

const injectOverviewExtras = (overviewText: string): string => {
  const versionsBlock = renderRequiredVersions();
  if (overviewText.includes(OVERVIEW_END_MARKER)) {
    return overviewText.replace(
      OVERVIEW_END_MARKER,
      `${versionsBlock}\n\n${OVERVIEW_END_MARKER}`,
    );
  }
  return `${overviewText.replace(/\s+$/, "")}\n\n${versionsBlock}\n`;
};

export const createAgentDocs = async (options: CreateAgentDocsOptions) => {
  const logger = createScriptLogger({
    name: options.scriptName,
  });

  logger.info("Creating Agent docs...");

  const contextFiles = options.fileNames.map((name) => ({
    name,
    path: AGENT_DOC_FILE_PATHS[name],
  }));

  const contents: Partial<Record<AgentDocFileName, string>> = {};

  let combinedContent = "";
  for (const contextFile of contextFiles) {
    const contextFilePath = path.resolve(
      PACWICH_PROJECT_PATH,
      contextFile.path,
    );
    logger.info(`Reading ${contextFile.path}`);
    let text = await Bun.file(contextFilePath).text();
    if (contextFile.name === "overview") {
      text = injectOverviewExtras(text);
    }
    combinedContent += (combinedContent ? "\n" : "") + text;
    contents[contextFile.name] = text;
  }

  logger.info("All files read");

  return { logger, combinedContent, contents };
};

export type RenderPublicAgentsMdOptions = {
  combinedContent: string;
  version: string;
};

/** Content of the combined public AGENTS.md shipped in the package dist */
export const renderPublicAgentsMd = ({
  combinedContent,
  version,
}: RenderPublicAgentsMdOptions): string =>
  `
<!-- pacwich (npm package) agent documentation begin -->
${combinedContent}
${renderVersionStamp(version)}
<!-- pacwich (npm package) agent documentation end -->
`.trim();
