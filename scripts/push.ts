/**
 * One command for the owner to send finished work to GitHub:
 *
 *   npm run push                  check, then put the work on main and push it
 *   npm run push -- --check       only check; change nothing, send nothing
 *   npm run push -- <branch>      send that branch (when there are several)
 *
 * The owner runs it in the main project folder (the one open in VS Code),
 * on main, like a plain `git push`. Claude sessions commit their work on
 * their own branch in their own folder (a linked worktree under
 * .claude/worktrees/, see src/dev/git-worktrees.ts); the script finds that
 * finished work by itself. It also still works when run inside a session
 * folder, or in the main folder on a work branch.
 *
 * It does the rest in one go, and stops with a plain explanation, before
 * changing anything, when something is not right:
 *
 * 1. Which work to send: main's own new commits, else the one line of Claude
 *    work that builds on GitHub's main. Nothing to send but GitHub is ahead:
 *    the main folder catches up (fast-forward only, like `git pull`).
 * 2. No uncommitted changes in the folder being sent (they would not be sent,
 *    and a session with uncommitted changes is still working).
 * 3. GitHub has nothing the work does not have; the folder that has main
 *    checked out has no uncommitted changes.
 * 4. No .env or key file, no secret or private address from the owner's .env
 *    (the main folder's, when a session folder has none), and no generic key
 *    shape in any commit about to be sent (src/dev/push-guard.ts).
 * 5. Typecheck of the folder being sent is clean (TypeScript is found in the
 *    main folder's node_modules when a session folder has none).
 * 6. main moves forward to the work (fast-forward only, inside the folder that
 *    has it checked out: git refuses to move it from elsewhere), main is
 *    pushed. A finished work branch in the main folder is deleted; a session
 *    folder stays on its branch.
 *
 * Messages are in Indonesian on purpose: they are for the owner.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseWorktreeList, samePath, separateLines, worktreeWithBranch } from '../src/dev/git-worktrees.ts';
import { findForbiddenFiles, needlesFromEnv, scanPatches } from '../src/dev/push-guard.ts';

const MAIN = 'main';
const REMOTE = 'origin';
const REMOTE_MAIN = `${REMOTE}/${MAIN}`;
/** The folder the command was run in. */
const here = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const chosen = args.find((arg) => !arg.startsWith('-'));

/** The folder whose branch is sent: `here`, or the Claude session folder found in step 1. */
let work = here;

