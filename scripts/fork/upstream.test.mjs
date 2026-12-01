import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { fetchLatestReleaseTag } from "./source.mjs";

const cli = fileURLToPath(new URL("./upstream.mjs", import.meta.url));
const store = "scripts/fork/upstream";
const patches = ["01-app.patch", "02-runtime.patch", "03-tooling.patch"];
const bootstrap = [
  "packages/app/app.config.js",
  "packages/app/eas.json",
  "packages/app/native-release-version.js",
];
const directOverrides = [...bootstrap, "paseo.json"];

function actualTrees() {
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const marker = path.join(repo, ".dev", "fork-build-state.json");
  if (existsSync(marker)) {
    const { tree, sourceRoot } = JSON.parse(readFileSync(marker, "utf8"));
    return { tree, sourceRoot };
  }
  return JSON.parse(execFileSync(process.execPath, [cli, "tree"], { cwd: repo, encoding: "utf8" }));
}

function fixture(t, scripts = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "pristine-upstream-"));
  const repo = path.join(root, "repo");
  mkdirSync(repo);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const put = (name, data, dir = repo) => {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  };
  const get = (name, dir = repo) => readFileSync(path.join(dir, name), "utf8");
  const runEnv = (env, ...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: repo,
      encoding: "utf8",
      env: { ...process.env, GITHUB_ACTIONS: "", EAS_BUILD: "", ...env },
    });
  const run = (...args) => runEnv({}, ...args);
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, `${args.join(" ")}: ${result.stdout}\n${result.stderr}`);
    return result;
  };
  const fail = (...args) => {
    const result = run(...args);
    assert.notEqual(result.status, 0, `${args.join(" ")} unexpectedly succeeded`);
    return `${result.stdout}\n${result.stderr}`;
  };
  git("init", "-q");
  git("config", "user.name", "Test User");
  git("config", "user.email", "test@example.invalid");
  git("commit", "--allow-empty", "-qm", "earlier upstream");
  git("tag", "upstream-older");
  put(".gitignore", ".dev/\nnode_modules/\n");
  put("packages/app/view.txt", "base app\n");
  for (const name of directOverrides)
    put(name, "base\nunchanged 1\nunchanged 2\nunchanged 3\nunchanged 4\nend\n");
  put("packages/server/runtime.txt", "base runtime\n");
  put("tools/config.txt", "base tooling\n");
  put("tools/delete.txt", "delete me\n");
  put("tools/execute.sh", "#!/bin/sh\necho base\n");
  put("tools/tracked-executable.sh", "#!/bin/sh\necho tracked\n");
  chmodSync(path.join(repo, "tools/tracked-executable.sh"), 0o755);
  put("assets/image.bin", Buffer.from([0, 1, 2, 255]));
  put("AGENTS.md", "official instructions\n");
  put("README.md", "official readme\n");
  put("LICENSE", "official license\n");
  put("packages/app/package.json", JSON.stringify({ name: "app", version: "1.0.0" }) + "\n");
  put(".github/workflows/build.yml", "name: official\njobs: build\n");
  put(".github/workflows/remove.yml", "name: remove\n");
  put(".github/workflows/README.md", "official CI documentation\n");
  put(".github/actions/setup/action.yml", "name: official setup\n");
  put("packages/app/.eas/workflows/build.yml", "name: official mobile\n");
  put(".github/ci-paths.yml", "paths: official\n");
  put(
    "package.json",
    JSON.stringify({
      name: "fixture",
      version: "1.0.0",
      scripts: { postinstall: "node install.cjs", ...scripts },
    }) + "\n",
  );
  put(
    "package-lock.json",
    JSON.stringify({
      name: "fixture",
      version: "1.0.0",
      lockfileVersion: 3,
      requires: true,
      packages: { "": { name: "fixture", version: "1.0.0", hasInstallScript: true } },
    }) + "\n",
  );
  put(
    "install.cjs",
    "const fs=require('fs');fs.mkdirSync('.dev',{recursive:true});fs.appendFileSync('.dev/install-count','install\\n');\n",
  );
  git("add", ".");
  git("update-index", "--chmod=+x", "tools/tracked-executable.sh");
  git("commit", "-qm", "official base");
  git("tag", "upstream-base");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-q", "--detach", base);
  put("packages/app/view.txt", "fork app\n");
  put("packages/server/runtime.txt", "fork runtime\n");
  put("tools/config.txt", "fork tooling\n");
  put("assets/image.bin", Buffer.from([0, 9, 8, 255]));
  rmSync(path.join(repo, "tools/delete.txt"));
  chmodSync(path.join(repo, "tools/execute.sh"), 0o755);
  put("fork-only/local.txt", "fork addition\n");
  git("add", "-A");
  const contents = [
    gitPatch(repo, "packages/app"),
    gitPatch(repo, "packages/server"),
    gitPatch(repo, "tools", "assets", "fork-only"),
  ];
  git("restore", "--source=HEAD", "--staged", "--worktree", "--", ".");
  git("checkout", "-qb", "fork", base);
  git(
    "rm",
    "-rfq",
    "--",
    "packages/app/view.txt",
    "packages/server",
    "tools",
    "assets",
    "install.cjs",
  );
  put(`${store}/series.json`, JSON.stringify({ ref: "upstream-base", commit: base }) + "\n");
  patches.forEach((name, index) => put(`${store}/${name}`, contents[index]));
  git("add", "-A");
  git("commit", "-qm", "fork metadata and patches");
  return {
    root,
    repo,
    base,
    git,
    put,
    get,
    run,
    runEnv,
    ok,
    fail,
    workspace: path.join(root, "build"),
  };
}

function gitPatch(repo, ...paths) {
  return execFileSync("git", ["diff", "--cached", "--binary", "--full-index", "--", ...paths], {
    cwd: repo,
    encoding: "utf8",
  });
}

function appendFixturePatch(f, patchFile, ...names) {
  f.git("add", "--", ...names);
  const patch = gitPatch(f.repo, ...names);
  f.git("restore", "--source=HEAD", "--staged", "--worktree", "--", ...names);
  const file = `${store}/${patchFile}`;
  f.put(file, f.get(file) + patch);
}

function nextBase(f, edit = () => {}) {
  f.git("checkout", "-qb", "official-next", "upstream-base");
  edit();
  f.git("add", "-A");
  f.git("commit", "-qm", "official next");
  f.git("tag", "-a", "upstream-next", "-m", "annotated upstream release");
  const commit = f.git("rev-parse", "HEAD");
  f.git("checkout", "-q", "fork");
  return commit;
}

function snapshot(f) {
  return {
    status: f.git("status", "--porcelain=v1", "--untracked-files=all"),
    index: f.git("ls-files", "--stage", "-z"),
    head: f.git("rev-parse", "HEAD"),
  };
}

function assertUpdated(f, before) {
  const after = snapshot(f);
  assert.equal(after.head, before.head);
  assert.deepEqual(after.index, before.index);
  assert.notEqual(after.status, before.status);
}

test("latest release lookup uses the release tag rather than its target branch", async () => {
  let requested;
  const tag = await fetchLatestReleaseTag(async (url) => {
    requested = String(url);
    return Response.json({
      tag_name: "v2.3.4",
      target_commitish: "main",
      draft: false,
      prerelease: false,
    });
  });
  assert.match(requested, /\/releases\/latest$/);
  assert.equal(tag, "v2.3.4");
});

