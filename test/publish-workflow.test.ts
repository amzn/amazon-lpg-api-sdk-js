/*
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License").
 * You may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
/**
 * The release guards of .github/workflows/publish.yml: only a push to main (or a manual run) starts it, only the
 * publish job gets an OIDC token (and it installs nothing), every later job waits for `check` and tagging for publish,
 * and `check` (run here with stand-ins for git and npm) makes a version that is already tagged or on npm a no-op.
 *
 * There is no YAML parser among the dependencies, so the file is read by indentation. The reader handles only block
 * mappings; the test refuses flow mappings, anchors and merge keys, so a rewrite it cannot read fails instead of
 * passing unchecked.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const workflow = readFileSync(join(root, ".github/workflows/publish.yml"), "utf8").split("\n");
// The check and tag scripts run under bash (as on the runner); without bash (Windows) those tests are skipped.
const noBash = spawnSync("bash", ["-c", "true"]).status !== 0;
const indentOf = (line: string) => line.length - line.trimStart().length;
const isContent = (line: string) => line.trim() !== "" && !line.trim().startsWith("#");

/** The lines under `key:` at `indent` within `lines` (its block, up to the next line at that indent or less). */
function block(lines: string[], key: string, indent: number): string[] {
  const start = lines.findIndex((line) => indentOf(line) === indent && line.trimStart().startsWith(`${key}:`));
  if (start === -1) throw new Error(`publish.yml has no "${key}:" at indent ${indent}`);
  const end = lines.findIndex((line, i) => i > start && isContent(line) && indentOf(line) <= indent);
  return lines.slice(start, end === -1 ? undefined : end);
}
/** The keys directly under the block's first line. */
function keys(lines: string[]): string[] {
  const inner = lines.slice(1).filter(isContent);
  const indent = Math.min(...inner.map(indentOf));
  return inner.filter((line) => indentOf(line) === indent).map((line) => line.trim().replace(/:.*$/, ""));
}
const jobs = block(workflow, "jobs", 0);
const job = (name: string) => block(jobs, name, 2);
const field = (lines: string[], key: string) => block(lines, key, 4)[0]!.replace(/^\s*[\w-]+:\s*/, "");