function git(gitArgs: string[], cwd = work): { ok: boolean; out: string } {
  const result = spawnSync('git', gitArgs, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  // trimEnd, not trim: `git status --porcelain` lines start with a space.
  return { ok: result.status === 0, out: `${result.stdout ?? ''}${result.stderr ?? ''}`.trimEnd() };
}

const ok = (message: string): void => console.log(`  ✔ ${message}`);
const note = (message: string): void => console.log(`    catatan: ${message}`);

function stop(reason: string, next: string, changed = false): never {
  console.log(`\nBERHENTI: ${reason}`);
  console.log(`Yang perlu dilakukan: ${next}`);
  if (!changed) console.log('Belum ada yang diubah dan belum ada yang dikirim ke GitHub.');
  process.exit(1);
}

function readIfExists(file: string, folder: string): string {
  const full = path.join(folder, file);
  return existsSync(full) ? readFileSync(full, 'utf8') : '';
}

/** tsc of the folder's node_modules, or of a parent folder's (a session folder uses the main folder's). */
function findTsc(folder: string): string | undefined {
  try {
    return createRequire(path.join(folder, 'package.json')).resolve('typescript/bin/tsc');
  } catch {
    return undefined;
  }
}

/** Changed tracked files in a folder, as `git status --porcelain` lines. */
function trackedChanges(folder: string): string[] {
  const status = git(['status', '--porcelain', '--untracked-files=no'], folder);
  if (!status.ok) stop(`folder ${folder} tidak bisa dibaca:\n${status.out}`, 'minta Claude memeriksanya.');
  return status.out.split('\n').filter(Boolean);
}

function listFiles(lines: string[]): string {
  const shown = lines.slice(0, 10).map((line) => `    ${line.slice(3)}`).join('\n');
  return `${shown}${lines.length > 10 ? `\n    …dan ${lines.length - 10} lagi` : ''}`;
}

const isAncestor = (a: string, b: string): boolean => git(['merge-base', '--is-ancestor', a, b], here).ok;
const countCommits = (range: string): number => Number(git(['rev-list', '--count', range], here).out) || 0;

console.log(checkOnly ? 'npm run push (mode cek: tidak mengirim apa pun)\n' : 'npm run push\n');

// --- 1. where are we, and which work is to be sent? -------------------------
const hereBranch = git(['rev-parse', '--abbrev-ref', 'HEAD'], here).out;
if (!hereBranch || hereBranch === 'HEAD') {
  stop('laptop tidak sedang berada di sebuah branch.', 'minta Claude memeriksa kondisi git-nya.');
}
// The first worktree listed is the owner's main folder; any other is a Claude session's folder.
const worktrees = parseWorktreeList(git(['worktree', 'list', '--porcelain'], here).out);
const mainFolder = worktrees[0] && !worktrees[0].bare ? worktrees[0].path : undefined;
const isMainFolder = (folder: string): boolean => mainFolder === undefined || samePath(mainFolder, folder);

if (!git(['fetch', '--quiet', REMOTE], here).ok) {
  stop('tidak bisa menghubungi GitHub.', 'cek koneksi internet, lalu jalankan npm run push lagi.');
}

let branch = hereBranch;
if (isMainFolder(here) && hereBranch === MAIN) {
  if (!isAncestor(MAIN, REMOTE_MAIN) && !isAncestor(REMOTE_MAIN, MAIN)) {
    stop(
      `${MAIN} di laptop dan ${MAIN} di GitHub sama-sama punya commit yang tidak dimiliki yang lain.`,
      'minta Claude menggabungkannya dulu, lalu jalankan npm run push lagi.',
    );
  }
  if (chosen !== undefined && chosen !== MAIN) {
    if (!git(['rev-parse', '--verify', '--quiet', `refs/heads/${chosen}`], here).ok) {
      stop(`branch ${chosen} tidak ditemukan.`, 'periksa lagi nama branch-nya (atau jalankan npm run push tanpa nama branch).');
    }
    branch = chosen;
  } else if (chosen === undefined && countCommits(`${REMOTE_MAIN}..${MAIN}`) === 0) {
    branch = findClaudeWork();
  }
  if (branch !== MAIN) {
    const holder = worktreeWithBranch(worktrees, branch);
    if (!holder) {
      stop(
        `pekerjaan di branch ${branch} tidak sedang dibuka di folder mana pun, jadi tidak bisa dicek sebelum dikirim.`,
        'minta Claude memeriksanya.',
      );
    }
    work = holder.path;
    ok(`pekerjaan Claude ditemukan di branch ${branch}`);
    note(`folder sesinya: ${work}`);
  }
}

/**
 * main has nothing new of its own: look for work Claude has committed on its
 * branches. Exits when there is nothing to send.
 */
function findClaudeWork(): string {
  const branches = git(['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads'], here)
    .out.split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name = '', sha = ''] = line.split(' ');
      return { name, sha, open: worktreeWithBranch(worktrees, name) !== undefined };
    })
    .filter((b) => b.name !== MAIN && countCommits(`${REMOTE_MAIN}..${b.name}`) > 0);

  const ready = branches.filter((b) => isAncestor(REMOTE_MAIN, b.name));
  for (const b of branches.filter((x) => !ready.includes(x)).slice(0, 5)) {
    note(`branch ${b.name} punya commit yang belum bisa dikirim karena dibuat dari versi lama; minta Claude menggabungkannya dengan GitHub kalau masih dipakai`);
  }

  const lines = separateLines(
    [...ready].sort((a, b) => Number(b.open) - Number(a.open)),
    isAncestor,
  );

  if (lines.length > 1) {
    const list = lines.map((b) => `    ${b.name}  (${countCommits(`${REMOTE_MAIN}..${b.name}`)} commit)`).join('\n');
    stop(
      `ada ${lines.length} pekerjaan Claude terpisah yang belum digabung:\n${list}`,
      'kirim salah satunya dengan npm run push -- <nama branch>, lalu minta Claude menggabungkan sisanya.',
    );
  }
  const found = lines[0];
  if (found) return found.name;

  // Nothing to send. If GitHub is ahead (for example a file added on the
  // website), bring the main folder up to date, like `git pull`.
  const behind = countCommits(`${MAIN}..${REMOTE_MAIN}`);
  if (behind > 0) {
    if (checkOnly) {
      console.log(`\nTidak ada pekerjaan baru untuk dikirim. GitHub punya ${behind} commit yang belum ada di folder ini; npm run push (tanpa --check) akan mengambilnya.`);
      process.exit(0);
    }
    const dirty = trackedChanges(here);
    if (dirty.length > 0) {
      stop(
        `GitHub punya ${behind} commit baru, tetapi folder ini punya perubahan yang belum di-commit, jadi tidak bisa diperbarui dengan aman:\n${listFiles(dirty)}`,
        'minta Claude memeriksa perubahan itu, lalu jalankan npm run push lagi.',
      );
    }
    const pull = git(['merge', '--ff-only', '--quiet', REMOTE_MAIN], here);
    if (!pull.ok) stop(`gagal mengambil commit baru dari GitHub:\n${pull.out}`, 'minta Claude memeriksanya.');
    ok(`${behind} commit baru dari GitHub diambil ke folder ini (seperti git pull)`);
  }
  console.log('\nTidak ada yang perlu dikirim: GitHub sudah sama dengan laptop, dan tidak ada pekerjaan Claude yang menunggu.');
  process.exit(0);
}

