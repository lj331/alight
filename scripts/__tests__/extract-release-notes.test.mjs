import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  extractReleaseNotes,
  normalizeVersion,
} from "../extract-release-notes.mjs";

const SAMPLE_CHANGELOG = `# 更新日志

## v0.2.2（2026-12-28）— 新桥接与快捷管理升级

### 新增功能

- 新增 TailRemote 远程桌面可选桥接模块
- 新增小米互联轻量版可选桥接模块

### 问题修复

- 修复中文输入法恢复默认英文状态的问题

## v0.2.1（2026-12-26）— 引导体验升级

### 功能优化

- 重新设计首次使用引导

## v0.2.0（2026-12-25）— 更名 Alight 与核心功能升级

### 新增功能

- 正式更名为 Alight
`;

test("normalizeVersion strips leading v and validates semver", () => {
  assert.equal(normalizeVersion("0.2.2"), "0.2.2");
  assert.equal(normalizeVersion("v0.2.1"), "0.2.1");
  assert.equal(normalizeVersion(" V1.0.0-beta.1 "), "1.0.0-beta.1");
  assert.throws(() => normalizeVersion("invalid"), /无效的版本号格式/);
  assert.throws(() => normalizeVersion(""), /无效的版本号格式/);
});

test("extractReleaseNotes extracts top, middle, and trailing versions cleanly", () => {
  const v022 = extractReleaseNotes(SAMPLE_CHANGELOG, "0.2.2");
  assert.match(v022, /^## Alight v0\.2\.2 — 新桥接与快捷管理升级/m);
  assert.match(v022, /### 新增功能/);
  assert.match(v022, /新增 TailRemote 远程桌面可选桥接模块/);
  assert.match(v022, /### 问题修复/);
  assert.match(v022, /Get-FileHash \.\\Alight_0\.2\.2_x64-setup\.exe -Algorithm SHA256/);
  assert.doesNotMatch(v022, /重新设计首次使用引导/);

  const v021 = extractReleaseNotes(SAMPLE_CHANGELOG, "v0.2.1");
  assert.match(v021, /^## Alight v0\.2\.1 — 引导体验升级/m);
  assert.match(v021, /重新设计首次使用引导/);
  assert.match(v021, /Alight_0\.2\.1_x64-setup\.exe/);
  assert.doesNotMatch(v021, /正式更名为 Alight/);

  const v020 = extractReleaseNotes(SAMPLE_CHANGELOG, "0.2.0");
  assert.match(v020, /^## Alight v0\.2\.0 — 更名 Alight 与核心功能升级/m);
  assert.match(v020, /正式更名为 Alight/);
  assert.match(v020, /SHA256SUMS\.txt/);
});

test("extractReleaseNotes throws when version is missing or empty", () => {
  assert.throws(
    () => extractReleaseNotes(SAMPLE_CHANGELOG, "9.9.9"),
    /未找到版本 v9\.9\.9/
  );
  const emptySection = `## v0.9.0（2026-12-01）— 空版本\n\n## v0.8.0（2026-11-01）— 旧版本\n- ok\n`;
  assert.throws(
    () => extractReleaseNotes(emptySection, "0.9.0"),
    /内容为空/
  );
});

test("CLI writes output file and fails cleanly on missing version", () => {
  const scriptPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../extract-release-notes.mjs"
  );
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alight-notes-test-"));
  try {
    const changelogPath = path.join(tmpDir, "CHANGELOG.md");
    const outPath = path.join(tmpDir, "release-notes.md");
    fs.writeFileSync(changelogPath, SAMPLE_CHANGELOG, "utf8");

    execFileSync(process.execPath, [scriptPath, "v0.2.1", changelogPath, outPath]);
    const written = fs.readFileSync(outPath, "utf8");
    assert.match(written, /## Alight v0\.2\.1 — 引导体验升级/);

    assert.throws(() => {
      execFileSync(process.execPath, [scriptPath, "0.9.9", changelogPath], {
        stdio: "pipe",
      });
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
