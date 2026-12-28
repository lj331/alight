import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_CHANGELOG_URL =
  "https://github.com/lj331/alight/blob/main/CHANGELOG.md";

/**
 * Normalize version string to bare SemVer without leading "v".
 */
export function normalizeVersion(rawVersion) {
  const trimmed = String(rawVersion ?? "").trim();
  const normalized = trimmed.replace(/^v/i, "");
  if (!normalized || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(normalized)) {
    throw new Error(`无效的版本号格式: "${trimmed}"`);
  }
  return normalized;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Extract the release notes section for a given version from CHANGELOG.md
 * and append concise installation / SHA256 verification instructions.
 */
export function extractReleaseNotes(changelogMarkdown, rawVersion) {
  const version = normalizeVersion(rawVersion);
  const content = String(changelogMarkdown ?? "").replace(/\r\n/g, "\n");
  const lines = content.split("\n");

  const headingRe = new RegExp(`^##\\s+v?${escapeRegExp(version)}(?:\\b|\\s|\\(|—|-)`);
  let startIdx = -1;
  let headingLine = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trimEnd();
    if (headingRe.test(line)) {
      startIdx = i;
      headingLine = line;
      break;
    }
  }

  if (startIdx === -1) {
    throw new Error(`在更新日志中未找到版本 v${version} 的说明章节`);
  }

  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) {
      endIdx = i;
      break;
    }
  }

  // Extract optional title after em-dash/en-dash or spaced hyphen (avoid matching date hyphens like 2026-12-28)
  const titleMatch = headingLine.match(/(?:[—–]|\s-\s)\s*(.+)$/);
  const titleSuffix = titleMatch ? ` — ${titleMatch[1].trim()}` : "";

  const bodyLines = lines.slice(startIdx + 1, endIdx);
  // Trim leading and trailing blank lines
  while (bodyLines.length > 0 && bodyLines[0].trim() === "") {
    bodyLines.shift();
  }
  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].trim() === "") {
    bodyLines.pop();
  }

  if (bodyLines.length === 0) {
    throw new Error(`版本 v${version} 的更新日志章节内容为空`);
  }

  const installerName = `Alight_${version}_x64-setup.exe`;
  const parts = [
    `## Alight v${version}${titleSuffix}`,
    "",
    ...bodyLines,
    "",
    "### 安装与安全校验说明",
    "",
    "- 当前安装包尚未购置商业 Authenticode 证书，首次运行可能触发 Windows SmartScreen 拦截或部分安全软件提示，请核对下方 SHA256 校验和确认文件完整且来自本仓库官方构建：",
    "  ```powershell",
    `  Get-FileHash .\\${installerName} -Algorithm SHA256`,
    "  ```",
    "- 请对照本 Release 附件中的 `SHA256SUMS.txt` 进行核验。",
    `- 完整更新记录见 [CHANGELOG.md](${REPO_CHANGELOG_URL})。`,
    "",
  ];

  return parts.join("\n");
}

function main() {
  const [, , rawVersion, changelogArg, outputArg] = process.argv;
  if (!rawVersion) {
    process.stderr.write(
      "用法: node scripts/extract-release-notes.mjs <version> [changelogPath] [outputPath]\n"
    );
    process.exit(1);
  }

  const changelogPath = changelogArg
    ? path.resolve(changelogArg)
    : path.resolve("CHANGELOG.md");

  if (!fs.existsSync(changelogPath)) {
    process.stderr.write(`未找到更新日志文件: ${changelogPath}\n`);
    process.exit(1);
  }

  try {
    const markdown = fs.readFileSync(changelogPath, "utf8");
    const notes = extractReleaseNotes(markdown, rawVersion);

    if (outputArg) {
      const outputPath = path.resolve(outputArg);
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, notes, "utf8");
    } else {
      process.stdout.write(notes);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main();
}