// --- 2. is everything committed? ---------------------------------------------
const status = git(['status', '--porcelain']).out.split('\n').filter(Boolean);
const uncommitted = status.filter((line) => !line.startsWith('??'));
const untracked = status.filter((line) => line.startsWith('??')).map((line) => line.slice(3));
if (uncommitted.length > 0) {
  if (work === here) {
    stop(
      `ada perubahan yang belum di-commit, jadi tidak akan ikut terkirim:\n${listFiles(uncommitted)}`,
      'commit dulu (atau minta Claude meng-commit-nya), lalu jalankan npm run push lagi.',
    );
  }
  stop(
    `sesi Claude di branch ${branch} masih bekerja (ada perubahan yang belum di-commit):\n${listFiles(uncommitted)}`,
    'tunggu sampai sesi itu selesai dan meng-commit pekerjaannya, lalu jalankan npm run push lagi.',
  );
}
ok(`semua perubahan sudah di-commit (branch: ${branch})`);
if (work === here && !isMainFolder(here)) note(`ini folder sesi Claude; folder utama: ${mainFolder}`);
if (untracked.length > 0) {
  note(`${untracked.length} file baru belum pernah di-commit dan tidak ikut dikirim (${untracked.slice(0, 3).join(', ')}${untracked.length > 3 ? ', …' : ''})`);
}

// --- 3. compare with GitHub -------------------------------------------------
if (!git(['merge-base', '--is-ancestor', REMOTE_MAIN, 'HEAD']).ok) {
  stop(
    `GitHub punya commit di ${MAIN} yang belum ada di pekerjaan ini (misalnya diubah lewat website GitHub).`,
    'minta Claude menggabungkannya dulu, lalu jalankan npm run push lagi.',
  );
}
const hasLocalMain = git(['rev-parse', '--verify', '--quiet', `refs/heads/${MAIN}`]).ok;
if (branch !== MAIN && hasLocalMain && !git(['merge-base', '--is-ancestor', MAIN, 'HEAD']).ok) {
  stop(
    `${MAIN} di laptop punya commit yang tidak ada di branch ${branch}.`,
    'minta Claude merapikan kedua branch ini, lalu jalankan npm run push lagi.',
  );
}

const range = `${REMOTE_MAIN}..HEAD`;
const commits = git(['log', '--oneline', '--no-decorate', range]).out.split('\n').filter(Boolean);
if (commits.length === 0) {
  console.log(`\nTidak ada yang perlu dikirim: GitHub sudah sama dengan laptop (${MAIN}).`);
  process.exit(0);
}
ok(`GitHub bisa dihubungi; ${commits.length} commit baru akan dikirim:`);
for (const line of commits.reverse()) console.log(`      ${line}`);

// Git will not move a branch that another folder has checked out, so main is
// moved forward inside that folder, which must then have nothing uncommitted.
const mainHolder = branch === MAIN ? undefined : worktreeWithBranch(worktrees, MAIN);
if (mainHolder) {
  const dirty = trackedChanges(mainHolder.path);
  if (dirty.length > 0) {
    stop(
      `${MAIN} dipakai di folder ${mainHolder.path}, dan folder itu punya perubahan yang belum di-commit, jadi ${MAIN} tidak bisa dimajukan dengan aman:\n${listFiles(dirty)}`,
      'minta Claude memeriksa perubahan di folder itu, lalu jalankan npm run push lagi.',
    );
  }
  if (!samePath(mainHolder.path, here)) ok(`${MAIN} dipakai di folder ${mainHolder.path}; folder itu bersih, jadi ${MAIN} bisa dimajukan di sana`);
}

// --- 4. secret check ---------------------------------------------------------
const files = [...new Set(git(['log', '--name-only', '--format=', range]).out.split('\n').filter(Boolean))];
const forbidden = findForbiddenFiles(files);
if (forbidden.length > 0) {
  stop(
    `file ini tidak boleh ada di GitHub: ${forbidden.join(', ')}`,
    'minta Claude mengeluarkan file itu dari commit sebelum push.',
  );
}