test("latest release lookup rejects unsuccessful and invalid releases", async () => {
  for (const response of [
    () => new Response("unavailable", { status: 503 }),
    () => Response.json({ tag_name: "v1", draft: true, prerelease: false }),
    () => Response.json({ tag_name: "v1", draft: false, prerelease: true }),
    () => Response.json({ target_commitish: "main", draft: false, prerelease: false }),
    () => Response.json({ tag_name: "", draft: false, prerelease: false }),
  ]) {
    await assert.rejects(fetchLatestReleaseTag(async () => response()));
  }
});

test("updating to an annotated release is a no-op when repeated", (t) => {
  const f = fixture(t);
  const commit = nextBase(f, () => f.put("tools/new.txt", "new upstream\n"));
  const before = snapshot(f);
  f.ok("update", "--upstream", "upstream-next");
  assertUpdated(f, before);
  assert.deepEqual(JSON.parse(f.get(`${store}/series.json`)), { ref: "upstream-next", commit });
  f.git("add", "-A");
  f.git("commit", "-qm", "advance pin");
  const updated = snapshot(f);
  const series = f.get(`${store}/series.json`);
  const patchContents = patches.map((name) => f.get(`${store}/${name}`));
  f.ok("update", "--upstream", "upstream-next");
  assert.deepEqual(snapshot(f), updated);
  assert.equal(f.get(`${store}/series.json`), series);
  assert.deepEqual(
    patches.map((name) => f.get(`${store}/${name}`)),
    patchContents,
  );
});

test("update preserves fork history and advances the lean branch without a merge parent", (t) => {
  const f = fixture(t);
  const forkHead = f.git("rev-parse", "HEAD");
  assert.equal(f.git("rev-list", "--parents", "-n", "1", forkHead), `${forkHead} ${f.base}`);
  assert.equal(existsSync(path.join(f.repo, "packages/app/view.txt")), false);
  const target = nextBase(f, () => {
    const pkg = JSON.parse(f.get("package.json"));
    pkg.version = "2.0.0";
    f.put("package.json", JSON.stringify(pkg) + "\n");
    f.put("packages/app/package.json", JSON.stringify({ name: "app", version: "2.0.0" }) + "\n");
    f.put("README.md", "next official readme\n");
    f.put("NEW.md", "new upstream documentation\n");
    rmSync(path.join(f.repo, ".github/workflows/README.md"));
  });
  const before = snapshot(f);
  f.ok("update", "--upstream", "upstream-next");
  assertUpdated(f, before);
  assert.notEqual(
    spawnSync("git", ["rev-parse", "--verify", "MERGE_HEAD"], { cwd: f.repo }).status,
    0,
  );
  assert.equal(JSON.parse(f.get(`${store}/series.json`)).commit, target);
  assert.equal(JSON.parse(f.get("package.json")).version, "2.0.0");
  assert.equal(JSON.parse(f.get("packages/app/package.json")).version, "2.0.0");
  assert.equal(f.get("README.md"), "official readme\n");
  assert.equal(f.get(".github/workflows/README.md"), "official CI documentation\n");
  assert.equal(existsSync(path.join(f.repo, "NEW.md")), false);
  const { tree } = JSON.parse(f.ok("tree").stdout);
  assert.equal(f.git("show", `${tree}:README.md`), "next official readme");
  assert.equal(f.git("show", `${tree}:NEW.md`), "new upstream documentation");
  assert.equal(f.git("ls-tree", tree, ".github/workflows/README.md"), "");
  assert.equal(existsSync(path.join(f.repo, "packages/app/view.txt")), false);
  f.git("add", "-A");
  f.git("commit", "-qm", "advance pin");
  const parents = f.git("rev-list", "--parents", "-n", "1", "HEAD").split(" ");
  assert.equal(parents.length, 2);
  assert.equal(parents[1], forkHead);
  assert.equal(f.git("merge-base", "--is-ancestor", f.base, "HEAD"), "");
  assert.notEqual(
    spawnSync("git", ["merge-base", "--is-ancestor", target, "HEAD"], { cwd: f.repo }).status,
    0,
  );
});

test("direct CI exceptions do not exempt business files or CI Markdown", (t) => {
  const f = fixture(t);
  for (const name of [
    ".github/workflows/build.yml",
    ".github/actions/setup/action.yml",
    "packages/app/.eas/workflows/build.yml",
    ".github/ci-paths.yml",
  ]) {
    f.put(name, "fork CI\n");
  }
  f.ok("check");
  f.put("packages/app/view.txt", "unexpected business edit\n");
  assert.match(f.fail("check"), /packages\/app\/view\.txt/);
  rmSync(path.join(f.repo, "packages/app/view.txt"));
  f.put(".github/workflows/README.md", "changed documentation\n");
  assert.match(f.fail("check"), /README\.md/);
});

test("tree, materialize and ci-apply retain modified, added and deleted canonical CI", (t) => {
  const f = fixture(t);
  const workflow = JSON.stringify({
    jobs: {
      build: {
        steps: [
          {
            run: "node -e \"if(require('fs').readFileSync('packages/app/view.txt','utf8')!=='fork app\\n')process.exit(1)\"",
          },
        ],
      },
    },
  });
  f.put(".github/workflows/build.yml", workflow);
  f.put(".github/workflows/added.yml", "name: added\n");
  rmSync(path.join(f.repo, ".github/workflows/remove.yml"));
  f.git("add", "-A");
  f.git("commit", "-qm", "customize CI");
  const tree = JSON.parse(f.ok("tree").stdout).tree;
  assert.equal(f.git("show", `${tree}:.github/workflows/build.yml`), workflow);
  assert.equal(f.git("show", `${tree}:.github/workflows/added.yml`), "name: added");
  assert.notEqual(
    spawnSync("git", ["cat-file", "-e", `${tree}:.github/workflows/remove.yml`], { cwd: f.repo })
      .status,
    0,
  );
  f.ok("materialize", "--directory", f.workspace);
  assert.equal(f.get(".github/workflows/build.yml", f.workspace), workflow);
  assert.equal(f.get(".github/workflows/added.yml", f.workspace), "name: added\n");
  assert.equal(existsSync(path.join(f.workspace, ".github/workflows/remove.yml")), false);
  const result = f.runEnv({ GITHUB_ACTIONS: "true" }, "ci-apply");
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(f.get(".github/workflows/build.yml"), workflow);
  assert.equal(f.get(".github/workflows/added.yml"), "name: added\n");
  assert.equal(existsSync(path.join(f.repo, ".github/workflows/remove.yml")), false);
  const command = JSON.parse(f.get(".github/workflows/build.yml")).jobs.build.steps[0].run;
  const action = spawnSync(command, { cwd: f.repo, shell: true, encoding: "utf8" });
  assert.equal(action.status, 0, `${action.stdout}\n${action.stderr}`);
  const again = f.runEnv({ GITHUB_ACTIONS: "true" }, "ci-apply");
  assert.equal(again.status, 0, `${again.stdout}\n${again.stderr}`);
});

test("product patches cannot alter direct, Markdown or patch store paths", (t) => {
  for (const name of [
    ".github/workflows/build.yml",
    ".github/workflows/README.md",
    "AGENTS.md",
    "LICENSE",
    ...directOverrides,
    "scripts/fork/upstream.mjs",
    "scripts/fork/upstream.mjs/generated.txt",
    `${store}/unexpected.txt`,
    "docs/new.MD",
  ]) {
    const f = fixture(t);
    nextBase(f, () => f.put("tools/new.txt", "new upstream\n"));
    f.put(name, "forbidden patch edit\n");
    appendFixturePatch(f, patches[2], name);
    const diagnostic = `disallowed paths:\n${name}`;
    assert.ok(f.fail("check").includes(diagnostic));
    assert.ok(f.fail("check", "--upstream", "upstream-next").includes(diagnostic));
    const before = snapshot(f);
    assert.ok(f.fail("update", "--upstream", "upstream-next").includes(diagnostic));
    assert.deepEqual(snapshot(f), before);
  }
});

