import { existsSync, readFileSync } from "fs";
import process from "process";

const PLACEHOLDER = "YOUR_GITHUB_USERNAME";
const PLACEHOLDER_FILES = [
  "README.md",
  "README.zh-CN.md",
  "manifest.json",
  "package.json",
  "SECURITY.md",
  "CODE_OF_CONDUCT.md",
  "RELEASING.md",
];

const tag = process.argv[2];
if (!tag) {
  console.error("verify-release: usage: node scripts/verify-release.mjs <tag>");
  process.exit(1);
}

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const versions = JSON.parse(readFileSync("versions.json", "utf8"));

const errors = [];

if (!/^\d+\.\d+\.\d+$/.test(tag)) {
  errors.push(`tag "${tag}" must be a plain semantic version such as 1.2.3 (no "v" prefix)`);
}
if (tag !== manifest.version) {
  errors.push(`tag "${tag}" does not match manifest.json version "${manifest.version}"`);
}
if (tag !== pkg.version) {
  errors.push(`tag "${tag}" does not match package.json version "${pkg.version}"`);
}
if (versions[tag] !== manifest.minAppVersion) {
  errors.push(
    `versions.json must map "${tag}" to minAppVersion "${manifest.minAppVersion}" (found ${JSON.stringify(versions[tag])})`
  );
}
if (/obsidian/i.test(manifest.id)) {
  errors.push("manifest.json id must not contain \"obsidian\"");
}
if (/obsidian/i.test(manifest.name)) {
  errors.push("manifest.json name must not contain \"Obsidian\"");
}
if (typeof manifest.isDesktopOnly !== "boolean") {
  errors.push("manifest.json isDesktopOnly must be a boolean");
}
if (!existsSync("LICENSE")) {
  errors.push("LICENSE file is missing");
}
for (const file of PLACEHOLDER_FILES) {
  if (existsSync(file) && readFileSync(file, "utf8").includes(PLACEHOLDER)) {
    errors.push(`${file} still contains the ${PLACEHOLDER} placeholder`);
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(`verify-release: ${error}`);
  process.exit(1);
}

console.log(`verify-release: ${tag} is consistent with manifest.json and versions.json`);