// .env is never committed, so a session folder usually has none: use the main folder's.
const envFolder = existsSync(path.join(work, '.env')) || mainFolder === undefined ? work : mainFolder;
const envText = readIfExists('.env', envFolder);
const envWhere = isMainFolder(envFolder) ? '.env folder utama' : '.env folder sesi';
const needles = needlesFromEnv(envText, [readIfExists('.env.example', work), readIfExists('.env.production.example', work)]);
const patches = git(['log', '-p', '-U0', '--no-color', '--no-ext-diff', '--format=%x01%h', range]);
if (!patches.ok) stop('tidak bisa membaca isi commit untuk dicek.', 'minta Claude memeriksa kondisi git-nya.');
const findings = scanPatches(patches.out, needles);
if (findings.length > 0) {
  const list = findings
    .slice(0, 15)
    .map((f) => `    commit ${f.commit}  ${f.file}:${f.line}  (${f.label})`)
    .join('\n');
  stop(
    `ada yang tampak seperti rahasia atau email pribadi di commit yang akan dikirim:\n${list}${findings.length > 15 ? `\n    …dan ${findings.length - 15} lagi` : ''}`,
    'jangan push dulu. Minta Claude membersihkan baris itu dari commit-nya (isi rahasianya tidak ditampilkan di sini).',
  );
}
ok(
  envText
    ? `cek rahasia aman (${needles.length} nilai dari ${envWhere} + pola kunci umum, di setiap commit)`
    : 'cek rahasia aman (pola kunci umum; tidak ada .env untuk dicocokkan)',
);

// --- 5. typecheck ------------------------------------------------------------
const tscPath = findTsc(work);
if (!tscPath) {
  stop(
    'TypeScript belum terpasang (folder node_modules tidak ditemukan), jadi typecheck tidak bisa dijalankan.',
    'jalankan npm install di folder utama proyek (atau minta Claude), lalu jalankan npm run push lagi.',
  );
}
console.log('  … typecheck (sekitar setengah menit)');
const tsc = spawnSync(process.execPath, [tscPath, '--noEmit'], { cwd: work, encoding: 'utf8' });
if (tsc.status !== 0) {
  const output = `${tsc.stdout ?? ''}${tsc.stderr ?? ''}`.trim().split('\n').slice(0, 15).join('\n');
  stop(`typecheck gagal:\n${output}`, 'minta Claude memperbaikinya, lalu jalankan npm run push lagi.');
}
ok('typecheck bersih');

if (checkOnly) {
  console.log('\nMode cek: semuanya aman. Jalankan npm run push (tanpa --check) untuk benar-benar mengirim.');
  process.exit(0);
}

// --- 6. move main forward, push, tidy up -------------------------------------
if (branch !== MAIN) {
  const forward = mainHolder
    ? git(['-C', mainHolder.path, 'merge', '--ff-only', '--quiet', branch])
    : git(['fetch', '.', `${branch}:${MAIN}`]);
  if (!forward.ok) stop(`${MAIN} tidak bisa dimajukan ke ${branch}:\n${forward.out}`, 'minta Claude memeriksanya.');
}
const push = git(['push', REMOTE, MAIN]);
if (!push.ok) {
  stop(
    `gagal mengirim ke GitHub:\n${push.out.split('\n').slice(0, 6).join('\n')}`,
    'kalau diminta login, login ke GitHub dulu (lewat VS Code atau browser), lalu jalankan npm run push lagi. Aman diulang.',
    branch !== MAIN,
  );
}
ok(`${commits.length} commit terkirim ke GitHub (${MAIN})`);

if (branch !== MAIN && !isMainFolder(work)) {
  // A Claude session keeps working in its own folder, on its own branch.
  if (mainHolder && samePath(mainHolder.path, here)) ok('folder ini sekarang sama dengan GitHub');
  note(`folder sesi Claude tetap di branch ${branch}. Isinya sudah sama dengan ${MAIN}, jadi aman.`);
} else if (branch !== MAIN) {
  if (git(['checkout', '--quiet', MAIN]).ok) {
    // -D, not -d: -d compares with the branch's upstream when it has one. The
    // check that matters is done here: the branch is exactly what was pushed.
    const sameAsMain = git(['rev-parse', branch]).out === git(['rev-parse', MAIN]).out;
    const removed = sameAsMain && git(['branch', '-D', branch]).ok;
    ok(`sekarang di branch ${MAIN}${removed ? `; branch ${branch} yang sudah selesai dihapus` : ''}`);
  } else {
    note(`masih di branch ${branch}. Isinya sudah sama dengan ${MAIN}, jadi aman.`);
  }
}

const url = git(['remote', 'get-url', REMOTE]).out.replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/');
console.log(url.startsWith('https://github.com/') ? `\nSELESAI. Lihat hasilnya di ${url}/commits/${MAIN}` : '\nSELESAI.');