test("refresh refuses generated edits to protected paths without modifying patches", (t) => {
  const f = fixture(t);
  f.ok("materialize", "--directory", f.workspace);
  const before = patches.map((name) => f.get(`${store}/${name}`));
  f.put("packages/app/view.txt", "generated business edit\n", f.workspace);
  for (const name of [
    ".github/workflows/build.yml",
    "AGENTS.md",
    "README.md",
    "scripts/fork/upstream.mjs",
    `${store}/${patches[0]}`,
  ]) {
    f.put(name, "protected generated edit\n", f.workspace);
    assert.ok(f.fail("refresh", "--directory", f.workspace).includes(name));
  }
  assert.deepEqual(
    patches.map((name) => f.get(`${store}/${name}`)),
    before,
  );
  assert.equal(f.get(".github/workflows/build.yml", f.workspace), "protected generated edit\n");
});

test("direct overrides materialize, rebase in update and reject generated edits", (t) => {
  const f = fixture(t);
  nextBase(f, () => {
    for (const name of directOverrides)
      f.put(
        name,
        "base\nunchanged 1\nunchanged 2\nunchanged 3\nunchanged 4\nend\nupstream addition\n",
      );
  });
  for (const name of directOverrides)
    f.put(name, "fork\nunchanged 1\nunchanged 2\nunchanged 3\nunchanged 4\nend\n");
  f.ok("check");
  f.ok("materialize", "--directory", f.workspace);
  for (const name of directOverrides) assert.equal(f.get(name, f.workspace), f.get(name));
  const before = patches.map((name) => f.get(`${store}/${name}`));
  for (const name of directOverrides) {
    f.put(name, "generated edit\n", f.workspace);
    assert.ok(f.fail("refresh", "--directory", f.workspace).includes(name));
    f.put(name, f.get(name), f.workspace);
  }
  assert.deepEqual(
    patches.map((name) => f.get(`${store}/${name}`)),
    before,
  );
  const updateBefore = snapshot(f);
  f.ok("update", "--upstream", "upstream-next");
  assertUpdated(f, updateBefore);
  for (const name of directOverrides)
    assert.equal(
      f.get(name),
      "fork\nunchanged 1\nunchanged 2\nunchanged 3\nunchanged 4\nend\nupstream addition\n",
    );
});

test("conflicting direct overrides stop update without changes", (t) => {
  for (const name of directOverrides) {
    const f = fixture(t);
    nextBase(f, () => f.put(name, "upstream conflict\n"));
    f.put(name, "fork conflict\n");
    const before = snapshot(f);
    assert.ok(f.fail("update", "--upstream", "upstream-next").includes(name));
    assert.deepEqual(snapshot(f), before);
  }
});

test("fork setup seeds native caches and server config into runtime while keeping home canonical", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "paseo-seed-runtime-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { tree, sourceRoot } = actualTrees();
  const scripts = ["seed-dev-home.mjs", "seed-ios-native-cache.mjs", "seed-worktree-dev-state.mjs"];
  for (const script of scripts) {
    const content = execFileSync("git", ["show", `${tree}:scripts/${script}`], { cwd: sourceRoot });
    writeFileSync(path.join(root, script), content);
  }
  for (const migrated of [false, true]) {
    const source = path.join(root, migrated ? "source-runtime" : "source-legacy");
    const target = path.join(root, migrated ? "target-runtime" : "target-legacy");
    const runtime = path.join(target, ".dev/fork-build");
    const sourceCode = migrated ? path.join(source, ".dev/fork-build") : source;
    const put = (file, value) => {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, value);
    };
    put(path.join(source, ".dev/paseo-home/config.json"), '{"source":true}');
    put(path.join(sourceCode, "packages/server/.env"), "RUNTIME_TEST=1\n");
    put(path.join(sourceCode, "packages/app/ios/project.pbxproj"), "native project");
    put(path.join(sourceCode, ".dev/ios-build/old-cache/data"), "derived data");
    const env = {
      ...process.env,
      PASEO_SOURCE_CHECKOUT_PATH: source,
      PASEO_WORKTREE_PATH: target,
      PASEO_FORK_RUNTIME_ROOT: runtime,
      PASEO_BRANCH_NAME: "feature/seed",
      PASEO_SKIP_IOS_NATIVE_CACHE: "0",
      PASEO_DEV_RESET_HOME: "0",
      PASEO_DEV_SEED_HOME: "",
    };
    for (const script of scripts)
      execFileSync(process.execPath, [path.join(root, script)], { env });
    const seededConfig = JSON.parse(
      readFileSync(path.join(target, ".dev/paseo-home/config.json"), "utf8"),
    );
    // Upstream's seedPaseoHome disables agent resume in the copied snapshot.
    assert.deepEqual(seededConfig, { source: true, agents: { resumeOnStartup: false } });
    assert.equal(
      readFileSync(path.join(runtime, "packages/server/.env"), "utf8"),
      "RUNTIME_TEST=1\n",
    );
    assert.equal(
      readFileSync(path.join(runtime, "packages/app/ios/project.pbxproj"), "utf8"),
      "native project",
    );
    const [cache] = readdirSync(path.join(runtime, ".dev/ios-build"));
    assert.match(cache, /^Paseo-feature-seed-/);
    assert.equal(
      readFileSync(path.join(runtime, ".dev/ios-build", cache, "data"), "utf8"),
      "derived data",
    );
  }
});

test("the actual canonical paseo configuration materializes directly", (t) => {
  const f = fixture(t);
  const canonical = readFileSync(new URL("../../paseo.json", import.meta.url), "utf8");
  f.put("paseo.json", canonical);
  f.ok("check");
  f.ok("materialize", "--directory", f.workspace);
  assert.equal(f.get("paseo.json", f.workspace), canonical);
  assert.deepEqual(JSON.parse(f.get("paseo.json", f.workspace)), JSON.parse(canonical));
});

test("the configured typecheck runs from the effective fork worktree", (t) => {
  const f = fixture(t);
  const config = JSON.parse(readFileSync(new URL("../../paseo.json", import.meta.url), "utf8"));
  f.put("paseo.json", JSON.stringify(config));
  f.put("scripts/fork/upstream.mjs", readFileSync(cli));
  f.put("scripts/fork/source.mjs", readFileSync(new URL("./source.mjs", import.meta.url)));
  const bin = path.join(f.root, "bin");
  mkdirSync(bin);
  const npm = path.join(bin, "npm");
  writeFileSync(npm, '#!/bin/sh\nprintf "%s|%s\\n" "$PWD" "$*"\n');
  chmodSync(npm, 0o755);
  const result = spawnSync("sh", ["-c", config.scripts.typecheck.command], {
    cwd: f.repo,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  });
  assert.equal(result.status, 0, result.stderr);
  const workspace = path.join(f.repo, ".dev/fork-build");
  assert.ok(result.stdout.includes(`${workspace}|run typecheck`));
  const managedConfig = JSON.parse(f.get("paseo.json", workspace));
  const managed = spawnSync("sh", ["-c", managedConfig.scripts.typecheck.command], {
    cwd: workspace,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  });
  assert.equal(managed.status, 0, managed.stderr);
  assert.ok(managed.stdout.includes(`${workspace}|run typecheck`));
  assert.equal(existsSync(path.join(workspace, ".dev/fork-build")), false);
});

