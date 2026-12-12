/**
 * One command for the owner to send finished work to GitHub:
 *
 *   npm run push              check, then put the work on main and push it
 *   npm run push -- --check   only check; change nothing, send nothing
 *
 * Work is committed on a work branch (main stays clean). This script does the
 * rest in one go, and stops with a plain explanation, before changing
 * anything, when something is not right:
 *
 * 1. No uncommitted changes to tracked files (they would not be sent).
 * 2. GitHub is reachable and has nothing the laptop does not have; if main is
 *    checked out in another folder, that folder has no uncommitted changes.
 * 3. No .env or key file, no secret or private address from the local .env,
 *    and no generic key shape in any commit about to be sent
 *    (src/dev/push-guard.ts).
 * 4. Typecheck is clean.
 * 5. main moves forward to the work branch (fast-forward only), main is pushed,
 *    and the finished work branch is deleted locally.
 *
 * It also works from a Claude session's folder (a linked worktree under
 * .claude/worktrees/, see src/dev/git-worktrees.ts): the .env and the
 * TypeScript install of the owner's main folder are used when the session
 * folder has none, main is moved forward inside the folder that has it
 * checked out (git refuses to move it from elsewhere), and the session folder
 * stays on its work branch.
 *
 * Messages are in Indonesian on purpose: they are for the owner.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseWorktreeList, samePath, worktreeWithBranch } from '../src/dev/git-worktrees.ts';
import { findForbiddenFiles, needlesFromEnv, scanPatches } from '../src/dev/push-guard.ts';

const MAIN = 'main';
const REMOTE = 'origin';
const root = path.resolve(import.meta.dirname, '..');
const checkOnly = process.argv.includes('--check');

function git(args: string[]): { ok: boolean; out: string } {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  // trimEnd, not trim: `git status --porcelain` lines start with a space.
  return { ok: result.status === 0, out: `${result.stdout ?? ''}${result.stderr ?? ''}`.trimEnd() };
}

const ok = (message: string): void => console.log(`  ✔ ${message}`);

function stop(reason: string, next: string, changed = false): never {
  console.log(`\nBERHENTI: ${reason}`);
  console.log(`Yang perlu dilakukan: ${next}`);
  if (!changed) console.log('Belum ada yang diubah dan belum ada yang dikirim ke GitHub.');
  process.exit(1);
}

function readIfExists(file: string, folder = root): string {
  const full = path.join(folder, file);
  return existsSync(full) ? readFileSync(full, 'utf8') : '';
}

/** tsc of this folder's node_modules, or of a parent folder's (a session folder uses the main folder's). */
function findTsc(): string | undefined {
  try {
    return createRequire(path.join(root, 'package.json')).resolve('typescript/bin/tsc');
  } catch {
    return undefined;
  }
}

console.log(checkOnly ? 'npm run push (mode cek: tidak mengirim apa pun)\n' : 'npm run push\n');

// --- 1. where are we, and is everything committed? -------------------------
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']).out;
if (!branch || branch === 'HEAD') {
  stop('laptop tidak sedang berada di sebuah branch.', 'minta Claude memeriksa kondisi git-nya.');
}

const status = git(['status', '--porcelain']).out.split('\n').filter(Boolean);
const uncommitted = status.filter((line) => !line.startsWith('??'));
const untracked = status.filter((line) => line.startsWith('??')).map((line) => line.slice(3));
if (uncommitted.length > 0) {
  const list = uncommitted.slice(0, 10).map((line) => `    ${line.slice(3)}`).join('\n');
  stop(
    `ada perubahan yang belum di-commit, jadi tidak akan ikut terkirim:\n${list}${uncommitted.length > 10 ? `\n    …dan ${uncommitted.length - 10} lagi` : ''}`,
    'commit dulu (atau minta Claude meng-commit-nya), lalu jalankan npm run push lagi.',
  );
}
ok(`semua perubahan sudah di-commit (branch: ${branch})`);

// The first worktree listed is the owner's main folder; any other is a Claude session's folder.
const worktrees = parseWorktreeList(git(['worktree', 'list', '--porcelain']).out);
const mainFolder = worktrees[0] && !worktrees[0].bare ? worktrees[0].path : undefined;
const inMainFolder = mainFolder === undefined || samePath(mainFolder, root);
if (!inMainFolder) console.log(`    catatan: ini folder sesi Claude; folder utama: ${mainFolder}`);
if (untracked.length > 0) {
  console.log(`    catatan: ${untracked.length} file baru belum pernah di-commit dan tidak ikut dikirim (${untracked.slice(0, 3).join(', ')}${untracked.length > 3 ? ', …' : ''})`);
}