describe("publish.yml", () => {
  it("has no flow mapping, anchor or merge key the reader would misread", () => {
    expect(workflow.filter((line) => /^\s*[\w-]+:\s*[{&*]|<<:/.test(line))).toEqual([]);
  });

  it("starts only on a push to main or a manual run, never on a tag", () => {
    const on = block(workflow, "on", 0);
    expect(on[0]).toBe("on:");
    expect(keys(on)).toEqual(["push", "workflow_dispatch"]);
    expect(
      block(on, "push", 2)
        .filter(isContent)
        .map((line) => line.trim()),
    ).toEqual(["push:", "branches: [main]"]);
  });

  it("gives id-token only to the publish job, write access only to tag-and-release, and the default read only", () => {
    expect(keys(jobs)).toEqual(["check", "build", "publish", "tag-and-release"]);
    expect(block(workflow, "permissions", 0).filter(isContent)).toEqual(["permissions:", "  contents: read"]);
    const permissions = (name: string) =>
      block(job(name), "permissions", 4)
        .filter(isContent)
        .map((line) => line.trim().replace(/\s*#.*$/, ""));
    const hasPermissions = (name: string) => job(name).some((line) => /^ {4}permissions:/.test(line));
    expect(["check", "build"].filter(hasPermissions)).toEqual([]);
    expect(permissions("publish")).toEqual(["permissions:", "contents: read", "id-token: write"]);
    expect(permissions("tag-and-release")).toEqual(["permissions:", "contents: write"]);
    const tokenLines = workflow.filter((line) => isContent(line) && /id-token|write-all/.test(line));
    expect(tokenLines).toEqual(block(job("publish"), "permissions", 4).filter((line) => line.includes("id-token")));
    expect(tokenLines).toHaveLength(1);
    expect(field(job("publish"), "environment").replace(/\s*#.*$/, "")).toBe("release");
  });

  it("installs and runs nothing in the publish job, where the OIDC token is, but the packed tarball", () => {
    const uses = job("publish").filter((line) => /^\s*(- )?uses:/.test(line));
    expect(uses.map((line) => line.replace(/^\s*(- )?uses: ([\w/-]+)@.*$/, "$2"))).toEqual([
      "actions/download-artifact",
      "actions/setup-node",
    ]);
    // An allowlist of the package-manager commands it runs.
    const commands = job("publish")
      .filter(isContent)
      .flatMap((line) => [
        ...line.replace(/\s#\s.*$/, "").matchAll(/\b(npm|npx|yarn|pnpm|corepack|bun)\s+(-{0,2}[a-z][\w-]*)/g),
      ])
      .map((match) => `${match[1]} ${match[2]}`);
    expect(new Set(commands)).toEqual(new Set(["npm --version", "npm publish"]));
    // A manual run is a dry run by default: its input reaches npm publish.
    expect(job("publish").map((line) => line.trim())).toEqual(
      expect.arrayContaining([
        "DRY_RUN: ${{ inputs.dryRun }}",
        'if [ "$DRY_RUN" = "true" ]; then EXTRA+=(--dry-run); fi',
        'npm publish "./amazon-amazon-lpg-api-sdk-js-$VERSION.tgz" --provenance --access public "${EXTRA[@]}"',
        'echo "$BUILT_SHA256  ./amazon-amazon-lpg-api-sdk-js-$VERSION.tgz" | sha256sum -c -',
      ]),
    );
  });

  it("runs one release at a time and never cancels one, so no run stops between npm publish and the tag", () => {
    expect(block(workflow, "concurrency", 0).filter(isContent)).toEqual([
      "concurrency:",
      "  group: publish-npm",
      "  cancel-in-progress: false",
    ]);
  });

  it("runs build, publish and tag-and-release only for a release, and tags only after publish", () => {
    // Exact: a status function (always(), !cancelled()) would drop the implied success() and tag after a failure.
    const gated = "needs.check.outputs.release == 'true'";
    expect(block(job("check"), "outputs", 4).map((line) => line.trim())).toContain(
      "release: ${{ steps.v.outputs.release }}",
    );
    expect([field(job("build"), "if"), field(job("build"), "needs")]).toEqual([gated, "check"]);
    expect([field(job("publish"), "if"), field(job("publish"), "needs")]).toEqual([gated, "[check, build]"]);
    expect([field(job("tag-and-release"), "if"), field(job("tag-and-release"), "needs")]).toEqual([
      `${gated} && !inputs.dryRun`,
      "[check, build, publish]",
    ]);
    const tagging = (lines: string[]) =>
      lines.filter((line) => isContent(line) && /\bgit (tag|push)\b|\bgh release\b/.test(line));
    expect(tagging(workflow)).toEqual(tagging(job("tag-and-release")));
  });

  describe.skipIf(noBash)("check", () => {
    const steps = block(job("check"), "steps", 4);
    const step = steps.slice(steps.findIndex((line) => line.trim() === "- id: v"));
    const run = block(step, "run", 8).slice(1);
    const script = run.map((line) => line.slice(indentOf(run[0]!))).join("\n");
    const scratch = mkdtempSync(join(tmpdir(), "lpg-publish-check-"));
    afterAll(() => rmSync(scratch, { recursive: true, force: true }));
    const bin = join(scratch, "bin");
    mkdirSync(bin);
    // Stand-ins that answer only the exact command the check must run (anything else exits 99): git's tag lookup exits
    // FAKE_TAG_RC (0 = tagged, 2 = no such tag); npm's version lookup prints FAKE_NPM and exits FAKE_NPM_RC.
    const tagLookup = "ls-remote --exit-code --tags origin refs/tags/v1.2.3";
    const npmLookup = "view @amazon/amazon-lpg-api-sdk-js@1.2.3 version --registry https://registry.npmjs.org";
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncase "$*" in\n"rev-parse HEAD") echo c0ffee ;;\n"${tagLookup}") exit "$FAKE_TAG_RC" ;;\n*) exit 99 ;;\nesac\n`,
    );
    writeFileSync(
      join(bin, "npm"),
      `#!/bin/sh\n[ "$*" = "${npmLookup}" ] || exit 99\nprintf "%s" "$FAKE_NPM"\nprintf "%s" "$FAKE_NPM_ERR" >&2\nexit "\${FAKE_NPM_RC:-0}"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    chmodSync(join(bin, "npm"), 0o755);
    writeFileSync(join(scratch, "package.json"), '{ "version": "1.2.3" }\n');
    mkdirSync(join(scratch, "scripts"));
    copyFileSync(join(root, "scripts/changes-entry.sh"), join(scratch, "scripts/changes-entry.sh"));

    const check = (tagRc: number, onNpm: string, ref: string, heading: string, npmRc = 0, npmErr = "") => {
      writeFileSync(join(scratch, "CHANGES.md"), `${heading}\n* A change.\n`);
      writeFileSync(join(scratch, "out"), "");
      const env = { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, GITHUB_OUTPUT: join(scratch, "out") };
      const result = spawnSync("bash", ["-c", script], {
        cwd: scratch,
        env: {
          ...env,
          REF: ref,
          FAKE_TAG_RC: String(tagRc),
          FAKE_NPM: onNpm,
          FAKE_NPM_RC: String(npmRc),
          FAKE_NPM_ERR: npmErr,
        },
      });
      const output = readFileSync(join(scratch, "out"), "utf8").trim().split("\n");
      return { status: result.status, output, warned: result.stdout.toString().includes("::warning::") };
    };
    const dated = "### Version 1.2.3 - 2026-12-16";

    it("reads the ref of the run itself", () => {
      expect(block(step, "env", 8).map((line) => line.trim())).toEqual(["env:", "REF: ${{ github.ref }}"]);
    });

    it("is a no-op when the version is already tagged, or already on npm, and warns when it is only one of them", () => {
      const noOp = { status: 0, output: ["release=false"] };
      expect(check(0, "1.2.3", "refs/heads/main", dated)).toEqual({ ...noOp, warned: false });
      expect(check(0, "", "refs/heads/main", dated)).toEqual({ ...noOp, warned: true });
      expect(check(2, "1.2.3", "refs/heads/main", dated)).toEqual({ ...noOp, warned: true });
    });

    it("releases a new version from main with a dated CHANGES.md heading", () => {
      const output = ["release=true", "version=1.2.3", "sha=c0ffee"];
      expect(check(2, "", "refs/heads/main", dated)).toEqual({ status: 0, output, warned: false });
    });

    it("reads an E404 from npm as not published, and fails on any other npm error", () => {
      const output = ["release=true", "version=1.2.3", "sha=c0ffee"];
      const ok = { status: 0, output, warned: false };
      const failed = { status: 1, output: [""] };
      expect(check(2, "", "refs/heads/main", dated, 1, "npm error code E404")).toEqual(ok);
      expect(check(2, "", "refs/heads/main", dated, 1, "npm error code ETIMEDOUT")).toMatchObject(failed);
      expect(check(0, "", "refs/heads/main", dated, 1, "npm error code E500")).toMatchObject(failed);
      // A notice on stderr with nothing on stdout is not "published".
      expect(check(2, "", "refs/heads/main", dated, 0, "npm notice New major version")).toEqual(ok);
    });

    it("fails a new version from another ref, without a dated heading, or when the tags cannot be listed", () => {
      for (const [tagRc, ref, heading] of [
        [2, "refs/heads/feature", dated],
        [2, "refs/tags/v1.2.3", dated],
        [2, "refs/heads/main", "### Version 1.2.3 - Unreleased"],
        [2, "refs/heads/main", "### Version 1.2.30 - 2026-12-16"],
        // The release notes are the first entry for the version: a dated one further down does not count.
        [2, "refs/heads/main", "### Version 1.2.3 - Unreleased\n* Draft.\n" + dated],
        [128, "refs/heads/main", dated],
      ] as const) {
        expect(check(tagRc, "", ref, heading), `${tagRc} ${ref} ${heading}`).toMatchObject({ status: 1, output: [""] });
      }
    });
  });

  describe.skipIf(noBash)("tag-and-release", () => {
    const steps = block(job("tag-and-release"), "steps", 4);
    const step = steps.slice(steps.findIndex((line) => line.trim().startsWith("- name: Tag the published commit")));
    const run = block(step, "run", 8).slice(1);
    const script = run.map((line) => line.slice(indentOf(run[0]!))).join("\n");
    const scratch = mkdtempSync(join(tmpdir(), "lpg-publish-tag-"));
    afterAll(() => rmSync(scratch, { recursive: true, force: true }));
    const bin = join(scratch, "bin");
    mkdirSync(bin);
    mkdirSync(join(scratch, "scripts"));
    copyFileSync(join(root, "scripts/changes-entry.sh"), join(scratch, "scripts/changes-entry.sh"));
    writeFileSync(join(scratch, "CHANGES.md"), "### Version 1.2.3 - 2026-12-16\n* A change.\n");
    // Stand-ins that log each call to $LOG: git's tag lookup prints $FAKE_TAGS; gh's release view prints $FAKE_DRAFT
    // ("none" = no Release); sha256sum passes only when $FAKE_SHA_OK is 1.
    writeFileSync(
      join(bin, "git"),
      '#!/bin/sh\necho "git $*" >> "$LOG"\ncase "$1" in\nls-remote) printf "%b" "$FAKE_TAGS" ;;\nconfig|tag|push) ;;\n*) exit 99 ;;\nesac\n',
    );
    writeFileSync(
      join(bin, "gh"),
      '#!/bin/sh\necho "gh $1 $2" >> "$LOG"\ncase "$1 $2" in\n"release view") [ "$FAKE_DRAFT" = none ] && exit 1; echo "$FAKE_DRAFT" ;;\n"release create") ;;\n*) exit 99 ;;\nesac\n',
    );
    writeFileSync(join(bin, "sha256sum"), '#!/bin/sh\ncat > /dev/null\n[ "$FAKE_SHA_OK" = 1 ]\n');
    for (const tool of ["git", "gh", "sha256sum"]) chmodSync(join(bin, tool), 0o755);

    const tag = (tags: string, draft: string, shaOk = true) => {
      const log = join(scratch, "log");
      writeFileSync(log, "");
      const env = {
        PATH: `${bin}:/usr/bin:/bin`,
        LOG: log,
        VERSION: "1.2.3",
        SHA: "c0ffee",
        BUILT_SHA256: "abc",
        GH_TOKEN: "t",
        GITHUB_REPOSITORY: "amzn/amazon-lpg-api-sdk-js",
        FAKE_TAGS: tags,
        FAKE_DRAFT: draft,
        FAKE_SHA_OK: shaOk ? "1" : "0",
      };
      const result = spawnSync("bash", ["-c", script], { cwd: scratch, env });
      const calls = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
      return {
        status: result.status,
        tagged:
          calls.some((c) => c.startsWith("git tag -a v1.2.3 ") && c.endsWith(" c0ffee")) &&
          calls.includes("git push origin refs/tags/v1.2.3"),
        released: calls.includes("gh release create"),
      };
    };

    it("tags the published commit and creates the Release when there is no tag yet", () => {
      expect(tag("", "none")).toEqual({ status: 0, tagged: true, released: true });
    });

    it("reuses a tag that names the published commit, lightweight or annotated", () => {
      expect(tag("c0ffee\trefs/tags/v1.2.3\n", "none")).toEqual({ status: 0, tagged: false, released: true });
      const annotated = "beef\trefs/tags/v1.2.3\nc0ffee\trefs/tags/v1.2.3^{}\n";
      expect(tag(annotated, "none")).toEqual({ status: 0, tagged: false, released: true });
    });

    it("fails on a tag that names another commit, and makes no Release", () => {
      expect(tag("d00d\trefs/tags/v1.2.3\n", "none")).toEqual({ status: 1, tagged: false, released: false });
    });

    it("keeps a published Release, fails on a draft one, and fails when the tarball is not the one npm got", () => {
      expect(tag("c0ffee\trefs/tags/v1.2.3\n", "false")).toEqual({ status: 0, tagged: false, released: false });
      expect(tag("c0ffee\trefs/tags/v1.2.3\n", "true")).toEqual({ status: 1, tagged: false, released: false });
      expect(tag("c0ffee\trefs/tags/v1.2.3\n", "none", false)).toEqual({ status: 1, tagged: false, released: false });
      // Checked before the tag: a mismatch pushes no tag either.
      expect(tag("", "none", false)).toEqual({ status: 1, tagged: false, released: false });
    });
  });
});