test("the configured app receives the managed runtime and canonical branch", (t) => {
  const f = fixture(t);
  const config = JSON.parse(readFileSync(new URL("../../paseo.json", import.meta.url), "utf8"));
  f.put("paseo.json", JSON.stringify(config));
  f.put("scripts/fork/upstream.mjs", readFileSync(cli));
  f.put("scripts/fork/source.mjs", readFileSync(new URL("./source.mjs", import.meta.url)));
  const { tree, sourceRoot } = actualTrees();
  for (const name of ["scripts/dev-app.sh", "scripts/dev-home.sh"]) {
    f.put(name, execFileSync("git", ["show", `${tree}:${name}`], { cwd: sourceRoot }));
  }
  chmodSync(path.join(f.repo, "scripts/dev-app.sh"), 0o755);
  appendFixturePatch(f, patches[2], "scripts/dev-app.sh", "scripts/dev-home.sh");
  const bin = path.join(f.root, "bin");
  mkdirSync(bin);
  const npm = path.join(bin, "npm");
  writeFileSync(npm, "#!/bin/sh\nexit 0\n");
  chmodSync(npm, 0o755);
  const crossEnv = path.join(bin, "cross-env");
  writeFileSync(
    crossEnv,
    '#!/bin/sh\nprintf "runtime=%s\\n" "$PASEO_FORK_RUNTIME_ROOT"\nprintf "%s\\n" "$@"\n',
  );
  chmodSync(crossEnv, 0o755);
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    PASEO_WORKTREE_PATH: f.repo,
    PASEO_BRANCH_NAME: undefined,
  };
  const workspace = path.join(f.repo, ".dev/fork-build");
  const invoke = (extraEnv) =>
    spawnSync("sh", ["-c", config.scripts.app.command], {
      cwd: f.repo,
      encoding: "utf8",
      env: { ...env, ...extraEnv },
    });
  const result = invoke({});
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(`runtime=${workspace}\n`));
  assert.ok(result.stdout.includes("EXPO_PUBLIC_PASEO_DEV_BUILD_LABEL=fork\n"));
  const overridden = invoke({ PASEO_BRANCH_NAME: "explicit-branch" });
  assert.equal(overridden.status, 0, overridden.stderr);
  assert.ok(overridden.stdout.includes("EXPO_PUBLIC_PASEO_DEV_BUILD_LABEL=explicit-branch\n"));
  const empty = invoke({ PASEO_BRANCH_NAME: "" });
  assert.equal(empty.status, 0, empty.stderr);
  assert.ok(empty.stdout.includes("EXPO_PUBLIC_PASEO_DEV_BUILD_LABEL=\n"));
});