// --- 2. compare with GitHub -------------------------------------------------
if (!git(['fetch', '--quiet', REMOTE]).ok) {
  stop('tidak bisa menghubungi GitHub.', 'cek koneksi internet, lalu jalankan npm run push lagi.');
}
const remoteMain = `${REMOTE}/${MAIN}`;
if (!git(['merge-base', '--is-ancestor', remoteMain, 'HEAD']).ok) {
  stop(
    `GitHub punya commit di ${MAIN} yang belum ada di laptop ini (misalnya diubah lewat website GitHub).`,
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

const range = `${remoteMain}..HEAD`;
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
  const holderStatus = git(['-C', mainHolder.path, 'status', '--porcelain', '--untracked-files=no']);
  if (!holderStatus.ok) {
    stop(`folder ${mainHolder.path} (tempat ${MAIN} dipakai) tidak bisa dibaca:\n${holderStatus.out}`, 'minta Claude memeriksanya.');
  }
  const dirty = holderStatus.out.split('\n').filter(Boolean);
  if (dirty.length > 0) {
    const list = dirty.slice(0, 10).map((line) => `    ${line.slice(3)}`).join('\n');
    stop(
      `${MAIN} dipakai di folder ${mainHolder.path}, dan folder itu punya perubahan yang belum di-commit, jadi ${MAIN} tidak bisa dimajukan dengan aman:\n${list}${dirty.length > 10 ? `\n    …dan ${dirty.length - 10} lagi` : ''}`,
      'minta Claude memeriksa perubahan di folder itu, lalu jalankan npm run push lagi.',
    );
  }
  ok(`${MAIN} dipakai di folder ${mainHolder.path}; folder itu bersih, jadi ${MAIN} bisa dimajukan di sana`);
}

// --- 3. secret check ---------------------------------------------------------
const files = [...new Set(git(['log', '--name-only', '--format=', range]).out.split('\n').filter(Boolean))];
const forbidden = findForbiddenFiles(files);
if (forbidden.length > 0) {
  stop(
    `file ini tidak boleh ada di GitHub: ${forbidden.join(', ')}`,
    'minta Claude mengeluarkan file itu dari commit sebelum push.',
  );
}

// .env is never committed, so a session folder usually has none: use the main folder's.
const envFolder = existsSync(path.join(root, '.env')) || mainFolder === undefined ? root : mainFolder;
const envText = readIfExists('.env', envFolder);
const envWhere = samePath(envFolder, root) ? '.env' : '.env folder utama';
const needles = needlesFromEnv(envText, [readIfExists('.env.example'), readIfExists('.env.production.example')]);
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

// --- 4. typecheck ------------------------------------------------------------
const tscPath = findTsc();
if (!tscPath) {
  stop('TypeScript belum terpasang (folder node_modules tidak ditemukan), jadi typecheck tidak bisa dijalankan.', 'jalankan npm install di folder utama proyek (atau minta Claude), lalu jalankan npm run push lagi.');
}
console.log('  … typecheck (sekitar setengah menit)');
const tsc = spawnSync(process.execPath, [tscPath, '--noEmit'], {
  cwd: root,
  encoding: 'utf8',
});
if (tsc.status !== 0) {
  const output = `${tsc.stdout ?? ''}${tsc.stderr ?? ''}`.trim().split('\n').slice(0, 15).join('\n');
  stop(`typecheck gagal:\n${output}`, 'minta Claude memperbaikinya, lalu jalankan npm run push lagi.');
}
ok('typecheck bersih');

if (checkOnly) {
  console.log('\nMode cek: semuanya aman. Jalankan npm run push (tanpa --check) untuk benar-benar mengirim.');
  process.exit(0);
}

// --- 5. move main forward, push, tidy up -------------------------------------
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

if (branch !== MAIN && !inMainFolder) {
  // A Claude session keeps working in its own folder, on its own branch.
  console.log(`    catatan: folder sesi ini tetap di branch ${branch}. Isinya sudah sama dengan ${MAIN}, jadi aman.`);
} else if (branch !== MAIN) {
  if (git(['checkout', '--quiet', MAIN]).ok) {
    // -D, not -d: -d compares with the branch's upstream when it has one. The
    // check that matters is done here: the branch is exactly what was pushed.
    const sameAsMain = git(['rev-parse', branch]).out === git(['rev-parse', MAIN]).out;
    const removed = sameAsMain && git(['branch', '-D', branch]).ok;
    ok(`sekarang di branch ${MAIN}${removed ? `; branch ${branch} yang sudah selesai dihapus` : ''}`);
  } else {
    console.log(`    catatan: masih di branch ${branch}. Isinya sudah sama dengan ${MAIN}, jadi aman.`);
  }
}

const url = git(['remote', 'get-url', REMOTE]).out.replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/');
console.log(url.startsWith('https://github.com/') ? `\nSELESAI. Lihat hasilnya di ${url}/commits/${MAIN}` : '\nSELESAI.');
