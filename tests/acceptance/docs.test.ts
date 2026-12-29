// UMA-314: a new person can use Primrow from the documentation only, so each link must operate.
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { join, normalize } from "node:path/posix";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const ROOT = new URL("../../", import.meta.url);
/** The start of an address on GitHub of a file in this repository. */
const ON_GITHUB = /^https:\/\/github\.com\/umxr\/primrow(?:\/(?:blob|tree)\/main\/|(?=#|$))/;
/** Other people write these files. */
const FOREIGN = ".claude/skills/pstack/";

const git = async (...args: string[]) =>
  (await promisify(execFile)("git", args, { cwd: ROOT })).stdout.split("\0").filter(Boolean);
const files = await git("ls-files", "-z", "--cached", "--others", "--exclude-standard");
const pages = new Map<string, string>();
for (const file of files.filter((name) => name.endsWith(".md") && !name.startsWith(FOREIGN))) {
  const text = await readFile(new URL(file, ROOT), "utf8").catch(() => undefined);
  // An example in a block of code is not a link or a title.
  if (text !== undefined) pages.set(file, text.replaceAll(/^( *)```.*?^\1```$/gms, ""));
}

/** The names that GitHub gives to the titles of a page. */
function anchors(page: string) {
  const names = new Map<string, number>();
  for (const [, title = ""] of page.matchAll(/^#+ (.+)$/gm)) {
    const name = title
      .replaceAll(/\]\([^)]*\)/g, "")
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}\s_-]/gu, "")
      .replaceAll(" ", "-");
    const count = names.get(name) ?? 0;
    names.set(name, count + 1);
    if (count > 0) names.set(`${name}-${count}`, 1);
  }
  return [...names.keys()];
}

const links = [...pages].flatMap(([page, text]) =>
  [
    ...text
      .replaceAll(/`[^`\n]*`/g, "")
      .matchAll(/\]\(([^)\s]+)[^)]*\)|<(?:img|a) [^>]*?(?:src|href)="([^"]+)"/g),
  ].map(([, link = "", inHtml]) => ({
    page,
    link: inHtml ?? link,
  })),
);

/** The file and the title that a link goes to, or nothing for a different site. */
function readTarget({ page, link }: { page: string; link: string }) {
  const isFull = ON_GITHUB.test(link);
  if (!isFull && /^[a-z]+:/.test(link)) return;
  const [path = "", anchor] = link.replace(ON_GITHUB, "").split("#");
  if (isFull) return { file: normalize(path || "README.md"), anchor };
  return { file: path ? normalize(join(page, "..", path)) : page, anchor };
}

it("has only links to files and titles that exist", () => {
  const targets = links.map((link) => ({ ...link, target: readTarget(link) }));
  expect(targets.filter(({ target }) => target?.anchor).length).toBeGreaterThan(10);
  const isThere = (name: string) =>
    files.some((file) => file === name || file.startsWith(`${name.replace(/\/$/, "")}/`));
  const broken = targets.filter(({ target }) => {
    if (!target) return false;
    if (!isThere(target.file)) return true;
    // A link to a file of code can have the number of a line.
    if (!target.file.endsWith(".md")) return false;
    return !!target.anchor && !anchors(pages.get(target.file) ?? "").includes(target.anchor);
  });
  expect(broken.map(({ page, link }) => `${page}: ${link}`)).toEqual([]);
});

it("lists each page of the documentation on its first page", () => {
  const listed = links
    .filter(({ page }) => page === "docs/README.md")
    .map((link) => readTarget(link)?.file);
  const inDocs = [...pages.keys()].filter((page) => page.startsWith("docs/"));
  expect(inDocs.length).toBeGreaterThan(5);
  expect(listed).toEqual(
    expect.arrayContaining(inDocs.filter((page) => page !== "docs/README.md")),
  );
});

it("leaves the folder of the documentation only with a full address", () => {
  // A documentation site has only this folder, so a relative link to a different one is broken there.
  const leaving = links.filter(
    (link) =>
      link.page.startsWith("docs/") &&
      !/^[a-z]+:/.test(link.link) &&
      !readTarget(link)?.file.startsWith("docs/"),
  );
  expect(leaving.map(({ page, link }) => `${page}: ${link}`)).toEqual([]);
});

it("describes each picture for a person who cannot see it, and keeps the pages small", async () => {
  const pictures = [...pages].flatMap(([page, text]) =>
    page.startsWith("docs/")
      ? [...text.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)].map(([, words = "", link = ""]) => ({
          words,
          file: normalize(join(page, "..", link)),
        }))
      : [],
  );
  expect(pictures.length).toBeGreaterThan(0);
  for (const { words, file } of pictures) {
    expect(words.length, file).toBeGreaterThan(20);
    expect((await stat(new URL(file, ROOT))).size, file).toBeLessThan(150_000);
  }
});

it("keeps the title that the public demo links to", () => {
  expect(anchors(pages.get("README.md") ?? "")).toContain("start-the-full-system");
});