test("the configured desktop release uses the real fork runtime and canonical Git checkout", (t) => {
  const f = fixture(t, { "release:fork:desktop": "node scripts/release-fork-desktop.mjs" });
  const config = JSON.parse(readFileSync(new URL("../../paseo.json", import.meta.url), "utf8"));
  f.put("paseo.json", JSON.stringify(config));
  const { tree, sourceRoot } = actualTrees();
  const routed = JSON.parse(
    execFileSync("git", ["show", "HEAD:package.json"], { cwd: sourceRoot, encoding: "utf8" }),
  );
  f.put(
    "package.json",
    JSON.stringify({
      private: true,
      scripts: { "release:fork:desktop": routed.scripts["release:fork:desktop"] },
    }),
  );
  for (const name of [
    "scripts/fork/upstream.mjs",
    "scripts/fork/source.mjs",
    "scripts/fork/github.mjs",
  ])
    f.put(name, readFileSync(new URL(`../../${name}`, import.meta.url)));
  const releaseFiles = [
    "scripts/release-fork-desktop.mjs",
    "scripts/fork/release/ci-gate.mjs",
    "scripts/fork/release/failure.mjs",
    "scripts/fork/release/release.mjs",
  ];
  for (const name of releaseFiles)
    f.put(name, execFileSync("git", ["show", `${tree}:${name}`], { cwd: sourceRoot }));
  appendFixturePatch(f, patches[2], ...releaseFiles);
  f.git("branch", "-m", "downstream/patch-build");
  f.git("add", "-A");
  f.git("commit", "-qm", "configure desktop release");
  const head = f.git("rev-parse", "HEAD");
  const remote = path.join(f.root, "origin.git");
  execFileSync("git", ["clone", "--bare", f.repo, remote], { stdio: "pipe" });
  f.git("remote", "add", "origin", remote);
  const bin = path.join(f.root, "bin");
  mkdirSync(bin);
  const gh = path.join(bin, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify({
      workflow_runs: [
        {
          id: 1,
          run_number: 1,
          head_sha: head,
          head_branch: "downstream/patch-build",
          path: ".github/workflows/ci.yml",
          status: "completed",
          conclusion: "success",
          html_url: "https://example.invalid/run/1",
        },
      ],
    })}\nJSON\n`,
  );
  chmodSync(gh, 0o755);
  const result = spawnSync("sh", ["-c", config.scripts["release-fork-desktop"].command], {
    cwd: f.repo,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_REPOSITORY: "paseo-test/fork",
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Desktop Release is now queued/);
  assert.equal(f.git("rev-parse", "desktop-v1.0.0-fork.1"), f.git("rev-parse", "HEAD"));
  assert.equal(
    execFileSync("git", ["--git-dir", remote, "rev-parse", "desktop-v1.0.0-fork.1"], {
      encoding: "utf8",
    }).trim(),
    f.git("rev-parse", "HEAD"),
  );
});

test("skipped-build daemon prepares server dependencies on every launch", (t) => {
  const f = fixture(t);
  const bin = path.join(f.root, "bin");
  const log = path.join(f.root, "launch.log");
  const built = path.join(f.root, "built");
  f.put(
    "npm",
    '#!/bin/sh\n[ "$*" = "run build:server-deps" ] || exit 90\necho build >> "$TEST_LOG"\n[ "${FAIL_BUILD:-0}" != 1 ] || exit 42\ntouch "$TEST_BUILT"\n',
    bin,
  );
  chmodSync(path.join(bin, "npm"), 0o755);
  f.put(
    "scripts/dev-daemon.sh",
    '#!/bin/sh\nif [ "$PASEO_SKIP_DEV_SERVER_BUILD" = 1 ]; then [ -f "$TEST_BUILT" ] || exit 91; fi\necho "daemon:$PASEO_SKIP_DEV_SERVER_BUILD:$PASEO_HOME" >> "$TEST_LOG"\n',
  );
  chmodSync(path.join(f.repo, "scripts/dev-daemon.sh"), 0o755);
  appendFixturePatch(f, patches[2], "scripts/dev-daemon.sh");
  const env = {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    TEST_LOG: log,
    TEST_BUILT: built,
    PASEO_HOME: path.join(f.root, "home"),
    PASEO_SKIP_DEV_SERVER_BUILD: "1",
  };
  const launch = (overrides = {}, ...command) =>
    f.runEnv(
      { ...env, ...overrides },
      "run",
      "--directory",
      f.workspace,
      "--no-install",
      "--",
      ...(command.length ? command : ["./scripts/dev-daemon.sh"]),
    );
  for (let i = 0; i < 2; i++) {
    rmSync(built, { force: true });
    const result = launch();
    assert.equal(result.status, 0, result.stderr);
  }
  const failure = launch({ FAIL_BUILD: "1" });
  assert.notEqual(failure.status, 0);
  assert.match(failure.stderr, /npm run build:server-deps failed \(42\)/);
  const normal = launch({ PASEO_SKIP_DEV_SERVER_BUILD: "0" });
  assert.equal(normal.status, 0, normal.stderr);
  const unrelated = launch({}, process.execPath, "-e", "process.exit(0)");
  assert.equal(unrelated.status, 0, unrelated.stderr);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [
    "build",
    `daemon:1:${env.PASEO_HOME}`,
    "build",
    `daemon:1:${env.PASEO_HOME}`,
    "build",
    `daemon:0:${env.PASEO_HOME}`,
  ]);
});

test("run from a managed worktree uses its canonical source without nesting", (t) => {
  const f = fixture(t);
  f.ok("materialize", "--directory", f.workspace);
  const result = spawnSync(
    process.execPath,
    [cli, "run", "--no-install", "--", process.execPath, "-e", "console.log(process.cwd())"],
    { cwd: f.workspace, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), f.workspace);
  assert.equal(existsSync(path.join(f.workspace, ".dev/fork-build")), false);
});

test("canonical bootstrap edits invalidate a materialized worktree without discarding edits", (t) => {
  const f = fixture(t);
  f.ok("materialize", "--directory", f.workspace);
  f.put("packages/app/view.txt", "workspace edit\n", f.workspace);
  f.put(bootstrap[0], "canonical update\n");
  assert.notEqual(f.run("materialize", "--directory", f.workspace).status, 0);
  assert.equal(f.get("packages/app/view.txt", f.workspace), "workspace edit\n");
});

test("ci-apply accepts the EAS workflow job context", (t) => {
  const f = fixture(t);
  const denied = f.runEnv({ CI: "1", EAS_BUILD_PROJECT_ID: "other" }, "ci-apply");
  assert.notEqual(denied.status, 0);
  const result = f.runEnv(
    { CI: "1", EAS_BUILD_PROJECT_ID: "fbf5a457-e6af-4dce-a36e-6b79b413f734" },
    "ci-apply",
  );
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(f.get("packages/app/view.txt"), "fork app\n");
});

test("canonical CI edits invalidate cache without discarding workspace edits", (t) => {
  const f = fixture(t);
  f.ok("materialize", "--directory", f.workspace);
  f.put(".github/workflows/build.yml", "canonical update\n");
  f.ok("materialize", "--directory", f.workspace);
  assert.equal(f.get(".github/workflows/build.yml", f.workspace), "canonical update\n");
  f.put("packages/app/view.txt", "developer edit\n", f.workspace);
  f.put(".github/workflows/build.yml", "another canonical update\n");
  f.fail("materialize", "--directory", f.workspace);
  assert.equal(f.get("packages/app/view.txt", f.workspace), "developer edit\n");
  assert.equal(f.get(".github/workflows/build.yml", f.workspace), "canonical update\n");
});

test("update rebases direct CI changes and preserves new and independent upstream CI", (t) => {
  const f = fixture(t);
  f.put(".github/workflows/build.yml", "name: fork build\njobs: build\n");
  f.put(".github/workflows/fork.yml", "name: fork addition\n");
  rmSync(path.join(f.repo, ".github/workflows/remove.yml"));
  f.git("add", "-A");
  f.git("commit", "-qm", "fork CI changes");
  nextBase(f, () => {
    f.put(".github/actions/setup/action.yml", "name: upstream improved setup\n");
    f.put(".github/workflows/new.yml", "name: new upstream workflow\n");
  });
  const before = snapshot(f);
  f.ok("update", "--upstream", "upstream-next");
  assertUpdated(f, before);
  assert.equal(f.get(".github/workflows/build.yml"), "name: fork build\njobs: build\n");
  assert.equal(f.get(".github/workflows/fork.yml"), "name: fork addition\n");
  assert.equal(existsSync(path.join(f.repo, ".github/workflows/remove.yml")), false);
  assert.equal(f.get(".github/workflows/new.yml"), "name: new upstream workflow\n");
  assert.equal(f.get(".github/actions/setup/action.yml"), "name: upstream improved setup\n");
  assert.equal(existsSync(path.join(f.repo, "packages/app/view.txt")), false);
});

test("update converges identical CI deletions, additions and modifications", (t) => {
  const f = fixture(t);
  const applySharedChanges = () => {
    rmSync(path.join(f.repo, ".github/workflows/remove.yml"));
    f.put(".github/workflows/build.yml", "name: shared update\njobs: build\n");
    f.put(".github/workflows/shared.yml", "name: shared addition\n");
  };
  applySharedChanges();
  f.git("add", "-A");
  f.git("commit", "-qm", "fork convergent CI changes");
  nextBase(f, () => {
    applySharedChanges();
    f.put(".github/workflows/upstream-only.yml", "name: new upstream\n");
  });
  const before = snapshot(f);
  f.ok("check", "--upstream", "upstream-next");
  f.ok("update", "--upstream", "upstream-next");
  assertUpdated(f, before);
  assert.equal(existsSync(path.join(f.repo, ".github/workflows/remove.yml")), false);
  assert.equal(f.get(".github/workflows/build.yml"), "name: shared update\njobs: build\n");
  assert.equal(f.get(".github/workflows/shared.yml"), "name: shared addition\n");
  assert.equal(f.get(".github/workflows/upstream-only.yml"), "name: new upstream\n");
});

test("update reports direct CI conflicts without changes", (t) => {
  const f = fixture(t);
  f.put(".github/workflows/build.yml", "name: fork conflict\njobs: build\n");
  f.git("add", "-A");
  f.git("commit", "-qm", "fork CI conflict");
  nextBase(f, () => f.put(".github/workflows/build.yml", "name: upstream conflict\njobs: build\n"));
  const before = snapshot(f);
  const error = f.fail("update", "--upstream", "upstream-next");
  assert.match(error, /\.github\/workflows\/build\.yml/);
  assert.deepEqual(snapshot(f), before);
});

test("update accepts a working patch resolved against the target rather than the old base", (t) => {
  const f = fixture(t);
  f.ok("check");
  nextBase(f, () => f.put("packages/app/view.txt", "target app\n"));
  f.fail("check", "--upstream", "upstream-next");
  f.git("checkout", "-q", "official-next");
  f.put("packages/app/view.txt", "resolved fork app\n");
  const resolvedPatch = execFileSync("git", ["diff", "--binary", "--", "packages/app"], {
    cwd: f.repo,
    encoding: "utf8",
  });
  f.git("restore", "packages/app/view.txt");
  f.git("checkout", "-q", "fork");
  f.put(`${store}/${patches[0]}`, resolvedPatch);
  f.ok("check", "--upstream", "upstream-next");
  const before = snapshot(f);
  f.ok("update", "--upstream", "upstream-next");
  assertUpdated(f, before);
  assert.equal(existsSync(path.join(f.repo, "packages/app/view.txt")), false);
  const build = path.join(f.root, "resolved-build");
  const result = spawnSync(process.execPath, [cli, "materialize", "--directory", build], {
    cwd: f.repo,
    encoding: "utf8",
    env: { ...process.env, GITHUB_ACTIONS: "", EAS_BUILD: "" },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(f.get("packages/app/view.txt", build), "resolved fork app\n");
});

test("check rejects stray upstream source and uncommitted canonical Markdown edits", (t) => {
  const f = fixture(t);
  f.ok("check");
  f.put("AGENTS.md", "local instructions\n");
  f.ok("check");
  for (const name of ["README.md", ".github/workflows/README.md"]) {
    f.put(name, "changed documentation\n");
    assert.ok(f.fail("check").includes(name));
    f.git("restore", name);
  }
  rmSync(path.join(f.repo, "README.md"));
  assert.match(f.fail("check"), /README\.md|Markdown/i);
  f.git("restore", "README.md");
  f.put("tools/execute.sh", "#!/bin/sh\necho base\n");
  assert.match(f.fail("check"), /tools\/execute\.sh/);
});

test("canonical product files are disallowed even when they do not exist upstream", (t) => {
  const f = fixture(t);
  const files = [
    "fork-only/local.txt",
    "packages/app/src/fork/feature.ts",
    "scripts/fork/upstream-extra.mjs",
    `${store}/not-a-control.txt`,
  ];
  nextBase(f, () => f.put(files[0], "fork addition\n"));
  for (const name of files) f.put(name, "fork addition\n");
  const untracked = f.fail("check");
  for (const name of files) assert.ok(untracked.includes(name));
  f.git("add", "--", ...files);
  f.git("commit", "-qm", "attempt to store product additions directly");
  const before = snapshot(f);
  for (const args of [
    ["tree"],
    ["check", "--upstream", "upstream-next"],
    ["update", "--upstream", "upstream-next"],
  ]) {
    const rejected = f.fail(...args);
    for (const name of files) assert.ok(rejected.includes(name));
  }
  assert.deepEqual(snapshot(f), before);
});

test("check uses the working patch migration before canonical overlay removal is committed", (t) => {
  const f = fixture(t);
  const name = "fork-only/local.txt";
  f.put(name, "legacy overlay\n");
  f.git("add", "--", name);
  f.git("commit", "-qm", "legacy direct addition");
  assert.ok(f.fail("check").includes(name));

  rmSync(path.join(f.repo, name));
  const patchFile = `${store}/${patches[2]}`;
  f.put(patchFile, f.get(patchFile).replace("fork addition", "migrated fork addition"));
  const before = snapshot(f);
  f.ok("check");
  const { tree } = JSON.parse(f.ok("tree").stdout);
  assert.equal(f.git("show", `HEAD:${name}`), "legacy overlay");
  assert.equal(f.git("show", `${tree}:${name}`), "migrated fork addition");
  assert.deepEqual(snapshot(f), before);
});

test("replay rejects even an identical add/add with a path newly adopted upstream", (t) => {
  const f = fixture(t);
  const name = "fork-only/local.txt";
  nextBase(f, () => f.put(name, "fork addition\n"));
  const before = snapshot(f);
  for (const action of ["check", "update"])
    assert.match(
      f.fail(action, "--upstream", "upstream-next"),
      /Fork addition collides with upstream path:\nfork-only\/local\.txt/,
    );
  assert.deepEqual(snapshot(f), before);

  f.git("checkout", "-q", "official-next");
  f.put(name, "fork modification to adopted path\n");
  f.git("add", "--", name);
  const resolved = gitPatch(f.repo, name);
  f.git("restore", "--source=HEAD", "--staged", "--worktree", "--", name);
  f.git("checkout", "-q", "fork");
  const patchFile = `${store}/${patches[2]}`;
  const patch = f
    .get(patchFile)
    .split(/(?=^diff --git )/m)
    .filter((chunk) => !chunk.startsWith(`diff --git a/${name} b/${name}\n`))
    .join("");
  f.put(patchFile, patch + resolved);
  f.ok("check", "--upstream", "upstream-next");
  f.ok("update", "--upstream", "upstream-next");
  const { tree } = JSON.parse(f.ok("tree").stdout);
  assert.equal(f.git("show", `${tree}:${name}`), "fork modification to adopted path");
});

test("snapshots preserve tracked executable modes when Git cannot trust filesystem modes", (t) => {
  const f = fixture(t);
  f.git("config", "core.filemode", "false");
  f.ok("check");
  f.ok("materialize", "--directory", f.workspace);
  chmodSync(path.join(f.workspace, "tools/tracked-executable.sh"), 0o644);
  f.ok("materialize", "--directory", f.workspace);
  f.ok("refresh", "--directory", f.workspace);
  const result = f.runEnv({ GITHUB_ACTIONS: "true" }, "ci-apply");
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test("replay cleans Git CRLF checkout conversion without relaxing patch matching", (t) => {
  const f = fixture(t);
  const clone = path.join(f.root, "crlf-clone");
  execFileSync("git", ["clone", "-q", "-c", "core.autocrlf=true", f.repo, clone]);
  const git = (...args) => execFileSync("git", args, { cwd: clone, encoding: "utf8" }).trim();
  const run = (...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd: clone,
      encoding: "utf8",
      env: { ...process.env, GITHUB_ACTIONS: "true", EAS_BUILD: "" },
    });
  const patch = path.join(clone, store, patches[0]);
  const checkout = readFileSync(patch, "utf8");
  assert.match(checkout, /\r\n/);
  assert.doesNotMatch(git("show", `HEAD:${store}/${patches[0]}`), /\r/);
  assert.equal(existsSync(path.join(clone, "packages/app/view.txt")), false);
  git("config", "core.filemode", "false");
  const treeResult = run("tree");
  assert.equal(treeResult.status, 0, `${treeResult.stdout}\n${treeResult.stderr}`);
  const tree = JSON.parse(treeResult.stdout).tree;
  assert.equal(git("show", `${tree}:packages/app/view.txt`), "fork app");
  assert.match(git("ls-tree", tree, "tools/execute.sh"), /^100755 /);
  assert.deepEqual(
    execFileSync("git", ["show", `${tree}:assets/image.bin`], { cwd: clone }),
    Buffer.from([0, 9, 8, 255]),
  );
  writeFileSync(patch, checkout.replace("-base app\r\n", "-wrong base\r\n"));
  const drift = run("tree");
  assert.notEqual(drift.status, 0);
  assert.match(drift.stderr, /Patch replay failed/);
  git("restore", `${store}/${patches[0]}`);
  const result = run("ci-apply");
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(readFileSync(path.join(clone, "packages/app/view.txt"), "utf8"), /^fork app\r?\n$/);
});

test("missing pin label is accepted but a moved label is rejected", (t) => {
  const f = fixture(t);
  f.git("tag", "-d", "upstream-base");
  f.ok("check");
  f.git("tag", "upstream-base", "HEAD");
  assert.match(f.fail("check"), /upstream-base|moved|pin/i);
});

test("check reports conflicts in all three independent patch groups", (t) => {
  const f = fixture(t);
  nextBase(f, () => {
    f.put("packages/app/view.txt", "other app\n");
    f.put("packages/server/runtime.txt", "other runtime\n");
    f.put("tools/config.txt", "other tooling\n");
  });
  const output = f.fail("check", "--upstream", "upstream-next");
  for (const name of patches) assert.ok(output.includes(name), output);
});

test("tree and materialize preserve source and index and include effective changes", (t) => {
  const f = fixture(t);
  const before = snapshot(f);
  const tree = JSON.parse(f.ok("tree").stdout);
  assert.equal(tree.sourceRoot, f.repo);
  assert.equal(tree.sourceHead, before.head);
  assert.equal(tree.base.commit, f.base);
  f.ok("materialize", "--directory", f.workspace);
  assert.deepEqual(snapshot(f), before);
  assert.equal(existsSync(path.join(f.repo, "packages/app/view.txt")), false);
  assert.equal(existsSync(path.join(f.repo, "fork-only/local.txt")), false);
  assert.equal(f.get("packages/app/view.txt", f.workspace), "fork app\n");
  assert.deepEqual(
    readFileSync(path.join(f.workspace, "assets/image.bin")),
    Buffer.from([0, 9, 8, 255]),
  );
  assert.equal(existsSync(path.join(f.workspace, "tools/delete.txt")), false);
  assert.ok(lstatSync(path.join(f.workspace, "tools/execute.sh")).mode & 0o111);
  assert.equal(f.get("AGENTS.md", f.workspace), "official instructions\n");
  assert.equal(f.get("fork-only/local.txt", f.workspace), "fork addition\n");
  const state = JSON.parse(f.get(".dev/fork-build-state.json", f.workspace));
  assert.equal(state.tree, tree.tree);
  assert.equal(state.sourceHead, before.head);
  assert.equal(state.sourceRoot, f.repo);
  assert.equal(state.baseCommit, f.base);
  assert.equal(
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: f.workspace, encoding: "utf8" }).trim(),
    before.head,
  );
});

test("materialize reuses workspace but refuses developer edits", (t) => {
  const f = fixture(t);
  f.ok("materialize", "--directory", f.workspace);
  f.put(".dev/kept", "artifact", f.workspace);
  f.ok("materialize", "--directory", f.workspace);
  assert.equal(f.get(".dev/kept", f.workspace), "artifact");
  f.put("packages/app/view.txt", "developer edit\n", f.workspace);
  f.fail("materialize", "--directory", f.workspace);
  assert.equal(f.get("packages/app/view.txt", f.workspace), "developer edit\n");
  f.put("packages/app/view.txt", "fork app\n", f.workspace);
  f.put("fork-only/local.txt", "developer fork edit\n", f.workspace);
  f.fail("materialize", "--directory", f.workspace);
  assert.equal(f.get("fork-only/local.txt", f.workspace), "developer fork edit\n");
});

test("refresh round-trips generated edits and patch-only additions without canonical overlays", (t) => {
  const f = fixture(t);
  f.ok("materialize", "--directory", f.workspace);
  const before = snapshot(f);
  f.put("packages/app/view.txt", "refreshed app\n", f.workspace);
  f.put("fork-only/local.txt", "edit a fork addition\n", f.workspace);
  f.put("packages/app/new.txt", "new fork app file\n", f.workspace);
  f.put("packages/server/new.sh", "#!/bin/sh\nexit 0\n", f.workspace);
  chmodSync(path.join(f.workspace, "packages/server/new.sh"), 0o755);
  const binary = Buffer.from([0, 3, 5, 255]);
  f.put("assets/new.bin", binary, f.workspace);
  f.ok("refresh", "--directory", f.workspace);
  for (const name of [
    "packages/app/view.txt",
    "fork-only/local.txt",
    "packages/app/new.txt",
    "packages/server/new.sh",
    "assets/new.bin",
  ]) {
    assert.equal(existsSync(path.join(f.repo, name)), false);
  }
  assert.equal(f.git("ls-files", "--stage", "-z"), before.index);
  assert.match(f.get(`${store}/${patches[0]}`), /refreshed app/);
  assert.match(f.get(`${store}/${patches[0]}`), /new fork app file/);
  assert.match(f.get(`${store}/${patches[1]}`), /new file mode 100755/);
  assert.match(f.get(`${store}/${patches[2]}`), /edit a fork addition/);
  f.ok("check");
  f.ok("materialize", "--directory", f.workspace);
  assert.equal(f.get("packages/app/view.txt", f.workspace), "refreshed app\n");
  assert.equal(f.get("fork-only/local.txt", f.workspace), "edit a fork addition\n");
  assert.equal(f.get("packages/app/new.txt", f.workspace), "new fork app file\n");
  assert.ok(lstatSync(path.join(f.workspace, "packages/server/new.sh")).mode & 0o111);
  assert.deepEqual(readFileSync(path.join(f.workspace, "assets/new.bin")), binary);
  rmSync(path.join(f.workspace, "fork-only/local.txt"));
  f.ok("refresh", "--directory", f.workspace);
  f.ok("materialize", "--directory", f.workspace);
  assert.equal(existsSync(path.join(f.workspace, "fork-only/local.txt")), false);
  assert.doesNotMatch(f.get(`${store}/${patches[2]}`), /fork-only\/local\.txt/);
});

test("refresh rejects a workspace made stale by uncommitted patch changes", (t) => {
  const f = fixture(t);
  f.ok("materialize", "--directory", f.workspace);
  f.put("packages/app/view.txt", "old workspace edit\n", f.workspace);
  const patch = `${store}/${patches[0]}`;
  f.put(patch, f.get(patch).replace("fork app", "new canonical patch"));
  const before = patches.map((name) => readFileSync(path.join(f.repo, store, name)));
  const head = f.git("rev-parse", "HEAD");
  f.fail("refresh", "--directory", f.workspace);
  assert.equal(f.git("rev-parse", "HEAD"), head);
  assert.deepEqual(
    patches.map((name) => readFileSync(path.join(f.repo, store, name))),
    before,
  );
  assert.equal(f.get("packages/app/view.txt", f.workspace), "old workspace edit\n");
});

test("run without install executes patched source with cwd and status", (t) => {
  const f = fixture(t);
  const result = f.run(
    "run",
    "--directory",
    f.workspace,
    "--cwd",
    "packages/app",
    "--no-install",
    "--",
    process.execPath,
    "-e",
    "process.stdout.write(require('fs').readFileSync('view.txt','utf8'));process.exit(23)",
  );
  assert.equal(result.status, 23, result.stderr);
  assert.equal(result.stdout, "fork app\n");
  assert.equal(existsSync(path.join(f.workspace, "node_modules")), false);
});

function forceKillIfAlive(pid) {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

test(
  "concurrent runs share a prepared workspace and termination reaches descendants",
  { timeout: 20000 },
  async (t) => {
    const f = fixture(t);
    const ready = path.join(f.root, "ready.json");
    const childReady = path.join(f.root, "child-ready");
    const childStopped = path.join(f.root, "child-stopped");
    const grandchildStopped = path.join(f.root, "grandchild-stopped");
    const grandchildReady = path.join(f.root, "grandchild-ready");
    const grandchildCode = `const fs = require('fs');
    process.on('SIGTERM', () => { fs.writeFileSync(${JSON.stringify(grandchildStopped)}, String(process.pid)); process.exit(0); });
    fs.writeFileSync(${JSON.stringify(grandchildReady)}, String(process.pid));
    setInterval(() => {}, 1000);`;
    const childCode = `const fs = require('fs');
    const child = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(grandchildCode)}], { stdio: 'ignore' });
    fs.writeFileSync(${JSON.stringify(childReady)}, String(process.pid));
    process.on('SIGTERM', () => { fs.writeFileSync(${JSON.stringify(childStopped)}, String(process.pid)); });
    child.on('exit', () => process.exit(0));
    const timer = setInterval(() => {
      if (fs.existsSync(${JSON.stringify(grandchildReady)})) {
        fs.writeFileSync(${JSON.stringify(ready)}, JSON.stringify({ child: process.pid, grandchild: child.pid }));
        clearInterval(timer);
      }
    }, 10);`;
    const proc = spawn(
      process.execPath,
      [
        cli,
        "run",
        "--directory",
        f.workspace,
        "--no-install",
        "--",
        process.execPath,
        "-e",
        childCode,
      ],
      {
        cwd: f.repo,
        stdio: ["ignore", "ignore", "pipe"],
        env: { ...process.env, GITHUB_ACTIONS: "", EAS_BUILD: "" },
      },
    );
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const closed = new Promise((resolve) =>
      proc.once("close", (code, signal) => resolve({ code, signal })),
    );
    const waitFor = async (predicate, label) => {
      const deadline = Date.now() + 8000;
      while (!predicate()) {
        assert.ok(Date.now() < deadline, `timed out waiting for ${label}: ${stderr}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    let pids;
    {
      const failures = [];
      try {
        await waitFor(() => existsSync(ready), "running command");
        pids = JSON.parse(readFileSync(ready, "utf8"));
        f.ok(
          "run",
          "--directory",
          f.workspace,
          "--no-install",
          "--",
          process.execPath,
          "-e",
          "process.exit(0)",
        );
        assert.equal(proc.exitCode, null, "first run must still be alive");
        proc.kill("SIGTERM");
        await waitFor(
          () => existsSync(childStopped) && existsSync(grandchildStopped),
          "descendant signal handlers",
        );
        await waitFor(() => proc.exitCode !== null || proc.signalCode !== null, "CLI termination");
        await closed;
        f.ok(
          "run",
          "--directory",
          f.workspace,
          "--no-install",
          "--",
          process.execPath,
          "-e",
          "process.exit(0)",
        );
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 0) return;
      try {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
        const cleanupPids = [
          pids?.child,
          pids?.grandchild,
          ...[childReady, grandchildReady]
            .filter(existsSync)
            .map((file) => Number(readFileSync(file, "utf8"))),
        ];
        for (const pid of new Set(cleanupPids.filter(Boolean))) forceKillIfAlive(pid);
        await closed;
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
      if (failures.length === 1) throw failures[0];
      throw new AggregateError(failures, "Test and process cleanup failed");
    }
  },
);

test("run installs once and invalidates on dependency input changes", (t) => {
  const f = fixture(t);
  const args = ["run", "--directory", f.workspace, "--", process.execPath, "-e", "process.exit(0)"];
  f.ok(...args);
  f.ok(...args);
  assert.equal(f.get(".dev/install-count", f.workspace), "install\n");
  // Dependency inputs are upstream files: change them in the effective tree and refresh.
  const manifest = JSON.parse(f.get("package.json", f.workspace));
  manifest.description = "changed manifest";
  f.put("package.json", JSON.stringify(manifest) + "\n", f.workspace);
  f.ok("refresh", "--directory", f.workspace);
  f.ok(...args);
  assert.equal(f.get(".dev/install-count", f.workspace), "install\ninstall\n");
  f.ok(...args);
  assert.equal(f.get(".dev/install-count", f.workspace), "install\ninstall\n");
  const lock = JSON.parse(f.get("package-lock.json", f.workspace));
  lock.packages[""].description = "changed lock";
  f.put("package-lock.json", JSON.stringify(lock) + "\n", f.workspace);
  f.ok("refresh", "--directory", f.workspace);
  f.ok(...args);
  assert.equal(f.get(".dev/install-count", f.workspace), "install\ninstall\ninstall\n");
});

test("ci-apply requires explicit CI ownership and applies effective tree", (t) => {
  const f = fixture(t);
  f.fail("ci-apply");
  assert.equal(existsSync(path.join(f.repo, "packages/app/view.txt")), false);
  assert.equal(existsSync(path.join(f.repo, "fork-only/local.txt")), false);
  const result = f.runEnv({ GITHUB_ACTIONS: "true" }, "ci-apply");
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(f.get("packages/app/view.txt"), "fork app\n");
  assert.equal(f.get("fork-only/local.txt"), "fork addition\n");
  const second = f.runEnv({ GITHUB_ACTIONS: "true" }, "ci-apply");
  assert.equal(second.status, 0, `${second.stdout}\n${second.stderr}`);
  f.put("packages/app/view.txt", "tampered worktree\n");
  const before = f.git("ls-files", "--stage", "-z");
  const rejected = f.runEnv({ GITHUB_ACTIONS: "true" }, "ci-apply");
  assert.notEqual(rejected.status, 0, "tampered CI worktree must not be overwritten");
  assert.equal(f.get("packages/app/view.txt"), "tampered worktree\n");
  assert.equal(f.git("ls-files", "--stage", "-z"), before);
});

test("ci-apply rejects a tampered index even when worktree files match", (t) => {
  const f = fixture(t);
  const first = f.runEnv({ GITHUB_ACTIONS: "true" }, "ci-apply");
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  f.put("packages/app/view.txt", "tampered index\n");
  f.git("add", "packages/app/view.txt");
  f.put("packages/app/view.txt", "fork app\n");
  const index = f.git("ls-files", "--stage", "-z");
  const rejected = f.runEnv({ GITHUB_ACTIONS: "true" }, "ci-apply");
  assert.notEqual(rejected.status, 0, "tampered CI index must not be overwritten");
  assert.equal(f.git("ls-files", "--stage", "-z"), index);
  assert.equal(f.get("packages/app/view.txt"), "fork app\n");
});

test("update rebases patch additions without copying them into canonical source", (t) => {
  const f = fixture(t);
  const next = nextBase(f, () => f.put("tools/new.txt", "new official\n"));
  const before = snapshot(f);
  f.ok("update", "--upstream", "upstream-next");
  assertUpdated(f, before);
  assert.equal(existsSync(path.join(f.repo, "packages/app/view.txt")), false);
  assert.equal(existsSync(path.join(f.repo, "tools/new.txt")), false);
  assert.equal(existsSync(path.join(f.repo, "fork-only/local.txt")), false);
  assert.equal(f.get("AGENTS.md"), "official instructions\n");
  assert.equal(JSON.parse(f.get(`${store}/series.json`)).commit, next);
  f.ok("check");
  const build = path.join(f.root, "upgrade-build");
  const run = spawnSync(process.execPath, [cli, "materialize", "--directory", build], {
    cwd: f.repo,
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.equal(f.get("packages/app/view.txt", build), "fork app\n");
  assert.equal(f.get("fork-only/local.txt", build), "fork addition\n");
});

test("update rejects missing tags, invalid options and stale committed source", (t) => {
  const f = fixture(t);
  nextBase(f, () => f.put("tools/new.txt", "new official\n"));
  const before = snapshot(f);
  f.fail("update", "--upstream", "upstream-older");
  assert.deepEqual(snapshot(f), before);
  f.fail("update", "--upstream", "upstream-next", "--directory", path.join(f.root, "upgrade"));
  assert.deepEqual(snapshot(f), before);
  f.put("tools/config.txt", "stale committed source\n");
  f.git("add", "tools/config.txt");
  f.git("commit", "-qm", "stale source");
  const stale = snapshot(f);
  f.fail("update", "--upstream", "upstream-next");
  assert.deepEqual(snapshot(f), stale);
});

test("pre-commit forwards staged paths and clears Git hook environment", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "fork-hook-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hook = fileURLToPath(new URL("./hook-check.mjs", import.meta.url));
  mkdirSync(path.join(dir, "scripts/fork"), { recursive: true });
  const record = `require('node:fs').writeFileSync('result.json', JSON.stringify({ args: process.argv.slice(2), git: process.env.GIT_INDEX_FILE, files: process.env.PASEO_HOOK_FILES }))`;
  writeFileSync(
    path.join(dir, "scripts/fork/upstream.mjs"),
    record.replace("require('node:fs')", "(await import('node:fs'))"),
  );
  const run = () =>
    spawnSync(process.execPath, [hook, "format", "package.json", "src/example.ts"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, GIT_INDEX_FILE: "/invalid/hook-index" },
    });
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "result.json"))), {
    args: ["run", "--", "node", "scripts/fork/hook-check.mjs", "format"],
    files: JSON.stringify([path.join(dir, "package.json"), "src/example.ts"]),
  });

  mkdirSync(path.join(dir, ".dev"));
  writeFileSync(path.join(dir, ".dev/fork-build-state.json"), "{}");
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ scripts: { "format:check:files": "node record.cjs" } }),
  );
  writeFileSync(path.join(dir, "record.cjs"), record);
  rmSync(path.join(dir, "result.json"));
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "result.json"))), {
    args: ["package.json", "src/example.ts"],
  });
});
